const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { Cli } = require('../../src/cli')
const { RuntimeIdentity } = require('../../src/runtime-identity')

describe('#167 RuntimeIdentity resolver', () => {
  it('resolves the invoked binary to its real path and the checkout commit', () => {
    const identity = RuntimeIdentity({
      argv1: '/link/bin/page',
      realpath: () => '/checkout/bin/page',
      gitHead: (dir) => {
        assert.equal(dir, '/checkout/bin')
        return '400977d0f'
      },
    })()
    assert.deepEqual(identity, {
      path: '/checkout/bin/page',
      commit: '400977d0f',
    })
  })

  it('answers "not a git checkout" when git cannot resolve a HEAD', () => {
    const identity = RuntimeIdentity({
      argv1: '/x/page',
      realpath: (p) => p,
      gitHead: () => {
        throw new Error('not a git repository')
      },
    })()
    assert.equal(identity.commit, 'not a git checkout')
  })
})

describe('#167 agents.<slug> status & agents list --json render runtime identity', () => {
  const runAgentStatus = async (sessions) => {
    const output = []
    const cli = Cli({
      configLoader: {
        agentsRoot: '/mock/agents',
        agent: { resolveId: (r) => r },
      },
      sessionTracker: { listSessions: () => sessions },
      runtimeIdentity: () => ({
        path: '/checkout/bin/page',
        commit: '400977d0f',
      }),
      controlClientFactory: () => ({
        request: async () => {
          throw new Error('offline')
        },
      }),
      stdout: (msg) => output.push(msg),
      stderr: (msg) => output.push(`ERR: ${msg}`),
    })
    const code = await cli.run(['agents.bravo', 'status'])
    return { code, text: output.join('\n') }
  }

  it('prints Runtime commit for a running session', async () => {
    const { code, text } = await runAgentStatus([
      {
        agent: 'bravo',
        project: 'pp',
        pid: 4242,
        status: 'running',
        startedAt: Date.now() - 60000,
        runtime: { path: '/checkout/bin/page', commit: '400977d0f' },
      },
    ])
    assert.equal(code, 0)
    assert.match(text, /PID: 4242/)
    assert.match(text, /Runtime: 400977d0f/)
  })

  it('renders "-" for a session that predates runtime recording', async () => {
    const { text } = await runAgentStatus([
      {
        agent: 'bravo',
        project: 'pi',
        pid: 1,
        status: 'running',
        startedAt: Date.now(),
      },
    ])
    assert.match(text, /Runtime: -/)
  })
})
