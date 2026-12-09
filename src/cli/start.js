const defaultFs = require('node:fs')
const {
  resolveAgentContext,
  startAgentSession,
} = require('../runtime/agentSession')

const handleStartCommand = async ({
  positionals,
  flags,
  loader,
  contextManager,
  tracker,
  startImpl = startAgentSession,
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  const [agent] = positionals
  if (!agent) {
    stderr(
      'Usage: page start <agent> [--context "<name>"] [--cwd <path>] [--template <t>] [--model <m>] [--thinking <t>]',
    )
    return 1
  }

  const sys = loader.getSystemConfig ? loader.getSystemConfig() : {}
  let ag = loader.agent.load ? loader.agent.load(agent) : undefined
  if (!ag && loader.agent.save) {
    stdout(`[page] Agent '${agent}' not found in profile. Registering...`)
    loader.agent.save(agent, {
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
    })
    ag = loader.agent.load(agent) || {}
  }

  let resolved
  try {
    resolved = loader.resolveAgentSettings
      ? loader.resolveAgentSettings(agent, flags).resolved
      : {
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
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }

  if (resolved.home && !fs.existsSync(resolved.home) && fs.mkdirSync) {
    fs.mkdirSync(resolved.home, { recursive: true })
  }

  const contextResult = resolveAgentContext({
    contextManager,
    agent,
    contextName: flags.context || resolved.context,
    cwd: flags.cwd || resolved.cwd,
    home: resolved.home,
    fs,
  })
  if (!contextResult.ok) {
    stderr(`Error: ${contextResult.error}`)
    return 1
  }

  const context = contextResult.context
  const env = loader.resolveInstanceEnv
    ? loader.resolveInstanceEnv(agent, '', flags)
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

  const skills = loader.resolveSkillPath
    ? (resolved.skills || [])
        .map((s) => loader.resolveSkillPath(s, resolved.home))
        .filter(Boolean)
    : []
  const extensions = loader.resolveExtensionPath
    ? (resolved.extensions || [])
        .map((e) => loader.resolveExtensionPath(e, resolved.home))
        .filter(Boolean)
    : []

  stdout(`[page] Starting agent '${agent}'...`)
  if (resolved.home) stdout(`[page] Home: ${resolved.home}`)
  stdout(`[page] Context: ${context.name}`)
  stdout(`[page] Working directory: ${context.cwd}`)

  const res = await startImpl({
    agent,
    home: resolved.home,
    context,
    sessionsDir: contextManager.getSessionsDir(agent),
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
    instructions: resolved.instructions,
    sessionTracker: tracker,
  })

  return res.code === 0 ? 0 : 1
}

module.exports = {
  handleStartCommand,
}
