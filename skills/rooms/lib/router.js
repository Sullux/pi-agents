const defaultFs = require('node:fs')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { toSlug } = require('./config')
const { subscribeEventsSse } = require('./eventsClient')
const { RoomStore } = require('./store')

const DEFAULT_ROOMS_SCRIPT = path.resolve(__dirname, '../scripts/rooms.js')

const defaultExecFile = (bin, args) =>
  new Promise((resolve) => {
    execFile(
      bin,
      args,
      { maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            exitCode: typeof err.code === 'number' ? err.code : 1,
            stdout: stdout || '',
            stderr: stderr || err.message,
          })
          return
        }
        resolve({ exitCode: 0, stdout: stdout || '', stderr: stderr || '' })
      },
    )
  })

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const routerStatus = ({ config, fs = defaultFs } = {}) => {
  let pid = null
  if (fs.existsSync(config.routerPidPath)) {
    const parsed = Number(fs.readFileSync(config.routerPidPath, 'utf8').trim())
    if (Number.isInteger(parsed) && parsed > 0 && isPidAlive(parsed)) {
      pid = parsed
    }
  }
  return {
    running: Boolean(pid),
    pid,
    pidPath: config.routerPidPath,
    logPath: config.routerLogPath,
  }
}

const ensureRoomContext = async ({
  agentSlug,
  roomId,
  pageBin = 'page',
  execImpl = defaultExecFile,
}) => {
  const ctxName = `room:${roomId}`
  const ctxSlug = toSlug(ctxName)
  const check = await execImpl(pageBin, [
    `agents.${agentSlug}.contexts.${ctxSlug}`,
    'get',
    '--json',
  ])
  if (check.exitCode === 0) return { created: false, context: ctxName }
  const add = await execImpl(pageBin, [
    `agents.${agentSlug}.contexts`,
    'add',
    ctxName,
    '--json',
  ])
  if (add.exitCode !== 0) {
    throw new Error(
      `Failed to ensure context '${ctxName}' for '${agentSlug}': ${add.stderr || add.stdout}`,
    )
  }
  return { created: true, context: ctxName }
}

const resolveTargetsForMessage = ({ room, payload }) => {
  if (!room || room.paused) return []
  const fromSlug = toSlug(payload.from || '')
  const members = (room.members || []).map((m) => toSlug(m)).filter(Boolean)
  const explicitTo = Array.isArray(payload.to)
    ? payload.to.map((x) => toSlug(x) || String(x).trim()).filter(Boolean)
    : []

  if (payload.askHuman && explicitTo.length === 0 && fromSlug !== 'human') {
    return []
  }

  const isBroadcast =
    explicitTo.length === 0 ||
    explicitTo.includes('*') ||
    explicitTo.includes('all')

  if (isBroadcast) {
    return members.filter((m) => m !== fromSlug)
  }

  return members.filter((m) => m !== fromSlug && explicitTo.includes(m))
}

const buildPullCommand = ({
  roomId,
  agentSlug,
  config,
  roomsScriptPath = DEFAULT_ROOMS_SCRIPT,
}) => {
  const parts = [
    JSON.stringify(process.execPath),
    JSON.stringify(roomsScriptPath),
    'pull',
    JSON.stringify(roomId),
    '--agent',
    JSON.stringify(agentSlug),
    '--dir',
    JSON.stringify(config.roomsHome),
    '--events-dir',
    JSON.stringify(config.eventsHome),
    '--json',
  ]
  return parts.join(' ')
}

const dispatchRoomMessage = async ({
  event,
  store,
  config,
  pageBin = 'page',
  roomsScriptPath = DEFAULT_ROOMS_SCRIPT,
  execImpl = defaultExecFile,
  stderr = () => {},
} = {}) => {
  if (!event || event.type !== 'room.message.posted') return []
  const p = event.payload || {}
  const roomId = toSlug(p.roomId || '')
  if (!roomId) return []

  const room = await store.getRoom(roomId)
  const targets = resolveTargetsForMessage({ room, payload: p })
  const results = []

  for (const agentSlug of targets) {
    try {
      const pullCmd = buildPullCommand({
        roomId,
        agentSlug,
        config,
        roomsScriptPath,
      })
      const res = await execImpl(pageBin, [
        `agents.${agentSlug}`,
        'follow',
        '--coalesce',
        `room:${roomId}`,
        '--pull-cmd',
        pullCmd,
      ])
      results.push({ agent: agentSlug, exitCode: res.exitCode })
    } catch (err) {
      stderr(`[rooms router] wake failed (${agentSlug}): ${err.message}\n`)
      results.push({ agent: agentSlug, exitCode: 1, error: err.message })
    }
  }

  return results
}

const runRoomRouterForeground = async ({
  config,
  store: storeArg = null,
  pageBin = 'page',
  roomsScriptPath = DEFAULT_ROOMS_SCRIPT,
  execImpl = defaultExecFile,
  from = 'now',
  signal = null,
  fs = defaultFs,
  stdout = () => {},
  stderr = () => {},
} = {}) => {
  fs.mkdirSync(config.roomsHome, { recursive: true })
  fs.writeFileSync(config.routerPidPath, String(process.pid), 'utf8')

  const store = storeArg || RoomStore({ config })
  const seen = new Set()

  const sub = subscribeEventsSse({
    endpoint: config.endpoint,
    token: config.token,
    predicate: { '.type': 'room.message.posted' },
    from,
    onEvent: async (evt) => {
      if (!evt?.id || seen.has(evt.id)) return
      seen.add(evt.id)
      if (seen.size > 2000) {
        const first = seen.values().next().value
        seen.delete(first)
      }
      await dispatchRoomMessage({
        event: evt,
        store,
        config,
        pageBin,
        roomsScriptPath,
        execImpl,
        stderr,
      })
    },
    onError: (err) => {
      stderr(`[rooms router] SSE error: ${err.message}\n`)
    },
  })

  stdout(`Rooms router listening on ${config.endpoint} (pid ${process.pid})\n`)

  return new Promise((resolve) => {
    const cleanup = () => {
      sub.close()
      if (!storeArg) store.close()
      try {
        if (fs.existsSync(config.routerPidPath)) {
          const cur = Number(
            fs.readFileSync(config.routerPidPath, 'utf8').trim(),
          )
          if (cur === process.pid) fs.unlinkSync(config.routerPidPath)
        }
      } catch {}
      resolve({ stopped: true })
    }

    if (signal) {
      if (signal.aborted) {
        cleanup()
        return
      }
      signal.addEventListener('abort', cleanup, { once: true })
    }
    process.once('SIGINT', cleanup)
    process.once('SIGTERM', cleanup)
  })
}

const startRouterBackground = async ({
  config,
  scriptPath = DEFAULT_ROOMS_SCRIPT,
  spawnImpl = spawn,
  fs = defaultFs,
} = {}) => {
  const cur = routerStatus({ config, fs })
  if (cur.running) return { alreadyRunning: true, ...cur }

  fs.mkdirSync(config.roomsHome, { recursive: true })
  const logFd = fs.openSync(config.routerLogPath, 'a')
  const child = spawnImpl(
    process.execPath,
    [
      scriptPath,
      'router',
      'start',
      '--foreground',
      '--dir',
      config.roomsHome,
      '--events-dir',
      config.eventsHome,
    ],
    {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: process.env,
    },
  )
  child.unref()
  fs.closeSync(logFd)

  const deadline = Date.now() + 2500
  while (Date.now() < deadline) {
    const st = routerStatus({ config, fs })
    if (st.running) return { started: true, ...st }
    await new Promise((r) => setTimeout(r, 50))
  }
  return { started: true, ...routerStatus({ config, fs }) }
}

const stopRouter = ({ config, fs = defaultFs } = {}) => {
  const cur = routerStatus({ config, fs })
  if (!cur.running || !cur.pid) return { stopped: false, wasRunning: false }
  try {
    process.kill(cur.pid, 'SIGTERM')
  } catch {}
  try {
    if (fs.existsSync(config.routerPidPath)) fs.unlinkSync(config.routerPidPath)
  } catch {}
  return { stopped: true, wasRunning: true, pid: cur.pid }
}

module.exports = {
  routerStatus,
  ensureRoomContext,
  resolveTargetsForMessage,
  buildPullCommand,
  dispatchRoomMessage,
  runRoomRouterForeground,
  startRouterBackground,
  stopRouter,
}
