const path = require('node:path')
const defaultFs = require('node:fs')

const ContextStore = ({ fs = defaultFs, agentsRoot } = {}) => {
  const getAgentDir = (agent) => path.join(agentsRoot, agent)
  const getSessionsDir = (agent) => path.join(getAgentDir(agent), 'sessions')
  const getContextsFile = (agent) =>
    path.join(getAgentDir(agent), 'contexts.json')

  const load = (agent) => {
    const file = getContextsFile(agent)
    if (!fs.existsSync(file)) return { active: null, contexts: {} }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      return {
        active: parsed?.active || null,
        contexts:
          parsed?.contexts && typeof parsed.contexts === 'object'
            ? parsed.contexts
            : {},
      }
    } catch {
      return { active: null, contexts: {} }
    }
  }

  const save = (agent, state) => {
    const file = getContextsFile(agent)
    const dir = path.dirname(file)
    if (!fs.existsSync(dir) && fs.mkdirSync) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(file, JSON.stringify(state, null, 2))
  }

  const ensureSessionFile = ({
    agent,
    sessionId,
    cwd,
    timestamp = new Date().toISOString(),
  }) => {
    const dir = getSessionsDir(agent)
    if (!fs.existsSync(dir) && fs.mkdirSync) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const stamp = timestamp.replace(/[:.]/g, '-')
    const sessionFile = path.join(dir, `${stamp}_${sessionId}.jsonl`)
    if (!fs.existsSync(sessionFile)) {
      const header = {
        type: 'session',
        version: 3,
        id: sessionId,
        timestamp,
        cwd,
      }
      fs.writeFileSync(sessionFile, `${JSON.stringify(header)}\n`)
    }
    return sessionFile
  }

  return {
    getAgentDir,
    getSessionsDir,
    getContextsFile,
    load,
    save,
    ensureSessionFile,
  }
}

module.exports = {
  ContextStore,
}
