const defaultFs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const { scanSkillDir } = require('../cli/skillsScan')

const resolveProfileRoot = (loader) =>
  loader?.profileRoot ||
  loader?.activeProfile?.path ||
  loader?.agentsRoot ||
  null

const resolveTuiConfigPath = ({ loader, homeDir }) => {
  const profileRoot = resolveProfileRoot(loader)
  if (profileRoot) {
    return path.join(profileRoot, '.page', 'tui', 'config.yaml')
  }
  return path.join(homeDir, '.config', 'page', 'tui', 'config.yaml')
}

const loadTuiConfig = ({ loader, homeDir, fs = defaultFs } = {}) => {
  const configPath = resolveTuiConfigPath({ loader, homeDir })
  if (!configPath || !fs.existsSync || !fs.existsSync(configPath)) {
    return {
      configPath,
      editor: null,
      disabled: [],
      order: [],
      keybindings: {},
    }
  }
  try {
    const raw = YAML.parse(fs.readFileSync(configPath, 'utf8')) || {}
    return {
      configPath,
      editor: raw.editor ? String(raw.editor) : null,
      disabled: Array.isArray(raw.disabled) ? raw.disabled.map(String) : [],
      order: Array.isArray(raw.order) ? raw.order.map(String) : [],
      keybindings:
        raw.keybindings && typeof raw.keybindings === 'object'
          ? raw.keybindings
          : {},
    }
  } catch {
    return {
      configPath,
      editor: null,
      disabled: [],
      order: [],
      keybindings: {},
    }
  }
}

const resolvePluginEntry = (skillDir, fs = defaultFs) => {
  const pkgPath = path.join(skillDir, 'package.json')
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      const rel = pkg?.page?.tui
      if (rel) {
        const target = path.resolve(skillDir, rel)
        if (fs.existsSync(target)) return target
      }
    } catch {}
  }
  const direct = path.join(skillDir, 'tui', 'index.js')
  return fs.existsSync(direct) ? direct : null
}

const discoverSkillPluginEntries = ({
  loader,
  homeDir,
  repoRoot = path.resolve(__dirname, '../..'),
  fs = defaultFs,
} = {}) => {
  const profileRoot = resolveProfileRoot(loader)
  const searchDirs = [
    profileRoot ? path.join(profileRoot, '.agents', 'skills') : null,
    homeDir ? path.join(homeDir, '.agents', 'skills') : null,
    repoRoot ? path.join(repoRoot, 'skills') : null,
  ].filter(Boolean)

  const seen = new Map()
  for (const dir of searchDirs) {
    for (const skill of scanSkillDir(dir, fs)) {
      if (seen.has(skill.name)) continue
      const entryPath = resolvePluginEntry(skill.path, fs)
      if (entryPath) {
        seen.set(skill.name, {
          name: skill.name,
          skillDir: skill.path,
          entryPath,
        })
      }
    }
  }
  return Array.from(seen.values())
}

const normalizePluginInstance = (instance, fallbackId, fallbackName) => ({
  id: instance.id || fallbackId,
  name: instance.name || fallbackName,
  icon: instance.icon || { text: '◆ ' },
  gotoKey: instance.gotoKey || null,
  scopes: Array.isArray(instance.scopes)
    ? instance.scopes
    : ['profile', 'agent', 'context'],
  isBuiltin: Boolean(instance.isBuiltin),
  isRelevant:
    typeof instance.isRelevant === 'function'
      ? instance.isRelevant
      : () => true,
  renderBadge:
    typeof instance.renderBadge === 'function' ? instance.renderBadge : null,
  renderMain:
    typeof instance.renderMain === 'function' ? instance.renderMain : null,
  getAgentSettings:
    typeof instance.getAgentSettings === 'function'
      ? instance.getAgentSettings
      : null,
  actions: Array.isArray(instance.actions) ? instance.actions : [],
  onScopeChange:
    typeof instance.onScopeChange === 'function'
      ? instance.onScopeChange
      : null,
  onKey: typeof instance.onKey === 'function' ? instance.onKey : null,
  onEnterMain:
    typeof instance.onEnterMain === 'function' ? instance.onEnterMain : null,
  onMount: typeof instance.onMount === 'function' ? instance.onMount : null,
  onUnmount:
    typeof instance.onUnmount === 'function' ? instance.onUnmount : null,
})

const loadSkillPlugins = ({
  host,
  tuiConfig,
  builtinFactories = [],
  loader,
  homeDir,
  repoRoot,
  fs = defaultFs,
  requireFn = require,
} = {}) => {
  const entries = discoverSkillPluginEntries({
    loader,
    homeDir,
    repoRoot,
    fs,
  })
  const disabledSet = new Set(tuiConfig?.disabled || [])
  const orderList = tuiConfig?.order || []
  const plugins = []
  const errors = []

  for (const factory of builtinFactories) {
    try {
      const instance = factory(host)
      if (instance && !disabledSet.has(instance.id)) {
        plugins.push(
          normalizePluginInstance(
            { ...instance, isBuiltin: true },
            instance.id,
            instance.name,
          ),
        )
      }
    } catch (err) {
      errors.push({ skill: 'builtin', error: err.message })
    }
  }

  const skillPlugins = []
  for (const entry of entries) {
    if (disabledSet.has(entry.name)) continue
    try {
      const mod = requireFn(entry.entryPath)
      const factory =
        typeof mod === 'function' ? mod : mod?.default || mod?.Plugin
      if (typeof factory !== 'function') continue
      const instance = factory({ ...host, skillDir: entry.skillDir })
      if (!instance || typeof instance !== 'object') continue
      skillPlugins.push(
        normalizePluginInstance(instance, entry.name, entry.name),
      )
    } catch (err) {
      errors.push({ skill: entry.name, error: err.message })
    }
  }

  skillPlugins.sort((a, b) => {
    const ia = orderList.indexOf(a.id)
    const ib = orderList.indexOf(b.id)
    if (ia !== -1 || ib !== -1) {
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib)
    }
    return a.name.localeCompare(b.name)
  })

  return { plugins: [...plugins, ...skillPlugins], errors }
}

const isPluginRelevant = (plugin, scope) => {
  if (!plugin) return false
  if (!plugin.scopes.includes(scope.level)) return false
  try {
    return plugin.isRelevant(scope) !== false
  } catch {
    return false
  }
}

module.exports = {
  resolveProfileRoot,
  resolveTuiConfigPath,
  loadTuiConfig,
  discoverSkillPluginEntries,
  loadSkillPlugins,
  isPluginRelevant,
}
