const handleProfilesCollection = ({
  verb,
  args,
  flags,
  loader,
  stdout,
  stderr,
}) => {
  if (verb === 'list') {
    const list = loader.profile.listProfiles()
    const active = loader.profile.resolveActiveProfileName(flags)
    if (flags.json) {
      stdout(
        JSON.stringify(
          {
            active,
            profiles: list.map((p) => ({
              ...p,
              active: (p.slug || p.name) === active,
            })),
          },
          null,
          2,
        ),
      )
      return 0
    }
    if (!list.length) {
      stdout('No profiles registered.')
      return 0
    }
    stdout(
      list
        .map((p) => {
          const slug = p.slug || p.name
          const label = p.name && p.name !== slug ? `${slug} (${p.name})` : slug
          return `${slug === active ? '* ' : '  '}${label} -> ${p.path}`
        })
        .join('\n'),
    )
    return 0
  }

  if (verb === 'add') {
    const [name, targetPath] = args
    if (!name || !targetPath) {
      stderr('Usage: page profiles add <name> <path> [--json]')
      return 1
    }
    try {
      const profile = loader.profile.addProfile(name, targetPath)
      if (flags.json) {
        stdout(JSON.stringify(profile, null, 2))
        return 0
      }
      stdout(
        `Added profile '${profile.slug || profile.name}' at ${profile.path}`,
      )
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  stderr('Usage: page profiles <list|add> ...')
  return 1
}

const handleProfileEntity = ({
  profileRef,
  verb,
  args,
  flags,
  loader,
  stdout,
  stderr,
}) => {
  if (verb === 'get') {
    const p = loader.profile.getProfile(profileRef)
    if (!p) {
      stderr(`Profile '${profileRef}' not found.`)
      return 1
    }
    const active = loader.profile.resolveActiveProfileName(flags)
    const settings = loader.loadProfileSettings
      ? loader.loadProfileSettings(profileRef)?.data || {}
      : {}
    const payload = {
      ...p,
      active: (p.slug || p.name) === active,
      settings,
    }
    if (flags.json) {
      stdout(JSON.stringify(payload, null, 2))
      return 0
    }
    const lines = [
      `Profile: ${payload.slug} (${payload.name})`,
      `Active: ${payload.active ? 'yes' : 'no'}`,
      `Path: ${payload.path}`,
      `Settings: ${Object.keys(settings).length ? JSON.stringify(settings) : '(defaults)'}`,
    ]
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'use') {
    try {
      const slug = loader.profile.useProfile(profileRef)
      if (flags.json) {
        stdout(JSON.stringify({ ok: true, active: slug }, null, 2))
        return 0
      }
      stdout(`Switched active profile to '${slug}'`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'set') {
    if (!args.length) {
      stderr(`Usage: page profiles.${profileRef} set <yaml> [--json]`)
      return 1
    }
    try {
      const res = loader.mergeProfileSettings(profileRef, args)
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(`Updated profile '${res.profile}' (${res.filePath})`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'unset') {
    if (!args.length) {
      stderr(`Usage: page profiles.${profileRef} unset <key...> [--json]`)
      return 1
    }
    try {
      const res = loader.unsetProfileSettings(profileRef, args)
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(
        `Unset [${res.removed.join(', ') || 'none'}] on profile '${res.profile}' (${res.filePath})`,
      )
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'remove') {
    const removed = loader.profile.removeProfile(profileRef)
    if (!removed) {
      stderr(`Profile '${profileRef}' not found.`)
      return 1
    }
    if (flags.json) {
      stdout(JSON.stringify({ ok: true, removed: profileRef }, null, 2))
      return 0
    }
    stdout(`Removed profile '${profileRef}'`)
    return 0
  }

  stderr(`Usage: page profiles.<slug> <get|use|set|unset|remove> ...`)
  return 1
}

module.exports = {
  handleProfilesCollection,
  handleProfileEntity,
}
