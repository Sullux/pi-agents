const defaultFs = require('node:fs')
const path = require('node:path')

const LINKS_MANIFEST_FILE = '.page-links.json'

const readLinksManifest = (agentHome, fs = defaultFs) => {
  const filePath = path.join(agentHome, LINKS_MANIFEST_FILE)
  if (!fs.existsSync?.(filePath)) return { resources: [], skills: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return {
      resources: Array.isArray(parsed?.resources) ? parsed.resources : [],
      skills: Array.isArray(parsed?.skills) ? parsed.skills : [],
    }
  } catch {
    return { resources: [], skills: [] }
  }
}

const writeLinksManifest = (agentHome, manifest, fs = defaultFs) => {
  const filePath = path.join(agentHome, LINKS_MANIFEST_FILE)
  fs.mkdirSync(agentHome, { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(manifest, null, 2), 'utf8')
}

const ensureManagedSymlink = ({ dest, target, label, fs = defaultFs }) => {
  if (path.resolve(dest) === path.resolve(target)) {
    throw new Error(`Cannot symlink ${label} to itself ('${dest}').`)
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  let exists = false
  let stat = null
  try {
    stat = fs.lstatSync(dest)
    exists = true
  } catch {}

  if (exists) {
    if (!stat.isSymbolicLink()) {
      throw new Error(
        `Cannot symlink ${label} at '${dest}': a real file or directory already exists there.`,
      )
    }
    try {
      const curTarget = fs.readlinkSync(dest)
      if (
        path.resolve(path.dirname(dest), curTarget) === path.resolve(target)
      ) {
        return { action: 'unchanged', dest, target }
      }
    } catch {}
    fs.rmSync(dest, { recursive: true, force: true })
  }

  let linkType = 'file'
  try {
    if (fs.existsSync?.(target) && fs.statSync(target).isDirectory()) {
      linkType = 'dir'
    }
  } catch {}
  fs.symlinkSync(target, dest, linkType)
  return { action: 'linked', dest, target }
}

const removeManagedSymlink = ({ dest, fs = defaultFs }) => {
  try {
    const stat = fs.lstatSync(dest)
    if (stat.isSymbolicLink()) {
      fs.rmSync(dest, { recursive: true, force: true })
      return true
    }
  } catch {}
  return false
}

const syncAgentLinks = ({
  agentHome,
  resolvedResources = [],
  resolvedSkills = [],
  resourcesMap = {},
  resolveSkillPath,
  fs = defaultFs,
} = {}) => {
  if (!agentHome) return { resources: [], skills: [] }
  fs.mkdirSync(agentHome, { recursive: true })
  const prev = readLinksManifest(agentHome, fs)

  // 1. Sync named resources -> <agentHome>/<resourceName>
  const desiredResources = []
  for (const resName of resolvedResources) {
    const key = String(resName || '').trim()
    if (!key) continue
    const target = resourcesMap[key]
    if (!target) {
      throw new Error(
        `Unknown shared resource '${key}'. Register it in .page/groups/resources.yaml.`,
      )
    }
    ensureManagedSymlink({
      dest: path.join(agentHome, key),
      target,
      label: `resource '${key}'`,
      fs,
    })
    desiredResources.push(key)
  }
  const desiredResSet = new Set(desiredResources)
  for (const oldRes of prev.resources) {
    if (!desiredResSet.has(oldRes)) {
      removeManagedSymlink({ dest: path.join(agentHome, oldRes), fs })
    }
  }

  // 2. Sync skills -> <agentHome>/.agents/skills/<skillName>
  const skillsRoot = path.join(agentHome, '.agents', 'skills')
  const desiredSkills = []
  const seenSkillNames = new Map()
  for (const skillRef of resolvedSkills) {
    const resolvedDir = resolveSkillPath
      ? resolveSkillPath(skillRef)
      : path.resolve(String(skillRef))
    const skillName = path.basename(resolvedDir)
    if (
      seenSkillNames.has(skillName) &&
      path.resolve(seenSkillNames.get(skillName)) !== path.resolve(resolvedDir)
    ) {
      throw new Error(
        `Skill name collision '${skillName}': '${seenSkillNames.get(skillName)}' vs '${resolvedDir}'.`,
      )
    }
    seenSkillNames.set(skillName, resolvedDir)
    ensureManagedSymlink({
      dest: path.join(skillsRoot, skillName),
      target: resolvedDir,
      label: `skill '${skillName}'`,
      fs,
    })
    desiredSkills.push(skillName)
  }
  const desiredSkillSet = new Set(desiredSkills)
  for (const oldSkill of prev.skills) {
    if (!desiredSkillSet.has(oldSkill)) {
      removeManagedSymlink({ dest: path.join(skillsRoot, oldSkill), fs })
    }
  }

  writeLinksManifest(
    agentHome,
    { resources: desiredResources, skills: desiredSkills },
    fs,
  )
  return { resources: desiredResources, skills: desiredSkills }
}

const listAgentSkillPaths = ({ agentHome, fs = defaultFs } = {}) => {
  if (!agentHome) return []
  const skillsDir = path.join(agentHome, '.agents', 'skills')
  if (!fs.existsSync?.(skillsDir) || !fs.readdirSync) return []
  const out = []
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    const name = typeof entry === 'string' ? entry : entry.name
    const full = path.join(skillsDir, name)
    if (fs.existsSync?.(path.join(full, 'SKILL.md'))) {
      out.push(full)
    }
  }
  return out.sort()
}

module.exports = {
  LINKS_MANIFEST_FILE,
  readLinksManifest,
  syncAgentLinks,
  listAgentSkillPaths,
}
