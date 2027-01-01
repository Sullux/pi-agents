const defaultFs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const {
  deriveBotChannelId,
} = require('@sullux/event-engine-telegram-plugin/lib/ids')
const {
  DEFAULT_REPLAY_LOOKBACK_MS,
  findUnreadInteractions,
} = require('./readAck')
const { dispatchInboundToAgent } = require('./routing')
const { RoomTelegramBridge } = require('./roomBridge')

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const bridgeStatus = ({ config, fs = defaultFs } = {}) => {
  let pid = null
  if (fs.existsSync(config.bridgePidPath)) {
    const parsed = Number(fs.readFileSync(config.bridgePidPath, 'utf8').trim())
    if (Number.isInteger(parsed) && parsed > 0 && isPidAlive(parsed)) {
      pid = parsed
    }
  }
  return {
    running: Boolean(pid),
    pid,
    pidPath: config.bridgePidPath,
    logPath: config.bridgeLogPath,
  }
}

const runBridgeForeground = async ({
  config,
  conn,
  eventsClient,
  store,
  pageBin = 'page',
  execImpl,
  dispatchStreamImpl,
  typingIntervalMs = 4000,
  from = 'now',
  replayOnStart = true,
  replayLookbackMs = DEFAULT_REPLAY_LOOKBACK_MS,
  now = Date.now,
  fs = defaultFs,
  stdout = () => {},
  stderr = () => {},
} = {}) => {
  fs.mkdirSync(config.telegramHome, { recursive: true })
  fs.writeFileSync(config.bridgePidPath, String(process.pid), 'utf8')

  const seenEventIds = new Set()
  const queueByConv = new Map()

  const enqueueForConversation = (convId, fn) => {
    const key = convId || 'default'
    const prev = queueByConv.get(key) || Promise.resolve()
    const next = prev
      .then(fn)
      .catch((err) => {
        stderr(`[telegram bridge] dispatch error (${key}): ${err.message}\n`)
      })
      .finally(() => {
        if (queueByConv.get(key) === next) queueByConv.delete(key)
      })
    queueByConv.set(key, next)
    return next
  }

  const roomBridge = RoomTelegramBridge({
    config,
    eventsClient,
    stderr,
  })
  await roomBridge.hydrate()

  const predicate = {
    some: [
      { '.type': 'coms.interaction.emitted' },
      { '.type': 'telegram.callback.received' },
      { '.type': 'telegram.pairing.requested' },
      { '.type': 'telegram.managed_bot.updated' },
      { '.type': 'room.created' },
      { '.type': 'room.topic.bound' },
      { '.type': 'room.message.posted' },
    ],
  }

  const handleIncomingEvent = async (evt) => {
    if (!evt || !evt.id || seenEventIds.has(evt.id)) return
    seenEventIds.add(evt.id)
    if (seenEventIds.size > 2000) {
      const first = seenEventIds.values().next().value
      seenEventIds.delete(first)
    }
    const rbRes = await roomBridge.handleEvent(evt)
    if (rbRes?.handled) {
      stdout(`${JSON.stringify(rbRes)}\n`)
      if (
        evt.type !== 'coms.interaction.emitted' ||
        rbRes.forwardedToRoom ||
        rbRes.duplicate
      ) {
        return
      }
    }
    if (
      evt.type !== 'coms.interaction.emitted' &&
      evt.type !== 'telegram.callback.received'
    ) {
      return
    }
    const convId = evt.payload?.conversationId || 'default'
    enqueueForConversation(convId, async () => {
      const result = await dispatchInboundToAgent({
        event: evt,
        config,
        store,
        eventsClient,
        pageBin,
        execImpl,
        dispatchStreamImpl,
        typingIntervalMs,
        filesDir: config.filesDir || conn.filesDir,
      })
      if (result?.handled) {
        stdout(`${JSON.stringify(result)}\n`)
      }
    })
  }

  const sub = eventsClient.subscribe({
    id: 'telegram-bridge',
    predicate,
    from,
    onEvent: handleIncomingEvent,
    onError: (err) => {
      stderr(`[telegram bridge] SSE warning: ${err.message}\n`)
    },
  })

  if (replayOnStart && from === 'now') {
    const targetChannelIds = (config.bots || [])
      .filter((b) => b.role !== 'manager' && b.agent)
      .map((b) => deriveBotChannelId(b.id))
    try {
      const missed = await findUnreadInteractions({
        eventsClient,
        targetChannelIds,
        lookbackMs: replayLookbackMs,
        now,
      })
      for (const evt of missed) {
        await handleIncomingEvent(evt)
      }
    } catch (err) {
      stderr(`[telegram bridge] replay warning: ${err.message}\n`)
    }
  }

  const stop = async () => {
    sub.close()
    await Promise.allSettled([...queueByConv.values()])
    if (fs.existsSync(config.bridgePidPath)) {
      try {
        if (
          Number(fs.readFileSync(config.bridgePidPath, 'utf8').trim()) ===
          process.pid
        ) {
          fs.unlinkSync(config.bridgePidPath)
        }
      } catch {}
    }
  }

  return { stop }
}

const readLogTail = (logPath, fs = defaultFs) => {
  try {
    if (!logPath || !fs.existsSync(logPath)) return ''
    const lines = fs
      .readFileSync(logPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
    return lines.slice(-3).join(' | ')
  } catch {
    return ''
  }
}

const startBridgeBackground = async ({
  config,
  scriptPath,
  fs = defaultFs,
  spawnImpl = spawn,
  timeoutMs = 8000,
} = {}) => {
  const existing = bridgeStatus({ config, fs })
  if (existing.running) {
    return { started: false, alreadyRunning: true, ...existing }
  }

  fs.mkdirSync(config.telegramHome, { recursive: true })
  const outFd = fs.openSync(config.bridgeLogPath, 'a')
  const args = [
    scriptPath,
    'bridge',
    'start',
    '--foreground',
    '--config',
    config.configPath,
  ]

  let exitedCode = null
  const child = spawnImpl(process.execPath, args, {
    detached: true,
    stdio: ['ignore', outFd, outFd],
    env: process.env,
  })
  if (typeof child?.on === 'function') {
    child.on('exit', (code) => {
      exitedCode = code ?? 1
    })
  }
  child.unref()
  fs.closeSync(outFd)

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const cur = bridgeStatus({ config, fs })
    if (cur.running) {
      return { started: true, ...cur }
    }
    if (exitedCode !== null) {
      const tail = readLogTail(config.bridgeLogPath, fs)
      throw new Error(
        `Telegram bridge exited (${exitedCode})${tail ? `: ${tail}` : ` (see ${config.bridgeLogPath})`}`,
      )
    }
    await sleep(60)
  }

  const tail = readLogTail(config.bridgeLogPath, fs)
  throw new Error(
    `Telegram bridge did not become ready within ${timeoutMs}ms${tail ? `: ${tail}` : ` (see ${config.bridgeLogPath})`}`,
  )
}

const stopBridge = async ({
  config,
  fs = defaultFs,
  timeoutMs = 4000,
} = {}) => {
  const cur = bridgeStatus({ config, fs })
  if (!cur.running || !cur.pid) {
    if (fs.existsSync(config.bridgePidPath)) {
      try {
        fs.unlinkSync(config.bridgePidPath)
      } catch {}
    }
    return { stopped: false, reason: 'not running' }
  }
  try {
    process.kill(cur.pid, 'SIGTERM')
  } catch {}
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAlive(cur.pid)) {
      return { stopped: true, pid: cur.pid }
    }
    await sleep(60)
  }
  try {
    process.kill(cur.pid, 'SIGKILL')
  } catch {}
  return { stopped: true, pid: cur.pid, killed: true }
}

module.exports = {
  isPidAlive,
  bridgeStatus,
  runBridgeForeground,
  startBridgeBackground,
  stopBridge,
}
