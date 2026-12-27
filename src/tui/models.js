const { execFile } = require('node:child_process')

const parsePiModelsOutput = (raw = '') => {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean)
  if (!lines.length) return []

  const items = []
  for (const line of lines) {
    if (/^\s*provider\s+model\s+/i.test(line)) continue
    const parts = line.trim().split(/\s+/)
    if (parts.length < 2) continue
    const [provider, model, context = '-', maxOut = '-', thinkingStr, imgStr] =
      parts
    if (!provider || !model) continue
    const id = `${provider}/${model}`
    const thinking = String(thinkingStr || '').toLowerCase() === 'yes'
    const images = String(imgStr || '').toLowerCase() === 'yes'
    const searchText = [
      id,
      provider,
      model,
      context,
      thinking ? 'thinking' : '',
      images ? 'images' : '',
    ]
      .join(' ')
      .toLowerCase()

    items.push({
      id,
      provider,
      model,
      context,
      maxOut,
      thinking,
      images,
      searchText,
    })
  }
  return items
}

const filterModels = (models = [], query = '') => {
  const terms = String(query || '')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (!terms.length) return models
  return models.filter((m) => terms.every((t) => m.searchText.includes(t)))
}

const createModelCatalog = ({
  execFileImpl = execFile,
  piBin = 'pi',
  timeoutMs = 6000,
} = {}) => {
  let cachedModels = null
  let lastError = null
  let inflight = null

  const getState = () => ({
    models: cachedModels || [],
    loaded: cachedModels !== null,
    loading: Boolean(inflight),
    error: lastError,
  })

  const loadModels = ({ force = false } = {}) => {
    if (cachedModels !== null && !force) {
      return Promise.resolve(getState())
    }
    if (inflight && !force) return inflight

    lastError = null
    inflight = new Promise((resolve) => {
      execFileImpl(
        piBin,
        ['--list-models'],
        { timeout: timeoutMs, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          inflight = null
          if (err) {
            lastError = err.message || 'Failed to run pi --list-models'
            if (cachedModels === null) cachedModels = []
          } else {
            cachedModels = parsePiModelsOutput(stdout)
            lastError = null
          }
          resolve(getState())
        },
      )
    })
    return inflight
  }

  return {
    getState,
    loadModels,
  }
}

module.exports = {
  parsePiModelsOutput,
  filterModels,
  createModelCatalog,
}
