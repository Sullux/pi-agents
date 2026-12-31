const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const { SystemConfig } = require('./system')
const { AgentConfig } = require('./agent')
const { ProfileManager } = require('./profile')
const { SettingsResolver } = require('./settings')
const {
  setAgentSetting,
  mergeAgentSettings,
  unsetAgentSettings,
} = require('./mutate')
const {
  loadProfileYaml,
  mergeProfileSettings,
  unsetProfileSettings,
} = require('./profileMutate')
const { parseEnv } = require('./env')
const { GroupStore, GroupRenamer, syncAgentLinks } = require('../groups')

const ConfigLoader = ({
  fs: fsImpl = fs,
  homeDir = os.homedir(),
  profileName,
  flags = {},
  env = process.env,
  repoRoot,
} = {}) => {
  const system = SystemConfig({ fs: fsImpl, homeDir })
  const profileMgr = ProfileManager({ fs: fsImpl, homeDir })

  const activeProfileName =
    profileName || profileMgr.resolveActiveProfileName(flags, env)
  let activeProfile = profileMgr.getProfile(activeProfileName)

  if (!activeProfile && activeProfileName === 'default') {
    activeProfile = profileMgr.addProfile(
      'default',
      path.join(homeDir, 'agents'),
    )
  }

  const agentsRoot = activeProfile
    ? activeProfile.path
    : path.join(homeDir, 'agents')

  const sysCfg = system.load()
  const agent = AgentConfig({
    fs: fsImpl,
    agentsRoot,
    agentsConfigDir: sysCfg.agentsConfigDir,
  })
  const settings = SettingsResolver({
    fs: fsImpl,
    homeDir,
    agentsRoot,
    systemConfig: system,
    profile: activeProfile,
    agentConfig: agent,
    parseEnv,
    repoRoot,
  })

  const loadProfileEnv = () => {
    if (!activeProfile) return {}
    const pEnvFile = path.join(activeProfile.path, '.page', 'profile.env')
    if (!fsImpl.existsSync(pEnvFile)) return {}
    return parseEnv(fsImpl.readFileSync(pEnvFile, 'utf8'))
  }

  const resolveInstanceEnv = (agentName, _unused, overrideFlags = {}) => {
    const sys = system.load()
    const pEnv = loadProfileEnv()
    const cascaded = agentName
      ? settings.resolveAgentSettings(agentName, overrideFlags).resolved
      : { env: {} }

    return {
      ...(sys.defaultEnv || {}),
      ...pEnv,
      ...(cascaded.env || {}),
    }
  }

  const groupStore = GroupStore({ fs: fsImpl, agentsRoot, homeDir })

  const syncAgentResourcesAndSkills = (agentName, overrideFlags = flags) => {
    const resolved = settings.resolveAgentSettings(
      agentName,
      overrideFlags,
    ).resolved
    if (!resolved.home) return { resources: [], skills: [] }
    return syncAgentLinks({
      agentHome: resolved.home,
      resolvedResources: resolved.resources || [],
      resolvedSkills: resolved.skills || [],
      resourcesMap: groupStore.loadResources(),
      resolveSkillPath: (s) => settings.resolveSkillPath(s, null),
      fs: fsImpl,
    })
  }

  const loadProfileSettings = (profileRef) => {
    const p = profileMgr.getProfile(profileRef)
    if (!p) return null
    return loadProfileYaml({ fs: fsImpl, profilePath: p.path })
  }

  const mergeProfile = (profileRef, patchInput) =>
    mergeProfileSettings({
      fs: fsImpl,
      profileMgr,
      profileRef,
      patchInput,
    })

  const renameGroup = GroupRenamer({
    fs: fsImpl,
    groupStore,
    agent,
    agentsRoot,
    activeProfile,
    mergeAgentSettings: (agentName, patchInput) =>
      mergeAgentSettings({ agentConfig: agent, agentName, patchInput }),
    mergeProfileSettings: mergeProfile,
    loadProfileSettings,
    syncAgentLinks: syncAgentResourcesAndSkills,
  })

  return {
    getSystemConfig: system.load,
    saveSystemConfig: system.save,
    profile: profileMgr,
    activeProfile,
    activeProfileName,
    agentsRoot,
    agent,
    settings,
    groupStore,
    renameGroup,
    syncAgentLinks: syncAgentResourcesAndSkills,
    resolveAgentSettings: (agentName, overrideFlags = flags) =>
      settings.resolveAgentSettings(agentName, overrideFlags),
    setAgentSetting: (agentName, key, value) =>
      setAgentSetting({ agentConfig: agent, agentName, key, rawValue: value }),
    mergeAgentSettings: (agentName, patchInput) =>
      mergeAgentSettings({ agentConfig: agent, agentName, patchInput }),
    unsetAgentSettings: (agentName, keys) =>
      unsetAgentSettings({ agentConfig: agent, agentName, keys }),
    loadProfileSettings,
    mergeProfileSettings: mergeProfile,
    unsetProfileSettings: (profileRef, keys) =>
      unsetProfileSettings({ fs: fsImpl, profileMgr, profileRef, keys }),
    getTemplateSearchDirs: settings.getTemplateSearchDirs,
    resolveSkillPath: settings.resolveSkillPath,
    resolveExtensionPath: settings.resolveExtensionPath,
    resolveInstanceEnv,
  }
}

module.exports = {
  ConfigLoader,
}
