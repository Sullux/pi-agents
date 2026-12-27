const { spawn } = require('node:child_process')

const splitCommand = (cmd = '') => {
  const parts = []
  let current = ''
  let quote = null
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        parts.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) parts.push(current)
  return parts
}

const resolveEditorCommand = ({
  editorConfig = null,
  env = process.env,
  filePath,
} = {}) => {
  const raw = editorConfig || env.VISUAL || env.EDITOR || 'vi'
  const template = String(raw).trim()
  const tokens = splitCommand(template)
  if (!tokens.length) return { bin: 'vi', args: [filePath] }
  let replaced = false
  const mapped = tokens.map((tok) => {
    if (tok.includes('%1')) {
      replaced = true
      return tok.replace(/%1/g, filePath)
    }
    return tok
  })
  if (!replaced && filePath) mapped.push(filePath)
  return { bin: mapped[0], args: mapped.slice(1) }
}

const openInEditorAsync = ({
  filePath,
  editorConfig = null,
  env = process.env,
  spawnImpl = spawn,
} = {}) => {
  if (!filePath) return { ok: false, error: 'No file path provided.' }
  const { bin, args } = resolveEditorCommand({ editorConfig, env, filePath })
  const child = spawnImpl(bin, args, {
    detached: true,
    stdio: 'ignore',
    env,
  })
  child.unref?.()
  return { ok: true, bin, args, pid: child.pid || null }
}

module.exports = {
  splitCommand,
  resolveEditorCommand,
  openInEditorAsync,
}
