const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')

const handleContextCommand = async ({
  positionals,
  flags,
  contextManager,
  agentsRoot,
  clientFactory = ControlClient,
  stdout,
  stderr,
}) => {
  const [sub, agent, arg1, arg2] = positionals

  if (sub === 'list') {
    if (!agent) {
      stderr('Usage: page context list <agent>')
      return 1
    }
    const { active, contexts } = contextManager.list(agent)
    if (flags.json) {
      stdout(JSON.stringify({ active, contexts }, null, 2))
      return 0
    }
    if (!contexts.length) {
      stdout(`No contexts registered for agent '${agent}'.`)
      return 0
    }
    stdout(
      contexts
        .map(
          (c) =>
            `${c.name === active ? '* ' : '  '}${c.name} (cwd: ${c.cwd}, id: ${c.sessionId})`,
        )
        .join('\n'),
    )
    return 0
  }

  if (sub === 'create') {
    if (!agent || !arg1) {
      stderr('Usage: page context create <agent> "<name>" [--cwd <path>]')
      return 1
    }
    const res = contextManager.create(agent, arg1, { cwd: flags.cwd })
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    stdout(
      `Created context '${res.context.name}' for agent '${agent}' (cwd: ${res.context.cwd}, id: ${res.context.sessionId})`,
    )
    return 0
  }

  if (sub === 'use') {
    if (!agent || !arg1) {
      stderr('Usage: page context use <agent> "<name>"')
      return 1
    }
    const res = contextManager.use(agent, arg1)
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    const socketPath = resolveControlSocketPath({ agentsRoot, agent })
    const client = clientFactory({ socketPath })
    try {
      const status = await client.request({ op: 'status' }, { timeoutMs: 1000 })
      if (
        status?.ok &&
        status.sessionFile !== res.context.sessionFile &&
        status.cwd === res.context.cwd
      ) {
        const sw = await client.request({
          op: 'switch_context',
          sessionFile: res.context.sessionFile,
          sessionName: res.context.name,
        })
        if (!sw?.ok) {
          stderr(
            `Warning: updated active context on disk, but live switch failed: ${sw?.error}`,
          )
        } else {
          await client.waitForSession({
            targetSessionFile: res.context.sessionFile,
          })
        }
      } else if (status?.ok && status.cwd !== res.context.cwd) {
        stdout(
          `Switched active context to '${res.context.name}' (restart agent to apply new cwd: ${res.context.cwd})`,
        )
        return 0
      }
    } catch {}

    stdout(`Switched active context for '${agent}' to '${res.context.name}'`)
    return 0
  }

  if (sub === 'rename') {
    if (!agent || !arg1 || !arg2) {
      stderr('Usage: page context rename <agent> "<old>" "<new>"')
      return 1
    }
    const res = contextManager.rename(agent, arg1, arg2)
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    stdout(`Renamed context '${arg1}' -> '${res.context.name}' for '${agent}'`)
    return 0
  }

  stderr('Usage: page context <list|create|use|rename> <agent> ...')
  return 1
}

module.exports = {
  handleContextCommand,
}
