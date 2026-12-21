const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { EventsEngine } = require('@sullux/event-engine')
const { SqliteDb } = require('@sullux/event-engine/db/sqlite')
const schedulesPlugin = require('@sullux/event-engine-schedules-plugin')

const shellQuote = (str) => `'${String(str).replace(/'/g, `'\\''`)}'`

const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const formatTargetCmd = (targetEvent) => {
  if (!targetEvent || typeof targetEvent !== 'object') return ''
  const p = targetEvent.payload || {}
  if (targetEvent.type === 'timer.exec.requested' && p.cmd) return p.cmd
  if (targetEvent.type === 'timer.follow.requested' && p.follow) {
    const parts = [
      p.pageBin || 'page',
      `agents.${toSlug(p.follow) || p.follow}`,
      'follow',
    ]
    if (p.context) parts.push('--context', shellQuote(p.context))
    parts.push(shellQuote(p.message || ''))
    return parts.join(' ')
  }
  return `event:${targetEvent.type}@${targetEvent.version || '1.0.0'}`
}

const mapScheduleRow = (row) => {
  if (!row) return null
  let targetEvent = null
  try {
    targetEvent = JSON.parse(row.target_event || 'null')
  } catch {}
  return {
    id: row.schedule_id,
    label: row.name || '',
    status: row.status,
    dueAt: row.next_due_at ?? row.at ?? null,
    at: row.at ?? null,
    intervalMs: row.interval_ms ?? null,
    cron: row.cron ?? null,
    targetEvent,
    cmd: formatTargetCmd(targetEvent),
    missedPolicy: row.missed_policy || 'fire',
    lastFiredAt: row.last_fired_at ?? null,
    fireCount: Number(row.fire_count || 0),
    updatedAt: row.updated_at ?? null,
  }
}

const buildTargetEvent = ({
  id,
  label = '',
  cmd = '',
  follow = '',
  context = '',
  message = '',
  targetEvent = null,
}) => {
  if (targetEvent && typeof targetEvent === 'object' && targetEvent.type) {
    return {
      type: String(targetEvent.type),
      version: String(targetEvent.version || '1.0.0'),
      payload:
        targetEvent.payload && typeof targetEvent.payload === 'object'
          ? targetEvent.payload
          : {},
    }
  }
  if (follow) {
    return {
      type: 'timer.follow.requested',
      version: '1.0.0',
      payload: {
        scheduleId: id,
        follow: String(follow),
        ...(context ? { context: String(context) } : {}),
        message: String(message || ''),
        ...(label ? { label: String(label) } : {}),
      },
    }
  }
  if (cmd) {
    return {
      type: 'timer.exec.requested',
      version: '1.0.0',
      payload: {
        scheduleId: id,
        cmd: String(cmd),
        ...(label ? { label: String(label) } : {}),
      },
    }
  }
  throw new Error('Timer action (--cmd, --follow, or --event) is required')
}

const TimerStore = ({ dbPath = ':memory:', now = Date.now } = {}) => {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = SqliteDb({ dbPath })
  const rawDb = db._getDb()
  const plugin = schedulesPlugin({ nowFn: now })
  plugin.applySchema(db)

  const engine = EventsEngine({
    db,
    plugins: [plugin],
    nowFn: now,
  })

  const get = (id) =>
    mapScheduleRow(
      rawDb
        .prepare(`SELECT * FROM engine_schedules WHERE schedule_id = ?`)
        .get(id),
    )

  const schedule = async ({
    id = `tmr-${randomUUID().slice(0, 8)}`,
    label = '',
    dueAt,
    intervalMs = null,
    cron = null,
    cmd = '',
    follow = '',
    context = '',
    message = '',
    targetEvent = null,
    missedPolicy = 'fire',
  }) => {
    if (!Number.isFinite(dueAt)) {
      throw new Error('Valid dueAt timestamp is required')
    }
    const resolvedTarget = buildTargetEvent({
      id,
      label,
      cmd,
      follow,
      context,
      message,
      targetEvent,
    })

    await engine.ingress({
      type: 'schedule.registered',
      version: '1.0.0',
      payload: {
        scheduleId: id,
        ...(label ? { name: label } : {}),
        ...(cron ? { cron } : {}),
        ...(intervalMs ? { intervalMs } : {}),
        at: dueAt,
        targetEvent: resolvedTarget,
        missedPolicy,
        status: 'active',
      },
    })
    return get(id)
  }

  const markFired = async ({ id, occurrenceAt, error = null }) => {
    const existing = get(id)
    if (!existing) return null
    const receipt = await engine.ingress({
      type: 'schedule.triggered',
      version: '1.0.0',
      payload: {
        scheduleId: id,
        occurrenceTimestamp: occurrenceAt,
        targetEvent: existing.targetEvent,
      },
    })
    if (error) {
      await engine.ingress({
        type: 'schedule.failed',
        version: '1.0.0',
        payload: {
          scheduleId: id,
          occurrenceTimestamp: occurrenceAt,
          error: String(error),
        },
      })
    } else if (!existing.cron && !existing.intervalMs) {
      await engine.ingress({
        type: 'schedule.completed',
        version: '1.0.0',
        payload: {
          scheduleId: id,
          occurrenceTimestamp: occurrenceAt,
        },
      })
    }
    return receipt
  }

  const markMissed = async ({ id, occurrenceAt }) =>
    engine.ingress({
      type: 'schedule.missed',
      version: '1.0.0',
      payload: {
        scheduleId: id,
        occurrenceTimestamp: occurrenceAt,
      },
    })

  const cancel = async (id, reason = '') => {
    const existing = get(id)
    if (!existing) return null
    await engine.ingress({
      type: 'schedule.cancelled',
      version: '1.0.0',
      payload: {
        scheduleId: id,
        ...(reason ? { reason } : {}),
      },
    })
    return get(id)
  }

  const pause = async (id, reason = '') => {
    const existing = get(id)
    if (!existing) return null
    await engine.ingress({
      type: 'schedule.paused',
      version: '1.0.0',
      payload: {
        scheduleId: id,
        ...(reason ? { reason } : {}),
      },
    })
    return get(id)
  }

  const resume = async (id, dueAt = null) => {
    const existing = get(id)
    if (!existing) return null
    if (Number.isFinite(dueAt)) {
      await engine.ingress({
        type: 'schedule.updated',
        version: '1.0.0',
        payload: {
          scheduleId: id,
          at: dueAt,
          status: 'active',
        },
      })
    } else {
      await engine.ingress({
        type: 'schedule.resumed',
        version: '1.0.0',
        payload: { scheduleId: id },
      })
    }
    return get(id)
  }

  const list = ({ includeAll = false } = {}) => {
    const rows = includeAll
      ? rawDb
          .prepare(`SELECT * FROM engine_schedules ORDER BY updated_at DESC`)
          .all()
      : rawDb
          .prepare(
            `SELECT * FROM engine_schedules WHERE status IN ('active', 'paused') ORDER BY next_due_at ASC`,
          )
          .all()
    return rows.map(mapScheduleRow)
  }

  const listDue = (atMs = now()) =>
    rawDb
      .prepare(
        `SELECT * FROM engine_schedules WHERE status = 'active' AND next_due_at IS NOT NULL AND next_due_at <= ? ORDER BY next_due_at ASC`,
      )
      .all(atMs)
      .map(mapScheduleRow)

  const getNextDue = () =>
    mapScheduleRow(
      rawDb
        .prepare(
          `SELECT * FROM engine_schedules WHERE status = 'active' AND next_due_at IS NOT NULL ORDER BY next_due_at ASC LIMIT 1`,
        )
        .get(),
    )

  const history = (limit = 25) =>
    rawDb
      .prepare(
        `SELECT id, type, version, timestamp, payload FROM events WHERE type LIKE 'schedule.%' ORDER BY id DESC LIMIT ?`,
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
    engine,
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
  buildTargetEvent,
  formatTargetCmd,
  mapScheduleRow,
}
