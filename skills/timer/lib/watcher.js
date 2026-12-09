const defaultFs = require('node:fs')
const path = require('node:path')
const { exec, spawn } = require('node:child_process')
const { TimerStore } = require('./store')
const { parseCronNext } = require('./duration')

const MAX_TIMEOUT_MS = 2_147_483_647

const defaultExecCmd = (cmd) =>
  new Promise((resolve) => {
    exec(cmd, { maxBuffer: 4 * 1024 * 1024 }, (err) => {
      if (err) {
        resolve({
          exitCode: typeof err.code === 'number' ? err.code : 1,
          error: err.message,
        })
        return
      }
      resolve({ exitCode: 0, error: null })
    })
  })

const computeNextOccurrence = (timer, afterMs) => {
  if (timer.cron) {
    return parseCronNext(timer.cron, afterMs)
  }
  if (timer.intervalMs && timer.intervalMs > 0) {
    let next = timer.dueAt + timer.intervalMs
    while (next <= afterMs) {
      next += timer.intervalMs
    }
    return next
  }
  return null
}

const runDuePass = async ({
  store,
  now = Date.now,
  execImpl = defaultExecCmd,
} = {}) => {
  const current = now()
  const dueTimers = store.listDue(current)
  const results = []

  for (const timer of dueTimers) {
    const nextDueAt = computeNextOccurrence(timer, current)
    const isRecurring = Boolean(timer.cron || timer.intervalMs)
    const missedWindow = isRecurring
      ? current - timer.dueAt > (timer.intervalMs || 60_000)
      : current - timer.dueAt > 60_000

    if (missedWindow && timer.missedPolicy === 'skip') {
      await store.markMissed({
        id: timer.id,
        occurrenceAt: timer.dueAt,
        nextDueAt,
        policy: 'skip',
      })
      results.push({ id: timer.id, action: 'missed', nextDueAt })
      continue
    }

    const execRes = await execImpl(timer.cmd, timer)
    await store.markFired({
      id: timer.id,
      occurrenceAt: timer.dueAt,
      nextDueAt,
      exitCode: execRes?.exitCode ?? 0,
      error: execRes?.error || null,
    })
    results.push({
      id: timer.id,
      action: 'fired',
      exitCode: execRes?.exitCode ?? 0,
      nextDueAt,
    })
  }

  return results
}

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const pidFileFor = (dbPath) => `${dbPath}.watcher.pid`

const ensureWatcherRunning = ({
  dbPath,
  scriptPath,
  fs = defaultFs,
  spawnImpl = spawn,
} = {}) => {
  if (!dbPath || dbPath === ':memory:') return { started: false }
  const pidPath = pidFileFor(dbPath)
  if (fs.existsSync(pidPath)) {
    const existingPid = Number(fs.readFileSync(pidPath, 'utf8').trim())
    if (
      Number.isInteger(existingPid) &&
      existingPid > 0 &&
      isPidAlive(existingPid)
    ) {
      return { started: false, pid: existingPid, alreadyRunning: true }
    }
  }
  const child = spawnImpl(
    process.execPath,
    [scriptPath, 'watch', '--db', dbPath],
    {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    },
  )
  child.unref()
  return { started: true, pid: child.pid }
}

const watchTimers = async ({
  dbPath,
  stay = false,
  now = Date.now,
  execImpl = defaultExecCmd,
  fs = defaultFs,
  storeFactory = TimerStore,
  signalTarget = process,
} = {}) => {
  const store = storeFactory({ dbPath, now })
  const pidPath = pidFileFor(dbPath)
  if (dbPath !== ':memory:') {
    fs.writeFileSync(pidPath, String(process.pid))
  }

  let stopped = false
  let timeoutHandle = null
  let dirWatcher = null
  let resolveDone = null
  let runningPass = false
  let rerunRequested = false

  const cleanup = async () => {
    if (stopped) return
    stopped = true
    if (timeoutHandle) clearTimeout(timeoutHandle)
    if (dirWatcher) {
      try {
        dirWatcher.close()
      } catch {}
    }
    if (dbPath !== ':memory:' && fs.existsSync(pidPath)) {
      try {
        const cur = Number(fs.readFileSync(pidPath, 'utf8').trim())
        if (cur === process.pid) fs.unlinkSync(pidPath)
      } catch {}
    }
    await store.close()
    if (resolveDone) resolveDone()
  }

  const scheduleNext = async () => {
    if (stopped) return
    if (runningPass) {
      rerunRequested = true
      return
    }
    runningPass = true
    try {
      do {
        rerunRequested = false
        await runDuePass({ store, now, execImpl })
      } while (rerunRequested && !stopped)
    } finally {
      runningPass = false
    }

    if (stopped) return
    const next = store.getNextDue()
    if (!next) {
      if (!stay) {
        await cleanup()
      }
      return
    }
    if (timeoutHandle) clearTimeout(timeoutHandle)
    const delayMs = Math.max(0, Math.min(next.dueAt - now(), MAX_TIMEOUT_MS))
    timeoutHandle = setTimeout(() => {
      scheduleNext()
    }, delayMs)
  }

  if (dbPath !== ':memory:' && fs.watch) {
    try {
      const dbDir = path.dirname(dbPath)
      const dbBase = path.basename(dbPath)
      dirWatcher = fs.watch(dbDir, (_eventType, filename) => {
        if (!filename || String(filename).startsWith(dbBase)) {
          scheduleNext()
        }
      })
    } catch {}
  }

  const onSig = () => {
    cleanup()
  }
  if (signalTarget && signalTarget.once) {
    signalTarget.once('SIGINT', onSig)
    signalTarget.once('SIGTERM', onSig)
  }

  const donePromise = new Promise((resolve) => {
    resolveDone = resolve
  })
  await scheduleNext()
  await donePromise
}

module.exports = {
  computeNextOccurrence,
  runDuePass,
  ensureWatcherRunning,
  watchTimers,
  pidFileFor,
}
