const NUMERIC_KEYS = new Set([
  'compaction.thresholdTokens',
  'compaction.maxContextTokens',
  'compaction.thresholdPercent',
])

const LIST_KEYS = new Set([
  'skills',
  'extensions',
  'contextRoots',
  'instructions',
  'compaction.preserve',
])

const ALLOWED_SCALARS = new Set([
  'name',
  'template',
  'model',
  'thinking',
  'home',
  'context',
  'cwd',
  'compaction.thresholdTokens',
  'compaction.maxContextTokens',
  'compaction.thresholdPercent',
])

const coerceScalar = (key, rawValue) => {
  const str = String(rawValue).trim()
  if (str === 'null' || str === 'unset') return null
  if (NUMERIC_KEYS.has(key)) {
    const num = Number(str)
    if (!Number.isFinite(num) || num <= 0) {
      throw new Error(`Invalid positive number for '${key}': ${rawValue}`)
    }
    return num
  }
  if (str === 'true') return true
  if (str === 'false') return false
  return String(rawValue)
}

const applyListUpdate = (current = [], rawValue) => {
  const list = Array.isArray(current)
    ? [...current]
    : current
      ? [String(current)]
      : []
  const str = String(rawValue).trim()

  if (str === 'null' || str === 'unset') return null

  if (str.startsWith('[')) {
    const parsed = JSON.parse(str)
    if (!Array.isArray(parsed)) {
      throw new Error('Expected JSON array for list setting')
    }
    return parsed.map(String)
  }

  if (str.startsWith('+')) {
    const item = str.slice(1).trim()
    const filtered = list.filter((x) => x !== `!${item}`)
    if (item && !filtered.includes(item)) filtered.push(item)
    return filtered
  }

  if (str.startsWith('-')) {
    const item = str.slice(1).trim()
    return list.filter((x) => x !== item)
  }

  if (str.startsWith('!')) {
    const target = str.slice(1).trim()
    const filtered = list.filter((x) => x !== target)
    if (!filtered.includes(str)) filtered.push(str)
    return filtered
  }

  if (str.includes(',')) {
    return str
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }

  return str ? [str] : []
}

const setAgentSetting = ({ agentConfig, agentName, key, rawValue }) => {
  if (!agentName || !key || rawValue === undefined) {
    throw new Error('Usage: page set <agent> <key> <value>')
  }

  const existing = agentConfig.loadWithSource(agentName)
  const data = existing?.data ? JSON.parse(JSON.stringify(existing.data)) : {}

  if (key.startsWith('env.')) {
    const envKey = key.slice(4)
    if (!envKey) throw new Error('Environment variable name cannot be empty')
    const envMap =
      data.env && typeof data.env === 'object' ? { ...data.env } : {}
    const str = String(rawValue).trim()
    if (str === 'unset') {
      delete envMap[envKey]
    } else if (str === 'null') {
      envMap[envKey] = null
    } else {
      envMap[envKey] = String(rawValue)
    }
    data.env = envMap
    const filePath = agentConfig.saveYaml(agentName, data)
    return { key, value: envMap[envKey], filePath, data }
  }

  if (LIST_KEYS.has(key)) {
    const [top, sub] = key.split('.')
    const current = sub ? data[top]?.[sub] : data[top]
    const updated = applyListUpdate(current, rawValue)
    if (sub) {
      data[top] = data[top] && typeof data[top] === 'object' ? data[top] : {}
      if (updated === null) delete data[top][sub]
      else data[top][sub] = updated
    } else if (updated === null) {
      delete data[top]
    } else {
      data[top] = updated
    }
    const filePath = agentConfig.saveYaml(agentName, data)
    return { key, value: updated, filePath, data }
  }

  if (!ALLOWED_SCALARS.has(key)) {
    throw new Error(
      `Unsupported setting key '${key}'. Allowed keys: ${[
        ...ALLOWED_SCALARS,
        ...LIST_KEYS,
        'env.<KEY>',
      ].join(', ')}`,
    )
  }

  const coerced = coerceScalar(key, rawValue)
  if (key.includes('.')) {
    const [top, sub] = key.split('.')
    data[top] = data[top] && typeof data[top] === 'object' ? data[top] : {}
    if (coerced === null && String(rawValue).trim() === 'unset') {
      delete data[top][sub]
    } else {
      data[top][sub] = coerced
    }
  } else if (coerced === null && String(rawValue).trim() === 'unset') {
    delete data[key]
  } else {
    data[key] = coerced
  }

  const filePath = agentConfig.saveYaml(agentName, data)
  return { key, value: coerced, filePath, data }
}

module.exports = {
  setAgentSetting,
  coerceScalar,
  applyListUpdate,
}
