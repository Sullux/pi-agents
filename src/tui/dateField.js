const { INPUT_CARET, THEME } = require('./theme')

const pad = (x) => String(x).padStart(2, '0')

const extractZonedParts = (date, timeZone) => {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
  const parts = {}
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value
  }
  const hour = parts.hour === '24' ? '00' : parts.hour
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour,
    minute: parts.minute,
    second: parts.second,
  }
}

const formatEpochDate = (ms, { includeTime = true, timeZone = null } = {}) => {
  if (ms === null || ms === undefined || ms === '') return ''
  const n = Number(ms)
  if (!Number.isFinite(n)) return ''
  const d = new Date(n)
  if (Number.isNaN(d.getTime())) return ''

  if (timeZone) {
    const p = extractZonedParts(d, timeZone)
    const datePart = `${p.year}-${p.month}-${p.day}`
    return includeTime ? `${datePart} ${p.hour}:${p.minute}` : datePart
  }

  const datePart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return includeTime
    ? `${datePart} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : datePart
}

const zonedWallClockToEpoch = (
  { year, month, day, hour = 0, minute = 0, second = 0 },
  timeZone,
) => {
  const targetUtcGuess = Date.UTC(year, month - 1, day, hour, minute, second)
  const probeCheck = new Date(targetUtcGuess)
  // Verify calendar date doesn't roll over in UTC before adjusting
  if (
    probeCheck.getUTCFullYear() !== year ||
    probeCheck.getUTCMonth() !== month - 1 ||
    probeCheck.getUTCDate() !== day
  ) {
    return NaN
  }

  let utcMs = targetUtcGuess
  for (let i = 0; i < 2; i++) {
    const p = extractZonedParts(new Date(utcMs), timeZone)
    const renderedAsUtc = Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour),
      Number(p.minute),
      Number(p.second),
    )
    const diff = targetUtcGuess - renderedAsUtc
    if (diff === 0) break
    utcMs += diff
  }
  const verify = extractZonedParts(new Date(utcMs), timeZone)
  if (
    Number(verify.year) !== year ||
    Number(verify.month) !== month ||
    Number(verify.day) !== day
  ) {
    return NaN
  }
  return utcMs
}

const parseDateInput = (raw, { timeZone = null } = {}) => {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return { ok: true, value: null }

  if (/^-?\d{10,16}$/.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isFinite(n)
      ? { ok: true, value: n }
      : { ok: false, error: 'Invalid epoch timestamp.' }
  }

  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnly) {
    const year = Number(dateOnly[1])
    const month = Number(dateOnly[2])
    const day = Number(dateOnly[3])
    if (timeZone) {
      const ms = zonedWallClockToEpoch({ year, month, day }, timeZone)
      return Number.isFinite(ms)
        ? { ok: true, value: ms }
        : { ok: false, error: `Invalid date '${trimmed}'.` }
    }
    const d = new Date(year, month - 1, day, 0, 0, 0, 0)
    if (
      d.getFullYear() !== year ||
      d.getMonth() !== month - 1 ||
      d.getDate() !== day
    ) {
      return { ok: false, error: `Invalid date '${trimmed}'.` }
    }
    return { ok: true, value: d.getTime() }
  }

  const dateTime = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/,
  )
  if (dateTime) {
    const year = Number(dateTime[1])
    const month = Number(dateTime[2])
    const day = Number(dateTime[3])
    const hour = Number(dateTime[4])
    const minute = Number(dateTime[5])
    const second = Number(dateTime[6] || 0)
    if (hour > 23 || minute > 59 || second > 59) {
      return { ok: false, error: `Invalid time in '${trimmed}'.` }
    }
    if (timeZone) {
      const ms = zonedWallClockToEpoch(
        { year, month, day, hour, minute, second },
        timeZone,
      )
      return Number.isFinite(ms)
        ? { ok: true, value: ms }
        : { ok: false, error: `Invalid date/time '${trimmed}'.` }
    }
    const d = new Date(year, month - 1, day, hour, minute, second, 0)
    if (
      d.getFullYear() !== year ||
      d.getMonth() !== month - 1 ||
      d.getDate() !== day
    ) {
      return { ok: false, error: `Invalid date/time '${trimmed}'.` }
    }
    return { ok: true, value: d.getTime() }
  }

  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) {
    return {
      ok: false,
      error: `Invalid date '${trimmed}' (use YYYY-MM-DD or YYYY-MM-DD HH:MM).`,
    }
  }
  return { ok: true, value: ms }
}

const renderDateInputRow = ({
  label,
  value = '',
  inputId,
  active = false,
  includeTime = true,
  timeZone = null,
  placeholder,
  onSelect,
  onChange,
  onSubmit,
  labelWidth = 15,
}) => {
  const defaultPh = includeTime ? 'YYYY-MM-DD HH:MM' : 'YYYY-MM-DD'
  const tzBadge = timeZone || 'local'
  return {
    type: 'layout',
    direction: 'horizontal',
    height: 1,
    bg: active ? THEME.cardBg : undefined,
    onClick: (_ctx, ev) => {
      ev?.stopPropagation?.()
      onSelect?.()
    },
    inner: [
      {
        type: 'text',
        text: `${active ? '▸ ' : '  '}${String(label || '').padEnd(Math.max(1, labelWidth - 2))} `,
        fg: active ? THEME.accent : THEME.fg,
        bold: active,
      },
      {
        type: 'input',
        id: inputId,
        value: String(value ?? ''),
        placeholder: placeholder || defaultPh,
        width: 'fill',
        caret: INPUT_CARET,
        fg: THEME.fg,
        onChange: (_ctx, { value: nextVal }) => onChange?.(nextVal),
        onSubmit: () => onSubmit?.(),
      },
      {
        type: 'text',
        text: ` [${tzBadge}]`,
        fg: THEME.muted,
      },
    ],
  }
}

module.exports = {
  formatEpochDate,
  parseDateInput,
  renderDateInputRow,
}
