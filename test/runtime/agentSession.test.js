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
    assert.ok(missing.error.includes('page context create'))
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
    })

    assert.ok(args.includes('--session-dir'))
    assert.ok(args.includes('--session'))
    assert.ok(args.includes(context.sessionFile))
    assert.ok(args.includes('--name'))
    assert.ok(args.includes('GitHub: Sullux/pi-agents'))
    const compactIdx = args.findIndex((a) => a.endsWith('auto-compact.ts'))
    const bridgeIdx = args.findIndex((a) => a.endsWith('control-bridge.ts'))
    assert.ok(compactIdx > 0 && bridgeIdx > compactIdx)

    const env = resolveChildEnv({
      agent: 'Alpha',
      socketPath: '/tmp/alpha.sock',
      model: 'openai/gpt-5',
    })
    assert.equal(env.PAGE_CONTROL_SOCKET, '/tmp/alpha.sock')
    assert.equal(env.PAGE_AGENT, 'Alpha')
    assert.notEqual(env.PI_AUTO_EXIT, '1')
  })
})
