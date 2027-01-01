const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const YAML = require('yaml')
const { EventsClient } = require('./client')
const { isPidAlive } = require('./daemonManager')
const { buildEventPredicate } = require('./predicate')
const { discoverSkillManifests } = require('./manifests')
const {
  DEFAULT_REPLAY_LOOKBACK_MS,
  defaultSpawnStream,
  emitConversationRead,
  findUnreadInteractions,
} = require('./readAck')

const defaultExecFile = (bin, args, opts = {}) =>
  new Promise((resolve) => {
    const child = execFile(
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
    if (opts.input && child.stdin) {
      child.stdin.end(String(opts.input))
    }
  })

const resolveHooksDir = (hooksPath, hooksDir = null) =>
  hooksDir || (hooksPath ? path.join(path.dirname(hooksPath), 'hooks') : null)

const resolveEnvValue = (val, env = process.env) => {
  if (val && typeof val === 'object' && typeof val.env === 'string') {
    const k = val.env.trim().replace(/^\$/, '')
    return k ? env[k] || '' : ''
  }
  return val === undefined || val === null ? '' : String(val)
}

const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const readSubscriptionsYaml = (hooksPath, fs = defaultFs) => {
  if (!hooksPath || !fs.existsSync(hooksPath)) return []
  try {
    const raw = fs.readFileSync(hooksPath, 'utf8')
    const parsed = YAML.parse(raw)
    return Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : []
  } catch {
    return []
  }
}

const readHooksDir = (hooksDir, fs = defaultFs) => {
  if (!hooksDir || !fs.existsSync(hooksDir)) return []
  try {
    const files = fs
      .readdirSync(hooksDir)
      .filter((f) => /\.ya?ml$/i.test(f))
      .sort()
    const rules = []
    for (const file of files) {
      try {
        const parsed = YAML.parse(
          fs.readFileSync(path.join(hooksDir, file), 'utf8'),
        )
        if (parsed && typeof parsed === 'object' && parsed.id) {
          rules.push(parsed)
        }
      } catch {}
    }
    return rules
  } catch {
    return []
  }
}

const loadHooks = (hooksPath, fs = defaultFs, { hooksDir = null } = {}) => {
  const dir = resolveHooksDir(hooksPath, hooksDir)
  const map = new Map()
  for (const h of readSubscriptionsYaml(hooksPath, fs)) {
    if (h?.id) map.set(h.id, h)
  }
  for (const h of readHooksDir(dir, fs)) {
    if (h?.id) map.set(h.id, h)
  }
  return Array.from(map.values())
}

const saveHooks = (hooksPath, hooks = [], fs = defaultFs) => {
  fs.mkdirSync(path.dirname(hooksPath), { recursive: true })
  fs.writeFileSync(hooksPath, YAML.stringify({ subscriptions: hooks }), 'utf8')
}

const getHookFilePath = ({
  hooksPath,
  hooksDir = null,
  id,
  fs = defaultFs,
}) => {
  const dir = resolveHooksDir(hooksPath, hooksDir)
  if (!dir) return hooksPath
  const direct = path.join(dir, `${toSlug(id) || id}.yaml`)
  if (fs.existsSync(direct)) return direct
  return fs.existsSync(hooksPath) ? hooksPath : direct
}

const saveHookRule = ({
  hooksPath,
  hooksDir = null,
  hook,
  origId = null,
  fs = defaultFs,
}) => {
  if (!hook?.id) throw new Error('Hook requires --id <name>')
  const dir = resolveHooksDir(hooksPath, hooksDir)
  fs.mkdirSync(dir, { recursive: true })

  if (origId && origId !== hook.id) {
    removeHook({ hooksPath, hooksDir: dir, id: origId, fs })
  }
  const existingSubs = readSubscriptionsYaml(hooksPath, fs)
  if (existingSubs.some((h) => h.id === hook.id)) {
    saveHooks(
      hooksPath,
      existingSubs.filter((h) => h.id !== hook.id),
      fs,
    )
  }
  const filePath = path.join(dir, `${toSlug(hook.id) || hook.id}.yaml`)
  fs.writeFileSync(filePath, YAML.stringify(hook), 'utf8')
  return { hook, filePath }
}

const addHook = ({ hooksPath, hook, fs = defaultFs }) => {
  if (!hook?.id) throw new Error('Hook requires --id <name>')
  const existing = readSubscriptionsYaml(hooksPath, fs).filter(
    (h) => h.id !== hook.id,
  )
  const next = [...existing, hook]
  saveHooks(hooksPath, next, fs)
  return hook
}

const removeHook = ({ hooksPath, hooksDir = null, id, fs = defaultFs }) => {
  let removed = false
  const existing = readSubscriptionsYaml(hooksPath, fs)
  const next = existing.filter((h) => h.id !== id)
  if (next.length !== existing.length) {
    saveHooks(hooksPath, next, fs)
    removed = true
  }
  const dir = resolveHooksDir(hooksPath, hooksDir)
  if (dir && fs.existsSync(dir)) {
    for (const ext of ['.yaml', '.yml']) {
      const candidate = path.join(dir, `${toSlug(id) || id}${ext}`)
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate)
        removed = true
      }
    }
    try {
      for (const file of fs.readdirSync(dir)) {
        if (!/\.ya?ml$/i.test(file)) continue
        const full = path.join(dir, file)
        const parsed = YAML.parse(fs.readFileSync(full, 'utf8'))
        if (parsed?.id === id) {
          fs.unlinkSync(full)
          removed = true
        }
      }
    } catch {}
  }
  return removed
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

const findManifestHandler = (qualifiedId, manifests = []) => {
  for (const m of manifests) {
    for (const h of m.handlers || []) {
      if (h.qualifiedId === qualifiedId) return h
    }
  }
  return null
}

const dispatchHookEvent = async ({
  hook,
  event,
  manifests = null,
  execImpl = defaultExecFile,
  dispatchStreamImpl = null,
  eventsClient = null,
  pageBin = 'page',
  clientFactory = EventsClient,
  env = process.env,
  stdout = () => {},
} = {}) => {
  if (hook.enabled === false) {
    return { action: 'disabled' }
  }
  if (!matchesHookFilter(hook, event)) {
    return { action: 'skipped' }
  }

  const agent = hook.params?.agent || hook.agent || hook.follow
  if (hook.handler === 'agent' || agent) {
    const rawMode = String(
      hook.params?.mode || hook.mode || 'follow',
    ).toLowerCase()
    const mode = ['follow', 'steer', 'interrupt'].includes(rawMode)
      ? rawMode
      : 'follow'
    const args = [`agents.${toSlug(agent) || agent}`, mode]
    const ctxTpl = hook.params?.context ?? hook.context
    if (ctxTpl) {
      const ctx = interpolateEventTemplate(ctxTpl, event)
      if (ctx) args.push('--context', ctx)
    }
    const promptTpl = hook.params?.prompt ?? hook.prompt
    const message = promptTpl
      ? interpolateEventTemplate(promptTpl, event)
      : formatEventEnvelope(event)

    const p = event?.payload || {}
    const trackComsRead =
      event?.type === 'coms.interaction.emitted' &&
      Boolean(hook.recipientChannelId) &&
      Boolean(p.conversationId) &&
      Boolean(p.id) &&
      (mode === 'follow' || mode === 'steer')

    if (!trackComsRead) {
      args.push(message)
      const res = await execImpl(pageBin, args)
      return { action: mode, agent, exitCode: res.exitCode }
    }

    const streamArgs = [
      ...args,
      message,
      '--await',
      '--stream-events',
      '--json',
    ]
    let readAcked = false
    const ackRead = () => {
      if (readAcked || !eventsClient) return
      readAcked = true
      emitConversationRead({
        eventsClient,
        conversationId: p.conversationId,
        channelId: hook.recipientChannelId,
        interactionId: p.id,
      }).catch(() => {})
    }

    let res
    if (dispatchStreamImpl || execImpl === defaultExecFile) {
      const streamFn = dispatchStreamImpl || defaultSpawnStream
      res = await streamFn({
        bin: pageBin,
        args: streamArgs,
        onEventLine: (evt) => {
          if (evt && evt.event === 'persisted') ackRead()
        },
      })
    } else {
      res = await execImpl(pageBin, [...args, message])
    }

    if (res?.exitCode === 0) {
      try {
        const parsed = JSON.parse(String(res.stdout || '').trim())
        if (parsed?.persisted) ackRead()
      } catch {}
    }

    return { action: mode, agent, exitCode: res?.exitCode ?? 1, readAcked }
  }

  if (hook.handler && String(hook.handler).startsWith('skill:')) {
    const list = manifests || discoverSkillManifests()
    const handlerDef = findManifestHandler(hook.handler, list)
    if (!handlerDef) {
      throw new Error(`Unknown skill event handler: ${hook.handler}`)
    }
    const resolvedParams = {}
    for (const [k, v] of Object.entries(hook.params || {})) {
      resolvedParams[k] =
        typeof v === 'string' ? interpolateEventTemplate(v, event) : v
    }
    const eventJson = JSON.stringify(event)
    const isJs = /\.c?js$/i.test(handlerDef.absScript)
    const bin = isJs ? process.execPath : handlerDef.absScript
    const args = [
      ...(isJs ? [handlerDef.absScript] : []),
      '--params',
      JSON.stringify(resolvedParams),
      '--event',
      eventJson,
    ]
    const res = await execImpl(bin, args, { input: eventJson })
    return {
      action: 'skill',
      handler: hook.handler,
      exitCode: res.exitCode,
    }
  }

  const forward = hook.params?.endpoint || hook.forward
  if (hook.handler === 'forward' || forward) {
    const rawToken =
      hook.params?.token !== undefined ? hook.params.token : hook.forwardToken
    const remote = clientFactory({
      endpoint: forward,
      token: resolveEnvValue(rawToken, env),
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
    return { action: 'forward', endpoint: forward, status: receipt.status }
  }

  const execCmd = hook.params?.command || hook.exec
  if (hook.handler === 'exec' || execCmd) {
    const eventJson = JSON.stringify(event)
    const hasShell = /\s|[|&;<>()$`"']/.test(String(execCmd))
    const res = hasShell
      ? await execImpl('/bin/sh', ['-c', String(execCmd)], { input: eventJson })
      : await execImpl(String(execCmd), [eventJson], { input: eventJson })
    return { action: 'exec', command: execCmd, exitCode: res.exitCode }
  }

  stdout(`${JSON.stringify(event)}\n`)
  return { action: 'jsonl' }
}

const startHookStreams = ({
  hooks = [],
  client,
  manifests = null,
  execImpl = defaultExecFile,
  dispatchStreamImpl = null,
  pageBin = 'page',
  clientFactory = EventsClient,
  includeBuiltins = true,
  replayOnStart = true,
  replayLookbackMs = DEFAULT_REPLAY_LOOKBACK_MS,
  now = Date.now,
  env = process.env,
  stdout = () => {},
  stderr = () => {},
} = {}) => {
  const activeHooks = (hooks || []).filter((h) => h && h.enabled !== false)
  const resolvedManifests = manifests || discoverSkillManifests()
  let closed = false
  const seenByHook = new Map()
  const queueByHook = new Map()

  const enqueueHook = (hookId, fn) => {
    const prev = queueByHook.get(hookId) || Promise.resolve()
    const next = prev
      .then(fn)
      .catch((err) => {
        stderr(
          `[events router] hook "${hookId}" dispatch failed: ${err.message}\n`,
        )
      })
      .finally(() => {
        if (queueByHook.get(hookId) === next) queueByHook.delete(hookId)
      })
    queueByHook.set(hookId, next)
    return next
  }

  const dispatchForHook = async (hook, evt) => {
    if (closed || !evt?.id) return
    let seen = seenByHook.get(hook.id)
    if (!seen) {
      seen = new Set()
      seenByHook.set(hook.id, seen)
    }
    if (seen.has(evt.id)) return
    seen.add(evt.id)
    if (seen.size > 2000) {
      seen.delete(seen.values().next().value)
    }
    await enqueueHook(hook.id, () =>
      dispatchHookEvent({
        hook,
        event: evt,
        manifests: resolvedManifests,
        execImpl,
        dispatchStreamImpl,
        eventsClient: client,
        pageBin,
        clientFactory,
        env,
        stdout,
      }),
    )
  }

  const handles = activeHooks.map((hook) => {
    const predicate = buildEventPredicate({
      type: hook.type || null,
      where: hook.where || [],
      predicate: hook.predicate || null,
    })
    return client.subscribe({
      id: hook.id,
      predicate,
      from: hook.from || 'now',
      onEvent: (evt) => dispatchForHook(hook, evt),
      onError: (err) => {
        stderr(
          `[events router] hook "${hook.id}" stream error: ${err.message}\n`,
        )
      },
    })
  })

  if (replayOnStart && client) {
    const comsHooks = activeHooks.filter(
      (h) =>
        h.type === 'coms.interaction.emitted' &&
        h.recipientChannelId &&
        (h.from || 'now') === 'now',
    )
    if (comsHooks.length > 0) {
      const targetChannelIds = comsHooks.map((h) => h.recipientChannelId)
      findUnreadInteractions({
        eventsClient: client,
        targetChannelIds,
        lookbackMs: replayLookbackMs,
        now,
      })
        .then(async (missed) => {
          for (const evt of missed) {
            if (closed) break
            for (const hook of comsHooks) {
              if (closed) break
              await dispatchForHook(hook, evt)
            }
          }
        })
        .catch((err) => {
          stderr(`[events router] replay warning: ${err.message}\n`)
        })
    }
  }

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
      closed = true
      for (const h of handles) h.close()
    },
    count: activeHooks.length,
  }
}

const computeHooksSnapshot = ({ hooksPath, hooksDir, fs = defaultFs }) =>
  JSON.stringify(loadHooks(hooksPath, fs, { hooksDir }))

const runRouterForeground = ({
  config,
  clientFactory = EventsClient,
  execImpl = defaultExecFile,
  pageBin = 'page',
  fs = defaultFs,
  stdout = () => {},
  stderr = () => {},
  signal,
  watchIntervalMs = 1000,
} = {}) => {
  fs.mkdirSync(config.eventsHome, { recursive: true })
  fs.writeFileSync(config.routerPidPath, String(process.pid), 'utf8')

  const client = clientFactory({
    endpoint: config.endpoint,
    token: config.token,
  })
  const hooksDir = resolveHooksDir(config.hooksPath, config.hooksDir)
  let snapshot = computeHooksSnapshot({
    hooksPath: config.hooksPath,
    hooksDir,
    fs,
  })
  let streams = startHookStreams({
    hooks: JSON.parse(snapshot),
    client,
    execImpl,
    pageBin,
    clientFactory,
    stdout,
    stderr,
  })

  const reloadIfChanged = () => {
    try {
      const nextSnapshot = computeHooksSnapshot({
        hooksPath: config.hooksPath,
        hooksDir,
        fs,
      })
      if (nextSnapshot === snapshot) return
      snapshot = nextSnapshot
      streams.close()
      streams = startHookStreams({
        hooks: JSON.parse(snapshot),
        client,
        execImpl,
        pageBin,
        clientFactory,
        stdout,
        stderr,
      })
      stdout(`[events router] reloaded ${streams.count} hook(s)\n`)
    } catch (err) {
      stderr(`[events router] reload error: ${err.message}\n`)
    }
  }

  const watchers = []
  for (const dir of [config.eventsHome, hooksDir]) {
    if (!dir || !fs.existsSync(dir)) continue
    try {
      watchers.push(fs.watch(dir, () => reloadIfChanged()))
    } catch {}
  }
  const pollTimer = setInterval(reloadIfChanged, watchIntervalMs)
  pollTimer.unref?.()

  return new Promise((resolve) => {
    let done = false
    const stop = () => {
      if (done) return
      done = true
      clearInterval(pollTimer)
      for (const w of watchers) {
        try {
          w.close()
        } catch {}
      }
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

const ensureRouterIfHooks = ({
  config,
  scriptPath,
  fs = defaultFs,
  spawnImpl = spawn,
} = {}) => {
  if (!scriptPath || !fs.existsSync(scriptPath)) {
    return { started: false, reason: 'missing_script' }
  }
  const hooks = loadHooks(config.hooksPath, fs, { hooksDir: config.hooksDir })
  if (!hooks.some((h) => h.enabled !== false)) {
    return { started: false, reason: 'no_enabled_hooks' }
  }
  return startRouterBackground({ config, scriptPath, fs, spawnImpl })
}

module.exports = {
  resolveHooksDir,
  resolveEnvValue,
  loadHooks,
  saveHooks,
  getHookFilePath,
  saveHookRule,
  addHook,
  removeHook,
  interpolateEventTemplate,
  formatEventEnvelope,
  matchesHookFilter,
  dispatchHookEvent,
  startHookStreams,
  runRouterForeground,
  routerStatus,
  startRouterBackground,
  stopRouter,
  ensureRouterIfHooks,
}
