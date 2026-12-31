const path = require('node:path')
const defaultFs = require('node:fs')
const { toSlug } = require('../slug')
const {
  expandHome,
  resolveDisplayPath,
  readYamlFile,
  findTemplateFile,
  loadTemplateChain,
  mergeList,
  mergeEnv,
} = require('./template')
const { GroupStore } = require('../groups/store')
const { normalizeBool } = require('./peers')
const { DEFAULT_IDLE_TIMEOUT, parseIdleTimeoutMs } = require('./duration')

const SCALAR_FIELDS = [
  'name',
  'description',
  'discoverable',
  'enabled',
  'idleTimeout',
  'template',
  'model',
  'thinking',
  'home',
  'context',
  'cwd',
]
const LIST_FIELDS = [
  'groups',
  'resources',
  'prompts',
  'skills',
  'extensions',
  'contextRoots',
  'instructions',
  'peers',
]
const COMPACTION_SCALARS = [
  'thresholdTokens',
  'maxContextTokens',
  'thresholdPercent',
]

const isExplicitPath = (ref = '') =>
  ref.startsWith('/') ||
  ref.startsWith('./') ||
  ref.startsWith('../') ||
  ref.startsWith('~/') ||
  ref === '~'

const normalizeCliFlags = (flags = {}) => {
  const out = {}
  if (flags.name !== undefined) out.name = String(flags.name)
  if (flags.description !== undefined) {
    out.description = String(flags.description)
  }
  if (flags.discoverable !== undefined) {
    out.discoverable = normalizeBool(flags.discoverable, true)
  }
  if (flags.enabled !== undefined) {
    out.enabled = normalizeBool(flags.enabled, true)
  }
  if (flags['idle-timeout'] !== undefined) {
    out.idleTimeout = String(flags['idle-timeout'])
  }
  if (flags.template) out.template = String(flags.template)
  if (flags.model) out.model = String(flags.model)
  if (flags.thinking) out.thinking = String(flags.thinking)
  if (flags.home) out.home = String(flags.home)
  if (flags.context) out.context = String(flags.context)
  if (flags.cwd) out.cwd = String(flags.cwd)
  if (flags.peers !== undefined) {
    out.peers = String(flags.peers)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  if (flags.group) {
    out.groups = String(flags.group)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  if (flags.skill) {
    out.skills = String(flags.skill)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  if (flags.extension) {
    out.extensions = String(flags.extension)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  if (flags['context-root']) {
    out.contextRoots = String(flags['context-root'])
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  if (flags.instruction) {
    out.instructions = Array.isArray(flags.instruction)
      ? flags.instruction
      : [String(flags.instruction)]
  }
  const compaction = {}
  if (flags['compact-tokens'] !== undefined) {
    compaction.thresholdTokens = Number(flags['compact-tokens'])
  }
  if (flags['compact-percent'] !== undefined) {
    compaction.thresholdPercent = Number(flags['compact-percent'])
  }
  if (flags['max-context-tokens'] !== undefined) {
    compaction.maxContextTokens = Number(flags['max-context-tokens'])
  }
  if (Object.keys(compaction).length) out.compaction = compaction
  return out
}

const SettingsResolver = ({
  fs = defaultFs,
  homeDir,
  agentsRoot,
  systemConfig,
  profile,
  agentConfig,
  parseEnv = () => ({}),
  repoRoot = path.resolve(__dirname, '../..'),
} = {}) => {
  const getTemplateSearchDirs = () => {
    const sys = systemConfig.load()
    const dirs = [
      sys.templatesDir ? expandHome(sys.templatesDir, homeDir) : null,
      profile?.templatesDir ? expandHome(profile.templatesDir, homeDir) : null,
      path.join(agentsRoot, '.page', 'templates'),
      path.join(homeDir, '.config', 'page', 'templates'),
      path.join(repoRoot, 'templates'),
    ].filter(Boolean)
    return [...new Set(dirs)]
  }

  const loadProfileLayer = () => {
    const pageDir = path.join(agentsRoot, '.page')
    const yamlPath = path.join(pageDir, 'profile.yaml')
    const ymlPath = path.join(pageDir, 'profile.yml')
    const jsonPath = path.join(pageDir, 'profile.json')
    const envPath = path.join(pageDir, 'profile.env')

    let data = {}
    let source = null

    const yamlLoaded =
      readYamlFile({ fs, filePath: yamlPath }) ||
      readYamlFile({ fs, filePath: ymlPath })
    if (yamlLoaded) {
      data = { ...yamlLoaded.data }
      source = yamlLoaded.displayPath
    } else if (fs.existsSync && fs.existsSync(jsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
        if (parsed.defaultModel) data.model = parsed.defaultModel
        if (parsed.defaultThinking) data.thinking = parsed.defaultThinking
        if (parsed.template) data.template = parsed.template
        if (parsed.templatesDir) data.templatesDir = parsed.templatesDir
        source = resolveDisplayPath(jsonPath, fs)
      } catch {}
    }

    if (fs.existsSync && fs.existsSync(envPath)) {
      const envMap = parseEnv(fs.readFileSync(envPath, 'utf8'))
      if (Object.keys(envMap).length) {
        data.env = { ...envMap, ...(data.env || {}) }
        source = source || resolveDisplayPath(envPath, fs)
      }
    }

    return { data, source }
  }

  const resolveAgentSettings = (agentName, flags = {}) => {
    const sys = systemConfig.load()
    const profileLayer = loadProfileLayer()
    const agentLoaded = agentName ? agentConfig.loadWithSource(agentName) : null
    const agentData = agentLoaded?.data || {}
    const cliData = normalizeCliFlags(flags)

    const searchDirs = getTemplateSearchDirs()
    const templateRef =
      cliData.template ||
      agentData.template ||
      profileLayer.data.template ||
      (findTemplateFile({ fs, homeDir, templateRef: 'base', searchDirs })
        ? 'base'
        : null)

    const templateChain = templateRef
      ? loadTemplateChain({ fs, homeDir, templateRef, searchDirs })
      : []

    const canonicalId =
      agentLoaded?.id || (agentName ? toSlug(agentName) || agentName : null)
    const resolved = {
      name: agentLoaded?.name || agentName || null,
      description: null,
      discoverable: true,
      enabled: true,
      idleTimeout: DEFAULT_IDLE_TIMEOUT,
      template: templateRef || null,
      model: sys.defaultModel,
      thinking: sys.defaultThinking,
      home: canonicalId ? path.join(agentsRoot, canonicalId) : null,
      context: null,
      cwd: null,
      groups: [],
      resources: [],
      prompts: [],
      promptFiles: [],
      skills: [],
      extensions: [],
      contextRoots: [],
      instructions: [],
      peers: [],
      env: { ...(sys.defaultEnv || {}) },
      compaction: {
        thresholdTokens: 225000,
        maxContextTokens: null,
        thresholdPercent: 80,
        explicitMode: 'tokens',
        preserve: [],
      },
    }

    const provenance = {}
    const record = (key, entry) => {
      if (!provenance[key]) provenance[key] = []
      provenance[key].push(entry)
    }

    for (const key of SCALAR_FIELDS) {
      if (resolved[key] !== null && resolved[key] !== undefined) {
        record(key, {
          layer: 'defaults',
          source: 'built-in defaults',
          action: 'set',
          value: resolved[key],
        })
      }
    }
    for (const key of COMPACTION_SCALARS) {
      if (resolved.compaction[key] !== null) {
        record(`compaction.${key}`, {
          layer: 'defaults',
          source: 'built-in defaults',
          action: 'set',
          value: resolved.compaction[key],
        })
      }
    }
    for (const [k, v] of Object.entries(resolved.env)) {
      record(`env.${k}`, {
        layer: 'defaults',
        source: 'system defaultEnv',
        action: 'set',
        value: v,
      })
    }

    let explicitTokensLayer = -1
    let explicitPercentLayer = -1

    // Collect effective groups across templates -> profile -> agent -> cli
    let collectedGroups = []
    for (const t of templateChain) {
      if (t.data?.groups !== undefined) {
        collectedGroups = mergeList(collectedGroups, t.data.groups).values
      }
    }
    if (profileLayer.data?.groups !== undefined) {
      collectedGroups = mergeList(
        collectedGroups,
        profileLayer.data.groups,
      ).values
    }
    if (agentData?.groups !== undefined) {
      collectedGroups = mergeList(collectedGroups, agentData.groups).values
    }
    if (cliData?.groups !== undefined) {
      collectedGroups = mergeList(collectedGroups, cliData.groups).values
    }

    const groupStore = GroupStore({ fs, agentsRoot, homeDir })
    const loadedGroups = collectedGroups
      .map((gRef) => groupStore.loadGroup(gRef))
      .filter(Boolean)

    const layers = [
      ...templateChain.map((t) => ({
        layer: `template:${t.name}`,
        source: t.displayPath,
        data: t.data,
      })),
      ...(profileLayer.source || Object.keys(profileLayer.data).length
        ? [
            {
              layer: 'profile',
              source: profileLayer.source || 'profile defaults',
              data: profileLayer.data,
            },
          ]
        : []),
      ...loadedGroups.map((g) => ({
        layer: `group:${g.slug}`,
        source: g.yamlPath,
        data: g.data,
      })),
      ...(agentLoaded || Object.keys(agentData).length
        ? [
            {
              layer: 'agent',
              source: agentLoaded?.displayPath || 'agent config',
              data: agentData,
            },
          ]
        : []),
      ...(Object.keys(cliData).length
        ? [{ layer: 'cli', source: 'CLI flags', data: cliData }]
        : []),
    ]

    layers.forEach((entry, idx) => {
      const layerIndex = idx + 1
      const { layer, source, data } = entry
      if (!data || typeof data !== 'object') return

      for (const key of SCALAR_FIELDS) {
        if (data[key] !== undefined) {
          const val =
            key === 'home' || key === 'cwd'
              ? expandHome(String(data[key]), homeDir)
              : key === 'discoverable'
                ? normalizeBool(data[key], true)
                : data[key]
          const action =
            resolved[key] !== null && resolved[key] !== undefined
              ? 'override'
              : 'set'
          resolved[key] = val
          record(key, { layer, source, action, value: val })
        }
      }

      for (const field of LIST_FIELDS) {
        if (data[field] !== undefined) {
          const incoming =
            field === 'contextRoots'
              ? (Array.isArray(data[field]) ? data[field] : [data[field]]).map(
                  (item) => {
                    const str = String(item)
                    return str.startsWith('!')
                      ? `!${expandHome(str.slice(1), homeDir)}`
                      : expandHome(str, homeDir)
                  },
                )
              : data[field]
          const merged = mergeList(resolved[field], incoming)
          resolved[field] = merged.values
          for (const ch of merged.changes) {
            record(field, { layer, source, action: ch.action, value: ch.value })
          }
        }
      }

      if (data.env && typeof data.env === 'object') {
        const mergedEnv = mergeEnv(resolved.env, data.env)
        resolved.env = mergedEnv.values
        for (const [k, ch] of Object.entries(mergedEnv.changes)) {
          record(`env.${k}`, {
            layer,
            source,
            action: ch.action,
            value: ch.value,
          })
        }
      }

      if (data.compaction && typeof data.compaction === 'object') {
        for (const key of COMPACTION_SCALARS) {
          if (data.compaction[key] !== undefined) {
            const val =
              data.compaction[key] === null
                ? null
                : Number(data.compaction[key])
            const action =
              resolved.compaction[key] !== null ? 'override' : 'set'
            resolved.compaction[key] = val
            record(`compaction.${key}`, { layer, source, action, value: val })
            if (key === 'thresholdTokens' && val !== null) {
              explicitTokensLayer = layerIndex
            }
            if (key === 'thresholdPercent' && val !== null) {
              explicitPercentLayer = layerIndex
            }
          }
        }
        if (data.compaction.preserve !== undefined) {
          const mergedPreserve = mergeList(
            resolved.compaction.preserve,
            data.compaction.preserve,
          )
          resolved.compaction.preserve = mergedPreserve.values
          for (const ch of mergedPreserve.changes) {
            record('compaction.preserve', {
              layer,
              source,
              action: ch.action,
              value: ch.value,
            })
          }
        }
      }
    })

    if (explicitPercentLayer > explicitTokensLayer) {
      resolved.compaction.explicitMode = 'percent'
    }

    const promptFileSet = new Set()
    const resolvedPromptFiles = []
    for (const g of loadedGroups) {
      for (const pf of groupStore.resolvePromptFiles(g)) {
        if (!promptFileSet.has(pf)) {
          promptFileSet.add(pf)
          resolvedPromptFiles.push(pf)
        }
      }
    }
    if (resolved.home && Array.isArray(agentData.prompts)) {
      for (const p of agentData.prompts) {
        const expanded = expandHome(String(p), homeDir)
        const abs = path.isAbsolute(expanded)
          ? path.resolve(expanded)
          : path.resolve(resolved.home, expanded)
        if (!promptFileSet.has(abs)) {
          promptFileSet.add(abs)
          resolvedPromptFiles.push(abs)
        }
      }
    }
    resolved.promptFiles = resolvedPromptFiles

    if (resolved.home) {
      const homeExcluded = (agentData.contextRoots || []).some(
        (r) => r === '!home' || r === `!${resolved.home}`,
      )
      if (!homeExcluded && !resolved.contextRoots.includes(resolved.home)) {
        resolved.contextRoots = [resolved.home, ...resolved.contextRoots]
        record('contextRoots', {
          layer: 'derived',
          source: 'agent home',
          action: 'add',
          value: resolved.home,
        })
      }
    }

    resolved.discoverable = normalizeBool(resolved.discoverable, true)
    resolved.enabled = normalizeBool(resolved.enabled, true)
    resolved.idleTimeout =
      resolved.idleTimeout === false || resolved.idleTimeout === 0
        ? 'off'
        : resolved.idleTimeout || DEFAULT_IDLE_TIMEOUT
    resolved.idleTimeoutMs = parseIdleTimeoutMs(resolved.idleTimeout)

    return {
      resolved,
      provenance,
      templateChain: templateChain.map((t) => ({
        name: t.name,
        filePath: t.filePath,
        displayPath: t.displayPath,
      })),
    }
  }

  const resolveSkillPath = (skillRef, agentHome) => {
    const ref = String(skillRef || '').trim()
    if (!ref) return null
    if (isExplicitPath(ref)) {
      const p = path.resolve(expandHome(ref, homeDir))
      return fs.existsSync && fs.existsSync(p) ? p : null
    }
    const candidates = [
      agentHome ? path.join(agentHome, '.agents', 'skills', ref) : null,
      path.join(agentsRoot, '.agents', 'skills', ref),
      path.join(homeDir, '.agents', 'skills', ref),
      path.join(homeDir, '.pi', 'agent', 'skills', ref),
      path.join(repoRoot, 'skills', ref),
      path.join(repoRoot, '.agents', 'skills', ref),
    ].filter(Boolean)
    return candidates.find((c) => fs.existsSync && fs.existsSync(c)) || null
  }

  const resolveExtensionPath = (extRef, agentHome) => {
    const ref = String(extRef || '').trim()
    if (!ref) return null
    if (isExplicitPath(ref)) {
      const p = path.resolve(expandHome(ref, homeDir))
      return fs.existsSync && fs.existsSync(p) ? p : null
    }
    const bases = [
      agentHome ? path.join(agentHome, '.pi', 'extensions') : null,
      agentHome ? path.join(agentHome, '.page', 'extensions') : null,
      path.join(agentsRoot, '.page', 'extensions'),
      path.join(homeDir, '.config', 'page', 'extensions'),
      path.join(repoRoot, 'pi', 'extensions'),
    ].filter(Boolean)
    for (const dir of bases) {
      const direct = path.join(dir, ref)
      if (fs.existsSync && fs.existsSync(direct)) return direct
      if (!/\.(ts|js|mjs|cjs)$/i.test(ref)) {
        for (const ext of ['.ts', '.js']) {
          const withExt = path.join(dir, `${ref}${ext}`)
          if (fs.existsSync && fs.existsSync(withExt)) return withExt
        }
      }
    }
    return null
  }

  return {
    getTemplateSearchDirs,
    resolveAgentSettings,
    resolveSkillPath,
    resolveExtensionPath,
  }
}

module.exports = {
  SettingsResolver,
  normalizeCliFlags,
}
