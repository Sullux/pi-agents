const defaultFs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createDaemon } = require('@sullux/event-engine-daemon')
const apiPlugin = require('@sullux/event-engine-api-plugin')
const { EventsClient, isLocalUdsEndpoint } = require('./client')

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const runDaemonForeground = async ({
  config,
  host = null,
  port = undefined,
  token = null,
  fs = defaultFs,
} = {}) => {
  fs.mkdirSync(config.eventsHome, { recursive: true })
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true })
  fs.writeFileSync(config.daemonPidPath, String(process.pid), 'utf8')

  const pluginConfig = {
    socketPath: config.socketPath,
    socketMode: 0o600,
    heartbeatMs: config.heartbeatMs ?? 15000,
  }
  const effectivePort = port !== undefined ? Number(port) : config.port
  if (effectivePort !== undefined && !Number.isNaN(effectivePort)) {
    pluginConfig.host = host || config.host || '127.0.0.1'
    pluginConfig.port = effectivePort
  }
  const effectiveToken = token || config.authToken
  if (effectiveToken) pluginConfig.authToken = effectiveToken
  if (config.authTokens) pluginConfig.authTokens = config.authTokens

  const pluginInstance = apiPlugin(pluginConfig)
  const daemon = createDaemon({
    nodeId: config.nodeId,
    storage: { db: config.dbPath },
    plugins: [
      {
        name: '@sullux/event-engine-api-plugin',
        module: pluginInstance,
        config: pluginConfig,
      },
    ],
  })

  await daemon.start()

  const stop = async () => {
    try {
      await daemon.stop()
    } catch {}
    if (fs.existsSync(config.daemonPidPath)) {
      try {
        if (
          Number(fs.readFileSync(config.daemonPidPath, 'utf8').trim()) ===
          process.pid
        ) {
          fs.unlinkSync(config.daemonPidPath)
        }
      } catch {}
    }
  }

  return { daemon, apiPlugin: pluginInstance, stop }
}

const daemonStatus = async ({
  config,
  clientFactory = EventsClient,
  fs = defaultFs,
}) => {
  let pid = null
  if (fs.existsSync(config.daemonPidPath)) {
    const parsed = Number(fs.readFileSync(config.daemonPidPath, 'utf8').trim())
    if (Number.isInteger(parsed) && parsed > 0 && isPidAlive(parsed)) {
      pid = parsed
    }
  }
  const client = clientFactory({
    endpoint: config.endpoint,
    token: config.token,
  })
  try {
    const health = await client.health()
    return {
      running: true,
      pid: health.pid || pid,
      endpoint: config.endpoint,
      health,
    }
  } catch (err) {
    return {
      running: false,
      pid,
      endpoint: config.endpoint,
      error: err.message,
    }
  }
}

const startDaemonBackground = async ({
  config,
  scriptPath,
  host = null,
  port = undefined,
  token = null,
  fs = defaultFs,
  spawnImpl = spawn,
  clientFactory = EventsClient,
  timeoutMs = 5000,
} = {}) => {
  const existing = await daemonStatus({ config, clientFactory, fs })
  if (existing.running) {
    return { started: false, alreadyRunning: true, ...existing }
  }

  fs.mkdirSync(config.eventsHome, { recursive: true })
  const args = [
    scriptPath,
    'daemon',
    'start',
    '--foreground',
    '--dir',
    config.eventsHome,
  ]
  if (host) args.push('--host', host)
  if (port !== undefined) args.push('--port', String(port))
  if (token) args.push('--token', token)

  const logPath = path.join(config.eventsHome, 'daemon.log')
  const logFd = fs.openSync(logPath, 'a')
  const child = spawnImpl(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: process.env,
  })
  child.unref()
  fs.closeSync(logFd)

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const status = await daemonStatus({ config, clientFactory, fs })
    if (status.running) {
      return { started: true, ...status }
    }
    await sleep(50)
  }
  throw new Error(`Timed out waiting for events daemon at ${config.endpoint}`)
}

const stopDaemon = async ({
  config,
  fs = defaultFs,
  killImpl = process.kill,
  clientFactory = EventsClient,
  timeoutMs = 3000,
} = {}) => {
  const status = await daemonStatus({ config, clientFactory, fs })
  const targetPid = status.pid
  if (!targetPid) {
    return { stopped: false, reason: 'not_running' }
  }
  try {
    killImpl(targetPid, 'SIGTERM')
  } catch (err) {
    return { stopped: false, reason: err.message }
  }

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && isPidAlive(targetPid)) {
    await sleep(50)
  }
  if (fs.existsSync(config.daemonPidPath)) {
    try {
      fs.unlinkSync(config.daemonPidPath)
    } catch {}
  }
  return { stopped: true, pid: targetPid }
}

const ensureDaemonReady = async ({
  config,
  scriptPath,
  fs = defaultFs,
  spawnImpl = spawn,
  clientFactory = EventsClient,
} = {}) => {
  const status = await daemonStatus({ config, clientFactory, fs })
  if (status.running) return status
  if (!isLocalUdsEndpoint(config.endpoint)) {
    throw new Error(
      `Remote events endpoint unreachable at ${config.endpoint}: ${status.error}`,
    )
  }
  return startDaemonBackground({
    config,
    scriptPath,
    fs,
    spawnImpl,
    clientFactory,
  })
}

module.exports = {
  isPidAlive,
  runDaemonForeground,
  daemonStatus,
  startDaemonBackground,
  stopDaemon,
  ensureDaemonReady,
}
