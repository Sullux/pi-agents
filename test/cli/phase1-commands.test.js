const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Cli } = require('../../src/cli')
const { parseArgs } = require('../../src/cli/parseArgs')

describe('Phase 1 CLI commands (parseArgs, contexts, follow/steer/interrupt, start)', () => {
  it('parseArgs treats boolean flags as valueless and short value flags (-p, -n) properly', () => {
    const p1 = parseArgs([
      'agents.alpha',
      'steer',
      '--await',
      '--json',
      'fix bug',
    ])
    assert.equal(p1.command, 'agents.alpha')
    assert.equal(p1.flags.await, true)
    assert.equal(p1.flags.json, true)
    assert.deepEqual(p1.positionals, ['steer', 'fix bug'])

    const p2 = parseArgs([
      'agents.alpha',
      'interrupt',
      '--clear-queue',
      'stop now',
    ])
    assert.equal(p2.flags['clear-queue'], true)
    assert.deepEqual(p2.positionals, ['interrupt', 'stop now'])

    const p3 = parseArgs([
      '-p',
      'work',
      'agents.alpha',
      'tail',
      '-n',
      '25',
      '-f',
    ])
    assert.equal(p3.flags.p, 'work')
    assert.equal(p3.flags.n, '25')
    assert.equal(p3.flags.f, true)
    assert.equal(p3.command, 'agents.alpha')
    assert.deepEqual(p3.positionals, ['tail'])
  })

  it('handles agents.<slug>.contexts list, add, use, set (rename), and remove', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-ctx-'))
    const out = []
    const err = []
    const cli = Cli({
      configLoader: {
        agentsRoot: root,
        profile: {},
        agent: { resolveId: () => 'alpha' },
        getSystemConfig: () => ({}),
      },
      controlClientFactory: () => ({
        request: async () => {
          throw new Error('offline')
        },
      }),
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    assert.equal(
      await cli.run([
        'agents.alpha.contexts',
        'add',
        'GitHub: Sullux/pitcairn-portal',
        '--cwd',
        root,
      ]),
      0,
    )
    assert.equal(
      await cli.run([
        'agents.alpha.contexts',
        'add',
        'Email: sullux@gmail.com',
        '--cwd',
        root,
      ]),
      0,
    )
    assert.equal(
      await cli.run(['agents.alpha.contexts.email-sullux-gmail-com', 'use']),
      0,
    )
    assert.equal(
      await cli.run([
        'agents.alpha.contexts.email-sullux-gmail-com',
        'set',
        'title: Email work',
      ]),
      0,
    )
    out.length = 0
    assert.equal(await cli.run(['agents.alpha.contexts', 'list']), 0)
    assert.ok(out[0].includes('* email-work (Email work)'))
    assert.deepEqual(err, [])
  })

  it('routes follow, steer, and interrupt with --await, --context, --cancel, and --json', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-ctrl-'))
    const sent = []
    const out = []
    const err = []

    const cli = Cli({
      configLoader: {
        agentsRoot: root,
        profile: {},
        agent: { resolveId: () => 'alpha' },
        getSystemConfig: () => ({}),
      },
      controlClientFactory: () => ({
        request: async (req) => {
          sent.push(req)
          if (req.op === 'status') {
            return {
              ok: true,
              sessionFile: ctxResFile,
              cwd: root,
            }
          }
          if (req.await) {
            return {
              ok: true,
              aborted: false,
              assistantText: `response:${req.op}:${req.message}`,
              hadToolUse: true,
              hadEdit: false,
            }
          }
          return { ok: true, queued: true, position: 1, cancelledCount: 2 }
        },
      }),
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    await cli.run([
      'agents.alpha.contexts',
      'add',
      'GitHub: Sullux/pi-agents',
      '--cwd',
      root,
    ])
    const contexts = JSON.parse(
      fs.readFileSync(path.join(root, 'alpha', 'contexts.json'), 'utf8'),
    )
    const ctxResFile = contexts.contexts['github-sullux-pi-agents'].sessionFile

    out.length = 0
    assert.equal(
      await cli.run([
        'agents.alpha',
        'follow',
        '--context',
        'github-sullux-pi-agents',
        '--await',
        'do work',
      ]),
      0,
    )
    assert.equal(out[0], 'response:follow:do work')

    out.length = 0
    assert.equal(
      await cli.run(['agents.alpha', 'steer', '--json', 'redirect now']),
      0,
    )
    assert.equal(JSON.parse(out[0]).ok, true)

    out.length = 0
    assert.equal(
      await cli.run(['agents.alpha', 'interrupt', '--cancel', 'emergency']),
      0,
    )
    const intReq = sent.find((r) => r.op === 'interrupt')
    assert.equal(intReq.cancel, true)
    assert.equal(intReq.message, 'emergency')
    assert.ok(out[0].includes('cleared 2 queued'))
    assert.deepEqual(err, [])
  })

  it('starts an agent detached by default and supports --interactive', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-start-'))
    const calls = []

    const cli = Cli({
      configLoader: {
        agentsRoot: root,
        profile: {},
        agent: {
          resolveId: () => 'alpha',
          load: () => ({ model: 'qw/qwen4-max', thinking: 'medium', env: {} }),
          save: () => {},
        },
        getSystemConfig: () => ({
          defaultModel: 'qw/qwen4-max',
          defaultThinking: 'medium',
        }),
        resolveInstanceEnv: () => ({}),
      },
      startImpl: async (opts) => {
        calls.push(opts)
        return { code: 0, pid: 999, detached: !opts.interactive }
      },
      stdout: () => {},
      stderr: () => {},
    })

    assert.equal(await cli.run(['agents.alpha', 'start']), 0)
    assert.equal(calls[0].agent, 'alpha')
    assert.equal(calls[0].interactive, false)
    assert.equal(calls[0].context.slug, 'workspace-default')

    assert.equal(await cli.run(['agents.alpha', 'start', '-i']), 0)
    assert.equal(calls[1].interactive, true)
  })
})
