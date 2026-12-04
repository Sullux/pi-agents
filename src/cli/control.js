const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { ensureTargetContext } = require('../loop/dispatch')

const handleControlCommand = async ({
  command,
  positionals,
  flags,
  contextManager,
  agentsRoot,
  clientFactory = ControlClient,
  stdout,
  stderr,
}) => {
  const [agent, ...rest] = positionals
  const message = rest.join(' ')

  if (!agent || (command !== 'interrupt' && !message.trim())) {
    const sig =
      command === 'interrupt'
        ? `page interrupt <agent> ["<message>"] [--cancel|--clear-queue] [--await] [--context "<name>"] [--json]`
        : `page ${command} <agent> "<message>" [--await] [--context "<name>"] [--json]`
    stderr(`Usage: ${sig}`)
    return 1
  }

  const socketPath = resolveControlSocketPath({ agentsRoot, agent })
  const client = clientFactory({ socketPath })

  if (flags.context) {
    const target = contextManager.get(agent, flags.context)
    if (!target) {
      stderr(
        `Error: Context '${flags.context}' not found for agent '${agent}'.`,
      )
      return 1
    }
    try {
      await ensureTargetContext({ client, context: target })
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  const shouldAwait = Boolean(flags.await)
  const payload = {
    op: command,
    message,
    await: shouldAwait,
    ...(command === 'interrupt'
      ? { cancel: Boolean(flags.cancel || flags['clear-queue']) }
      : {}),
  }

  let res
  try {
    res = await client.request(payload)
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }

  if (!res?.ok) {
    stderr(`Error: ${res?.error || 'Control command failed.'}`)
    return 1
  }

  if (flags.json) {
    stdout(JSON.stringify(res, null, 2))
    return 0
  }

  if (shouldAwait) {
    if (res.assistantText) stdout(res.assistantText)
    else if (res.cancelled) stdout('[cancelled]')
    else if (res.aborted) stdout('[aborted]')
    return 0
  }

  if (command === 'interrupt') {
    const cleared = res.cancelledCount
      ? ` (cleared ${res.cancelledCount} queued)`
      : ''
    stdout(
      res.abortedActive
        ? `Interrupted '${agent}'${cleared}`
        : `Sent interrupt to '${agent}'${cleared}`,
    )
    return 0
  }

  if (res.queued) {
    stdout(`Queued ${command} #${res.position} on '${agent}'`)
  } else {
    stdout(`Delivered ${command} to '${agent}' (${res.delivered || 'ok'})`)
  }
  return 0
}

module.exports = {
  handleControlCommand,
}
