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
  home,
  fs = defaultFs,
}) => {
  if (contextName) {
    const existing = contextManager.get(agent, contextName)
    if (!existing) {
      if (!cwd) {
        return {
          ok: false,
          error: `Context '${contextName}' not found for agent '${agent}'. Create it with: page agents.${agent}.contexts add "${contextName}" --cwd <path>`,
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
    cwd ||
    home ||
    path.join(contextManager.getSessionsDir(agent), '..', 'workspace')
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
  skills = [],
  extensions = [],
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

  const coreExtensions = [
    path.join(extensionsDir, 'auto-compact.ts'),
    path.join(extensionsDir, 'control-bridge.ts'),
    path.join(extensionsDir, 'context-roots.ts'),
  ]

  const allExtensions = [
    ...new Set([...coreExtensions, ...extensions.filter(Boolean)]),
  ]
  for (const extPath of allExtensions) {
    args.push('--extension', extPath)
  }

  for (const skillPath of [...new Set(skills.filter(Boolean))]) {
    args.push('--skill', skillPath)
  }

  return args
}

const resolveChildEnv = ({
  agent,
  home,
  socketPath,
  model,
  env = {},
  compactPercent,
  compactTokens,
  maxContextTokens,
  compaction = {},
  contextRoots = [],
  promptFiles = [],
  instructions = [],
}) => {
  const activeModel = model || 'qw/qwen4-max'
  const isQwModel = String(activeModel).startsWith('qw/')
  const explicitMaxWindow = Number(
    maxContextTokens ||
      compaction.maxContextTokens ||
      env.COMPACT_MAX_CONTEXT_TOKENS ||
      env.CONTEXT_WINDOW,
  )
  const hasExplicitMaxWindow =
    Number.isFinite(explicitMaxWindow) && explicitMaxWindow > 0
  const contextWindow = hasExplicitMaxWindow
    ? explicitMaxWindow
    : isQwModel
      ? DEFAULT_QW_CONTEXT_WINDOW
      : undefined

  const resolvedPercent =
    compactPercent ??
    env.COMPACT_PERCENT ??
    compaction.thresholdPercent ??
    (isQwModel ? DEFAULT_QW_COMPACT_PERCENT : 80)

  const resolvedTokens =
    compactTokens ?? env.COMPACT_TOKENS ?? compaction.thresholdTokens

  const explicitMode =
    compactPercent !== undefined
      ? 'percent'
      : compactTokens !== undefined
        ? 'tokens'
        : compaction.explicitMode || undefined

  syncModelContextOverride({ model: activeModel, contextWindow })
  syncCompactionSettings({
    model: activeModel,
    contextWindow: contextWindow || 262144,
    percent: resolvedPercent,
  })

  return {
    ...process.env,
    ...(isQwModel &&
    !env.COMPACT_PERCENT &&
    compaction.thresholdPercent === undefined
      ? { COMPACT_PERCENT: String(DEFAULT_QW_COMPACT_PERCENT) }
      : {}),
    ...env,
    ...(resolvedPercent !== undefined
      ? { COMPACT_PERCENT: String(resolvedPercent) }
      : {}),
    ...(resolvedTokens !== undefined && resolvedTokens !== null
      ? { COMPACT_TOKENS: String(resolvedTokens) }
      : {}),
    ...(hasExplicitMaxWindow
      ? { COMPACT_MAX_CONTEXT_TOKENS: String(explicitMaxWindow) }
      : {}),
    ...(explicitMode ? { COMPACT_EXPLICIT_MODE: explicitMode } : {}),
    ...(compaction.preserve?.length
      ? { PAGE_COMPACT_PRESERVE: JSON.stringify(compaction.preserve) }
      : {}),
    ...(home ? { PAGE_AGENT_HOME: home } : {}),
    ...(contextRoots.length
      ? { PAGE_CONTEXT_ROOTS: JSON.stringify(contextRoots) }
      : {}),
    ...(promptFiles.length
      ? { PAGE_PROMPT_FILES: JSON.stringify(promptFiles) }
      : {}),
    ...(instructions.length
      ? { PAGE_INSTRUCTIONS: JSON.stringify(instructions) }
      : {}),
    COORD_AGENT: env.COORD_AGENT || `agent-${agent}`,
    PAGE_AGENT: agent,
    PAGE_CONTROL_SOCKET: socketPath,
  }
}

const spawnDetachedSupervisor = ({
  config,
  spawnImpl = spawn,
  entryPath = path.join(__dirname, 'rpcSupervisorEntry.js'),
}) =>
  new Promise((resolve, reject) => {
    const child = spawnImpl(process.execPath, [entryPath], {
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })

    let stderrBuf = ''
    if (child.stderr) {
      child.stderr.on('data', (d) => {
        stderrBuf += d.toString()
      })
    }

    let settled = false
    const finish = (err, result) => {
      if (settled) return
      settled = true
      try {
        if (child.connected) child.disconnect()
      } catch {}
      try {
        child.unref()
      } catch {}
      if (err) reject(err)
      else resolve(result)
    }

    child.once('message', (msg) => {
      if (msg?.ok) {
        finish(null, {
          code: 0,
          detached: true,
          pid: msg.pid,
          piPid: msg.piPid,
          socketPath: msg.socketPath,
          logPath: msg.logPath,
        })
      } else {
        finish(new Error(msg?.error || 'Failed to start detached agent.'))
      }
    })

    child.once('error', (err) => finish(err))
    child.once('exit', (code) => {
      if (!settled) {
        finish(
          new Error(
            stderrBuf.trim() ||
              `Detached agent supervisor exited early (code ${code ?? 1}).`,
          ),
        )
      }
    })

    child.send(config)
  })

const startAgentSession = async ({
  agent,
  home,
  context,
  sessionsDir,
  agentsRoot,
  model,
  thinking,
  skills = [],
  extensions = [],
  env = {},
  compactPercent,
  compactTokens,
  maxContextTokens,
  compaction = {},
  contextRoots = [],
  promptFiles = [],
  instructions = [],
  interactive = false,
  sessionTracker,
  spawnImpl = spawn,
  detachedStarter = spawnDetachedSupervisor,
  fs = defaultFs,
} = {}) => {
  const socketPath = resolveControlSocketPath({ agentsRoot, agent, env })
  const args = buildPiArgs({
    context,
    sessionsDir,
    model,
    thinking,
    skills,
    extensions,
    fs,
  })
  const childEnv = resolveChildEnv({
    agent,
    home,
    socketPath,
    model,
    env,
    compactPercent,
    compactTokens,
    maxContextTokens,
    compaction,
    contextRoots,
    promptFiles,
    instructions,
  })

  if (!interactive) {
    const logPath = path.join(home || path.join(agentsRoot, agent), 'agent.log')
    return detachedStarter({
      config: {
        agent,
        contextName: context.slug || context.name,
        cwd: context.cwd,
        args,
        childEnv,
        socketPath,
        logPath,
        agentsRoot,
      },
      spawnImpl,
    })
  }

  if (sessionTracker) {
    sessionTracker.startSession(agent, context.slug || context.name)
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
  spawnDetachedSupervisor,
  startAgentSession,
}
