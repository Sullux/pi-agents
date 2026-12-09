const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { resolveDisplayPath, expandHome } = require('../config/template')

const readSkillMetadata = (skillDir, fs) => {
  const skillMd = path.join(skillDir, 'SKILL.md')
  if (!fs.existsSync || !fs.existsSync(skillMd)) return null
  let description = ''
  try {
    const content = fs.readFileSync(skillMd, 'utf8')
    const fmMatch = content.match(/^---\n([\s\S]*?)\n---/)
    if (fmMatch) {
      const descMatch = fmMatch[1].match(/^description:\s*(.+)$/m)
      if (descMatch) description = descMatch[1].trim()
    }
  } catch {}
  return {
    name: path.basename(skillDir),
    path: skillDir,
    displayPath: resolveDisplayPath(skillDir, fs),
    description,
  }
}

const scanSkillDir = (dir, fs) => {
  if (!dir || !fs.existsSync || !fs.existsSync(dir)) return []
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => {
        const entryPath = path.join(dir, entry.name || entry)
        try {
          return fs.statSync(entryPath).isDirectory()
        } catch {
          return false
        }
      })
      .map((entry) => {
        const name = typeof entry === 'string' ? entry : entry.name
        return readSkillMetadata(path.join(dir, name), fs)
      })
      .filter(Boolean)
  } catch {
    return []
  }
}

const resolveTargetBase = ({
  flags,
  loader,
  homeDir = os.homedir(),
  fs = defaultFs,
}) => {
  if (flags.g || flags.global) {
    return {
      scope: 'global',
      dir: path.join(homeDir, '.agents', 'skills'),
    }
  }
  if (flags.agent) {
    const agentName = String(flags.agent)
    const home = loader.resolveAgentSettings
      ? loader.resolveAgentSettings(agentName, {}).resolved.home
      : path.join(loader.agentsRoot, agentName)
    return {
      scope: `agent:${agentName}`,
      dir: path.join(home, '.agents', 'skills'),
    }
  }
  return {
    scope: `profile:${loader.activeProfileName || 'default'}`,
    dir: path.join(loader.agentsRoot, '.agents', 'skills'),
  }
}

const handleSkillsCommand = ({
  positionals,
  flags,
  loader,
  homeDir = os.homedir(),
  repoRoot = path.resolve(__dirname, '../..'),
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  const [sub = 'list', target] = positionals
  const bundledDir = path.join(repoRoot, 'skills')
  const bundled = scanSkillDir(bundledDir, fs)

  if (sub === 'list' || sub === 'ls') {
    const profileDir = path.join(loader.agentsRoot, '.agents', 'skills')
    const globalDir = path.join(homeDir, '.agents', 'skills')
    const agentHome = flags.agent
      ? loader.resolveAgentSettings
        ? loader.resolveAgentSettings(String(flags.agent), {}).resolved.home
        : path.join(loader.agentsRoot, String(flags.agent))
      : null
    const agentDir = agentHome
      ? path.join(agentHome, '.agents', 'skills')
      : null

    const data = {
      bundled,
      installed: {
        global: scanSkillDir(globalDir, fs),
        profile: scanSkillDir(profileDir, fs),
        ...(agentDir
          ? { [`agent:${flags.agent}`]: scanSkillDir(agentDir, fs) }
          : {}),
      },
    }

    if (flags.json) {
      stdout(JSON.stringify(data, null, 2))
      return 0
    }

    const lines = ['Bundled Skills:']
    if (!bundled.length) {
      lines.push('  (none)')
    } else {
      for (const s of bundled) {
        lines.push(`  • ${s.name} (${s.path})`)
      }
    }

    const printScope = (label, items) => {
      lines.push(`\nInstalled (${label}):`)
      if (!items.length) {
        lines.push('  (none)')
        return
      }
      for (const s of items) {
        lines.push(`  • ${s.name} (${s.displayPath})`)
      }
    }

    printScope('global ~/.agents/skills', data.installed.global)
    printScope(
      `profile ${loader.agentsRoot}/.agents/skills`,
      data.installed.profile,
    )
    if (agentDir) {
      printScope(
        `agent:${flags.agent} ${agentDir}`,
        data.installed[`agent:${flags.agent}`],
      )
    }

    stdout(lines.join('\n'))
    return 0
  }

  if (sub === 'install' || sub === 'add') {
    const installAll = Boolean(
      flags.all || target === '--all' || target === 'all',
    )
    if (!target && !installAll) {
      stderr(
        'Usage: page skills install <name|path|--all> [-g] [--agent <name>] [--force]',
      )
      return 1
    }

    const sources = []
    if (installAll) {
      for (const s of bundled) sources.push(s)
    } else {
      const asBundled = bundled.find((s) => s.name === target)
      if (asBundled) {
        sources.push(asBundled)
      } else {
        const localPath = path.resolve(expandHome(target, homeDir))
        const localSkill = readSkillMetadata(localPath, fs)
        if (!localSkill) {
          stderr(
            `Error: Skill '${target}' not found in bundled skills (${bundled.map((b) => b.name).join(', ') || 'none'}) or at path '${localPath}'.`,
          )
          return 1
        }
        sources.push(localSkill)
      }
    }

    if (!sources.length) {
      stderr('No skills found to install.')
      return 1
    }

    const { scope, dir: destBase } = resolveTargetBase({
      flags,
      loader,
      homeDir,
      fs,
    })
    fs.mkdirSync(destBase, { recursive: true })

    for (const src of sources) {
      const dest = path.join(destBase, src.name)
      let exists = false
      try {
        fs.lstatSync(dest)
        exists = true
      } catch {}

      if (exists) {
        if (!flags.force) {
          stdout(`Skipped '${src.name}' (${scope}): already exists at ${dest}`)
          continue
        }
        fs.rmSync(dest, { recursive: true, force: true })
      }

      fs.symlinkSync(src.path, dest, 'dir')
      stdout(`Installed skill '${src.name}' (${scope}): ${dest} -> ${src.path}`)
    }

    return 0
  }

  if (sub === 'remove' || sub === 'uninstall' || sub === 'rm') {
    if (!target) {
      stderr('Usage: page skills remove <name> [-g] [--agent <name>] [--force]')
      return 1
    }
    const { scope, dir: destBase } = resolveTargetBase({
      flags,
      loader,
      homeDir,
      fs,
    })
    const dest = path.join(destBase, target)
    let stat
    try {
      stat = fs.lstatSync(dest)
    } catch {
      stderr(`Error: Skill '${target}' is not installed in ${scope} (${dest}).`)
      return 1
    }

    if (!stat.isSymbolicLink() && !flags.force) {
      stderr(
        `Error: '${dest}' is not a symlink. Re-run with --force to remove a regular directory.`,
      )
      return 1
    }

    fs.rmSync(dest, { recursive: true, force: true })
    stdout(`Removed skill '${target}' (${scope}) from ${dest}`)
    return 0
  }

  stderr('Usage: page skills <list|install|remove> ...')
  return 1
}

module.exports = {
  handleSkillsCommand,
  scanSkillDir,
}
