const path = require('node:path')
const defaultFs = require('node:fs')
const YAML = require('yaml')
const { resolveDisplayPath } = require('./template')
const { toSlug, assertNoSlugConflict } = require('../slug')

const AgentConfig = ({ fs = defaultFs, agentsRoot, agentsConfigDir } = {}) => {
  const getAgentDir = (name) => path.join(agentsRoot, name)
  const getAgentsYamlDir = () =>
    agentsConfigDir || path.join(agentsRoot, '.page', 'agents')
  const getYamlConfigPath = (name) =>
    path.join(getAgentsYamlDir(), `${name}.yaml`)
  const getLocalYamlPath = (name) => path.join(getAgentDir(name), 'agent.yaml')
  const getAgentConfigPath = (name) =>
    path.join(getAgentDir(name), 'agent.json')

  const loadFile = (file) => {
    if (!fs.existsSync || !fs.existsSync(file)) return undefined
    try {
      if (/\.json$/i.test(file)) {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'))
        return {
          data: data && typeof data === 'object' ? data : {},
          filePath: file,
          displayPath: resolveDisplayPath(file, fs),
          format: 'json',
        }
      }
      const parsed = YAML.parse(fs.readFileSync(file, 'utf8'))
      return {
        data: parsed && typeof parsed === 'object' ? parsed : {},
        filePath: file,
        displayPath: resolveDisplayPath(file, fs),
        format: 'yaml',
      }
    } catch {
      return undefined
    }
  }

  const listEntries = () => {
    const bySlug = new Map()
    const yamlDir = getAgentsYamlDir()
    if (fs.existsSync && fs.existsSync(yamlDir) && fs.readdirSync) {
      for (const entry of fs.readdirSync(yamlDir, { withFileTypes: true })) {
        const fname = typeof entry === 'string' ? entry : entry.name
        if (!/\.(ya?ml)$/i.test(fname)) continue
        const id = fname.replace(/\.(ya?ml)$/i, '')
        const slug = toSlug(id)
        const loaded = loadFile(path.join(yamlDir, fname))
        bySlug.set(slug, {
          id,
          slug,
          name: loaded?.data?.name || id,
          description: loaded?.data?.description || null,
          enabled:
            loaded?.data?.enabled !== undefined
              ? loaded.data.enabled
              : undefined,
          filePath: path.join(yamlDir, fname),
        })
      }
    }
    if (fs.existsSync && fs.existsSync(agentsRoot) && fs.readdirSync) {
      for (const d of fs.readdirSync(agentsRoot, { withFileTypes: true })) {
        const id = typeof d === 'string' ? d : d.name
        const isDir = d.isDirectory ? d.isDirectory() : true
        if (!isDir || id.startsWith('.')) continue
        const slug = toSlug(id)
        if (!bySlug.has(slug)) {
          const loaded =
            loadFile(getLocalYamlPath(id)) ||
            loadFile(path.join(getAgentDir(id), 'agent.yml')) ||
            loadFile(getAgentConfigPath(id))
          bySlug.set(slug, {
            id,
            slug,
            name: loaded?.data?.name || id,
            description: loaded?.data?.description || null,
            enabled:
              loaded?.data?.enabled !== undefined
                ? loaded.data.enabled
                : undefined,
            filePath: loaded?.filePath || null,
          })
        }
      }
    }
    return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug))
  }

  const resolveId = (ref) => {
    if (!ref) return null
    const candidates = [
      getYamlConfigPath(ref),
      path.join(getAgentsYamlDir(), `${ref}.yml`),
      getLocalYamlPath(ref),
      path.join(getAgentDir(ref), 'agent.yml'),
      getAgentConfigPath(ref),
    ]
    if (candidates.some((f) => fs.existsSync && fs.existsSync(f))) {
      return ref
    }
    const targetSlug = toSlug(ref)
    if (!targetSlug) return ref
    const match = listEntries().find((e) => e.slug === targetSlug)
    return match ? match.id : targetSlug
  }

  const loadWithSource = (ref) => {
    if (!ref) return undefined
    const id = resolveId(ref)
    const candidates = [
      getYamlConfigPath(id),
      path.join(getAgentsYamlDir(), `${id}.yml`),
      getLocalYamlPath(id),
      path.join(getAgentDir(id), 'agent.yml'),
      getAgentConfigPath(id),
    ]
    for (const file of candidates) {
      const loaded = loadFile(file)
      if (loaded) {
        return {
          ...loaded,
          id,
          slug: toSlug(id),
          name: loaded.data?.name || id,
        }
      }
    }
    return undefined
  }

  const load = (ref) => loadWithSource(ref)?.data

  const list = () => listEntries().map((e) => e.id)

  const resolveWritePath = (nameOrRef) => {
    const id = resolveId(nameOrRef)
    const primary = getYamlConfigPath(id)
    if (fs.existsSync && fs.existsSync(primary)) return primary
    const localYaml = getLocalYamlPath(id)
    if (fs.existsSync && fs.existsSync(localYaml)) return localYaml
    return primary
  }

  const saveYaml = (nameOrRef, agentData, targetPath) => {
    const file = targetPath || resolveWritePath(nameOrRef)
    const dir = path.dirname(file)
    if (fs.mkdirSync) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, YAML.stringify(agentData))
    return file
  }

  const save = (nameOrRef, agentData) => saveYaml(nameOrRef, agentData)

  const create = (name, agentData = {}) => {
    const slug = assertNoSlugConflict(listEntries(), name, { kind: 'agent' })
    const displayName =
      agentData.name !== undefined && String(agentData.name).trim()
        ? String(agentData.name).trim()
        : String(name).trim()
    const payload = {
      name: displayName,
      ...agentData,
      name: displayName,
    }
    const filePath = saveYaml(slug, payload, getYamlConfigPath(slug))
    return { slug, name: displayName, filePath, data: payload }
  }

  const remove = (ref, { purge = false } = {}) => {
    const entry = listEntries().find(
      (e) => e.id === ref || e.slug === toSlug(ref),
    )
    if (!entry) return { ok: false, error: `Agent '${ref}' not found.` }

    const candidates = [
      getYamlConfigPath(entry.id),
      path.join(getAgentsYamlDir(), `${entry.id}.yml`),
      getLocalYamlPath(entry.id),
      path.join(getAgentDir(entry.id), 'agent.yml'),
      getAgentConfigPath(entry.id),
    ]
    for (const file of candidates) {
      if (fs.existsSync && fs.existsSync(file) && fs.rmSync) {
        fs.rmSync(file, { force: true })
      }
    }
    if (purge && fs.rmSync) {
      const dir = getAgentDir(entry.id)
      if (fs.existsSync && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
    return { ok: true, slug: entry.slug, id: entry.id, name: entry.name }
  }

  return {
    getAgentDir,
    getAgentsYamlDir,
    getYamlConfigPath,
    getAgentConfigPath,
    resolveId,
    listEntries,
    loadWithSource,
    load,
    list,
    create,
    save,
    saveYaml,
    remove,
  }
}

module.exports = {
  AgentConfig,
}
