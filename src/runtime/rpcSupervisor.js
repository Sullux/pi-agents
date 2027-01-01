const { spawn } = require('node:child_process')
const defaultFs = require('node:fs')
const path = require('node:path')
const { SessionTracker } = require('./sessionTracker')

const waitForSocket = ({
  fs = defaultFs,
  socketPath,
  timeoutMs = 5000,
  isChildAlive = () => true,
}) =>
  new Promise((resolve) => {
    const start = Date.now()
    const check = () => {
      if (socketPath && fs.existsSync(socketPath)) return resolve(true)
      if (!isChildAlive() || Date.now() - start >= timeoutMs) {
        return resolve(Boolean(socketPath && fs.existsSync(socketPath)))
      }
      setTimeout(check, 50)
    }
    check()
  })

const runRpcSupervisor = async ({
  config,
  spawnImpl = spawn,
  fs = defaultFs,
  fsPromises = fs?.promises || defaultFs.promises,
  sendIpc = (msg) => process.send && process.send(msg),
  exit = (code) => process.exit(code),
  trackerFactory = SessionTracker,
  socketWaitMs = 5000,
} = {}) => {
  const {
    agent,
    contextName,
    cwd,
    args = [],
    childEnv = process.env,
    socketPath,
    logPath,
    agentsRoot,
  } = config

  if (logPath && fsPromises?.mkdir) {
    await fsPromises.mkdir(path.dirname(logPath), { recursive: true })
  }

  const defaultWorkspace =
    agentsRoot && agent ? path.resolve(agentsRoot, agent, 'workspace') : null
  if (
    cwd &&
    defaultWorkspace &&
    path.resolve(cwd) === defaultWorkspace &&
    fsPromises?.mkdir
  ) {
    await fsPromises.mkdir(cwd, { recursive: true })
  }

  const logStream =
    logPath && fs.createWriteStream
      ? fs.createWriteStream(logPath, { flags: 'a' })
      : null

  const writeLog = (chunk) => {
    if (logStream && !logStream.destroyed) logStream.write(chunk)
  }

  if (cwd && fs.existsSync && !fs.existsSync(cwd)) {
    const errMsg = `Working directory does not exist: ${cwd}`
    writeLog(`[page-supervisor] ${errMsg}\n`)
    if (logStream && !logStream.destroyed) logStream.end()
    sendIpc({ ok: false, error: errMsg })
    exit(1)
    return {
      stop: () => {},
      get exitCode() {
        return 1
      },
    }
  }

  const tracker = trackerFactory({ fs, agentsRoot })
  tracker.startSession(agent, contextName, process.pid)

  let childAlive = true
  let exitCode = null
  let spawnError = null

  const child = spawnImpl('pi', ['--mode', 'rpc', ...args], {
    cwd,
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  if (child.stdin) child.stdin.on('error', () => {})
  if (child.stdout) child.stdout.on('data', writeLog)
  if (child.stderr) child.stderr.on('data', writeLog)

  child.on('error', (err) => {
    childAlive = false
    spawnError = err
    writeLog(`[page-supervisor] spawn error: ${err.message}\n`)
  })

  child.on('close', (code) => {
    childAlive = false
    exitCode = code ?? 0
    tracker.endSession(agent)
    if (logStream && !logStream.destroyed) logStream.end()
    exit(exitCode)
  })

  const shutdown = (sig = 'SIGTERM') => {
    try {
      if (child.stdin && !child.stdin.destroyed) child.stdin.end()
    } catch {}
    try {
      if (childAlive) child.kill(sig)
    } catch {}
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))

  await waitForSocket({
    fs,
    socketPath,
    timeoutMs: socketWaitMs,
    isChildAlive: () => childAlive,
  })

  if (spawnError) {
    tracker.endSession(agent)
    sendIpc({ ok: false, error: spawnError.message })
    exit(1)
    return
  }

  if (!childAlive && exitCode !== 0) {
    tracker.endSession(agent)
    sendIpc({
      ok: false,
      error: `Agent process exited immediately (code ${exitCode}). See ${logPath || 'agent.log'}`,
    })
    exit(exitCode || 1)
    return
  }

  sendIpc({
    ok: true,
    pid: process.pid,
    piPid: child.pid,
    socketPath,
    logPath,
  })
}

module.exports = {
  runRpcSupervisor,
}
