const os = require('node:os')
const path = require('node:path')
const { TimerStore } = require('./store')
const { parseDueAt } = require('./duration')
const { runDuePass, ensureWatcherRunning, watchTimers } = require('./watcher')
const {
  createEventsTimerStore,
  ensureEventsBusReady,
  resolveEventsConnection,
} = require('./eventsBridge')

const shellQuote = (str) => `'${String(str).replace(/'/g, `'\\''`)}'`

const parseTimerArgs = (argv = []) => {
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
  const valueless = new Set([
    'json',
    'all',
    'stay',
    'no-watch',
    'standalone',
    'no-autostart',
  ])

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

const resolveTimerDbPath = ({
  flags = {},
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (flags.db) return path.resolve(String(flags.db))
  if (env.PAGE_TIMER_DB) return path.resolve(env.PAGE_TIMER_DB)
  if (env.PAGE_AGENT_HOME) {
    return path.join(path.resolve(env.PAGE_AGENT_HOME), 'timers', 'timers.db')
  }
  return path.join(homeDir, '.config', 'page', 'timers.db')
}

const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const buildFollowCmd = ({ agent, context, msg, pageBin = 'page' }) => {
  const parts = [pageBin, `agents.${toSlug(agent) || agent}`, 'follow']
  if (context) parts.push('--context', shellQuote(context))
  parts.push(shellQuote(msg))
  return parts.join(' ')
}

const parseEventSpec = (rawType = '', rawPayload = null) => {
  const str = String(rawType || '').trim()
  const atIdx = str.lastIndexOf('@')
  const type = atIdx > 0 ? str.slice(0, atIdx) : str
  const version = atIdx > 0 ? str.slice(atIdx + 1) : '1.0.0'
  const payload = rawPayload ? JSON.parse(String(rawPayload)) : {}
  return { type, version, payload }
}

const printHelp = (sink = console.log) => {
  sink(`
Usage: timer <command> [args...] [flags]

Commands:
  set       Schedule a one-shot, interval, or cron timer
              (--in <dur> | --at <iso> | --every <dur> | --cron "<expr>")
              (--cmd "<shell>" | --follow <agent> [--context "<ctx>"] --msg "<text>" | --event <type[@ver]> [--payload '<json>'])
              [--id <id>] [--label <label>] [--if-missed fire|skip] [--no-watch] [--json]
  list      List active/paused timers (--all, --json)
  cancel    Cancel a timer by id (--reason "<why>")
  pause     Pause an active timer
  resume    Resume a paused timer (--in <dur> | --at <iso>)
  log       Show recent schedule events (--limit <n>, --json)
  tick      Execute due timers once (standalone --db mode)
  watch     Run standalone watcher (--db mode; unified mode runs inside events daemon)

Backend flags:
  --events-dir <path>  Override profile events directory (default: active profile .page/events)
  --endpoint <url>     Override events daemon endpoint (unix://... or http(s)://...)
  --db <path>          Use standalone local SQLite DB instead of profile events daemon
  --standalone         Force standalone local SQLite DB mode
`)
}

const TimerCli = ({
  storeFactory = null,
  ensureWatcher = null,
  watchImpl = watchTimers,
  ensureEventsReady = ensureEventsBusReady,
  eventsStoreFactory = createEventsTimerStore,
  scriptPath = path.resolve(__dirname, '../scripts/timer.js'),
  now = Date.now,
  env = process.env,
  homeDir = os.homedir(),
  stdout = console.log,
  stderr = console.error,
} = {}) => {
  const run = async (argv = process.argv.slice(2)) => {
    const { command, positionals, flags } = parseTimerArgs(argv)
    if (command === 'help') {
      printHelp(stdout)
      return 0
    }

    const useStandalone = Boolean(
      flags.db ||
      flags.standalone ||
      env.PAGE_TIMER_DB ||
      storeFactory ||
      ensureWatcher ||
      command === 'watch' ||
      command === 'tick',
    )

    const dbPath = resolveTimerDbPath({ flags, env, homeDir })

    if (command === 'watch') {
      await watchImpl({
        dbPath,
        stay: Boolean(flags.stay),
        now,
        storeFactory: storeFactory || TimerStore,
      })
      return 0
    }

    let store
    if (useStandalone) {
      store = (storeFactory || TimerStore)({ dbPath, now })
    } else {
      const conn = resolveEventsConnection({
        eventsDir: flags['events-dir'] || null,
        endpointFlag: flags.endpoint || null,
        tokenFlag: flags.token || null,
        env,
        homeDir,
      })
      if (!flags['no-autostart']) {
        await ensureEventsReady({
          conn,
          eventsBin: flags['events-bin'] || 'events',
        })
      }
      store = eventsStoreFactory({ conn, now })
    }

    try {
      if (command === 'set') {
        let cmd = flags.cmd ? String(flags.cmd) : ''
        let follow = flags.follow ? String(flags.follow) : ''
        let msg = flags.msg ? String(flags.msg) : ''
        let targetEvent = null

        if (flags.event) {
          targetEvent = parseEventSpec(flags.event, flags.payload)
        } else if (!cmd && follow) {
          msg = msg || positionals.join(' ')
          if (!msg) {
            stderr('Error: --follow requires --msg "<text>"')
            return 1
          }
        } else if (!cmd) {
          stderr(
            'Error: specify --cmd "<shell>", --follow <agent> --msg "<text>", or --event <type>',
          )
          return 1
        }

        let due
        try {
          due = parseDueAt({
            inDelay: flags.in,
            at: flags.at,
            every: flags.every,
            cron: flags.cron,
            now: now(),
          })
        } catch (err) {
          stderr(`Error: ${err.message}`)
          return 1
        }

        const timer = await store.schedule({
          ...(flags.id ? { id: String(flags.id) } : {}),
          label: flags.label ? String(flags.label) : '',
          dueAt: due.dueAt,
          intervalMs: due.intervalMs,
          cron: due.cron,
          cmd,
          follow,
          context: flags.context ? String(flags.context) : '',
          message: msg,
          targetEvent,
          missedPolicy: flags['if-missed'] === 'skip' ? 'skip' : 'fire',
        })

        if (useStandalone && !flags['no-watch']) {
          ;(ensureWatcher || ensureWatcherRunning)({ dbPath, scriptPath })
        }

        if (flags.json) {
          stdout(JSON.stringify(timer, null, 2))
        } else {
          const iso = new Date(timer.dueAt).toISOString()
          stdout(
            `Scheduled timer '${timer.id}' for ${iso}${timer.label ? ` (${timer.label})` : ''}`,
          )
        }
        return 0
      }

      if (command === 'list' || command === 'ls') {
        const items = store.list({ includeAll: Boolean(flags.all) })
        if (flags.json) {
          stdout(JSON.stringify(items, null, 2))
          return 0
        }
        if (!items.length) {
          stdout('No timers.')
          return 0
        }
        stdout(
          items
            .map(
              (t) =>
                `${t.id} [${t.status}] due=${t.dueAt ? new Date(t.dueAt).toISOString() : '-'} fires=${t.fireCount}${t.label ? ` (${t.label})` : ''} -> ${t.cmd}`,
            )
            .join('\n'),
        )
        return 0
      }

      if (command === 'cancel') {
        const [id] = positionals
        if (!id) {
          stderr('Usage: timer cancel <id> [--reason "<why>"]')
          return 1
        }
        const cancelled = await store.cancel(
          id,
          flags.reason ? String(flags.reason) : '',
        )
        if (!cancelled) {
          stderr(`Error: Timer '${id}' not found.`)
          return 1
        }
        stdout(`Cancelled timer '${id}'`)
        return 0
      }

      if (command === 'pause') {
        const [id] = positionals
        if (!id) {
          stderr('Usage: timer pause <id>')
          return 1
        }
        const paused = await store.pause(id)
        if (!paused) {
          stderr(`Error: Timer '${id}' not found.`)
          return 1
        }
        stdout(`Paused timer '${id}'`)
        return 0
      }

      if (command === 'resume') {
        const [id] = positionals
        if (!id) {
          stderr('Usage: timer resume <id> [--in <dur> | --at <iso>]')
          return 1
        }
        let dueAt = null
        if (flags.in || flags.at) {
          try {
            dueAt = parseDueAt({
              inDelay: flags.in,
              at: flags.at,
              now: now(),
            }).dueAt
          } catch (err) {
            stderr(`Error: ${err.message}`)
            return 1
          }
        }
        const resumed = await store.resume(id, dueAt)
        if (!resumed) {
          stderr(`Error: Timer '${id}' not found.`)
          return 1
        }
        if (useStandalone && !flags['no-watch']) {
          ;(ensureWatcher || ensureWatcherRunning)({ dbPath, scriptPath })
        }
        stdout(`Resumed timer '${id}'`)
        return 0
      }

      if (command === 'log') {
        const limit = flags.limit ? Number(flags.limit) : 25
        const events = await store.history(limit)
        if (flags.json) {
          stdout(JSON.stringify(events, null, 2))
          return 0
        }
        stdout(
          events
            .map(
              (e) =>
                `${e.id} ${new Date(e.timestamp).toISOString()} ${e.type} ${JSON.stringify(e.payload)}`,
            )
            .join('\n') || 'No schedule events.',
        )
        return 0
      }

      if (command === 'tick') {
        const results = await runDuePass({ store, now })
        if (flags.json) stdout(JSON.stringify(results, null, 2))
        else stdout(`Processed ${results.length} due timer(s).`)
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
  TimerCli,
  parseTimerArgs,
  resolveTimerDbPath,
  buildFollowCmd,
}
