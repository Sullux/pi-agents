const { parseInlineYaml } = require('../config/yamlPatch')
const { toSlug } = require('../slug')

const syncAllAgents = (loader) => {
  if (!loader.syncAgentLinks || !loader.agent?.listEntries) return []
  const out = []
  for (const entry of loader.agent.listEntries()) {
    const res = loader.syncAgentLinks(entry.slug)
    out.push({ agent: entry.slug, ...res })
  }
  return out
}

const handleResourcesCollection = ({
  verb,
  args,
  flags,
  loader,
  stdout,
  stderr,
}) => {
  const store = loader.groupStore
  if (!store) {
    stderr('GroupStore unavailable.')
    return 1
  }

  if (verb === 'list') {
    const raw = store.loadRawResources()
    const resolved = store.loadResources()
    if (flags.json) {
      stdout(
        JSON.stringify(
          { resourcesFile: store.resourcesFile, raw, resolved },
          null,
          2,
        ),
      )
      return 0
    }
    const keys = Object.keys(resolved).sort()
    stdout(
      keys.length
        ? keys.map((k) => `${k}\t${resolved[k]}`).join('\n')
        : 'No shared resources registered.',
    )
    return 0
  }

  if (verb === 'set' || verb === 'add') {
    const [name, targetPath] = args
    if (!name || !targetPath) {
      stderr('Usage: page resources set <name> <path> [--json]')
      return 1
    }
    try {
      const saved = store.setResource(name, targetPath)
      const synced = syncAllAgents(loader)
      if (flags.json) {
        stdout(JSON.stringify({ ok: true, ...saved, synced }, null, 2))
        return 0
      }
      stdout(`Registered resource '${saved.name}' -> ${saved.path}`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'remove' || verb === 'rm') {
    const [name] = args
    if (!name) {
      stderr('Usage: page resources remove <name> [--json]')
      return 1
    }
    const res = store.removeResource(name)
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    const synced = syncAllAgents(loader)
    if (flags.json) {
      stdout(JSON.stringify({ ...res, synced }, null, 2))
      return 0
    }
    stdout(`Removed resource '${res.name}'`)
    return 0
  }

  stderr('Usage: page resources <list|set|remove> ...')
  return 1
}

const handleGroupsCollection = ({
  verb,
  args,
  flags,
  loader,
  stdout,
  stderr,
}) => {
  const store = loader.groupStore
  if (!store) {
    stderr('GroupStore unavailable.')
    return 1
  }

  if (verb === 'list') {
    const groups = store.listGroups()
    if (flags.json) {
      stdout(JSON.stringify({ groups }, null, 2))
      return 0
    }
    stdout(
      groups.length
        ? groups
            .map(
              (g) =>
                `${g.slug}\t${g.name}\tresources=${(g.data.resources || []).join(',') || '-'}\tskills=${(g.data.skills || []).join(',') || '-'}`,
            )
            .join('\n')
        : 'No groups configured.',
    )
    return 0
  }

  if (verb === 'add' || verb === 'create') {
    const rawName = args.join(' ').trim()
    const slug = toSlug(rawName)
    if (!slug) {
      stderr('Usage: page groups add <name> [--json]')
      return 1
    }
    const saved = store.saveGroup(slug, {
      name: rawName,
      resources: [],
      prompts: [],
      skills: [],
    })
    if (flags.json) {
      stdout(JSON.stringify({ ok: true, ...saved }, null, 2))
      return 0
    }
    stdout(`Created group '${saved.slug}' (${saved.yamlPath})`)
    return 0
  }

  if (verb === 'sync') {
    const synced = syncAllAgents(loader)
    if (flags.json) {
      stdout(JSON.stringify({ ok: true, synced }, null, 2))
      return 0
    }
    stdout(`Synced links for ${synced.length} agent(s).`)
    return 0
  }

  stderr('Usage: page groups <list|add|sync> ...')
  return 1
}

const handleGroupEntity = ({
  groupRef,
  verb,
  args,
  flags,
  loader,
  stdout,
  stderr,
}) => {
  const store = loader.groupStore
  if (!store) {
    stderr('GroupStore unavailable.')
    return 1
  }
  const slug = toSlug(groupRef)

  if (verb === 'get') {
    const loaded = store.loadGroup(slug)
    if (!loaded) {
      stderr(`Group '${groupRef}' not found.`)
      return 1
    }
    const promptFiles = store.resolvePromptFiles(loaded)
    if (flags.json) {
      stdout(JSON.stringify({ ...loaded, promptFiles }, null, 2))
      return 0
    }
    stdout(
      [
        `Group: ${loaded.slug} (${loaded.data.name || loaded.slug})`,
        `File: ${loaded.yamlPath}`,
        `CWD: ${loaded.data.cwd || '(unset)'}`,
        `Resources: ${(loaded.data.resources || []).join(', ') || '(none)'}`,
        `Prompts: ${promptFiles.join(', ') || '(none)'}`,
        `Skills: ${(loaded.data.skills || []).join(', ') || '(none)'}`,
      ].join('\n'),
    )
    return 0
  }

  if (verb === 'set') {
    if (!args.length) {
      stderr(`Usage: page groups.${slug} set <yaml> [--json]`)
      return 1
    }
    try {
      const patch = parseInlineYaml(args)
      const existing = store.loadGroup(slug)?.data || {}
      const next = { ...existing, ...patch }
      const saved = store.saveGroup(slug, next)
      const synced = syncAllAgents(loader)
      if (flags.json) {
        stdout(JSON.stringify({ ok: true, ...saved, synced }, null, 2))
        return 0
      }
      stdout(`Updated group '${saved.slug}' (${saved.yamlPath})`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'remove' || verb === 'rm') {
    const res = store.removeGroup(slug)
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    const synced = syncAllAgents(loader)
    if (flags.json) {
      stdout(JSON.stringify({ ...res, synced }, null, 2))
      return 0
    }
    stdout(`Removed group '${res.slug}'`)
    return 0
  }

  stderr(`Usage: page groups.${slug} <get|set|remove> ...`)
  return 1
}

module.exports = {
  handleResourcesCollection,
  handleGroupsCollection,
  handleGroupEntity,
}
