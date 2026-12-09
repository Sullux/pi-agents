const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Cli } = require('../../src/cli')
const { ConfigLoader } = require('../../src/config')

describe('Phase 2 CLI commands (set, settings ls, agents add --template, start, inspect, last)', () => {
  it('supports page set and page settings ls [-a] with CLI override reflection', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-p2-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })
    const out = []
    const err = []

    const cli = Cli({
      configLoader: loader,
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    assert.equal(
      await cli.run([
        'agents',
        'add',
        'Alpha',
        '--template',
        'gh-collaborator',
        '--thinking',
        'medium',
      ]),
      0,
    )
    assert.equal(
      await cli.run(['set', 'Alpha', 'compaction.thresholdTokens', '200000']),
      0,
    )

    out.length = 0
    assert.equal(
      await cli.run(['settings', 'ls', 'Alpha', '--thinking', 'high']),
      0,
    )
    assert.ok(out[0].includes('template: gh-collaborator'))
    assert.ok(out[0].includes('thinking: high'))
    assert.ok(out[0].includes('compaction.thresholdTokens: 200000'))
    assert.ok(out[0].includes('skills: coordinate'))

    out.length = 0
    assert.equal(
      await cli.run(['settings', 'ls', 'Alpha', '-a', '--thinking', 'high']),
      0,
    )
    assert.ok(out[0].includes('Lineage (outer -> inner):'))
    assert.ok(out[0].includes('[template:gh-collaborator]'))
    assert.ok(out[0].includes('[cli] (override) high'))
    assert.deepEqual(err, [])
  })

  it('passes Phase 2 home, skills, context-roots, instructions, and compaction env into startImpl', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-start-p2-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })
    let captured = null
    const out = []

    const cli = Cli({
      configLoader: loader,
      startImpl: async (opts) => {
        captured = opts
        return { code: 0 }
      },
      stdout: (m) => out.push(m),
      stderr: () => {},
    })

    await cli.run(['agents', 'add', 'Alpha', '--template', 'gh-collaborator'])
    const code = await cli.run(['start', 'Alpha', '--compact-tokens', '190000'])
    assert.equal(code, 0)
    assert.equal(captured.home, path.join(loader.agentsRoot, 'Alpha'))
    assert.equal(captured.context.cwd, captured.home)
    assert.equal(captured.compactTokens, '190000')
    assert.ok(captured.skills.some((s) => s.endsWith('coordinate')))
    assert.ok(captured.contextRoots.includes(captured.home))
    assert.ok(captured.instructions.length > 0)
    assert.ok(captured.compaction.preserve.length > 0)
  })

  it('handles page inspect and page last against control bridge status', async () => {
    const out = []
    const err = []
    const cli = Cli({
      configLoader: {
        agentsRoot: '/tmp/agents',
        profile: {},
        project: {},
        agent: {},
        getSystemConfig: () => ({}),
      },
      controlClientFactory: () => ({
        request: async () => ({
          ok: true,
          agent: 'Alpha',
          home: '/tmp/agents/Alpha',
          sessionName: 'Workspace: default',
          sessionId: 'sess-1',
          cwd: '/tmp/agents/Alpha',
          busy: false,
          queueDepth: 1,
          queue: [{ position: 1, op: 'follow', preview: 'next tick' }],
          lastResult: {
            ok: true,
            aborted: false,
            hadToolUse: true,
            hadEdit: false,
            assistantText: 'completed step',
          },
        }),
      }),
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    assert.equal(await cli.run(['inspect', 'Alpha']), 0)
    assert.ok(out[0].includes('Queue Depth: 1'))
    assert.ok(out[0].includes('completed step'))

    out.length = 0
    assert.equal(await cli.run(['last', 'Alpha']), 0)
    assert.equal(out[0], 'completed step')
    assert.deepEqual(err, [])
  })
})
