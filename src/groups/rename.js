const defaultFs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const { toSlug } = require('../slug')

const replaceSlugInList = (rawList, oldSlug, newSlug) => {
  if (!Array.isArray(rawList)) return { changed: false, values: rawList }
  let changed = false
  const out = []
  const seen = new Set()
  for (const item of rawList) {
    const str = String(item)
    const itemSlug = toSlug(str)
    const nextVal = itemSlug === oldSlug ? newSlug : str
    if (nextVal !== str) changed = true
    const dedupKey = toSlug(nextVal) || nextVal
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey)
      out.push(nextVal)
    }
  }
  return { changed, values: out }
}

const rewriteTemplateGroupRefs = ({
  fs = defaultFs,
  agentsRoot,
  oldSlug,
  newSlug,
}) => {
  const updatedTemplates = []
  if (!agentsRoot) return updatedTemplates
  const tplDir = path.join(agentsRoot, '.page', 'templates')
  if (!fs.existsSync?.(tplDir) || !fs.readdirSync) return updatedTemplates

  for (const entry of fs.readdirSync(tplDir, { withFileTypes: true })) {
    if (!entry.isFile?.() || !/\.(ya?ml)$/i.test(entry.name)) continue
    const filePath = path.join(tplDir, entry.name)
    let parsed
    try {
      parsed = YAML.parse(fs.readFileSync(filePath, 'utf8'))
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue
    const { changed, values } = replaceSlugInList(
      parsed.groups,
      oldSlug,
      newSlug,
    )
    if (!changed) continue
    fs.writeFileSync(filePath, YAML.stringify({ ...parsed, groups: values }))
    updatedTemplates.push(filePath)
  }
  return updatedTemplates
}

const GroupRenamer =
  ({
    fs = defaultFs,
    groupStore,
    agent,
    agentsRoot,
    activeProfile,
    mergeAgentSettings,
    mergeProfileSettings,
    loadProfileSettings,
    syncAgentLinks,
  } = {}) =>
  (oldRef, newRawName) => {
    const oldSlug = toSlug(oldRef)
    if (!oldSlug) throw new Error('Group slug is required.')

    const newName = String(newRawName || '').trim()
    const newSlug = toSlug(newName)
    if (!newName || !newSlug) throw new Error('Group name is required.')

    const loaded = groupStore?.loadGroup?.(oldSlug)
    if (!loaded) throw new Error(`Group '${oldRef}' not found.`)

    const expectedDir = path.resolve(path.join(groupStore.primaryDir, oldSlug))
    if (path.resolve(loaded.dir) !== expectedDir) {
      throw new Error(
        `Group '${oldSlug}' is defined outside the active profile (${loaded.dir}) and cannot be renamed here.`,
      )
    }

    const nextData = { ...(loaded.data || {}), name: newName }
    if (newSlug === oldSlug) {
      const saved = groupStore.saveGroup(oldSlug, nextData)
      return {
        ...saved,
        oldSlug,
        renamed: false,
        updatedAgents: [],
        updatedProfile: false,
        updatedTemplates: [],
      }
    }

    const nextDir = path.join(groupStore.primaryDir, newSlug)
    if (fs.existsSync?.(nextDir)) {
      throw new Error(`Group '${newSlug}' already exists.`)
    }

    fs.renameSync(loaded.dir, nextDir)
    const saved = groupStore.saveGroup(newSlug, nextData)

    const updatedAgents = []
    for (const entry of agent?.listEntries?.() || []) {
      const agData = agent.load?.(entry.slug) || {}
      const { changed, values } = replaceSlugInList(
        agData.groups,
        oldSlug,
        newSlug,
      )
      if (changed) {
        mergeAgentSettings?.(entry.slug, { groups: values })
        updatedAgents.push(entry.slug)
      }
    }

    let updatedProfile = false
    if (activeProfile && loadProfileSettings && mergeProfileSettings) {
      const prof = loadProfileSettings(activeProfile.name)
      const { changed, values } = replaceSlugInList(
        prof?.data?.groups,
        oldSlug,
        newSlug,
      )
      if (changed) {
        mergeProfileSettings(activeProfile.name, { groups: values })
        updatedProfile = true
      }
    }

    const updatedTemplates = rewriteTemplateGroupRefs({
      fs,
      agentsRoot,
      oldSlug,
      newSlug,
    })

    for (const entry of agent?.listEntries?.() || []) {
      syncAgentLinks?.(entry.slug)
    }

    return {
      ...saved,
      oldSlug,
      renamed: true,
      updatedAgents,
      updatedProfile,
      updatedTemplates,
    }
  }

module.exports = {
  replaceSlugInList,
  GroupRenamer,
}
