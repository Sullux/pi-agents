const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  deriveBotChannelId,
  deriveUserChannelId,
  deriveConversationId,
} = require('@sullux/event-engine-telegram-plugin/lib/ids')
const { loadEventsConfig } = require('../../skills/events/lib/config')
const { runDaemonForeground } = require('../../skills/events/lib/daemonManager')
const { loadTelegramConfig } = require('../../skills/telegram/lib/config')
const {
  DEFAULT_BRIDGE_PLUGIN_PATH,
  createEventsClient,
  ensureDaemonTelegramConfigured,
} = require('../../skills/telegram/lib/eventsBridge')
const {
  dispatchInboundToAgent,
  dispatchOutboundMessage,
} = require('../../skills/telegram/lib/routing')
const {
  runBridgeForeground,
} = require('../../skills/telegram/lib/bridgeRunner')
const { TelegramStore } = require('../../skills/telegram/lib/store')
const { TelegramCli } = require('../../skills/telegram/lib/cli')

describe('skills/telegram (bot control plane, forum topics, typing heartbeat, media CAS)', () => {
  it('resolves profile-scoped .page/telegram/config.yaml and tokenEnv into events config', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tg-cfg-'))
    const homeDir = path.join(tmp, 'home')
    const profileDir = path.join(tmp, 'work')
    const cfgDir = path.join(homeDir, '.config', 'page')
    fs.mkdirSync(cfgDir, { recursive: true })
    fs.mkdirSync(path.join(profileDir, '.page', 'telegram'), {
      recursive: true,
    })
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({ activeProfile: 'work' }),
    )
    fs.writeFileSync(
      path.join(cfgDir, 'profiles.json'),
      JSON.stringify({ work: { path: profileDir } }),
    )
    fs.writeFileSync(
      path.join(profileDir, '.page', 'telegram', 'config.yaml'),
      [
        'topicMode: lazy',
        'bots:',
        '  - id: alpha',
        '    agent: Alpha PM',
        '    tokenEnv: TG_ALPHA_TOKEN',
        '    allowedUserIds: [4242]',
      ].join('\n'),
    )

    try {
      const env = { TG_ALPHA_TOKEN: 'secret-token-123' }
      const tgCfg = loadTelegramConfig({ homeDir, env })
      assert.equal(
        tgCfg.telegramHome,
        path.join(profileDir, '.page', 'telegram'),
      )
      assert.equal(tgCfg.bots.length, 1)
      assert.equal(tgCfg.bots[0].agent, 'alpha-pm')
      assert.equal(tgCfg.bots[0].token, 'secret-token-123')
      assert.deepEqual(tgCfg.bots[0].allowedUserIds, [4242])

      const evCfg = loadEventsConfig({ homeDir, env })
      assert.equal(
        evCfg.telegramConfig.filesDir,
        path.join(profileDir, '.page', 'events', 'files'),
      )
      assert.equal(evCfg.telegramConfig.bots[0].token, 'secret-token-123')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('auto-creates page context, binds conversation, emits typing only after dispatched, and auto-replies', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tg-inbound-'))
    const eventsDir = path.join(tmp, 'events')
    const tgDir = path.join(tmp, 'telegram')
    fs.mkdirSync(eventsDir, { recursive: true })
    fs.mkdirSync(tgDir, { recursive: true })

    ensureDaemonTelegramConfigured({
      eventsHome: eventsDir,
      bridgePluginPath: DEFAULT_BRIDGE_PLUGIN_PATH,
    })

    const evCfg = loadEventsConfig({ dirFlag: eventsDir, env: {} })
    const { stop } = await runDaemonForeground({ config: evCfg })
    const eventsClient = createEventsClient({ endpoint: evCfg.endpoint })
    const store = TelegramStore({
      dbPath: evCfg.dbPath,
      filesDir: evCfg.eventsHome + '/files',
      eventsClient,
    })

    const tgConfig = {
      telegramHome: tgDir,
      filesDir: path.join(eventsDir, 'files'),
      bots: [
        {
          id: 'alpha',
          agent: 'alpha-pm',
          token: 'tok',
          username: 'SulluxAlphaBot',
          allowedUserIds: [777],
          topicMode: 'lazy',
          defaultContext: 'Telegram',
          defaultCwd: null,
          autoCreateContexts: true,
          autoReply: true,
        },
      ],
    }

    try {
      const convId = deriveConversationId('alpha', 777, 55)
      const botCh = deriveBotChannelId('alpha')
      const userCh = deriveUserChannelId(777)

      await eventsClient.emit({
        type: 'coms.channel.created',
        version: '1.0.0',
        payload: {
          id: botCh,
          type: 'telegram',
          address: 'bot:alpha',
          label: 'SulluxAlphaBot',
        },
      })
      await eventsClient.emit({
        type: 'coms.channel.created',
        version: '1.0.0',
        payload: {
          id: userCh,
          type: 'telegram',
          address: 'user:777',
          label: 'Charles',
        },
      })
      await eventsClient.emit({
        type: 'telegram.topic.created',
        version: '1.0.0',
        payload: {
          botId: 'alpha',
          chatId: 777,
          conversationId: convId,
          messageThreadId: 55,
          title: 'Sprint Review',
        },
      })

      const pageCalls = []
      const execImpl = async (bin, args) => {
        pageCalls.push({ bin, args })
        if (args[1] === 'get') {
          return { exitCode: 1, stdout: '', stderr: 'not found' }
        }
        return { exitCode: 0, stdout: '{"ok":true}', stderr: '' }
      }

      const dispatchStreamImpl = async ({ bin, args, onEventLine }) => {
        pageCalls.push({ bin, args })
        // Before dispatched fires, zero typing events should exist
        const preTyping = await eventsClient.query({
          type: 'telegram.typing.requested',
        })
        assert.equal(preTyping.events.length, 0)

        onEventLine({ event: 'dispatched', id: 'req-1', op: 'follow' })
        await new Promise((r) => setTimeout(r, 30))

        return {
          exitCode: 0,
          stdout: JSON.stringify({
            ok: true,
            assistantText: 'All **blockers** cleared!',
          }),
          stderr: '',
        }
      }

      const inboundEvent = {
        id: 'evt-in-1',
        type: 'coms.interaction.emitted',
        version: '1.0.0',
        payload: {
          id: 'int-in-1',
          conversationId: convId,
          channelId: userCh,
          recipients: [{ channelId: botCh, role: 'to' }],
          providerUniqueId: 'tg:alpha:777:101',
          occurredAt: 1700000000000,
          content: [{ type: 'text/markdown', value: 'Check sprint blockers' }],
        },
      }

      const res = await dispatchInboundToAgent({
        event: inboundEvent,
        config: tgConfig,
        store,
        eventsClient,
        execImpl,
        dispatchStreamImpl,
        typingIntervalMs: 5000,
      })

      assert.equal(res.handled, true)
      assert.equal(res.ok, true)
      assert.equal(res.agent, 'alpha-pm')
      assert.equal(res.context, 'sprint-review')
      assert.equal(res.typingTriggered, true)
      assert.equal(res.replied, true)

      // Context creation was called with the topic title
      assert.ok(
        pageCalls.some(
          (c) =>
            c.args[0] === 'agents.alpha-pm.contexts' &&
            c.args[1] === 'add' &&
            c.args[2] === 'Sprint Review',
        ),
      )

      // Binding projected in SQLite
      const binding = store.getBindingByConversation(convId)
      assert.equal(binding.agent, 'alpha-pm')
      assert.equal(binding.context, 'sprint-review')

      // Typing event emitted
      const typingEvents = await eventsClient.query({
        type: 'telegram.typing.requested',
      })
      assert.equal(typingEvents.events.length >= 1, true)
      assert.equal(typingEvents.events[0].payload.messageThreadId, 55)

      // Outbound auto-reply emitted
      const dispatches = await eventsClient.query({
        type: 'coms.interaction.dispatch.requested',
      })
      assert.equal(dispatches.events.length, 1)
      assert.equal(dispatches.events[0].payload.conversationId, convId)
      assert.equal(
        dispatches.events[0].payload.content[0].value,
        'All **blockers** cleared!',
      )

      // Calling dispatchInboundToAgent on bot's own echo must be ignored
      const echoIgnored = await dispatchInboundToAgent({
        event: {
          ...inboundEvent,
          id: 'evt-echo',
          payload: {
            ...inboundEvent.payload,
            channelId: botCh,
            recipients: [{ channelId: userCh, role: 'to' }],
          },
        },
        config: tgConfig,
        store,
        eventsClient,
      })
      assert.equal(echoIgnored.handled, false)
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('routes callbacks, handles CLI send --file --buttons, edit, typing, bind, and SSE bridge', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tg-cli-'))
    const eventsDir = path.join(tmp, 'events')
    const tgConfigPath = path.join(tmp, 'telegram', 'config.yaml')
    const sampleFile = path.join(tmp, 'report.txt')
    fs.writeFileSync(sampleFile, 'hello telegram blob', 'utf8')

    const evCfg = loadEventsConfig({ dirFlag: eventsDir, env: {} })
    ensureDaemonTelegramConfigured({
      eventsHome: eventsDir,
      bridgePluginPath: DEFAULT_BRIDGE_PLUGIN_PATH,
    })
    const { stop } = await runDaemonForeground({
      config: loadEventsConfig({ dirFlag: eventsDir, env: {} }),
    })

    const out = []
    const err = []
    const cli = TelegramCli({
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      execFileSyncImpl: () => Buffer.from(''),
    })

    try {
      let code = await cli.run([
        'bot',
        'add',
        'alpha',
        '--agent',
        'Alpha PM',
        '--token',
        'tok-123',
        '--allow-user',
        '888',
        '--config',
        tgConfigPath,
        '--json',
      ])
      assert.equal(code, 0)

      const convId = deriveConversationId('alpha', 888, 0)
      code = await cli.run([
        'bind',
        '--bot',
        'alpha',
        '--conversation',
        convId,
        '--agent',
        'alpha-pm',
        '--context',
        'Ops Room',
        '--config',
        tgConfigPath,
        '--events-dir',
        eventsDir,
        '--json',
      ])
      assert.equal(code, 0)

      out.length = 0
      code = await cli.run([
        'send',
        '--bot',
        'alpha',
        '--context',
        'ops-room',
        '--file',
        sampleFile,
        '--buttons',
        '[[{"text":"Approve","callback_data":"ok:1"}]]',
        '--config',
        tgConfigPath,
        '--events-dir',
        eventsDir,
        '--json',
        'Ready for signoff',
      ])
      assert.equal(code, 0)
      const sendRes = JSON.parse(out.join(''))
      assert.equal(sendRes.ok, true)
      assert.equal(sendRes.conversationId, convId)

      const client = createEventsClient({ endpoint: evCfg.endpoint })
      const dispatches = await client.query({
        type: 'coms.interaction.dispatch.requested',
      })
      assert.equal(dispatches.events.length, 1)
      assert.equal(dispatches.events[0].payload.content.length, 2)
      assert.ok(dispatches.events[0].payload.content[1].ref)
      assert.equal(
        dispatches.events[0].payload.meta.telegram.buttons[0][0].callback_data,
        'ok:1',
      )

      // Blob file exists on disk via CAS and resolves via media CLI
      out.length = 0
      code = await cli.run([
        'media',
        dispatches.events[0].payload.content[1].ref,
        '--config',
        tgConfigPath,
        '--events-dir',
        eventsDir,
      ])
      assert.equal(code, 0)
      const mediaInfo = JSON.parse(out.join(''))
      assert.equal(mediaInfo[0].exists, true)
      assert.equal(
        fs.readFileSync(mediaInfo[0].filePath, 'utf8'),
        'hello telegram blob',
      )

      // Edit & typing commands emit expected events
      code = await cli.run([
        'edit',
        '--bot',
        'alpha',
        '--context',
        'ops-room',
        '--message-id',
        '321',
        '--config',
        tgConfigPath,
        '--events-dir',
        eventsDir,
        'Updated status',
      ])
      assert.equal(code, 0)

      code = await cli.run([
        'typing',
        '--bot',
        'alpha',
        '--context',
        'ops-room',
        '--config',
        tgConfigPath,
        '--events-dir',
        eventsDir,
      ])
      assert.equal(code, 0)

      // End-to-end SSE bridge picks up telegram.callback.received live
      const tgCfg = loadTelegramConfig({ configPath: tgConfigPath })
      const store = TelegramStore({
        dbPath: evCfg.dbPath,
        filesDir: evCfg.eventsHome + '/files',
        eventsClient: client,
      })
      const handledPrompts = []
      const bridge = await runBridgeForeground({
        config: tgCfg,
        conn: evCfg,
        eventsClient: client,
        store,
        from: 'now',
        execImpl: async () => ({ exitCode: 0, stdout: '{}', stderr: '' }),
        dispatchStreamImpl: async ({ args, onEventLine }) => {
          handledPrompts.push(args[args.length - 1])
          onEventLine({ event: 'dispatched', id: 'cb-1', op: 'follow' })
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              assistantText: 'NO_REPLY',
            }),
            stderr: '',
          }
        },
      })

      await new Promise((r) => setTimeout(r, 80))
      await client.emit({
        type: 'telegram.callback.received',
        version: '1.0.0',
        payload: {
          id: 'cbq-1',
          botId: 'alpha',
          conversationId: convId,
          chatId: 888,
          messageThreadId: 0,
          telegramMessageId: 321,
          callbackQueryId: 'cbq-1',
          fromUserId: 888,
          data: 'ok:1',
        },
      })

      for (let i = 0; i < 30 && handledPrompts.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 40))
      }
      await bridge.stop()

      assert.equal(handledPrompts.length, 1)
      assert.ok(handledPrompts[0].includes('[TELEGRAM CALLBACK]'))
      assert.ok(handledPrompts[0].includes('data: ok:1'))
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('skips autoReply when agent already sent an explicit outbound message during the turn', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tg-norepeat-'))
    const eventsDir = path.join(tmp, 'events')
    const tgDir = path.join(tmp, 'telegram')
    fs.mkdirSync(eventsDir, { recursive: true })
    fs.mkdirSync(tgDir, { recursive: true })

    ensureDaemonTelegramConfigured({
      eventsHome: eventsDir,
      bridgePluginPath: DEFAULT_BRIDGE_PLUGIN_PATH,
    })
    const evCfg = loadEventsConfig({ dirFlag: eventsDir, env: {} })
    const { stop } = await runDaemonForeground({ config: evCfg })
    const eventsClient = createEventsClient({ endpoint: evCfg.endpoint })
    const store = TelegramStore({
      dbPath: evCfg.dbPath,
      filesDir: path.join(eventsDir, 'files'),
      eventsClient,
    })

    const bot = {
      id: 'alpha',
      agent: 'alpha-pm',
      token: 'tok',
      allowedUserIds: [999],
      topicMode: 'lazy',
      defaultContext: 'Telegram',
      autoCreateContexts: true,
      autoReply: true,
    }
    const tgConfig = { telegramHome: tgDir, bots: [bot] }

    try {
      const convId = deriveConversationId('alpha', 999, 0)
      const res = await dispatchInboundToAgent({
        event: {
          id: 'evt-in-2',
          type: 'coms.interaction.emitted',
          version: '1.0.0',
          payload: {
            id: 'int-in-2',
            conversationId: convId,
            channelId: deriveUserChannelId(999),
            recipients: [
              { channelId: deriveBotChannelId('alpha'), role: 'to' },
            ],
            providerUniqueId: 'tg:alpha:999:5',
            occurredAt: Date.now(),
            content: [{ type: 'text/markdown', value: 'Send me buttons' }],
          },
        },
        config: tgConfig,
        store,
        eventsClient,
        execImpl: async () => ({ exitCode: 0, stdout: '{}', stderr: '' }),
        dispatchStreamImpl: async ({ onEventLine }) => {
          onEventLine({ event: 'dispatched', id: 'r2', op: 'follow' })
          await dispatchOutboundMessage({
            bot,
            chatId: 999,
            conversationId: convId,
            text: 'Explicit message with buttons',
            buttons: [[{ text: 'Click', callback_data: 'go' }]],
            eventsClient,
            store,
          })
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              assistantText: 'Sent the buttons!',
            }),
            stderr: '',
          }
        },
      })

      assert.equal(res.handled, true)
      assert.equal(res.replied, false)
      const dispatches = await eventsClient.query({
        type: 'coms.interaction.dispatch.requested',
      })
      assert.equal(dispatches.events.length, 1)
      assert.equal(
        dispatches.events[0].payload.content[0].value,
        'Explicit message with buttons',
      )
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
