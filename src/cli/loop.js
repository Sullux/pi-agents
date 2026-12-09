const fs = require('node:fs')
const path = require('node:path')
const { GitHubClient } = require('../github')
const { WorkspaceManager } = require('../workspace')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { GhLoop } = require('../loop/gh')
const { createControlDispatch } = require('../loop/dispatch')

const handleLoopCommand = async ({
  positionals,
  flags,
  loader,
  contextManager,
  tracker,
  codeCurrency,
  runnerCurrency,
  ghLoopFactory = GhLoop,
  githubFactory = GitHubClient,
  dispatchFactory = createControlDispatch,
  stdout,
  stderr,
}) => {
  const [kind, agent, target] = positionals
  if (kind !== 'gh' || !agent || !target) {
    stderr(
      'Usage: page loop gh <agent> <project-or-repo> [--context "<name>"] [--cwd <path>] [--steering <msg>] [--max-cycles <n>]',
    )
    return 1
  }

  const projConfig = loader.project.load(target)
  let repo
  let alias
  if (projConfig) {
    repo = projConfig.repo
    alias = target
  } else if (target.includes('/')) {
    repo = target
    alias = target
      .split('/')
      .pop()
      .replace(/\.git$/, '')
  } else {
    stderr(
      `Error: Project '${target}' is not registered. Pass an owner/repo or run 'page projects add <repo> --alias ${target}' first.`,
    )
    return 1
  }

  const resolvedHome = loader.resolveAgentSettings
    ? loader.resolveAgentSettings(agent, flags).resolved.home
    : null
  const ws = WorkspaceManager({ fs, agentsRoot: loader.agentsRoot })
  const targetPath = flags.cwd
    ? path.resolve(flags.cwd)
    : resolvedHome
      ? path.join(resolvedHome, alias)
      : ws.getWorkspacePath(agent, alias)

  if (!flags.cwd && !fs.existsSync(targetPath)) {
    stdout(`[page] Workspace not found at ${targetPath}. Cloning ${repo}...`)
    if (resolvedHome && resolvedHome !== path.join(loader.agentsRoot, agent)) {
      const customWs = WorkspaceManager({
        fs,
        agentsRoot: path.dirname(resolvedHome),
      })
      customWs.clone(path.basename(resolvedHome), alias, repo)
    } else {
      ws.clone(agent, alias, repo)
    }
  } else if (!fs.existsSync(targetPath)) {
    stderr(`Error: Working directory does not exist: ${targetPath}`)
    return 1
  }

  const contextName = flags.context || `GitHub: ${repo}`
  const ctxRes = contextManager.ensure(agent, contextName, { cwd: targetPath })
  if (!ctxRes.ok) {
    stderr(`Error: ${ctxRes.error}`)
    return 1
  }

  const socketPath = resolveControlSocketPath({
    agentsRoot: loader.agentsRoot,
    agent,
  })
  const github = githubFactory({ repo, cwd: targetPath })
  const dispatchImpl = dispatchFactory({ socketPath, context: ctxRes.context })

  stdout(`[page] Starting gh loop for '${agent}' on ${repo}...`)
  stdout(`[page] Context: ${contextName} (${targetPath})`)

  const loop = ghLoopFactory({
    github,
    agent,
    repo,
    steering: flags.steering || '',
    dispatchImpl,
    sessionTracker: tracker,
    codeCurrency,
    runnerCurrency,
    log: stdout,
  })

  const maxCycles = flags['max-cycles'] ? Number(flags['max-cycles']) : Infinity
  const res = await loop.run({ maxCycles })
  return res.stopped ? 0 : 1
}

module.exports = {
  handleLoopCommand,
}
