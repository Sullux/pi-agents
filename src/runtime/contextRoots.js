const path = require('node:path')
const os = require('node:os')
const defaultFs = require('node:fs')

const ROOT_CONTEXT_FILENAMES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD']

const safeRealpath = (targetPath, fs = defaultFs) => {
  try {
    return fs.realpathSync
      ? fs.realpathSync(targetPath)
      : path.resolve(targetPath)
  } catch {
    return path.resolve(targetPath)
  }
}

const collectAncestors = (targetDir) => {
  if (!targetDir) return []
  const resolved = path.resolve(targetDir)
  const chain = []
  let current = resolved
  while (true) {
    chain.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return chain.reverse()
}

const findDirContextFiles = ({ dir, fs = defaultFs }) => {
  const found = []
  for (const name of ROOT_CONTEXT_FILENAMES) {
    const candidate = path.join(dir, name)
    if (fs.existsSync && fs.existsSync(candidate)) {
      found.push(candidate)
      break
    }
  }
  const dotAgentsDir = path.join(dir, '.agents')
  for (const name of ROOT_CONTEXT_FILENAMES) {
    const candidate = path.join(dotAgentsDir, name)
    if (fs.existsSync && fs.existsSync(candidate)) {
      found.push(candidate)
      break
    }
  }
  return found
}

const parseJsonArrayEnv = (raw) => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : []
  } catch {
    return []
  }
}

const resolveComputedContextFiles = ({
  cwd = process.cwd(),
  agentDir,
  contextRoots = [],
  promptFiles = [],
  instructions = [],
  fs = defaultFs,
  homeDir = os.homedir(),
} = {}) => {
  const resolvedAgentDir =
    agentDir ||
    process.env.PI_CODING_AGENT_DIR ||
    path.join(homeDir, '.pi', 'agent')

  const seenDirs = new Set()
  const seenFiles = new Set()
  const files = []

  const addFileIfNew = (filePath) => {
    const real = safeRealpath(filePath, fs)
    if (seenFiles.has(real)) return
    seenFiles.add(real)
    try {
      const content = fs.readFileSync(filePath, 'utf8')
      if (content !== undefined && content !== null) {
        files.push({ path: filePath, content: String(content) })
      }
    } catch {}
  }

  const walkChain = (dir) => {
    for (const ancestor of collectAncestors(dir)) {
      const realDir = safeRealpath(ancestor, fs)
      if (seenDirs.has(realDir)) continue
      seenDirs.add(realDir)
      for (const filePath of findDirContextFiles({ dir: ancestor, fs })) {
        addFileIfNew(filePath)
      }
    }
  }

  // 1. Global Pi agentDir (e.g. ~/.pi/agent/AGENTS.md -> ~/.agents/AGENTS.md)
  if (resolvedAgentDir) {
    for (const filePath of findDirContextFiles({ dir: resolvedAgentDir, fs })) {
      addFileIfNew(filePath)
    }
  }

  // 2. Additional context roots (e.g. agent home, shared profile/vault roots)
  for (const root of contextRoots) {
    if (root) walkChain(root)
  }

  // 2b. Group / agent prompt files (Option P1: dynamically injected in order)
  for (const promptPath of promptFiles) {
    if (promptPath && fs.existsSync && fs.existsSync(promptPath)) {
      addFileIfNew(promptPath)
    }
  }

  // 3. Template / agent declarative instructions
  instructions.forEach((entry, idx) => {
    const text = String(entry || '').trim()
    if (!text) return
    files.push({
      path: `page:instructions#${idx + 1}`,
      content: text,
    })
  })

  // 4. Current working directory ancestry (most specific)
  if (cwd) walkChain(cwd)

  return files
}

module.exports = {
  ROOT_CONTEXT_FILENAMES,
  safeRealpath,
  collectAncestors,
  findDirContextFiles,
  parseJsonArrayEnv,
  resolveComputedContextFiles,
}
