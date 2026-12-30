const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')

const listSubdirs = (dir, fs = defaultFs) => {
  if (!dir || !fs.existsSync || !fs.existsSync(dir)) return []
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .map((entry) => (typeof entry === 'string' ? entry : entry.name))
      .filter((name) => {
        try {
          return fs.statSync(path.join(dir, name)).isDirectory()
        } catch {
          return false
        }
      })
      .sort()
  } catch {
    return []
  }
}

const normalizeEmit = (raw, skill) => {
  if (!raw?.type) return null
  return {
    type: String(raw.type),
    skill,
    summary: raw.summary ? String(raw.summary) : '',
    daemonTransform: raw.daemonTransform
      ? {
          plugin: String(raw.daemonTransform.plugin || 'plugin'),
          outputs: Array.isArray(raw.daemonTransform.outputs)
            ? raw.daemonTransform.outputs.map(String)
            : [],
        }
      : null,
    fields: Array.isArray(raw.fields)
      ? raw.fields
          .filter((f) => f?.name)
          .map((f) => ({
            name: String(f.name),
            description: f.description ? String(f.description) : '',
          }))
      : [],
  }
}

const normalizeHandler = (raw, skill, skillDir) => {
  if (!raw?.id || !raw?.script) return null
  const id = String(raw.id)
  const absScript = path.resolve(skillDir, String(raw.script))
  return {
    id,
    qualifiedId: `skill:${skill}:${id}`,
    skill,
    name: raw.name ? String(raw.name) : `${skill}:${id}`,
    description: raw.description ? String(raw.description) : '',
    script: String(raw.script),
    absScript,
    params: Array.isArray(raw.params)
      ? raw.params
          .filter((p) => p?.key)
          .map((p) => ({
            key: String(p.key),
            label: p.label ? String(p.label) : String(p.key),
            type: p.type ? String(p.type) : 'string',
            default: p.default !== undefined ? String(p.default) : '',
            placeholder: p.placeholder ? String(p.placeholder) : '',
            options: Array.isArray(p.options) ? p.options.map(String) : [],
          }))
      : [],
  }
}

const normalizePreset = (raw, skill) => {
  if (!raw?.id || !Array.isArray(raw.rules)) return null
  return {
    id: String(raw.id),
    qualifiedId: `${skill}:${raw.id}`,
    skill,
    name: raw.name ? String(raw.name) : String(raw.id),
    description: raw.description ? String(raw.description) : '',
    inputs: Array.isArray(raw.inputs)
      ? raw.inputs
          .filter((i) => i?.key)
          .map((i) => ({
            key: String(i.key),
            label: i.label ? String(i.label) : String(i.key),
            type: i.type ? String(i.type) : 'string',
            default: i.default !== undefined ? String(i.default) : '',
            placeholder: i.placeholder ? String(i.placeholder) : '',
          }))
      : [],
    rules: raw.rules,
  }
}

const discoverSkillManifests = ({
  profileRoot = null,
  homeDir = os.homedir(),
  repoRoot = path.resolve(__dirname, '../../..'),
  fs = defaultFs,
} = {}) => {
  const searchDirs = [
    profileRoot ? path.join(profileRoot, '.agents', 'skills') : null,
    homeDir ? path.join(homeDir, '.agents', 'skills') : null,
    repoRoot ? path.join(repoRoot, 'skills') : null,
  ].filter(Boolean)

  const seen = new Map()
  for (const dir of searchDirs) {
    for (const skillName of listSubdirs(dir, fs)) {
      if (seen.has(skillName)) continue
      const skillDir = path.join(dir, skillName)
      const manifestPath = path.join(skillDir, 'events.yaml')
      if (!fs.existsSync(manifestPath)) continue
      try {
        const parsed = YAML.parse(fs.readFileSync(manifestPath, 'utf8')) || {}
        const skill = parsed.skill ? String(parsed.skill) : skillName
        seen.set(skillName, {
          skill,
          name: parsed.name ? String(parsed.name) : skill,
          skillDir,
          manifestPath,
          emits: (Array.isArray(parsed.emits) ? parsed.emits : [])
            .map((e) => normalizeEmit(e, skill))
            .filter(Boolean),
          handlers: (Array.isArray(parsed.handlers) ? parsed.handlers : [])
            .map((h) => normalizeHandler(h, skill, skillDir))
            .filter(Boolean),
          presets: (Array.isArray(parsed.presets) ? parsed.presets : [])
            .map((p) => normalizePreset(p, skill))
            .filter(Boolean),
        })
      } catch {}
    }
  }
  return Array.from(seen.values())
}

const listKnownEvents = (manifests = [], extraEvents = []) => {
  const map = new Map()
  for (const m of manifests) {
    for (const e of m.emits || []) {
      if (!map.has(e.type)) map.set(e.type, e)
    }
  }
  for (const ev of extraEvents || []) {
    const type = typeof ev === 'string' ? ev : ev?.type
    if (!type || map.has(type)) continue
    const fields =
      ev?.payload && typeof ev.payload === 'object'
        ? Object.keys(ev.payload).map((name) => ({ name, description: '' }))
        : []
    map.set(type, {
      type,
      skill: 'live',
      summary: 'Observed on event stream',
      daemonTransform: null,
      fields,
    })
  }
  return Array.from(map.values())
}

const describeHookTarget = (hook = {}) => {
  const mode = hook.params?.mode || hook.mode || 'follow'
  const agent = hook.params?.agent || hook.agent || hook.follow
  if (hook.handler === 'agent' || agent) {
    const ctx = hook.params?.context || hook.context
    return `${mode} -> agent:${agent}${ctx ? ` (${ctx})` : ''}`
  }
  if (hook.handler && String(hook.handler).startsWith('skill:')) {
    return String(hook.handler)
  }
  if (hook.handler === 'exec' || hook.exec) {
    return `exec: ${hook.params?.command || hook.exec}`
  }
  if (hook.handler === 'forward' || hook.forward) {
    return `forward -> ${hook.params?.endpoint || hook.forward}`
  }
  return 'jsonl'
}

const hookMatchesType = (hookType, eventType) => {
  if (!hookType || hookType === '*') return true
  if (hookType === eventType) return true
  if (hookType.includes('*')) {
    const escaped = hookType
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
    return new RegExp(`^${escaped}$`).test(eventType)
  }
  return false
}

const buildFlowGraph = ({ manifests = [], hooks = [] } = {}) => {
  const known = listKnownEvents(manifests)
  const nodes = []
  const coveredHookIds = new Set()

  const hooksFor = (eventType) => {
    const matched = hooks.filter((h) => hookMatchesType(h.type, eventType))
    for (const h of matched) coveredHookIds.add(h.id)
    return matched
  }

  const transformedOutputs = new Set()
  for (const e of known) {
    if (e.daemonTransform?.outputs) {
      for (const out of e.daemonTransform.outputs) transformedOutputs.add(out)
    }
  }

  for (const e of known) {
    if (transformedOutputs.has(e.type) && !e.daemonTransform) continue
    if (e.daemonTransform) {
      nodes.push({
        type: e.type,
        skill: e.skill,
        plugin: e.daemonTransform.plugin,
        outputs: e.daemonTransform.outputs.map((outType) => ({
          type: outType,
          hooks: hooksFor(outType),
        })),
        hooks: hooksFor(e.type),
      })
    } else {
      nodes.push({
        type: e.type,
        skill: e.skill,
        plugin: null,
        outputs: [],
        hooks: hooksFor(e.type),
      })
    }
  }

  for (const h of hooks) {
    if (coveredHookIds.has(h.id)) continue
    nodes.push({
      type: h.type || '*',
      skill: 'custom',
      plugin: null,
      outputs: [],
      hooks: [h],
    })
  }

  return nodes
}

module.exports = {
  discoverSkillManifests,
  listKnownEvents,
  describeHookTarget,
  buildFlowGraph,
}
