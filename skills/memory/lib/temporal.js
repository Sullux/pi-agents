const UNIT_MS = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
}

const DEFAULT_WALK_WINDOW_MS = 24 * 3_600_000

const parseDurationMs = (raw) => {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw
  }
  const match = String(raw || '')
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i)
  if (!match) return null
  const val = Number(match[1])
  const unit = match[2].toLowerCase()
  return Math.round(val * UNIT_MS[unit])
}

const parseWalkSpec = (raw) => {
  const str = String(raw || '').trim()
  if (!str) return null
  const seqMatch = str.match(/^([+-]?\d+)$/)
  if (seqMatch) {
    return { type: 'seq', deltaSeq: Number(seqMatch[1]) }
  }
  const timeMatch = str.match(/^([+-]?)(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i)
  if (!timeMatch) {
    throw new Error(`Invalid --walk specification: ${raw}`)
  }
  const sign = timeMatch[1] === '-' ? -1 : 1
  const val = Number(timeMatch[2])
  const unit = timeMatch[3].toLowerCase()
  return {
    type: 'time',
    deltaMs: sign * Math.round(val * UNIT_MS[unit]),
  }
}

const parseTimestampBound = (raw, nowMs = Date.now()) => {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  const str = String(raw).trim()
  if (/^\d+$/.test(str)) {
    return Number(str)
  }
  const relMatch = str.match(/^([+-]?)(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i)
  if (relMatch) {
    const sign = relMatch[1] === '+' ? 1 : -1
    const val = Number(relMatch[2])
    const unit = relMatch[3].toLowerCase()
    return nowMs + sign * Math.round(val * UNIT_MS[unit])
  }
  const parsed = Date.parse(str)
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid timestamp or relative duration: ${raw}`)
  }
  return parsed
}

const parseSessionSince = (raw) => {
  if (!raw) return null
  const str = String(raw).trim()
  const idx = str.lastIndexOf(':')
  if (idx <= 0) {
    throw new Error(
      `Invalid --exclude-session-since value '${raw}' (expected <sessionId>:<timestamp>)`,
    )
  }
  const sessionId = str.slice(0, idx)
  const tsPart = str.slice(idx + 1)
  const sinceMs = parseTimestampBound(tsPart)
  if (!sessionId || !Number.isFinite(sinceMs)) {
    throw new Error(`Invalid --exclude-session-since value '${raw}'`)
  }
  return { sessionId, sinceMs }
}

module.exports = {
  DEFAULT_WALK_WINDOW_MS,
  parseDurationMs,
  parseWalkSpec,
  parseTimestampBound,
  parseSessionSince,
}
