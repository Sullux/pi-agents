const defaultNet = require('node:net')
const defaultFs = require('node:fs')
const path = require('node:path')

const probeSocketAlive = (net, socketPath) =>
  new Promise((resolve) => {
    const probe = net.createConnection(socketPath)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => {
      probe.destroy()
      resolve(false)
    })
  })

const BridgeServer = ({
  net = defaultNet,
  fs = defaultFs,
  socketPath,
  core,
} = {}) => {
  let server = null
  let closed = false

  const start = async () => {
    const dir = path.dirname(socketPath)
    if (!fs.existsSync(dir) && fs.mkdirSync) {
      fs.mkdirSync(dir, { recursive: true })
    }

    if (fs.existsSync(socketPath)) {
      const alive = await probeSocketAlive(net, socketPath)
      if (alive) {
        throw new Error(
          `Control socket already active at ${socketPath}. Another session may be running.`,
        )
      }
      try {
        fs.unlinkSync(socketPath)
      } catch {}
    }

    server = net.createServer((socket) => {
      let buffer = ''
      let settled = false
      let cancelWaiter = () => {}

      const respond = (payload) => {
        if (settled) return
        settled = true
        try {
          if (!socket.destroyed) {
            socket.end(`${JSON.stringify(payload)}\n`)
          }
        } catch {}
      }

      const notify = (event) => {
        if (settled) return
        try {
          if (!socket.destroyed) {
            socket.write(`${JSON.stringify(event)}\n`)
          }
        } catch {}
      }

      socket.on('close', () => {
        if (!settled) {
          settled = true
          cancelWaiter()
        }
      })

      socket.on('error', () => {
        if (!settled) {
          settled = true
          cancelWaiter()
        }
      })

      socket.on('data', (chunk) => {
        if (settled) return
        buffer += chunk.toString('utf8')
        const idx = buffer.indexOf('\n')
        if (idx === -1) return
        const line = buffer.slice(0, idx).trim()
        if (!line) return
        let req
        try {
          req = JSON.parse(line)
        } catch {
          respond({ ok: false, error: 'Invalid JSON request.' })
          return
        }
        cancelWaiter = core.handleRequest(req, respond, notify) || (() => {})
      })
    })

    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  }

  const stop = async () => {
    if (closed) return
    closed = true
    core.shutdown()
    if (server) {
      await new Promise((resolve) => server.close(() => resolve()))
      server = null
    }
    try {
      if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath)
    } catch {}
  }

  return {
    start,
    stop,
  }
}

module.exports = {
  BridgeServer,
}
