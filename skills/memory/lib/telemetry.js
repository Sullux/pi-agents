const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
const os = require('node:os')
const path = require('node:path')

const readJsonSafe = (filePath) => {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

const resolveEventsSocketOrUrl = ({
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (env.PAGE_EVENTS_URL) {
    return { endpoint: env.PAGE_EVENTS_URL, token: env.PAGE_EVENTS_TOKEN || '' }
  }
  let eventsHome = env.PAGE_EVENTS_HOME
    ? path.resolve(env.PAGE_EVENTS_HOME)
    : null
  if (!eventsHome) {
    const cfgDir = path.join(homeDir, '.config', 'page')
    const sysCfg = readJsonSafe(path.join(cfgDir, 'config.json')) || {}
    const profiles = readJsonSafe(path.join(cfgDir, 'profiles.json')) || {}
    const activeName = env.PAGE_PROFILE || sysCfg.activeProfile || 'default'
    const entry = profiles[activeName]
    eventsHome = entry?.path
      ? path.join(entry.path, '.page', 'events')
      : path.join(homeDir, '.page', 'events')
  }
  const socketPath = path.resolve(
    env.PAGE_EVENTS_SOCKET || path.join(eventsHome, 'events.sock'),
  )
  if (!fs.existsSync(socketPath)) return null
  return {
    endpoint: `unix://${socketPath}`,
    token: env.PAGE_EVENTS_TOKEN || '',
  }
}

const postEventBestEffort = ({
  endpoint,
  token = '',
  event,
  timeoutMs = 400,
}) =>
  new Promise((resolve) => {
    try {
      const payloadStr = JSON.stringify(event)
      const headers = {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payloadStr),
      }
      if (token) headers.Authorization = `Bearer ${token}`
      let transport = http
      let opts
      if (String(endpoint).startsWith('unix://')) {
        opts = {
          socketPath: String(endpoint).slice('unix://'.length),
          path: '/events',
          method: 'POST',
          headers,
          timeout: timeoutMs,
        }
      } else {
        const parsed = new URL('/events', endpoint)
        transport = parsed.protocol === 'https:' ? https : http
        opts = {
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: parsed.pathname,
          method: 'POST',
          headers,
          timeout: timeoutMs,
        }
      }
      const req = transport.request(opts, (res) => {
        res.resume()
        resolve(res.statusCode < 400)
      })
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
      req.on('error', () => resolve(false))
      req.write(payloadStr)
      req.end()
    } catch {
      resolve(false)
    }
  })

const createMemoryTelemetry = ({
  enabled = true,
  emitImpl = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (!enabled) return async () => false
  if (typeof emitImpl === 'function') {
    return async (evt) => {
      try {
        await emitImpl(evt)
        return true
      } catch {
        return false
      }
    }
  }
  return async (evt) => {
    const target = resolveEventsSocketOrUrl({ env, homeDir })
    if (!target) return false
    return postEventBestEffort({
      endpoint: target.endpoint,
      token: target.token,
      event: evt,
    })
  }
}

module.exports = {
  resolveEventsSocketOrUrl,
  postEventBestEffort,
  createMemoryTelemetry,
}
