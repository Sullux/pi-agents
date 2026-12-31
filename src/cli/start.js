const defaultFs = require('node:fs')
const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { startAgentSession } = require('../runtime/agentSession')
const { launchAgentRuntime } = require('../runtime/wakeAgent')
const { toSlug } = require('../slug')

const resolveAgentId = (loader, agentRef) =>
  loader.agent?.resolveId ? loader.agent.resolveId(agentRef) : agentRef

const handleStartCommand = async ({
  agentRef,
  flags,
  loader,
  contextManager,
  tracker,
  startImpl = startAgentSession,
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  if (!agentRef) {
    stderr(
      'Usage: page agents.<slug> start [--context <ctx>] [--cwd <path>] [--interactive] [--model <m>] [--thinking <t>] [--json]',
    )
    return 1
  }

  let agentId = resolveAgentId(loader, agentRef)
  const sys = loader.getSystemConfig ? loader.getSystemConfig() : {}
  let ag = loader.agent?.load ? loader.agent.load(agentId) : undefined

  if (!ag && loader.agent) {
    const payload = {
      ...(flags.template ? { template: flags.template } : {}),
      ...(flags.model
        ? { model: flags.model }
        : sys.defaultModel
          ? { model: sys.defaultModel }
          : {}),
      ...(flags.thinking
        ? { thinking: flags.thinking }
        : sys.defaultThinking
          ? { thinking: sys.defaultThinking }
          : {}),
      ...(flags.home ? { home: flags.home } : {}),
      env: {},
    }
    if (loader.agent.create) {
      const created = loader.agent.create(agentRef, payload)
      agentId = created.slug
      ag = created.data
    } else if (loader.agent.save) {
      loader.agent.save(agentId, payload)
      ag = loader.agent.load(agentId) || {}
    }
    if (!flags.json) {
      stdout(`[page] Agent '${agentId}' not found in profile. Registered.`)
    }
  }

  const running = tracker?.listSessions
    ? tracker.listSessions().find((s) => toSlug(s.agent) === toSlug(agentId))
    : null
  if (running) {
    stderr(
      `Error: Agent '${toSlug(agentId)}' is already running (pid: ${running.pid}).`,
    )
    return 1
  }

  let resolved
  try {
    resolved = loader.resolveAgentSettings
      ? loader.resolveAgentSettings(agentId, flags).resolved
      : { enabled: true }
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }

  if (resolved.enabled === false && !flags.force) {
    stderr(
      `Error: Agent '${toSlug(agentId)}' is disabled. Enable it with: page agents.${toSlug(agentId)} enable`,
    )
    return 1
  }

  const interactive = Boolean(flags.interactive || flags.i)

  let launched
  try {
    launched = await launchAgentRuntime({
      agentId,
      flags,
      loader,
      contextManager,
      tracker,
      interactive,
      startImpl,
      fs,
    })
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }

  const { res, context } = launched
  if (interactive && !flags.json) {
    stdout(`[page] Starting agent '${agentId}' (interactive)...`)
    if (launched.resolved.home) stdout(`[page] Home: ${launched.resolved.home}`)
    stdout(`[page] Context: ${context.slug || context.name}`)
    stdout(`[page] Working directory: ${context.cwd}`)
  }

  if (!interactive) {
    const payload = {
      ok: true,
      agent: toSlug(agentId),
      pid: res.pid || null,
      piPid: res.piPid || null,
      context: context.slug || context.name,
      cwd: context.cwd,
      socketPath: res.socketPath || null,
      logPath: res.logPath || null,
    }
    if (flags.json) {
      stdout(JSON.stringify(payload, null, 2))
      return 0
    }
    stdout(
      `Started detached agent '${payload.agent}' (pid: ${payload.pid ?? '-'}, context: ${payload.context})`,
    )
    if (payload.logPath) stdout(`Log: ${payload.logPath}`)
    return 0
  }

  return res.code === 0 ? 0 : 1
}

const handleStopCommand = ({
  agentRef,
  flags,
  loader,
  tracker,
  stdout,
  stderr,
}) => {
  const agentId = resolveAgentId(loader, agentRef)
  const res = tracker.stopSession(agentId, { kill: Boolean(flags.kill) })
  if (!res.ok) {
    stderr(`Error: ${res.error}`)
    return 1
  }
  if (flags.json) {
    stdout(
      JSON.stringify(
        { ok: true, agent: toSlug(agentId), pid: res.pid },
        null,
        2,
      ),
    )
    return 0
  }
  stdout(`Stopped agent '${toSlug(agentId)}' (pid: ${res.pid})`)
  return 0
}

const handleAgentStatusCommand = async ({
  agentRef,
  flags,
  loader,
  tracker,
  runtimeIdentity,
  clientFactory = ControlClient,
  stdout,
}) => {
  const agentId = resolveAgentId(loader, agentRef)
  const slug = toSlug(agentId)
  const session = tracker.listSessions().find((s) => toSlug(s.agent) === slug)

  let bridge = null
  if (session) {
    try {
      const socketPath = resolveControlSocketPath({
        agentsRoot: loader.agentsRoot,
        agent: agentId,
      })
      const client = clientFactory({ socketPath })
      const res = await client.request({ op: 'status' }, { timeoutMs: 400 })
      if (res?.ok) bridge = res
    } catch {}
  }

  const payload = {
    agent: slug,
    running: Boolean(session),
    pid: session?.pid || null,
    startedAt: session?.startedAt || null,
    runtime: session?.runtime || null,
    invokingRuntime: runtimeIdentity ? runtimeIdentity() : null,
    bridge,
  }

  if (flags.json) {
    stdout(JSON.stringify(payload, null, 2))
    return 0
  }

  if (!session && !bridge) {
    stdout(`Agent '${slug}' is stopped.`)
    return 0
  }

  const lines = [
    `Agent: ${slug}`,
    `State: ${bridge?.busy ? `busy (${bridge.activeOp || 'run'})` : 'idle'}`,
    `PID: ${session?.pid || '-'}`,
    `Context: ${bridge?.sessionName || session?.project || '-'}`,
    `CWD: ${bridge?.cwd || '-'}`,
    `Queue Depth: ${bridge?.queueDepth ?? 0}`,
    `Runtime: ${session?.runtime?.commit || '-'}`,
  ]
  if (Array.isArray(bridge?.queue) && bridge.queue.length) {
    for (const q of bridge.queue) {
      lines.push(`  #${q.position} [${q.op}] ${q.preview}`)
    }
  }
  stdout(lines.join('\n'))
  return 0
}

module.exports = {
  handleStartCommand,
  handleStopCommand,
  handleAgentStatusCommand,
}
