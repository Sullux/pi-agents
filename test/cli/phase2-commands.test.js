const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Cli } = require('../../src/cli')
const { ConfigLoader } = require('../../src/config')

describe('Phase 2 CLI commands (agents.<slug> set/get/unset, start, status, last)', () => {
  it('supports inline YAML set, unset, and agents.<slug> get --lineage with CLI overrides', async () => {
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
        'Alpha PM',
        '--template',
        'gh-collaborator',
        '--thinking',
        'medium',
      ]),
      0,
    )
    assert.equal(
      await cli.run([
        'agents.alpha-pm',
        'set',
        '{ compaction: { thresholdTokens: 200000 } }',
      ]),
      0,
    )

    out.length = 0
    assert.equal(
      await cli.run(['agents.alpha-pm', 'get', '--thinking', 'high']),
      0,
    )
    assert.ok(out[0].includes('Agent: alpha-pm (name: Alpha PM)'))
    assert.ok(out[0].includes('Template: gh-collaborator'))
    assert.ok(out[0].includes('Thinking: high'))
    assert.ok(out[0].includes('thresholdTokens=200000'))
    assert.ok(out[0].includes('Skills (config): page, coordinate'))

    out.length = 0
    assert.equal(
      await cli.run([
        'agents.alpha-pm',
        'get',
        '--lineage',
        '--thinking',
        'high',
      ]),
      0,
    )
    assert.ok(out[0].includes('Lineage (outer -> inner):'))
    assert.ok(out[0].includes('[template:gh-collaborator]'))
    assert.ok(out[0].includes('[cli] (override) high'))

    assert.equal(
      await cli.run(['agents.alpha-pm', 'unset', 'compaction.thresholdTokens']),
      0,
    )
    out.length = 0
    assert.equal(await cli.run(['agents.alpha-pm', 'get', '--json']), 0)
    const parsed = JSON.parse(out[0])
    assert.equal(parsed.resolved.compaction.thresholdTokens, 225000)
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
        return { code: 0, pid: 42 }
      },
      stdout: (m) => out.push(m),
      stderr: () => {},
    })

    await cli.run(['agents', 'add', 'Alpha', '--template', 'gh-collaborator'])
    const code = await cli.run([
      'agents.alpha',
      'start',
      '--compact-tokens',
      '190000',
    ])
    assert.equal(code, 0)
    assert.equal(captured.home, path.join(loader.agentsRoot, 'alpha'))
    assert.equal(captured.context.cwd, captured.home)
    assert.equal(captured.compactTokens, '190000')
    const linkedSkill = path.join(
      captured.home,
      '.agents',
      'skills',
      'coordinate',
    )
    assert.equal(fs.lstatSync(linkedSkill).isSymbolicLink(), true)
    assert.ok(fs.existsSync(path.join(linkedSkill, 'SKILL.md')))
    assert.ok(captured.contextRoots.includes(captured.home))
    assert.ok(captured.instructions.length > 0)
    assert.ok(captured.compaction.preserve.length > 0)
  })

  it('handles agents.<slug> status and agents.<slug> last against control bridge', async () => {
    const out = []
    const err = []
    const cli = Cli({
      configLoader: {
        agentsRoot: '/tmp/agents',
        profile: {},
        agent: { resolveId: () => 'alpha' },
        getSystemConfig: () => ({}),
      },
      sessionTracker: {
        listSessions: () => [
          {
            agent: 'alpha',
            project: 'workspace-default',
            pid: 777,
            status: 'running',
            startedAt: Date.now() - 1000,
            runtime: { commit: 'abc123' },
          },
        ],
      },
      controlClientFactory: () => ({
        request: async () => ({
          ok: true,
          agent: 'alpha',
          home: '/tmp/agents/alpha',
          sessionName: 'Workspace: default',
          sessionId: 'sess-1',
          cwd: '/tmp/agents/alpha',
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

    assert.equal(await cli.run(['agents.alpha', 'status']), 0)
    assert.ok(out[0].includes('Queue Depth: 1'))
    assert.ok(out[0].includes('PID: 777'))

    out.length = 0
    assert.equal(await cli.run(['agents.alpha', 'last']), 0)
    assert.equal(out[0], 'completed step')
    assert.deepEqual(err, [])
  })
})
