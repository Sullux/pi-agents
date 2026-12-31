const fs = require('node:fs')
const path = require('node:path')
const { EventsClient } = require('./client')
const { deriveAgentChannelId, sendAgentMessage } = require('./coms')
const { getAgentInboxStatus, setAgentInboxEnabled } = require('./agentInbox')
const { loadEventsConfig } = require('./config')
const {
  daemonStatus,
  ensureDaemonReady,
  runDaemonForeground,
  startDaemonBackground,
  stopDaemon,
} = require('./daemonManager')
const {
  addHook,
  dispatchHookEvent,
  loadHooks,
  removeHook,
  routerStatus,
  runRouterForeground,
  startRouterBackground,
  stopRouter,
  ensureRouterIfHooks,
} = require('./hooks')
const { describeHookTarget } = require('./manifests')
const {
  buildEventPredicate,
  parseScalar,
  parseTypeAndVersion,
} = require('./predicate')

const VALUE_REQUIRED_FLAGS = new Set([
  'dir',
  'profile',
  'config',
  'endpoint',
  'token',
  'host',
  'port',
  'type',
  'version',
  'payload',
  'dedup',
  'partition',
  'cursor',
  'limit',
  'predicate',
  'where',
  'data',
  'id',
  'from',
  'follow',
  'context',
  'prompt',
  'forward',
  'forward-token',
  'exec',
  'page-bin',
  'to',
  'thread',
  'title',
  'reply-to',
  'for-agent',
])

const MULTI_VALUE_FLAGS = new Set(['where', 'data'])
const VALUELESS_FLAGS = new Set([
  'help',
  'json',
  'stdin',
  'foreground',
  'once',
  'no-autostart',
  'all',
])

const parseEventsArgs = (argv = []) => {
  const positionals = []
  const flags = {}
  const pushFlag = (key, val) => {
    if (MULTI_VALUE_FLAGS.has(key)) {
      flags[key] = flags[key] || []
      flags[key].push(val)
    } else {
      flags[key] = val
    }
  }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq !== -1) {
        pushFlag(token.slice(2, eq), token.slice(eq + 1))
      } else {
        const key = token.slice(2)
        const next = argv[i + 1]
        if (
          !VALUELESS_FLAGS.has(key) &&
          next !== undefined &&
          (VALUE_REQUIRED_FLAGS.has(key) || !next.startsWith('-'))
        ) {
          pushFlag(key, next)
          i++
        } else {
          flags[key] = true
        }
      }
    } else if (token === '-h') {
      flags.help = true
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

const HELP_TEXT = `Usage: events <command> [options]

Commands:
  daemon <start|stop|status>      Manage profile-scoped event-engine daemon (UDS + optional TCP/SSE)
    [--host <ip>] [--port <n>] [--token <secret>] [--foreground]
  emit <type[@version]>           Publish an event onto the bus (auto-starts local UDS daemon)
    [--payload <json> | --data k=v | --stdin] [--dedup <id>] [--partition <key>]
  msg <to> "<text>"               Send structured coms inter-agent message (coms.interaction.emitted)
    [--from <agent>] [--to <agent>] [--thread <convId>] [--title <t>] [--reply-to <id>]
  query                           Read historical events (no side effects)
    [--type <t[@v]>] [--where k=v] [--predicate <json>] [--cursor <id>] [--limit 100]
  subscribe                       Stream live/replayed events via SSE
    [--id <name>] [--type <t[@v]>] [--where k=v] [--predicate <json>] [--from now|0|<cursor>]
    [--follow <agent> [--context <ctx>]] [--forward <url>] [--exec <cmd>] [--once]
  hooks <add|list|remove>         Persist durable event -> agent/forward/exec subscriptions
    [--for-agent <agent>]
  inbox <status|enable|disable> [<agent>]
    Manage an agent's async event-bus message inbox hook [--context <ctx>]
  router <start|stop|status>      Run persistent hooks over SSE (--foreground optional)

Global Options:
  --dir <path>       Events directory override (default: active profile .page/events)
  --profile <name>   Select page profile
  --endpoint <url>   Target unix:///path.sock or http(s)://host:port
  --token <secret>   Bearer token for remote HTTP endpoints
  --json             JSON output
`

const parseDataEntries = (entries = []) => {
  const out = {}
  for (const raw of entries) {
    const str = String(raw || '')
    const eq = str.indexOf('=')
    if (eq <= 0) throw new Error(`Invalid --data "${str}" (expected key=value)`)
    const key = str.slice(0, eq).trim()
    const val = str.slice(eq + 1).trim()
    out[key] = parseScalar(val)
  }
  return out
}

const EventsCli = ({
  env = process.env,
  stdout = (s) => process.stdout.write(s),
  stderr = (s) => process.stderr.write(s),
  stdinRead = () => fs.readFileSync(0, 'utf8'),
  scriptPath = path.resolve(__dirname, '../scripts/events.js'),
  clientFactory = EventsClient,
  execImpl,
} = {}) => {
  const run = async (argv = []) => {
    const { positionals, flags } = parseEventsArgs(argv)
    const cmd = positionals[0]
    if (!cmd || flags.help || cmd === 'help') {
      stdout(HELP_TEXT)
      return 0
    }

    const config = loadEventsConfig({
      dirFlag: flags.dir || null,
      profileFlag: flags.profile || null,
      configPath: flags.config || null,
      endpointFlag: flags.endpoint || null,
      tokenFlag: flags.token || null,
      env,
    })

    const client = clientFactory({
      endpoint: config.endpoint,
      token: config.token,
    })

    if (cmd === 'daemon') {
      const sub = positionals[1] || 'status'
      if (sub === 'status') {
        const res = await daemonStatus({ config, clientFactory })
        stdout(
          flags.json
            ? `${JSON.stringify(res, null, 2)}\n`
            : `${res.running ? 'running' : 'stopped'} (${res.endpoint}${res.pid ? `, pid=${res.pid}` : ''})\n`,
        )
        return res.running ? 0 : 1
      }
      if (sub === 'stop') {
        stopRouter({ config })
        const res = await stopDaemon({ config, clientFactory })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `${res.stopped ? `Stopped daemon (pid=${res.pid})` : `Not running (${res.reason})`}\n`,
        )
        return 0
      }
      if (sub === 'start') {
        if (flags.foreground) {
          const { stop } = await runDaemonForeground({
            config,
            host: flags.host || null,
            port: flags.port !== undefined ? Number(flags.port) : undefined,
            token: flags.token || null,
          })
          stdout(`Events daemon listening at ${config.endpoint}\n`)
          return new Promise((resolve) => {
            const onSig = async () => {
              await stop()
              resolve(0)
            }
            process.once('SIGINT', onSig)
            process.once('SIGTERM', onSig)
          })
        }
        const res = await startDaemonBackground({
          config,
          scriptPath,
          host: flags.host || null,
          port: flags.port !== undefined ? Number(flags.port) : undefined,
          token: flags.token || null,
          clientFactory,
        })
        ensureRouterIfHooks({ config, scriptPath })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `Events daemon running at ${res.endpoint} (pid=${res.pid})\n`,
        )
        return 0
      }
      throw new Error(`Unknown daemon subcommand: ${sub}`)
    }

    if (cmd === 'emit') {
      const rawType = positionals[1] || flags.type
      const { type, version } = parseTypeAndVersion(rawType)
      if (!type)
        throw new Error(
          'Usage: events emit <type[@version]> [--payload <json> | --data k=v]',
        )

      let payload = {}
      if (flags.stdin) {
        const raw = stdinRead().trim()
        payload = raw ? JSON.parse(raw) : {}
      } else if (flags.payload) {
        payload = JSON.parse(String(flags.payload))
      }
      if (Array.isArray(flags.data) && flags.data.length > 0) {
        payload = { ...payload, ...parseDataEntries(flags.data) }
      }

      if (!flags['no-autostart']) {
        await ensureDaemonReady({ config, scriptPath, clientFactory })
      }

      const receipt = await client.emit({
        type,
        version: flags.version || version || '1.0.0',
        payload,
        ...(flags.dedup ? { deduplicationId: String(flags.dedup) } : {}),
        ...(flags.partition ? { partitionKey: String(flags.partition) } : {}),
      })
      stdout(
        flags.json
          ? `${JSON.stringify(receipt)}\n`
          : `Emitted ${type} id=${receipt.id} status=${receipt.status}\n`,
      )
      return 0
    }

    if (cmd === 'msg') {
      if (!flags['no-autostart']) {
        await ensureDaemonReady({ config, scriptPath, clientFactory })
      }
      const to = flags.to ? String(flags.to) : positionals[1]
      const bodyParts = flags.to ? positionals.slice(1) : positionals.slice(2)
      const body = flags.body ? String(flags.body) : bodyParts.join(' ')
      const res = await sendAgentMessage({
        client,
        from: flags.from || env.PAGE_AGENT || env.PAGE_AGENT_NAME || 'agent',
        to,
        body,
        conversationId: flags.thread || '',
        title: flags.title || '',
        replyToInteractionId: flags['reply-to'] || '',
      })
      stdout(
        flags.json
          ? `${JSON.stringify(res)}\n`
          : `Sent message id=${res.id} to=${res.to.address} thread=${res.conversationId}\n`,
      )
      return 0
    }

    if (cmd === 'query') {
      if (!flags['no-autostart']) {
        await ensureDaemonReady({ config, scriptPath, clientFactory })
      }
      const predicate = buildEventPredicate({
        type: flags.type || null,
        where: flags.where || [],
        predicate: flags.predicate || null,
      })
      const res = await client.query({
        predicate,
        cursor: flags.cursor || '',
        limit: Number(flags.limit || 100),
      })
      if (flags.json) {
        stdout(`${JSON.stringify(res, null, 2)}\n`)
        return 0
      }
      for (const evt of res.events || []) {
        stdout(
          `${evt.id} | ${evt.type}@${evt.version} | ${JSON.stringify(evt.payload)}\n`,
        )
      }
      if (!res.events || res.events.length === 0)
        stdout('No matching events.\n')
      return 0
    }

    if (cmd === 'subscribe') {
      if (!flags['no-autostart']) {
        await ensureDaemonReady({ config, scriptPath, clientFactory })
      }
      const predicate = buildEventPredicate({
        type: flags.type || null,
        where: flags.where || [],
        predicate: flags.predicate || null,
      })
      const hook = {
        id: flags.id || null,
        follow: flags.follow || null,
        context: flags.context || null,
        prompt: flags.prompt || null,
        forward: flags.forward || null,
        forwardToken: flags['forward-token'] || null,
        exec: flags.exec || null,
      }
      return new Promise((resolve, reject) => {
        let settled = false
        const handle = client.subscribe({
          id: flags.id || null,
          predicate,
          from: flags.from || (flags.cursor ? undefined : 'now'),
          cursor: flags.cursor || '',
          onEvent: async (evt) => {
            await dispatchHookEvent({
              hook,
              event: evt,
              execImpl,
              pageBin: flags['page-bin'] || 'page',
              clientFactory,
              stdout,
            })
            if (flags.once && !settled) {
              settled = true
              handle.close()
              resolve(0)
            }
          },
          onError: (err) => {
            stderr(`[events subscribe] ${err.message}\n`)
            if (flags.once && !settled) {
              settled = true
              handle.close()
              reject(err)
            }
          },
        })
        const stop = () => {
          if (settled) return
          settled = true
          handle.close()
          resolve(0)
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
    }

    if (cmd === 'inbox') {
      const sub = positionals[1] || 'status'
      const agentSlug = String(
        positionals[2] || flags.agent || env.PAGE_AGENT || '',
      ).trim()
      if (!agentSlug) {
        throw new Error('Usage: events inbox <status|enable|disable> <agent>')
      }
      if (sub === 'status') {
        const st = getAgentInboxStatus({
          hooksPath: config.hooksPath,
          hooksDir: config.hooksDir,
          agentSlug,
        })
        stdout(
          flags.json
            ? `${JSON.stringify({ agent: agentSlug, ...st }, null, 2)}\n`
            : `${agentSlug}: ${st.enabled ? 'enabled' : 'disabled'}${st.activeHook ? ` (hook: ${st.activeHook.id})` : st.disabledHook ? ` (hook disabled: ${st.disabledHook.id})` : ' (no hook)'}\n`,
        )
        return 0
      }
      if (sub === 'enable' || sub === 'disable') {
        const enabled = sub === 'enable'
        const res = setAgentInboxEnabled({
          hooksPath: config.hooksPath,
          hooksDir: config.hooksDir,
          agentSlug,
          enabled,
          ...(flags.context ? { context: String(flags.context) } : {}),
        })
        stdout(
          flags.json
            ? `${JSON.stringify({ agent: agentSlug, ...res }, null, 2)}\n`
            : `${agentSlug}: ${res.enabled ? 'enabled' : 'disabled'} (${res.action})\n`,
        )
        return 0
      }
      throw new Error(`Unknown inbox subcommand: ${sub}`)
    }

    if (cmd === 'hooks') {
      const sub = positionals[1] || 'list'
      if (sub === 'list') {
        const list = loadHooks(config.hooksPath, undefined, {
          hooksDir: config.hooksDir,
        })
        stdout(
          flags.json
            ? `${JSON.stringify(list, null, 2)}\n`
            : list
                .map(
                  (h) =>
                    `${h.id}${h.enabled === false ? ' [off]' : ''} | type=${h.type || '*'} | target=${describeHookTarget(h)}\n`,
                )
                .join('') || 'No hooks configured.\n',
        )
        return 0
      }
      if (sub === 'add') {
        const forAgent = flags['for-agent'] ? String(flags['for-agent']) : null
        const hook = addHook({
          hooksPath: config.hooksPath,
          hook: forAgent
            ? {
                id: flags.id || positionals[2] || `agent-${forAgent}`,
                type: 'coms.interaction.emitted',
                recipientChannelId: deriveAgentChannelId(forAgent),
                from: flags.from || 'now',
                follow: flags.follow ? String(flags.follow) : forAgent,
                ...(flags.context ? { context: String(flags.context) } : {}),
                ...(flags.prompt ? { prompt: String(flags.prompt) } : {}),
              }
            : {
                id: flags.id || positionals[2],
                ...(flags.type ? { type: String(flags.type) } : {}),
                ...(flags.where ? { where: flags.where } : {}),
                ...(flags.predicate
                  ? { predicate: JSON.parse(String(flags.predicate)) }
                  : {}),
                from: flags.from || 'now',
                ...(flags.mode ? { mode: String(flags.mode) } : {}),
                ...(flags.follow ? { follow: String(flags.follow) } : {}),
                ...(flags.context ? { context: String(flags.context) } : {}),
                ...(flags.prompt ? { prompt: String(flags.prompt) } : {}),
                ...(flags.forward ? { forward: String(flags.forward) } : {}),
                ...(flags['forward-token']
                  ? { forwardToken: String(flags['forward-token']) }
                  : {}),
                ...(flags.exec ? { exec: String(flags.exec) } : {}),
              },
        })
        stdout(
          flags.json
            ? `${JSON.stringify(hook)}\n`
            : `Saved hook '${hook.id}'\n`,
        )
        return 0
      }
      if (sub === 'remove' || sub === 'rm') {
        const targetId = positionals[2] || flags.id
        if (!targetId) throw new Error('Usage: events hooks remove <id>')
        const removed = removeHook({
          hooksPath: config.hooksPath,
          id: targetId,
        })
        stdout(
          flags.json
            ? `${JSON.stringify({ removed, id: targetId })}\n`
            : removed
              ? `Removed hook '${targetId}'\n`
              : `Hook '${targetId}' not found\n`,
        )
        return removed ? 0 : 1
      }
      throw new Error(`Unknown hooks subcommand: ${sub}`)
    }

    if (cmd === 'router') {
      const sub = positionals[1] || 'status'
      if (sub === 'status') {
        const res = routerStatus({ config })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `${res.running ? 'running' : 'stopped'}${res.pid ? ` (pid=${res.pid})` : ''}\n`,
        )
        return res.running ? 0 : 1
      }
      if (sub === 'stop') {
        const res = stopRouter({ config })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `${res.stopped ? `Stopped router (pid=${res.pid})` : `Not running (${res.reason})`}\n`,
        )
        return 0
      }
      if (sub === 'start') {
        await ensureDaemonReady({ config, scriptPath, clientFactory })
        if (flags.foreground) {
          await runRouterForeground({
            config,
            clientFactory,
            execImpl,
            pageBin: flags['page-bin'] || 'page',
            stdout,
            stderr,
          })
          return 0
        }
        const res = startRouterBackground({ config, scriptPath })
        stdout(
          flags.json
            ? `${JSON.stringify(res)}\n`
            : `Events router running (pid=${res.pid})\n`,
        )
        return 0
      }
      throw new Error(`Unknown router subcommand: ${sub}`)
    }

    throw new Error(`Unknown events command: ${cmd}`)
  }

  return { run }
}

module.exports = {
  parseEventsArgs,
  EventsCli,
}
