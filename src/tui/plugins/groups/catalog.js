const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { scanSkillDir } = require('../../../cli/skillsScan')

const THINKING_LEVELS = ['(inherit)', 'off', 'minimal', 'low', 'medium', 'high']

const discoverAvailableSkills = ({
  loader,
  homeDir = os.homedir(),
  repoRoot,
  fs = defaultFs,
} = {}) => {
  const agentsRoot = loader?.agentsRoot
  const dirs = [
    agentsRoot ? path.join(agentsRoot, '.agents', 'skills') : null,
    path.join(homeDir, '.agents', 'skills'),
    path.join(homeDir, '.pi', 'agent', 'skills'),
    repoRoot ? path.join(repoRoot, 'skills') : null,
    repoRoot ? path.join(repoRoot, '.agents', 'skills') : null,
  ].filter(Boolean)

  const byName = new Map()
  for (const dir of [...new Set(dirs)]) {
    for (const sk of scanSkillDir(dir, fs)) {
      if (!byName.has(sk.name)) byName.set(sk.name, sk)
    }
  }
  return Array.from(byName.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
}

const buildGroupEditorItems = ({
  store,
  group,
  loader,
  runtime,
  homeDir,
  repoRoot,
  fs = defaultFs,
} = {}) => {
  if (!group) return []
  const d = group.data || {}
  const templates = [
    '(none)',
    ...(runtime?.listAvailableTemplates?.() || []).filter(Boolean),
  ]
  const comp =
    d.compaction && typeof d.compaction === 'object' ? d.compaction : {}

  const items = [
    {
      id: 'field:name',
      section: 'Basics & Runtime',
      kind: 'text',
      key: 'name',
      label: 'Name',
      value: d.name ?? group.slug,
      placeholder: group.slug,
    },
    {
      id: 'field:description',
      section: 'Basics & Runtime',
      kind: 'text',
      key: 'description',
      label: 'Description',
      value: d.description || '',
      placeholder: '(optional group description)',
    },
    {
      id: 'field:cwd',
      section: 'Basics & Runtime',
      kind: 'text',
      key: 'cwd',
      label: 'Working Dir',
      value: d.cwd || '',
      placeholder: '(inherit agent home)',
    },
    {
      id: 'field:template',
      section: 'Basics & Runtime',
      kind: 'cycle',
      key: 'template',
      label: 'Template',
      value: d.template || '(none)',
      options: templates,
    },
    {
      id: 'field:model',
      section: 'Basics & Runtime',
      kind: 'model',
      key: 'model',
      label: 'Model',
      value: d.model || '(inherit)',
      rawValue: d.model || '',
    },
    {
      id: 'field:thinking',
      section: 'Basics & Runtime',
      kind: 'cycle',
      key: 'thinking',
      label: 'Thinking',
      value: d.thinking || '(inherit)',
      options: THINKING_LEVELS,
    },
    {
      id: 'field:compaction.thresholdTokens',
      section: 'Basics & Runtime',
      kind: 'number',
      key: 'compaction.thresholdTokens',
      label: 'Compact Tokens',
      value: comp.thresholdTokens ? String(comp.thresholdTokens) : '',
      placeholder: '(inherit)',
    },
    {
      id: 'field:compaction.thresholdPercent',
      section: 'Basics & Runtime',
      kind: 'number',
      key: 'compaction.thresholdPercent',
      label: 'Compact %',
      value: comp.thresholdPercent ? String(comp.thresholdPercent) : '',
      placeholder: '(inherit)',
    },
    {
      id: 'field:discoverable',
      section: 'Discovery & Peers',
      kind: 'cycle',
      key: 'discoverable',
      label: 'Discoverable',
      value:
        d.discoverable === undefined ? '(inherit)' : String(d.discoverable),
      options: ['(inherit)', 'true', 'false'],
    },
    {
      id: 'field:peers',
      section: 'Discovery & Peers',
      kind: 'list',
      key: 'peers',
      label: 'Peers',
      value: Array.isArray(d.peers) ? d.peers.join(', ') : d.peers || '',
      placeholder: '(*, groups, none, or agent slugs)',
    },
    {
      id: 'field:enabled',
      section: 'Discovery & Peers',
      kind: 'cycle',
      key: 'enabled',
      label: 'Enabled',
      value: d.enabled === undefined ? '(inherit)' : String(d.enabled),
      options: ['(inherit)', 'true', 'false'],
    },
    {
      id: 'field:idleTimeout',
      section: 'Discovery & Peers',
      kind: 'text',
      key: 'idleTimeout',
      label: 'Idle Timeout',
      value: d.idleTimeout !== undefined ? String(d.idleTimeout) : '',
      placeholder: '10m (or off)',
    },
  ]

  const resources = store ? store.loadResources() : {}
  const rawRes = store ? store.loadRawResources() : {}
  const selectedRes = new Set(
    Array.isArray(d.resources) ? d.resources.map(String) : [],
  )
  const allResNames = [
    ...new Set([...Object.keys(resources), ...selectedRes]),
  ].sort()
  for (const name of allResNames) {
    const resolvedPath = resources[name] || ''
    items.push({
      id: `resource:${name}`,
      section: 'Resources',
      kind: 'resourceToggle',
      name,
      checked: selectedRes.has(name),
      rawPath: rawRes[name] || resolvedPath,
      resolvedPath,
      exists: resolvedPath ? Boolean(fs.existsSync?.(resolvedPath)) : false,
    })
  }
  items.push({
    id: 'action:addResource',
    section: 'Resources',
    kind: 'addResource',
    label: '+ Register Resource',
  })

  const selectedSkills = new Set(
    Array.isArray(d.skills) ? d.skills.map(String) : [],
  )
  const discovered = discoverAvailableSkills({ loader, homeDir, repoRoot, fs })
  const skillMap = new Map(discovered.map((s) => [s.name, s]))
  for (const name of selectedSkills) {
    if (!skillMap.has(name)) {
      skillMap.set(name, { name, description: '(custom / path)' })
    }
  }
  for (const name of Array.from(skillMap.keys()).sort()) {
    const meta = skillMap.get(name)
    items.push({
      id: `skill:${name}`,
      section: 'Skills',
      kind: 'skillToggle',
      name,
      checked: selectedSkills.has(name),
      description: meta?.description || '',
    })
  }

  const promptList = Array.isArray(d.prompts)
    ? d.prompts.map(String)
    : d.prompts
      ? [String(d.prompts)]
      : []
  for (const pName of promptList) {
    const resolved = path.isAbsolute(pName)
      ? pName
      : path.resolve(group.dir, pName)
    items.push({
      id: `prompt:${pName}`,
      section: 'Prompts',
      kind: 'promptFile',
      name: pName,
      resolvedPath: resolved,
      exists: Boolean(fs.existsSync?.(resolved)),
    })
  }
  items.push({
    id: 'action:addPrompt',
    section: 'Prompts',
    kind: 'addPrompt',
    label: '+ Add Prompt File',
  })

  const agentEntries = loader?.agent?.listEntries?.() || []
  for (const entry of agentEntries) {
    const agData = loader.agent?.load?.(entry.slug) || {}
    const agGroups = new Set(
      (Array.isArray(agData.groups) ? agData.groups : []).map((g) =>
        String(g).toLowerCase(),
      ),
    )
    items.push({
      id: `agent:${entry.slug}`,
      section: 'Member Agents',
      kind: 'agentToggle',
      slug: entry.slug,
      name: entry.name || entry.slug,
      checked: agGroups.has(group.slug),
    })
  }

  const envObj = d.env && typeof d.env === 'object' ? d.env : {}
  for (const key of Object.keys(envObj).sort()) {
    items.push({
      id: `env:${key}`,
      section: 'Environment Variables',
      kind: 'envVar',
      key,
      rawValue: envObj[key],
    })
  }
  items.push({
    id: 'action:addEnv',
    section: 'Environment Variables',
    kind: 'addEnv',
    label: '+ Add Env Var',
  })

  return items
}

module.exports = {
  THINKING_LEVELS,
  discoverAvailableSkills,
  buildGroupEditorItems,
}
