const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPageTui } = require('../../src/tui')
const {
  loadTuiConfig,
  loadSkillPlugins,
  resolveProfileRoot,
} = require('../../src/tui/plugins')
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

      // Real ConfigLoader shape has activeProfile.path / agentsRoot === profileRoot (no .profileRoot prop)
      assert.equal(
        resolveProfileRoot({
          activeProfile: { path: profileRoot },
          agentsRoot: profileRoot,
        }),
        profileRoot,
      )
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

      // Config plugin renders cleanly for both profile & agent scopes (uses resolveComputedContextFiles)
      const cfgPlugin = tui.plugins.find((p) => p.id === 'config')
      assert.ok(cfgPlugin)
      const cfgView = cfgPlugin.renderMain({
        width: 80,
        height: 24,
        scope: tui.host.getScope(),
      })
      assert.equal(cfgView.type, 'layout')
      const files = tui.runtime.listScopeConfigFiles(tui.host.getScope())
      assert.ok(files.some((f) => f.label === 'profile.yaml'))
      assert.ok(files.some((f) => f.layer === 'AGENTS.md'))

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

  it('creates (`n`) and removes (`d`) agents from Agents & Profiles and defaults events daemon scriptPath', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-crud-'))
    const profileRoot = path.join(tmp, 'work')
    const tplDir = path.join(tmp, 'templates')
    fs.mkdirSync(profileRoot, { recursive: true })
    fs.mkdirSync(tplDir, { recursive: true })
    fs.writeFileSync(path.join(tplDir, 'assistant.yaml'), 'model: gpt-5\n')

    const { AgentConfig } = require('../../src/config/agent')
    const agentCfg = AgentConfig({ agentsRoot: profileRoot })
    const loader = {
      profileRoot,
      agentsRoot: profileRoot,
      activeProfileName: 'work',
      activeProfile: { path: profileRoot },
      agent: agentCfg,
      getTemplateSearchDirs: () => [tplDir],
      resolveAgentSettings: (slug) => ({
        resolved: {
          home: path.join(profileRoot, slug),
          model: agentCfg.load(slug)?.model || 'gpt-5',
          thinking: agentCfg.load(slug)?.thinking || 'off',
        },
        provenance: {},
      }),
    }

    const { stdin, stdout } = createMockStreams()
    const sampleModelsRaw = [
      'provider   model              context  max-out  thinking  images',
      'anthropic  claude-opus-4-8    1M       128K     yes       yes',
      'deepseek   deepseek-v4-1243   1M       384K     yes       no',
      'radius     gpt-6.3-astra      272K     128K     yes       yes',
    ].join('\n')
    const tui = createPageTui({
      loader,
      tracker: { listSessions: () => [] },
      contextManager: { list: () => ({ active: null, contexts: [] }) },
      execFileImpl: (_bin, _args, _opts, cb) => cb(null, sampleModelsRaw),
      homeDir: tmp,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin,
      stdout,
    })

    try {
      await tui.start({ poll: false })
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(tui.state.agents.length, 0)

      // Press `n` -> opens createAgent overlay
      stdin.emit('data', 'n')
      assert.equal(tui.state.overlay?.kind, 'createAgent')
      assert.equal(tui.state.mode, 'edit')
      await new Promise((r) => setImmediate(r))

      // Type name, Tab to template, Tab to model, open Model Selector via Space, filter 'deep 1243', select, then Space on thinking -> Enter to create
      stdin.emit('data', 'Beta Ops')
      stdin.emit('data', '\t')
      assert.equal(tui.state.overlay.field, 'template')
      stdin.emit('data', '\t')
      assert.equal(tui.state.overlay.field, 'model')
      stdin.emit('data', ' ')
      assert.equal(tui.state.overlay?.kind, 'modelPicker')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'deep 1243')
      await new Promise((r) => setTimeout(r, 10))
      stdin.emit('data', '\r')
      assert.equal(tui.state.overlay?.kind, 'createAgent')
      assert.equal(tui.state.overlay.model, 'deepseek/deepseek-v4-1243')
      assert.equal(tui.state.overlay.field, 'thinking')
      stdin.emit('data', ' ')
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 40))

      assert.equal(tui.state.overlay, null)
      assert.equal(tui.state.agents.length, 1)
      assert.equal(tui.state.agents[0].slug, 'beta-ops')
      assert.equal(tui.state.pickerCursor, 1)
      assert.equal(agentCfg.load('beta-ops')?.template, 'assistant')
      assert.equal(
        agentCfg.load('beta-ops')?.model,
        'deepseek/deepseek-v4-1243',
      )
      assert.equal(agentCfg.load('beta-ops')?.thinking, 'off')

      // Press `d` -> confirm -> `y` -> removes config
      stdin.emit('data', 'd')
      assert.equal(tui.state.overlay?.kind, 'confirm')
      stdin.emit('data', 'y')
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(tui.state.overlay, null)
      assert.equal(tui.state.agents.length, 0)

      // Verify startDaemonBackground defaults scriptPath to skills/events/scripts/events.js
      const {
        startDaemonBackground,
      } = require('../../skills/events/lib/daemonManager')
      const { loadEventsConfig } = require('../../skills/events/lib/config')
      const cfg = loadEventsConfig({
        dirFlag: path.join(profileRoot, '.page', 'events'),
      })
      let spawnedArgs = null
      await assert.rejects(
        () =>
          startDaemonBackground({
            config: cfg,
            timeoutMs: 80,
            spawnImpl: (_bin, args) => {
              spawnedArgs = args
              return { unref: () => {} }
            },
          }),
        /Timed out/,
      )
      assert.ok(
        spawnedArgs[0].endsWith(
          path.join('skills', 'events', 'scripts', 'events.js'),
        ),
      )
    } finally {
      await tui.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('suspends TUI for terminal editors (`nano`), edits YAML fields inline in Config, and supports Shift+V + onCopy toast', async () => {
    const { openInEditorAsync } = require('../../src/tui/editor')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-cfg-'))
    const profileRoot = path.join(tmp, 'work')
    fs.mkdirSync(path.join(profileRoot, '.page'), { recursive: true })
    const profileYaml = path.join(profileRoot, '.page', 'profile.yaml')
    fs.writeFileSync(profileYaml, 'model: claude-sonnet-4\n')

    // 1. Terminal editor suspends; GUI editor spawns detached
    let suspended = false
    let syncCmd = null
    const termRes = openInEditorAsync({
      filePath: profileYaml,
      env: { EDITOR: 'nano' },
      suspendTui: (fn) => {
        suspended = true
        return fn()
      },
      spawnSyncImpl: (bin, args, opts) => {
        syncCmd = { bin, args, stdio: opts.stdio }
        return { status: 0 }
      },
    })
    assert.equal(suspended, true)
    assert.equal(termRes.ok, true)
    assert.equal(termRes.mode, 'terminal')
    assert.equal(syncCmd.bin, 'nano')
    assert.equal(syncCmd.stdio, 'inherit')

    let detachedBin = null
    const guiRes = openInEditorAsync({
      filePath: profileYaml,
      editorConfig: 'zed %1',
      spawnImpl: (bin) => {
        detachedBin = bin
        return { pid: 123, unref: () => {} }
      },
    })
    assert.equal(guiRes.mode, 'detached')
    assert.equal(detachedBin, 'zed')

    // 2. Inline Config YAML field editing + Shift+V highlight mode
    const loader = {
      profileRoot,
      agentsRoot: profileRoot,
      activeProfileName: 'work',
      activeProfile: { path: profileRoot },
      profile: { getProfileYamlPath: () => profileYaml },
      agent: { listEntries: () => [] },
      getTemplateSearchDirs: () => [],
      resolveAgentSettings: () => ({ resolved: {}, provenance: {} }),
    }
    const { stdin, stdout } = createMockStreams()
    const tui = createPageTui({
      loader,
      tracker: { listSessions: () => [] },
      contextManager: { list: () => ({ active: null, contexts: [] }) },
      homeDir: tmp,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin,
      stdout,
    })

    try {
      await tui.start({ poll: false })
      await new Promise((r) => setTimeout(r, 30))

      // Open Global Profile -> jump to Config -> focus main
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 20))
      const cfgIdx = tui.plugins
        .filter((p) => p.scopes.includes('profile'))
        .findIndex((p) => p.id === 'config')
      assert.ok(cfgIdx >= 0)
      for (let i = 0; i < cfgIdx; i++) stdin.emit('data', 'j')
      stdin.emit('data', '\r')
      assert.equal(tui.state.focusRing, 'main')

      // profile.yaml is first file -> Enter enters fields -> cycle `template` (idx 0) -> down to `thinking` (idx 2) -> Space cycles 'off'
      stdin.emit('data', '\r')
      stdin.emit('data', 'j')
      stdin.emit('data', 'j')
      stdin.emit('data', ' ')
      await new Promise((r) => setTimeout(r, 30))
      const updatedYaml = fs.readFileSync(profileYaml, 'utf8')
      assert.ok(updatedYaml.includes('thinking: off'))

      // Press `u` to unset `thinking`
      stdin.emit('data', 'u')
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(
        fs.readFileSync(profileYaml, 'utf8').includes('thinking:'),
        false,
      )

      // Exit Config fields back to file list, then test Shift+V highlight mode + onCopy toast
      stdin.emit('data', '\x1b')
      assert.equal(tui.state.focusRing, 'main')
      stdin.emit('data', 'V')
      assert.equal(tui.state.selectMode, true)
      stdin.emit('data', ' ')
      stdin.emit('data', 'l')
      stdin.emit('data', 'l')
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(tui.state.selectMode, false)
      assert.ok(tui.state.toast?.text.includes('Selection copied to clipboard'))
    } finally {
      await tui.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('parses pi --list-models, narrows with AND terms, and picks model from Config', async () => {
    const {
      parsePiModelsOutput,
      filterModels,
    } = require('../../src/tui/models')
    const raw = [
      'provider   model              context  max-out  thinking  images',
      'anthropic  claude-opus-4-8    1M       128K     yes       yes',
      'radius     gpt-6.3-astra      272K     128K     yes       yes',
      'deepseek   deepseek-v4-1243   1M       384K     yes       no',
    ].join('\n')
    const parsed = parsePiModelsOutput(raw)
    assert.equal(parsed.length, 3)
    assert.equal(
      filterModels(parsed, 'deep 1243')[0].id,
      'deepseek/deepseek-v4-1243',
    )
    assert.equal(
      filterModels(parsed, 'radius astra')[0].id,
      'radius/gpt-6.3-astra',
    )
    assert.equal(filterModels(parsed, 'radius claude').length, 0)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-modelcfg-'))
    const profileRoot = path.join(tmp, 'work')
    fs.mkdirSync(path.join(profileRoot, '.page'), { recursive: true })
    const profileYaml = path.join(profileRoot, '.page', 'profile.yaml')
    fs.writeFileSync(profileYaml, '{}\n')

    const loader = {
      profileRoot,
      agentsRoot: profileRoot,
      activeProfileName: 'work',
      activeProfile: { path: profileRoot },
      profile: { getProfileYamlPath: () => profileYaml },
      agent: { listEntries: () => [] },
      getTemplateSearchDirs: () => [],
      resolveAgentSettings: () => ({ resolved: {}, provenance: {} }),
    }
    const { stdin, stdout } = createMockStreams()
    const tui = createPageTui({
      loader,
      tracker: { listSessions: () => [] },
      contextManager: { list: () => ({ active: null, contexts: [] }) },
      execFileImpl: (_bin, _args, _opts, cb) => cb(null, raw),
      homeDir: tmp,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin,
      stdout,
    })

    try {
      await tui.start({ poll: false })
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 20))
      const cfgIdx = tui.plugins
        .filter((p) => p.scopes.includes('profile'))
        .findIndex((p) => p.id === 'config')
      for (let i = 0; i < cfgIdx; i++) stdin.emit('data', 'j')
      stdin.emit('data', '\r')

      // Enter Config fields -> down to `model` (idx 1) -> Enter opens modelPicker
      stdin.emit('data', '\r')
      stdin.emit('data', 'j')
      stdin.emit('data', '\r')
      assert.equal(tui.state.overlay?.kind, 'modelPicker')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'opus 4-8')
      await new Promise((r) => setTimeout(r, 10))
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(tui.state.overlay, null)
      assert.ok(
        fs
          .readFileSync(profileYaml, 'utf8')
          .includes('anthropic/claude-opus-4-8'),
      )
    } finally {
      await tui.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('groups Config files Local vs Inherited with local AGENTS.md (new), formats provenance cleanly, and configures Email & Telegram inline', async () => {
    const { buildFieldRows } = require('../../src/tui/plugins/config')
    const fieldRows = buildFieldRows({
      file: { label: 'alpha.yaml', layer: 'agent' },
      localData: {},
      effective: {
        resolved: { model: 'radius/gpt-6.3-astra' },
        provenance: {
          model: [
            { layer: 'template', source: '/tmp/templates/assistant.yaml' },
          ],
        },
      },
      templates: ['assistant'],
    })
    const modelRow = fieldRows.find((f) => f.key === 'model')
    assert.equal(modelRow.prov, 'assistant.yaml')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-commcfg-'))
    const profileRoot = path.join(tmp, 'work')
    fs.mkdirSync(path.join(profileRoot, '.page', 'agents'), { recursive: true })
    const agentYaml = path.join(profileRoot, '.page', 'agents', 'alpha.yaml')
    fs.writeFileSync(agentYaml, 'name: Alpha\n')

    const loader = {
      profileRoot,
      agentsRoot: profileRoot,
      activeProfileName: 'work',
      activeProfile: { path: profileRoot },
      profile: {
        getProfileYamlPath: () =>
          path.join(profileRoot, '.page', 'profile.yaml'),
      },
      agent: {
        listEntries: () => [
          { id: 'alpha', slug: 'alpha', name: 'Alpha', filePath: agentYaml },
        ],
        getYamlConfigPath: () => agentYaml,
      },
      getTemplateSearchDirs: () => [],
      resolveAgentSettings: () => ({
        resolved: {
          home: path.join(profileRoot, 'alpha'),
          model: 'radius/gpt-6.3-astra',
        },
        provenance: {
          model: [{ layer: 'template', source: '/tmp/assistant.yaml' }],
        },
      }),
    }

    const { stdin, stdout } = createMockStreams()
    const tui = createPageTui({
      loader,
      tracker: { listSessions: () => [] },
      contextManager: { list: () => ({ active: null, contexts: [] }) },
      execFileImpl: (_b, _a, _o, cb) => cb(null, ''),
      homeDir: tmp,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin,
      stdout,
    })

    try {
      await tui.start({ poll: false })
      await new Promise((r) => setTimeout(r, 20))

      // Verify grouped Config files for agent scope include local AGENTS.md (new) before inherited
      const cfgFiles = tui.runtime.listScopeConfigFiles({
        level: 'agent',
        profile: 'work',
        agent: { slug: 'alpha' },
        context: null,
      })
      assert.equal(cfgFiles[0].group, 'local')
      assert.equal(cfgFiles[0].label, 'alpha.yaml')
      assert.equal(cfgFiles[1].group, 'local')
      assert.equal(cfgFiles[1].label, 'AGENTS.md')
      assert.equal(cfgFiles[1].exists, false)
      assert.ok(cfgFiles.some((f) => f.group === 'inherited'))

      // Open Global Profile -> jump to Email via `g m` -> press `n` -> fill ID + Email -> Enter
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'g')
      stdin.emit('data', 'm')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'n')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'work')
      stdin.emit('data', '\t')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'alice@example.com')
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 30))
      const emailYaml = path.join(profileRoot, '.page', 'email', 'config.yaml')
      assert.ok(fs.existsSync(emailYaml))
      assert.ok(
        fs.readFileSync(emailYaml, 'utf8').includes('alice@example.com'),
      )

      // Jump to Telegram via `g t` -> press `n` -> fill Bot ID -> Tab -> Tab -> token -> Enter
      stdin.emit('data', 'g')
      stdin.emit('data', 't')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'n')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'alpha-bot')
      stdin.emit('data', '\t')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', '\t')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', '123456:FAKE_TOKEN')
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 30))
      const tgYaml = path.join(profileRoot, '.page', 'telegram', 'config.yaml')
      assert.ok(fs.existsSync(tgYaml))
      assert.ok(fs.readFileSync(tgYaml, 'utf8').includes('123456:FAKE_TOKEN'))
    } finally {
      await tui.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('preserves EDIT mode on clicks inside form/mainPane, supports Ctrl+Shift+V paste, shows saved Email accounts without email.db, and toggles { env } via Ctrl+E', async () => {
    const { loadEmailConfig } = require('../../skills/email/lib/config')
    const { loadTelegramConfig } = require('../../skills/telegram/lib/config')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-envform-'))
    const profileRoot = path.join(tmp, 'work')
    fs.mkdirSync(path.join(profileRoot, '.page', 'agents'), { recursive: true })

    const makeLoader = () => ({
      profileRoot,
      agentsRoot: profileRoot,
      activeProfileName: 'work',
      activeProfile: { path: profileRoot },
      profile: {
        getProfileYamlPath: () =>
          path.join(profileRoot, '.page', 'profile.yaml'),
      },
      agent: { listEntries: () => [] },
      getTemplateSearchDirs: () => [],
      resolveAgentSettings: () => ({ resolved: {}, provenance: {} }),
    })

    const { stdin, stdout } = createMockStreams()
    const tui = createPageTui({
      loader: makeLoader(),
      tracker: { listSessions: () => [] },
      contextManager: { list: () => ({ active: null, contexts: [] }) },
      execFileImpl: (_b, _a, _o, cb) => cb(null, ''),
      readClipboard: () => 'PASTED_SECRET',
      homeDir: tmp,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin,
      stdout,
    })

    const collectText = (node, out = []) => {
      if (!node || typeof node !== 'object') return out
      if (typeof node.text === 'string') out.push(node.text)
      if (Array.isArray(node.inner)) {
        for (const ch of node.inner) collectText(ch, out)
      }
      return out
    }

    try {
      await tui.start({ poll: false })
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'g')
      stdin.emit('data', 'm')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'n')
      await new Promise((r) => setImmediate(r))

      // Verify block caret is configured on Email form input
      const idInput = tui.app.ctx.elementById('emailForm_id')
      assert.equal(idInput.caret.mode, 'block')
      assert.equal(idInput.hasFocus, true)

      // Simulate clicking inside mainPane on an input while in EDIT mode -> must NOT drop to nav/mainPane
      const mainPane = tui.app.ctx.elementById('mainPane')
      mainPane.onClick?.(tui.app.ctx, { target: idInput })
      assert.equal(tui.state.mode, 'edit')
      assert.equal(tui.app.ctx.focusedId, 'emailForm_id')

      // Test Ctrl+Shift+V paste (Kitty CSI-u \x1b[118;6u) into focused input
      stdin.emit('data', '\x1b[118;6u')
      await new Promise((r) => setImmediate(r))
      assert.equal(
        tui.app.ctx.elementById('emailForm_id').value,
        'PASTED_SECRET',
      )

      // Esc cancels form back to main (NOT left rail)
      stdin.emit('data', '\x1b')
      await new Promise((r) => setImmediate(r))
      assert.equal(tui.state.focusRing, 'main')
      assert.equal(tui.state.mode, 'nav')

      // Re-open form, enter partial account + toggle IMAP Pass to { env: IMAP_PASSWORD } with Ctrl+E
      stdin.emit('data', 'n')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'work')
      stdin.emit('data', '\t')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'alice@example.com')
      // Tab 6 times: agent -> allowSend -> imapHost -> imapPort -> imapUser -> imapPass
      for (let i = 0; i < 6; i++) {
        stdin.emit('data', '\t')
        await new Promise((r) => setImmediate(r))
      }
      assert.equal(tui.app.ctx.focusedId, 'emailForm_imapPass')
      stdin.emit('data', '\x05') // Ctrl+E toggles env mode
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'IMAP_PASSWORD')
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 30))

      // Account MUST appear immediately in rendered Email panel even without email.db!
      const emailPlugin = tui.plugins.find((p) => p.id === 'email')
      const renderedNow = collectText(
        emailPlugin.renderMain({
          width: 80,
          height: 24,
          scope: { level: 'profile', profile: 'work' },
        }),
      ).join('\n')
      assert.ok(renderedNow.includes('work (alice@example.com)'))

      // Verify { env: 'IMAP_PASSWORD' } in config.yaml and runtime resolution (plus literal $ecr3t!)
      const emailYaml = path.join(profileRoot, '.page', 'email', 'config.yaml')
      const rawYaml = fs.readFileSync(emailYaml, 'utf8')
      assert.ok(rawYaml.includes('env: IMAP_PASSWORD'))
      const loadedEmail = loadEmailConfig({
        configPath: emailYaml,
        env: { IMAP_PASSWORD: 'resolved-secret-val' },
      })
      assert.equal(loadedEmail.accounts[0].imap.password, 'resolved-secret-val')

      // Test Telegram Ctrl+E { env: TELEGRAM_BOT_TOKEN }
      stdin.emit('data', 'g')
      stdin.emit('data', 't')
      await new Promise((r) => setTimeout(r, 20))
      stdin.emit('data', 'n')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'alpha-bot')
      stdin.emit('data', '\t')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', '\t')
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', '\x05') // Ctrl+E -> env mode
      await new Promise((r) => setImmediate(r))
      stdin.emit('data', 'TELEGRAM_BOT_TOKEN')
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 30))

      const tgYaml = path.join(profileRoot, '.page', 'telegram', 'config.yaml')
      assert.ok(
        fs.readFileSync(tgYaml, 'utf8').includes('env: TELEGRAM_BOT_TOKEN'),
      )
      const loadedTg = loadTelegramConfig({
        configPath: tgYaml,
        env: { TELEGRAM_BOT_TOKEN: '999:RESOLVED_BOT' },
      })
      assert.equal(loadedTg.bots[0].token, '999:RESOLVED_BOT')
    } finally {
      await tui.stop()
    }

    // Simulate TUI restart and verify Email account still renders in list
    const { stdin: stdin2, stdout: stdout2 } = createMockStreams()
    const tui2 = createPageTui({
      loader: makeLoader(),
      tracker: { listSessions: () => [] },
      contextManager: { list: () => ({ active: null, contexts: [] }) },
      execFileImpl: (_b, _a, _o, cb) => cb(null, ''),
      homeDir: tmp,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin: stdin2,
      stdout: stdout2,
    })
    try {
      await tui2.start({ poll: false })
      const emailPlugin2 = tui2.plugins.find((p) => p.id === 'email')
      const renderedRestart = collectText(
        emailPlugin2.renderMain({
          width: 80,
          height: 24,
          scope: { level: 'profile', profile: 'work' },
        }),
      ).join('\n')
      assert.ok(renderedRestart.includes('work (alice@example.com)'))
    } finally {
      await tui2.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
