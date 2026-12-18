const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { SqliteDb } = require('@sullux/event-engine/db/sqlite')
const { createMemoryEngine } = require('./events')
const { VALID_KINDS, VALID_SOURCES, initSchema, mapRow } = require('./schema')
const { extractSnippet, sliceLines } = require('./snippet')
const { scoreMemory } = require('./scoring')
const { createMemoryTelemetry } = require('./telemetry')
const {
  DEFAULT_WALK_WINDOW_MS,
  parseDurationMs,
  parseSessionSince,
  parseTimestampBound,
  parseWalkSpec,
} = require('./temporal')

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'by',
  'do',
  'for',
  'from',
  'how',
  'i',
  'in',
  'is',
  'it',
  'me',
  'my',
  'no',
  'not',
  'of',
  'on',
  'or',
  'so',
  'that',
  'the',
  'this',
  'to',
  'up',
  'we',
  'what',
  'when',
  'where',
  'why',
  'with',
  'you',
])

const tokenizeFts = (raw = '', dropStopWords = false) => {
  const seen = new Set()
  const tokens = []
  for (const part of String(raw || '')
    .trim()
    .split(/\s+/)) {
    const clean = part.replace(/"/g, '').trim()
    if (!clean) continue
    const lower = clean.toLowerCase()
    if (dropStopWords && (STOP_WORDS.has(lower) || clean.length < 2)) continue
    if (!seen.has(lower)) {
      seen.add(lower)
      tokens.push(clean)
    }
  }
  return tokens
}

const buildFtsQuery = (raw = '', joiner = 'AND', dropStopWords = false) => {
  const tokens = tokenizeFts(raw, dropStopWords)
  if (!tokens.length) return ''
  return tokens.map((t) => `"${t}"`).join(` ${joiner} `)
}

const buildFilterClauses = (
  alias = '',
  {
    context,
    kind,
    source,
    sessionId,
    includeForgotten = false,
    beforeMs,
    afterMs,
    minSeq,
    maxSeq,
    excludeSessionSince,
  } = {},
) => {
  const col = (name) => (alias ? `${alias}.${name}` : name)
  const clauses = []
  const params = []

  if (!includeForgotten) clauses.push(`${col('forgotten')} = 0`)
  if (context) {
    clauses.push(`${col('context')} = ?`)
    params.push(context)
  }
  if (kind) {
    clauses.push(`${col('kind')} = ?`)
    params.push(kind)
  }
  if (source) {
    clauses.push(`${col('source')} = ?`)
    params.push(source)
  }
  if (sessionId) {
    clauses.push(`${col('session_id')} = ?`)
    params.push(sessionId)
  }
  if (Number.isFinite(afterMs)) {
    clauses.push(`${col('created_at')} >= ?`)
    params.push(afterMs)
  }
  if (Number.isFinite(beforeMs)) {
    clauses.push(`${col('created_at')} <= ?`)
    params.push(beforeMs)
  }
  if (Number.isFinite(minSeq)) {
    clauses.push(`${col('seq')} >= ?`)
    params.push(minSeq)
  }
  if (Number.isFinite(maxSeq)) {
    clauses.push(`${col('seq')} <= ?`)
    params.push(maxSeq)
  }
  if (excludeSessionSince) {
    const parsed =
      typeof excludeSessionSince === 'string'
        ? parseSessionSince(excludeSessionSince)
        : excludeSessionSince
    if (parsed?.sessionId && Number.isFinite(parsed.sinceMs)) {
      clauses.push(
        `NOT (${col('session_id')} = ? AND ${col('created_at')} >= ?)`,
      )
      params.push(parsed.sessionId, parsed.sinceMs)
    }
  }

  return { clauses, params }
}

const filterTags = (items, requiredTags = []) =>
  requiredTags.length
    ? items.filter((item) => requiredTags.every((t) => item.tags.includes(t)))
    : items

const MemoryStore = ({
  dbPath = ':memory:',
  now = Date.now,
  emitEvent = null,
  telemetry = dbPath !== ':memory:',
  env = process.env,
} = {}) => {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = SqliteDb({ dbPath })
  const rawDb = db._getDb()
  initSchema(rawDb)
  const engine = createMemoryEngine({ db, rawDb, now })
  const publishTelemetry = createMemoryTelemetry({
    enabled: Boolean(emitEvent || telemetry),
    emitImpl: emitEvent,
    env,
  })

  const ingressAndMirror = async (evt) => {
    const receipt = await engine.ingress(evt)
    if (receipt.status !== 'duplicate') {
      await publishTelemetry({
        type: evt.type,
        version: evt.version || '1.0.0',
        id: receipt.id,
        partitionKey: receipt.partitionKey,
        deduplicationId: receipt.deduplicationId || receipt.id,
        timestamp: receipt.timestamp,
        payload: evt.payload,
      })
    }
    return receipt
  }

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
    source = 'explicit',
    confidence = 1.0,
    sessionId = '',
    entryId = '',
    compactionEpoch = 0,
  }) => {
    if (!content || !String(content).trim()) {
      throw new Error('Memory content is required')
    }
    const normKind = VALID_KINDS.has(kind) ? kind : 'note'
    const normSource = VALID_SOURCES.has(source)
      ? source
      : String(source || 'explicit').trim() || 'explicit'
    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : []

    await ingressAndMirror({
      type: 'memory.recorded',
      version: '1.0.0',
      payload: {
        id,
        key: key ? String(key).trim() : null,
        kind: normKind,
        context: String(context || '').trim(),
        tags: cleanTags,
        content: String(content).trim(),
        source: normSource,
        confidence: Number.isFinite(Number(confidence))
          ? Number(confidence)
          : 1.0,
        sessionId: String(sessionId || '').trim(),
        entryId: String(entryId || '').trim(),
        compactionEpoch: Number(compactionEpoch || 0),
      },
    })
    return key ? resolveIdOrKey(key) : resolveIdOrKey(id)
  }

  const update = async (idOrKey, patch = {}) => {
    const existing = resolveIdOrKey(idOrKey)
    if (!existing) return null
    await ingressAndMirror({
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
    await ingressAndMirror({
      type: 'memory.forgotten',
      version: '1.0.0',
      payload: { id: existing.id, reason: String(reason || '') },
    })
    return resolveIdOrKey(existing.id)
  }

  const touch = async (idOrKey, reason = 'explicit') => {
    const existing = resolveIdOrKey(idOrKey)
    if (!existing) return null
    await ingressAndMirror({
      type: 'memory.attended',
      version: '1.0.0',
      payload: { id: existing.id, reason: String(reason || '') },
    })
    return resolveIdOrKey(existing.id)
  }

  const markRecalled = async (ids = [], meta = {}) => {
    const cleanIds = ids.map((id) => String(id).trim()).filter(Boolean)
    if (!cleanIds.length) return 0
    await ingressAndMirror({
      type: 'memory.recalled',
      version: '1.0.0',
      payload: {
        id: cleanIds[0],
        ids: cleanIds,
        ...(meta.sessionId ? { sessionId: String(meta.sessionId) } : {}),
        ...(meta.compactionEpoch !== undefined
          ? { compactionEpoch: Number(meta.compactionEpoch) }
          : {}),
      },
    })
    return cleanIds.length
  }

  const get = (idOrKey, { lines } = {}) => {
    const item = resolveIdOrKey(idOrKey)
    if (!item) return null
    if (!lines) return item
    const sliced = sliceLines(item.content, lines)
    return {
      ...item,
      content: sliced.text,
      slice: {
        startLine: sliced.startLine,
        endLine: sliced.endLine,
        totalLines: sliced.totalLines,
        truncated: sliced.truncated,
      },
    }
  }

  const list = ({
    context,
    kind,
    tag,
    tags = [],
    source,
    sessionId,
    before,
    after,
    excludeSessionSince,
    includeForgotten = false,
    limit = 50,
  } = {}) => {
    const nowMs = now()
    const requiredTags = [
      ...(Array.isArray(tags) ? tags : []),
      ...(tag ? [tag] : []),
    ].filter(Boolean)

    const { clauses, params } = buildFilterClauses('', {
      context,
      kind,
      source,
      sessionId,
      includeForgotten,
      beforeMs: parseTimestampBound(before, nowMs),
      afterMs: parseTimestampBound(after, nowMs),
      excludeSessionSince,
    })
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const fetchLimit = limit * (requiredTags.length ? 4 : 1)
    const rows = rawDb
      .prepare(
        `SELECT * FROM memories ${where} ORDER BY updated_at DESC, seq DESC LIMIT ?`,
      )
      .all(...params, fetchLimit)
      .map(mapRow)
    return filterTags(rows, requiredTags).slice(0, limit)
  }

  const resolveWalkBounds = ({ anchor, walk, window, beforeMs, afterMs }) => {
    let nextBefore = beforeMs
    let nextAfter = afterMs
    let minSeq = null
    let maxSeq = null
    if (!anchor) {
      return { beforeMs: nextBefore, afterMs: nextAfter, minSeq, maxSeq }
    }
    const anchorRow = resolveIdOrKey(anchor)
    if (!anchorRow) {
      throw new Error(`Anchor memory '${anchor}' not found`)
    }
    if (walk !== undefined && walk !== null && walk !== '') {
      const walkSpec = parseWalkSpec(walk)
      if (walkSpec?.type === 'time') {
        const centerTs = anchorRow.createdAt + walkSpec.deltaMs
        const winMs = window ? parseDurationMs(window) : DEFAULT_WALK_WINDOW_MS
        if (!Number.isFinite(winMs) || winMs <= 0) {
          throw new Error(`Invalid --window specification: ${window}`)
        }
        const half = Math.floor(winMs / 2)
        if (!Number.isFinite(nextAfter)) nextAfter = centerTs - half
        if (!Number.isFinite(nextBefore)) nextBefore = centerTs + half
      } else if (walkSpec?.type === 'seq') {
        const centerSeq = anchorRow.seq + walkSpec.deltaSeq
        const seqRadius =
          window && /^\d+$/.test(String(window).trim()) ? Number(window) : 5
        minSeq = Math.max(1, centerSeq - seqRadius)
        maxSeq = Math.max(1, centerSeq + seqRadius)
      }
    } else if (window) {
      const winMs = parseDurationMs(window)
      if (!Number.isFinite(winMs) || winMs <= 0) {
        throw new Error(`Invalid --window specification: ${window}`)
      }
      const half = Math.floor(winMs / 2)
      if (!Number.isFinite(nextAfter)) nextAfter = anchorRow.createdAt - half
      if (!Number.isFinite(nextBefore)) nextBefore = anchorRow.createdAt + half
    }
    return { beforeMs: nextBefore, afterMs: nextAfter, minSeq, maxSeq }
  }

  const runFtsCandidates = (ftsQuery, filterSql, filterParams, fetchLimit) => {
    const where = filterSql ? `AND ${filterSql}` : ''
    return rawDb
      .prepare(
        `SELECT m.*, bm25(memories_fts) AS raw_bm25
         FROM memories_fts f
         JOIN memories m ON m.id = f.id
         WHERE memories_fts MATCH ? ${where}
         ORDER BY bm25(memories_fts), m.updated_at DESC
         LIMIT ?`,
      )
      .all(ftsQuery, ...filterParams, fetchLimit)
  }

  const search = (
    query = '',
    {
      context,
      preferContext,
      kind,
      tag,
      tags = [],
      source,
      sessionId,
      mode = 'explicit',
      minScore = 0,
      snippetChars = 240,
      contextLines = 1,
      includeFull = false,
      anchor,
      walk,
      window,
      before,
      after,
      excludeSessionSince,
      limit = 20,
    } = {},
  ) => {
    const nowMs = now()
    const bounds = resolveWalkBounds({
      anchor,
      walk,
      window,
      beforeMs: parseTimestampBound(before, nowMs),
      afterMs: parseTimestampBound(after, nowMs),
    })
    const requiredTags = [
      ...(Array.isArray(tags) ? tags : []),
      ...(tag ? [tag] : []),
    ].filter(Boolean)

    const { clauses, params } = buildFilterClauses('m', {
      context,
      kind,
      source,
      sessionId,
      ...bounds,
      excludeSessionSince,
    })

    const hasQuery = Boolean(String(query || '').trim())
    const fetchLimit = Math.max(limit * 4, 100)
    let rawRows = []

    if (!hasQuery) {
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
      rawRows = rawDb
        .prepare(
          `SELECT m.*, NULL AS raw_bm25 FROM memories m ${where} ORDER BY m.updated_at DESC, m.seq DESC LIMIT ?`,
        )
        .all(...params, fetchLimit)
    } else {
      const filterSql = clauses.join(' AND ')
      const tokens = tokenizeFts(query, mode === 'implicit')
      const primaryJoiner =
        mode === 'implicit' || tokens.length > 4 ? 'OR' : 'AND'
      const primaryQuery = buildFtsQuery(
        query,
        primaryJoiner,
        mode === 'implicit',
      )

      if (primaryQuery) {
        try {
          rawRows = runFtsCandidates(
            primaryQuery,
            filterSql,
            params,
            fetchLimit,
          )
          if (!rawRows.length && primaryJoiner === 'AND' && tokens.length > 1) {
            rawRows = runFtsCandidates(
              buildFtsQuery(query, 'OR', false),
              filterSql,
              params,
              fetchLimit,
            )
          }
        } catch {
          const like = `%${String(query).trim()}%`
          const likeParts = buildFilterClauses('', {
            context,
            kind,
            source,
            sessionId,
            ...bounds,
            excludeSessionSince,
          })
          likeParts.clauses.push(
            '(content LIKE ? OR mem_key LIKE ? OR tags LIKE ?)',
          )
          rawRows = rawDb
            .prepare(
              `SELECT *, NULL AS raw_bm25 FROM memories WHERE ${likeParts.clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
            )
            .all(...likeParts.params, like, like, like, fetchLimit)
        }
      }
    }

    const candidates = rawRows.map((r) => ({
      item: mapRow(r),
      rawBm25: r.raw_bm25,
    }))
    const tagFiltered = requiredTags.length
      ? candidates.filter(({ item }) =>
          requiredTags.every((t) => item.tags.includes(t)),
        )
      : candidates

    return tagFiltered
      .map(({ item, rawBm25 }) => {
        const { total, breakdown } = scoreMemory(item, {
          hasQuery,
          rawBm25,
          nowMs,
          mode,
          preferContext,
        })
        const excerpt = extractSnippet(item.content, query, {
          maxChars: snippetChars,
          contextLines,
        })
        return {
          ...item,
          content: includeFull ? item.content : excerpt.snippet,
          snippet: excerpt.snippet,
          snippetRange: {
            matchLine: excerpt.matchLine,
            startLine: excerpt.startLine,
            endLine: excerpt.endLine,
            totalLines: excerpt.totalLines,
            truncated: excerpt.truncated,
          },
          score: total,
          scoreBreakdown: breakdown,
        }
      })
      .filter((entry) => entry.score >= Number(minScore || 0))
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
      .slice(0, limit)
  }

  const around = (
    idOrKey,
    {
      before = '30m',
      after = '30m',
      prev,
      next,
      context,
      kind,
      tag,
      tags = [],
      limit = 20,
    } = {},
  ) => {
    const anchor = resolveIdOrKey(idOrKey)
    if (!anchor) return null

    const useSeq = prev !== undefined || next !== undefined
    const beforeDur = parseDurationMs(before)
    const afterDur = parseDurationMs(after)
    const bounds = useSeq
      ? {
          minSeq: Math.max(1, anchor.seq - Math.max(0, Number(prev ?? 5))),
          maxSeq: anchor.seq + Math.max(0, Number(next ?? 5)),
        }
      : {
          afterMs:
            beforeDur !== null
              ? anchor.createdAt - beforeDur
              : parseTimestampBound(before, anchor.createdAt),
          beforeMs:
            afterDur !== null
              ? anchor.createdAt + afterDur
              : parseTimestampBound(after, anchor.createdAt),
        }

    const requiredTags = [
      ...(Array.isArray(tags) ? tags : []),
      ...(tag ? [tag] : []),
    ].filter(Boolean)

    const { clauses, params } = buildFilterClauses('', {
      context,
      kind,
      ...bounds,
    })
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = rawDb
      .prepare(
        `SELECT * FROM memories ${where} ORDER BY created_at ASC, seq ASC LIMIT ?`,
      )
      .all(...params, limit * (requiredTags.length ? 4 : 1))
      .map(mapRow)

    return filterTags(rows, requiredTags)
      .slice(0, limit)
      .map((entry) => ({
        ...entry,
        isAnchor: entry.id === anchor.id,
      }))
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

  return {
    record,
    update,
    forget,
    touch,
    markRecalled,
    get,
    list,
    search,
    around,
    history,
    publishTelemetry,
    close: () => engine.close(),
  }
}

module.exports = {
  MemoryStore,
  VALID_KINDS,
  VALID_SOURCES,
}
