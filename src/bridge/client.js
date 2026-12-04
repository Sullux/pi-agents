const defaultNet = require('node:net')

const ControlClient = ({ net = defaultNet, socketPath } = {}) => {
  const request = (payload, { timeoutMs = 0 } = {}) =>
    new Promise((resolve, reject) => {
      const socket = net.createConnection(socketPath)
      let buffer = ''
      let done = false
      let timer = null

      const finish = (err, res) => {
        if (done) return
        done = true
        if (timer) clearTimeout(timer)
        socket.destroy()
        if (err) reject(err)
        else resolve(res)
      }

      if (timeoutMs > 0) {
        timer = setTimeout(
          () =>
            finish(new Error(`Control request timed out after ${timeoutMs}ms`)),
          timeoutMs,
        )
      }

      socket.once('connect', () => {
        socket.write(`${JSON.stringify(payload)}\n`)
      })

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        const idx = buffer.indexOf('\n')
        if (idx === -1) return
        const line = buffer.slice(0, idx).trim()
        try {
          finish(null, JSON.parse(line))
        } catch (err) {
          finish(new Error(`Invalid JSON response from agent: ${err.message}`))
        }
      })

      socket.once('end', () => {
        if (!done) {
          if (buffer.trim()) {
            try {
              finish(null, JSON.parse(buffer.trim()))
              return
            } catch {}
          }
          finish(new Error('Agent control socket closed before responding.'))
        }
      })

      socket.once('error', (err) => {
        const msg =
          err.code === 'ENOENT' || err.code === 'ECONNREFUSED'
            ? `Agent is not running (control socket unavailable at ${socketPath}).`
            : err.message
        const wrapped = new Error(msg)
        wrapped.code = err.code
        finish(wrapped)
      })
    })

  const waitForSession = async ({
    targetSessionFile,
    timeoutMs = 5000,
    intervalMs = 50,
  } = {}) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const st = await request({ op: 'status' }, { timeoutMs: 1000 })
        if (
          st?.ok &&
          (!targetSessionFile || st.sessionFile === targetSessionFile)
        ) {
          return st
        }
      } catch {}
      await new Promise((r) => setTimeout(r, intervalMs))
    }
    throw new Error(
      `Timed out waiting for agent to switch to session ${targetSessionFile || ''}`.trim(),
    )
  }

  return {
    request,
    waitForSession,
  }
}

module.exports = {
  ControlClient,
}
