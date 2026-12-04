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
  stdout,
  stderr,
}) => {
  const [agent] = positionals
  if (!agent) {
    stderr(
      'Usage: page start <agent> [--context "<name>"] [--cwd <path>] [--model <m>] [--thinking <t>]',
    )
    return 1
  }

  const sys = loader.getSystemConfig()
  let ag = loader.agent.load(agent)
  if (!ag) {
    stdout(`[page] Agent '${agent}' not found in profile. Registering...`)
    loader.agent.save(agent, {
      model: flags.model || sys.defaultModel,
      thinking: flags.thinking || sys.defaultThinking,
      env: {},
    })
    ag = loader.agent.load(agent) || {}
  }

  const resolved = resolveAgentContext({
    contextManager,
    agent,
    contextName: flags.context,
    cwd: flags.cwd,
  })
  if (!resolved.ok) {
    stderr(`Error: ${resolved.error}`)
    return 1
  }

  const context = resolved.context
  const env = loader.resolveInstanceEnv
    ? loader.resolveInstanceEnv(agent, '')
    : { ...(ag.env || {}) }
  if (sys.compaction?.defaultPercent && !env.COMPACT_PERCENT) {
    env.COMPACT_PERCENT = String(sys.compaction.defaultPercent)
  }
  if (sys.compaction?.modelOverrides && !env.COMPACT_MODEL_OVERRIDES) {
    env.COMPACT_MODEL_OVERRIDES = JSON.stringify(sys.compaction.modelOverrides)
  }
  if (ag.compactPercent && !env.COMPACT_PERCENT) {
    env.COMPACT_PERCENT = String(ag.compactPercent)
  }
  if (ag.compactTokens && !env.COMPACT_TOKENS) {
    env.COMPACT_TOKENS = String(ag.compactTokens)
  }

  stdout(`[page] Starting agent '${agent}'...`)
  stdout(`[page] Context: ${context.name}`)
  stdout(`[page] Working directory: ${context.cwd}`)

  const res = await startImpl({
    agent,
    context,
    sessionsDir: contextManager.getSessionsDir(agent),
    agentsRoot: loader.agentsRoot,
    model: flags.model || ag.model || sys.defaultModel,
    thinking: flags.thinking || ag.thinking || sys.defaultThinking,
    env,
    compactPercent: flags['compact-percent'],
    compactTokens: flags['compact-tokens'],
    sessionTracker: tracker,
  })

  return res.code === 0 ? 0 : 1
}

module.exports = {
  handleStartCommand,
}
