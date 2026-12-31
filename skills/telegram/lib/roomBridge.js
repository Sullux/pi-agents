const crypto = require('node:crypto')
const {
  deriveBotChannelId,
  deriveConversationId,
} = require('@sullux/event-engine-telegram-plugin/lib/ids')
const { toSlug } = require('./config')
const {
  consumePendingManagedBot,
  persistManagedBot,
  persistPairedUserId,
  telegramJsonCall,
} = require('./onboarding')

const RoomTelegramBridge = ({
  config,
  eventsClient,
  fetchImpl = globalThis.fetch,
  pendingPairingCodes = new Map(), // code -> { botId?, agent?, resolve? }
  pendingManagedAgents = [], // FIFO queue of { agent, botId } waiting for managed_bot_created
  onConfigUpdated = () => {},
  stderr = () => {},
} = {}) => {
  const topicsByRoom = new Map() // roomId -> { chatId, messageThreadId, title }
  const roomsByThread = new Map() // `${chatId}:${messageThreadId}` -> roomId
  const roomsByConvId = new Map() // sha256 conversationId -> roomId
  const titlesByRoom = new Map()
  const syncedBotTopics = new Set() // `${botId}:${roomId}`
  const seenInboundIds = new Set()

  const rememberTopic = ({ roomId, chatId, messageThreadId, title }) => {
    const slug = toSlug(roomId)
    if (!slug || !chatId || !messageThreadId) return
    const info = {
      roomId: slug,
      chatId: Number(chatId),
      messageThreadId: Number(messageThreadId),
      title: title || titlesByRoom.get(slug) || slug,
    }
    topicsByRoom.set(slug, info)
    roomsByThread.set(`${info.chatId}:${info.messageThreadId}`, slug)
    for (const bot of config.bots || []) {
      roomsByConvId.set(
        deriveConversationId(bot.id, info.chatId, info.messageThreadId),
        slug,
      )
    }
  }

  const hydrate = async () => {
    try {
      const res = await eventsClient.query({
        type: 'room.topic.bound',
        limit: 500,
      })
      for (const ev of res?.events || []) {
        const p = ev?.payload || {}
        if (p.transport === 'telegram' || !p.transport) {
          rememberTopic(p)
        }
      }
    } catch {}
  }

  const pickManagerBot = () =>
    config.managerBot ||
    config.bots.find((b) => b.canManageBots) ||
    config.bots.find((b) => b.token) ||
    null

  const syncTopicForBot = async ({ bot, chatId, messageThreadId, title }) => {
    const key = `${bot.id}:${chatId}:${messageThreadId}`
    if (syncedBotTopics.has(key)) return
    syncedBotTopics.add(key)
    await eventsClient.emit({
      type: 'telegram.topic.synced',
      version: '1.0.0',
      payload: {
        botId: bot.id,
        chatId: Number(chatId),
        conversationId: deriveConversationId(
          bot.id,
          Number(chatId),
          Number(messageThreadId),
        ),
        messageThreadId: Number(messageThreadId),
        ...(title ? { title } : {}),
        action: 'created',
      },
    })
  }

  const ensureSupergroupTopic = async ({ roomId, title }) => {
    const slug = toSlug(roomId)
    const existing = topicsByRoom.get(slug)
    if (existing) return existing

    const chatId = Number(config.supergroupChatId)
    if (!Number.isFinite(chatId) || chatId >= 0) return null

    const creator = pickManagerBot()
    if (!creator?.token) return null

    const topicName = String(title || titlesByRoom.get(slug) || slug).slice(
      0,
      128,
    )
    const created = await telegramJsonCall({
      token: creator.token,
      method: 'createForumTopic',
      body: { chat_id: chatId, name: topicName },
      fetchImpl,
    })
    const messageThreadId = Number(created?.message_thread_id || 0)
    if (!messageThreadId) return null

    rememberTopic({ roomId: slug, chatId, messageThreadId, title: topicName })

    await eventsClient.emit({
      type: 'room.topic.bound',
      version: '1.0.0',
      payload: {
        roomId: slug,
        transport: 'telegram',
        chatId: String(chatId),
        messageThreadId,
        title: topicName,
      },
    })

    for (const bot of config.bots) {
      await syncTopicForBot({
        bot,
        chatId,
        messageThreadId,
        title: topicName,
      })
    }

    return topicsByRoom.get(slug)
  }

  const postRoomMessageToTelegram = async (evt) => {
    const p = evt.payload || {}
    const roomId = toSlug(p.roomId || '')
    if (!roomId) return { handled: false }
    if (p.source === 'telegram') return { handled: false }

    const chatId = Number(config.supergroupChatId)
    if (!Number.isFinite(chatId) || chatId >= 0) return { handled: false }

    const topic = await ensureSupergroupTopic({
      roomId,
      title: p.title || titlesByRoom.get(roomId) || roomId,
    })
    if (!topic) return { handled: false }

    const fromSlug = toSlug(p.from || '')
    const agentBot =
      config.bots.find((b) => b.agent && toSlug(b.agent) === fromSlug) || null
    const senderBot = agentBot || pickManagerBot()
    if (!senderBot) return { handled: false }

    await syncTopicForBot({
      bot: senderBot,
      chatId: topic.chatId,
      messageThreadId: topic.messageThreadId,
      title: topic.title,
    })

    const text = agentBot ? String(p.text || '') : `[${p.from}]: ${p.text}`
    const convId = deriveConversationId(
      senderBot.id,
      topic.chatId,
      topic.messageThreadId,
    )

    await eventsClient.emit({
      type: 'coms.interaction.dispatch.requested',
      version: '1.0.0',
      payload: {
        id: `roomtg_${crypto.randomUUID()}`,
        conversationId: convId,
        channelId: deriveBotChannelId(senderBot.id),
        content: [{ type: 'text/markdown', value: text }],
        meta: {
          telegram: {
            chatId: topic.chatId,
            messageThreadId: topic.messageThreadId,
          },
        },
      },
    })

    return { handled: true, roomId, botId: senderBot.id }
  }

  const handleEvent = async (evt) => {
    if (!evt || !evt.type) return { handled: false }
    const p = evt.payload || {}

    if (evt.type === 'room.created') {
      const slug = toSlug(p.roomId || '')
      if (slug && p.title) titlesByRoom.set(slug, p.title)
      if (slug && config.supergroupChatId) {
        await ensureSupergroupTopic({ roomId: slug, title: p.title }).catch(
          (err) => stderr(`[roomBridge] topic create failed: ${err.message}\n`),
        )
      }
      return { handled: true }
    }

    if (evt.type === 'room.topic.bound') {
      rememberTopic(p)
      return { handled: true }
    }

    if (evt.type === 'room.message.posted') {
      return postRoomMessageToTelegram(evt)
    }

    if (evt.type === 'coms.interaction.emitted') {
      const sgId = Number(config.supergroupChatId)
      if (!Number.isFinite(sgId) || sgId >= 0) return { handled: false }

      const m = String(p.providerUniqueId || '').match(
        /^tg:([^:]+):(-?\d+):(\d+)$/,
      )
      if (!m) return { handled: false }
      const chatId = Number(m[2])
      const tgMsgId = m[3]
      if (chatId !== sgId) return { handled: false }

      const dedupeKey = `${chatId}:${tgMsgId}`
      if (seenInboundIds.has(dedupeKey))
        return { handled: true, duplicate: true }
      seenInboundIds.add(dedupeKey)
      if (seenInboundIds.size > 2000) {
        seenInboundIds.delete(seenInboundIds.values().next().value)
      }

      const threadId = Number(p.meta?.telegram?.messageThreadId || 0)
      const roomId =
        roomsByConvId.get(p.conversationId) ||
        (threadId ? roomsByThread.get(`${chatId}:${threadId}`) : null)
      if (!roomId) return { handled: false }

      const text = (Array.isArray(p.content) ? p.content : [])
        .map((n) => n?.value || '')
        .filter(Boolean)
        .join('\n')
        .trim()
      if (!text) return { handled: false }

      await eventsClient.emit({
        type: 'room.message.posted',
        version: '1.0.0',
        payload: {
          roomId,
          title: titlesByRoom.get(roomId) || roomId,
          from: 'human',
          to: [],
          text,
          askHuman: false,
          source: 'telegram',
          messageId: `rmsg_${crypto.randomUUID()}`,
        },
      })
      return { handled: true, roomId, forwardedToRoom: true }
    }

    if (evt.type === 'telegram.pairing.requested') {
      const code = String(p.code || '').trim()
      const pending = pendingPairingCodes.get(code)
      if (!pending && pendingPairingCodes.size > 0) return { handled: false }
      const saved = persistPairedUserId({
        configPath: config.configPath,
        userId: p.fromUserId,
        botId: pending?.botId || null,
      })
      if (pending) {
        pendingPairingCodes.delete(code)
        pending.resolve?.(saved)
      }
      onConfigUpdated(saved)
      return { handled: true, pairedUserId: saved.userId }
    }

    if (evt.type === 'telegram.managed_bot.updated') {
      if (p.error && !p.token) {
        stderr(`[roomBridge] managed_bot token error: ${p.error}\n`)
        return { handled: false, error: p.error }
      }
      const pending =
        consumePendingManagedBot({
          configPath: config.configPath,
          username: p.username,
        }) ||
        pendingManagedAgents.shift() ||
        {}
      const saved = persistManagedBot({
        configPath: config.configPath,
        botId:
          pending.botId ||
          pending.agent ||
          p.username ||
          `bot-${p.managedBotUserId}`,
        agent: pending.agent || p.name || p.username || 'assistant',
        username: p.username || null,
        token: p.token || '',
      })
      onConfigUpdated(saved)
      return { handled: true, managedBot: saved.bot }
    }

    return { handled: false }
  }

  return {
    hydrate,
    handleEvent,
    getTopicForRoom: (roomId) => topicsByRoom.get(toSlug(roomId)) || null,
  }
}

module.exports = {
  RoomTelegramBridge,
}
