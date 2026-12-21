const path = require('node:path')
const os = require('node:os')
const { toSlug, assertNoSlugConflict } = require('../slug')

const ProfileManager = ({
  fs = require('node:fs'),
  homeDir = os.homedir(),
} = {}) => {
  const configDir = path.join(homeDir, '.config', 'page')
  const profilesPath = path.join(configDir, 'profiles.json')
  const configPath = path.join(configDir, 'config.json')

  const loadConfig = () => {
    if (!fs.existsSync || !fs.existsSync(configPath)) return {}
    try {
      return JSON.parse(fs.readFileSync(configPath, 'utf8'))
    } catch {
      return {}
    }
  }

  const saveConfig = (cfg) => {
    if (fs.mkdirSync) fs.mkdirSync(configDir, { recursive: true })
    if (fs.writeFileSync)
      fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2))
  }

  const loadProfiles = () => {
    if (!fs.existsSync || !fs.existsSync(profilesPath)) return {}
    try {
      return JSON.parse(fs.readFileSync(profilesPath, 'utf8'))
    } catch {
      return {}
    }
  }

  const saveProfiles = (data) => {
    if (fs.mkdirSync) fs.mkdirSync(configDir, { recursive: true })
    if (fs.writeFileSync)
      fs.writeFileSync(profilesPath, JSON.stringify(data, null, 2))
  }

  const findProfileKey = (profiles, ref) => {
    if (!ref) return null
    if (profiles[ref]) return ref
    const targetSlug = toSlug(ref)
    if (!targetSlug) return null
    for (const [key, data] of Object.entries(profiles)) {
      if (toSlug(data?.slug || key) === targetSlug) return key
    }
    return null
  }

  const ensureProfileStructure = (
    targetPath,
    name = 'default',
    options = {},
  ) => {
    const pageDir = path.join(targetPath, '.page')
    const templatesDir = path.join(pageDir, 'templates')
    const agentsDir = path.join(pageDir, 'agents')
    const skillsDir = path.join(targetPath, '.agents', 'skills')

    if (fs.mkdirSync) {
      fs.mkdirSync(pageDir, { recursive: true })
      fs.mkdirSync(templatesDir, { recursive: true })
      fs.mkdirSync(agentsDir, { recursive: true })
      fs.mkdirSync(skillsDir, { recursive: true })
    }

    const profileJsonPath = path.join(pageDir, 'profile.json')
    if (fs.existsSync && !fs.existsSync(profileJsonPath) && fs.writeFileSync) {
      const defaultProfileData = {
        name,
        defaultModel:
          options.defaultModel || 'anthropic:claude-3-5-sonnet-latest',
        defaultThinking: options.defaultThinking || 'low',
      }
      fs.writeFileSync(
        profileJsonPath,
        JSON.stringify(defaultProfileData, null, 2),
      )
    }

    const profileEnvPath = path.join(pageDir, 'profile.env')
    if (fs.existsSync && !fs.existsSync(profileEnvPath) && fs.writeFileSync) {
      fs.writeFileSync(
        profileEnvPath,
        '# Profile-level secrets and environment overrides\n',
      )
    }
  }

  const resolveActiveProfileName = (flags = {}, env = process.env) => {
    const raw =
      flags.profile ||
      flags.p ||
      env.PAGE_PROFILE ||
      loadConfig().activeProfile ||
      'default'
    const profiles = loadProfiles()
    const key = findProfileKey(profiles, raw)
    return key ? profiles[key].slug || toSlug(key) : toSlug(raw) || raw
  }

  const listProfiles = () => {
    const profiles = loadProfiles()
    return Object.entries(profiles).map(([key, data]) => ({
      slug: data?.slug || toSlug(key),
      name: data?.name || key,
      ...data,
    }))
  }

  const getProfile = (ref) => {
    const profiles = loadProfiles()
    const key = findProfileKey(profiles, ref)
    if (!key) return undefined
    const entry = profiles[key]
    const name = entry?.name || key
    const slug = entry?.slug || toSlug(key)
    ensureProfileStructure(entry.path, name)
    return { name, slug, ...entry }
  }

  const addProfile = (name, targetPath, options = {}) => {
    const profiles = loadProfiles()
    const existing = Object.entries(profiles).map(([key, data]) => ({
      slug: data?.slug || toSlug(key),
      name: data?.name || key,
    }))
    const slug = assertNoSlugConflict(existing, name, { kind: 'profile' })
    const displayName = String(name).trim()
    const resolvedPath = path.resolve(targetPath.replace(/^~/, homeDir))
    ensureProfileStructure(resolvedPath, displayName, options)

    profiles[slug] = {
      name: displayName,
      slug,
      path: resolvedPath,
      createdAt: Date.now(),
    }
    saveProfiles(profiles)

    const cfg = loadConfig()
    if (!cfg.activeProfile || options.use) {
      cfg.activeProfile = slug
      saveConfig(cfg)
    }

    return { ...profiles[slug] }
  }

  const removeProfile = (ref) => {
    const profiles = loadProfiles()
    const key = findProfileKey(profiles, ref)
    if (!key) return false
    delete profiles[key]
    saveProfiles(profiles)
    return true
  }

  const useProfile = (ref) => {
    const profiles = loadProfiles()
    const key = findProfileKey(profiles, ref)
    if (!key) {
      throw new Error(`Profile '${ref}' not found.`)
    }
    const slug = profiles[key].slug || toSlug(key)
    const cfg = loadConfig()
    cfg.activeProfile = slug
    saveConfig(cfg)
    return slug
  }

  return {
    listProfiles,
    getProfile,
    addProfile,
    removeProfile,
    resolveActiveProfileName,
    useProfile,
    ensureProfileStructure,
  }
}

module.exports = {
  ProfileManager,
}
