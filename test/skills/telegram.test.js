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
        'defaultAllowedUserIds: [9988]',
        'managerBot:',
        '  id: manager',
        '  token:',
        '    env: TG_MGR_TOKEN',
        '  username: test_mgr_bot',
        'bots:',
        '  - id: unit-test-dummy-handle',
        '    agent: Unit Test Dummy Agent',
        '    tokenEnv: TG_DUMMY_TOKEN',
        '    allowedUserIds: [4242]',
      ].join('\n'),
    )

    try {
      const env = {
        TG_DUMMY_TOKEN: 'unit-test-secret-token-123',
        TG_MGR_TOKEN: 'mgr-secret-456',
      }
      const tgCfg = loadTelegramConfig({ homeDir, env })
      assert.equal(
        tgCfg.telegramHome,
        path.join(profileDir, '.page', 'telegram'),
      )
      assert.equal(tgCfg.bots.length, 2)
      assert.equal(tgCfg.bots[0].agent, 'unit-test-dummy-agent')
      assert.equal(tgCfg.bots[0].token, 'unit-test-secret-token-123')
      assert.deepEqual(tgCfg.bots[0].allowedUserIds, [9988, 4242])

      const evCfg = loadEventsConfig({ homeDir, env })
      assert.equal(
        evCfg.telegramConfig.filesDir,
        path.join(profileDir, '.page', 'events', 'files'),
      )
      assert.equal(
        evCfg.telegramConfig.bots[0].token,
        'unit-test-secret-token-123',
      )
      const mgrInDaemon = evCfg.telegramConfig.bots.find(
        (b) => b.id === 'manager',
      )
      assert.ok(mgrInDaemon)
      assert.equal(mgrInDaemon.token, 'mgr-secret-456')
      assert.equal(mgrInDaemon.canManageBots, true)
      assert.deepEqual(mgrInDaemon.allowedUserIds, [9988])

      // Explicit non-existent configPath must stay isolated and never fall back to homeDir
      const isolatedPath = path.join(tmp, 'custom-tg', 'config.yaml')
      const isolated = loadTelegramConfig({
        configPath: isolatedPath,
        homeDir,
        env,
      })
      assert.equal(isolated.configPath, isolatedPath)
      assert.equal(isolated.telegramHome, path.dirname(isolatedPath))
      assert.equal(isolated.bots.length, 0)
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
          id: 'unit-test-dummy-handle',
          agent: 'unit-test-dummy-agent',
          token: 'unit-test-dummy-token',
          username: 'UnitTestDummyBot',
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
      const convId = deriveConversationId('unit-test-dummy-handle', 777, 55)
      const botCh = deriveBotChannelId('unit-test-dummy-handle')
      const userCh = deriveUserChannelId(777)

      await eventsClient.emit({
        type: 'coms.channel.created',
        version: '1.0.0',
        payload: {
          id: botCh,
          type: 'telegram',
          address: 'bot:unit-test-dummy-handle',
          label: 'UnitTestDummyBot',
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
      assert.equal(res.agent, 'unit-test-dummy-agent')
      assert.equal(res.context, 'sprint-review')
      assert.equal(res.typingTriggered, true)
      assert.equal(res.replied, true)

      // Context creation was called with the topic title
      assert.ok(
        pageCalls.some(
          (c) =>
            c.args[0] === 'agents.unit-test-dummy-agent.contexts' &&
            c.args[1] === 'add' &&
            c.args[2] === 'Sprint Review',
        ),
      )

      // Binding projected in SQLite
      const binding = store.getBindingByConversation(convId)
      assert.equal(binding.agent, 'unit-test-dummy-agent')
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
        'unit-test-dummy-handle',
        '--agent',
        'Unit Test Dummy Agent',
        '--token',
        'unit-test-dummy-token',
        '--allow-user',
        '888',
        '--config',
        tgConfigPath,
        '--json',
      ])
      assert.equal(code, 0)

      const convId = deriveConversationId('unit-test-dummy-handle', 888, 0)
      code = await cli.run([
        'bind',
        '--bot',
        'unit-test-dummy-handle',
        '--conversation',
        convId,
        '--agent',
        'unit-test-dummy-agent',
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
        'unit-test-dummy-handle',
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
        'unit-test-dummy-handle',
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
        'unit-test-dummy-handle',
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
          botId: 'unit-test-dummy-handle',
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
      id: 'unit-test-dummy-handle',
      agent: 'unit-test-dummy-agent',
      token: 'unit-test-dummy-token',
      allowedUserIds: [999],
      topicMode: 'lazy',
      defaultContext: 'Telegram',
      autoCreateContexts: true,
      autoReply: true,
    }
    const tgConfig = { telegramHome: tgDir, bots: [bot] }

    try {
      const convId = deriveConversationId('unit-test-dummy-handle', 999, 0)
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
              {
                channelId: deriveBotChannelId('unit-test-dummy-handle'),
                role: 'to',
              },
            ],
            providerUniqueId: 'tg:unit-test-dummy-handle:999:5',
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

  it('merges defaultAllowedUserIds, pairs via /pair code, and bridges Supergroup room topics two-way', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tg-rooms-'))
    const eventsDir = path.join(tmp, 'events')
    const tgDir = path.join(tmp, 'telegram')
    fs.mkdirSync(eventsDir, { recursive: true })
    fs.mkdirSync(tgDir, { recursive: true })

    const cfgPath = path.join(tgDir, 'config.yaml')
    const {
      saveTelegramConfig,
      loadTelegramConfig,
    } = require('../../skills/telegram/lib/config')
    const {
      buildNewBotDeepLink,
      consumePendingManagedBot,
      formatManagedBotUsername,
      persistPairedUserId,
      pollForPairingCode,
      recordPendingManagedBot,
      validateTelegramBotUsername,
    } = require('../../skills/telegram/lib/onboarding')
    const {
      RoomTelegramBridge,
    } = require('../../skills/telegram/lib/roomBridge')

    assert.equal(
      formatManagedBotUsername({ agent: 'oh1-alpha-assistant' }),
      'oh1_alpha_assistant_bot',
    )
    const longUser = formatManagedBotUsername({
      agent: 'very-long-agent-slug-name-exceeding-32',
    })
    assert.ok(longUser.length <= 32 && longUser.endsWith('_bot'))
    assert.equal(validateTelegramBotUsername(longUser).ok, true)
    assert.equal(validateTelegramBotUsername('bad-hyphen_bot').ok, false)

    saveTelegramConfig({
      configPath: cfgPath,
      data: {
        defaultAllowedUserIds: [555],
        supergroupChatId: -100999888,
        managerBot: {
          id: 'manager',
          token: 'mgr-tok',
          username: 'charles_mgr_bot',
        },
        bots: [{ id: 'aria-bot', agent: 'aria', token: 'aria-tok' }],
      },
    })

    const cfg = loadTelegramConfig({ configPath: cfgPath })
    assert.equal(cfg.supergroupChatId, -100999888)
    assert.deepEqual(cfg.bots[0].allowedUserIds, [555])
    assert.equal(cfg.bots[0].ignoreGroupInbound, true)
    assert.equal(cfg.managerBot.canManageBots, true)

    const link = buildNewBotDeepLink({
      managerUsername: 'charles_mgr_bot',
      suggestedUsername: 'coder_charles_bot',
      suggestedName: 'Coder',
    })
    assert.equal(
      link,
      'https://t.me/newbot/charles_mgr_bot/coder_charles_bot?name=Coder',
    )

    // Mock getUpdates pairing check
    const paired = await pollForPairingCode({
      token: 'mgr-tok',
      code: '731920',
      timeoutMs: 500,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          ok: true,
          result: [
            {
              update_id: 10,
              message: {
                from: {
                  id: 777111,
                  username: 'charles',
                  first_name: 'Charles',
                },
                chat: { id: 777111 },
                text: '/pair 731920',
              },
            },
          ],
        }),
      }),
    })
    assert.equal(paired.userId, 777111)
    persistPairedUserId({ configPath: cfgPath, userId: paired.userId })
    const reloaded = loadTelegramConfig({ configPath: cfgPath })
    assert.ok(reloaded.defaultAllowedUserIds.includes(777111))

    // Supergroup RoomTelegramBridge: outbound room message -> createForumTopic + dispatch with agent's own bot,
    // and inbound Supergroup topic human reply -> room.message.posted
    const emitted = []
    const tgCalls = []
    const bridge = RoomTelegramBridge({
      config: reloaded,
      eventsClient: {
        query: async () => ({ events: [] }),
        emit: async (evt) => {
          emitted.push(evt)
          return { ok: true }
        },
      },
      fetchImpl: async (url, opts) => {
        const body = JSON.parse(opts.body)
        tgCalls.push({ url, body })
        return {
          ok: true,
          json: async () => ({
            ok: true,
            result: { message_thread_id: 42 },
          }),
        }
      },
    })

    try {
      await bridge.handleEvent({
        type: 'room.message.posted',
        payload: {
          roomId: 'auth-refactor',
          title: 'Auth Refactor',
          from: 'aria',
          text: 'Should tokens expire in 7d?',
        },
      })

      assert.equal(tgCalls.length, 1)
      assert.ok(tgCalls[0].url.includes('createForumTopic'))
      assert.equal(tgCalls[0].body.chat_id, -100999888)

      const dispatchEvt = emitted.find(
        (e) => e.type === 'coms.interaction.dispatch.requested',
      )
      assert.ok(dispatchEvt)
      assert.equal(
        dispatchEvt.payload.channelId,
        deriveBotChannelId('aria-bot'),
      )
      assert.deepEqual(dispatchEvt.payload.meta.telegram, {
        chatId: -100999888,
        messageThreadId: 42,
      })

      // Inbound human message in that Supergroup topic -> room.message.posted (deduped)
      const convId = deriveConversationId('manager', -100999888, 42)
      const inRes = await bridge.handleEvent({
        type: 'coms.interaction.emitted',
        payload: {
          id: 'int-sg-1',
          conversationId: convId,
          providerUniqueId: 'tg:manager:-100999888:901',
          content: [{ type: 'text/markdown', value: 'Use 7d please!' }],
        },
      })
      assert.equal(inRes.forwardedToRoom, true)

      const roomMsg = emitted.find((e) => e.type === 'room.message.posted')
      assert.ok(roomMsg)
      assert.equal(roomMsg.payload.roomId, 'auth-refactor')
      assert.equal(roomMsg.payload.from, 'human')
      assert.equal(roomMsg.payload.text, 'Use 7d please!')

      // Manager bot must not dispatch DMs to an agent or appear under Configured Agents in TUI
      const mgrInbound = await dispatchInboundToAgent({
        event: {
          type: 'coms.interaction.emitted',
          payload: {
            id: 'int-mgr-dm',
            conversationId: deriveConversationId('manager', 777111, 0),
            channelId: deriveUserChannelId(777111),
            recipients: [
              { channelId: deriveBotChannelId('manager'), role: 'to' },
            ],
            providerUniqueId: 'tg:manager:777111:10',
            content: [{ type: 'text/markdown', value: 'hello manager' }],
          },
        },
        config: reloaded,
        store: { close: () => {} },
        eventsClient: { emit: async () => ({}) },
      })
      assert.equal(mgrInbound.handled, false)
      assert.equal(mgrInbound.reason, 'manager-bot-no-agent')

      const tgTuiFactory = require('../../skills/telegram/tui')
      const tgTui = tgTuiFactory({
        profileRoot: tmp,
        getScope: () => ({ level: 'profile', profile: 'test' }),
        listAgents: () => [{ slug: 'aria' }],
        redraw: () => {},
        notify: () => {},
      })
      fs.mkdirSync(path.join(tmp, '.page', 'telegram'), { recursive: true })
      fs.writeFileSync(
        path.join(tmp, '.page', 'telegram', 'config.yaml'),
        fs.readFileSync(cfgPath, 'utf8'),
      )
      tgTui.onMount()
      const rendered = JSON.stringify(
        tgTui.renderMain({ scope: { level: 'profile', profile: 'test' } }),
      )
      assert.ok(rendered.includes('@charles_mgr_bot'))
      assert.ok(!rendered.includes('"manager       "'))

      // Pending managed bot intent maps telegram.managed_bot.updated cleanly to target agent
      recordPendingManagedBot({
        configPath: cfgPath,
        agent: 'oh1-alpha-assistant',
        suggestedUsername: 'oh1_alpha_assistant_bot',
      })
      const mbRes = await bridge.handleEvent({
        type: 'telegram.managed_bot.updated',
        payload: {
          managedBotUserId: 555666,
          username: 'oh1_alpha_assistant_bot',
          name: 'Alpha',
          token: '999:MANAGED_TOKEN',
        },
      })
      assert.equal(mbRes.handled, true)
      assert.equal(mbRes.managedBot.agent, 'oh1-alpha-assistant')
      assert.equal(mbRes.managedBot.topicMode, 'off')
      assert.equal(consumePendingManagedBot({ configPath: cfgPath }), null)
      const afterManaged = loadTelegramConfig({ configPath: cfgPath })
      assert.ok(
        afterManaged.bots.some(
          (b) =>
            b.agent === 'oh1-alpha-assistant' &&
            b.token === '999:MANAGED_TOKEN',
        ),
      )
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('emits coms.conversation.read only upon .jsonl persistence and replays unread 24h events on startup', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tg-ack-'))
    try {
      const {
        deriveBotChannelId,
      } = require('@sullux/event-engine-telegram-plugin/lib/ids')
      const {
        dispatchInboundToAgent,
      } = require('../../skills/telegram/lib/routing')
      const {
        runBridgeForeground,
      } = require('../../skills/telegram/lib/bridgeRunner')
      const { TelegramStore } = require('../../skills/telegram/lib/store')

      const botId = 'unit-test-dummy-bot'
      const botChannelId = deriveBotChannelId(botId)
      const config = {
        telegramHome: tmp,
        bridgePidPath: path.join(tmp, 'bridge.pid'),
        bridgeLogPath: path.join(tmp, 'bridge.log'),
        filesDir: path.join(tmp, 'files'),
        bots: [
          {
            id: botId,
            agent: 'unit-test-dummy-agent',
            token: 'tok',
            role: 'agent',
            topicMode: 'off',
            autoCreateContexts: false,
            autoReply: false,
            allowedUserIds: [111],
          },
        ],
      }

      const emitted = []
      const fakeEventsClient = {
        emit: async (ev) => {
          emitted.push(ev)
          return { id: `ev_${emitted.length}`, status: 'accepted' }
        },
      }
      const fakeStore = {
        getBindingByConversation: () => null,
        getTopicByConversation: () => null,
        hasOutboundDispatchSince: () => false,
      }

      const mkInbound = (id, ts) => ({
        id: `evt_${id}`,
        timestamp: ts,
        type: 'coms.interaction.emitted',
        payload: {
          id,
          conversationId: 'conv-1',
          channelId: 'user-chan-1',
          recipients: [{ channelId: botChannelId, role: 'to' }],
          providerUniqueId: `tg:${botId}:111:${id}`,
          content: [{ type: 'text/markdown', value: `msg ${id}` }],
        },
      })

      // 1. Crash after dispatched (before persisted) -> NO coms.conversation.read emitted
      const crashRes = await dispatchInboundToAgent({
        event: mkInbound('int-1', 1_000_000),
        config,
        store: fakeStore,
        eventsClient: fakeEventsClient,
        dispatchStreamImpl: async ({ onEventLine }) => {
          onEventLine({ event: 'dispatched' })
          return { exitCode: 254, stdout: '', stderr: 'spawn pi ENOENT' }
        },
        typingIntervalMs: 0,
      })
      assert.equal(crashRes.ok, false)
      assert.equal(crashRes.readAcked, false)
      assert.equal(
        emitted.some((e) => e.type === 'coms.conversation.read'),
        false,
      )

      // 2. Persisted event fires -> coms.conversation.read emitted immediately
      const okRes = await dispatchInboundToAgent({
        event: mkInbound('int-1', 1_000_000),
        config,
        store: fakeStore,
        eventsClient: fakeEventsClient,
        dispatchStreamImpl: async ({ onEventLine }) => {
          onEventLine({ event: 'dispatched' })
          onEventLine({ event: 'persisted' })
          return { exitCode: 0, stdout: JSON.stringify({ ok: true }) }
        },
        typingIntervalMs: 0,
      })
      assert.equal(okRes.ok, true)
      assert.equal(okRes.readAcked, true)
      const readEvt = emitted.find((e) => e.type === 'coms.conversation.read')
      assert.deepEqual(readEvt.payload, {
        conversationId: 'conv-1',
        channelId: botChannelId,
        latestSeenInteractionId: 'int-1',
      })

      // 3. Startup replay catches unread within 24h, skips already-read & >24h old
      const nowMs = 2_000_000_000
      const oldTs = nowMs - 25 * 60 * 60 * 1000
      const recent1 = mkInbound('int-read', nowMs - 5000)
      const recent2 = mkInbound('int-unread', nowMs - 2000)
      const tooOld = mkInbound('int-old', oldTs)

      const replayedPrompts = []
      const replayReads = []
      const replayClient = {
        query: async ({ type, predicate }) => {
          if (type === 'coms.interaction.emitted') {
            const gte = predicate?.['.timestamp']?.gte ?? 0
            const all = [tooOld, recent1, recent2].filter(
              (e) => e.timestamp >= gte,
            )
            return { events: all, nextCursor: all.at(-1)?.id || '' }
          }
          if (type === 'coms.conversation.read') {
            return {
              events: [
                {
                  id: 'evt_read_1',
                  timestamp: nowMs - 4000,
                  type: 'coms.conversation.read',
                  payload: {
                    conversationId: 'conv-1',
                    channelId: botChannelId,
                    latestSeenInteractionId: 'int-read',
                  },
                },
              ],
              nextCursor: 'evt_read_1',
            }
          }
          return { events: [], nextCursor: '' }
        },
        emit: async (ev) => {
          if (ev.type === 'coms.conversation.read') replayReads.push(ev.payload)
          return { id: 'ev_ack', status: 'accepted' }
        },
        subscribe: () => ({ close: () => {} }),
      }

      const runner = await runBridgeForeground({
        config,
        conn: { filesDir: path.join(tmp, 'files') },
        eventsClient: replayClient,
        store: TelegramStore({ dbPath: ':memory:' }),
        now: () => nowMs,
        dispatchStreamImpl: async ({ args, onEventLine }) => {
          replayedPrompts.push(args.at(-1))
          onEventLine({ event: 'persisted' })
          return { exitCode: 0, stdout: JSON.stringify({ ok: true }) }
        },
        typingIntervalMs: 0,
      })
      await new Promise((r) => setTimeout(r, 30))
      await runner.stop()

      assert.equal(replayedPrompts.length, 1)
      assert.ok(replayedPrompts[0].includes('msg int-unread'))
      assert.equal(replayReads.length, 1)
      assert.equal(replayReads[0].latestSeenInteractionId, 'int-unread')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
