const { spawn } = require('node:child_process')
const defaultFs = require('node:fs')
const path = require('node:path')
const {
  DEFAULT_QW_COMPACT_PERCENT,
  syncCompactionSettings,
} = require('../config/compaction')
const {
  DEFAULT_QW_CONTEXT_WINDOW,
  syncModelContextOverride,
} = require('../config/modelOverride')
const { resolveControlSocketPath } = require('../bridge/socketPath')

const resolveAgentContext = ({
  contextManager,
  agent,
  contextName,
  cwd,
  fs = defaultFs,
}) => {
  if (contextName) {
    const existing = contextManager.get(agent, contextName)
    if (!existing) {
      if (!cwd) {
        return {
          ok: false,
          error: `Context '${contextName}' not found for agent '${agent}'. Create it with: page context create ${agent} "${contextName}" --cwd <path>`,
        }
      }
      if (!fs.existsSync(cwd)) {
        return { ok: false, error: `Working directory does not exist: ${cwd}` }
      }
      return contextManager.create(agent, contextName, {
        cwd,
        activate: true,
      })
    }
    return contextManager.use(agent, contextName)
  }

  const active = contextManager.getActive(agent)
  if (active) return { ok: true, context: active }

  const workspaceDir =
    cwd || path.join(contextManager.getSessionsDir(agent), '..', 'workspace')
  const resolvedWorkspace = path.resolve(workspaceDir)
  if (!fs.existsSync(resolvedWorkspace) && fs.mkdirSync) {
    fs.mkdirSync(resolvedWorkspace, { recursive: true })
  }
  return contextManager.ensure(agent, 'Workspace: default', {
    cwd: resolvedWorkspace,
    activate: true,
  })
}

const buildPiArgs = ({
  context,
  sessionsDir,
  model,
  thinking,
  fs = defaultFs,
  extensionsDir = path.resolve(__dirname, '../../pi/extensions'),
}) => {
  const args = ['--approve', '--session-dir', sessionsDir]

  if (context.sessionFile && fs.existsSync(context.sessionFile)) {
    args.push('--session', context.sessionFile)
  } else if (context.sessionId) {
    args.push('--session-id', context.sessionId)
  }

  if (context.name) args.push('--name', context.name)
  if (model) args.push('--model', model)
  if (thinking) args.push('--thinking', thinking)

  args.push(
    '--extension',
    path.join(extensionsDir, 'auto-compact.ts'),
    '--extension',
    path.join(extensionsDir, 'control-bridge.ts'),
  )

  return args
}

const resolveChildEnv = ({
  agent,
  socketPath,
  model,
  env = {},
  compactPercent,
  compactTokens,
}) => {
  const activeModel = model || 'qw/qwen4-max'
  const isQwModel = String(activeModel).startsWith('qw/')
  const parsedWindow = env.CONTEXT_WINDOW
    ? Number(env.CONTEXT_WINDOW)
    : undefined
  const contextWindow =
    Number.isFinite(parsedWindow) && parsedWindow > 0
      ? parsedWindow
      : isQwModel
        ? DEFAULT_QW_CONTEXT_WINDOW
        : undefined
  const resolvedPercent =
    compactPercent ||
    env.COMPACT_PERCENT ||
    (isQwModel ? DEFAULT_QW_COMPACT_PERCENT : 60)

  syncModelContextOverride({ model: activeModel, contextWindow })
  syncCompactionSettings({
    model: activeModel,
    contextWindow: contextWindow || 262144,
    percent: resolvedPercent,
  })

  return {
    ...process.env,
    ...(isQwModel && !env.COMPACT_PERCENT
      ? { COMPACT_PERCENT: String(DEFAULT_QW_COMPACT_PERCENT) }
      : {}),
    ...env,
    ...(compactPercent ? { COMPACT_PERCENT: String(compactPercent) } : {}),
    ...(compactTokens ? { COMPACT_TOKENS: String(compactTokens) } : {}),
    COORD_AGENT: env.COORD_AGENT || `agent-${agent}`,
    PAGE_AGENT: agent,
    PAGE_CONTROL_SOCKET: socketPath,
  }
}

const startAgentSession = async ({
  agent,
  context,
  sessionsDir,
  agentsRoot,
  model,
  thinking,
  env = {},
  compactPercent,
  compactTokens,
  sessionTracker,
  spawnImpl = spawn,
  fs = defaultFs,
} = {}) => {
  const socketPath = resolveControlSocketPath({ agentsRoot, agent, env })
  const args = buildPiArgs({ context, sessionsDir, model, thinking, fs })
  const childEnv = resolveChildEnv({
    agent,
    socketPath,
    model,
    env,
    compactPercent,
    compactTokens,
  })

  if (sessionTracker) {
    sessionTracker.startSession(agent, context.name)
  }

  try {
    return await new Promise((resolve, reject) => {
      const child = spawnImpl('pi', args, {
        cwd: context.cwd,
        env: childEnv,
        stdio: 'inherit',
      })

      const forwardTerm = () => {
        try {
          child.kill('SIGTERM')
        } catch {}
      }
      process.once('SIGTERM', forwardTerm)

      child.on('close', (code) => {
        process.removeListener('SIGTERM', forwardTerm)
        resolve({ code: code ?? 0, socketPath })
      })

      child.on('error', (err) => {
        process.removeListener('SIGTERM', forwardTerm)
        reject(err)
      })
    })
  } finally {
    if (sessionTracker) sessionTracker.endSession(agent)
  }
}

module.exports = {
  resolveAgentContext,
  buildPiArgs,
  resolveChildEnv,
  startAgentSession,
}
