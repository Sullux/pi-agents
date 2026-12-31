const path = require('node:path')
const defaultFs = require('node:fs')
const YAML = require('yaml')
const {
  isPlainObject,
  deepMerge,
  unsetByDotPath,
  parseInlineYaml,
} = require('./yamlPatch')

const PROFILE_ALLOWED_KEYS = new Set([
  'template',
  'templatesDir',
  'model',
  'thinking',
  'defaultModel',
  'defaultThinking',
  'groups',
  'resources',
  'prompts',
  'skills',
  'extensions',
  'contextRoots',
  'instructions',
  'discoverable',
  'enabled',
  'idleTimeout',
  'peers',
  'compaction',
  'env',
])

const normalizeProfilePatch = (patch) => {
  const out = { ...patch }
  if (out.defaultModel !== undefined && out.model === undefined) {
    out.model = out.defaultModel
    delete out.defaultModel
  }
  if (out.defaultThinking !== undefined && out.thinking === undefined) {
    out.thinking = out.defaultThinking
    delete out.defaultThinking
  }
  for (const key of Object.keys(out)) {
    if (!PROFILE_ALLOWED_KEYS.has(key)) {
      throw new Error(
        `Unsupported profile config key '${key}'. Allowed: ${[...PROFILE_ALLOWED_KEYS].join(', ')}`,
      )
    }
  }
  return out
}

const loadProfileYaml = ({ fs = defaultFs, profilePath }) => {
  const yamlPath = path.join(profilePath, '.page', 'profile.yaml')
  if (!fs.existsSync || !fs.existsSync(yamlPath)) {
    return { yamlPath, data: {} }
  }
  const parsed = YAML.parse(fs.readFileSync(yamlPath, 'utf8'))
  return {
    yamlPath,
    data: isPlainObject(parsed) ? parsed : {},
  }
}

const saveProfileYaml = ({ fs = defaultFs, yamlPath, data }) => {
  const dir = path.dirname(yamlPath)
  if (fs.mkdirSync) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(yamlPath, YAML.stringify(data))
  return yamlPath
}

const mergeProfileSettings = ({
  fs = defaultFs,
  profileMgr,
  profileRef,
  patchInput,
}) => {
  const profile = profileMgr.getProfile(profileRef)
  if (!profile) {
    throw new Error(`Profile '${profileRef}' not found.`)
  }
  const rawPatch = isPlainObject(patchInput)
    ? patchInput
    : parseInlineYaml(patchInput)
  const patch = normalizeProfilePatch(rawPatch)
  const { yamlPath, data } = loadProfileYaml({ fs, profilePath: profile.path })
  const merged = deepMerge(data, patch)
  saveProfileYaml({ fs, yamlPath, data: merged })
  return { profile: profile.slug, patch, data: merged, filePath: yamlPath }
}

const unsetProfileSettings = ({
  fs = defaultFs,
  profileMgr,
  profileRef,
  keys = [],
}) => {
  const profile = profileMgr.getProfile(profileRef)
  if (!profile) {
    throw new Error(`Profile '${profileRef}' not found.`)
  }
  if (!keys.length) {
    throw new Error('At least one key is required to unset.')
  }
  const { yamlPath, data } = loadProfileYaml({ fs, profilePath: profile.path })
  const next = JSON.parse(JSON.stringify(data))
  const removed = []
  for (const key of keys) {
    const mapped =
      key === 'defaultModel'
        ? 'model'
        : key === 'defaultThinking'
          ? 'thinking'
          : key
    if (unsetByDotPath(next, mapped)) removed.push(key)
  }
  saveProfileYaml({ fs, yamlPath, data: next })
  return { profile: profile.slug, removed, data: next, filePath: yamlPath }
}

module.exports = {
  loadProfileYaml,
  mergeProfileSettings,
  unsetProfileSettings,
}
