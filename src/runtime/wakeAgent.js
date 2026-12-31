const defaultFs = require('node:fs')
const path = require('node:path')
const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { resolveAgentContext, startAgentSession } = require('./agentSession')
const { toSlug } = require('../slug')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const buildAgentIdentityInstruction = (slug, resolved = {}) => {
  const displayName = resolved.name || slug
  const desc = resolved.description ? ` (${resolved.description})` : ''
  return `Your agent ID/slug is '${slug}' and your given name is '${displayName}'${desc}. Use '${slug}' in CLI/control calls and '${displayName}' when addressed by name.`
}

const launchAgentRuntime = async ({
  agentId,
  flags = {},
  loader,
  contextManager,
  tracker,
  interactive = false,
  startImpl = startAgentSession,
  fs = defaultFs,
} = {}) => {
  const sys = loader?.getSystemConfig ? loader.getSystemConfig() : {}
  const ag = loader?.agent?.load ? loader.agent.load(agentId) : undefined

  const resolved = loader?.resolveAgentSettings
    ? loader.resolveAgentSettings(agentId, flags).resolved
    : {
        name: ag?.name || agentId,
        description: ag?.description || null,
        enabled: ag?.enabled !== false,
        idleTimeoutMs: 10 * 60 * 1000,
        model: flags.model || ag?.model || sys.defaultModel,
        thinking: flags.thinking || ag?.thinking || sys.defaultThinking,
        home: flags.home || ag?.home || null,
        context: flags.context || ag?.context || null,
        cwd: flags.cwd || ag?.cwd || null,
        skills: [],
        extensions: [],
        contextRoots: [],
        instructions: [],
        env: { ...(ag?.env || {}) },
        compaction: {
          thresholdTokens: ag?.compactTokens,
          thresholdPercent: ag?.compactPercent,
          preserve: [],
        },
      }

  if (resolved.home && !fs.existsSync(resolved.home) && fs.mkdirSync) {
    fs.mkdirSync(resolved.home, { recursive: true })
  }

  let syncedLinks = null
  if (loader?.syncAgentLinks) {
    syncedLinks = loader.syncAgentLinks(agentId, flags)
  }

  const contextResult = resolveAgentContext({
    contextManager,
    agent: agentId,
    contextName: flags.context || resolved.context,
    cwd: flags.cwd || resolved.cwd,
    home: resolved.home,
    fs,
  })
  if (!contextResult.ok) {
    throw new Error(contextResult.error)
  }

  const context = contextResult.context
  const env = loader?.resolveInstanceEnv
    ? loader.resolveInstanceEnv(agentId, '', flags)
    : { ...(resolved.env || {}) }
  if (sys.compaction?.defaultPercent && !env.COMPACT_PERCENT) {
    env.COMPACT_PERCENT = String(sys.compaction.defaultPercent)
  }
  if (sys.compaction?.modelOverrides && !env.COMPACT_MODEL_OVERRIDES) {
    env.COMPACT_MODEL_OVERRIDES = JSON.stringify(sys.compaction.modelOverrides)
  }
  if (ag?.compactPercent && !env.COMPACT_PERCENT) {
    env.COMPACT_PERCENT = String(ag.compactPercent)
  }
  if (ag?.compactTokens && !env.COMPACT_TOKENS) {
    env.COMPACT_TOKENS = String(ag.compactTokens)
  }

  let skills = []
  if (syncedLinks && resolved.home) {
    const cwdMatchesHome =
      path.resolve(context.cwd) === path.resolve(resolved.home)
    skills = cwdMatchesHome
      ? []
      : (syncedLinks.skills || []).map((name) =>
          path.join(resolved.home, '.agents', 'skills', name),
        )
  } else if (loader?.resolveSkillPath) {
    skills = (resolved.skills || [])
      .map((s) => loader.resolveSkillPath(s, resolved.home))
      .filter(Boolean)
  }
  const extensions = loader?.resolveExtensionPath
    ? (resolved.extensions || [])
        .map((e) => loader.resolveExtensionPath(e, resolved.home))
        .filter(Boolean)
    : []

  const slug = toSlug(agentId)
  const displayName = resolved.name || slug
  const identityLine = buildAgentIdentityInstruction(slug, resolved)
  const mergedInstructions = [identityLine, ...(resolved.instructions || [])]

  const res = await startImpl({
    agent: agentId,
    name: displayName,
    description: resolved.description || null,
    home: resolved.home,
    context,
    sessionsDir: contextManager.getSessionsDir(agentId),
    agentsRoot: loader.agentsRoot,
    model: resolved.model,
    thinking: resolved.thinking,
    skills,
    extensions,
    env,
    compactPercent: flags['compact-percent'],
    compactTokens: flags['compact-tokens'],
    maxContextTokens: flags['max-context-tokens'],
    compaction: resolved.compaction,
    contextRoots: resolved.contextRoots,
    promptFiles: resolved.promptFiles || [],
    instructions: mergedInstructions,
    idleTimeoutMs: resolved.idleTimeoutMs ?? 10 * 60 * 1000,
    interactive,
    sessionTracker: tracker,
  })

  return { res, resolved, context }
}

const acquireWakeLock = async ({
  lockPath,
  timeoutMs = 8000,
  fs = defaultFs,
}) => {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockPath, 'wx')
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, at: Date.now() }),
        'utf8',
      )
      fs.closeSync(fd)
      return () => {
        try {
          if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath)
        } catch {}
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      let stale = false
      try {
        const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
        const age = Date.now() - Number(raw?.at || 0)
        if (age > 15000 || (raw?.pid && !isPidAlive(Number(raw.pid)))) {
          stale = true
        }
      } catch {
        stale = true
      }
      if (stale) {
        try {
          fs.unlinkSync(lockPath)
        } catch {}
        continue
      }
      await sleep(50)
    }
  }
  return null
}

const probeControlSocket = async ({ client, timeoutMs = 400 }) => {
  try {
    const res = await client.request({ op: 'status' }, { timeoutMs })
    return Boolean(res?.ok)
  } catch {
    return false
  }
}

const wakeAndConnectAgent = async ({
  agentId,
  flags = {},
  loader,
  contextManager,
  tracker,
  agentsRoot,
  startImpl = startAgentSession,
  clientFactory = ControlClient,
  timeoutMs = 8000,
  fs = defaultFs,
} = {}) => {
  const slug = toSlug(agentId)
  const resolved = loader?.resolveAgentSettings
    ? loader.resolveAgentSettings(agentId, flags).resolved
    : { enabled: true, home: path.join(agentsRoot || '', slug) }

  if (resolved.enabled === false) {
    return {
      ok: false,
      disabled: true,
      error: `Agent '${slug}' is disabled. Enable it with: page agents.${slug} enable`,
    }
  }

  const rootDir = agentsRoot || loader?.agentsRoot
  const socketPath = resolveControlSocketPath({
    agentsRoot: rootDir,
    agent: agentId,
  })
  const client = clientFactory({ socketPath })

  if (await probeControlSocket({ client, timeoutMs: 350 })) {
    return { ok: true, woken: false, client, socketPath, resolved }
  }

  const lockDir = resolved.home || path.join(rootDir || '.', slug)
  const releaseLock = await acquireWakeLock({
    lockPath: path.join(lockDir, '.wake.lock'),
    timeoutMs,
    fs,
  })

  try {
    if (await probeControlSocket({ client, timeoutMs: 350 })) {
      return { ok: true, woken: false, client, socketPath, resolved }
    }

    const launched = await launchAgentRuntime({
      agentId,
      flags,
      loader,
      contextManager,
      tracker,
      interactive: false,
      startImpl,
      fs,
    })

    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await probeControlSocket({ client, timeoutMs: 400 })) {
        return {
          ok: true,
          woken: true,
          client,
          socketPath,
          resolved: launched.resolved,
          launchResult: launched.res,
        }
      }
      await sleep(50)
    }

    return {
      ok: true,
      woken: true,
      client,
      socketPath,
      resolved: launched.resolved,
      launchResult: launched.res,
    }
  } finally {
    releaseLock?.()
  }
}

module.exports = {
  buildAgentIdentityInstruction,
  launchAgentRuntime,
  wakeAndConnectAgent,
}
