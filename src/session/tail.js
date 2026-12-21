const defaultFs = require('node:fs')
const { parseJsonlText } = require('./reader')

const readSliceUtf8 = (fs, filePath, start, end) => {
  const len = Math.max(0, end - start)
  if (!len) return ''
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(len)
    let total = 0
    while (total < len) {
      const read = fs.readSync(fd, buf, total, len - total, start + total)
      if (!read) break
      total += read
    }
    return buf.subarray(0, total).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

const tailSessionFile = async ({
  sessionFile,
  getSessionFile,
  count = 10,
  follow = false,
  onEntry,
  signal,
  fs = defaultFs,
  pollIntervalMs = 200,
} = {}) => {
  const resolveFile = () =>
    typeof getSessionFile === 'function' ? getSessionFile() : sessionFile

  let currentFile = resolveFile()
  let offset = 0
  let remainder = ''

  const loadInitial = (file) => {
    offset = 0
    remainder = ''
    if (!file || !fs.existsSync || !fs.existsSync(file)) return
    const stat = fs.statSync(file)
    const raw = fs.readFileSync(file, 'utf8')
    offset = Buffer.byteLength(raw, 'utf8')
    if (stat.size < offset) offset = stat.size
    const parsed = parseJsonlText(raw)
    const tail = count > 0 ? parsed.slice(-count) : []
    for (const item of tail) onEntry(item.entry, item)
  }

  loadInitial(currentFile)
  if (!follow) return

  const drainNew = () => {
    const nextFile = resolveFile()
    if (nextFile && nextFile !== currentFile) {
      currentFile = nextFile
      loadInitial(currentFile)
      return
    }
    if (!currentFile || !fs.existsSync || !fs.existsSync(currentFile)) return
    const stat = fs.statSync(currentFile)
    if (stat.size < offset) {
      offset = 0
      remainder = ''
    }
    if (stat.size === offset) return
    const chunk = readSliceUtf8(fs, currentFile, offset, stat.size)
    offset = stat.size
    const combined = remainder + chunk
    const parts = combined.split('\n')
    remainder = parts.pop() || ''
    for (const line of parts) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const entry = JSON.parse(trimmed)
        if (entry && typeof entry === 'object') {
          onEntry(entry, { entry })
        }
      } catch {}
    }
  }

  await new Promise((resolve) => {
    let closed = false
    let watcher = null
    let timer = null

    const stop = () => {
      if (closed) return
      closed = true
      if (timer) clearInterval(timer)
      if (watcher) {
        try {
          watcher.close()
        } catch {}
      }
      if (signal) signal.removeEventListener('abort', stop)
      process.removeListener('SIGINT', stop)
      process.removeListener('SIGTERM', stop)
      resolve()
    }

    const startWatcher = () => {
      if (watcher || !currentFile || !fs.existsSync(currentFile) || !fs.watch) {
        return
      }
      try {
        watcher = fs.watch(currentFile, () => drainNew())
        watcher.on('error', () => {
          try {
            watcher.close()
          } catch {}
          watcher = null
        })
      } catch {}
    }

    startWatcher()
    timer = setInterval(() => {
      startWatcher()
      drainNew()
    }, pollIntervalMs)

    if (signal) {
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}

module.exports = {
  tailSessionFile,
}
