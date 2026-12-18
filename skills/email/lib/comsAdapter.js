const fs = require('node:fs')
const { DatabaseSync } = require('node:sqlite')

const parseJson = (raw, fallback) => {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

const tableExists = (rawDb, name) =>
  Boolean(
    rawDb
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
      )
      .get(name),
  )

const readComsEvents = ({ comsDbPath, sinceRowId = 0, limit = 100 }) => {
  if (!comsDbPath || !fs.existsSync(comsDbPath)) {
    throw new Error(`coms.db not found at ${comsDbPath}`)
  }
  const db = new DatabaseSync(comsDbPath, { readOnly: true })
  try {
    if (!tableExists(db, 'events')) return []
    const rows = db
      .prepare(
        `SELECT rowid AS seq, id, type, timestamp, payload
         FROM events
         WHERE type = 'email.received' AND rowid > ?
         ORDER BY rowid ASC
         LIMIT ?`,
      )
      .all(Number(sinceRowId || 0), Number(limit || 100))
    return rows.map((r) => ({
      seq: Number(r.seq),
      id: r.id,
      type: r.type,
      timestamp: Number(r.timestamp || Date.now()),
      payload: parseJson(r.payload, {}),
    }))
  } finally {
    db.close()
  }
}

const readComsInteractions = ({ comsDbPath, query = '', limit = 20 }) => {
  if (!comsDbPath || !fs.existsSync(comsDbPath)) {
    throw new Error(`coms.db not found at ${comsDbPath}`)
  }
  const db = new DatabaseSync(comsDbPath, { readOnly: true })
  try {
    if (!tableExists(db, 'coms_interactions')) return []
    const q = String(query || '')
      .trim()
      .toLowerCase()
    const rows = db
      .prepare(
        `SELECT i.id, i.conversation_id, i.channel_id, i.provider_unique_id,
                i.tags, i.content, c.title AS subject, ch.address AS from_address,
                ch.label AS from_name
         FROM coms_interactions i
         LEFT JOIN coms_conversations c ON c.id = i.conversation_id
         LEFT JOIN coms_channels ch ON ch.id = i.channel_id
         ORDER BY i.rowid DESC
         LIMIT 200`,
      )
      .all()

    const results = []
    for (const row of rows) {
      const content = parseJson(row.content, [])
      const md =
        content.find((c) => c?.type === 'text/markdown')?.value ||
        content.find((c) => c?.type === 'text/plain')?.value ||
        ''
      const hay =
        `${row.subject || ''} ${row.from_address || ''} ${md}`.toLowerCase()
      if (q && !hay.includes(q)) continue
      results.push({
        id: row.id,
        conversationId: row.conversation_id,
        messageId: row.provider_unique_id || '',
        fromAddress: row.from_address || '',
        fromName: row.from_name || '',
        subject: row.subject || '(no subject)',
        tags: parseJson(row.tags, []),
        bodyMarkdown: md,
      })
      if (results.length >= limit) break
    }
    return results
  } finally {
    db.close()
  }
}

const importFromComsDb = async ({
  store,
  comsDbPath,
  account = 'coms',
  limit = 100,
  backfill = false,
}) => {
  const cursorKey = `coms-import:${comsDbPath}`
  const sinceSeq = store.getDispatchCursor(cursorKey)
  const events = readComsEvents({ comsDbPath, sinceRowId: sinceSeq, limit })
  let imported = 0
  let maxSeq = sinceSeq

  for (const evt of events) {
    const p = evt.payload || {}
    await store.ingestEmail({
      account,
      backfill,
      rawMsg: {
        messageId: p.messageId || evt.id,
        from: p.from || '',
        to: p.to || [],
        cc: p.cc || [],
        subject: p.subject || '(no subject)',
        inReplyTo: p.inReplyTo || '',
        references: p.references || [],
        text: p.text || '',
        html: p.html || '',
        folder: p.folder || 'INBOX',
        uid: Number(p.uid || 0),
        flags: p.flags || [],
        receivedAt: p.date || evt.timestamp,
      },
    })
    imported++
    if (evt.seq > maxSeq) maxSeq = evt.seq
  }

  if (maxSeq > sinceSeq) {
    await store.setDispatchCursor(cursorKey, maxSeq)
  }

  return { imported, sinceSeq, maxSeq }
}

module.exports = {
  readComsEvents,
  readComsInteractions,
  importFromComsDb,
}
