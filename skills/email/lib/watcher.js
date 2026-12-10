const defaultFs = require('node:fs')
const { Imap } = require('@sullux/email-client')
const { importFromComsDb } = require('./comsAdapter')
const { syncFolderCatchup } = require('./sync')
const { dispatchEventTargets } = require('./targets')

const pidFileFor = (dbPath) => `${dbPath}.watcher.pid`

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const runWatchPass = async ({
  store,
  config,
  subscriptions = [],
  targets = [],
  imapImpl = Imap,
  execImpl,
  pageBin,
  stdout,
  reconcileFlags = true,
}) => {
  const syncResults = []
  if (config.comsDb) {
    const res = await importFromComsDb({
      store,
      comsDbPath: config.comsDb,
      account: config.accounts?.[0]?.emailAddress || 'coms',
    })
    syncResults.push({ source: 'comsDb', ...res })
  } else {
    for (const account of config.accounts || []) {
      if (!account.imap?.host || !account.imap?.username) continue
      for (const folder of account.folders || ['INBOX']) {
        const res = await syncFolderCatchup({
          store,
          account,
          folder,
          imapImpl,
          reconcileFlags,
        })
        syncResults.push(res)
      }
    }
  }

  const dispatches = await dispatchEventTargets({
    store,
    subscriptions,
    targets,
    execImpl,
    pageBin,
    stdout,
  })

  return { syncResults, dispatches }
}

const watchEmail = async ({
  store,
  dbPath,
  config,
  subscriptions = [],
  targets = [],
  intervalMs = 60_000,
  once = false,
  imapImpl = Imap,
  execImpl,
  pageBin = 'page',
  fs = defaultFs,
  stdout = () => {},
  stderr = () => {},
  signal,
}) => {
  const pidPath = dbPath && dbPath !== ':memory:' ? pidFileFor(dbPath) : null
  if (pidPath) {
    if (fs.existsSync(pidPath)) {
      const oldPid = Number(fs.readFileSync(pidPath, 'utf8').trim())
      if (oldPid && oldPid !== process.pid && isPidAlive(oldPid)) {
        stderr(`[email watch] Watcher already running (PID ${oldPid})\n`)
      }
    }
    fs.writeFileSync(pidPath, String(process.pid), 'utf8')
  }

  const listeners = []
  let timer = null
  let runningPass = false

  const executePass = async () => {
    if (runningPass) return null
    runningPass = true
    try {
      return await runWatchPass({
        store,
        config,
        subscriptions,
        targets,
        imapImpl,
        execImpl,
        pageBin,
        stdout,
      })
    } catch (err) {
      stderr(`[email watch] pass error: ${err?.message || err}\n`)
      return null
    } finally {
      runningPass = false
    }
  }

  const cleanup = () => {
    if (timer) clearInterval(timer)
    for (const l of listeners) {
      try {
        l.close()
      } catch {}
    }
    if (pidPath && fs.existsSync(pidPath)) {
      try {
        if (Number(fs.readFileSync(pidPath, 'utf8').trim()) === process.pid) {
          fs.unlinkSync(pidPath)
        }
      } catch {}
    }
  }

  const firstPass = await executePass()
  if (once) {
    cleanup()
    return firstPass
  }

  for (const account of config.accounts || []) {
    if (!account.imap?.host || !account.imap?.username) continue
    const primaryFolder = (account.folders && account.folders[0]) || 'INBOX'
    try {
      const imap = imapImpl(account.imap)
      const listener = imap.listen({
        folder: primaryFolder,
        onNewMail: () => {
          executePass()
        },
      })
      if (listener) listeners.push(listener)
    } catch (err) {
      stderr(
        `[email watch] IDLE failed for ${account.emailAddress}: ${err?.message || err}\n`,
      )
    }
  }

  return new Promise((resolve) => {
    timer = setInterval(executePass, intervalMs)
    const onStop = () => {
      cleanup()
      resolve(firstPass)
    }
    if (signal) {
      signal.addEventListener('abort', onStop, { once: true })
    }
    process.once('SIGINT', onStop)
    process.once('SIGTERM', onStop)
  })
}

module.exports = {
  pidFileFor,
  runWatchPass,
  watchEmail,
}
