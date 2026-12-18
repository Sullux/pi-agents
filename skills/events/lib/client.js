const http = require('node:http')
const https = require('node:https')

const parseEndpoint = (endpoint = '') => {
  const raw = String(endpoint || '').trim()
  if (raw.startsWith('unix://')) {
    return { kind: 'uds', socketPath: raw.slice('unix://'.length) }
  }
  if (raw.startsWith('/')) {
    return { kind: 'uds', socketPath: raw }
  }
  const url = new URL(raw)
  return {
    kind: url.protocol === 'https:' ? 'https' : 'http',
    url,
  }
}

const isLocalUdsEndpoint = (endpoint = '') =>
  parseEndpoint(endpoint).kind === 'uds'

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

const EventsClient = ({ endpoint, token = '' } = {}) => {
  const target = parseEndpoint(endpoint)

  const requestJson = ({ method = 'GET', pathAndQuery, body = null }) =>
    new Promise((resolve, reject) => {
      const headers = {}
      if (token) headers.Authorization = `Bearer ${token}`
      let payloadStr = null
      if (body !== null && body !== undefined) {
        payloadStr = JSON.stringify(body)
        headers['Content-Type'] = 'application/json'
        headers['Content-Length'] = Buffer.byteLength(payloadStr)
      }

      const { transport, options } = buildRequestOptions({
        target,
        pathAndQuery,
        method,
        headers,
      })

      const req = transport.request(options, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed = null
          try {
            parsed = text ? JSON.parse(text) : {}
          } catch {
            parsed = { raw: text }
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ statusCode: res.statusCode, data: parsed })
          } else {
            const err = new Error(
              parsed?.error ||
                `HTTP ${res.statusCode} on ${method} ${pathAndQuery}`,
            )
            err.statusCode = res.statusCode
            err.data = parsed
            reject(err)
          }
        })
      })

      req.on('error', reject)
      if (payloadStr !== null) req.write(payloadStr)
      req.end()
    })

  const health = async () => {
    const res = await requestJson({ method: 'GET', pathAndQuery: '/health' })
    return res.data
  }

  const emit = async (eventOrBatch) => {
    const res = await requestJson({
      method: 'POST',
      pathAndQuery: '/events',
      body: eventOrBatch,
    })
    return res.data
  }

  const query = async ({
    predicate = null,
    type = null,
    cursor = '',
    limit = 100,
  } = {}) => {
    const qs = new URLSearchParams()
    if (cursor) qs.set('cursor', cursor)
    if (limit) qs.set('limit', String(limit))
    let effPred = predicate
    if (type && (type.includes('*') || type.includes('?'))) {
      const typePred = { '.type': { match: type } }
      effPred = effPred ? { every: [typePred, effPred] } : typePred
    } else if (type) {
      qs.set('type', type)
    }
    if (effPred && Object.keys(effPred).length > 0) {
      qs.set('predicate', JSON.stringify(effPred))
    }
    const res = await requestJson({
      method: 'GET',
      pathAndQuery: `/events?${qs.toString()}`,
    })
    return res.data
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
      if (lastEventId) {
        qs.set('cursor', lastEventId)
      } else if (from) {
        qs.set('from', from)
      }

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
          const err = new Error(
            `SSE subscribe failed with HTTP ${res.statusCode}`,
          )
          onError(err)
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
        onError(err)
        if (!stopped && reconnectMs > 0) {
          reconnectTimer = setTimeout(connect, reconnectMs)
        }
      })

      req.end()
      activeReq = req
    }

    connect()

    return {
      close: () => {
        stopped = true
        if (reconnectTimer) clearTimeout(reconnectTimer)
        if (activeReq) {
          try {
            activeReq.destroy()
          } catch {}
        }
      },
      getLastEventId: () => lastEventId,
    }
  }

  return {
    endpoint,
    isUds: target.kind === 'uds',
    health,
    emit,
    query,
    subscribe,
  }
}

module.exports = {
  parseEndpoint,
  isLocalUdsEndpoint,
  EventsClient,
}
