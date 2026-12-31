const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { ensureTargetContext } = require('../bridge/ensureContext')
const { canInteract } = require('../config/peers')
const { toSlug } = require('../slug')

const handleControlCommand = async ({
  agentRef,
  verb,
  args,
  flags,
  loader,
  contextManager,
  agentsRoot,
  clientFactory = ControlClient,
  env = process.env,
  onControlEvent,
  stdout,
  stderr,
}) => {
  const agentId = loader?.agent?.resolveId
    ? loader.agent.resolveId(agentRef)
    : agentRef
  const slug = toSlug(agentId)
  const message = args.join(' ')

  const pullCommand =
    typeof flags['pull-cmd'] === 'string' ? flags['pull-cmd'] : null
  const coalesceKey = typeof flags.coalesce === 'string' ? flags.coalesce : null

  if (
    !agentId ||
    (verb !== 'interrupt' &&
      !message.trim() &&
      !(verb === 'follow' && pullCommand))
  ) {
    const sig =
      verb === 'interrupt'
        ? `page agents.${slug} interrupt ["<message>"] [--cancel|--clear-queue] [--await] [--context <ctx>] [--json]`
        : `page agents.${slug} ${verb} "<message>" [--await] [--context <ctx>] [--coalesce <key>] [--pull-cmd <cmd>] [--stream-events] [--json]`
    stderr(`Usage: ${sig}`)
    return 1
  }

  const callerSlug = env?.PAGE_AGENT ? toSlug(env.PAGE_AGENT) : null
  if (callerSlug && callerSlug !== slug && loader?.resolveAgentSettings) {
    let callerResolved = {}
    let targetResolved = {}
    try {
      callerResolved = loader.resolveAgentSettings(callerSlug, flags).resolved
    } catch {}
    try {
      targetResolved = loader.resolveAgentSettings(agentId, flags).resolved
    } catch {}
    const decision = canInteract({
      caller: {
        slug: callerSlug,
        groups: callerResolved.groups || [],
        peers: callerResolved.peers || [],
      },
      target: {
        slug,
        discoverable: targetResolved.discoverable !== false,
        groups: targetResolved.groups || [],
      },
    })
    if (!decision.allowed) {
      stderr(
        `Error: Agent '${callerSlug}' is not authorized to interact with '${slug}' (${decision.reason}; check 'discoverable' / 'peers' in agent or group config).`,
      )
      return 1
    }
  }

  const socketPath = resolveControlSocketPath({ agentsRoot, agent: agentId })
  const client = clientFactory({ socketPath })

  let targetContext = null
  if (flags.context) {
    const target = contextManager.get(agentId, flags.context)
    if (!target) {
      stderr(`Error: Context '${flags.context}' not found for agent '${slug}'.`)
      return 1
    }
    if (verb === 'follow') {
      targetContext = {
        sessionFile: target.sessionFile,
        sessionName: target.name || target.title,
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
    op: verb,
    message,
    await: shouldAwait,
    ...(targetContext ? { targetContext } : {}),
    ...(verb === 'follow' && coalesceKey ? { coalesceKey } : {}),
    ...(verb === 'follow' && pullCommand ? { pullCommand } : {}),
    ...(verb === 'interrupt'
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

  if (verb === 'interrupt') {
    const cleared = res.cancelledCount
      ? ` (cleared ${res.cancelledCount} queued)`
      : ''
    stdout(
      res.abortedActive
        ? `Interrupted '${slug}'${cleared}`
        : `Sent interrupt to '${slug}'${cleared}`,
    )
    return 0
  }

  if (res.queued) {
    stdout(`Queued ${verb} #${res.position} on '${slug}'`)
  } else {
    stdout(`Delivered ${verb} to '${slug}' (${res.delivered || 'ok'})`)
  }
  return 0
}

const handleLastCommand = async ({
  agentRef,
  flags,
  loader,
  agentsRoot,
  clientFactory = ControlClient,
  stdout,
  stderr,
}) => {
  const agentId = loader?.agent?.resolveId
    ? loader.agent.resolveId(agentRef)
    : agentRef
  const slug = toSlug(agentId)
  const socketPath = resolveControlSocketPath({ agentsRoot, agent: agentId })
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
    stdout(`No settled turns recorded yet for '${slug}'.`)
    return 0
  }
  stdout(res.lastResult.assistantText || '(empty response)')
  return 0
}

module.exports = {
  handleControlCommand,
  handleLastCommand,
}
