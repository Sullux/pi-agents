const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')

const requestJson = ({
  endpoint,
  token = '',
  method = 'GET',
  reqPath = '/health',
  body = null,
  timeoutMs = 5000,
}) =>
  new Promise((resolve, reject) => {
    const isUds = String(endpoint || '').startsWith('unix://')
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const payload = body !== null ? JSON.stringify(body) : null
    if (payload !== null) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(payload)
    }

    let transport = http
    let opts
    if (isUds) {
      opts = {
        socketPath: String(endpoint).slice('unix://'.length),
        path: reqPath,
        method,
        headers,
      }
    } else {
      const url = new URL(reqPath, endpoint)
      transport = url.protocol === 'https:' ? https : http
      opts = {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
      }
    }

    const req = transport.request(opts, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let parsed = null
        try {
          parsed = raw ? JSON.parse(raw) : null
        } catch {}
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(parsed)
          return
        }
        reject(
          new Error(
            parsed?.error ||
              parsed?.message ||
              `HTTP ${res.statusCode} ${reqPath}`,
          ),
        )
      })
    })
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Events API timeout (${reqPath})`))
    })
    req.on('error', reject)
    if (payload !== null) req.write(payload)
    req.end()
  })

const isEventsDaemonReachable = async ({ config, fsImpl = fs } = {}) => {
  if (!config?.endpoint) return false
  if (config.endpoint.startsWith('unix://')) {
    const sock = config.endpoint.slice('unix://'.length)
    if (!fsImpl.existsSync(sock)) return false
  }
  try {
    await requestJson({
      endpoint: config.endpoint,
      token: config.token,
      method: 'GET',
      reqPath: '/health',
      timeoutMs: 1200,
    })
    return true
  } catch {
    return false
  }
}

const subscribeEventsSse = ({
  endpoint,
  token = '',
  predicate = null,
  from = 'now',
  onEvent = () => {},
  onError = () => {},
  onOpen = () => {},
}) => {
  let closed = false
  let activeReq = null
  let reconnectTimer = null
  let lastFrom = from

  const connect = () => {
    if (closed) return
    const isUds = String(endpoint).startsWith('unix://')
    const headers = { Accept: 'text/event-stream' }
    if (token) headers.Authorization = `Bearer ${token}`
    const params = new URLSearchParams()
    if (predicate) params.set('predicate', JSON.stringify(predicate))
    if (lastFrom !== undefined && lastFrom !== null) {
      params.set('from', String(lastFrom))
    }
    const reqPath = `/subscribe?${params.toString()}`

    let transport = http
    let opts
    if (isUds) {
      opts = {
        socketPath: String(endpoint).slice('unix://'.length),
        path: reqPath,
        method: 'GET',
        headers,
      }
    } else {
      const url = new URL(reqPath, endpoint)
      transport = url.protocol === 'https:' ? https : http
      opts = {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers,
      }
    }

    const req = transport.request(opts, (res) => {
      if (res.statusCode >= 400) {
        onError(new Error(`SSE subscribe HTTP ${res.statusCode}`))
        res.resume()
        if (!closed) reconnectTimer = setTimeout(connect, 1500)
        return
      }
      onOpen()
      let buf = ''
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        const frames = buf.split(/\r?\n\r?\n/)
        buf = frames.pop() || ''
        for (const frame of frames) {
          const dataLines = []
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart())
            }
          }
          if (!dataLines.length) continue
          try {
            const evt = JSON.parse(dataLines.join('\n'))
            if (evt?.id) lastFrom = evt.id
            onEvent(evt)
          } catch {}
        }
      })
      res.on('end', () => {
        if (!closed) reconnectTimer = setTimeout(connect, 1000)
      })
    })
    req.on('error', (err) => {
      onError(err)
      if (!closed) reconnectTimer = setTimeout(connect, 1500)
    })
    req.end()
    activeReq = req
  }

  connect()
  return {
    close: () => {
      closed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      try {
        activeReq?.destroy?.()
      } catch {}
    },
  }
}

module.exports = {
  requestJson,
  isEventsDaemonReachable,
  subscribeEventsSse,
}
