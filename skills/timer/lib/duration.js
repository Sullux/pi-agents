const UNIT_MS = {
  ms: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  m: 60 * 1000,
  min: 60 * 1000,
  mins: 60 * 1000,
  h: 60 * 60 * 1000,
  hr: 60 * 60 * 1000,
  hrs: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  days: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
}

const parseDurationMs = (raw) => {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw * 1000)
  }
  const str = String(raw).trim().toLowerCase()
  if (/^\d+(\.\d+)?$/.test(str)) {
    const secs = Number(str)
    return secs > 0 ? Math.round(secs * 1000) : null
  }
  const match = str.match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/)
  if (!match) return null
  const amount = Number(match[1])
  const unit = UNIT_MS[match[2]]
  if (!Number.isFinite(amount) || amount <= 0 || !unit) return null
  return Math.round(amount * unit)
}

const parseCronField = (expr, min, max) => {
  const values = new Set()
  for (const part of String(expr).split(',')) {
    const trimmed = part.trim()
    if (!trimmed) throw new Error(`Invalid cron field: '${expr}'`)
    const [rangePart, stepPart] = trimmed.split('/')
    const step = stepPart !== undefined ? Number(stepPart) : 1
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step in '${expr}'`)
    }
    let start = min
    let end = max
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map(Number)
        if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) {
          throw new Error(`Invalid cron range in '${expr}'`)
        }
        start = a
        end = b
      } else {
        const val = Number(rangePart)
        if (!Number.isInteger(val)) {
          throw new Error(`Invalid cron number in '${expr}'`)
        }
        start = val
        end = stepPart !== undefined ? max : val
      }
    }
    if (start < min || end > max) {
      throw new Error(`Cron value out of range [${min}..${max}] in '${expr}'`)
    }
    for (let v = start; v <= end; v += step) {
      values.add(v)
    }
  }
  return values
}

const parseCronNext = (cronExpr, afterMs = Date.now()) => {
  const parts = String(cronExpr || '')
    .trim()
    .split(/\s+/)
  if (parts.length !== 5) {
    throw new Error(
      `Cron expression must have 5 fields (min hour dom month dow): '${cronExpr}'`,
    )
  }
  const mins = parseCronField(parts[0], 0, 59)
  const hours = parseCronField(parts[1], 0, 23)
  const doms = parseCronField(parts[2], 1, 31)
  const months = parseCronField(parts[3], 1, 12)
  const dows = parseCronField(parts[4], 0, 7)
  if (dows.has(7)) dows.add(0)

  const cursor = new Date(afterMs)
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)

  const maxMinutes = 366 * 24 * 60
  for (let i = 0; i < maxMinutes; i++) {
    const m = cursor.getMinutes()
    const h = cursor.getHours()
    const dom = cursor.getDate()
    const mon = cursor.getMonth() + 1
    const dow = cursor.getDay()
    if (
      mins.has(m) &&
      hours.has(h) &&
      doms.has(dom) &&
      months.has(mon) &&
      dows.has(dow)
    ) {
      return cursor.getTime()
    }
    cursor.setMinutes(cursor.getMinutes() + 1)
  }
  throw new Error(
    `No matching cron occurrence found within 1 year: '${cronExpr}'`,
  )
}

const parseDueAt = ({ inDelay, at, every, cron, now = Date.now() } = {}) => {
  if (cron) {
    return {
      dueAt: parseCronNext(cron, now),
      intervalMs: null,
      cron: String(cron).trim(),
    }
  }
  if (every) {
    const intervalMs = parseDurationMs(every)
    if (!intervalMs) throw new Error(`Invalid --every duration: '${every}'`)
    const initialDelay = inDelay ? parseDurationMs(inDelay) : intervalMs
    if (inDelay && !initialDelay) {
      throw new Error(`Invalid --in duration: '${inDelay}'`)
    }
    return {
      dueAt: now + initialDelay,
      intervalMs,
      cron: null,
    }
  }
  if (inDelay !== undefined && inDelay !== null) {
    const delayMs = parseDurationMs(inDelay)
    if (!delayMs) throw new Error(`Invalid --in duration: '${inDelay}'`)
    return { dueAt: now + delayMs, intervalMs: null, cron: null }
  }
  if (at) {
    const ts = typeof at === 'number' ? at : Date.parse(String(at))
    if (!Number.isFinite(ts)) {
      throw new Error(`Invalid --at timestamp: '${at}'`)
    }
    return { dueAt: ts, intervalMs: null, cron: null }
  }
  throw new Error('Specify one of --in, --at, --every, or --cron')
}

module.exports = {
  parseDurationMs,
  parseCronNext,
  parseDueAt,
}
