const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { EventsEngine } = require('@sullux/event-engine')
const { SqliteDb } = require('@sullux/event-engine/db/sqlite')
const { toSlug } = require('./config')
const { isEventsDaemonReachable, requestJson } = require('./eventsClient')

const DEFAULT_MAX_BYTES = 12000

const safeParseJson = (raw) => {
  if (raw && typeof raw === 'object') return raw
  try {
    return JSON.parse(String(raw || '{}'))
  } catch {
    return {}
  }
}

const formatTimestamp = (ts) => {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return String(ts || '')
  return new Date(n).toISOString().slice(11, 19)
}

const openCursorsDb = (cursorsDbPath) => {
  fs.mkdirSync(path.dirname(cursorsDbPath), { recursive: true })
  const db = new DatabaseSync(cursorsDbPath)
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_cursors (
      room_id TEXT NOT NULL,
      agent TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (room_id, agent)
    );
  `)
  return db
}

const createLocalRoomEngine = async (fallbackDbPath) => {
  fs.mkdirSync(path.dirname(fallbackDbPath), { recursive: true })
  const db = SqliteDb({ dbPath: fallbackDbPath })
  const engine = EventsEngine({
    db,
    eventDefinitions: {
      'room.created': { version: '1.0.0', schema: { type: 'object' } },
      'room.message.posted': { version: '1.0.0', schema: { type: 'object' } },
      'room.member.added': { version: '1.0.0', schema: { type: 'object' } },
      'room.paused': { version: '1.0.0', schema: { type: 'object' } },
      'room.resumed': { version: '1.0.0', schema: { type: 'object' } },
      'room.topic.bound': { version: '1.0.0', schema: { type: 'object' } },
    },
  })
  return {
    emit: (evt) => engine.ingress(evt),
    close: () => {
      try {
        engine.close?.()
      } catch {}
    },
  }
}

const RoomStore = ({ config, now = Date.now } = {}) => {
  const cursorsDb = openCursorsDb(config.cursorsDbPath)

  const readRoomEventsFromDb = (dbPath) => {
    if (!dbPath || !fs.existsSync(dbPath)) return []
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const hasEvents = db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'`,
        )
        .get()
      if (!hasEvents) return []
      return db
        .prepare(
          `SELECT rowid AS seq, id, type, version, payload, timestamp
           FROM events
           WHERE type LIKE 'room.%'
           ORDER BY rowid ASC`,
        )
        .all()
        .map((r) => ({
          seq: Number(r.seq),
          id: r.id,
          type: r.type,
          version: r.version,
          payload: safeParseJson(r.payload),
          timestamp: Number(r.timestamp || 0),
        }))
    } finally {
      db.close()
    }
  }

  const readRoomEvents = async () => {
    const eventsRows = readRoomEventsFromDb(config.eventsDbPath)
    if (eventsRows.length) return eventsRows
    if (await isEventsDaemonReachable({ config })) {
      try {
        const res = await requestJson({
          endpoint: config.endpoint,
          token: config.token,
          method: 'GET',
          reqPath: '/events?limit=2000',
        })
        return (res?.events || [])
          .filter((e) => String(e?.type || '').startsWith('room.'))
          .map((e, idx) => ({
            seq: Number(e.seq || idx + 1),
            id: e.id,
            type: e.type,
            version: e.version || '1.0.0',
            payload: safeParseJson(e.payload),
            timestamp: Number(e.timestamp || 0),
          }))
      } catch {}
    }
    return readRoomEventsFromDb(config.fallbackDbPath)
  }

  const emitRoomEvent = async (type, payload) => {
    const evt = {
      type,
      version: '1.0.0',
      payload,
      timestamp: now(),
    }
    if (await isEventsDaemonReachable({ config })) {
      return requestJson({
        endpoint: config.endpoint,
        token: config.token,
        method: 'POST',
        reqPath: '/events',
        body: evt,
      })
    }
    const local = await createLocalRoomEngine(config.fallbackDbPath)
    try {
      return await local.emit(evt)
    } finally {
      local.close()
    }
  }

  const projectState = async () => {
    const events = await readRoomEvents()
    const rooms = new Map()
    const messagesByRoom = new Map()

    for (const ev of events) {
      const p = ev.payload || {}
      const roomId = toSlug(p.roomId || '')
      if (!roomId) continue

      if (ev.type === 'room.created') {
        const members = [
          ...new Set(
            (Array.isArray(p.members) ? p.members : [])
              .map((m) => toSlug(m))
              .filter(Boolean),
          ),
        ]
        rooms.set(roomId, {
          id: roomId,
          title: String(p.title || roomId),
          members,
          createdBy: p.createdBy ? String(p.createdBy) : 'human',
          paused: false,
          createdAt: ev.timestamp || now(),
          updatedAt: ev.timestamp || now(),
          messageCount: 0,
          topic: null,
        })
        if (!messagesByRoom.has(roomId)) messagesByRoom.set(roomId, [])
      } else if (ev.type === 'room.member.added') {
        const room = rooms.get(roomId)
        if (!room) continue
        const added = (Array.isArray(p.members) ? p.members : [p.agent])
          .map((m) => toSlug(m))
          .filter(Boolean)
        room.members = [...new Set([...room.members, ...added])]
        room.updatedAt = ev.timestamp || room.updatedAt
      } else if (ev.type === 'room.paused') {
        const room = rooms.get(roomId)
        if (room) room.paused = true
      } else if (ev.type === 'room.resumed') {
        const room = rooms.get(roomId)
        if (room) room.paused = false
      } else if (ev.type === 'room.topic.bound') {
        const room = rooms.get(roomId)
        if (room) {
          room.topic = {
            transport: p.transport || 'telegram',
            chatId: p.chatId,
            messageThreadId: Number(p.messageThreadId || 0),
            title: p.title || room.title,
          }
        }
      } else if (ev.type === 'room.message.posted') {
        if (!rooms.has(roomId)) {
          rooms.set(roomId, {
            id: roomId,
            title: String(p.title || roomId),
            members: [],
            createdBy: String(p.from || 'human'),
            paused: false,
            createdAt: ev.timestamp || now(),
            updatedAt: ev.timestamp || now(),
            messageCount: 0,
            topic: null,
          })
          messagesByRoom.set(roomId, [])
        }
        const room = rooms.get(roomId)
        const list = messagesByRoom.get(roomId)
        const msg = {
          seq: ev.seq,
          id: p.messageId || ev.id,
          roomId,
          from: String(p.from || 'human'),
          to: Array.isArray(p.to) ? p.to.map(String) : [],
          text: String(p.text || ''),
          askHuman: Boolean(p.askHuman),
          timestamp: ev.timestamp || now(),
        }
        list.push(msg)
        room.messageCount = list.length
        room.updatedAt = msg.timestamp
        if (msg.from !== 'human' && msg.from !== 'system') {
          const slug = toSlug(msg.from)
          if (slug && !room.members.includes(slug)) room.members.push(slug)
        }
      }
    }

    return {
      rooms: [...rooms.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      roomsById: rooms,
      messagesByRoom,
    }
  }

  const getCursor = (roomId, agent) => {
    const row = cursorsDb
      .prepare(
        `SELECT last_seq FROM room_cursors WHERE room_id = ? AND agent = ?`,
      )
      .get(toSlug(roomId), toSlug(agent))
    return Number(row?.last_seq || 0)
  }

  const setCursor = (roomId, agent, lastSeq) => {
    cursorsDb
      .prepare(
        `INSERT INTO room_cursors (room_id, agent, last_seq, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(room_id, agent) DO UPDATE SET
           last_seq = excluded.last_seq,
           updated_at = excluded.updated_at`,
      )
      .run(toSlug(roomId), toSlug(agent), Number(lastSeq), now())
  }

  const createRoom = async ({
    id = null,
    title,
    members = [],
    createdBy = 'human',
  }) => {
    const roomId = toSlug(id || title)
    if (!roomId) throw new Error('Room title or id is required.')
    const st = await projectState()
    const existing = st.roomsById.get(roomId)
    if (existing) return existing
    const normalizedMembers = [
      ...new Set(members.map((m) => toSlug(m)).filter(Boolean)),
    ]
    await emitRoomEvent('room.created', {
      roomId,
      title: String(title || roomId).trim(),
      members: normalizedMembers,
      createdBy: String(createdBy || 'human'),
    })
    return (await projectState()).roomsById.get(roomId)
  }

  const postMessage = async ({
    roomId,
    from = 'human',
    to = [],
    text,
    askHuman = false,
    title = null,
  }) => {
    const slug = toSlug(roomId)
    if (!slug) throw new Error('roomId is required.')
    const body = String(text || '').trim()
    if (!body) throw new Error('Message text is required.')
    const st = await projectState()
    const room = st.roomsById.get(slug)
    const messageId = `rmsg_${crypto.randomUUID()}`
    const normalizedTo = (Array.isArray(to) ? to : [to])
      .map((x) => String(x || '').trim())
      .filter(Boolean)
    await emitRoomEvent('room.message.posted', {
      roomId: slug,
      title: title || room?.title || slug,
      from: String(from || 'human'),
      to: normalizedTo,
      text: body,
      askHuman: Boolean(askHuman),
      messageId,
    })
    return {
      roomId: slug,
      messageId,
      from: String(from || 'human'),
      to: normalizedTo,
      text: body,
      askHuman: Boolean(askHuman),
    }
  }

  const addMembers = async ({ roomId, members = [] }) => {
    const slug = toSlug(roomId)
    const cleaned = [...new Set(members.map((m) => toSlug(m)).filter(Boolean))]
    if (!slug || !cleaned.length)
      throw new Error('roomId and members required.')
    await emitRoomEvent('room.member.added', {
      roomId: slug,
      members: cleaned,
    })
    return (await projectState()).roomsById.get(slug)
  }

  const pauseRoom = async ({ roomId, by = 'human' }) => {
    const slug = toSlug(roomId)
    await emitRoomEvent('room.paused', { roomId: slug, by })
    return { roomId: slug, paused: true }
  }

  const resumeRoom = async ({ roomId, by = 'human' }) => {
    const slug = toSlug(roomId)
    await emitRoomEvent('room.resumed', { roomId: slug, by })
    return { roomId: slug, paused: false }
  }

  const bindTopic = async ({
    roomId,
    transport = 'telegram',
    chatId,
    messageThreadId,
    title = null,
  }) => {
    const slug = toSlug(roomId)
    await emitRoomEvent('room.topic.bound', {
      roomId: slug,
      transport,
      chatId: String(chatId),
      messageThreadId: Number(messageThreadId),
      ...(title ? { title } : {}),
    })
    return {
      roomId: slug,
      transport,
      chatId: String(chatId),
      messageThreadId: Number(messageThreadId),
    }
  }

  const listRooms = async () => (await projectState()).rooms

  const getRoom = async (roomId) =>
    (await projectState()).roomsById.get(toSlug(roomId)) || null

  const listMessages = async (roomId, { limit = 100 } = {}) => {
    const st = await projectState()
    const msgs = st.messagesByRoom.get(toSlug(roomId)) || []
    return limit > 0 ? msgs.slice(-limit) : msgs
  }

  const pullUnread = async ({
    roomId,
    agent,
    maxBytes = DEFAULT_MAX_BYTES,
  }) => {
    const rSlug = toSlug(roomId)
    const aSlug = toSlug(agent)
    if (!rSlug || !aSlug) throw new Error('roomId and agent are required.')
    const st = await projectState()
    const room = st.roomsById.get(rSlug)
    if (!room) {
      return {
        skip: true,
        message: '',
        count: 0,
        remainingCount: 0,
        hasMore: false,
      }
    }
    const allMsgs = st.messagesByRoom.get(rSlug) || []
    const lastSeq = getCursor(rSlug, aSlug)
    const unread = allMsgs.filter(
      (m) => m.seq > lastSeq && toSlug(m.from) !== aSlug,
    )
    if (!unread.length) {
      const maxSeq = allMsgs.length ? allMsgs[allMsgs.length - 1].seq : lastSeq
      if (maxSeq > lastSeq) setCursor(rSlug, aSlug, maxSeq)
      return {
        skip: true,
        message: '',
        count: 0,
        remainingCount: 0,
        hasMore: false,
      }
    }

    const budget = Math.max(512, Number(maxBytes) || DEFAULT_MAX_BYTES)
    const taken = []
    let bytes = 0
    for (const msg of unread) {
      const toTag = msg.to?.length ? ` -> ${msg.to.join(',')}` : ''
      const humanTag = msg.askHuman ? ' [NEEDS HUMAN]' : ''
      const line = `[${formatTimestamp(msg.timestamp)}] ${msg.from}${toTag}${humanTag}: ${msg.text}`
      const lineBytes = Buffer.byteLength(line, 'utf8') + 1
      if (taken.length > 0 && bytes + lineBytes > budget) break
      taken.push({ msg, line })
      bytes += lineBytes
    }

    const lastTaken = taken[taken.length - 1].msg
    setCursor(rSlug, aSlug, lastTaken.seq)

    const remainingCount = unread.length - taken.length
    const hasMore = remainingCount > 0

    const lines = [
      `[ROOM: ${room.title} (id: ${room.id})]`,
      `Members: ${room.members.join(', ') || '(none)'}`,
      '',
      ...taken.map((t) => t.line),
      '',
      '---',
      'Room Etiquette:',
      `- Reply with \`rooms say ${room.id} "..."\` ONLY if you are addressed or have substantive input.`,
      '- If no response is needed from you, finish silently ("No response needed.") without calling `rooms say`.',
    ]

    if (hasMore) {
      lines.push(
        `... ${remainingCount} more unread message${remainingCount === 1 ? '' : 's'} remain. If you want to read the rest before deciding whether to reply, finish without calling \`rooms say\` and output: "Ready for the remaining messages."`,
      )
    }

    return {
      skip: false,
      roomId: room.id,
      agent: aSlug,
      count: taken.length,
      remainingCount,
      hasMore,
      message: lines.join('\n'),
    }
  }

  const close = () => {
    try {
      cursorsDb.close()
    } catch {}
  }

  return {
    createRoom,
    postMessage,
    addMembers,
    pauseRoom,
    resumeRoom,
    bindTopic,
    listRooms,
    getRoom,
    listMessages,
    pullUnread,
    getCursor,
    setCursor,
    close,
  }
}

module.exports = {
  DEFAULT_MAX_BYTES,
  RoomStore,
}
