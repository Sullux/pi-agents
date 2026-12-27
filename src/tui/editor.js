const path = require('node:path')
const defaultFs = require('node:fs')
const { spawn, spawnSync } = require('node:child_process')

const TERMINAL_EDITOR_BINS = new Set([
  'vi',
  'vim',
  'nvim',
  'nano',
  'pico',
  'micro',
  'joe',
  'hx',
  'helix',
  'kak',
  'ed',
  'ne',
  'mcedit',
])

const isTerminalEditor = (bin = '', args = []) => {
  const base = path.basename(String(bin || '')).toLowerCase()
  if (TERMINAL_EDITOR_BINS.has(base)) return true
  if (base === 'emacs' || base === 'emacsclient') {
    return args.some((a) => a === '-nw' || a === '-t' || a === '--tty')
  }
  return false
}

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
  fs = defaultFs,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  suspendTui = null,
} = {}) => {
  if (!filePath) return { ok: false, error: 'No file path provided.' }
  try {
    const dir = path.dirname(filePath)
    if (dir && fs.existsSync && !fs.existsSync(dir) && fs.mkdirSync) {
      fs.mkdirSync(dir, { recursive: true })
    }
  } catch {}

  const { bin, args } = resolveEditorCommand({ editorConfig, env, filePath })

  if (isTerminalEditor(bin, args) && typeof suspendTui === 'function') {
    const res = suspendTui(() =>
      spawnSyncImpl(bin, args, { stdio: 'inherit', env }),
    )
    if (res?.error) {
      return {
        ok: false,
        mode: 'terminal',
        bin,
        args,
        error: res.error.message,
      }
    }
    return {
      ok: res?.status === 0 || res?.status == null,
      mode: 'terminal',
      bin,
      args,
      status: res?.status ?? 0,
    }
  }

  const child = spawnImpl(bin, args, {
    detached: true,
    stdio: 'ignore',
    env,
  })
  child.unref?.()
  return { ok: true, mode: 'detached', bin, args, pid: child.pid || null }
}

module.exports = {
  isTerminalEditor,
  splitCommand,
  resolveEditorCommand,
  openInEditorAsync,
}
