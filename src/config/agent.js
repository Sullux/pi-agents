const path = require('node:path')
const defaultFs = require('node:fs')
const YAML = require('yaml')
const { resolveDisplayPath } = require('./template')

const AgentConfig = ({ fs = defaultFs, agentsRoot, agentsConfigDir } = {}) => {
  const getAgentDir = (name) => path.join(agentsRoot, name)
  const getAgentsYamlDir = () =>
    agentsConfigDir || path.join(agentsRoot, '.page', 'agents')
  const getYamlConfigPath = (name) =>
    path.join(getAgentsYamlDir(), `${name}.yaml`)
  const getLocalYamlPath = (name) => path.join(getAgentDir(name), 'agent.yaml')
  const getAgentConfigPath = (name) =>
    path.join(getAgentDir(name), 'agent.json')

  const loadWithSource = (name) => {
    if (!name) return undefined
    const yamlCandidates = [
      getYamlConfigPath(name),
      path.join(getAgentsYamlDir(), `${name}.yml`),
      getLocalYamlPath(name),
      path.join(getAgentDir(name), 'agent.yml'),
    ]
    for (const file of yamlCandidates) {
      if (fs.existsSync && fs.existsSync(file)) {
        try {
          const parsed = YAML.parse(fs.readFileSync(file, 'utf8'))
          const data = parsed && typeof parsed === 'object' ? parsed : {}
          return {
            data,
            filePath: file,
            displayPath: resolveDisplayPath(file, fs),
            format: 'yaml',
          }
        } catch {
          return undefined
        }
      }
    }

    const jsonFile = getAgentConfigPath(name)
    if (fs.existsSync && fs.existsSync(jsonFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'))
        return {
          data,
          filePath: jsonFile,
          displayPath: resolveDisplayPath(jsonFile, fs),
          format: 'json',
        }
      } catch {
        return undefined
      }
    }
    return undefined
  }

  const load = (name) => loadWithSource(name)?.data

  const list = () => {
    const names = new Set()
    if (fs.existsSync && fs.existsSync(agentsRoot) && fs.readdirSync) {
      for (const d of fs.readdirSync(agentsRoot, { withFileTypes: true })) {
        const name = typeof d === 'string' ? d : d.name
        const isDir = d.isDirectory ? d.isDirectory() : true
        if (isDir && !name.startsWith('.')) names.add(name)
      }
    }
    const yamlDir = getAgentsYamlDir()
    if (fs.existsSync && fs.existsSync(yamlDir) && fs.readdirSync) {
      for (const entry of fs.readdirSync(yamlDir, { withFileTypes: true })) {
        const fname = typeof entry === 'string' ? entry : entry.name
        if (/\.(ya?ml)$/i.test(fname)) {
          names.add(fname.replace(/\.(ya?ml)$/i, ''))
        }
      }
    }
    return [...names].sort()
  }

  const resolveWritePath = (name) => {
    const primary = getYamlConfigPath(name)
    if (fs.existsSync && fs.existsSync(primary)) return primary
    const localYaml = getLocalYamlPath(name)
    if (fs.existsSync && fs.existsSync(localYaml)) return localYaml
    return primary
  }

  const saveYaml = (name, agentData, targetPath) => {
    const file = targetPath || resolveWritePath(name)
    const dir = path.dirname(file)
    if (fs.mkdirSync) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(file, YAML.stringify(agentData))
    return file
  }

  const save = (name, agentData) => saveYaml(name, agentData)

  return {
    getAgentDir,
    getAgentsYamlDir,
    getYamlConfigPath,
    getAgentConfigPath,
    loadWithSource,
    load,
    list,
    save,
    saveYaml,
  }
}

module.exports = {
  AgentConfig,
}
