const VALUELESS_LONG = new Set([
  'force',
  'kill',
  'await',
  'json',
  'cancel',
  'clear-queue',
  'all',
  'global',
  'stream-events',
  'running',
  'purge',
  'use',
  'from-start',
  'no-thinking',
  'compact-tools',
  'full',
  'plain',
  'once',
  'config',
  'symlink',
  'lineage',
  'interactive',
  'follow',
  'help',
])

const SHORT_VALUE_FLAGS = new Set(['p', 'n'])

const parseArgs = (argv = []) => {
  const args = [...argv]
  if (
    !args.length ||
    args.includes('--help') ||
    args.includes('-h') ||
    args[0] === 'help'
  ) {
    return { command: 'help', positionals: [], flags: {} }
  }

  const positionals = []
  const flags = {}

  let i = 0
  while (i < args.length) {
    const item = args[i]
    if (item === '--') {
      positionals.push(...args.slice(i + 1))
      break
    }
    if (item.startsWith('--')) {
      const key = item.slice(2)
      if (key.includes('=')) {
        const eq = key.indexOf('=')
        flags[key.slice(0, eq)] = key.slice(eq + 1)
        i += 1
      } else if (
        !VALUELESS_LONG.has(key) &&
        i + 1 < args.length &&
        !args[i + 1].startsWith('-')
      ) {
        flags[key] = args[i + 1]
        i += 2
      } else {
        flags[key] = true
        i += 1
      }
    } else if (item.startsWith('-') && item.length > 1) {
      const short = item.slice(1)
      if (short.includes('=')) {
        const eq = short.indexOf('=')
        flags[short.slice(0, eq)] = short.slice(eq + 1)
        i += 1
      } else if (SHORT_VALUE_FLAGS.has(short[0])) {
        const key = short[0]
        if (short.length > 1) {
          flags[key] = short.slice(1)
          i += 1
        } else if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
          flags[key] = args[i + 1]
          i += 2
        } else {
          flags[key] = true
          i += 1
        }
      } else {
        for (const ch of short) flags[ch] = true
        i += 1
      }
    } else {
      positionals.push(item)
      i += 1
    }
  }

  const command = positionals.shift() || 'help'
  return { command, positionals, flags }
}

module.exports = {
  parseArgs,
}
