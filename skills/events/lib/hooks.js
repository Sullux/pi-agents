const defaultFs = require('node:fs')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const YAML = require('yaml')
const { EventsClient } = require('./client')
const { isPidAlive } = require('./daemonManager')
const { buildEventPredicate } = require('./predicate')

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

const loadHooks = (hooksPath, fs = defaultFs) => {
  if (!hooksPath || !fs.existsSync(hooksPath)) return []
  const raw = fs.readFileSync(hooksPath, 'utf8')
  const parsed = YAML.parse(raw)
  return Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : []
}

const saveHooks = (hooksPath, hooks = [], fs = defaultFs) => {
  fs.mkdirSync(path.dirname(hooksPath), { recursive: true })
  fs.writeFileSync(hooksPath, YAML.stringify({ subscriptions: hooks }), 'utf8')
}

const addHook = ({ hooksPath, hook, fs = defaultFs }) => {
  if (!hook?.id) throw new Error('Hook requires --id <name>')
  const existing = loadHooks(hooksPath, fs).filter((h) => h.id !== hook.id)
  const next = [...existing, hook]
  saveHooks(hooksPath, next, fs)
  return hook
}

const removeHook = ({ hooksPath, id, fs = defaultFs }) => {
  const existing = loadHooks(hooksPath, fs)
  const next = existing.filter((h) => h.id !== id)
  if (next.length === existing.length) return false
  saveHooks(hooksPath, next, fs)
  return true
}

const getNestedValue = (obj, dotPath) => {
  const parts = String(dotPath || '')
    .split('.')
    .filter(Boolean)
  let cur = obj
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object')
      return undefined
    cur = cur[part]
  }
  return cur
}

const interpolateEventTemplate = (template = '', event = {}) =>
  String(template || '').replace(/\{\{([^}]+)\}\}/g, (_, rawPath) => {
    const key = rawPath.trim()
    const direct = getNestedValue(event, key)
    if (direct !== undefined && direct !== null) return String(direct)
    const fromPayload = getNestedValue(event.payload || {}, key)
    if (fromPayload !== undefined && fromPayload !== null)
      return String(fromPayload)
    return ''
  })

const formatEventEnvelope = (event = {}) => {
  const doc = {
    event: `${event.type || 'unknown'}@${event.version || '1.0.0'}`,
    id: event.id || '',
    timestamp: event.timestamp || '',
    ...(event.partitionKey ? { partitionKey: event.partitionKey } : {}),
    payload: event.payload || {},
  }
  return `[EVENT ${doc.event}]\n${YAML.stringify(doc).trimEnd()}`
}

const matchesHookFilter = (hook = {}, event = {}) => {
  const payload = event.payload || {}
  if (hook.recipientChannelId) {
    const recipients = Array.isArray(payload.recipients)
      ? payload.recipients
      : []
    const matched = recipients.some(
      (r) => r && r.channelId === hook.recipientChannelId,
    )
    if (!matched) return false
  }
  if (Array.isArray(hook.tags) && hook.tags.length > 0) {
    const evtTags = new Set(Array.isArray(payload.tags) ? payload.tags : [])
    if (!hook.tags.every((t) => evtTags.has(t))) return false
  }
  return true
}

const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const dispatchHookEvent = async ({
  hook,
  event,
  execImpl = defaultExecFile,
  pageBin = 'page',
  clientFactory = EventsClient,
  stdout = () => {},
} = {}) => {
  if (!matchesHookFilter(hook, event)) {
    return { action: 'skipped' }
  }
  if (hook.follow) {
    const args = [`agents.${toSlug(hook.follow) || hook.follow}`, 'follow']
    if (hook.context) {
      const ctx = interpolateEventTemplate(hook.context, event)
      if (ctx) args.push('--context', ctx)
    }
    const message = hook.prompt
      ? interpolateEventTemplate(hook.prompt, event)
      : formatEventEnvelope(event)
    args.push(message)
    const res = await execImpl(pageBin, args)
    return { action: 'follow', agent: hook.follow, exitCode: res.exitCode }
  }

  if (hook.forward) {
    const remote = clientFactory({
      endpoint: hook.forward,
      token: hook.forwardToken || '',
    })
    const receipt = await remote.emit({
      id: event.id,
      type: event.type,
      version: event.version || '1.0.0',
      partitionKey: event.partitionKey,
      deduplicationId: event.deduplicationId || event.id,
      timestamp: event.timestamp,
      payload: event.payload || {},
    })
    return { action: 'forward', endpoint: hook.forward, status: receipt.status }
  }

  if (hook.exec) {
    const res = await execImpl(hook.exec, [JSON.stringify(event)])
    return { action: 'exec', command: hook.exec, exitCode: res.exitCode }
  }

  stdout(`${JSON.stringify(event)}\n`)
  return { action: 'jsonl' }
}

const startHookStreams = ({
  hooks = [],
  client,
  execImpl = defaultExecFile,
  pageBin = 'page',
  clientFactory = EventsClient,
  includeBuiltins = true,
  stdout = () => {},
  stderr = () => {},
} = {}) => {
  const handles = hooks.map((hook) => {
    const predicate = buildEventPredicate({
      type: hook.type || null,
      where: hook.where || [],
      predicate: hook.predicate || null,
    })
    return client.subscribe({
      id: hook.id,
      predicate,
      from: hook.from || 'now',
      onEvent: async (evt) => {
        try {
          await dispatchHookEvent({
            hook,
            event: evt,
            execImpl,
            pageBin,
            clientFactory,
            stdout,
          })
        } catch (err) {
          stderr(
            `[events router] hook "${hook.id}" dispatch failed: ${err.message}\n`,
          )
        }
      },
      onError: (err) => {
        stderr(
          `[events router] hook "${hook.id}" stream error: ${err.message}\n`,
        )
      },
    })
  })

  if (includeBuiltins && client) {
    handles.push(
      client.subscribe({
        id: 'builtin-timer-follow',
        predicate: { '.type': 'timer.follow.requested' },
        from: 'now',
        onEvent: async (evt) => {
          const p = evt.payload || {}
          if (!p.follow || !p.message) return
          const args = [`agents.${toSlug(p.follow) || p.follow}`, 'follow']
          if (p.context) args.push('--context', String(p.context))
          args.push(String(p.message))
          await execImpl(pageBin, args)
        },
        onError: (err) => {
          stderr(`[events router] builtin-timer-follow error: ${err.message}\n`)
        },
      }),
    )
    handles.push(
      client.subscribe({
        id: 'builtin-timer-exec',
        predicate: { '.type': 'timer.exec.requested' },
        from: 'now',
        onEvent: async (evt) => {
          const p = evt.payload || {}
          if (!p.cmd) return
          await execImpl('/bin/sh', ['-c', String(p.cmd)])
        },
        onError: (err) => {
          stderr(`[events router] builtin-timer-exec error: ${err.message}\n`)
        },
      }),
    )
  }

  return {
    close: () => {
      for (const h of handles) h.close()
    },
    count: hooks.length,
  }
}

const runRouterForeground = ({
  config,
  clientFactory = EventsClient,
  execImpl = defaultExecFile,
  pageBin = 'page',
  fs = defaultFs,
  stdout = () => {},
  stderr = () => {},
  signal,
} = {}) => {
  const hooks = loadHooks(config.hooksPath, fs)
  fs.mkdirSync(config.eventsHome, { recursive: true })
  fs.writeFileSync(config.routerPidPath, String(process.pid), 'utf8')

  const client = clientFactory({
    endpoint: config.endpoint,
    token: config.token,
  })
  const streams = startHookStreams({
    hooks,
    client,
    execImpl,
    pageBin,
    clientFactory,
    stdout,
    stderr,
  })

  return new Promise((resolve) => {
    let done = false
    const stop = () => {
      if (done) return
      done = true
      streams.close()
      if (fs.existsSync(config.routerPidPath)) {
        try {
          if (
            Number(fs.readFileSync(config.routerPidPath, 'utf8').trim()) ===
            process.pid
          ) {
            fs.unlinkSync(config.routerPidPath)
          }
        } catch {}
      }
      resolve({ stopped: true, count: streams.count })
    }
    if (signal) signal.addEventListener('abort', stop, { once: true })
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}

const routerStatus = ({ config, fs = defaultFs }) => {
  if (!fs.existsSync(config.routerPidPath)) {
    return { running: false, pid: null }
  }
  const pid = Number(fs.readFileSync(config.routerPidPath, 'utf8').trim())
  return {
    running: Number.isInteger(pid) && pid > 0 && isPidAlive(pid),
    pid: Number.isInteger(pid) ? pid : null,
  }
}

const startRouterBackground = ({
  config,
  scriptPath,
  fs = defaultFs,
  spawnImpl = spawn,
} = {}) => {
  const cur = routerStatus({ config, fs })
  if (cur.running) return { started: false, alreadyRunning: true, ...cur }
  fs.mkdirSync(config.eventsHome, { recursive: true })
  const logFd = fs.openSync(path.join(config.eventsHome, 'router.log'), 'a')
  const child = spawnImpl(
    process.execPath,
    [scriptPath, 'router', 'start', '--foreground', '--dir', config.eventsHome],
    {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: process.env,
    },
  )
  child.unref()
  fs.closeSync(logFd)
  return { started: true, pid: child.pid }
}

const stopRouter = ({
  config,
  fs = defaultFs,
  killImpl = process.kill,
} = {}) => {
  const cur = routerStatus({ config, fs })
  if (!cur.running || !cur.pid) return { stopped: false, reason: 'not_running' }
  try {
    killImpl(cur.pid, 'SIGTERM')
  } catch (err) {
    return { stopped: false, reason: err.message }
  }
  return { stopped: true, pid: cur.pid }
}

module.exports = {
  loadHooks,
  saveHooks,
  addHook,
  removeHook,
  matchesHookFilter,
  interpolateEventTemplate,
  formatEventEnvelope,
  dispatchHookEvent,
  startHookStreams,
  runRouterForeground,
  routerStatus,
  startRouterBackground,
  stopRouter,
}
