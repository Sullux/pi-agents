const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPageTui } = require('../../src/tui')
const { loadTuiConfig, loadSkillPlugins } = require('../../src/tui/plugins')
const {
  resolveEditorCommand,
  openInEditorAsync,
} = require('../../src/tui/editor')
const { buildWhichKeyHints } = require('../../src/tui/keymap')

const createMockStreams = () => {
  const stdin = new EventEmitter()
  stdin.isTTY = true
  stdin.setRawMode = () => {}
  stdin.resume = () => {}
  stdin.pause = () => {}
  stdin.setEncoding = () => {}

  const chunks = []
  const stdout = new EventEmitter()
  stdout.isTTY = true
  stdout.columns = 120
  stdout.rows = 36
  stdout.write = (chunk) => {
    chunks.push(String(chunk))
    return true
  }
  return { stdin, stdout, chunks }
}

describe('page tui v2 hierarchical UX, outward Esc stack, agents modal, and editor integration', () => {
  it('loads <profile>/.page/tui/config.yaml overrides (editor, disabled, order, keybindings)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-cfg-'))
    const profileRoot = path.join(tmp, 'work')
    fs.mkdirSync(path.join(profileRoot, '.page', 'tui'), { recursive: true })
    fs.writeFileSync(
      path.join(profileRoot, '.page', 'tui', 'config.yaml'),
      [
        'editor: "zed %1"',
        'disabled:',
        '  - timer',
        'order:',
        '  - telegram',
        '  - events',
        'keybindings:',
        '  z: core.rail.toggle',
      ].join('\n'),
    )

    try {
      const loader = {
        profileRoot,
        agentsRoot: path.join(profileRoot, '.page', 'agents'),
      }
      const cfg = loadTuiConfig({ loader, homeDir: tmp })
      assert.equal(cfg.editor, 'zed %1')
      assert.deepEqual(cfg.disabled, ['timer'])
      assert.deepEqual(cfg.order, ['telegram', 'events'])
      assert.equal(cfg.keybindings.z, 'core.rail.toggle')

      const resolvedZed = resolveEditorCommand({
        editorConfig: cfg.editor,
        filePath: '/tmp/AGENTS.md',
      })
      assert.equal(resolvedZed.bin, 'zed')
      assert.deepEqual(resolvedZed.args, ['/tmp/AGENTS.md'])

      const resolvedEnv = resolveEditorCommand({
        env: { EDITOR: 'nvim' },
        filePath: '/tmp/a.yaml',
      })
      assert.equal(resolvedEnv.bin, 'nvim')
      assert.deepEqual(resolvedEnv.args, ['/tmp/a.yaml'])

      let spawned = null
      const spawnImpl = (bin, args, opts) => {
        spawned = { bin, args, opts }
        return { pid: 999, unref: () => {} }
      }
      const openRes = openInEditorAsync({
        filePath: '/tmp/AGENTS.md',
        editorConfig: 'zed %1',
        spawnImpl,
      })
      assert.equal(openRes.ok, true)
      assert.equal(spawned.bin, 'zed')
      assert.equal(spawned.opts.detached, true)

      const loaded = loadSkillPlugins({
        host: { profileRoot, redraw: () => {}, notify: () => {} },
        tuiConfig: cfg,
        loader,
        homeDir: tmp,
        repoRoot: path.resolve(__dirname, '../..'),
      })
      const ids = loaded.plugins.map((p) => p.id)
      assert.equal(ids.includes('timer'), false)
      assert.equal(ids[0], 'telegram')
      assert.equal(ids[1], 'events')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('starts in full-screen Agents view, zooms inward, walks Esc outward, and restores state on `a` modal Esc', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-app-'))
    const profileRoot = path.join(tmp, 'work')
    const agentsRoot = path.join(profileRoot, '.page', 'agents')
    const agentHome = path.join(agentsRoot, 'alpha-pm')
    fs.mkdirSync(agentHome, { recursive: true })
    fs.writeFileSync(path.join(profileRoot, 'AGENTS.md'), '# Root Prompt\n')
    const sessionFile = path.join(agentHome, 'sess-1.jsonl')
    fs.writeFileSync(
      sessionFile,
      [
        JSON.stringify({
          id: 'u1',
          type: 'message',
          timestamp: '2026-04-10T12:00:00.000Z',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Hi Alpha' }],
          },
        }),
        JSON.stringify({
          id: 'a1',
          type: 'message',
          timestamp: '2026-04-10T12:00:02.000Z',
          message: {
            role: 'assistant',
            usage: { totalTokens: 20000 },
            content: [
              { type: 'thinking', thinking: 'Planning steps' },
              { type: 'text', text: 'Ready to help.' },
            ],
          },
        }),
      ].join('\n') + '\n',
    )

    const dispatched = []
    const { stdin, stdout, chunks } = createMockStreams()
    const loader = {
      profileRoot,
      agentsRoot,
      getProfileInfo: () => ({ active: 'work' }),
      agent: {
        listEntries: () => [
          { id: 'alpha-pm', slug: 'alpha-pm', name: 'Alpha PM' },
        ],
      },
      resolveAgentSettings: () => ({
        resolved: {
          home: agentHome,
          model: 'claude-sonnet',
          thinking: 'high',
          compaction: { maxContextTokens: 200000 },
        },
        provenance: {},
      }),
    }
    const tracker = {
      listSessions: () => [{ agent: 'alpha-pm', pid: process.pid }],
    }
    const contextManager = {
      list: () => ({
        active: 'main',
        contexts: [
          {
            slug: 'main',
            title: 'Main',
            name: 'Main',
            sessionFile,
            cwd: profileRoot,
          },
        ],
      }),
      get: () => ({
        slug: 'main',
        title: 'Main',
        name: 'Main',
        sessionFile,
        cwd: profileRoot,
      }),
      use: () => {},
    }
    const controlClientFactory = () => ({
      request: async (payload, { onEvent } = {}) => {
        if (payload.op === 'status') {
          return { ok: true, isStreaming: false, model: 'claude-sonnet' }
        }
        dispatched.push(payload)
        onEvent?.({ event: 'dispatched', op: payload.op })
        return { ok: true, assistantText: 'Done!' }
      },
    })

    const tui = createPageTui({
      loader,
      tracker,
      contextManager,
      controlClientFactory,
      homeDir: tmp,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin,
      stdout,
    })

    try {
      await tui.start({ poll: false })
      await new Promise((r) => setTimeout(r, 30))

      // Starts at full-screen Agents & Profiles view
      assert.equal(tui.state.focusRing, 'agents')
      assert.equal(tui.state.selectedAgentSlug, null)
      assert.equal(tui.state.agents[0].contextPct, 10)
      assert.ok(tui.state.agents[0].previewLines.length >= 1)
      assert.ok(chunks.join('').length > 0)

      // Quick follow from picker (`f`) -> type -> Enter
      stdin.emit('data', 'j')
      assert.equal(tui.state.pickerCursor, 1)
      stdin.emit('data', 'f')
      assert.equal(tui.state.quickFollowTarget, 'alpha-pm')
      assert.equal(tui.state.mode, 'edit')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'quick ping\r')
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(dispatched.length, 1)
      assert.equal(dispatched[0].message, 'quick ping')
      assert.equal(tui.state.mode, 'nav')

      // Select alpha-pm (`Enter`) -> enters Ring 1 ('menu') with Live previewed
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(tui.state.focusRing, 'menu')
      assert.equal(tui.state.selectedAgentSlug, 'alpha-pm')
      assert.equal(tui.state.activeItemId, 'live')
      assert.equal(tui.state.entries.length, 2)

      // Move down in menu (`j`) -> highlights Contexts and previews Contexts
      stdin.emit('data', 'j')
      assert.equal(tui.state.activeItemId, 'contexts')
      stdin.emit('data', 'k')
      assert.equal(tui.state.activeItemId, 'live')

      // Enter Main (`Enter`) -> enters Ring 2 ('main')
      stdin.emit('data', '\r')
      assert.equal(tui.state.focusRing, 'main')

      // Press `i` -> enters Ring 3 ('edit')
      stdin.emit('data', 'i')
      assert.equal(tui.state.focusRing, 'edit')
      assert.equal(tui.state.mode, 'edit')

      // Ctrl+/ inside EDIT opens Help, Esc closes Help
      stdin.emit('data', '\x1b[47;5u')
      assert.equal(tui.state.overlay?.kind, 'help')
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.overlay, null)

      // Outward Esc stack: edit -> main -> menu -> agents!
      stdin.emit('data', 'i')
      assert.equal(tui.state.focusRing, 'edit')
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.focusRing, 'main')
      assert.equal(tui.state.mode, 'nav')

      // `a` opens Agents modal from Main; `Esc` restores Main!
      stdin.emit('data', 'a')
      assert.equal(tui.state.agentsModalOpen, true)
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.agentsModalOpen, false)
      assert.equal(tui.state.focusRing, 'main')

      // Continue outward Esc: main -> menu -> agents
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.focusRing, 'menu')
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.focusRing, 'agents')

      // Re-enter alpha-pm -> test `g,z` transient toast clears on next key
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 30))
      stdin.emit('data', 'g')
      const hints = buildWhichKeyHints({
        state: tui.state,
        plugins: tui.plugins,
      })
      assert.ok(hints.some(([k]) => k === 'e'))
      stdin.emit('data', 'z')
      assert.ok(tui.state.toast?.text.includes('Unknown goto key'))
      stdin.emit('data', 'j')
      assert.equal(tui.state.toast, null)

      // Test `b` rail toggle and `v` split stage
      stdin.emit('data', 'b')
      assert.equal(tui.state.railOpen, false)
      stdin.emit('data', 'b')
      assert.equal(tui.state.railOpen, true)
      stdin.emit('data', 'v')
      assert.equal(tui.state.splitStage, true)
    } finally {
      await tui.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
