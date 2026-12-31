const DEFAULT_IDLE_TIMEOUT = '10m'
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000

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
}

const parseIdleTimeoutMs = (raw, defaultMs = DEFAULT_IDLE_TIMEOUT_MS) => {
  if (raw === undefined || raw === null || raw === '') return defaultMs
  if (raw === false || raw === 0) return 0
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return 0
    return Math.round(raw * 1000)
  }
  const str = String(raw).trim().toLowerCase()
  if (!str) return defaultMs
  if (/^(0|off|none|false|never|disable|disabled)$/.test(str)) return 0
  if (/^\d+(\.\d+)?$/.test(str)) {
    const secs = Number(str)
    return secs > 0 ? Math.round(secs * 1000) : 0
  }
  const match = str.match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/)
  if (!match) return defaultMs
  const amount = Number(match[1])
  const unit = UNIT_MS[match[2]]
  if (!Number.isFinite(amount) || amount <= 0 || !unit) return defaultMs
  return Math.round(amount * unit)
}

module.exports = {
  DEFAULT_IDLE_TIMEOUT,
  DEFAULT_IDLE_TIMEOUT_MS,
  parseIdleTimeoutMs,
}
