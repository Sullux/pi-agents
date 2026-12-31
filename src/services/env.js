const defaultFs = require('node:fs')
const path = require('node:path')

const ensureSkillBinsInPath = ({
  repoRoot = path.resolve(__dirname, '../..'),
  env = process.env,
  fs = defaultFs,
} = {}) => {
  if (!repoRoot || !env) return env?.PATH || ''
  const existing = String(env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)
  const seen = new Set(existing)
  const additions = []

  const coreBin = path.join(repoRoot, 'bin')
  if (fs.existsSync(coreBin) && !seen.has(coreBin)) {
    seen.add(coreBin)
    additions.push(coreBin)
  }

  const skillsDir = path.join(repoRoot, 'skills')
  if (fs.existsSync(skillsDir)) {
    try {
      for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
        const binDir = path.join(skillsDir, entry.name, 'bin')
        if (fs.existsSync(binDir) && !seen.has(binDir)) {
          seen.add(binDir)
          additions.push(binDir)
        }
      }
    } catch {}
  }

  if (additions.length) {
    env.PATH = [...existing, ...additions].join(path.delimiter)
  }
  return env.PATH
}

module.exports = { ensureSkillBinsInPath }
