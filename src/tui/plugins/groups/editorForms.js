const path = require('node:path')
const defaultFs = require('node:fs')
const { parseFieldState, serializeFieldState } = require('./envField')

const GroupEditorMutations = ({
  getStore,
  loader,
  syncAll,
  host,
  fs = defaultFs,
} = {}) => {
  const savePatch = async (slug, mutator, toastMsg) => {
    const store = getStore()
    const loaded = store?.loadGroup?.(slug)
    if (!loaded) return
    const next = structuredClone(loaded.data || {})
    mutator(next, loaded)
    store.saveGroup(slug, next)
    await syncAll()
    if (toastMsg) host.notify?.(toastMsg, 'ok')
    host.redraw?.()
  }

  const setScalar = async (slug, key, rawValue, { kind = 'text' } = {}) => {
    const trimmed = String(rawValue ?? '').trim()
    if (key === 'name') {
      if (!trimmed) throw new Error('Group name is required.')
      if (loader?.renameGroup) {
        const res = loader.renameGroup(slug, trimmed)
        await syncAll()
        host.notify?.(
          res.renamed
            ? `Renamed group '${res.oldSlug}' -> '${res.slug}'`
            : `Updated name on '${res.slug}'`,
          'ok',
        )
        host.redraw?.()
        return res
      }
    }
    await savePatch(
      slug,
      (next) => {
        if (key.startsWith('compaction.')) {
          const sub = key.split('.')[1]
          const comp =
            next.compaction && typeof next.compaction === 'object'
              ? { ...next.compaction }
              : {}
          if (!trimmed) {
            delete comp[sub]
          } else if (kind === 'number') {
            const num = Number(trimmed)
            if (!Number.isFinite(num) || num <= 0) {
              throw new Error(`Invalid positive number for ${sub}`)
            }
            comp[sub] = num
          } else {
            comp[sub] = trimmed
          }
          if (Object.keys(comp).length) next.compaction = comp
          else delete next.compaction
          return
        }
        if (!trimmed || trimmed === '(none)' || trimmed === '(inherit)') {
          delete next[key]
        } else if (key === 'discoverable' || key === 'enabled') {
          next[key] = trimmed === 'false' ? false : true
        } else if (kind === 'list') {
          const items = trimmed
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
          if (items.length) next[key] = items
          else delete next[key]
        } else {
          next[key] = trimmed
        }
      },
      `Updated ${key} on '${slug}'`,
    )
    return { slug }
  }

  const toggleArrayEntry = (slug, listKey, value) =>
    savePatch(slug, (next) => {
      const cur = Array.isArray(next[listKey]) ? next[listKey].map(String) : []
      const idx = cur.indexOf(value)
      if (idx >= 0) cur.splice(idx, 1)
      else cur.push(value)
      next[listKey] = cur
    })

  const addPromptFile = (slug, rawName) => {
    const name = String(rawName || '').trim()
    if (!name) throw new Error('Prompt filename is required.')
    return savePatch(
      slug,
      (next, loaded) => {
        const cur = Array.isArray(next.prompts)
          ? next.prompts.map(String)
          : next.prompts
            ? [String(next.prompts)]
            : []
        if (!cur.includes(name)) cur.push(name)
        next.prompts = cur
        const abs = path.isAbsolute(name)
          ? name
          : path.resolve(loaded.dir, name)
        if (!fs.existsSync?.(abs)) {
          fs.mkdirSync?.(path.dirname(abs), { recursive: true })
          fs.writeFileSync?.(abs, `# ${next.name || slug}\n\n`, 'utf8')
        }
      },
      `Added prompt '${name}'`,
    )
  }

  const removePromptFile = (slug, name) =>
    savePatch(
      slug,
      (next) => {
        const cur = Array.isArray(next.prompts) ? next.prompts.map(String) : []
        next.prompts = cur.filter((p) => p !== name)
      },
      `Removed prompt '${name}' from group.yaml`,
    )

  const setEnvVar = (slug, rawKey, fieldState) => {
    const key = String(rawKey || '').trim()
    if (!key) throw new Error('Env key is required.')
    const val = serializeFieldState(fieldState, { fallback: '' })
    if (val === '') throw new Error('Env value is required.')
    return savePatch(
      slug,
      (next) => {
        const env =
          next.env && typeof next.env === 'object' ? { ...next.env } : {}
        env[key] = val
        next.env = env
      },
      `Saved env '${key}'`,
    )
  }

  const removeEnvVar = (slug, key) =>
    savePatch(
      slug,
      (next) => {
        if (!next.env || typeof next.env !== 'object') return
        const env = { ...next.env }
        delete env[key]
        if (Object.keys(env).length) next.env = env
        else delete next.env
      },
      `Removed env '${key}'`,
    )

  const toggleAgentMembership = async (groupSlug, agentSlug) => {
    const raw = loader.agent?.load?.(agentSlug) || {}
    const current = Array.isArray(raw.groups) ? [...raw.groups] : []
    const idx = current.findIndex(
      (g) => String(g).toLowerCase() === groupSlug.toLowerCase(),
    )
    if (idx >= 0) current.splice(idx, 1)
    else current.push(groupSlug)
    loader.mergeAgentSettings?.(agentSlug, {
      groups: current,
    })
    if (current.length === 0) {
      loader.unsetAgentSettings?.(agentSlug, ['groups'])
    }
    await syncAll()
    host.notify?.(
      idx >= 0
        ? `Removed '${agentSlug}' from '${groupSlug}'`
        : `Added '${agentSlug}' to '${groupSlug}'`,
      'ok',
    )
    host.redraw?.()
  }

  return {
    parseFieldState,
    setScalar,
    toggleArrayEntry,
    addPromptFile,
    removePromptFile,
    setEnvVar,
    removeEnvVar,
    toggleAgentMembership,
  }
}

module.exports = { GroupEditorMutations }
