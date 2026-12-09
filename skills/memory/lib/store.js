const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { EventsEngine } = require('@sullux/event-engine')
const { SqliteDb } = require('@sullux/event-engine/db/sqlite')

const VALID_KINDS = new Set([
  'fact',
  'preference',
  'decision',
  'episode',
  'note',
])

const initSchema = (sqliteDb) => {
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      mem_key TEXT UNIQUE,
      kind TEXT NOT NULL DEFAULT 'fact',
      context TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      content TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL DEFAULT 1.0,
      forgotten INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memories_ctx_kind ON memories (forgotten, context, kind);
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      id UNINDEXED,
      mem_key,
      kind,
      context,
      tags,
      content
    );
  `)
}

const mapRow = (row) => {
  if (!row) return null
  let tags = []
  try {
    tags = JSON.parse(row.tags || '[]')
  } catch {}
  return {
    id: row.id,
    key: row.mem_key || null,
    kind: row.kind,
    context: row.context || '',
    tags,
    content: row.content,
    source: row.source || '',
    confidence: row.confidence,
    forgotten: Boolean(row.forgotten),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const syncFtsRow = (rawDb, row) => {
  rawDb.prepare(`DELETE FROM memories_fts WHERE id = ?`).run(row.id)
  if (!row.forgotten) {
    let tagsText = ''
    try {
      tagsText = JSON.parse(row.tags || '[]').join(' ')
    } catch {}
    rawDb
      .prepare(
        `INSERT INTO memories_fts (id, mem_key, kind, context, tags, content) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.mem_key || '',
        row.kind || '',
        row.context || '',
        tagsText,
        row.content || '',
      )
  }
}

const buildFtsQuery = (raw = '') => {
  const tokens = String(raw || '')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
  if (!tokens.length) return ''
  return tokens.map((t) => `"${t}"`).join(' AND ')
}

const MemoryStore = ({ dbPath = ':memory:', now = Date.now } = {}) => {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = SqliteDb({ dbPath })
  const rawDb = db._getDb()
  initSchema(rawDb)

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
               SET kind = ?, context = ?, tags = ?, content = ?, source = ?, confidence = ?, forgotten = 0, updated_at = ?
               WHERE id = ?`,
            )
            .run(
              p.kind || 'fact',
              p.context || '',
              tagsJson,
              p.content,
              p.source || '',
              p.confidence ?? 1.0,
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

      rawDb
        .prepare(
          `INSERT INTO memories (id, mem_key, kind, context, tags, content, source, confidence, forgotten, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          p.id,
          p.key || null,
          p.kind || 'fact',
          p.context || '',
          tagsJson,
          p.content,
          p.source || '',
          p.confidence ?? 1.0,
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
      const nextKind = p.kind ?? cur.kind
      const nextContext = p.context ?? cur.context
      const nextTags = p.tags !== undefined ? JSON.stringify(p.tags) : cur.tags
      const nextContent = p.content ?? cur.content
      const nextConfidence = p.confidence ?? cur.confidence

      rawDb
        .prepare(
          `UPDATE memories
           SET kind = ?, context = ?, tags = ?, content = ?, confidence = ?, forgotten = 0, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextKind,
          nextContext,
          nextTags,
          nextContent,
          nextConfidence,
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
  }

  const engine = EventsEngine({
    db,
    plugins: [{ definitions }],
    projections,
    nowFn: now,
  })

  const resolveIdOrKey = (idOrKey) => {
    const row = rawDb
      .prepare(`SELECT * FROM memories WHERE id = ? OR mem_key = ?`)
      .get(idOrKey, idOrKey)
    return mapRow(row)
  }

  const record = async ({
    id = `mem-${randomUUID().slice(0, 8)}`,
    key = null,
    kind = 'fact',
    context = '',
    tags = [],
    content,
    source = '',
    confidence = 1.0,
  }) => {
    if (!content || !String(content).trim()) {
      throw new Error('Memory content is required')
    }
    const normKind = VALID_KINDS.has(kind) ? kind : 'note'
    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : []

    await engine.ingress({
      type: 'memory.recorded',
      version: '1.0.0',
      payload: {
        id,
        key: key ? String(key).trim() : null,
        kind: normKind,
        context: String(context || '').trim(),
        tags: cleanTags,
        content: String(content).trim(),
        source: String(source || '').trim(),
        confidence: Number.isFinite(Number(confidence))
          ? Number(confidence)
          : 1.0,
      },
    })
    return key ? resolveIdOrKey(key) : resolveIdOrKey(id)
  }

  const update = async (idOrKey, patch = {}) => {
    const existing = resolveIdOrKey(idOrKey)
    if (!existing) return null
    await engine.ingress({
      type: 'memory.updated',
      version: '1.0.0',
      payload: {
        id: existing.id,
        ...(patch.content !== undefined
          ? { content: String(patch.content).trim() }
          : {}),
        ...(patch.kind !== undefined
          ? { kind: VALID_KINDS.has(patch.kind) ? patch.kind : 'note' }
          : {}),
        ...(patch.context !== undefined
          ? { context: String(patch.context).trim() }
          : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.confidence !== undefined
          ? { confidence: Number(patch.confidence) }
          : {}),
      },
    })
    return resolveIdOrKey(existing.id)
  }

  const forget = async (idOrKey, reason = '') => {
    const existing = resolveIdOrKey(idOrKey)
    if (!existing) return null
    await engine.ingress({
      type: 'memory.forgotten',
      version: '1.0.0',
      payload: { id: existing.id, reason: String(reason || '') },
    })
    return resolveIdOrKey(existing.id)
  }

  const list = ({
    context,
    kind,
    tag,
    includeForgotten = false,
    limit = 50,
  } = {}) => {
    const clauses = []
    const params = []
    if (!includeForgotten) {
      clauses.push('forgotten = 0')
    }
    if (context) {
      clauses.push('context = ?')
      params.push(context)
    }
    if (kind) {
      clauses.push('kind = ?')
      params.push(kind)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = rawDb
      .prepare(
        `SELECT * FROM memories ${where} ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(...params, limit * (tag ? 4 : 1))
      .map(mapRow)
    if (tag) {
      return rows.filter((r) => r.tags.includes(tag)).slice(0, limit)
    }
    return rows.slice(0, limit)
  }

  const search = (query, { context, kind, tag, limit = 20 } = {}) => {
    const ftsQuery = buildFtsQuery(query)
    if (!ftsQuery) {
      return list({ context, kind, tag, limit })
    }
    const clauses = ['m.forgotten = 0']
    const params = [ftsQuery]
    if (context) {
      clauses.push('m.context = ?')
      params.push(context)
    }
    if (kind) {
      clauses.push('m.kind = ?')
      params.push(kind)
    }

    let rows
    try {
      rows = rawDb
        .prepare(
          `SELECT m.* FROM memories_fts f
           JOIN memories m ON m.id = f.id
           WHERE memories_fts MATCH ? AND ${clauses.join(' AND ')}
           ORDER BY bm25(memories_fts), m.updated_at DESC
           LIMIT ?`,
        )
        .all(...params, limit * (tag ? 4 : 1))
        .map(mapRow)
    } catch {
      const like = `%${String(query).trim()}%`
      const likeClauses = [
        'forgotten = 0',
        '(content LIKE ? OR mem_key LIKE ?)',
      ]
      const likeParams = [like, like]
      if (context) {
        likeClauses.push('context = ?')
        likeParams.push(context)
      }
      if (kind) {
        likeClauses.push('kind = ?')
        likeParams.push(kind)
      }
      rows = rawDb
        .prepare(
          `SELECT * FROM memories WHERE ${likeClauses.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(...likeParams, limit * (tag ? 4 : 1))
        .map(mapRow)
    }

    if (tag) {
      return rows.filter((r) => r.tags.includes(tag)).slice(0, limit)
    }
    return rows.slice(0, limit)
  }

  const history = (limit = 25) =>
    rawDb
      .prepare(
        `SELECT id, type, version, timestamp, payload FROM events ORDER BY id DESC LIMIT ?`,
      )
      .all(limit)
      .map((r) => ({
        id: r.id,
        type: r.type,
        version: r.version,
        timestamp: Number(r.timestamp) || r.timestamp,
        payload: JSON.parse(r.payload),
      }))

  const close = () => engine.close()

  return {
    record,
    update,
    forget,
    get: resolveIdOrKey,
    list,
    search,
    history,
    close,
  }
}

module.exports = {
  MemoryStore,
  VALID_KINDS,
}
