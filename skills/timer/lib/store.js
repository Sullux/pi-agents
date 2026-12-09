const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { EventsEngine } = require('@sullux/event-engine')
const { SqliteDb } = require('@sullux/event-engine/db/sqlite')

const initSchema = (sqliteDb) => {
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS timers (
      id TEXT PRIMARY KEY,
      label TEXT,
      status TEXT NOT NULL,
      due_at INTEGER,
      interval_ms INTEGER,
      cron TEXT,
      cmd TEXT NOT NULL,
      missed_policy TEXT NOT NULL DEFAULT 'fire',
      last_fired_at INTEGER,
      fire_count INTEGER NOT NULL DEFAULT 0,
      last_exit_code INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_timers_status_due ON timers (status, due_at);
  `)
}

const mapRow = (row) =>
  row
    ? {
        id: row.id,
        label: row.label || '',
        status: row.status,
        dueAt: row.due_at,
        intervalMs: row.interval_ms,
        cron: row.cron,
        cmd: row.cmd,
        missedPolicy: row.missed_policy,
        lastFiredAt: row.last_fired_at,
        fireCount: row.fire_count,
        lastExitCode: row.last_exit_code,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    : null

const TimerStore = ({ dbPath = ':memory:', now = Date.now } = {}) => {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = SqliteDb({ dbPath })
  const rawDb = db._getDb()
  initSchema(rawDb)

  const definitions = [
    {
      type: 'timer.scheduled',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `timer#${id}`,
      deduplicationId: ({ id, eventNonce }) =>
        eventNonce ? `sched:${id}:${eventNonce}` : undefined,
    },
    {
      type: 'timer.fired',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `timer#${id}`,
      deduplicationId: ({ id, occurrenceAt }) => `fire:${id}#${occurrenceAt}`,
    },
    {
      type: 'timer.missed',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `timer#${id}`,
      deduplicationId: ({ id, occurrenceAt }) => `miss:${id}#${occurrenceAt}`,
    },
    {
      type: 'timer.cancelled',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `timer#${id}`,
    },
    {
      type: 'timer.paused',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `timer#${id}`,
    },
    {
      type: 'timer.resumed',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `timer#${id}`,
    },
  ]

  const projections = {
    'timer.scheduled': (evt) => {
      const p = evt.payload
      const ts = evt.timestamp
      rawDb
        .prepare(
          `INSERT INTO timers (id, label, status, due_at, interval_ms, cron, cmd, missed_policy, fire_count, created_at, updated_at)
           VALUES (?, ?, 'active', ?, ?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             label = excluded.label,
             status = 'active',
             due_at = excluded.due_at,
             interval_ms = excluded.interval_ms,
             cron = excluded.cron,
             cmd = excluded.cmd,
             missed_policy = excluded.missed_policy,
             updated_at = excluded.updated_at`,
        )
        .run(
          p.id,
          p.label || '',
          p.dueAt,
          p.intervalMs ?? null,
          p.cron ?? null,
          p.cmd,
          p.missedPolicy || 'fire',
          ts,
          ts,
        )
    },
    'timer.fired': (evt) => {
      const p = evt.payload
      const nextStatus = p.nextDueAt ? 'active' : 'completed'
      rawDb
        .prepare(
          `UPDATE timers
           SET status = ?, due_at = ?, last_fired_at = ?, fire_count = fire_count + 1, last_exit_code = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextStatus,
          p.nextDueAt ?? null,
          p.occurrenceAt,
          p.exitCode ?? 0,
          evt.timestamp,
          p.id,
        )
    },
    'timer.missed': (evt) => {
      const p = evt.payload
      const nextStatus = p.nextDueAt ? 'active' : 'missed'
      rawDb
        .prepare(
          `UPDATE timers SET status = ?, due_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextStatus, p.nextDueAt ?? null, evt.timestamp, p.id)
    },
    'timer.cancelled': (evt) => {
      rawDb
        .prepare(
          `UPDATE timers SET status = 'cancelled', due_at = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(evt.timestamp, evt.payload.id)
    },
    'timer.paused': (evt) => {
      rawDb
        .prepare(
          `UPDATE timers SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'active'`,
        )
        .run(evt.timestamp, evt.payload.id)
    },
    'timer.resumed': (evt) => {
      rawDb
        .prepare(
          `UPDATE timers SET status = 'active', due_at = COALESCE(?, due_at), updated_at = ? WHERE id = ? AND status = 'paused'`,
        )
        .run(evt.payload.dueAt ?? null, evt.timestamp, evt.payload.id)
    },
  }

  const engine = EventsEngine({
    db,
    plugins: [{ definitions }],
    projections,
    nowFn: now,
  })

  const schedule = async ({
    id = `tmr-${randomUUID().slice(0, 8)}`,
    label = '',
    dueAt,
    intervalMs = null,
    cron = null,
    cmd,
    missedPolicy = 'fire',
  }) => {
    if (!cmd) throw new Error('Timer command (cmd) is required')
    if (!Number.isFinite(dueAt))
      throw new Error('Valid dueAt timestamp is required')
    await engine.ingress({
      type: 'timer.scheduled',
      version: '1.0.0',
      payload: {
        id,
        label,
        dueAt,
        intervalMs,
        cron,
        cmd,
        missedPolicy,
        eventNonce: randomUUID(),
      },
    })
    return get(id)
  }

  const markFired = async ({
    id,
    occurrenceAt,
    nextDueAt = null,
    exitCode = 0,
    error = null,
  }) => {
    const res = await engine.ingress({
      type: 'timer.fired',
      version: '1.0.0',
      payload: { id, occurrenceAt, nextDueAt, exitCode, error },
    })
    return res
  }

  const markMissed = async ({ id, occurrenceAt, nextDueAt = null, policy }) =>
    engine.ingress({
      type: 'timer.missed',
      version: '1.0.0',
      payload: { id, occurrenceAt, nextDueAt, policy },
    })

  const cancel = async (id, reason = '') => {
    const existing = get(id)
    if (!existing) return null
    await engine.ingress({
      type: 'timer.cancelled',
      version: '1.0.0',
      payload: { id, reason },
    })
    return get(id)
  }

  const pause = async (id) => {
    const existing = get(id)
    if (!existing) return null
    await engine.ingress({
      type: 'timer.paused',
      version: '1.0.0',
      payload: { id },
    })
    return get(id)
  }

  const resume = async (id, dueAt = null) => {
    const existing = get(id)
    if (!existing) return null
    await engine.ingress({
      type: 'timer.resumed',
      version: '1.0.0',
      payload: { id, dueAt },
    })
    return get(id)
  }

  const get = (id) =>
    mapRow(rawDb.prepare(`SELECT * FROM timers WHERE id = ?`).get(id))

  const list = ({ includeAll = false } = {}) => {
    const rows = includeAll
      ? rawDb.prepare(`SELECT * FROM timers ORDER BY created_at DESC`).all()
      : rawDb
          .prepare(
            `SELECT * FROM timers WHERE status IN ('active', 'paused') ORDER BY due_at ASC`,
          )
          .all()
    return rows.map(mapRow)
  }

  const listDue = (atMs = now()) =>
    rawDb
      .prepare(
        `SELECT * FROM timers WHERE status = 'active' AND due_at IS NOT NULL AND due_at <= ? ORDER BY due_at ASC`,
      )
      .all(atMs)
      .map(mapRow)

  const getNextDue = () =>
    mapRow(
      rawDb
        .prepare(
          `SELECT * FROM timers WHERE status = 'active' AND due_at IS NOT NULL ORDER BY due_at ASC LIMIT 1`,
        )
        .get(),
    )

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
    schedule,
    markFired,
    markMissed,
    cancel,
    pause,
    resume,
    get,
    list,
    listDue,
    getNextDue,
    history,
    close,
  }
}

module.exports = {
  TimerStore,
}
