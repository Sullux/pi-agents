const YAML = require('yaml')

const isPlainObject = (val) =>
  Boolean(val) && typeof val === 'object' && !Array.isArray(val)

const setByDotPath = (obj, dotPath, value) => {
  const parts = String(dotPath).split('.').filter(Boolean)
  if (!parts.length) return
  let cur = obj
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]
    if (!isPlainObject(cur[key])) cur[key] = {}
    cur = cur[key]
  }
  cur[parts[parts.length - 1]] = value
}

const unsetByDotPath = (obj, dotPath) => {
  const parts = String(dotPath).split('.').filter(Boolean)
  if (!parts.length || !isPlainObject(obj)) return false
  let cur = obj
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!isPlainObject(cur[parts[i]])) return false
    cur = cur[parts[i]]
  }
  const leaf = parts[parts.length - 1]
  if (!(leaf in cur)) return false
  delete cur[leaf]
  return true
}

const parseYamlScalarOrStructure = (rawVal) => {
  const trimmed = String(rawVal ?? '').trim()
  if (!trimmed) return ''
  try {
    const parsed = YAML.parse(trimmed)
    return parsed === undefined ? '' : parsed
  } catch {
    return trimmed
  }
}

const splitKeyValueToken = (token) => {
  const str = String(token || '').trim()
  const eqIdx = str.indexOf('=')
  const colonIdx = str.indexOf(':')
  let idx = -1
  if (eqIdx !== -1 && colonIdx !== -1) idx = Math.min(eqIdx, colonIdx)
  else idx = eqIdx !== -1 ? eqIdx : colonIdx
  if (idx <= 0) return null
  const key = str.slice(0, idx).trim()
  if (!/^[a-zA-Z0-9_.-]+$/.test(key)) return null
  const val = str.slice(idx + 1).trim()
  return { key, val }
}

const parseInlineYaml = (input) => {
  const args = Array.isArray(input)
    ? input.map((a) => String(a))
    : [String(input ?? '')]
  const joined = args.join(' ').trim()
  if (!joined) {
    throw new Error('YAML patch input cannot be empty.')
  }

  if (args.length === 1) {
    const raw = args[0].trim()
    if (raw.startsWith('{') || raw.includes('\n')) {
      const parsed = YAML.parse(raw)
      if (!isPlainObject(parsed)) {
        throw new Error('Expected a YAML mapping/object.')
      }
      return parsed
    }

    if (raw.includes(',') && raw.includes(':')) {
      try {
        const parsed = YAML.parse(`{ ${raw} }`)
        if (isPlainObject(parsed)) return parsed
      } catch {}
    }

    const kv = splitKeyValueToken(raw)
    if (kv) {
      const out = {}
      setByDotPath(out, kv.key, parseYamlScalarOrStructure(kv.val))
      return out
    }

    const parsed = YAML.parse(raw)
    if (!isPlainObject(parsed)) {
      throw new Error('Expected a YAML mapping/object.')
    }
    return parsed
  }

  const kvPairs = args.map(splitKeyValueToken)
  if (kvPairs.every(Boolean)) {
    const out = {}
    for (const { key, val } of kvPairs) {
      setByDotPath(out, key, parseYamlScalarOrStructure(val))
    }
    return out
  }

  const parsed = YAML.parse(
    joined.startsWith('{') || joined.includes('\n') ? joined : `{ ${joined} }`,
  )
  if (!isPlainObject(parsed)) {
    throw new Error('Expected a YAML mapping/object.')
  }
  return parsed
}

const deepMerge = (target = {}, patch = {}) => {
  const out = isPlainObject(target) ? { ...target } : {}
  for (const [k, v] of Object.entries(patch || {})) {
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMerge(out[k], v)
    } else if (isPlainObject(v)) {
      out[k] = deepMerge({}, v)
    } else {
      out[k] = v
    }
  }
  return out
}

module.exports = {
  isPlainObject,
  setByDotPath,
  unsetByDotPath,
  parseInlineYaml,
  deepMerge,
}
