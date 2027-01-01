const { spawn } = require('node:child_process')

const DEFAULT_REPLAY_LOOKBACK_MS = 24 * 60 * 60 * 1000

const defaultSpawnStream = ({ bin, args, onEventLine = () => {} }) =>
  new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let errBuf = ''

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk) => {
      const s = chunk.toString()
      stderr += s
      errBuf += s
      const lines = errBuf.split(/\r?\n/)
      errBuf = lines.pop() || ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          onEventLine(JSON.parse(trimmed))
        } catch {}
      }
    })
    child.on('error', (err) => {
      resolve({ exitCode: 1, stdout, stderr: err.message })
    })
    child.on('close', (code) => {
      const tail = errBuf.trim()
      if (tail) {
        try {
          onEventLine(JSON.parse(tail))
        } catch {}
      }
      resolve({ exitCode: code ?? 1, stdout, stderr })
    })
  })

const queryAllEvents = async ({
  eventsClient,
  type = null,
  predicate = null,
  pageSize = 200,
} = {}) => {
  if (typeof eventsClient?.query !== 'function') return []
  const out = []
  let cursor = ''
  while (true) {
    const res = await eventsClient.query({
      type,
      predicate,
      cursor,
      limit: pageSize,
    })
    const batch = Array.isArray(res?.events) ? res.events : []
    out.push(...batch)
    const next = res?.nextCursor || ''
    if (batch.length < pageSize || !next || next === cursor) break
    cursor = next
  }
  return out
}

const emitConversationRead = async ({
  eventsClient,
  conversationId,
  channelId,
  interactionId,
} = {}) => {
  if (
    typeof eventsClient?.emit !== 'function' ||
    !conversationId ||
    !channelId ||
    !interactionId
  ) {
    return null
  }
  return eventsClient.emit({
    type: 'coms.conversation.read',
    version: '1.0.0',
    payload: {
      conversationId,
      channelId,
      latestSeenInteractionId: interactionId,
    },
  })
}

const findUnreadInteractions = async ({
  eventsClient,
  targetChannelIds = [],
  lookbackMs = DEFAULT_REPLAY_LOOKBACK_MS,
  now = Date.now,
} = {}) => {
  const targets = new Set([...(targetChannelIds || [])].filter(Boolean))
  if (targets.size === 0 || typeof eventsClient?.query !== 'function') return []

  const sinceMs = Math.max(0, now() - Math.max(0, Number(lookbackMs) || 0))
  const [emitted, reads] = await Promise.all([
    queryAllEvents({
      eventsClient,
      type: 'coms.interaction.emitted',
      predicate: { '.timestamp': { gte: sinceMs } },
    }),
    queryAllEvents({
      eventsClient,
      type: 'coms.conversation.read',
    }),
  ])

  const latestReadByKey = new Map()
  for (const ev of reads) {
    const p = ev?.payload || {}
    if (!p.conversationId || !p.channelId || !p.latestSeenInteractionId) {
      continue
    }
    if (!targets.has(p.channelId)) continue
    latestReadByKey.set(`${p.channelId}:${p.conversationId}`, {
      interactionId: p.latestSeenInteractionId,
      timestamp: Number(ev.timestamp || 0),
    })
  }

  const byConvChannel = new Map()
  for (const ev of emitted) {
    const p = ev?.payload || {}
    if (!p.id || !p.conversationId || targets.has(p.channelId)) continue
    const recipients = Array.isArray(p.recipients) ? p.recipients : []
    for (const r of recipients) {
      const ch = r?.channelId
      if (!ch || !targets.has(ch)) continue
      const key = `${ch}:${p.conversationId}`
      if (!byConvChannel.has(key)) byConvChannel.set(key, [])
      byConvChannel.get(key).push(ev)
    }
  }

  const unreadById = new Map()
  for (const [key, list] of byConvChannel.entries()) {
    const readInfo = latestReadByKey.get(key)
    let pending = list
    if (readInfo) {
      const idx = list.findIndex(
        (ev) => ev?.payload?.id === readInfo.interactionId,
      )
      pending =
        idx >= 0
          ? list.slice(idx + 1)
          : list.filter(
              (ev) =>
                Number(ev.timestamp || 0) > Number(readInfo.timestamp || 0),
            )
    }
    for (const ev of pending) {
      if (ev?.id && !unreadById.has(ev.id)) {
        unreadById.set(ev.id, ev)
      }
    }
  }

  return Array.from(unreadById.values()).sort((a, b) =>
    String(a.id).localeCompare(String(b.id)),
  )
}

module.exports = {
  DEFAULT_REPLAY_LOOKBACK_MS,
  defaultSpawnStream,
  queryAllEvents,
  emitConversationRead,
  findUnreadInteractions,
}
