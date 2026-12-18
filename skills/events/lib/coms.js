const crypto = require('node:crypto')

const deriveAgentChannelId = (address = '') => {
  const clean = String(address || '')
    .trim()
    .toLowerCase()
  if (!clean) throw new Error('Agent channel address is required')
  const hash = crypto
    .createHash('sha256')
    .update(`channel:agent:${clean}`)
    .digest('hex')
  return `chan-${hash.slice(0, 24)}`
}

const deriveAgentConversationId = (from, to, threadId = '') => {
  if (threadId) return String(threadId).trim()
  const pair = [
    String(from).trim().toLowerCase(),
    String(to).trim().toLowerCase(),
  ]
    .sort()
    .join('<>')
  const hash = crypto
    .createHash('sha256')
    .update(`conv:agent:${pair}`)
    .digest('hex')
  return `conv-${hash.slice(0, 24)}`
}

const sendAgentMessage = async ({
  client,
  from = 'agent',
  to,
  body,
  conversationId = '',
  title = '',
  replyToInteractionId = '',
  tags = [],
  now = Date.now,
} = {}) => {
  if (!client) throw new Error('EventsClient is required')
  const toAddr = String(to || '').trim()
  const fromAddr = String(from || 'agent').trim()
  const text = String(body || '').trim()
  if (!toAddr) throw new Error('Recipient agent (--to) is required')
  if (!text) throw new Error('Message body is required')

  const fromChannelId = deriveAgentChannelId(fromAddr)
  const toChannelId = deriveAgentChannelId(toAddr)
  const convId = deriveAgentConversationId(fromAddr, toAddr, conversationId)
  const occurredAt = now()
  const interactionId = `int-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`

  await client.emit({
    type: 'coms.channel.created',
    version: '1.0.0',
    payload: {
      id: fromChannelId,
      type: 'agent',
      address: fromAddr,
      label: fromAddr,
    },
  })

  await client.emit({
    type: 'coms.channel.created',
    version: '1.0.0',
    payload: {
      id: toChannelId,
      type: 'agent',
      address: toAddr,
      label: toAddr,
    },
  })

  await client.emit({
    type: 'coms.conversation.created',
    version: '1.0.0',
    payload: {
      id: convId,
      title: title || `${fromAddr} <-> ${toAddr}`,
      status: 'active',
      tags: ['agent', ...tags],
    },
  })

  for (const channelId of [fromChannelId, toChannelId]) {
    await client.emit({
      type: 'coms.conversation.participant.added',
      version: '1.0.0',
      payload: { conversationId: convId, channelId },
    })
  }

  const receipt = await client.emit({
    type: 'coms.interaction.emitted',
    version: '1.0.0',
    payload: {
      id: interactionId,
      conversationId: convId,
      channelId: fromChannelId,
      recipients: [{ channelId: toChannelId, role: 'to' }],
      ...(replyToInteractionId ? { replyToInteractionId } : {}),
      occurredAt,
      tags: ['agent', ...tags],
      content: [{ type: 'text/markdown', value: text }],
    },
  })

  return {
    id: interactionId,
    conversationId: convId,
    from: { channelId: fromChannelId, address: fromAddr },
    to: { channelId: toChannelId, address: toAddr },
    occurredAt,
    receipt,
  }
}

module.exports = {
  deriveAgentChannelId,
  deriveAgentConversationId,
  sendAgentMessage,
}
