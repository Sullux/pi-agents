const parseTypeAndVersion = (rawType) => {
  if (!rawType) return { type: null, version: null }
  const str = String(rawType).trim()
  const atIdx = str.lastIndexOf('@')
  if (atIdx > 0) {
    return {
      type: str.slice(0, atIdx),
      version: str.slice(atIdx + 1) || null,
    }
  }
  return { type: str, version: null }
}

const parseScalar = (raw) => {
  if (raw === 'true') return true
  if (raw === 'false') return false
  if (raw === 'null') return null
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw)
  return raw
}

const parseWhereArgs = (whereInput) => {
  if (!whereInput) return []
  const items = Array.isArray(whereInput) ? whereInput : [whereInput]
  const clauses = []
  for (const item of items) {
    const str = String(item || '')
    const eq = str.indexOf('=')
    if (eq <= 0) {
      throw new Error(`Invalid --where "${str}" (expected key=value)`)
    }
    const rawKey = str.slice(0, eq).trim()
    const rawVal = str.slice(eq + 1).trim()
    const pathKey = rawKey.startsWith('.') ? rawKey : `.payload.${rawKey}`
    const val =
      rawVal.includes('*') || rawVal.includes('?')
        ? { match: rawVal }
        : parseScalar(rawVal)
    clauses.push({ [pathKey]: val })
  }
  return clauses
}

const buildEventPredicate = ({
  type = null,
  where = [],
  predicate = null,
} = {}) => {
  const parts = []
  const parsed = parseTypeAndVersion(type)
  if (parsed.type) {
    if (parsed.type.includes('*') || parsed.type.includes('?')) {
      parts.push({ '.type': { match: parsed.type } })
    } else {
      parts.push({ '.type': parsed.type })
    }
  }
  if (parsed.version) {
    parts.push({ '.version': parsed.version })
  }
  for (const clause of parseWhereArgs(where)) {
    parts.push(clause)
  }
  if (predicate) {
    const obj =
      typeof predicate === 'string' ? JSON.parse(predicate) : predicate
    if (obj && typeof obj === 'object' && Object.keys(obj).length > 0) {
      parts.push(obj)
    }
  }
  if (parts.length === 0) return {}
  if (parts.length === 1) return parts[0]
  return { every: parts }
}

module.exports = {
  parseTypeAndVersion,
  parseScalar,
  parseWhereArgs,
  buildEventPredicate,
}
