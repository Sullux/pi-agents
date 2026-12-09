const { EventsEngine } = require('@sullux/event-engine')
const { syncFtsRow } = require('./schema')

const createMemoryEngine = ({ db, rawDb, now = Date.now }) => {
  const nextSeq = () => {
    const row = rawDb
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM memories`)
      .get()
    return Number(row?.maxSeq || 0) + 1
  }

  const definitions = [
    {
      type: 'memory.recorded',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id, key }) => `memory#${key || id}`,
    },
    {
      type: 'memory.updated',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `memory#${id}`,
    },
    {
      type: 'memory.forgotten',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `memory#${id}`,
    },
    {
      type: 'memory.recalled',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `memory#${id || 'batch'}`,
    },
    {
      type: 'memory.attended',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `memory#${id}`,
    },
  ]

  const projections = {
    'memory.recorded': (evt) => {
      const p = evt.payload
      const ts = evt.timestamp
      const tagsJson = JSON.stringify(Array.isArray(p.tags) ? p.tags : [])

      if (p.key) {
        const existingByKey = rawDb
          .prepare(`SELECT id FROM memories WHERE mem_key = ?`)
          .get(p.key)
        if (existingByKey) {
          rawDb
            .prepare(
              `UPDATE memories
               SET kind = ?, context = ?, tags = ?, content = ?, source = ?, confidence = ?,
                   session_id = COALESCE(NULLIF(?, ''), session_id),
                   entry_id = COALESCE(NULLIF(?, ''), entry_id),
                   compaction_epoch = CASE WHEN ? > 0 THEN ? ELSE compaction_epoch END,
                   forgotten = 0, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              p.kind || 'fact',
              p.context || '',
              tagsJson,
              p.content,
              p.source || 'explicit',
              p.confidence ?? 1.0,
              p.sessionId || '',
              p.entryId || '',
              Number(p.compactionEpoch || 0),
              Number(p.compactionEpoch || 0),
              ts,
              existingByKey.id,
            )
          const updated = rawDb
            .prepare(`SELECT * FROM memories WHERE id = ?`)
            .get(existingByKey.id)
          syncFtsRow(rawDb, updated)
          return
        }
      }

      const seq = Number(p.seq || 0) > 0 ? Number(p.seq) : nextSeq()
      rawDb
        .prepare(
          `INSERT INTO memories (
             id, mem_key, kind, context, tags, content, source, confidence, forgotten,
             seq, session_id, entry_id, compaction_epoch,
             recall_count, last_recalled_at, useful_count, last_useful_at,
             created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?)`,
        )
        .run(
          p.id,
          p.key || null,
          p.kind || 'fact',
          p.context || '',
          tagsJson,
          p.content,
          p.source || 'explicit',
          p.confidence ?? 1.0,
          seq,
          p.sessionId || '',
          p.entryId || '',
          Number(p.compactionEpoch || 0),
          ts,
          ts,
        )
      const inserted = rawDb
        .prepare(`SELECT * FROM memories WHERE id = ?`)
        .get(p.id)
      syncFtsRow(rawDb, inserted)
    },
    'memory.updated': (evt) => {
      const p = evt.payload
      const cur = rawDb.prepare(`SELECT * FROM memories WHERE id = ?`).get(p.id)
      if (!cur) return
      rawDb
        .prepare(
          `UPDATE memories
           SET kind = ?, context = ?, tags = ?, content = ?, confidence = ?, forgotten = 0, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          p.kind ?? cur.kind,
          p.context ?? cur.context,
          p.tags !== undefined ? JSON.stringify(p.tags) : cur.tags,
          p.content ?? cur.content,
          p.confidence ?? cur.confidence,
          evt.timestamp,
          p.id,
        )
      const updated = rawDb
        .prepare(`SELECT * FROM memories WHERE id = ?`)
        .get(p.id)
      syncFtsRow(rawDb, updated)
    },
    'memory.forgotten': (evt) => {
      rawDb
        .prepare(
          `UPDATE memories SET forgotten = 1, updated_at = ? WHERE id = ?`,
        )
        .run(evt.timestamp, evt.payload.id)
      rawDb.prepare(`DELETE FROM memories_fts WHERE id = ?`).run(evt.payload.id)
    },
    'memory.recalled': (evt) => {
      const ids = Array.isArray(evt.payload.ids) ? evt.payload.ids : []
      const stmt = rawDb.prepare(
        `UPDATE memories
         SET recall_count = recall_count + 1, last_recalled_at = ?
         WHERE id = ?`,
      )
      for (const id of ids) {
        stmt.run(evt.timestamp, id)
      }
    },
    'memory.attended': (evt) => {
      rawDb
        .prepare(
          `UPDATE memories
           SET useful_count = useful_count + 1, last_useful_at = ?
           WHERE id = ?`,
        )
        .run(evt.timestamp, evt.payload.id)
    },
  }

  return EventsEngine({
    db,
    plugins: [{ definitions }],
    projections,
    nowFn: now,
  })
}

module.exports = {
  createMemoryEngine,
}
