const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MemoryStore } = require('../../skills/memory/lib/store')
const {
  MemoryBridge,
  resolveMemoryBridgeDbPath,
  stripInjectedMemoryBlocks,
  parseTransportEnvelope,
  buildCompositeQuery,
  selectImplicitHits,
} = require('../../src/runtime/memoryBridge')
const { SettingsResolver } = require('../../src/config/settings')
const { SystemConfig } = require('../../src/config/system')
const { AgentConfig } = require('../../src/config/agent')

describe('Phase M2: MemoryBridge & compaction distillation', () => {
  it('resolves db path and strips injected recall blocks cleanly', () => {
    assert.equal(
      resolveMemoryBridgeDbPath({ env: { PAGE_AGENT_HOME: '/tmp/Alpha' } }),
      path.resolve('/tmp/Alpha/memory/memory.db'),
    )
    const cleaned = stripInjectedMemoryBlocks(
      '[Relevant Memory]\n- [fact] old\n[/Relevant Memory]\nReal prompt',
    )
    assert.equal(cleaned, 'Real prompt')
  })

  it('injects relevant hits at run start, dedupes per epoch, excludes live window, and tracks usefulness', async () => {
    let clock = 1_000_000
    const store = MemoryStore({ dbPath: ':memory:', now: () => clock })
    const bridge = MemoryBridge({
      store,
      now: () => clock,
      minImplicitScore: 0.2,
    })

    try {
      await store.record({
        key: 'style.prettier',
        kind: 'preference',
        tags: ['prettier', 'formatting'],
        content:
          'Run npx prettier --write with printWidth 80 and no semicolons',
        sessionId: 'sess-prev',
      })

      await store.record({
        key: 'pit.git-add',
        kind: 'pitfall',
        tags: ['git', 'worktree'],
        content: 'Never run git add -A because node_modules symlink breaks',
        sessionId: 'sess-prev',
      })

      const compactTs = clock + 500
      clock += 1000
      // Entry recorded AFTER lastCompactionAt in current session must be excluded
      await store.record({
        key: 'live.prettier',
        kind: 'fact',
        tags: ['prettier'],
        content: 'Live uncompacted prettier discussion already in context',
        sessionId: 'sess-cur',
      })

      bridge.onSessionStart({
        sessionId: 'sess-cur',
        sessionName: 'GitHub: Sullux/pi-agents',
        cwd: '/tmp/pi-agents',
        branchEntries: [
          { type: 'compaction', timestamp: new Date(compactTs).toISOString() },
        ],
      })

      // Trivial prompt injects nothing
      assert.equal(
        bridge.onBeforeAgentStart({
          prompt: 'looks good',
          messageType: 'user',
        }),
        null,
      )

      // Relevant prompt surfaces pre-compact global preference, skips live-window hit
      const injection = bridge.onBeforeAgentStart({
        prompt: 'Please format the touched files with prettier',
        messageType: 'user',
      })
      assert.ok(injection)
      assert.ok(injection.content.includes('[Relevant Memory]'))
      assert.ok(injection.content.includes('style.prettier'))
      assert.ok(!injection.content.includes('live.prettier'))

      // Same memory is not re-injected inside the same compaction epoch
      assert.equal(
        bridge.onBeforeAgentStart({
          prompt: 'Check prettier formatting rules again',
          messageType: 'user',
        }),
        null,
      )

      // Start another turn where pitfall hint triggers on bash error and style.prettier is attended
      bridge.onBeforeAgentStart({
        prompt: 'Stage and commit our prettier changes',
        messageType: 'user',
      })
      const errHint = bridge.onToolResult({
        toolName: 'bash',
        input: { command: 'git add -A' },
        isError: true,
        resultText: 'error: tracked symlink node_modules broke checkout',
      })
      assert.ok(errHint)
      assert.ok(errHint.includes('pit.git-add'))

      // Repeating same error in same epoch does not spam duplicate hint
      assert.equal(
        bridge.onToolResult({
          toolName: 'bash',
          input: { command: 'git add -A' },
          isError: true,
          resultText: 'error: tracked symlink node_modules broke checkout',
        }),
        null,
      )

      bridge.onToolResult({
        toolName: 'bash',
        input: { command: 'node memory.js get style.prettier' },
        isError: false,
        resultText: 'ok',
      })
      bridge.onTurnEnd({
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'Used pit.git-add guidance and staged explicit files.',
            },
          ],
        },
      })

      clock += 500
      const settled = await bridge.onAgentSettled({
        aborted: false,
        sessionId: 'sess-cur',
        entryId: 'ent-99',
      })
      assert.equal(settled.recorded, true)
      assert.equal(settled.recalledCount, 1)
      assert.equal(settled.attendedCount, 1)

      const episode = store.get(settled.episodeId)
      assert.equal(episode.kind, 'episode')
      assert.equal(episode.source, 'episode')
      assert.equal(episode.sessionId, 'sess-cur')
      assert.equal(episode.entryId, 'ent-99')
      assert.ok(episode.content.includes('Stage and commit'))

      assert.equal(store.get('pit.git-add').recallCount, 1)
      assert.equal(store.get('pit.git-add').usefulCount, 1)
    } finally {
      await store.close()
    }
  })

  it('distills durable memories on compaction, saves chapter episode, and reseeds core context', async () => {
    let clock = 2_000_000
    const store = MemoryStore({ dbPath: ':memory:', now: () => clock })
    const bridge = MemoryBridge({ store, now: () => clock })

    try {
      bridge.onSessionStart({
        sessionId: 'sess-1',
        sessionName: 'Workspace: default',
        cwd: '/tmp/ws',
        branchEntries: [],
      })

      clock += 5000
      const compactRes = await bridge.onSessionCompact({
        summary: `## Goal
Build Memory v2

## Durable Memories
- [decision] (key: mem.scoring; tags: bm25, recency, scoring): Blend FTS5 bm25 with recency decay and usefulness count
- [preference] (key: user.editor; tags: editor, vim): User prefers neovim keybindings`,
        entryId: 'cmp-1',
        timestamp: clock,
      })

      assert.equal(compactRes.distilledCount, 2)
      assert.ok(compactRes.chapterId)
      assert.equal(compactRes.compactionEpoch, 1)
      assert.ok(compactRes.reseedContent.includes('[Reseeded Core Memory]'))
      assert.ok(compactRes.reseedContent.includes('mem.scoring'))

      const decision = store.get('mem.scoring')
      assert.equal(decision.source, 'compaction')
      assert.equal(decision.kind, 'decision')

      const chapter = store.get(compactRes.chapterId)
      assert.equal(chapter.kind, 'episode')
      assert.ok(chapter.tags.includes('compaction-chapter'))
    } finally {
      await store.close()
    }
  })

  it('assistant.yaml resolves bundled memory-bridge extension automatically', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-m2-tmpl-'))
    const agentsRoot = path.join(tmp, 'agents')
    fs.mkdirSync(agentsRoot, { recursive: true })
    const repoRoot = path.resolve(__dirname, '../..')

    const resolver = SettingsResolver({
      homeDir: tmp,
      agentsRoot,
      systemConfig: SystemConfig({ fs, homeDir: tmp }),
      profile: { name: 'default', path: agentsRoot },
      agentConfig: AgentConfig({ fs, agentsRoot }),
      repoRoot,
    })

    const { resolved } = resolver.resolveAgentSettings('Aria', {
      template: 'assistant',
    })
    assert.ok(resolved.extensions.includes('memory-bridge'))
    const extPath = resolver.resolveExtensionPath(
      'memory-bridge',
      resolved.home,
    )
    assert.equal(
      extPath,
      path.join(repoRoot, 'pi', 'extensions', 'memory-bridge.ts'),
    )
  })

  it('mirrors memory lifecycle and distillation telemetry when emitEvent is provided', async () => {
    const emitted = []
    const store = MemoryStore({
      dbPath: ':memory:',
      emitEvent: (evt) => emitted.push(evt),
    })
    const bridge = MemoryBridge({ store })

    try {
      bridge.onSessionStart({
        sessionId: 'sess-tel',
        sessionName: 'Work',
        cwd: '/tmp/work',
      })
      bridge.onBeforeAgentStart({
        prompt: 'Investigate flaky test runner behavior',
        messageType: 'user',
      })
      bridge.onTurnEnd({
        message: {
          role: 'assistant',
          content: 'Fixed the flaky test runner timing.',
        },
      })
      await bridge.onAgentSettled({ sessionId: 'sess-tel' })
      await bridge.onSessionCompact({
        summary: `## Durable Memories\n- [fact] (key: ci.rule; tags: ci): Always pin test clock`,
      })

      const types = emitted.map((e) => e.type)
      assert.ok(types.includes('memory.recorded'))
      assert.ok(types.includes('memory.episode.captured'))
      assert.ok(types.includes('memory.distilled'))
    } finally {
      await store.close()
    }
  })

  it('excludes uncompacted current-session turns, strips transport headers while preserving channel provenance, and caps episode slots', async () => {
    let clock = 5_000_000
    const store = MemoryStore({ dbPath: ':memory:', now: () => clock })
    const bridge = MemoryBridge({
      store,
      now: () => clock,
      minImplicitScore: 0.1,
      maxInjectHits: 4,
    })

    try {
      // Unrelated memory that mentions "telegram" and "bot" should NOT hijack Telegram prompts
      await store.record({
        key: 'comm.channels',
        kind: 'fact',
        tags: ['telegram', 'bot'],
        content: 'Telegram bot gateway runs via @OH1_Alpha_bot',
        sessionId: 'sess-old',
      })

      // Durable facts relevant to actual user message body
      await store.record({
        key: 'deploy.script',
        kind: 'fact',
        tags: ['deploy', 'fly'],
        content: 'Run deploy.sh from repository root to push release',
        sessionId: 'sess-old',
      })
      await store.record({
        key: 'deploy.checks',
        kind: 'decision',
        tags: ['deploy', 'release'],
        content: 'Always verify release tests before deploy push',
        sessionId: 'sess-old',
      })
      await store.record({
        key: 'deploy.env',
        kind: 'preference',
        tags: ['deploy', 'release'],
        content: 'Use production release credentials for deploy push',
        sessionId: 'sess-old',
      })

      // Two chatty episodes about deploy
      await store.record({
        kind: 'episode',
        source: 'episode',
        content: 'Prompt: deploy script discussion earlier today',
        sessionId: 'sess-old',
      })
      await store.record({
        kind: 'episode',
        source: 'episode',
        content: 'Prompt: another deploy script check',
        sessionId: 'sess-old',
      })

      // Same-session turn BEFORE any compaction (lastCompactionAt === 0)
      clock += 1000
      await store.record({
        kind: 'episode',
        source: 'episode',
        content: 'Prompt: Good morning Alpha deploy script test',
        sessionId: 'sess-uncompacted',
      })

      bridge.onSessionStart({
        sessionId: 'sess-uncompacted',
        sessionName: 'telegram (Telegram)',
        cwd: '/tmp/workspace',
        branchEntries: [],
      })

      const tgPrompt = [
        '[TELEGRAM MESSAGE]',
        'bot: oh1-alpha-bot (@OH1_Alpha_bot)',
        'conversationId: c96847228430d9cf1234567890abcdef1234567890abcdef1234567890abcdef',
        'chatId: 9111040234',
        'messageThreadId: 0',
        'context: telegram (Telegram)',
        'interactionId: tg-1234567890abcdef',
        '',
        'Where is the deploy script and how do I push a release?',
      ].join('\n')

      const parsed = parseTransportEnvelope(tgPrompt)
      assert.equal(parsed.channel, 'telegram')
      assert.equal(
        parsed.body,
        'Where is the deploy script and how do I push a release?',
      )

      const q = buildCompositeQuery({
        prompt: tgPrompt,
        contextName: 'telegram',
        cwd: '/tmp/workspace',
      })
      assert.ok(!q.toLowerCase().includes('conversationid'))
      assert.ok(!q.toLowerCase().includes('interactionid'))
      assert.ok(q.toLowerCase().includes('deploy'))
      assert.ok(q.toLowerCase().includes('release'))

      const injection = bridge.onBeforeAgentStart({
        prompt: tgPrompt,
        messageType: 'user',
      })
      assert.ok(injection)
      // Current uncompacted session episode is excluded
      assert.ok(!injection.content.includes('Good morning Alpha'))
      // Transport header did not falsely boost comm.channels
      assert.ok(!injection.content.includes('comm.channels'))
      // Durable facts surfaced and episodes capped to 1
      assert.ok(injection.content.includes('deploy.script'))
      assert.ok(injection.content.includes('deploy.checks'))
      assert.ok(injection.content.includes('deploy.env'))
      const episodeHits = injection.hits.filter((h) => h.kind === 'episode')
      assert.ok(episodeHits.length <= 1)

      // Settled episode preserves lightweight (telegram) provenance & tag without header bloat
      bridge.onTurnEnd({
        message: {
          role: 'assistant',
          content: 'You can run deploy.sh from the repository root.',
        },
      })
      const settled = await bridge.onAgentSettled({
        sessionId: 'sess-uncompacted',
      })
      assert.equal(settled.recorded, true)
      const saved = store.get(settled.episodeId)
      assert.ok(
        saved.content.startsWith(
          'Prompt (telegram): Where is the deploy script',
        ),
      )
      assert.ok(!saved.content.includes('conversationId'))
      assert.ok(saved.tags.includes('telegram'))

      // ISO compaction timestamp parses cleanly
      const isoTs = new Date(clock + 2000).toISOString()
      const cmp = await bridge.onSessionCompact({
        summary: '## Goal\nTest',
        timestamp: isoTs,
      })
      assert.equal(cmp.lastCompactionAt, Date.parse(isoTs))

      // Episode slot capping falls back to episodes when fewer durable hits exist
      const onlyEps = selectImplicitHits(
        [
          { id: 'e1', kind: 'episode' },
          { id: 'e2', kind: 'episode' },
          { id: 'e3', kind: 'episode' },
        ],
        { maxInjectHits: 3, maxEpisodes: 1 },
      )
      assert.deepEqual(
        onlyEps.map((h) => h.id),
        ['e1', 'e2', 'e3'],
      )
    } finally {
      await store.close()
    }
  })
})
