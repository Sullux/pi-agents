const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')
const { toSlug } = require('../slug')
const { expandHome } = require('../config/template')

const RESERVED_RESOURCE_NAMES = new Set([
  'agents.md',
  'agents.override.md',
  '.agents',
  '.page-links.json',
  'sessions',
  'contexts.json',
  'agent.log',
  '.control.sock',
])

const validateResourceName = (rawName) => {
  const name = String(rawName || '').trim()
  if (!name) throw new Error('Resource name is required.')
  if (
    name.includes('/') ||
    name.includes('\\') ||
    name === '.' ||
    name === '..'
  ) {
    throw new Error(`Invalid resource name '${name}'.`)
  }
  if (RESERVED_RESOURCE_NAMES.has(name.toLowerCase())) {
    throw new Error(`Resource name '${name}' is reserved.`)
  }
  return name
}

const resolveGroupsDirs = ({ agentsRoot, homeDir = os.homedir() } = {}) => {
  const dirs = []
  if (agentsRoot) dirs.push(path.join(agentsRoot, '.page', 'groups'))
  dirs.push(path.join(homeDir, '.config', 'page', 'groups'))
  return [...new Set(dirs)]
}

const readYamlSafe = (filePath, fs = defaultFs) => {
  if (!filePath || !fs.existsSync?.(filePath)) return null
  try {
    const parsed = YAML.parse(fs.readFileSync(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const GroupStore = ({
  fs = defaultFs,
  agentsRoot,
  homeDir = os.homedir(),
} = {}) => {
  const searchDirs = resolveGroupsDirs({ agentsRoot, homeDir })
  const primaryDir = searchDirs[0]
  const resourcesFile = path.join(primaryDir, 'resources.yaml')

  const loadResources = () => {
    const merged = {}
    // Reverse order so primary (profile) overrides global
    for (const dir of [...searchDirs].reverse()) {
      const data = readYamlSafe(path.join(dir, 'resources.yaml'), fs)
      const map =
        data?.resources && typeof data.resources === 'object'
          ? data.resources
          : {}
      for (const [k, v] of Object.entries(map)) {
        if (!v) continue
        const expanded = expandHome(String(v), homeDir)
        const baseDir = path.resolve(dir, '..', '..')
        merged[k] = path.isAbsolute(expanded)
          ? path.resolve(expanded)
          : path.resolve(baseDir, expanded)
      }
    }
    return merged
  }

  const loadRawResources = () => {
    const data = readYamlSafe(resourcesFile, fs)
    return data?.resources && typeof data.resources === 'object'
      ? { ...data.resources }
      : {}
  }

  const saveRawResources = (resourcesMap) => {
    fs.mkdirSync(primaryDir, { recursive: true })
    fs.writeFileSync(
      resourcesFile,
      YAML.stringify({ resources: resourcesMap }),
      'utf8',
    )
    return resourcesFile
  }

  const setResource = (rawName, rawTargetPath) => {
    const name = validateResourceName(rawName)
    const target = String(rawTargetPath || '').trim()
    if (!target) throw new Error('Resource path is required.')
    const map = loadRawResources()
    map[name] = target
    saveRawResources(map)
    return { name, path: target, resourcesFile }
  }

  const removeResource = (rawName) => {
    const name = String(rawName || '').trim()
    const map = loadRawResources()
    if (!(name in map))
      return { ok: false, error: `Resource '${name}' not found.` }
    delete map[name]
    saveRawResources(map)
    return { ok: true, name }
  }

  const findGroupDir = (groupRef) => {
    const slug = toSlug(groupRef)
    if (!slug) return null
    for (const base of searchDirs) {
      const candidate = path.join(base, slug)
      if (fs.existsSync?.(path.join(candidate, 'group.yaml'))) {
        return {
          slug,
          dir: candidate,
          yamlPath: path.join(candidate, 'group.yaml'),
        }
      }
    }
    return null
  }

  const loadGroup = (groupRef) => {
    const found = findGroupDir(groupRef)
    if (!found) return null
    const data = readYamlSafe(found.yamlPath, fs) || {}
    return {
      ...found,
      data,
    }
  }

  const listGroups = () => {
    const bySlug = new Map()
    for (const base of searchDirs) {
      if (!fs.existsSync?.(base) || !fs.readdirSync) continue
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory?.()) continue
        const slug = toSlug(entry.name)
        if (!slug || bySlug.has(slug)) continue
        const dir = path.join(base, entry.name)
        const yamlPath = path.join(dir, 'group.yaml')
        if (!fs.existsSync?.(yamlPath)) continue
        const data = readYamlSafe(yamlPath, fs) || {}
        bySlug.set(slug, {
          slug,
          name: data.name || slug,
          dir,
          yamlPath,
          data,
        })
      }
    }
    return Array.from(bySlug.values()).sort((a, b) =>
      a.slug.localeCompare(b.slug),
    )
  }

  const saveGroup = (groupRef, data = {}) => {
    const slug = toSlug(groupRef)
    if (!slug) throw new Error('Group slug is required.')
    const dir = path.join(primaryDir, slug)
    const yamlPath = path.join(dir, 'group.yaml')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(yamlPath, YAML.stringify(data), 'utf8')
    return { slug, dir, yamlPath, data }
  }

  const removeGroup = (groupRef) => {
    const slug = toSlug(groupRef)
    const dir = path.join(primaryDir, slug)
    if (!fs.existsSync?.(dir)) {
      return { ok: false, error: `Group '${slug}' not found in profile.` }
    }
    fs.rmSync(dir, { recursive: true, force: true })
    return { ok: true, slug }
  }

  const resolvePromptFiles = (groupLoaded) => {
    if (!groupLoaded) return []
    const { dir, data } = groupLoaded
    const list = Array.isArray(data.prompts)
      ? data.prompts
      : data.prompts
        ? [data.prompts]
        : null
    if (list && list.length > 0) {
      return list.map((p) => {
        const expanded = expandHome(String(p), homeDir)
        return path.isAbsolute(expanded)
          ? path.resolve(expanded)
          : path.resolve(dir, expanded)
      })
    }
    const defaultAgentsMd = path.join(dir, 'AGENTS.md')
    return fs.existsSync?.(defaultAgentsMd) ? [defaultAgentsMd] : []
  }

  return {
    primaryDir,
    resourcesFile,
    searchDirs,
    loadResources,
    loadRawResources,
    setResource,
    removeResource,
    findGroupDir,
    loadGroup,
    listGroups,
    saveGroup,
    removeGroup,
    resolvePromptFiles,
  }
}

module.exports = {
  RESERVED_RESOURCE_NAMES,
  validateResourceName,
  resolveGroupsDirs,
  GroupStore,
}
