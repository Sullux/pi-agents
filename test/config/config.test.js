const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { ConfigLoader } = require('../../src/config')

describe('ConfigLoader', () => {
  it('loads default system config when file does not exist', () => {
    const mockFs = {
      existsSync: () => false,
      readFileSync: () => '',
      writeFileSync: () => {},
    }
    const loader = ConfigLoader({ fs: mockFs, homeDir: '/mock/home' })
    const system = loader.getSystemConfig()

    assert.equal(system.agentsRoot, '/mock/home/agents')
    assert.equal(system.defaultModel, 'anthropic:claude-3-5-sonnet-latest')
    assert.equal(system.defaultThinking, 'low')
  })

  it('merges existing system config over defaults', () => {
    const mockFs = {
      existsSync: (path) => path.includes('config.json'),
      readFileSync: () =>
        JSON.stringify({
          defaultModel: 'custom:model',
          defaultThinking: 'off',
        }),
      writeFileSync: () => {},
    }
    const loader = ConfigLoader({ fs: mockFs, homeDir: '/mock/home' })
    const system = loader.getSystemConfig()

    assert.equal(system.agentsRoot, '/mock/home/agents')
    assert.equal(system.defaultModel, 'custom:model')
    assert.equal(system.defaultThinking, 'off')
  })

  it('resolves multi-tier environment variables across system, profile, and agent', () => {
    const files = {
      '/mock/home/.config/page/config.json': JSON.stringify({
        defaultEnv: { GLOBAL_VAR: 'global', AGENT_VAR: 'from-system' },
      }),
      '/mock/home/agents/.page/profile.env':
        'PROFILE_VAR=from-profile\nAGENT_VAR=from-profile\n',
      '/mock/home/agents/alpha/agent.json': JSON.stringify({
        model: 'custom:alpha-model',
        thinking: 'medium',
        env: { AGENT_VAR: 'alpha-custom' },
      }),
    }

    const mockFs = {
      existsSync: (path) => Boolean(files[path]),
      readFileSync: (path) => files[path] || '',
      writeFileSync: () => {},
    }

    const loader = ConfigLoader({ fs: mockFs, homeDir: '/mock/home' })
    const resolved = loader.resolveInstanceEnv('alpha')

    assert.equal(resolved.GLOBAL_VAR, 'global')
    assert.equal(resolved.PROFILE_VAR, 'from-profile')
    assert.equal(resolved.AGENT_VAR, 'alpha-custom')
  })
})
