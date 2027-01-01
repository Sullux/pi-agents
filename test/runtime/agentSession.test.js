const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ContextManager } = require('../../src/context')
const {
  resolveAgentContext,
  buildPiArgs,
  resolveChildEnv,
  startAgentSession,
} = require('../../src/runtime/agentSession')

describe('agentSession (persistent Pi launcher)', () => {
  it('auto-creates Workspace: default when no context exists', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-sess-'))
    const mgr = ContextManager({ agentsRoot: root, uuid: () => 'u-1' })

    const res = resolveAgentContext({ contextManager: mgr, agent: 'Alpha' })
    assert.equal(res.ok, true)
    assert.equal(res.context.name, 'Workspace: default')
    assert.ok(fs.existsSync(res.context.cwd))
  })

  it('requires --cwd or existing context when --context is specified', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-sess-'))
    const mgr = ContextManager({ agentsRoot: root })

    const missing = resolveAgentContext({
      contextManager: mgr,
      agent: 'Alpha',
      contextName: 'Email: sullux@gmail.com',
    })
    assert.equal(missing.ok, false)
    assert.ok(missing.error.includes('page agents.Alpha.contexts add'))
  })

  it('builds persistent pi args loading auto-compact before control-bridge and omits PI_AUTO_EXIT', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-args-'))
    const mgr = ContextManager({ agentsRoot: root, uuid: () => 'u-2' })
    const { context } = mgr.create('Alpha', 'GitHub: Sullux/pi-agents', {
      cwd: root,
    })

    const args = buildPiArgs({
      context,
      sessionsDir: mgr.getSessionsDir('Alpha'),
      model: 'openai/gpt-5',
      thinking: 'high',
      skills: ['/tmp/skills/coordinate'],
      extensions: ['/tmp/ext/custom.ts'],
    })

    assert.ok(args.includes('--session-dir'))
    assert.ok(args.includes('--session'))
    assert.ok(args.includes(context.sessionFile))
    assert.ok(args.includes('--name'))
    assert.ok(args.includes('GitHub: Sullux/pi-agents'))
    assert.ok(args.includes('--skill'))
    assert.ok(args.includes('/tmp/skills/coordinate'))
    assert.ok(args.includes('/tmp/ext/custom.ts'))
    const compactIdx = args.findIndex((a) => a.endsWith('auto-compact.ts'))
    const bridgeIdx = args.findIndex((a) => a.endsWith('control-bridge.ts'))
    const rootsIdx = args.findIndex((a) => a.endsWith('context-roots.ts'))
    assert.ok(compactIdx > 0 && bridgeIdx > compactIdx && rootsIdx > bridgeIdx)

    const env = resolveChildEnv({
      agent: 'Alpha',
      name: 'Alpha Assistant',
      description: 'Primary coordinator',
      home: '/tmp/agents/Alpha',
      socketPath: '/tmp/alpha.sock',
      model: 'openai/gpt-5',
      maxContextTokens: 512000,
      compaction: {
        thresholdTokens: 225000,
        thresholdPercent: 80,
        explicitMode: 'tokens',
        preserve: ['Active claim #12'],
      },
      contextRoots: ['/tmp/agents/Alpha'],
      instructions: ['Stay focused'],
    })
    assert.equal(env.PAGE_CONTROL_SOCKET, '/tmp/alpha.sock')
    assert.equal(env.PAGE_AGENT, 'Alpha')
    assert.equal(env.PAGE_AGENT_DISPLAY_NAME, 'Alpha Assistant')
    assert.equal(env.PAGE_AGENT_DESCRIPTION, 'Primary coordinator')
    assert.equal(env.PAGE_AGENT_HOME, '/tmp/agents/Alpha')
    assert.equal(env.COMPACT_MAX_CONTEXT_TOKENS, '512000')
    assert.equal(env.COMPACT_TOKENS, '225000')
    assert.equal(env.COMPACT_EXPLICIT_MODE, 'tokens')
    assert.equal(env.PAGE_CONTEXT_ROOTS, JSON.stringify(['/tmp/agents/Alpha']))
    assert.equal(env.PAGE_INSTRUCTIONS, JSON.stringify(['Stay focused']))
    assert.equal(
      env.PAGE_COMPACT_PRESERVE,
      JSON.stringify(['Active claim #12']),
    )
    assert.notEqual(env.PI_AUTO_EXIT, '1')
  })

  it('appends <skill>/bin directories to agent PATH and supports symlinked bin wrappers', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-skill-bin-'))
    try {
      const home = path.join(tmp, 'agent-home')
      const fakeGlobalHome = path.join(tmp, 'user-home')
      const skillA = path.join(tmp, 'skills-src', 'alpha-skill')
      const skillB = path.join(tmp, 'skills-src', 'beta-skill')
      fs.mkdirSync(path.join(skillA, 'bin'), { recursive: true })
      fs.mkdirSync(path.join(skillB, 'bin'), { recursive: true })
      fs.mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true })
      fs.symlinkSync(
        skillA,
        path.join(home, '.agents', 'skills', 'alpha-skill'),
        'dir',
      )

      const env = resolveChildEnv({
        agent: 'Alpha',
        home,
        socketPath: '/tmp/alpha.sock',
        skills: [skillB],
        homeDir: fakeGlobalHome,
        env: { PATH: '/usr/bin:/bin' },
      })

      const parts = env.PATH.split(path.delimiter)
      assert.equal(parts[0], '/usr/bin')
      assert.equal(parts[1], '/bin')
      assert.ok(parts.includes(fs.realpathSync(path.join(skillB, 'bin'))))
      assert.ok(parts.includes(fs.realpathSync(path.join(skillA, 'bin'))))

      // Verify symlinked bundled skill bin wrapper resolves realpath cleanly
      const localBin = path.join(tmp, 'local-bin')
      fs.mkdirSync(localBin, { recursive: true })
      const repoEmailBin = path.resolve(
        __dirname,
        '../../skills/email/bin/email',
      )
      const linkedBin = path.join(localBin, 'email')
      fs.symlinkSync(repoEmailBin, linkedBin)
      const { execFileSync } = require('node:child_process')
      const out = execFileSync(linkedBin, ['--help'], { encoding: 'utf8' })
      assert.match(out, /Usage: email <command>/)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('startAgentSession creates missing default workspace via async mkdir and rejects missing custom cwd', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-start-cwd-'))
    try {
      const home = path.join(tmp, 'alpha')
      const sessionsDir = path.join(home, 'sessions')
      const defaultWorkspace = path.join(home, 'workspace')
      let launchedCfg = null

      await startAgentSession({
        agent: 'alpha',
        home,
        agentsRoot: tmp,
        sessionsDir,
        context: {
          slug: 'telegram',
          name: 'Telegram',
          cwd: defaultWorkspace,
          sessionId: 'sess-1',
        },
        detachedStarter: async ({ config }) => {
          launchedCfg = config
          return { ok: true }
        },
      })
      assert.ok(fs.existsSync(defaultWorkspace))
      assert.equal(launchedCfg.cwd, defaultWorkspace)

      await assert.rejects(
        () =>
          startAgentSession({
            agent: 'alpha',
            home,
            agentsRoot: tmp,
            sessionsDir,
            context: {
              slug: 'custom',
              name: 'Custom',
              cwd: path.join(tmp, 'does-not-exist'),
              sessionId: 'sess-2',
            },
            detachedStarter: async () => ({ ok: true }),
          }),
        /Working directory does not exist/,
      )
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
