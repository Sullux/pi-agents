const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { loadSkillPlugins } = require('../../src/tui/plugins')

describe('skill TUI plugins (events, coordinate, email, telegram, timer)', () => {
  it('all bundled skill TUI plugins satisfy the SkillTuiPlugin contract at height 1 and 3', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-skill-tui-'))
    const repoRoot = path.resolve(__dirname, '../..')
    const host = {
      profileRoot: tmp,
      agentsRoot: path.join(tmp, '.page', 'agents'),
      capabilities: { truecolor: true, kittyGraphics: true },
      getScope: () => ({
        level: 'profile',
        profile: 'test',
        agent: null,
        context: null,
      }),
      redraw: () => {},
      notify: () => {},
      openContext: async () => {},
    }

    try {
      const { plugins, errors } = loadSkillPlugins({
        host,
        tuiConfig: { disabled: [], order: [] },
        loader: { profileRoot: tmp },
        homeDir: tmp,
        repoRoot,
      })

      assert.deepEqual(errors, [])
      const ids = plugins.map((p) => p.id).sort()
      assert.deepEqual(ids, [
        'coordinate',
        'email',
        'events',
        'rooms',
        'telegram',
        'timer',
      ])

      const scopes = [
        { level: 'profile', profile: 'test', agent: null, context: null },
        {
          level: 'agent',
          profile: 'test',
          agent: { slug: 'alpha-pm' },
          context: null,
        },
      ]

      for (const plugin of plugins) {
        assert.ok(plugin.icon?.svg, `${plugin.id} should define svg icon`)
        assert.ok(plugin.icon?.text, `${plugin.id} should define text fallback`)
        assert.ok(plugin.gotoKey, `${plugin.id} should define gotoKey`)

        for (const scope of scopes) {
          const b1 = plugin.renderBadge({
            width: 26,
            height: 1,
            selected: false,
            scope,
            capabilities: { kittyGraphics: false },
          })
          const b3 = plugin.renderBadge({
            width: 26,
            height: 3,
            selected: true,
            scope,
            capabilities: { kittyGraphics: true },
          })
          const main = plugin.renderMain({ width: 80, height: 24, scope })
          assert.equal(typeof b1, 'object')
          assert.equal(typeof b3, 'object')
          assert.equal(typeof main, 'object')
        }
        plugin.onUnmount?.()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
