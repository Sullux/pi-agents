const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loadEventsConfig } = require('../../skills/events/lib/config')
const { buildEventPredicate } = require('../../skills/events/lib/predicate')
const { EventsClient } = require('../../skills/events/lib/client')
const { runDaemonForeground } = require('../../skills/events/lib/daemonManager')
const {
  dispatchHookEvent,
  formatEventEnvelope,
  startHookStreams,
} = require('../../skills/events/lib/hooks')
const { EventsCli } = require('../../skills/events/lib/cli')

describe('skills/events (profile-scoped event bus daemon, SSE client, hooks, federation)', () => {
  it('resolves profile-scoped events home for active profile isolation', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-events-prof-'))
    const homeDir = path.join(tmp, 'home')
    const cfgDir = path.join(homeDir, '.config', 'page')
    fs.mkdirSync(cfgDir, { recursive: true })
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({ activeProfile: 'work' }),
    )
    fs.writeFileSync(
      path.join(cfgDir, 'profiles.json'),
      JSON.stringify({
        personal: { path: path.join(tmp, 'personal') },
        work: { path: path.join(tmp, 'work') },
      }),
    )

    try {
      const workCfg = loadEventsConfig({ homeDir, env: {} })
      assert.equal(
        workCfg.eventsHome,
        path.join(tmp, 'work', '.page', 'events'),
      )
      assert.equal(
        workCfg.endpoint,
        `unix://${path.join(tmp, 'work', '.page', 'events', 'events.sock')}`,
      )

      const personalCfg = loadEventsConfig({
        homeDir,
        profileFlag: 'personal',
        env: {},
      })
      assert.equal(
        personalCfg.eventsHome,
        path.join(tmp, 'personal', '.page', 'events'),
      )
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('builds predicates with version, glob matching, and payload filters', () => {
    const pred = buildEventPredicate({
      type: 'message.sent@1.0.0',
      where: ['to=Alpha', 'priority=1'],
    })
    assert.deepEqual(pred, {
      every: [
        { '.type': 'message.sent' },
        { '.version': '1.0.0' },
        { '.payload.to': 'Alpha' },
        { '.payload.priority': 1 },
      ],
    })

    const globPred = buildEventPredicate({ type: 'email.*' })
    assert.deepEqual(globPred, { '.type': { match: 'email.*' } })
  })

  it('runs UDS daemon, streams live SSE with from=now default, and dispatches structured YAML page follow', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-events-uds-'))
    const config = loadEventsConfig({ dirFlag: tmp, env: {} })
    const { stop } = await runDaemonForeground({ config })
    const client = EventsClient({ endpoint: config.endpoint })
    const dispatched = []

    try {
      const health = await client.health()
      assert.equal(health.ok, true)

      // Pre-existing historical event must NOT flood a default from=now subscription
      await client.emit({
        type: 'message.sent',
        version: '1.0.0',
        payload: { from: 'Gamma', to: 'Alpha', body: 'Old history' },
      })

      const received = []
      const streams = startHookStreams({
        hooks: [
          {
            id: 'alpha-inbox',
            type: 'message.sent@1.0.0',
            where: ['to=Alpha'],
            from: 'now',
            follow: 'Alpha',
            context: 'Messages: {{payload.from}}',
          },
        ],
        client,
        pageBin: 'page',
        execImpl: async (bin, args) => {
          dispatched.push({ bin, args })
          received.push(args)
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      })

      // Give SSE subscription a moment to open
      await new Promise((r) => setTimeout(r, 80))

      // Non-matching recipient should be filtered out
      await client.emit({
        type: 'message.sent',
        version: '1.0.0',
        payload: { from: 'Beta', to: 'OtherAgent', body: 'Not for Alpha' },
      })

      // Matching event arrives immediately
      await client.emit({
        type: 'message.sent',
        version: '1.0.0',
        deduplicationId: 'msg-alpha-1',
        payload: {
          from: 'Beta',
          to: 'Alpha',
          kind: 'handoff',
          body: 'PR #42 ready',
        },
      })

      const deadline = Date.now() + 2000
      while (received.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20))
      }
      streams.close()

      assert.equal(dispatched.length, 1)
      assert.equal(dispatched[0].bin, 'page')
      assert.deepEqual(dispatched[0].args.slice(0, 4), [
        'agents.alpha',
        'follow',
        '--context',
        'Messages: Beta',
      ])
      assert.ok(dispatched[0].args[4].includes('[EVENT message.sent@1.0.0]'))
      assert.ok(dispatched[0].args[4].includes('PR #42 ready'))

      // Query returns both historical and live events cleanly
      const qRes = await client.query({
        predicate: buildEventPredicate({
          type: 'message.sent',
          where: ['to=Alpha'],
        }),
      })
      assert.equal(qRes.events.length, 2)
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('supports TCP + Bearer auth federation and deduplicates forwarded cycles', async () => {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'page-ev-a-'))
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'page-ev-b-'))
    const cfgA = loadEventsConfig({ dirFlag: tmpA, env: {} })
    const cfgB = loadEventsConfig({ dirFlag: tmpB, env: {} })

    const daemonA = await runDaemonForeground({ config: cfgA })
    const daemonB = await runDaemonForeground({
      config: cfgB,
      host: '127.0.0.1',
      port: 0,
      token: 'secret-b',
    })

    const tcpPortB = daemonB.apiPlugin.getServer().getAddresses().tcp.port
    const tcpEndpointB = `http://127.0.0.1:${tcpPortB}`

    const clientA = EventsClient({ endpoint: cfgA.endpoint })
    const clientBNoAuth = EventsClient({ endpoint: tcpEndpointB })
    const clientBAuth = EventsClient({
      endpoint: tcpEndpointB,
      token: 'secret-b',
    })

    try {
      await assert.rejects(() => clientBNoAuth.health(), {
        statusCode: 401,
        message: /Unauthorized/,
      })
      assert.equal((await clientBAuth.health()).ok, true)

      const fwdHook = {
        id: 'fwd-to-b',
        forward: tcpEndpointB,
        forwardToken: 'secret-b',
      }
      const receiptA = await clientA.emit({
        type: 'email.allowed',
        payload: { from: 'nat@sullux.com', subject: 'Hello' },
      })
      const qA = await clientA.query({ type: 'email.allowed', limit: 1 })
      assert.equal(qA.events.length, 1)
      const fwd1 = await dispatchHookEvent({
        hook: fwdHook,
        event: qA.events[0],
      })
      assert.equal(fwd1.action, 'forward')
      assert.equal(fwd1.status, 'processed')

      // Re-forwarding the same event id is idempotently deduplicated
      const fwd2 = await dispatchHookEvent({
        hook: fwdHook,
        event: qA.events[0],
      })
      assert.equal(fwd2.status, 'duplicate')

      const qB = await clientBAuth.query({ type: 'email.allowed', limit: 10 })
      assert.equal(qB.events.length, 1)
      assert.equal(qB.events[0].payload.from, 'nat@sullux.com')
      assert.ok(receiptA.id)
    } finally {
      await daemonA.stop()
      await daemonB.stop()
      fs.rmSync(tmpA, { recursive: true, force: true })
      fs.rmSync(tmpB, { recursive: true, force: true })
    }
  })

  it('EventsCli handles hooks CRUD, emit, query, and subscribe --once', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-ev-cli-'))
    const cfg = loadEventsConfig({ dirFlag: tmp, env: {} })
    const { stop } = await runDaemonForeground({ config: cfg })
    const out = []
    const followed = []

    const cli = EventsCli({
      env: { ...process.env, PAGE_EVENTS_HOME: tmp },
      stdout: (s) => out.push(s),
      execImpl: async (bin, args) => {
        followed.push({ bin, args })
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })

    try {
      await cli.run([
        'hooks',
        'add',
        '--id',
        'beta-alerts',
        '--type',
        'alert.raised',
        '--follow',
        'Beta',
        '--context',
        'Alerts',
      ])
      out.length = 0
      await cli.run(['hooks', 'list', '--json'])
      const hooks = JSON.parse(out.join(''))
      assert.equal(hooks.length, 1)
      assert.equal(hooks[0].id, 'beta-alerts')

      // Start subscribe --once in background, then emit matching event
      const subPromise = cli.run([
        'subscribe',
        '--type',
        'message.sent@1.0.0',
        '--where',
        'to=Alpha',
        '--follow',
        'Alpha',
        '--once',
        '--no-autostart',
      ])
      await new Promise((r) => setTimeout(r, 80))

      out.length = 0
      await cli.run([
        'emit',
        'message.sent@1.0.0',
        '--data',
        'from=Beta',
        '--data',
        'to=Alpha',
        '--data',
        'body=Ready',
        '--no-autostart',
        '--json',
      ])
      const receipt = JSON.parse(out.join(''))
      assert.equal(receipt.status, 'processed')

      const code = await subPromise
      assert.equal(code, 0)
      assert.equal(followed.length, 1)
      assert.equal(followed[0].args[0], 'agents.alpha')
      assert.equal(followed[0].args[1], 'follow')
      assert.ok(
        formatEventEnvelope({ type: 'x', payload: {} }).includes(
          '[EVENT x@1.0.0]',
        ),
      )

      assert.equal(await cli.run(['hooks', 'remove', 'beta-alerts']), 0)
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('routes inter-agent coms.interaction.emitted via --for-agent and runs schedules-plugin inside events daemon', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-ev-unified-'))
    const cfg = loadEventsConfig({
      dirFlag: tmp,
      env: {},
    })
    cfg.schedulesConfig = { pollIntervalMs: 30 }
    const { stop } = await runDaemonForeground({ config: cfg })
    const out = []
    const dispatched = []
    const client = EventsClient({ endpoint: cfg.endpoint })

    const cli = EventsCli({
      env: { ...process.env, PAGE_EVENTS_HOME: tmp },
      stdout: (s) => out.push(s),
      execImpl: async (bin, args) => {
        dispatched.push({ bin, args })
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })

    const { startHookStreams } = require('../../skills/events/lib/hooks')
    const { DatabaseSync } = require('node:sqlite')

    try {
      await cli.run([
        'hooks',
        'add',
        '--for-agent',
        'Researcher',
        '--context',
        'Inbox',
      ])
      const { loadHooks } = require('../../skills/events/lib/hooks')
      const streams = startHookStreams({
        hooks: loadHooks(cfg.hooksPath),
        client,
        execImpl: async (bin, args) => {
          dispatched.push({ bin, args })
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      })

      try {
        await new Promise((r) => setTimeout(r, 80))

        // 1. Inter-agent coms message -> Researcher only (not other agents)
        await cli.run([
          'msg',
          '--from',
          'Assistant',
          '--to',
          'OtherAgent',
          '--no-autostart',
          'Ignore me',
        ])
        await cli.run([
          'msg',
          '--from',
          'Assistant',
          '--to',
          'Researcher',
          '--no-autostart',
          'Please audit PR #99',
        ])

        await new Promise((r) => setTimeout(r, 120))
        assert.equal(dispatched.length, 1)
        assert.equal(dispatched[0].args[0], 'agents.researcher')
        assert.equal(dispatched[0].args[1], 'follow')
        assert.ok(dispatched[0].args[4].includes('Please audit PR #99'))

        // Verify communications-plugin projected into coms_interactions
        const readDb = new DatabaseSync(cfg.dbPath, { readOnly: true })
        try {
          const rows = readDb
            .prepare(`SELECT id, content FROM coms_interactions`)
            .all()
          assert.equal(rows.length, 2)
        } finally {
          readDb.close()
        }

        // 2. Unified schedules-plugin fires timer.follow.requested -> builtin router stream
        await client.emit({
          type: 'schedule.registered',
          version: '1.0.0',
          payload: {
            scheduleId: 'sched-unified-1',
            at: Date.now() + 20,
            targetEvent: {
              type: 'timer.follow.requested',
              version: '1.0.0',
              payload: {
                scheduleId: 'sched-unified-1',
                follow: 'Planner',
                context: 'Timers',
                message: 'Time is up!',
              },
            },
          },
        })

        await new Promise((r) => setTimeout(r, 160))
        assert.equal(dispatched.length, 2)
        assert.equal(dispatched[1].args[0], 'agents.planner')
        assert.equal(dispatched[1].args[1], 'follow')
        assert.equal(dispatched[1].args[4], 'Time is up!')
      } finally {
        streams.close()
      }
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('discovers skill events.yaml manifests, saves/loads hooks/*.yaml rules, dispatches steer & skill handlers, and hot-reloads router', async () => {
    const {
      discoverSkillManifests,
      buildFlowGraph,
    } = require('../../skills/events/lib/manifests')
    const {
      loadHooks,
      saveHookRule,
      removeHook,
      runRouterForeground,
    } = require('../../skills/events/lib/hooks')

    const manifests = discoverSkillManifests({
      repoRoot: path.resolve(__dirname, '../..'),
    })
    assert.ok(manifests.some((m) => m.skill === 'email'))
    assert.ok(manifests.some((m) => m.skill === 'memory'))
    const memManifest = manifests.find((m) => m.skill === 'memory')
    assert.ok(
      memManifest.handlers.some((h) => h.qualifiedId === 'skill:memory:record'),
    )

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-events-wf-'))
    const cfg = loadEventsConfig({ dirFlag: tmp, env: {} })
    const { stop } = await runDaemonForeground({ config: cfg })
    const client = EventsClient({ endpoint: cfg.endpoint })
    const dispatched = []
    const abortController = new AbortController()

    try {
      saveHookRule({
        hooksPath: cfg.hooksPath,
        hooksDir: cfg.hooksDir,
        hook: {
          id: 'steer-inbox',
          enabled: true,
          type: 'email.allowed',
          where: ['account=work'],
          handler: 'agent',
          params: {
            agent: 'Aria',
            mode: 'steer',
            context: 'Email: {{account}}',
          },
        },
      })
      assert.ok(fs.existsSync(path.join(cfg.hooksDir, 'steer-inbox.yaml')))

      const loaded = loadHooks(cfg.hooksPath, fs, { hooksDir: cfg.hooksDir })
      assert.equal(loaded.length, 1)

      const flow = buildFlowGraph({ manifests, hooks: loaded })
      const emailNode = flow.find((n) => n.type === 'email.received')
      assert.equal(emailNode.plugin, 'triagePlugin')
      assert.ok(
        emailNode.outputs.some(
          (o) => o.type === 'email.allowed' && o.hooks.length === 1,
        ),
      )

      const routerPromise = runRouterForeground({
        config: cfg,
        signal: abortController.signal,
        watchIntervalMs: 50,
        execImpl: async (bin, args) => {
          dispatched.push({ bin, args })
          return { exitCode: 0, stdout: '', stderr: '' }
        },
      })

      await new Promise((r) => setTimeout(r, 80))

      // Dynamically add a skill:memory:record rule while router is running -> hot-reload picks it up
      saveHookRule({
        hooksPath: cfg.hooksPath,
        hooksDir: cfg.hooksDir,
        hook: {
          id: 'mem-record',
          enabled: true,
          type: 'email.allowed',
          handler: 'skill:memory:record',
          params: {
            topic: 'inbox',
            summary: '{{from}}: {{subject}}',
            importance: '0.8',
          },
        },
      })

      await new Promise((r) => setTimeout(r, 150))

      await client.emit({
        type: 'email.allowed',
        version: '1.0.0',
        payload: {
          account: 'work',
          from: 'bob@example.com',
          subject: 'Quarterly plan',
        },
      })

      const deadline = Date.now() + 2000
      while (dispatched.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20))
      }

      assert.equal(dispatched.length, 2)
      const agentCall = dispatched.find((d) => d.bin === 'page')
      assert.deepEqual(agentCall.args.slice(0, 4), [
        'agents.aria',
        'steer',
        '--context',
        'Email: work',
      ])

      const skillCall = dispatched.find((d) => d.bin === process.execPath)
      assert.ok(
        skillCall.args[0].endsWith('skills/memory/eventHandlers/record.js'),
      )
      const pIdx = skillCall.args.indexOf('--params')
      const passedParams = JSON.parse(skillCall.args[pIdx + 1])
      assert.equal(passedParams.summary, 'bob@example.com: Quarterly plan')

      assert.equal(
        removeHook({
          hooksPath: cfg.hooksPath,
          hooksDir: cfg.hooksDir,
          id: 'mem-record',
        }),
        true,
      )
      abortController.abort()
      await routerPromise
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('computes agent inbox status semantically, toggles non-destructively, and supports `events inbox` CLI', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-events-inbox-'))
    const { EventsCli } = require('../../skills/events/lib/cli')
    const {
      getAgentInboxStatus,
      setAgentInboxEnabled,
    } = require('../../skills/events/lib/agentInbox')
    const { saveHookRule } = require('../../skills/events/lib/hooks')
    const { deriveAgentChannelId } = require('../../skills/events/lib/coms')

    try {
      const hooksPath = path.join(tmp, 'subscriptions.yaml')
      const hooksDir = path.join(tmp, 'hooks')

      // Initially false
      assert.equal(
        getAgentInboxStatus({ hooksPath, hooksDir, agentSlug: 'alpha' })
          .enabled,
        false,
      )

      // Manual custom-ID hook is recognized semantically as enabled=true
      saveHookRule({
        hooksPath,
        hooksDir,
        hook: {
          id: 'custom-alpha-inbox',
          enabled: true,
          type: 'coms.interaction.emitted',
          recipientChannelId: deriveAgentChannelId('alpha'),
          handler: 'agent',
          params: {
            agent: 'alpha',
            mode: 'follow',
            prompt: 'Custom prompt: {{payload.body}}',
          },
        },
      })
      const detected = getAgentInboxStatus({
        hooksPath,
        hooksDir,
        agentSlug: 'alpha',
      })
      assert.equal(detected.enabled, true)
      assert.equal(detected.activeHook.id, 'custom-alpha-inbox')

      // Toggling false disables non-destructively (preserving custom prompt)
      const dis = setAgentInboxEnabled({
        hooksPath,
        hooksDir,
        agentSlug: 'alpha',
        enabled: false,
      })
      assert.equal(dis.action, 'disabled')
      assert.equal(
        getAgentInboxStatus({ hooksPath, hooksDir, agentSlug: 'alpha' })
          .enabled,
        false,
      )

      // Toggling true re-enables the existing customized hook
      const en = setAgentInboxEnabled({
        hooksPath,
        hooksDir,
        agentSlug: 'alpha',
        enabled: true,
      })
      assert.equal(en.action, 'enabled')
      assert.equal(en.hook.id, 'custom-alpha-inbox')
      assert.equal(en.hook.params.prompt, 'Custom prompt: {{payload.body}}')

      // CLI `events inbox enable|status|disable` creates default hook for new agent
      const out = []
      const cli = EventsCli({
        stdout: (s) => out.push(s),
        stderr: () => {},
      })
      assert.equal(
        await cli.run(['inbox', 'enable', 'beta', '--dir', tmp, '--json']),
        0,
      )
      const enJson = JSON.parse(out.at(-1))
      assert.equal(enJson.enabled, true)
      assert.equal(enJson.hook.id, 'agent-beta')

      assert.equal(
        await cli.run(['inbox', 'status', 'beta', '--dir', tmp, '--json']),
        0,
      )
      assert.equal(JSON.parse(out.at(-1)).enabled, true)

      assert.equal(
        await cli.run(['inbox', 'disable', 'beta', '--dir', tmp, '--json']),
        0,
      )
      assert.equal(JSON.parse(out.at(-1)).enabled, false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('events router emits coms.conversation.read on persisted ack and replays unread 24h coms interactions on startup', async () => {
    const { deriveAgentChannelId } = require('../../skills/events/lib/coms')
    const { startHookStreams } = require('../../skills/events/lib/hooks')

    const alphaChan = deriveAgentChannelId('unit-test-alpha')
    const hook = {
      id: 'agent-unit-test-alpha',
      enabled: true,
      type: 'coms.interaction.emitted',
      recipientChannelId: alphaChan,
      from: 'now',
      handler: 'agent',
      params: { agent: 'unit-test-alpha', mode: 'follow' },
    }

    const nowMs = 3_000_000_000
    const mkMsg = (id, ts) => ({
      id: `ev_${id}`,
      timestamp: ts,
      type: 'coms.interaction.emitted',
      payload: {
        id,
        conversationId: 'conv-agent-1',
        channelId: 'sender-chan',
        recipients: [{ channelId: alphaChan, role: 'to' }],
        content: [{ type: 'text/markdown', value: `Body ${id}` }],
      },
    })

    const oldEv = mkMsg('old', nowMs - 25 * 60 * 60 * 1000)
    const seenEv = mkMsg('seen', nowMs - 6000)
    const missedEv = mkMsg('missed', nowMs - 2000)

    const dispatchedArgs = []
    const readAcks = []
    const fakeClient = {
      query: async ({ type, predicate }) => {
        if (type === 'coms.interaction.emitted') {
          const gte = predicate?.['.timestamp']?.gte ?? 0
          const all = [oldEv, seenEv, missedEv].filter(
            (e) => e.timestamp >= gte,
          )
          return { events: all, nextCursor: all.at(-1)?.id || '' }
        }
        if (type === 'coms.conversation.read') {
          return {
            events: [
              {
                id: 'ev_read_seen',
                timestamp: nowMs - 5000,
                type: 'coms.conversation.read',
                payload: {
                  conversationId: 'conv-agent-1',
                  channelId: alphaChan,
                  latestSeenInteractionId: 'seen',
                },
              },
            ],
            nextCursor: 'ev_read_seen',
          }
        }
        return { events: [], nextCursor: '' }
      },
      emit: async (ev) => {
        if (ev.type === 'coms.conversation.read') readAcks.push(ev.payload)
        return { id: 'ack_1', status: 'accepted' }
      },
      subscribe: () => ({ close: () => {} }),
    }

    const streams = startHookStreams({
      hooks: [hook],
      client: fakeClient,
      includeBuiltins: false,
      now: () => nowMs,
      dispatchStreamImpl: async ({ args, onEventLine }) => {
        dispatchedArgs.push(args)
        onEventLine({ event: 'dispatched' })
        onEventLine({ event: 'persisted' })
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' }
      },
    })

    await new Promise((r) => setTimeout(r, 40))
    streams.close()

    assert.equal(dispatchedArgs.length, 1)
    assert.ok(dispatchedArgs[0].includes('--stream-events'))
    assert.ok(dispatchedArgs[0].some((a) => a.includes('Body missed')))
    assert.equal(readAcks.length, 1)
    assert.deepEqual(readAcks[0], {
      conversationId: 'conv-agent-1',
      channelId: alphaChan,
      latestSeenInteractionId: 'missed',
    })
  })
})
