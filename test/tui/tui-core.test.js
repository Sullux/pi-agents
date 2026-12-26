const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPageTui } = require('../../src/tui')
const { loadTuiConfig, loadSkillPlugins } = require('../../src/tui/plugins')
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

describe('page tui core shell, keymap, plugins, and @sullux/tui 1.1.0 integration', () => {
  it('loads <profile>/.page/tui/config.yaml overrides and filters disabled/ordered plugins', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-cfg-'))
    const profileRoot = path.join(tmp, 'work')
    fs.mkdirSync(path.join(profileRoot, '.page', 'tui'), { recursive: true })
    fs.writeFileSync(
      path.join(profileRoot, '.page', 'tui', 'config.yaml'),
      [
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
      assert.deepEqual(cfg.disabled, ['timer'])
      assert.deepEqual(cfg.order, ['telegram', 'events'])
      assert.equal(cfg.keybindings.z, 'core.rail.toggle')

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

  it('renders via @sullux/tui 1.1.0, navigates with Gmail sequences, enters EDIT, and dispatches follow', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-app-'))
    const profileRoot = path.join(tmp, 'work')
    const agentsRoot = path.join(profileRoot, '.page', 'agents')
    const agentHome = path.join(agentsRoot, 'alpha-pm')
    fs.mkdirSync(agentHome, { recursive: true })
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
        resolved: { home: agentHome },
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

      // Starts at Profile Overview zoom
      assert.equal(tui.state.selectedAgentSlug, null)
      assert.equal(tui.state.activeTab, 'overview')
      assert.equal(tui.state.mode, 'nav')
      assert.ok(chunks.join('').length > 0)

      // Navigate down in railAgents (`j`) -> selects alpha-pm
      stdin.emit('data', 'j')
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(tui.state.selectedAgentSlug, 'alpha-pm')
      assert.equal(tui.state.activeTab, 'session')
      assert.equal(tui.state.entries.length, 2)

      // Press `g` -> enters pending Which-Key sequence
      stdin.emit('data', 'g')
      assert.equal(tui.state.pendingSeq, 'g')
      const hints = buildWhichKeyHints({
        state: tui.state,
        plugins: tui.plugins,
      })
      assert.ok(hints.some(([k]) => k === 'e'))

      // Press `e` -> jumps to Events plugin
      stdin.emit('data', 'e')
      assert.equal(tui.state.pendingSeq, null)
      assert.equal(tui.state.activeTab, 'plugin:events')

      // Toggle split-stage (`v`) and rail (`a`)
      stdin.emit('data', 'v')
      assert.equal(tui.state.splitStage, true)
      stdin.emit('data', 'a')
      assert.equal(tui.state.railOpen, false)
      stdin.emit('data', 'a')
      assert.equal(tui.state.railOpen, true)

      // Enter composer EDIT mode via `i`
      stdin.emit('data', 'i')
      assert.equal(tui.state.mode, 'edit')
      assert.equal(tui.app.ctx.focusedId, 'composerInput')

      // Ctrl+/ inside EDIT mode opens Help overlay
      stdin.emit('data', '\x1b[47;5u')
      assert.equal(tui.state.overlay?.kind, 'help')
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.overlay, null)

      // Return to EDIT mode, type prompt and press Enter -> dispatches follow
      stdin.emit('data', 'i')
      stdin.emit('data', 'ship it\r')
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(dispatched.length, 1)
      assert.equal(dispatched[0].op, 'follow')
      assert.equal(dispatched[0].message, 'ship it')

      // Esc exits EDIT mode cleanly back to NAV
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.mode, 'nav')
    } finally {
      await tui.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
