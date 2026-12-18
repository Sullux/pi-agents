const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')
const { buildTargetEvent, mapScheduleRow } = require('./store')

const readJsonSafe = (filePath) => {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

const resolveEventsConnection = ({
  eventsDir = null,
  endpointFlag = null,
  tokenFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  let baseDir = eventsDir ? path.resolve(eventsDir) : null
  if (!baseDir && env.PAGE_EVENTS_HOME) {
    baseDir = path.resolve(env.PAGE_EVENTS_HOME)
  }
  if (!baseDir) {
    const cfgDir = path.join(homeDir, '.config', 'page')
    const sysCfg = readJsonSafe(path.join(cfgDir, 'config.json')) || {}
    const profiles = readJsonSafe(path.join(cfgDir, 'profiles.json')) || {}
    const activeName = env.PAGE_PROFILE || sysCfg.activeProfile || 'default'
    const entry = profiles[activeName]
    baseDir = entry?.path
      ? path.join(entry.path, '.page', 'events')
      : path.join(homeDir, '.page', 'events')
  }

  const socketPath = path.resolve(
    env.PAGE_EVENTS_SOCKET || path.join(baseDir, 'events.sock'),
  )
  const dbPath = path.resolve(
    env.PAGE_EVENTS_DB || path.join(baseDir, 'events.db'),
  )
  const endpoint = endpointFlag || env.PAGE_EVENTS_URL || `unix://${socketPath}`
  const token = tokenFlag || env.PAGE_EVENTS_TOKEN || ''
  return { eventsHome: baseDir, socketPath, dbPath, endpoint, token }
}

const requestEventsApi = ({
  endpoint,
  token = '',
  method = 'GET',
  reqPath = '/health',
  body = null,
}) =>
  new Promise((resolve, reject) => {
    const isUds = String(endpoint).startsWith('unix://')
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const payloadStr = body !== null ? JSON.stringify(body) : null
    if (payloadStr !== null) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(payloadStr)
    }

    let reqOpts
    let transport = http
    if (isUds) {
      reqOpts = {
        socketPath: String(endpoint).slice('unix://'.length),
        path: reqPath,
        method,
        headers,
      }
    } else {
      const parsed = new URL(reqPath, endpoint)
      transport = parsed.protocol === 'https:' ? https : http
      reqOpts = {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
      }
    }

    const req = transport.request(reqOpts, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed = null
        try {
          parsed = raw ? JSON.parse(raw) : {}
        } catch {
          parsed = { raw }
        }
        if (res.statusCode >= 400) {
          reject(new Error(parsed?.error || `HTTP ${res.statusCode}: ${raw}`))
          return
        }
        resolve(parsed)
      })
    })
    req.on('error', reject)
    if (payloadStr !== null) req.write(payloadStr)
    req.end()
  })

const ensureEventsBusReady = async ({
  conn,
  eventsBin = 'events',
  execFileSyncImpl = execFileSync,
} = {}) => {
  try {
    await requestEventsApi({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'GET',
      reqPath: '/health',
    })
    return true
  } catch (err) {
    if (!String(conn.endpoint).startsWith('unix://')) {
      throw new Error(
        `Remote events endpoint unreachable at ${conn.endpoint}: ${err.message}`,
      )
    }
    execFileSyncImpl(eventsBin, ['daemon', 'start', '--dir', conn.eventsHome], {
      stdio: 'ignore',
    })
    return true
  }
}

const createEventsTimerStore = ({
  conn,
  now = Date.now,
  requestImpl = requestEventsApi,
} = {}) => {
  const openReadDb = () => {
    if (!conn.dbPath || !fs.existsSync(conn.dbPath)) return null
    return new DatabaseSync(conn.dbPath, { readOnly: true })
  }

  const get = (id) => {
    const db = openReadDb()
    if (!db) return null
    try {
      const row = db
        .prepare(`SELECT * FROM engine_schedules WHERE schedule_id = ?`)
        .get(id)
      return mapScheduleRow(row)
    } catch {
      return null
    } finally {
      db.close()
    }
  }

  const emitEvent = (type, payload) =>
    requestImpl({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'POST',
      reqPath: '/events',
      body: { type, version: '1.0.0', payload },
    })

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

    await emitEvent('schedule.registered', {
      scheduleId: id,
      ...(label ? { name: label } : {}),
      ...(cron ? { cron } : {}),
      ...(intervalMs ? { intervalMs } : {}),
      at: dueAt,
      targetEvent: resolvedTarget,
      missedPolicy,
      status: 'active',
    })
    return (
      get(id) || {
        id,
        label,
        status: 'active',
        dueAt,
        intervalMs,
        cron,
        targetEvent: resolvedTarget,
        missedPolicy,
        fireCount: 0,
      }
    )
  }

  const cancel = async (id, reason = '') => {
    const existing = get(id)
    if (!existing) return null
    await emitEvent('schedule.cancelled', {
      scheduleId: id,
      ...(reason ? { reason } : {}),
    })
    return get(id) || { ...existing, status: 'cancelled' }
  }

  const pause = async (id, reason = '') => {
    const existing = get(id)
    if (!existing) return null
    await emitEvent('schedule.paused', {
      scheduleId: id,
      ...(reason ? { reason } : {}),
    })
    return get(id) || { ...existing, status: 'paused' }
  }

  const resume = async (id, dueAt = null) => {
    const existing = get(id)
    if (!existing) return null
    if (Number.isFinite(dueAt)) {
      await emitEvent('schedule.updated', {
        scheduleId: id,
        at: dueAt,
        status: 'active',
      })
    } else {
      await emitEvent('schedule.resumed', { scheduleId: id })
    }
    return (
      get(id) || {
        ...existing,
        status: 'active',
        dueAt: dueAt ?? existing.dueAt,
      }
    )
  }

  const list = ({ includeAll = false } = {}) => {
    const db = openReadDb()
    if (!db) return []
    try {
      const rows = includeAll
        ? db
            .prepare(`SELECT * FROM engine_schedules ORDER BY updated_at DESC`)
            .all()
        : db
            .prepare(
              `SELECT * FROM engine_schedules WHERE status IN ('active', 'paused') ORDER BY next_due_at ASC`,
            )
            .all()
      return rows.map(mapScheduleRow)
    } catch {
      return []
    } finally {
      db.close()
    }
  }

  const history = async (limit = 25) => {
    const qs = new URLSearchParams({
      predicate: JSON.stringify({ '.type': { match: 'schedule.*' } }),
      limit: String(limit),
    })
    const res = await requestImpl({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'GET',
      reqPath: `/events?${qs.toString()}`,
    })
    return (res.events || []).map((e) => ({
      id: e.id,
      type: e.type,
      version: e.version,
      timestamp: Number(e.timestamp) || e.timestamp,
      payload: e.payload,
    }))
  }

  const close = async () => {}

  return {
    schedule,
    cancel,
    pause,
    resume,
    get,
    list,
    history,
    close,
    now,
  }
}

module.exports = {
  resolveEventsConnection,
  requestEventsApi,
  ensureEventsBusReady,
  createEventsTimerStore,
}
