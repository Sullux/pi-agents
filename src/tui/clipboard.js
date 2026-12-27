const { execFileSync } = require('node:child_process')

const CLIPBOARD_COMMANDS = [
  ['wl-paste', ['--no-newline']],
  ['xclip', ['-o', '-selection', 'clipboard']],
  ['xsel', ['-ob']],
  ['pbpaste', []],
]

const ClipboardReader =
  (execFileSyncImpl = execFileSync) =>
  () => {
    for (const [cmd, args] of CLIPBOARD_COMMANDS) {
      try {
        const out = execFileSyncImpl(cmd, args, {
          encoding: 'utf8',
          timeout: 800,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        if (typeof out === 'string' && out.length > 0) return out
      } catch {}
    }
    return ''
  }

module.exports = {
  CLIPBOARD_COMMANDS,
  ClipboardReader,
  readClipboardText: ClipboardReader(),
}
