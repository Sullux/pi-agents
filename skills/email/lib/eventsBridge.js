const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { DatabaseSync } = require('node:sqlite')
const YAML = require('yaml')

const DEFAULT_TRIAGE_PLUGIN_PATH = path.resolve(__dirname, 'triagePlugin.js')

const readJsonSafe = (filePath) => {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

const parseConfigFile = (filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return {}
  const raw = fs.readFileSync(filePath, 'utf8')
  if (/\.ya?ml$/i.test(filePath)) return YAML.parse(raw) || {}
  return JSON.parse(raw) || {}
}

const resolveEventsEndpoint = ({
  eventsDir = null,
  endpointFlag = null,
  tokenFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  let baseDir = eventsDir ? path.resolve(eventsDir) : null
  if (!baseDir && env.PAGE_EVENTS_HOME) {
    baseDir = path.resolve(env.PAGE_EVENTS_HOME)
  }
  if (!baseDir) {
    const cfgDir = path.join(homeDir, '.config', 'page')
    const sysCfg = readJsonSafe(path.join(cfgDir, 'config.json')) || {}
    const profiles = readJsonSafe(path.join(cfgDir, 'profiles.json')) || {}
    const activeName = env.PAGE_PROFILE || sysCfg.activeProfile || 'default'
    const entry = profiles[activeName]
    baseDir = entry?.path
      ? path.join(entry.path, '.page', 'events')
      : path.join(homeDir, '.page', 'events')
  }

  const socketPath = path.resolve(
    env.PAGE_EVENTS_SOCKET || path.join(baseDir, 'events.sock'),
  )
  const dbPath = path.resolve(
    env.PAGE_EVENTS_DB || path.join(baseDir, 'events.db'),
  )
  const endpoint = endpointFlag || env.PAGE_EVENTS_URL || `unix://${socketPath}`
  const token = tokenFlag || env.PAGE_EVENTS_TOKEN || ''
  return { eventsHome: baseDir, socketPath, dbPath, endpoint, token }
}

const requestEventsApi = ({
  endpoint,
  token = '',
  method = 'GET',
  reqPath = '/health',
  body = null,
}) =>
  new Promise((resolve, reject) => {
    const isUds = String(endpoint).startsWith('unix://')
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const payloadStr = body !== null ? JSON.stringify(body) : null
    if (payloadStr !== null) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(payloadStr)
    }

    let reqOpts
    let transport = http
    if (isUds) {
      reqOpts = {
        socketPath: String(endpoint).slice('unix://'.length),
        path: reqPath,
        method,
        headers,
      }
    } else {
      const parsed = new URL(reqPath, endpoint)
      transport = parsed.protocol === 'https:' ? https : http
      reqOpts = {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
      }
    }

    const req = transport.request(reqOpts, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed = null
        try {
          parsed = raw ? JSON.parse(raw) : {}
        } catch {
          parsed = { raw }
        }
        if (res.statusCode >= 400) {
          reject(new Error(parsed?.error || `HTTP ${res.statusCode}: ${raw}`))
          return
        }
        resolve(parsed)
      })
    })
    req.on('error', reject)
    if (payloadStr !== null) req.write(payloadStr)
    req.end()
  })

const ensureDaemonEmailPluginsConfigured = ({
  eventsHome,
  emailConfigPath = null,
  triagePluginPath = DEFAULT_TRIAGE_PLUGIN_PATH,
} = {}) => {
  if (!eventsHome) return { updated: false, configPath: null }
  const yamlPath = path.join(eventsHome, 'config.yaml')
  const ymlPath = path.join(eventsHome, 'config.yml')
  const jsonPath = path.join(eventsHome, 'config.json')
  const targetPath = fs.existsSync(yamlPath)
    ? yamlPath
    : fs.existsSync(ymlPath)
      ? ymlPath
      : fs.existsSync(jsonPath)
        ? jsonPath
        : yamlPath

  const existing = fs.existsSync(targetPath) ? parseConfigFile(targetPath) : {}
  const next = { ...existing }
  let updated = false

  const plugins = Array.isArray(next.plugins) ? [...next.plugins] : []
  const resolvedTriage = path.resolve(triagePluginPath)
  const hasTriage = plugins.some((entry) => {
    const raw =
      typeof entry === 'string' ? entry : entry?.path || entry?.name || ''
    return (
      raw === resolvedTriage ||
      (raw && path.resolve(eventsHome, raw) === resolvedTriage)
    )
  })
  if (!hasTriage) {
    plugins.push(resolvedTriage)
    next.plugins = plugins
    updated = true
  }

  if (emailConfigPath) {
    const resolvedEmailCfg = path.resolve(emailConfigPath)
    const curEmailCfg = next.emailConfigPath
      ? path.resolve(eventsHome, next.emailConfigPath)
      : null
    if (curEmailCfg !== resolvedEmailCfg) {
      next.emailConfigPath = resolvedEmailCfg
      updated = true
    }
  }

  if (updated) {
    fs.mkdirSync(eventsHome, { recursive: true })
    if (/\.json$/i.test(targetPath)) {
      fs.writeFileSync(targetPath, JSON.stringify(next, null, 2), 'utf8')
    } else {
      fs.writeFileSync(targetPath, YAML.stringify(next), 'utf8')
    }
  }

  return { updated, configPath: targetPath }
}

const hasTriageTable = (dbPath) => {
  if (!dbPath || !fs.existsSync(dbPath)) return false
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'email_triage'`,
      )
      .get()
    return Boolean(row)
  } finally {
    db.close()
  }
}

const ensureEmailDaemonReady = async ({
  conn,
  emailConfigPath = null,
  triagePluginPath = DEFAULT_TRIAGE_PLUGIN_PATH,
  noAutostart = false,
  eventsBin = 'events',
  execFileSyncImpl = execFileSync,
} = {}) => {
  const isUds = String(conn.endpoint).startsWith('unix://')
  const { updated } = isUds
    ? ensureDaemonEmailPluginsConfigured({
        eventsHome: conn.eventsHome,
        emailConfigPath,
        triagePluginPath,
      })
    : { updated: false }

  try {
    await requestEventsApi({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'GET',
      reqPath: '/health',
    })
    if (isUds && !noAutostart && (updated || !hasTriageTable(conn.dbPath))) {
      try {
        execFileSyncImpl(
          eventsBin,
          ['daemon', 'stop', '--dir', conn.eventsHome],
          {
            stdio: 'ignore',
          },
        )
      } catch {}
      execFileSyncImpl(
        eventsBin,
        ['daemon', 'start', '--dir', conn.eventsHome],
        {
          stdio: 'ignore',
        },
      )
    }
    return true
  } catch (err) {
    if (!isUds) {
      throw new Error(
        `Remote events endpoint unreachable at ${conn.endpoint}: ${err.message}`,
      )
    }
    if (noAutostart) {
      throw new Error(
        `Events daemon not running at ${conn.endpoint}. Start it with: events daemon start`,
      )
    }
    execFileSyncImpl(eventsBin, ['daemon', 'start', '--dir', conn.eventsHome], {
      stdio: 'ignore',
    })
    return true
  }
}

const createEventsClient = (conn) => ({
  emit: (evt) =>
    requestEventsApi({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'POST',
      reqPath: '/events',
      body: evt,
    }),
  query: ({ sinceSeq = null, type = null, limit = 50 } = {}) => {
    const qs = new URLSearchParams()
    if (limit) qs.set('limit', String(limit))
    if (type) qs.set('type', type)
    if (sinceSeq) qs.set('cursor', String(sinceSeq))
    return requestEventsApi({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'GET',
      reqPath: `/events?${qs.toString()}`,
    })
  },
  health: () =>
    requestEventsApi({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'GET',
      reqPath: '/health',
    }),
})

module.exports = {
  DEFAULT_TRIAGE_PLUGIN_PATH,
  resolveEventsEndpoint,
  requestEventsApi,
  ensureDaemonEmailPluginsConfigured,
  ensureEmailDaemonReady,
  createEventsClient,
}
