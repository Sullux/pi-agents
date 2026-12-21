const defaultFs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const { resolveDisplayPath } = require('../config/template')

const parseFrontmatter = (content = '') => {
  const fmMatch = String(content).match(
    /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/,
  )
  if (!fmMatch) {
    return { frontmatter: {}, body: String(content).trim() }
  }
  let frontmatter = {}
  try {
    const parsed = YAML.parse(fmMatch[1])
    if (parsed && typeof parsed === 'object') frontmatter = parsed
  } catch {}
  return { frontmatter, body: (fmMatch[2] || '').trim() }
}

const listFilesShallow = (dir, fs = defaultFs) => {
  if (!dir || !fs.existsSync || !fs.existsSync(dir)) return []
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .map((e) => (typeof e === 'string' ? e : e.name))
      .sort()
  } catch {
    return []
  }
}

const readSkillMetadata = (skillDir, fs = defaultFs) => {
  const skillMd = path.join(skillDir, 'SKILL.md')
  if (!fs.existsSync || !fs.existsSync(skillMd)) return null
  let frontmatter = {}
  let body = ''
  try {
    const content = fs.readFileSync(skillMd, 'utf8')
    const parsed = parseFrontmatter(content)
    frontmatter = parsed.frontmatter
    body = parsed.body
  } catch {}
  return {
    name: path.basename(skillDir),
    path: skillDir,
    displayPath: resolveDisplayPath(skillDir, fs),
    description: frontmatter.description ? String(frontmatter.description) : '',
    frontmatter,
    body,
    scripts: listFilesShallow(path.join(skillDir, 'scripts'), fs),
  }
}

const scanSkillDir = (dir, fs = defaultFs) => {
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

module.exports = {
  readSkillMetadata,
  scanSkillDir,
}
