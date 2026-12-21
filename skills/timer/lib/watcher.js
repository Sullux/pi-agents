const defaultFs = require('node:fs')
const { exec, execFile, spawn } = require('node:child_process')
const { TimerStore } = require('./store')
const { parseCronNext } = require('./duration')

const MAX_TIMEOUT_MS = 2_147_483_647

const defaultExecFile = (bin, args) =>
  new Promise((resolve) => {
    execFile(bin, args, { maxBuffer: 4 * 1024 * 1024 }, (err) => {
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

const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const dispatchTimerTarget = async (
  timer,
  {
    execImpl = defaultExecCmd,
    execFileImpl = defaultExecFile,
    engine = null,
  } = {},
) => {
  const target = timer.targetEvent
  if (target?.type === 'timer.exec.requested') {
    return execImpl(target.payload?.cmd || timer.cmd, timer)
  }
  if (target?.type === 'timer.follow.requested') {
    if (execImpl !== defaultExecCmd && timer.cmd) {
      return execImpl(timer.cmd, timer)
    }
    const p = target.payload || {}
    const args = [`agents.${toSlug(p.follow) || p.follow}`, 'follow']
    if (p.context) args.push('--context', String(p.context))
    args.push(String(p.message || ''))
    return execFileImpl(p.pageBin || 'page', args)
  }
  if (target?.type && engine) {
    await engine.ingress({
      type: target.type,
      version: target.version || '1.0.0',
      payload: target.payload || {},
    })
    return { exitCode: 0, error: null }
  }
  return { exitCode: 0, error: null }
}

const runDuePass = async ({
  store,
  now = Date.now,
  execImpl = defaultExecCmd,
  execFileImpl = defaultExecFile,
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

    const execRes = await dispatchTimerTarget(timer, {
      execImpl,
      execFileImpl,
      engine: store.engine,
    })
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
  storeFactory = TimerStore,
  execImpl = defaultExecCmd,
  fs = defaultFs,
  signal,
} = {}) => {
  const pidPath = dbPath !== ':memory:' ? pidFileFor(dbPath) : null
  if (pidPath) {
    fs.writeFileSync(pidPath, String(process.pid), 'utf8')
  }

  const cleanup = () => {
    if (pidPath && fs.existsSync(pidPath)) {
      try {
        if (Number(fs.readFileSync(pidPath, 'utf8').trim()) === process.pid) {
          fs.unlinkSync(pidPath)
        }
      } catch {}
    }
  }

  const store = storeFactory({ dbPath, now })
  let timerHandle = null

  try {
    await new Promise((resolve) => {
      let stopped = false
      const finish = () => {
        if (stopped) return
        stopped = true
        if (timerHandle) clearTimeout(timerHandle)
        resolve()
      }

      if (signal) {
        signal.addEventListener('abort', finish, { once: true })
      }
      process.once('SIGINT', finish)
      process.once('SIGTERM', finish)

      const loop = async () => {
        if (stopped) return
        try {
          await runDuePass({ store, now, execImpl })
        } catch {}

        const next = store.getNextDue()
        if (!next) {
          if (!stay) {
            finish()
            return
          }
          timerHandle = setTimeout(loop, 5000)
          return
        }
        const delayMs = Math.max(
          10,
          Math.min(MAX_TIMEOUT_MS, next.dueAt - now()),
        )
        timerHandle = setTimeout(loop, delayMs)
      }

      loop()
    })
  } finally {
    cleanup()
    await store.close()
  }
}

module.exports = {
  pidFileFor,
  computeNextOccurrence,
  runDuePass,
  ensureWatcherRunning,
  watchTimers,
}
