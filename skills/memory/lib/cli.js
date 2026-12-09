const os = require('node:os')
const path = require('node:path')
const { MemoryStore } = require('./store')

const parseMemoryArgs = (argv = []) => {
  const args = [...argv]
  if (
    !args.length ||
    args.includes('--help') ||
    args.includes('-h') ||
    args[0] === 'help'
  ) {
    return { command: 'help', positionals: [], flags: {} }
  }
  const command = args.shift()
  const positionals = []
  const flags = {}
  const valueless = new Set(['json', 'all'])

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
        const idx = key.indexOf('=')
        flags[key.slice(0, idx)] = key.slice(idx + 1)
        i += 1
      } else if (
        !valueless.has(key) &&
        i + 1 < args.length &&
        !args[i + 1].startsWith('-')
      ) {
        flags[key] = args[i + 1]
        i += 2
      } else {
        flags[key] = true
        i += 1
      }
    } else {
      positionals.push(item)
      i += 1
    }
  }

  return { command, positionals, flags }
}

const resolveMemoryDbPath = ({
  flags = {},
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (flags.db) return path.resolve(String(flags.db))
  if (env.PAGE_MEMORY_DB) return path.resolve(env.PAGE_MEMORY_DB)
  if (env.PAGE_AGENT_HOME) {
    return path.join(path.resolve(env.PAGE_AGENT_HOME), 'memory', 'memory.db')
  }
  return path.join(homeDir, '.config', 'page', 'memory.db')
}

const parseTags = (raw) =>
  raw
    ? String(raw)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined

const formatMemoryLine = (m) => {
  const tags = m.tags?.length ? ` [${m.tags.join(', ')}]` : ''
  const key = m.key ? ` key=${m.key}` : ''
  const ctx = m.context ? ` ctx="${m.context}"` : ''
  const flag = m.forgotten ? ' (forgotten)' : ''
  return `${m.id} (${m.kind}${key}${ctx}${tags}${flag}): ${m.content}`
}

const printHelp = (sink = console.log) => {
  sink(`
Usage: memory <command> [args...] [flags]

Commands:
  record "<text>"    Save a durable fact, preference, decision, or episode
                       [--key <k>] [--kind fact|preference|decision|episode|note]
                       [--context "<ctx>"] [--tags a,b] [--source <s>] [--json]
  update <id|key> "<text>"  Update an existing memory [--tags a,b] [--kind <k>] [--json]
  forget <id|key>    Mark a memory forgotten [--reason "<why>"] [--json]
  search "<query>"   Full-text search (SQLite FTS5) [--context "<ctx>"] [--kind <k>] [--tag <t>] [--limit <n>] [--json]
  list               List active memories [--context "<ctx>"] [--kind <k>] [--tag <t>] [--all] [--limit <n>] [--json]
  get <id|key>       Show a single memory [--json]
  export             Render active memories as Markdown [--context "<ctx>"]
  log                Show recent memory events [--limit <n>] [--json]

Storage flags:
  --db <path>        Override SQLite DB (default: $PAGE_AGENT_HOME/memory/memory.db or ~/.config/page/memory.db)
`)
}

const MemoryCli = ({
  storeFactory = MemoryStore,
  now = Date.now,
  env = process.env,
  homeDir = os.homedir(),
  stdout = console.log,
  stderr = console.error,
} = {}) => {
  const run = async (argv = process.argv.slice(2)) => {
    const { command, positionals, flags } = parseMemoryArgs(argv)
    if (command === 'help') {
      printHelp(stdout)
      return 0
    }

    const dbPath = resolveMemoryDbPath({ flags, env, homeDir })
    const store = storeFactory({ dbPath, now })

    try {
      if (command === 'record' || command === 'add' || command === 'save') {
        const content = flags.content || positionals.join(' ')
        if (!content || !String(content).trim()) {
          stderr(
            'Usage: memory record "<text>" [--key <k>] [--kind <k>] [--context "<ctx>"] [--tags a,b]',
          )
          return 1
        }
        const item = await store.record({
          ...(flags.id ? { id: String(flags.id) } : {}),
          key: flags.key ? String(flags.key) : null,
          kind: flags.kind ? String(flags.kind) : 'fact',
          context: flags.context ? String(flags.context) : '',
          tags: parseTags(flags.tags) || [],
          content,
          source: flags.source ? String(flags.source) : '',
          ...(flags.confidence !== undefined
            ? { confidence: Number(flags.confidence) }
            : {}),
        })
        if (flags.json) stdout(JSON.stringify(item, null, 2))
        else stdout(`Recorded ${formatMemoryLine(item)}`)
        return 0
      }

      if (command === 'update') {
        const [idOrKey, ...rest] = positionals
        const content = flags.content || rest.join(' ')
        if (!idOrKey) {
          stderr('Usage: memory update <id|key> "<text>"')
          return 1
        }
        const updated = await store.update(idOrKey, {
          ...(content ? { content } : {}),
          ...(flags.kind ? { kind: String(flags.kind) } : {}),
          ...(flags.context !== undefined
            ? { context: String(flags.context) }
            : {}),
          ...(flags.tags !== undefined ? { tags: parseTags(flags.tags) } : {}),
        })
        if (!updated) {
          stderr(`Error: Memory '${idOrKey}' not found.`)
          return 1
        }
        if (flags.json) stdout(JSON.stringify(updated, null, 2))
        else stdout(`Updated ${formatMemoryLine(updated)}`)
        return 0
      }

      if (command === 'forget' || command === 'delete' || command === 'rm') {
        const [idOrKey] = positionals
        if (!idOrKey) {
          stderr('Usage: memory forget <id|key> [--reason "<why>"]')
          return 1
        }
        const forgotten = await store.forget(
          idOrKey,
          flags.reason ? String(flags.reason) : '',
        )
        if (!forgotten) {
          stderr(`Error: Memory '${idOrKey}' not found.`)
          return 1
        }
        if (flags.json) stdout(JSON.stringify(forgotten, null, 2))
        else stdout(`Forgot memory '${forgotten.id}'`)
        return 0
      }

      if (command === 'search' || command === 'find') {
        const query = positionals.join(' ')
        const items = store.search(query, {
          context: flags.context ? String(flags.context) : undefined,
          kind: flags.kind ? String(flags.kind) : undefined,
          tag: flags.tag ? String(flags.tag) : undefined,
          limit: flags.limit ? Number(flags.limit) : 20,
        })
        if (flags.json) stdout(JSON.stringify(items, null, 2))
        else {
          stdout(
            items.length
              ? items.map(formatMemoryLine).join('\n')
              : 'No matching memories.',
          )
        }
        return 0
      }

      if (command === 'list' || command === 'ls') {
        const items = store.list({
          context: flags.context ? String(flags.context) : undefined,
          kind: flags.kind ? String(flags.kind) : undefined,
          tag: flags.tag ? String(flags.tag) : undefined,
          includeForgotten: Boolean(flags.all),
          limit: flags.limit ? Number(flags.limit) : 50,
        })
        if (flags.json) stdout(JSON.stringify(items, null, 2))
        else {
          stdout(
            items.length
              ? items.map(formatMemoryLine).join('\n')
              : 'No memories.',
          )
        }
        return 0
      }

      if (command === 'get') {
        const [idOrKey] = positionals
        if (!idOrKey) {
          stderr('Usage: memory get <id|key>')
          return 1
        }
        const item = store.get(idOrKey)
        if (!item) {
          stderr(`Error: Memory '${idOrKey}' not found.`)
          return 1
        }
        if (flags.json) stdout(JSON.stringify(item, null, 2))
        else stdout(formatMemoryLine(item))
        return 0
      }

      if (command === 'export') {
        const items = store.list({
          context: flags.context ? String(flags.context) : undefined,
          limit: flags.limit ? Number(flags.limit) : 200,
        })
        const lines = ['# Agent Memory', '']
        for (const m of items) {
          const meta = [
            m.kind,
            m.key ? `key: ${m.key}` : '',
            m.context ? `context: ${m.context}` : '',
          ]
            .filter(Boolean)
            .join(', ')
          lines.push(`- **${m.id}** (${meta}): ${m.content}`)
        }
        stdout(lines.join('\n'))
        return 0
      }

      if (command === 'log') {
        const limit = flags.limit ? Number(flags.limit) : 25
        const events = store.history(limit)
        if (flags.json) stdout(JSON.stringify(events, null, 2))
        else {
          stdout(
            events
              .map(
                (e) =>
                  `${e.id} ${new Date(e.timestamp).toISOString()} ${e.type} ${JSON.stringify(e.payload)}`,
              )
              .join('\n') || 'No memory events.',
          )
        }
        return 0
      }

      printHelp(stdout)
      return 1
    } finally {
      await store.close()
    }
  }

  return { run }
}

module.exports = {
  MemoryCli,
  parseMemoryArgs,
  resolveMemoryDbPath,
}
