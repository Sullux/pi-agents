const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { DatabaseSync } = require('node:sqlite')
const YAML = require('yaml')

const DEFAULT_BRIDGE_PLUGIN_PATH = path.resolve(__dirname, 'bridgePlugin.js')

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
  profileFlag = null,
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
    const activeName =
      profileFlag || env.PAGE_PROFILE || sysCfg.activeProfile || 'default'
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
  return {
    eventsHome: baseDir,
    filesDir: path.join(baseDir, 'files'),
    socketPath,
    dbPath,
    endpoint,
    token,
  }
}

const parseEndpoint = (endpoint = '') => {
  const raw = String(endpoint || '').trim()
  if (raw.startsWith('unix://')) {
    return { kind: 'uds', socketPath: raw.slice('unix://'.length) }
  }
  if (raw.startsWith('/')) {
    return { kind: 'uds', socketPath: raw }
  }
  const url = new URL(raw)
  return { kind: url.protocol === 'https:' ? 'https' : 'http', url }
}

const buildRequestOptions = ({
  target,
  pathAndQuery,
  method = 'GET',
  headers = {},
}) => {
  if (target.kind === 'uds') {
    return {
      transport: http,
      options: {
        socketPath: target.socketPath,
        path: pathAndQuery,
        method,
        headers,
      },
    }
  }
  const basePath =
    target.url.pathname === '/' ? '' : target.url.pathname.replace(/\/$/, '')
  return {
    transport: target.kind === 'https' ? https : http,
    options: {
      hostname: target.url.hostname,
      port: target.url.port || (target.kind === 'https' ? 443 : 80),
      path: `${basePath}${pathAndQuery}`,
      method,
      headers,
    },
  }
}

const requestEventsApi = ({
  endpoint,
  token = '',
  method = 'GET',
  reqPath = '/health',
  body = null,
}) =>
  new Promise((resolve, reject) => {
    const target = parseEndpoint(endpoint)
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const payloadStr = body !== null ? JSON.stringify(body) : null
    if (payloadStr !== null) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(payloadStr)
    }

    const { transport, options } = buildRequestOptions({
      target,
      pathAndQuery: reqPath,
      method,
      headers,
    })

    const req = transport.request(options, (res) => {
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

const createEventsClient = ({ endpoint, token = '' } = {}) => {
  const target = parseEndpoint(endpoint)

  const health = () =>
    requestEventsApi({ endpoint, token, method: 'GET', reqPath: '/health' })

  const emit = (evt) =>
    requestEventsApi({
      endpoint,
      token,
      method: 'POST',
      reqPath: '/events',
      body: evt,
    })

  const query = ({
    predicate = null,
    type = null,
    cursor = '',
    limit = 100,
  } = {}) => {
    const qs = new URLSearchParams()
    if (cursor) qs.set('cursor', String(cursor))
    if (limit) qs.set('limit', String(limit))
    if (type) qs.set('type', type)
    if (predicate && Object.keys(predicate).length > 0) {
      qs.set('predicate', JSON.stringify(predicate))
    }
    return requestEventsApi({
      endpoint,
      token,
      method: 'GET',
      reqPath: `/events?${qs.toString()}`,
    })
  }

  const subscribe = ({
    id = null,
    predicate = null,
    type = null,
    cursor = '',
    from = 'now',
    reconnectMs = 1500,
    onEvent,
    onOpen = () => {},
    onError = () => {},
  }) => {
    let stopped = false
    let activeReq = null
    let reconnectTimer = null
    let lastEventId = cursor || ''

    const connect = () => {
      if (stopped) return
      const qs = new URLSearchParams()
      if (id) qs.set('id', id)
      if (type) qs.set('type', type)
      if (predicate && Object.keys(predicate).length > 0) {
        qs.set('predicate', JSON.stringify(predicate))
      }
      if (lastEventId) qs.set('cursor', lastEventId)
      else if (from) qs.set('from', from)

      const headers = { Accept: 'text/event-stream' }
      if (token) headers.Authorization = `Bearer ${token}`
      if (lastEventId) headers['Last-Event-ID'] = lastEventId

      const { transport, options } = buildRequestOptions({
        target,
        pathAndQuery: `/events/subscribe?${qs.toString()}`,
        method: 'GET',
        headers,
      })

      const req = transport.request(options, (res) => {
        if (res.statusCode !== 200) {
          onError(new Error(`SSE subscribe failed with HTTP ${res.statusCode}`))
          res.resume()
          if (!stopped && reconnectMs > 0) {
            reconnectTimer = setTimeout(connect, reconnectMs)
          }
          return
        }

        onOpen()
        let buffer = ''
        let queue = Promise.resolve()

        const processBlock = (block) => {
          const lines = block.split(/\r?\n/)
          let evtId = ''
          let evtType = ''
          const dataLines = []
          for (const line of lines) {
            if (!line || line.startsWith(':')) continue
            if (line.startsWith('id:')) evtId = line.slice(3).trim()
            else if (line.startsWith('event:')) evtType = line.slice(6).trim()
            else if (line.startsWith('data:'))
              dataLines.push(line.slice(5).trimStart())
          }
          if (dataLines.length === 0) return
          if (evtId) lastEventId = evtId
          let parsed
          try {
            parsed = JSON.parse(dataLines.join('\n'))
          } catch (err) {
            onError(err)
            return
          }
          if (!parsed.id && evtId) parsed.id = evtId
          if (!parsed.type && evtType) parsed.type = evtType
          queue = queue.then(() => onEvent(parsed)).catch(onError)
        }

        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          buffer += chunk
          const blocks = buffer.split(/\r?\n\r?\n/)
          buffer = blocks.pop() || ''
          for (const block of blocks) {
            if (block.trim()) processBlock(block)
          }
        })
        res.on('end', () => {
          if (!stopped && reconnectMs > 0) {
            reconnectTimer = setTimeout(connect, reconnectMs)
          }
        })
      })

      req.on('error', (err) => {
        if (!stopped) onError(err)
        if (!stopped && reconnectMs > 0) {
          reconnectTimer = setTimeout(connect, reconnectMs)
        }
      })
      activeReq = req
      req.end()
    }

    connect()
    return {
      close: () => {
        stopped = true
        if (reconnectTimer) clearTimeout(reconnectTimer)
        if (activeReq) activeReq.destroy()
      },
    }
  }

  return { health, emit, query, subscribe }
}

const ensureDaemonTelegramConfigured = ({
  eventsHome,
  telegramConfigPath = null,
  bridgePluginPath = DEFAULT_BRIDGE_PLUGIN_PATH,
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
  const resolvedPlugin = path.resolve(bridgePluginPath)
  const hasPlugin = plugins.some((entry) => {
    const raw =
      typeof entry === 'string' ? entry : entry?.path || entry?.name || ''
    return (
      raw === resolvedPlugin ||
      (raw && path.resolve(eventsHome, raw) === resolvedPlugin)
    )
  })
  if (!hasPlugin) {
    plugins.push(resolvedPlugin)
    next.plugins = plugins
    updated = true
  }

  if (telegramConfigPath) {
    const resolvedTgCfg = path.resolve(telegramConfigPath)
    const curTgCfg = next.telegramConfigPath
      ? path.resolve(eventsHome, next.telegramConfigPath)
      : null
    if (curTgCfg !== resolvedTgCfg) {
      next.telegramConfigPath = resolvedTgCfg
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

const hasBridgeTable = (dbPath) => {
  if (!dbPath || !fs.existsSync(dbPath)) return false
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'telegram_context_bindings'`,
      )
      .get()
    return Boolean(row)
  } finally {
    db.close()
  }
}

const needsManagerSync = (dbPath, telegramConfigPath) => {
  if (!dbPath || !telegramConfigPath || !fs.existsSync(dbPath)) return false
  const raw = parseConfigFile(telegramConfigPath)
  const mgr = raw?.managerBot
  if (!mgr || (!mgr.token && !mgr.tokenEnv)) return false
  const mgrId = String(mgr.id || 'manager')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const tbl = db
      .prepare(
        `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'telegram_bots'`,
      )
      .get()
    if (!tbl) return true
    const row = db
      .prepare(`SELECT 1 FROM telegram_bots WHERE bot_id = ?`)
      .get(mgrId)
    return !row
  } catch {
    return false
  } finally {
    db.close()
  }
}

const ensureTelegramDaemonReady = async ({
  conn,
  telegramConfigPath = null,
  bridgePluginPath = DEFAULT_BRIDGE_PLUGIN_PATH,
  forceRestart = false,
  noAutostart = false,
  eventsBin = 'events',
  execFileSyncImpl = execFileSync,
} = {}) => {
  const isUds = String(conn.endpoint).startsWith('unix://')
  const { updated } = isUds
    ? ensureDaemonTelegramConfigured({
        eventsHome: conn.eventsHome,
        telegramConfigPath,
        bridgePluginPath,
      })
    : { updated: false }

  try {
    await requestEventsApi({
      endpoint: conn.endpoint,
      token: conn.token,
      method: 'GET',
      reqPath: '/health',
    })
    if (
      isUds &&
      !noAutostart &&
      (forceRestart ||
        updated ||
        !hasBridgeTable(conn.dbPath) ||
        needsManagerSync(conn.dbPath, telegramConfigPath))
    ) {
      try {
        execFileSyncImpl(
          eventsBin,
          ['daemon', 'stop', '--dir', conn.eventsHome],
          { stdio: 'ignore' },
        )
      } catch {}
      execFileSyncImpl(
        eventsBin,
        ['daemon', 'start', '--dir', conn.eventsHome],
        { stdio: 'ignore' },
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

module.exports = {
  DEFAULT_BRIDGE_PLUGIN_PATH,
  resolveEventsEndpoint,
  requestEventsApi,
  createEventsClient,
  ensureDaemonTelegramConfigured,
  ensureTelegramDaemonReady,
}
