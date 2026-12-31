const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')
const { visualWidth } = require('@sullux/tui/lib/string-utils')
const { createPageTui } = require('../../src/tui')
const { getPropertyMeta } = require('../../src/tui/propertyRegistry')
const { renderAgentsPicker } = require('../../src/tui/panes/agentsPicker')

const collectText = (node, out = []) => {
  if (!node || typeof node !== 'object') return out
  if (typeof node.text === 'string') out.push(node.text)
  if (Array.isArray(node.inner)) {
    for (const c of node.inner) collectText(c, out)
  }
  return out
}

const createMockStreams = () => {
  const stdin = new EventEmitter()
  stdin.isTTY = true
  stdin.setRawMode = () => {}
  stdin.resume = () => {}
  stdin.pause = () => {}
  stdin.setEncoding = () => {}
  const stdout = {
    isTTY: true,
    columns: 120,
    rows: 40,
    write: () => {},
    on: () => {},
    removeListener: () => {},
  }
  return { stdin, stdout }
}

describe('TUI Property Registry, Help Modal, Checklist Pickers, 4-State Emojis, and Overview Mission Control', () => {
  it('measures 4-state emojis as 2-column visualWidth in @sullux/tui and renders 4 lifecycle badges', () => {
    for (const emoji of ['🔴', '🟡', '🟢', '🔵']) {
      assert.equal(visualWidth(emoji), 2)
    }

    const rendered = collectText(
      renderAgentsPicker({
        state: {
          profile: 'work',
          pickerCursor: 0,
          focusRing: 'agents',
          agents: [
            {
              slug: 'a-dis',
              enabled: false,
              running: false,
              lifecycleState: 'disabled',
            },
            {
              slug: 'b-slp',
              enabled: true,
              running: false,
              lifecycleState: 'asleep',
            },
            {
              slug: 'c-awk',
              enabled: true,
              running: true,
              busy: false,
              lifecycleState: 'awake',
            },
            {
              slug: 'd-act',
              enabled: true,
              running: true,
              busy: true,
              lifecycleState: 'active',
            },
          ],
        },
        loader: { agentsRoot: '/tmp/work' },
        plugins: [],
      }),
    ).join('\n')

    assert.ok(rendered.includes('🔴 a-dis  [disabled]'))
    assert.ok(rendered.includes('🟡 b-slp  [asleep]'))
    assert.ok(rendered.includes('🟢 c-awk  [awake]'))
    assert.ok(rendered.includes('🔵 d-act  [active]'))
  })

  it('opens ? Property Help modal, Checklist Picker for skills/peers/resources/groups, and renders Overview services', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tui-trackab-'))
    const homeDir = path.join(tmp, 'home')
    const { ConfigLoader } = require('../../src/config')
    const { ContextManager } = require('../../src/context')
    const loader = ConfigLoader({ homeDir })
    loader.agent.create('alpha', { name: 'Alpha', description: 'Coordinator' })
    const contextManager = ContextManager({ agentsRoot: loader.agentsRoot })
    contextManager.create('alpha', 'Default', { activate: true })

    // Mark email configured so Overview shows Events Daemon configured
    fs.mkdirSync(path.join(loader.agentsRoot, '.page', 'email'), {
      recursive: true,
    })
    fs.writeFileSync(
      path.join(loader.agentsRoot, '.page', 'email', 'config.yaml'),
      YAML.stringify({ accounts: [{ id: 'work', emailAddress: 'w@x.com' }] }),
    )

    const { stdin, stdout } = createMockStreams()
    const tui = createPageTui({
      loader,
      contextManager,
      homeDir,
      repoRoot: path.resolve(__dirname, '../..'),
      stdin,
      stdout,
    })

    try {
      await tui.start({ poll: false })
      await new Promise((r) => setTimeout(r, 30))

      // Overview renders Profile Mission Control with discovered services & boot autostart
      const ovPlugin = tui.plugins.find((p) => p.id === 'overview')
      await ovPlugin.onMount?.()
      const ovText = collectText(ovPlugin.renderMain()).join('\n')
      assert.ok(ovText.includes('Profile Mission Control'))
      assert.ok(ovText.includes('Events Daemon'))
      assert.ok(ovText.includes('Auto-start on Reboot'))
      assert.equal(ovPlugin.onKey('j'), true)
      assert.equal(ovPlugin.onKey('k'), true)
      assert.ok(
        String(process.env.PATH || '').includes(
          path.resolve(__dirname, '../../skills/events/bin'),
        ),
      )

      // Jump to Alpha -> Config -> agent.yaml Fields
      await tui.runtime.selectScope('alpha')
      tui.state.activeItemId = 'config'
      tui.state.focusRing = 'main'
      tui.app.ctx.setFocus('mainPane')
      stdin.emit('data', '\r') // enter fields on agent.yaml
      await new Promise((r) => setImmediate(r))

      // Press '?' on Given Name -> opens propertyHelp modal
      stdin.emit('data', '?')
      await new Promise((r) => setImmediate(r))
      assert.equal(tui.state.overlay?.kind, 'propertyHelp')
      const meta = getPropertyMeta('name')
      assert.equal(tui.state.overlay.meta.label, meta.label)
      assert.equal(tui.state.overlay.meta.key, 'name')

      // Close help modal with '?'
      stdin.emit('data', '?')
      await new Promise((r) => setImmediate(r))
      assert.equal(tui.state.overlay, null)

      // Open checklist picker on Skills field via host directly & toggle !page + +memory
      const cfgPlugin = tui.plugins.find((p) => p.id === 'config')
      const scope = tui.host.getScope()
      const cfgView = collectText(
        cfgPlugin.renderMain({ width: 100, height: 30, scope }),
      ).join('\n')
      assert.ok(cfgView.includes('Given Name'))
      assert.ok(cfgView.includes('Compaction Token Threshold'))

      // Navigate to 'skills' row in Config fields and press Enter to open checklistPicker
      const fields = require('../../src/tui/plugins/config').buildFieldRows({
        file: { label: 'agent.yaml', layer: 'agent' },
        localData: {},
        effective: loader.resolveAgentSettings('alpha'),
        pluginSettings: tui.host.getAgentSettings(scope),
      })
      const skillsIdx = fields.findIndex((f) => f.key === 'skills')
      assert.ok(skillsIdx > 0)
      for (let i = 0; i < skillsIdx; i++) stdin.emit('data', 'j')
      stdin.emit('data', '\r')
      await new Promise((r) => setImmediate(r))

      assert.equal(tui.state.overlay?.kind, 'checklistPicker')
      const pageItemIdx = tui.state.overlay.items.findIndex(
        (it) => it.id === 'page',
      )
      assert.ok(pageItemIdx >= 0)
      assert.equal(tui.state.overlay.items[pageItemIdx].state, 'inherited')

      // Move to 'page', press Space -> excluded (!page), then Enter to save
      for (let i = 0; i < pageItemIdx; i++) stdin.emit('data', 'j')
      stdin.emit('data', ' ')
      assert.equal(tui.state.overlay.items[pageItemIdx].state, 'excluded')
      stdin.emit('data', '\r')
      await new Promise((r) => setTimeout(r, 40))

      assert.equal(tui.state.overlay, null)
      assert.deepEqual(loader.agent.load('alpha').skills, ['!page'])

      // Guided Telegram Add-Agent wizard + waiting fallback link
      fs.mkdirSync(path.join(loader.agentsRoot, '.page', 'telegram'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(loader.agentsRoot, '.page', 'telegram', 'config.yaml'),
        YAML.stringify({
          managerBot: {
            id: 'manager',
            token: '111:MGR',
            username: 'sullux_mgr_bot',
          },
          defaultAllowedUserIds: [9111040234],
          bots: [],
        }),
      )
      await tui.runtime.selectScope(null) // profile scope
      stdin.emit('data', 'g')
      stdin.emit('data', 't')
      await new Promise((r) => setTimeout(r, 25))
      stdin.emit('data', 'n')
      await new Promise((r) => setImmediate(r))
      const tgPlugin = tui.plugins.find((p) => p.id === 'telegram')
      const guidedTxt = collectText(
        tgPlugin.renderMain({
          width: 100,
          height: 30,
          scope: tui.host.getScope(),
        }),
      ).join('\n')
      assert.ok(guidedTxt.includes('Add Agent to Telegram'))
      assert.ok(guidedTxt.includes('alpha_bot'))
      assert.ok(guidedTxt.includes('Enter Token Manually'))

      // Ctrl+T switches cleanly to manual token form
      stdin.emit('data', '\x14')
      await new Promise((r) => setImmediate(r))
      const manualTxt = collectText(
        tgPlugin.renderMain({
          width: 100,
          height: 30,
          scope: tui.host.getScope(),
        }),
      ).join('\n')
      assert.ok(manualTxt.includes('Enable Telegram for Agent'))
      stdin.emit('data', '\x1b')
      await new Promise((r) => setImmediate(r))

      // Waiting screen shows browser fallback link with clear instructions
      const { renderWaitingManaged } = require('../../skills/telegram/tui/form')
      const waitTxt = collectText(
        renderWaitingManaged({
          waiting: {
            agent: 'alpha',
            username: 'alpha_bot',
            managerUsername: 'sullux_mgr_bot',
            deepLink: 'https://t.me/newbot/sullux_mgr_bot/alpha_bot?name=Alpha',
          },
          onManualToken: () => {},
          onCancel: () => {},
        }),
      ).join('\n')
      assert.ok(
        waitTxt.includes(
          'If Telegram does not prompt you to approve the handle, paste this link into your browser instead:',
        ),
      )
      assert.ok(
        waitTxt.includes(
          'https://t.me/newbot/sullux_mgr_bot/alpha_bot?name=Alpha',
        ),
      )
    } finally {
      await tui.stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
