const path = require('node:path')
const defaultFs = require('node:fs')
const YAML = require('yaml')

const expandHome = (value, homeDir) => {
  if (typeof value !== 'string') return value
  if (value === '~') return homeDir
  if (value.startsWith('~/')) return path.join(homeDir, value.slice(2))
  return value
}

const resolveDisplayPath = (filePath, fs = defaultFs) => {
  if (!filePath) return null
  try {
    if (fs.lstatSync && fs.realpathSync) {
      const stat = fs.lstatSync(filePath)
      if (stat.isSymbolicLink()) {
        return `${filePath} -> ${fs.realpathSync(filePath)}`
      }
    }
  } catch {}
  return filePath
}

const readYamlFile = ({ fs = defaultFs, filePath }) => {
  if (!filePath || !fs.existsSync || !fs.existsSync(filePath)) return null
  const raw = fs.readFileSync(filePath, 'utf8')
  const parsed = YAML.parse(raw)
  const data = parsed && typeof parsed === 'object' ? parsed : {}
  return {
    filePath,
    displayPath: resolveDisplayPath(filePath, fs),
    data,
  }
}

const isExplicitPath = (ref) =>
  ref.startsWith('/') ||
  ref.startsWith('./') ||
  ref.startsWith('../') ||
  ref.startsWith('~/') ||
  ref === '~'

const findTemplateFile = ({
  fs = defaultFs,
  homeDir,
  templateRef,
  searchDirs = [],
  baseDir,
}) => {
  if (!templateRef || typeof templateRef !== 'string') return null
  const expanded = expandHome(templateRef.trim(), homeDir)
  const candidates = []

  if (isExplicitPath(templateRef.trim())) {
    const resolved = baseDir
      ? path.resolve(baseDir, expanded)
      : path.resolve(expanded)
    candidates.push(resolved)
    if (!/\.(ya?ml)$/i.test(resolved)) {
      candidates.push(`${resolved}.yaml`, `${resolved}.yml`)
    }
  } else {
    for (const dir of searchDirs) {
      if (!dir) continue
      candidates.push(path.join(dir, expanded))
      if (!/\.(ya?ml)$/i.test(expanded)) {
        candidates.push(
          path.join(dir, `${expanded}.yaml`),
          path.join(dir, `${expanded}.yml`),
        )
      }
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync && fs.existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

const loadTemplateChain = ({
  fs = defaultFs,
  homeDir,
  templateRef,
  searchDirs = [],
}) => {
  const chain = []
  const visiting = new Set()
  const visited = new Set()

  const visit = (ref, baseDir) => {
    const filePath = findTemplateFile({
      fs,
      homeDir,
      templateRef: ref,
      searchDirs,
      baseDir,
    })
    if (!filePath) {
      throw new Error(`Template '${ref}' not found`)
    }
    const key = fs.realpathSync
      ? (() => {
          try {
            return fs.realpathSync(filePath)
          } catch {
            return path.resolve(filePath)
          }
        })()
      : path.resolve(filePath)

    if (visiting.has(key)) {
      throw new Error(`Cycle detected in template inheritance: '${ref}'`)
    }
    if (visited.has(key)) return

    visiting.add(key)
    const parsed = readYamlFile({ fs, filePath })
    const parentRef = parsed?.data?.extends
    if (parentRef) {
      const parents = Array.isArray(parentRef) ? parentRef : [parentRef]
      for (const p of parents) {
        visit(String(p), path.dirname(filePath))
      }
    }
    visiting.delete(key)
    visited.add(key)

    chain.push({
      name: path.basename(filePath).replace(/\.(ya?ml)$/i, ''),
      filePath,
      displayPath: parsed.displayPath,
      data: parsed.data,
    })
  }

  if (templateRef) visit(templateRef)
  return chain
}

const normalizeList = (value) => {
  if (value === undefined || value === null) return []
  const raw = Array.isArray(value) ? value : [value]
  return raw
    .map((item) => (item === undefined || item === null ? '' : String(item)))
    .filter((item) => item.length > 0)
}

const mergeList = (current = [], incoming) => {
  const next = [...current]
  const changes = []
  for (const rawItem of normalizeList(incoming)) {
    if (rawItem.startsWith('!')) {
      const target = rawItem.slice(1)
      const idx = next.indexOf(target)
      if (idx >= 0) {
        next.splice(idx, 1)
        changes.push({ action: 'remove', value: target })
      }
    } else if (!next.includes(rawItem)) {
      next.push(rawItem)
      changes.push({ action: 'add', value: rawItem })
    }
  }
  return { values: next, changes }
}

const mergeEnv = (current = {}, incoming = {}) => {
  if (!incoming || typeof incoming !== 'object') {
    return { values: { ...current }, changes: {} }
  }
  const next = { ...current }
  const changes = {}
  for (const [k, v] of Object.entries(incoming)) {
    if (k.startsWith('!')) {
      const key = k.slice(1)
      if (key in next) {
        delete next[key]
        changes[key] = { action: 'remove', value: null }
      }
    } else if (v === null) {
      if (k in next) {
        delete next[k]
        changes[k] = { action: 'remove', value: null }
      }
    } else {
      const action = k in next ? 'override' : 'set'
      next[k] = String(v)
      changes[k] = { action, value: String(v) }
    }
  }
  return { values: next, changes }
}

module.exports = {
  expandHome,
  resolveDisplayPath,
  readYamlFile,
  findTemplateFile,
  loadTemplateChain,
  normalizeList,
  mergeList,
  mergeEnv,
}
