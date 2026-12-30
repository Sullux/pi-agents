const path = require('node:path')
const { loadTelegramConfig, saveTelegramConfig, toSlug } = require('./config')
const {
  createEventsClient,
  ensureTelegramDaemonReady,
  resolveEventsEndpoint,
} = require('./eventsBridge')
const {
  bridgeStatus,
  runBridgeForeground,
  startBridgeBackground,
  stopBridge,
} = require('./bridgeRunner')
const { dispatchOutboundMessage } = require('./routing')
const { TelegramStore } = require('./store')
const {
  buildNewBotDeepLink,
  generatePairingCode,
  persistPairedUserId,
  pollForPairingCode,
  sendManagedBotPromptButton,
  telegramJsonCall,
} = require('./onboarding')

const VALUE_REQUIRED_FLAGS = new Set([
  'config',
  'profile',
  'events-dir',
  'events-bin',
  'page-bin',
  'endpoint',
  'token',
  'token-env',
  'agent',
  'bot',
  'to',
  'context',
  'conversation',
  'buttons',
  'reply-to',
  'topic-title',
  'topic-mode',
  'default-context',
  'cwd',
  'message-id',
  'chat-id',
  'thread-id',
  'action',
  'from',
  'manager-token',
  'manager-username',
  'supergroup',
  'username',
  'timeout',
])

const MULTI_VALUE_FLAGS = new Set(['allow-user', 'file', 'voice', 'photo'])
const VALUELESS_FLAGS = new Set([
  'help',
  'json',
  'foreground',
  'no-autostart',
  'no-auto-create',
  'no-auto-reply',
])

const parseTelegramArgs = (argv = []) => {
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
          (VALUE_REQUIRED_FLAGS.has(key) ||
            MULTI_VALUE_FLAGS.has(key) ||
            !next.startsWith('-'))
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

const HELP_TEXT = `Usage: telegram <command> [options]

Commands:
  bot add <id>                    Configure a per-agent Telegram bot in <profile>/.page/telegram/config.yaml
    --agent <slug> (--token <tok> | --token-env <VAR>) [--allow-user <uid>...]
    [--topic-mode lazy|always|off] [--default-context <ctx>] [--cwd <dir>]
  bot list                        List configured bots
  bot remove <id>                 Remove a configured bot
  bridge <start|stop|status>      Run the SSE <-> page bridge (typing indicators + auto-reply)
    [--foreground]
  bots                            Inspect synced bot status from events.db (telegram_bots)
  topics [--bot <id>]             List Telegram topics and bound page contexts
  bind                            Bind a Telegram conversationId to an agent + context
    --bot <id> --conversation <id> --agent <slug> --context <ctx>
  send "<text>"                   Send message/media/buttons via coms.interaction.dispatch.requested
    [--bot <id>] [--to <userId>] [--context <ctx> | --conversation <id>]
    [--file <path>...] [--voice <path>] [--photo <path>] [--buttons <json>] [--topic-title <t>]
  edit ["<text>"]                 Edit a sent Telegram message or its inline keyboard
    [--bot <id>] --message-id <tgMsgId> [--conversation <id> | --context <ctx>] [--buttons <json>]
  typing                          Send a sendChatAction typing indicator
    [--bot <id>] [--conversation <id> | --context <ctx>] [--action typing]
  media <ref|interactionId>       Resolve local CAS file paths for Telegram media/voice attachments

Global Options:
  --config <path>      Override <profile>/.page/telegram/config.yaml
  --profile <slug>     Select page profile
  --events-dir <dir>   Override profile events directory
  --endpoint <url>     Explicit events daemon endpoint
  --no-autostart       Do not auto-start local events daemon
  --json               JSON output
`

const selectBot = (config, botFlag = null) => {
  if (!config.bots.length) {
    throw new Error(
      `No Telegram bots configured in ${config.configPath}. Run: telegram bot add <id> ...`,
    )
  }
  if (!botFlag) {
    if (config.bots.length === 1) return config.bots[0]
    throw new Error(
      `Multiple bots configured (${config.bots.map((b) => b.id).join(', ')}); pass --bot <id>`,
    )
  }
  const found = config.bots.find(
    (b) => b.id === botFlag || b.agent === toSlug(botFlag),
  )
  if (!found) throw new Error(`Bot '${botFlag}' not found in configuration`)
  return found
}

const resolveTargetConversation = ({ bot, flags, store }) => {
  if (flags.conversation) {
    const convId = String(flags.conversation)
    const bound = store.getBindingByConversation(convId)
    const topic = store.getTopicByConversation(convId)
    return {
      conversationId: convId,
      chatId: flags['chat-id']
        ? Number(flags['chat-id'])
        : (bound?.chat_id ??
          topic?.chat_id ??
          (flags.to ? Number(flags.to) : null)),
      messageThreadId: flags['thread-id']
        ? Number(flags['thread-id'])
        : (bound?.message_thread_id ?? topic?.message_thread_id ?? 0),
    }
  }
  if (flags.context) {
    const ctxSlug = toSlug(flags.context)
    const bound = store.getBindingByAgentContext({
      agent: bot.agent,
      context: ctxSlug,
      botId: bot.id,
    })
    if (bound) {
      return {
        conversationId: bound.conversation_id,
        chatId: bound.chat_id,
        messageThreadId: bound.message_thread_id,
      }
    }
  }
  return {
    conversationId: null,
    chatId: flags.to ? Number(flags.to) : (bot.allowedUserIds[0] ?? null),
    messageThreadId: flags['thread-id'] ? Number(flags['thread-id']) : 0,
  }
}

const parseButtonsFlag = (raw) => {
  if (!raw) return null
  const parsed = JSON.parse(String(raw))
  if (!Array.isArray(parsed)) {
    throw new Error('--buttons must be a JSON 2D array of Telegram button rows')
  }
  return parsed
}

const TelegramCli = ({
  env = process.env,
  now = Date.now,
  stdout = (s) => process.stdout.write(s),
  stderr = (s) => process.stderr.write(s),
  scriptPath = path.resolve(__dirname, '../scripts/telegram.js'),
  execFileSyncImpl,
  execImpl,
  dispatchStreamImpl,
} = {}) => {
  const run = async (argv = []) => {
    const { positionals, flags } = parseTelegramArgs(argv)
    const cmd = positionals[0]
    if (!cmd || flags.help || cmd === 'help') {
      stdout(HELP_TEXT)
      return 0
    }

    const config = loadTelegramConfig({
      configPath: flags.config || null,
      profileFlag: flags.profile || null,
      env,
    })

    if (cmd === 'setup') {
      const raw = { ...(config.raw || {}) }
      if (flags['manager-token']) {
        const mgr = { ...(raw.managerBot || {}), id: 'manager' }
        mgr.token = String(flags['manager-token'])
        if (flags['manager-username']) {
          mgr.username = String(flags['manager-username']).replace(/^@/, '')
        } else if (!mgr.username) {
          try {
            const me = await telegramJsonCall({
              token: mgr.token,
              method: 'getMe',
            })
            if (me?.username) mgr.username = me.username
          } catch {}
        }
        raw.managerBot = mgr
      }
      if (flags.supergroup !== undefined) {
        const sg = Number(flags.supergroup)
        if (!Number.isFinite(sg) || sg >= 0) {
          stderr(
            '--supergroup must be a negative Telegram chat ID (e.g. -1001234567890)\n',
          )
          return 1
        }
        raw.supergroupChatId = sg
      }
      if (flags['allow-user']?.length) {
        const existing = Array.isArray(raw.defaultAllowedUserIds)
          ? raw.defaultAllowedUserIds.map(Number).filter(Number.isFinite)
          : []
        const add = flags['allow-user']
          .flatMap((v) => String(v).split(','))
          .map((v) => Number(v.trim()))
          .filter((v) => Number.isFinite(v) && v > 0)
        raw.defaultAllowedUserIds = [...new Set([...existing, ...add])]
      }
      const savedPath = saveTelegramConfig({
        configPath: config.configPath,
        data: raw,
      })
      stdout(
        flags.json
          ? `${JSON.stringify({ ok: true, configPath: savedPath, raw }, null, 2)}\n`
          : `Updated Telegram profile settings (${savedPath})\n`,
      )
      return 0
    }

    if (cmd === 'pair') {
      const bot = flags.bot
        ? selectBot(config, flags.bot)
        : config.managerBot || config.bots[0] || null
      if (!bot?.token) {
        stderr('No bot token configured to pair against.\n')
        return 1
      }
      const code = generatePairingCode()
      const timeoutMs = Number(flags.timeout || 60) * 1000
      stdout(
        `Send '/pair ${code}' to ${bot.username ? `@${bot.username}` : `bot '${bot.id}'`} in Telegram...\n`,
      )
      const hit = await pollForPairingCode({
        token: bot.token,
        code,
        timeoutMs,
      })
      if (!hit) {
        stderr('Pairing timed out with no matching /pair message.\n')
        return 1
      }
      const saved = persistPairedUserId({
        configPath: config.configPath,
        userId: hit.userId,
        botId: bot.id,
      })
      stdout(
        flags.json
          ? `${JSON.stringify({ ok: true, ...hit, ...saved }, null, 2)}\n`
          : `Paired user ${hit.username ? `@${hit.username} ` : ''}(${hit.userId}) into defaultAllowedUserIds\n`,
      )
      return 0
    }

    if (cmd === 'bot') {
      const sub = positionals[1] || 'list'
      if (sub === 'list') {
        const list = config.bots.map((b) => ({
          id: b.id,
          agent: b.agent,
          topicMode: b.topicMode,
          allowedUserIds: b.allowedUserIds,
          hasToken: Boolean(b.token),
          defaultContext: b.defaultContext,
        }))
        stdout(
          flags.json
            ? `${JSON.stringify(list, null, 2)}\n`
            : list.length
              ? list
                  .map(
                    (b) =>
                      `${b.id}\tagent=${b.agent}\ttopicMode=${b.topicMode}\tusers=${b.allowedUserIds.join(',') || 'none'}`,
                  )
                  .join('\n') + '\n'
              : 'No bots configured.\n',
        )
        return 0
      }

      if (sub === 'add') {
        const botId = positionals[2]
        if (!botId) {
          stderr('Usage: telegram bot add <id> --agent <slug> ...\n')
          return 1
        }
        const raw = { ...config.raw }
        const existingBots = Array.isArray(raw.bots) ? [...raw.bots] : []
        const allowIds = (flags['allow-user'] || [])
          .flatMap((v) => String(v).split(','))
          .map((v) => Number(v.trim()))
          .filter((v) => Number.isFinite(v))

        const entry = {
          id: botId,
          agent: toSlug(flags.agent || botId) || botId,
          ...(flags.token ? { token: String(flags.token) } : {}),
          ...(flags['token-env']
            ? { tokenEnv: String(flags['token-env']) }
            : {}),
          allowedUserIds: allowIds,
          ...(flags['topic-mode'] ? { topicMode: flags['topic-mode'] } : {}),
          ...(flags['default-context']
            ? { defaultContext: flags['default-context'] }
            : {}),
          ...(flags.cwd ? { defaultCwd: flags.cwd } : {}),
          ...(flags['no-auto-create'] ? { autoCreateContexts: false } : {}),
          ...(flags['no-auto-reply'] ? { autoReply: false } : {}),
        }
        const filtered = existingBots.filter((b) => b.id !== botId)
        filtered.push(entry)
        raw.bots = filtered
        const savedPath = saveTelegramConfig({
          configPath: config.configPath,
          data: raw,
        })
        stdout(
          flags.json
            ? `${JSON.stringify({ ok: true, configPath: savedPath, bot: entry }, null, 2)}\n`
            : `Configured Telegram bot '${botId}' -> agent '${entry.agent}' (${savedPath})\n`,
        )
        return 0
      }

      if (sub === 'mint') {
        const agent = toSlug(positionals[2] || flags.agent || '')
        if (!agent) {
          stderr(
            'Usage: telegram bot mint <agent> [--username <bot_username>]\n',
          )
          return 1
        }
        const mgr = config.managerBot
        if (!mgr?.token || !mgr?.username) {
          stderr(
            'Manager bot is not configured with token + username. Run: telegram setup --manager-token <tok> --manager-username <user>\n',
          )
          return 1
        }
        const suggestedUsername = String(
          flags.username ||
            `${agent}_${mgr.username.replace(/_bot$/i, '')}_bot`,
        ).replace(/^@/, '')
        const deepLink = buildNewBotDeepLink({
          managerUsername: mgr.username,
          suggestedUsername,
          suggestedName: agent,
        })
        const chatId = flags.to
          ? Number(flags.to)
          : config.defaultAllowedUserIds[0] || mgr.allowedUserIds[0] || null
        if (chatId) {
          await sendManagedBotPromptButton({
            token: mgr.token,
            chatId,
            suggestedUsername,
            suggestedName: agent,
          }).catch(() => {})
        }
        stdout(
          flags.json
            ? `${JSON.stringify({ ok: true, agent, suggestedUsername, deepLink, sentButtonTo: chatId }, null, 2)}\n`
            : `Open or tap the Telegram button to mint @${suggestedUsername}:\n  ${deepLink}\n`,
        )
        return 0
      }

      if (sub === 'remove') {
        const botId = positionals[2]
        if (!botId) {
          stderr('Usage: telegram bot remove <id>\n')
          return 1
        }
        const raw = { ...config.raw }
        const existingBots = Array.isArray(raw.bots) ? raw.bots : []
        const nextBots = existingBots.filter((b) => b.id !== botId)
        if (nextBots.length === existingBots.length) {
          stderr(`Bot '${botId}' not found.\n`)
          return 1
        }
        raw.bots = nextBots
        saveTelegramConfig({ configPath: config.configPath, data: raw })
        stdout(
          flags.json
            ? `${JSON.stringify({ ok: true, removed: botId }, null, 2)}\n`
            : `Removed bot '${botId}'\n`,
        )
        return 0
      }
      throw new Error(`Unknown bot subcommand '${sub}'`)
    }

    const conn = resolveEventsEndpoint({
      eventsDir: flags['events-dir'] || null,
      profileFlag: flags.profile || null,
      endpointFlag: flags.endpoint || null,
      env,
    })

    if (cmd === 'bridge') {
      const sub = positionals[1] || 'status'
      if (sub === 'status') {
        const st = bridgeStatus({ config })
        stdout(
          flags.json
            ? `${JSON.stringify(st, null, 2)}\n`
            : `${st.running ? 'running' : 'stopped'}${st.pid ? ` (pid=${st.pid})` : ''}\n`,
        )
        return st.running ? 0 : 1
      }
      if (sub === 'stop') {
        const res = await stopBridge({ config })
        stdout(
          flags.json
            ? `${JSON.stringify(res, null, 2)}\n`
            : res.stopped
              ? `Stopped telegram bridge (pid=${res.pid})\n`
              : `Telegram bridge not running\n`,
        )
        return 0
      }
      if (sub === 'start') {
        await ensureTelegramDaemonReady({
          conn,
          telegramConfigPath: config.configPath,
          noAutostart: Boolean(flags['no-autostart']),
          eventsBin: flags['events-bin'] || 'events',
          ...(execFileSyncImpl ? { execFileSyncImpl } : {}),
        })
        if (flags.foreground) {
          const eventsClient = createEventsClient(conn)
          const store = TelegramStore({
            dbPath: conn.dbPath,
            filesDir: config.filesDir || conn.filesDir,
            eventsClient,
          })
          const { stop } = await runBridgeForeground({
            config,
            conn,
            eventsClient,
            store,
            pageBin: flags['page-bin'] || 'page',
            execImpl,
            dispatchStreamImpl,
            from: flags.from || 'now',
            stdout,
            stderr,
          })
          const shutdown = async () => {
            await stop()
            process.exit(0)
          }
          process.on('SIGINT', shutdown)
          process.on('SIGTERM', shutdown)
          await new Promise(() => {})
          return 0
        }
        const res = await startBridgeBackground({ config, scriptPath })
        stdout(
          flags.json
            ? `${JSON.stringify(res, null, 2)}\n`
            : res.alreadyRunning
              ? `Telegram bridge already running (pid=${res.pid})\n`
              : `Started telegram bridge (pid=${res.pid})\n`,
        )
        return 0
      }
      throw new Error(`Unknown bridge subcommand '${sub}'`)
    }

    await ensureTelegramDaemonReady({
      conn,
      telegramConfigPath: config.configPath,
      noAutostart: Boolean(flags['no-autostart']),
      eventsBin: flags['events-bin'] || 'events',
      ...(execFileSyncImpl ? { execFileSyncImpl } : {}),
    })

    const eventsClient = createEventsClient(conn)
    const filesDir = config.filesDir || conn.filesDir
    const store = TelegramStore({ dbPath: conn.dbPath, filesDir, eventsClient })

    if (cmd === 'bots') {
      const rows = store.listBots()
      stdout(
        flags.json
          ? `${JSON.stringify(rows, null, 2)}\n`
          : rows.length
            ? rows
                .map(
                  (r) =>
                    `${r.bot_id}\t@${r.username || 'unknown'}\ttopics=${Boolean(r.has_topics_enabled)}\tlastUpdate=${r.last_update_id}`,
                )
                .join('\n') + '\n'
            : 'No synced Telegram bots yet.\n',
      )
      return 0
    }

    if (cmd === 'topics') {
      const rows = store.listTopics({ botId: flags.bot || null })
      stdout(
        flags.json
          ? `${JSON.stringify(rows, null, 2)}\n`
          : rows.length
            ? rows
                .map(
                  (r) =>
                    `${r.conversation_id}\tbot=${r.bot_id}\tthread=${r.message_thread_id}\tagent=${r.agent || '-'}\tcontext=${r.context || '-'}\t${r.title || ''}`,
                )
                .join('\n') + '\n'
            : 'No Telegram topics recorded.\n',
      )
      return 0
    }

    if (cmd === 'bind') {
      const bot = selectBot(config, flags.bot)
      const convId = flags.conversation
      const agent = toSlug(flags.agent || bot.agent)
      const ctxTitle = flags.context
      const ctxSlug = toSlug(ctxTitle)
      if (!convId || !ctxSlug) {
        stderr(
          'Usage: telegram bind --bot <id> --conversation <id> --agent <slug> --context <ctx>\n',
        )
        return 1
      }
      const topic = store.getTopicByConversation(convId)
      const payload = {
        botId: bot.id,
        conversationId: convId,
        chatId: Number(
          flags['chat-id'] ?? topic?.chat_id ?? bot.allowedUserIds[0] ?? 0,
        ),
        messageThreadId: Number(
          flags['thread-id'] ?? topic?.message_thread_id ?? 0,
        ),
        agent,
        context: ctxSlug,
        contextTitle: String(ctxTitle),
        boundAt: now(),
      }
      const receipt = await eventsClient.emit({
        type: 'telegram.context.bound',
        version: '1.0.0',
        payload,
      })
      stdout(
        flags.json
          ? `${JSON.stringify({ ok: true, binding: payload, receipt }, null, 2)}\n`
          : `Bound ${convId} -> ${agent}/${ctxSlug}\n`,
      )
      return 0
    }

    if (cmd === 'media') {
      const refOrId = positionals[1]
      if (!refOrId) {
        stderr('Usage: telegram media <ref|interactionId>\n')
        return 1
      }
      const items = store.getInteractionMedia(refOrId, filesDir)
      const result = items.length
        ? items
        : [store.resolveBlobFile(refOrId, filesDir)]
      stdout(`${JSON.stringify(result, null, 2)}\n`)
      return 0
    }

    if (cmd === 'send') {
      const bot = selectBot(config, flags.bot)
      const target = resolveTargetConversation({ bot, flags, store })
      const text = positionals.slice(1).join(' ')
      const files = [
        ...(flags.file || []).map((f) => ({ filePath: f })),
        ...(flags.voice || []).map((f) => ({
          filePath: f,
          mediaHint: 'voice',
        })),
        ...(flags.photo || []).map((f) => ({
          filePath: f,
          mediaHint: 'photo',
        })),
      ]
      const buttons = parseButtonsFlag(flags.buttons)
      const res = await dispatchOutboundMessage({
        bot,
        chatId: target.chatId,
        conversationId: target.conversationId,
        messageThreadId: target.messageThreadId,
        text,
        files,
        buttons,
        replyToInteractionId: flags['reply-to'] || null,
        topicTitle: flags['topic-title'] || null,
        filesDir,
        eventsClient,
        store,
        now,
      })
      stdout(
        flags.json
          ? `${JSON.stringify(res, null, 2)}\n`
          : `Dispatched ${res.interactionId} -> conversation ${res.conversationId}\n`,
      )
      return 0
    }

    if (cmd === 'edit') {
      const bot = selectBot(config, flags.bot)
      const tgMsgId = Number(flags['message-id'])
      if (!Number.isInteger(tgMsgId) || tgMsgId <= 0) {
        stderr('Usage: telegram edit --message-id <tgMsgId> ["<text>"]\n')
        return 1
      }
      const target = resolveTargetConversation({ bot, flags, store })
      const text = positionals.slice(1).join(' ')
      const buttons = parseButtonsFlag(flags.buttons)
      const payload = {
        botId: bot.id,
        telegramMessageId: tgMsgId,
        ...(target.conversationId
          ? { conversationId: target.conversationId }
          : {}),
        ...(target.chatId != null ? { chatId: target.chatId } : {}),
        ...(target.messageThreadId
          ? { messageThreadId: target.messageThreadId }
          : {}),
        ...(text ? { text } : {}),
        ...(buttons ? { buttons } : {}),
      }
      const receipt = await eventsClient.emit({
        type: 'telegram.message.edit.requested',
        version: '1.0.0',
        payload,
      })
      stdout(
        flags.json
          ? `${JSON.stringify({ ok: true, payload, receipt }, null, 2)}\n`
          : `Requested edit of message ${tgMsgId}\n`,
      )
      return 0
    }

    if (cmd === 'typing') {
      const bot = selectBot(config, flags.bot)
      const target = resolveTargetConversation({ bot, flags, store })
      const payload = {
        botId: bot.id,
        ...(target.conversationId
          ? { conversationId: target.conversationId }
          : {}),
        ...(target.chatId != null ? { chatId: target.chatId } : {}),
        ...(target.messageThreadId
          ? { messageThreadId: target.messageThreadId }
          : {}),
        action: flags.action || 'typing',
      }
      const receipt = await eventsClient.emit({
        type: 'telegram.typing.requested',
        version: '1.0.0',
        payload,
      })
      stdout(
        flags.json
          ? `${JSON.stringify({ ok: true, payload, receipt }, null, 2)}\n`
          : `Sent ${payload.action} indicator\n`,
      )
      return 0
    }

    throw new Error(`Unknown telegram command '${cmd}'. Run 'telegram help'.`)
  }

  return { run }
}

module.exports = {
  parseTelegramArgs,
  TelegramCli,
}
