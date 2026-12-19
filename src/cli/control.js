const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { ensureTargetContext } = require('../bridge/ensureContext')

const handleControlCommand = async ({
  command,
  positionals,
  flags,
  contextManager,
  agentsRoot,
  clientFactory = ControlClient,
  onControlEvent,
  stdout,
  stderr,
}) => {
  const [agent, ...rest] = positionals
  const message = rest.join(' ')

  if (!agent || (command !== 'interrupt' && !message.trim())) {
    const sig =
      command === 'interrupt'
        ? `page interrupt <agent> ["<message>"] [--cancel|--clear-queue] [--await] [--context "<name>"] [--json]`
        : `page ${command} <agent> "<message>" [--await] [--context "<name>"] [--stream-events] [--json]`
    stderr(`Usage: ${sig}`)
    return 1
  }

  const socketPath = resolveControlSocketPath({ agentsRoot, agent })
  const client = clientFactory({ socketPath })

  let targetContext = null
  if (flags.context) {
    const target = contextManager.get(agent, flags.context)
    if (!target) {
      stderr(
        `Error: Context '${flags.context}' not found for agent '${agent}'.`,
      )
      return 1
    }
    if (command === 'follow') {
      targetContext = {
        sessionFile: target.sessionFile,
        sessionName: target.name,
        cwd: target.cwd,
      }
    } else {
      try {
        await ensureTargetContext({ client, context: target })
      } catch (err) {
        stderr(`Error: ${err.message}`)
        return 1
      }
    }
  }

  const shouldAwait = Boolean(flags.await)
  const payload = {
    op: command,
    message,
    await: shouldAwait,
    ...(targetContext ? { targetContext } : {}),
    ...(command === 'interrupt'
      ? { cancel: Boolean(flags.cancel || flags['clear-queue']) }
      : {}),
  }

  const onEvent = (evt) => {
    if (typeof onControlEvent === 'function') onControlEvent(evt)
    if (flags['stream-events']) {
      stderr(`${JSON.stringify(evt)}\n`)
    }
  }

  let res
  try {
    res = await client.request(payload, { onEvent })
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

const handleInspectCommand = async ({
  positionals,
  flags,
  agentsRoot,
  clientFactory = ControlClient,
  stdout,
  stderr,
}) => {
  const [agent] = positionals
  if (!agent) {
    stderr('Usage: page inspect <agent> [--json]')
    return 1
  }
  const socketPath = resolveControlSocketPath({ agentsRoot, agent })
  const client = clientFactory({ socketPath })
  let res
  try {
    res = await client.request({ op: 'status' })
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }
  if (!res?.ok) {
    stderr(`Error: ${res?.error || 'Failed to inspect agent.'}`)
    return 1
  }
  if (flags.json) {
    stdout(JSON.stringify(res, null, 2))
    return 0
  }
  const lines = [
    `Agent: ${res.agent || agent}`,
    `Home: ${res.home || '(unset)'}`,
    `Context: ${res.sessionName || '(unnamed)'}`,
    `Session ID: ${res.sessionId || '(unknown)'}`,
    `CWD: ${res.cwd || '(unknown)'}`,
    `Busy: ${res.busy ? 'yes' : 'no'}${res.activeOp ? ` (${res.activeOp})` : ''}`,
    `Queue Depth: ${res.queueDepth ?? 0}`,
  ]
  if (Array.isArray(res.queue) && res.queue.length) {
    for (const q of res.queue) {
      lines.push(`  #${q.position} [${q.op}] ${q.preview}`)
    }
  }
  if (res.lastResult) {
    lines.push(
      `Last Turn: ok=${res.lastResult.ok} aborted=${res.lastResult.aborted} tools=${res.lastResult.hadToolUse} edit=${res.lastResult.hadEdit}`,
    )
    if (res.lastResult.assistantText) {
      lines.push(`Last Response:\n${res.lastResult.assistantText}`)
    }
  }
  stdout(lines.join('\n'))
  return 0
}

const handleLastCommand = async ({
  positionals,
  flags,
  agentsRoot,
  clientFactory = ControlClient,
  stdout,
  stderr,
}) => {
  const [agent] = positionals
  if (!agent) {
    stderr('Usage: page last <agent> [--json]')
    return 1
  }
  const socketPath = resolveControlSocketPath({ agentsRoot, agent })
  const client = clientFactory({ socketPath })
  let res
  try {
    res = await client.request({ op: 'status' })
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }
  if (!res?.ok) {
    stderr(`Error: ${res?.error || 'Failed to query agent.'}`)
    return 1
  }
  if (flags.json) {
    stdout(JSON.stringify(res.lastResult || null, null, 2))
    return 0
  }
  if (!res.lastResult) {
    stdout(`No settled turns recorded yet for '${agent}'.`)
    return 0
  }
  stdout(res.lastResult.assistantText || '(empty response)')
  return 0
}

module.exports = {
  handleControlCommand,
  handleInspectCommand,
  handleLastCommand,
}
