const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { Cli } = require('../../src/cli')

describe('CLI Commands (profiles, env, agents list/stop)', () => {
  it('handles profiles list, add, profiles.<slug> use, get, and --json', async () => {
    const mockProfiles = {
      default: { name: 'default', slug: 'default', path: '/mock/agents' },
    }
    let active = 'default'
    let output = []

    const mockLoader = {
      profile: {
        listProfiles: () => Object.values(mockProfiles),
        getProfile: (ref) => mockProfiles[ref],
        addProfile: (name, path) => {
          const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
          mockProfiles[slug] = { name, slug, path }
          return mockProfiles[slug]
        },
        useProfile: (ref) => {
          active = ref
          return ref
        },
        resolveActiveProfileName: () => active,
      },
    }

    const cli = Cli({
      configLoader: mockLoader,
      stdout: (msg) => output.push(msg),
      stderr: (msg) => output.push(`ERR: ${msg}`),
    })

    await cli.run(['profiles', 'list'])
    assert.ok(output[0].includes('default'))

    output = []
    await cli.run(['profiles', 'add', 'Work Team', '/mock/work'])
    assert.ok(output[0].includes("Added profile 'work-team'"))
    assert.ok(mockProfiles['work-team'])

    output = []
    await cli.run(['profiles.work-team', 'use'])
    assert.ok(output[0].includes("Switched active profile to 'work-team'"))
    assert.equal(active, 'work-team')

    output = []
    assert.equal(await cli.run(['profiles.work-team', 'get', '--json']), 0)
    const got = JSON.parse(output[0])
    assert.equal(got.slug, 'work-team')
    assert.equal(got.active, true)
  })

  it('handles agents.<slug>.env get', async () => {
    const output = []
    const mockLoader = {
      agent: { resolveId: (r) => r.toLowerCase() },
      resolveInstanceEnv: (agent) => ({ AGENT_NAME: agent, FOO: 'bar' }),
      agentsRoot: '/mock/agents',
    }

    const cli = Cli({
      configLoader: mockLoader,
      stdout: (msg) => output.push(msg),
      stderr: (msg) => output.push(`ERR: ${msg}`),
    })

    const code = await cli.run(['agents.alpha.env', 'get', '--json'])
    assert.equal(code, 0)
    const parsed = JSON.parse(output[0])
    assert.equal(parsed.AGENT_NAME, 'alpha')
    assert.equal(parsed.FOO, 'bar')
  })

  it('handles agents list --running and agents.<slug> stop', async () => {
    let output = []
    const mockTracker = {
      listSessions: () => [
        {
          agent: 'alpha',
          project: 'pp',
          pid: 1234,
          status: 'running',
          startedAt: Date.now() - 60000,
        },
      ],
      stopSession: () => ({ ok: true, pid: 1234 }),
    }

    const mockLoader = {
      agentsRoot: '/mock/agents',
      agent: {
        listEntries: () => [{ id: 'alpha', slug: 'alpha', name: 'Alpha' }],
        resolveId: (r) => r,
      },
      resolveAgentSettings: () => ({
        resolved: { name: 'Alpha', model: 'qw/qwen4-max' },
      }),
    }

    const cli = Cli({
      configLoader: mockLoader,
      sessionTracker: mockTracker,
      controlClientFactory: () => ({
        request: async () => ({
          ok: true,
          busy: false,
          queueDepth: 0,
          sessionName: 'pp',
        }),
      }),
      stdout: (msg) => output.push(msg),
      stderr: (msg) => output.push(`ERR: ${msg}`),
    })

    await cli.run(['agents', 'list', '--running'])
    assert.ok(output[0].includes('alpha'))
    assert.ok(output[0].includes('1234'))

    output = []
    await cli.run(['agents.alpha', 'stop'])
    assert.ok(output[0].includes("Stopped agent 'alpha' (pid: 1234)"))
  })
})
