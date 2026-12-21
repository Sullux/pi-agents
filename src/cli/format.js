const { formatEntry } = require('../session/formatter')

const handleFormatCommand = async ({
  flags,
  stdin = process.stdin,
  stdout,
}) => {
  const formatOpts = {
    noThinking: Boolean(flags['no-thinking']),
    compactTools: Boolean(flags['compact-tools']),
    full: Boolean(flags.full),
    plain: Boolean(flags.plain),
  }

  await new Promise((resolve, reject) => {
    let buffer = ''
    stdin.setEncoding('utf8')

    const emitLine = (raw) => {
      const line = raw.trim()
      if (!line) return
      try {
        const entry = JSON.parse(line)
        const formatted = formatEntry(entry, formatOpts)
        if (formatted) stdout(formatted)
      } catch {}
    }

    stdin.on('data', (chunk) => {
      buffer += chunk
      const parts = buffer.split('\n')
      buffer = parts.pop() || ''
      for (const line of parts) emitLine(line)
    })

    stdin.on('end', () => {
      if (buffer.trim()) emitLine(buffer)
      resolve()
    })

    stdin.on('error', reject)
    stdin.resume()
  })

  return 0
}

module.exports = {
  handleFormatCommand,
}
