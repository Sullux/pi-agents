const os = require('node:os')
const path = require('node:path')
const { MemoryStore } = require('./store')

const VALUELESS_FLAGS = new Set([
  'json',
  'all',
  'full',
  'touch',
  'record-recall',
])

const VALUE_REQUIRED_FLAGS = new Set([
  'db',
  'key',
  'id',
  'kind',
  'context',
  'tags',
  'tag',
  'source',
  'session',
  'entry',
  'epoch',
  'confidence',
  'content',
  'reason',
  'limit',
  'lines',
  'mode',
  'min-score',
  'snippet-chars',
  'walk',
  'window',
  'before',
  'after',
  'prev',
  'next',
  'exclude-session-since',
])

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
        !VALUELESS_FLAGS.has(key) &&
        i + 1 < args.length &&
        (VALUE_REQUIRED_FLAGS.has(key) || !args[i + 1].startsWith('-'))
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
  const score = m.score !== undefined ? ` score=${m.score}` : ''
  const flag = m.forgotten ? ' (forgotten)' : ''
  const rangeNote = m.snippetRange?.truncated
    ? ` (lines ${m.snippetRange.startLine}-${m.snippetRange.endLine}/${m.snippetRange.totalLines}; run 'memory get ${m.key || m.id}' for full)`
    : m.slice
      ? ` (lines ${m.slice.startLine}-${m.slice.endLine}/${m.slice.totalLines})`
      : ''
  const prefix = m.isAnchor ? '* ' : ''
  return `${prefix}${m.id} (${m.kind}${key}${ctx}${tags}${score}${flag})${rangeNote}: ${m.content}`
}

const printHelp = (sink = console.log) => {
  sink(`
Usage: memory <command> [args...] [flags]

Commands:
  record "<text>"    Save a durable fact, preference, decision, pitfall, or episode
                       [--key <k>] [--kind fact|preference|decision|pitfall|episode|note]
                       [--context "<ctx>"] [--tags a,b] [--source explicit|episode|compaction]
                       [--session <id>] [--entry <id>] [--epoch <n>] [--json]
  update <id|key> "<text>"  Update an existing memory [--tags a,b] [--kind <k>] [--json]
  forget <id|key>    Mark a memory forgotten [--reason "<why>"] [--json]
  touch <id|key>     Record usefulness & reset recency [--reason "<why>"] [--json]
  search ["<query>"] Snippet-first FTS5 + recency/usefulness search
                       [--context "<ctx>"] [--kind <k>] [--tag <t>] [--tags a,b]
                       [--mode explicit|implicit] [--min-score <n>] [--snippet-chars <n>] [--full]
                       [--key <anchor> | --id <anchor>] [--walk <delta>] [--window <dur>]
                       [--before <ts|dur>] [--after <ts|dur>]
                       [--exclude-session-since <sid:ts>] [--record-recall] [--limit <n>] [--json]
  around <id|key>    Inspect chronological neighborhood around an anchor memory
                       [--before <dur>] [--after <dur>] [--prev <n>] [--next <n>]
                       [--context "<ctx>"] [--kind <k>] [--tag <t>] [--limit <n>] [--json]
  list               List active memories [--context "<ctx>"] [--kind <k>] [--tag <t>]
                       [--before <ts|dur>] [--after <ts|dur>] [--all] [--limit <n>] [--json]
  get <id|key>       Show full memory or line slice [--lines <start..end>] [--touch] [--json]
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
          source: flags.source ? String(flags.source) : 'explicit',
          sessionId: flags.session ? String(flags.session) : '',
          entryId: flags.entry ? String(flags.entry) : '',
          compactionEpoch: flags.epoch ? Number(flags.epoch) : 0,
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

      if (command === 'touch') {
        const [idOrKey] = positionals
        if (!idOrKey) {
          stderr('Usage: memory touch <id|key> [--reason "<why>"]')
          return 1
        }
        const touched = await store.touch(
          idOrKey,
          flags.reason ? String(flags.reason) : 'explicit',
        )
        if (!touched) {
          stderr(`Error: Memory '${idOrKey}' not found.`)
          return 1
        }
        if (flags.json) stdout(JSON.stringify(touched, null, 2))
        else stdout(`Touched ${formatMemoryLine(touched)}`)
        return 0
      }

      if (command === 'search' || command === 'find') {
        const query = positionals.join(' ')
        const items = store.search(query, {
          context: flags.context ? String(flags.context) : undefined,
          kind: flags.kind ? String(flags.kind) : undefined,
          tag: flags.tag ? String(flags.tag) : undefined,
          tags: parseTags(flags.tags) || [],
          source: flags.source ? String(flags.source) : undefined,
          mode: flags.mode ? String(flags.mode) : 'explicit',
          minScore:
            flags['min-score'] !== undefined ? Number(flags['min-score']) : 0,
          snippetChars: flags['snippet-chars']
            ? Number(flags['snippet-chars'])
            : 240,
          includeFull: Boolean(flags.full),
          anchor: flags.key
            ? String(flags.key)
            : flags.id
              ? String(flags.id)
              : undefined,
          walk: flags.walk ? String(flags.walk) : undefined,
          window: flags.window ? String(flags.window) : undefined,
          before: flags.before ? String(flags.before) : undefined,
          after: flags.after ? String(flags.after) : undefined,
          excludeSessionSince: flags['exclude-session-since']
            ? String(flags['exclude-session-since'])
            : undefined,
          limit: flags.limit ? Number(flags.limit) : 20,
        })
        if (flags['record-recall'] && items.length) {
          await store.markRecalled(
            items.map((i) => i.id),
            {
              ...(flags.session ? { sessionId: String(flags.session) } : {}),
              ...(flags.epoch !== undefined
                ? { compactionEpoch: Number(flags.epoch) }
                : {}),
            },
          )
        }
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

      if (command === 'around') {
        const [idOrKey] = positionals
        if (!idOrKey) {
          stderr('Usage: memory around <id|key> [--before 30m] [--after 30m]')
          return 1
        }
        const items = store.around(idOrKey, {
          before: flags.before ? String(flags.before) : '30m',
          after: flags.after ? String(flags.after) : '30m',
          ...(flags.prev !== undefined ? { prev: Number(flags.prev) } : {}),
          ...(flags.next !== undefined ? { next: Number(flags.next) } : {}),
          context: flags.context ? String(flags.context) : undefined,
          kind: flags.kind ? String(flags.kind) : undefined,
          tag: flags.tag ? String(flags.tag) : undefined,
          tags: parseTags(flags.tags) || [],
          limit: flags.limit ? Number(flags.limit) : 20,
        })
        if (!items) {
          stderr(`Error: Memory '${idOrKey}' not found.`)
          return 1
        }
        if (flags.json) stdout(JSON.stringify(items, null, 2))
        else {
          stdout(
            items.length
              ? items.map(formatMemoryLine).join('\n')
              : 'No surrounding memories.',
          )
        }
        return 0
      }

      if (command === 'list' || command === 'ls') {
        const items = store.list({
          context: flags.context ? String(flags.context) : undefined,
          kind: flags.kind ? String(flags.kind) : undefined,
          tag: flags.tag ? String(flags.tag) : undefined,
          tags: parseTags(flags.tags) || [],
          source: flags.source ? String(flags.source) : undefined,
          before: flags.before ? String(flags.before) : undefined,
          after: flags.after ? String(flags.after) : undefined,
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
          stderr('Usage: memory get <id|key> [--lines <start..end>]')
          return 1
        }
        let item = store.get(idOrKey, {
          lines: flags.lines ? String(flags.lines) : undefined,
        })
        if (!item) {
          stderr(`Error: Memory '${idOrKey}' not found.`)
          return 1
        }
        if (flags.touch) {
          await store.touch(item.id, 'get')
          item = store.get(item.id, {
            lines: flags.lines ? String(flags.lines) : undefined,
          })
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
