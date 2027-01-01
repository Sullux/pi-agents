const crypto = require('node:crypto')
const { execFile, spawn } = require('node:child_process')
const {
  deriveBotChannelId,
  deriveUserChannelId,
  deriveConversationId,
} = require('@sullux/event-engine-telegram-plugin/lib/ids')
const { toSlug } = require('./config')
const { emitConversationRead } = require('./readAck')

const defaultExecFile = (bin, args) =>
  new Promise((resolve) => {
    execFile(
      bin,
      args,
      { maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            exitCode: typeof err.code === 'number' ? err.code : 1,
            stdout: stdout || '',
            stderr: stderr || err.message,
          })
          return
        }
        resolve({ exitCode: 0, stdout: stdout || '', stderr: stderr || '' })
      },
    )
  })

const defaultSpawnStream = ({ bin, args, onEventLine }) =>
  new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const outChunks = []
    const errChunks = []
    let errBuf = ''

    child.stdout.on('data', (c) => outChunks.push(c))
    child.stderr.on('data', (c) => {
      errChunks.push(c)
      errBuf += c.toString('utf8')
      const lines = errBuf.split(/\r?\n/)
      errBuf = lines.pop() || ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed)
          onEventLine(parsed)
        } catch {}
      }
    })
    child.on('error', (err) => {
      resolve({
        exitCode: 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: err.message,
      })
    })
    child.on('close', (code) => {
      if (errBuf.trim()) {
        try {
          onEventLine(JSON.parse(errBuf.trim()))
        } catch {}
      }
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      })
    })
  })

const resolveInboundTarget = ({ event, bots = [] } = {}) => {
  if (!event || typeof event !== 'object') return null
  const p = event.payload || {}

  if (event.type === 'telegram.callback.received') {
    const bot = bots.find((b) => b.id === p.botId)
    if (!bot) return null
    return { kind: 'callback', bot, payload: p }
  }

  if (event.type === 'coms.interaction.emitted') {
    const recipients = Array.isArray(p.recipients) ? p.recipients : []
    for (const bot of bots) {
      const botChannelId = deriveBotChannelId(bot.id)
      if (p.channelId === botChannelId) continue
      if (recipients.some((r) => r && r.channelId === botChannelId)) {
        return { kind: 'interaction', bot, payload: p }
      }
    }
  }

  return null
}

const parseProviderChatId = (providerUniqueId = '') => {
  const m = String(providerUniqueId || '').match(/^tg:[^:]+:(-?\d+):\d+$/)
  return m ? Number(m[1]) : null
}

const resolveContextForInbound = ({
  bot,
  conversationId,
  chatId,
  messageThreadId,
  store,
}) => {
  const existing = store.getBindingByConversation(conversationId)
  if (existing) {
    return {
      alreadyBound: true,
      agent: existing.agent,
      context: existing.context,
      contextTitle: existing.context_title || existing.context,
      chatId: existing.chat_id,
      messageThreadId: existing.message_thread_id,
    }
  }

  const topic = store.getTopicByConversation(conversationId)
  const resolvedChatId =
    chatId ?? topic?.chat_id ?? bot.allowedUserIds[0] ?? null
  const resolvedThreadId = messageThreadId ?? topic?.message_thread_id ?? 0

  let title = topic?.title || ''
  if (!title) {
    if (bot.topicMode === 'off' && !bot.defaultContext && !resolvedThreadId) {
      return {
        alreadyBound: false,
        agent: bot.agent,
        context: null,
        contextTitle: 'default',
        chatId: resolvedChatId,
        messageThreadId: resolvedThreadId,
      }
    }
    title =
      resolvedThreadId > 0
        ? `Telegram Topic ${resolvedThreadId}`
        : bot.defaultContext || 'Telegram'
  }
  const slug = toSlug(title) || 'telegram'

  return {
    alreadyBound: false,
    agent: bot.agent,
    context: slug,
    contextTitle: title,
    chatId: resolvedChatId,
    messageThreadId: resolvedThreadId,
  }
}

const ensurePageContext = async ({
  agent,
  title,
  cwd = null,
  autoCreate = true,
  pageBin = 'page',
  execImpl = defaultExecFile,
} = {}) => {
  const slug = toSlug(title)
  if (!agent || !slug) {
    throw new Error('Agent and context title are required')
  }
  const check = await execImpl(pageBin, [
    `agents.${agent}.contexts.${slug}`,
    'get',
    '--json',
  ])
  if (check.exitCode === 0) {
    return { created: false, slug, title }
  }
  if (!autoCreate) {
    throw new Error(
      `Context '${slug}' does not exist for agent '${agent}' and autoCreateContexts is disabled.`,
    )
  }
  const addArgs = [`agents.${agent}.contexts`, 'add', title, '--json']
  if (cwd) addArgs.push('--cwd', cwd)
  const created = await execImpl(pageBin, addArgs)
  if (created.exitCode !== 0) {
    throw new Error(
      `Failed to create context '${title}' for '${agent}': ${created.stderr || created.stdout}`,
    )
  }
  return { created: true, slug, title }
}

const formatInboundPrompt = ({
  kind,
  event,
  bot,
  binding,
  store,
  filesDir = null,
}) => {
  const p = event.payload || {}
  const header = [
    `[TELEGRAM ${kind === 'callback' ? 'CALLBACK' : 'MESSAGE'}]`,
    `bot: ${bot.id}${bot.username ? ` (@${bot.username})` : ''}`,
    `conversationId: ${p.conversationId}`,
    `chatId: ${binding.chatId ?? p.chatId ?? ''}`,
    `messageThreadId: ${binding.messageThreadId ?? p.messageThreadId ?? 0}`,
    `context: ${binding.context} (${binding.contextTitle})`,
  ]

  if (kind === 'callback') {
    return [
      ...header,
      `fromUserId: ${p.fromUserId}`,
      `telegramMessageId: ${p.telegramMessageId}`,
      `callbackQueryId: ${p.callbackQueryId}`,
      `data: ${p.data}`,
      '',
      'The user tapped an inline Telegram button. Respond or use `telegram send` / `telegram edit` to update the message.',
    ].join('\n')
  }

  const content = Array.isArray(p.content) ? p.content : []
  const textParts = content
    .filter((n) => String(n?.type || '').startsWith('text/'))
    .map((n) => n.value || '')
    .filter(Boolean)
  const mediaNodes = content.filter(
    (n) => n && !String(n.type || '').startsWith('text/'),
  )

  const lines = [...header, `interactionId: ${p.id}`]
  if (p.replyToInteractionId) {
    lines.push(`replyToInteractionId: ${p.replyToInteractionId}`)
  }
  if (mediaNodes.length > 0) {
    lines.push('attachments:')
    for (const node of mediaNodes) {
      const resolved = node.ref
        ? store.resolveBlobFile(node.ref, filesDir)
        : null
      const loc = resolved?.filePath
        ? `${resolved.filePath}${resolved.exists ? '' : ' (pending)'}`
        : `ref=${node.ref || 'none'}`
      lines.push(`  - ${node.name || 'file'} (${node.type}): ${loc}`)
    }
  }
  lines.push('')
  lines.push(textParts.join('\n\n') || '(media attachment without caption)')
  return lines.join('\n')
}

const dispatchOutboundMessage = async ({
  bot,
  chatId,
  conversationId = null,
  messageThreadId = 0,
  text = '',
  files = [],
  buttons = null,
  replyToInteractionId = null,
  topicTitle = null,
  filesDir = null,
  eventsClient,
  store,
  now = Date.now,
} = {}) => {
  if (!bot) throw new Error('Bot configuration is required')
  if (!eventsClient) throw new Error('EventsClient is required')

  const targetChatId =
    chatId !== undefined && chatId !== null
      ? Number(chatId)
      : bot.allowedUserIds[0]
  if (!Number.isFinite(targetChatId)) {
    throw new Error(`Unable to resolve Telegram chatId for bot '${bot.id}'`)
  }

  const convId =
    conversationId ||
    deriveConversationId(bot.id, targetChatId, messageThreadId || 0)
  const botChannelId = deriveBotChannelId(bot.id)
  const userChannelId = deriveUserChannelId(targetChatId)

  await eventsClient.emit({
    type: 'coms.channel.created',
    version: '1.0.0',
    payload: {
      id: botChannelId,
      type: 'telegram',
      address: `bot:${bot.id}`,
      label: bot.username || `Bot ${bot.id}`,
    },
  })

  await eventsClient.emit({
    type: 'coms.channel.created',
    version: '1.0.0',
    payload: {
      id: userChannelId,
      type: 'telegram',
      address: `user:${targetChatId}`,
      label: `Telegram User ${targetChatId}`,
    },
  })

  await eventsClient.emit({
    type: 'coms.conversation.created',
    version: '1.0.0',
    payload: {
      id: convId,
      title: topicTitle || `Telegram ${bot.id}`,
      status: 'active',
    },
  })

  for (const channelId of [botChannelId, userChannelId]) {
    await eventsClient.emit({
      type: 'coms.conversation.participant.added',
      version: '1.0.0',
      payload: { conversationId: convId, channelId },
    })
  }

  const content = []
  if (String(text || '').trim()) {
    content.push({ type: 'text/markdown', value: String(text) })
  }

  for (const fileSpec of files || []) {
    const item =
      typeof fileSpec === 'string' ? { filePath: fileSpec } : fileSpec
    if (item.ref) {
      content.push({
        type: item.mimeType || 'application/octet-stream',
        name: item.name || 'file',
        ref: item.ref,
      })
    } else if (item.filePath) {
      const node = await store.storeOutboundFile({
        filePath: item.filePath,
        mimeType: item.mimeType,
        mediaHint: item.mediaHint,
        customFilesDir: filesDir,
      })
      content.push(node)
    }
  }

  if (content.length === 0) {
    throw new Error('At least text or --file is required to send a message')
  }

  const tgMeta = {
    chatId: targetChatId,
    ...(messageThreadId ? { messageThreadId: Number(messageThreadId) } : {}),
    ...(topicTitle ? { topicTitle } : {}),
    ...(Array.isArray(buttons) ? { buttons } : {}),
  }

  const interactionId = `tgout-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`
  const receipt = await eventsClient.emit({
    type: 'coms.interaction.dispatch.requested',
    version: '1.0.0',
    payload: {
      id: interactionId,
      conversationId: convId,
      channelId: botChannelId,
      recipients: [{ channelId: userChannelId, role: 'to' }],
      ...(replyToInteractionId ? { replyToInteractionId } : {}),
      content,
      meta: { telegram: tgMeta },
    },
  })

  return {
    ok: true,
    interactionId,
    conversationId: convId,
    botId: bot.id,
    chatId: targetChatId,
    receipt,
  }
}

const dispatchInboundToAgent = async ({
  event,
  config,
  store,
  eventsClient,
  pageBin = 'page',
  execImpl = defaultExecFile,
  dispatchStreamImpl = defaultSpawnStream,
  typingIntervalMs = 4000,
  filesDir = null,
  now = Date.now,
} = {}) => {
  const matched = resolveInboundTarget({ event, bots: config.bots })
  if (!matched) return { handled: false, reason: 'unmatched' }

  const { kind, bot, payload } = matched
  if (bot.role === 'manager' || !bot.agent) {
    return { handled: false, reason: 'manager-bot-no-agent' }
  }
  const conversationId = payload.conversationId
  const rawChatId =
    payload.chatId ?? parseProviderChatId(payload.providerUniqueId)
  const rawThreadId = payload.messageThreadId

  const binding = resolveContextForInbound({
    bot,
    conversationId,
    chatId: rawChatId,
    messageThreadId: rawThreadId,
    store,
  })

  if (binding.context) {
    await ensurePageContext({
      agent: binding.agent,
      title: binding.contextTitle,
      cwd: bot.defaultCwd,
      autoCreate: bot.autoCreateContexts,
      pageBin,
      execImpl,
    })

    if (!binding.alreadyBound) {
      await eventsClient.emit({
        type: 'telegram.context.bound',
        version: '1.0.0',
        payload: {
          botId: bot.id,
          conversationId,
          chatId: Number(binding.chatId || 0),
          messageThreadId: Number(binding.messageThreadId || 0),
          agent: binding.agent,
          context: binding.context,
          contextTitle: binding.contextTitle,
          boundAt: now(),
        },
      })
    }
  }

  const prompt = formatInboundPrompt({
    kind,
    event,
    bot,
    binding,
    store,
    filesDir,
  })

  const startedAt = now()
  let dispatchedAt = null
  let typingTimer = null
  let readAcked = false

  const ackPersistedRead = () => {
    if (
      readAcked ||
      kind !== 'interaction' ||
      !payload?.id ||
      !conversationId
    ) {
      return
    }
    readAcked = true
    emitConversationRead({
      eventsClient,
      conversationId,
      channelId: deriveBotChannelId(bot.id),
      interactionId: payload.id,
    }).catch(() => {})
  }

  const sendTyping = () => {
    eventsClient
      .emit({
        type: 'telegram.typing.requested',
        version: '1.0.0',
        payload: {
          botId: bot.id,
          conversationId,
          ...(binding.chatId != null ? { chatId: Number(binding.chatId) } : {}),
          ...(binding.messageThreadId != null
            ? { messageThreadId: Number(binding.messageThreadId) }
            : {}),
          action: 'typing',
        },
      })
      .catch(() => {})
  }

  const startTypingHeartbeat = () => {
    if (typingTimer) return
    dispatchedAt = now()
    sendTyping()
    if (typingIntervalMs > 0) {
      typingTimer = setInterval(sendTyping, typingIntervalMs)
      if (typeof typingTimer.unref === 'function') typingTimer.unref()
    }
  }

  const stopTypingHeartbeat = () => {
    if (typingTimer) {
      clearInterval(typingTimer)
      typingTimer = null
    }
  }

  let res
  try {
    res = await dispatchStreamImpl({
      bin: pageBin,
      args: [
        `agents.${binding.agent}`,
        'follow',
        ...(binding.context ? ['--context', binding.context] : []),
        '--await',
        '--stream-events',
        '--json',
        prompt,
      ],
      onEventLine: (evt) => {
        if (evt && evt.event === 'dispatched') {
          startTypingHeartbeat()
        }
        if (evt && evt.event === 'persisted') {
          ackPersistedRead()
        }
      },
    })
  } finally {
    stopTypingHeartbeat()
  }

  if (res.exitCode !== 0) {
    return {
      handled: true,
      ok: false,
      agent: binding.agent,
      context: binding.context,
      readAcked,
      error: res.stderr || res.stdout || `exit ${res.exitCode}`,
    }
  }

  let parsed = null
  try {
    parsed = JSON.parse(String(res.stdout || '').trim())
  } catch {
    parsed = { ok: true, assistantText: String(res.stdout || '').trim() }
  }
  if (parsed?.persisted) {
    ackPersistedRead()
  }

  const replyText = String(parsed?.assistantText || '').trim()
  const silentMarkers = new Set([
    'NO_REPLY',
    '[silent]',
    '[aborted]',
    '[cancelled]',
  ])

  let replied = false
  if (
    bot.autoReply &&
    replyText &&
    !silentMarkers.has(replyText) &&
    !store.hasOutboundDispatchSince({
      conversationId,
      sinceTs: dispatchedAt || startedAt,
    })
  ) {
    await dispatchOutboundMessage({
      bot,
      chatId: binding.chatId,
      conversationId,
      messageThreadId: binding.messageThreadId,
      text: replyText,
      filesDir,
      eventsClient,
      store,
      now,
    })
    replied = true
  }

  return {
    handled: true,
    ok: true,
    agent: binding.agent,
    context: binding.context,
    conversationId,
    typingTriggered: dispatchedAt !== null,
    readAcked,
    replied,
  }
}

module.exports = {
  resolveInboundTarget,
  resolveContextForInbound,
  ensurePageContext,
  formatInboundPrompt,
  dispatchOutboundMessage,
  dispatchInboundToAgent,
}
