const ensureTargetContext = async ({ client, context }) => {
  const status = await client.request({ op: 'status' })
  if (!status?.ok) {
    throw new Error(status?.error || 'Failed to query agent status.')
  }
  if (
    (status.sessionFile &&
      context.sessionFile &&
      status.sessionFile === context.sessionFile) ||
    (status.sessionId &&
      context.sessionId &&
      status.sessionId === context.sessionId)
  ) {
    return
  }
  if (status.cwd && context.cwd && status.cwd !== context.cwd) {
    throw new Error(
      `Agent is running in '${status.cwd}', while context '${context.name}' requires '${context.cwd}'. Start it with: page start ${status.agent || '<agent>'} --context "${context.name}"`,
    )
  }
  const sw = await client.request({
    op: 'switch_context',
    sessionFile: context.sessionFile,
    sessionName: context.name,
  })
  if (!sw?.ok) {
    throw new Error(
      sw?.error || `Failed to switch context to '${context.name}'.`,
    )
  }
  await client.waitForSession({ targetSessionFile: context.sessionFile })
}

module.exports = {
  ensureTargetContext,
}
