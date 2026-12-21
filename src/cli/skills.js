const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { expandHome } = require('../config/template')
const { readSkillMetadata, scanSkillDir } = require('./skillsScan')
const { toSlug } = require('../slug')

const resolveGlobalOrProfileBase = ({
  flags,
  loader,
  homeDir = os.homedir(),
}) => {
  if (flags.g || flags.global) {
    return {
      scope: 'global',
      dir: path.join(homeDir, '.agents', 'skills'),
    }
  }
  return {
    scope: `profile:${loader.activeProfileName || 'default'}`,
    dir: path.join(loader.agentsRoot, '.agents', 'skills'),
  }
}

const symlinkSkill = ({
  src,
  destBase,
  scope,
  force = false,
  fs = defaultFs,
}) => {
  if (fs.mkdirSync) fs.mkdirSync(destBase, { recursive: true })
  const dest = path.join(destBase, src.name)
  let exists = false
  try {
    fs.lstatSync(dest)
    exists = true
  } catch {}
  if (exists) {
    if (!force) {
      return {
        ok: true,
        skipped: true,
        name: src.name,
        scope,
        dest,
        source: src.path,
      }
    }
    fs.rmSync(dest, { recursive: true, force: true })
  }
  fs.symlinkSync(src.path, dest, 'dir')
  return {
    ok: true,
    skipped: false,
    name: src.name,
    scope,
    dest,
    source: src.path,
  }
}

const removeSkillSymlink = ({
  name,
  destBase,
  scope,
  force = false,
  fs = defaultFs,
}) => {
  const dest = path.join(destBase, name)
  let stat
  try {
    stat = fs.lstatSync(dest)
  } catch {
    return {
      ok: false,
      error: `Skill '${name}' is not installed in ${scope} (${dest}).`,
    }
  }
  if (!stat.isSymbolicLink() && !force) {
    return {
      ok: false,
      error: `'${dest}' is not a symlink. Re-run with --force to remove a regular directory.`,
    }
  }
  fs.rmSync(dest, { recursive: true, force: true })
  return { ok: true, name, scope, dest }
}

const stripBodyFields = ({ frontmatter: _f, body: _b, ...rest }) => rest

const handleSkillsCollection = ({
  verb,
  args,
  flags,
  loader,
  homeDir = os.homedir(),
  repoRoot = path.resolve(__dirname, '../..'),
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  const bundledDir = path.join(repoRoot, 'skills')
  const bundled = scanSkillDir(bundledDir, fs)
  const profileDir = path.join(loader.agentsRoot, '.agents', 'skills')
  const globalDir = path.join(homeDir, '.agents', 'skills')

  if (verb === 'list') {
    const data = {
      bundled: bundled.map(stripBodyFields),
      installed: {
        global: scanSkillDir(globalDir, fs).map(stripBodyFields),
        profile: scanSkillDir(profileDir, fs).map(stripBodyFields),
      },
    }
    if (flags.json) {
      stdout(JSON.stringify(data, null, 2))
      return 0
    }
    const lines = ['Bundled Skills:']
    if (!bundled.length) lines.push('  (none)')
    else {
      for (const s of bundled) {
        lines.push(
          `  • ${s.name}${s.description ? ` — ${s.description}` : ''} (${s.path})`,
        )
      }
    }
    const printScope = (label, items) => {
      lines.push(`\nInstalled (${label}):`)
      if (!items.length) return lines.push('  (none)')
      for (const s of items) {
        lines.push(`  • ${s.name} (${s.displayPath})`)
      }
    }
    printScope('global ~/.agents/skills', data.installed.global)
    printScope(
      `profile ${loader.agentsRoot}/.agents/skills`,
      data.installed.profile,
    )
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'add') {
    const [target] = args
    const installAll = Boolean(
      flags.all || target === '--all' || target === 'all',
    )
    if (!target && !installAll) {
      stderr('Usage: page skills add <path|--all> [-g] [--force] [--json]')
      return 1
    }
    const sources = installAll
      ? bundled
      : (() => {
          const asBundled = bundled.find(
            (b) => toSlug(b.name) === toSlug(target),
          )
          if (asBundled) return [asBundled]
          const localPath = path.resolve(expandHome(target, homeDir))
          const local = readSkillMetadata(localPath, fs)
          return local ? [local] : null
        })()
    if (!sources || !sources.length) {
      stderr(`Error: Skill '${target}' not found.`)
      return 1
    }
    const { scope, dir: destBase } = resolveGlobalOrProfileBase({
      flags,
      loader,
      homeDir,
    })
    const results = sources.map((src) =>
      symlinkSkill({
        src,
        destBase,
        scope,
        force: Boolean(flags.force),
        fs,
      }),
    )
    if (flags.json) {
      stdout(JSON.stringify({ installed: results }, null, 2))
      return 0
    }
    for (const r of results) {
      stdout(
        r.skipped
          ? `Skipped '${r.name}' (${r.scope}): already exists at ${r.dest}`
          : `Installed skill '${r.name}' (${r.scope}): ${r.dest} -> ${r.source}`,
      )
    }
    return 0
  }

  stderr('Usage: page skills <list|add> ...')
  return 1
}

const handleSkillEntity = ({
  skillRef,
  verb,
  flags,
  loader,
  homeDir = os.homedir(),
  repoRoot = path.resolve(__dirname, '../..'),
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  const bundledDir = path.join(repoRoot, 'skills')
  const bundled = scanSkillDir(bundledDir, fs)
  const profileDir = path.join(loader.agentsRoot, '.agents', 'skills')
  const globalDir = path.join(homeDir, '.agents', 'skills')
  const installedGlobal = scanSkillDir(globalDir, fs)
  const installedProfile = scanSkillDir(profileDir, fs)

  const matchBySlug = (items) =>
    items.find(
      (s) => s.name === skillRef || toSlug(s.name) === toSlug(skillRef),
    )

  const bundledHit = matchBySlug(bundled)
  const profileHit = matchBySlug(installedProfile)
  const globalHit = matchBySlug(installedGlobal)
  const resolved = profileHit || globalHit || bundledHit

  if (verb === 'get') {
    if (!resolved) {
      stderr(`Skill '${skillRef}' not found.`)
      return 1
    }
    const payload = {
      name: resolved.name,
      slug: toSlug(resolved.name),
      path: resolved.displayPath || resolved.path,
      description: resolved.description,
      frontmatter: resolved.frontmatter,
      scripts: resolved.scripts,
      installed: {
        global: Boolean(globalHit),
        profile: Boolean(profileHit),
        bundled: Boolean(bundledHit),
      },
      body: resolved.body,
    }
    if (flags.json) {
      stdout(JSON.stringify(payload, null, 2))
      return 0
    }
    const lines = [
      `Skill: ${payload.name}`,
      `Description: ${payload.description || '(none)'}`,
      `Path: ${payload.path}`,
      `Scopes: bundled=${payload.installed.bundled}, profile=${payload.installed.profile}, global=${payload.installed.global}`,
      `Scripts: ${payload.scripts.length ? payload.scripts.join(', ') : '(none)'}`,
      '',
      payload.body,
    ]
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'install') {
    if (!bundledHit) {
      stderr(
        `Error: Skill '${skillRef}' not found in bundled skills (${bundled.map((b) => b.name).join(', ') || 'none'}). Use 'page skills add <path>' for local skills.`,
      )
      return 1
    }
    const { scope, dir: destBase } = resolveGlobalOrProfileBase({
      flags,
      loader,
      homeDir,
    })
    const res = symlinkSkill({
      src: bundledHit,
      destBase,
      scope,
      force: Boolean(flags.force),
      fs,
    })
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return 0
    }
    stdout(
      res.skipped
        ? `Skipped '${res.name}' (${res.scope}): already exists at ${res.dest}`
        : `Installed skill '${res.name}' (${res.scope}): ${res.dest} -> ${res.source}`,
    )
    return 0
  }

  if (verb === 'remove') {
    const { scope, dir: destBase } = resolveGlobalOrProfileBase({
      flags,
      loader,
      homeDir,
    })
    const targetName = resolved?.name || skillRef
    const res = removeSkillSymlink({
      name: targetName,
      destBase,
      scope,
      force: Boolean(flags.force),
      fs,
    })
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return 0
    }
    stdout(`Removed skill '${res.name}' (${res.scope}) from ${res.dest}`)
    return 0
  }

  stderr(`Usage: page skills.${skillRef} <get|install|remove> ...`)
  return 1
}

const handleAgentSkills = ({
  agentRef,
  verb,
  args,
  flags,
  loader,
  homeDir = os.homedir(),
  repoRoot = path.resolve(__dirname, '../..'),
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  const loaded = loader.agent.loadWithSource
    ? loader.agent.loadWithSource(agentRef)
    : null
  const agentId = loaded?.id || agentRef
  const resolved = loader.resolveAgentSettings
    ? loader.resolveAgentSettings(agentId, flags).resolved
    : { home: path.join(loader.agentsRoot, agentId), skills: [] }
  const agentHome = resolved.home || path.join(loader.agentsRoot, agentId)
  const agentSkillsDir = path.join(agentHome, '.agents', 'skills')

  if (verb === 'list') {
    const symlinks = scanSkillDir(agentSkillsDir, fs).map(stripBodyFields)
    const configSkills = resolved.skills || []
    if (flags.json) {
      stdout(
        JSON.stringify(
          { agent: toSlug(agentId), config: configSkills, symlinks },
          null,
          2,
        ),
      )
      return 0
    }
    const lines = [`Skills for '${toSlug(agentId)}':`]
    lines.push('  Config (agent.yaml + template):')
    if (!configSkills.length) lines.push('    (none)')
    else for (const s of configSkills) lines.push(`    • ${s}`)
    lines.push(`  Symlinks (${agentSkillsDir}):`)
    if (!symlinks.length) lines.push('    (none)')
    else
      for (const s of symlinks) lines.push(`    • ${s.name} (${s.displayPath})`)
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'add') {
    const [target] = args
    if (!target) {
      stderr(
        `Usage: page agents.${agentRef}.skills add <name|path> [--symlink] [--config] [--force] [--json]`,
      )
      return 1
    }
    if (flags.symlink) {
      const bundled = scanSkillDir(path.join(repoRoot, 'skills'), fs)
      const asBundled = bundled.find((b) => toSlug(b.name) === toSlug(target))
      const src =
        asBundled ||
        readSkillMetadata(path.resolve(expandHome(target, homeDir)), fs)
      if (!src) {
        stderr(`Error: Skill '${target}' not found.`)
        return 1
      }
      const res = symlinkSkill({
        src,
        destBase: agentSkillsDir,
        scope: `agent:${toSlug(agentId)}`,
        force: Boolean(flags.force),
        fs,
      })
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(
        res.skipped
          ? `Skipped '${res.name}' (${res.scope}): already exists at ${res.dest}`
          : `Installed skill '${res.name}' (${res.scope}): ${res.dest} -> ${res.source}`,
      )
      return 0
    }

    try {
      const res = loader.setAgentSetting(agentId, 'skills', `+${target}`)
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(`Added skill '${target}' to '${toSlug(agentId)}' config`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'remove') {
    const [target] = args
    if (!target) {
      stderr(
        `Usage: page agents.${agentRef}.skills remove <name> [--symlink] [--force] [--json]`,
      )
      return 1
    }
    if (flags.symlink) {
      const res = removeSkillSymlink({
        name: target,
        destBase: agentSkillsDir,
        scope: `agent:${toSlug(agentId)}`,
        force: Boolean(flags.force),
        fs,
      })
      if (!res.ok) {
        stderr(`Error: ${res.error}`)
        return 1
      }
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(`Removed skill '${res.name}' (${res.scope}) from ${res.dest}`)
      return 0
    }

    try {
      const existingRaw = loaded?.data?.skills || []
      const inRaw = Array.isArray(existingRaw) && existingRaw.includes(target)
      const res = loader.setAgentSetting(
        agentId,
        'skills',
        inRaw ? `-${target}` : `!${target}`,
      )
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(`Removed skill '${target}' from '${toSlug(agentId)}' config`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  stderr(`Usage: page agents.${agentRef}.skills <list|add|remove> ...`)
  return 1
}

module.exports = {
  handleSkillsCollection,
  handleSkillEntity,
  handleAgentSkills,
  scanSkillDir,
}
