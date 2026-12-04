const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Cli } = require('../../src/cli')
const { parseArgs } = require('../../src/cli/parseArgs')

describe('Phase 1 CLI commands (parseArgs, context, steer/follow/interrupt, start, loop)', () => {
  it('parseArgs treats --await, --json, --cancel, and --clear-queue as valueless', () => {
    const p1 = parseArgs(['steer', 'Alpha', '--await', '--json', 'fix bug'])
    assert.equal(p1.command, 'steer')
    assert.equal(p1.flags.await, true)
    assert.equal(p1.flags.json, true)
    assert.deepEqual(p1.positionals, ['Alpha', 'fix bug'])

    const p2 = parseArgs(['interrupt', 'Alpha', '--clear-queue', 'stop now'])
    assert.equal(p2.flags['clear-queue'], true)
    assert.deepEqual(p2.positionals, ['Alpha', 'stop now'])
  })

  it('handles context list, create, use, and rename', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-ctx-'))
    const out = []
    const err = []
    const cli = Cli({
      configLoader: {
        agentsRoot: root,
        profile: {},
        project: {},
        agent: {},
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
        'context',
        'create',
        'Alpha',
        'GitHub: Sullux/pitcairn-portal',
        '--cwd',
        root,
      ]),
      0,
    )
    assert.equal(
      await cli.run([
        'context',
        'create',
        'Alpha',
        'Email: sullux@gmail.com',
        '--cwd',
        root,
      ]),
      0,
    )
    assert.equal(
      await cli.run(['context', 'use', 'Alpha', 'Email: sullux@gmail.com']),
      0,
    )
    assert.equal(
      await cli.run([
        'context',
        'rename',
        'Alpha',
        'Email: sullux@gmail.com',
        'Email: work',
      ]),
      0,
    )
    out.length = 0
    assert.equal(await cli.run(['context', 'list', 'Alpha']), 0)
    assert.ok(out[0].includes('* Email: work'))
    assert.deepEqual(err, [])
  })

  it('routes steer, follow, and interrupt with --await, --context, --cancel, and --json', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-ctrl-'))
    const sent = []
    const out = []
    const err = []

    const cli = Cli({
      configLoader: {
        agentsRoot: root,
        profile: {},
        project: {},
        agent: {},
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
      'context',
      'create',
      'Alpha',
      'GitHub: Sullux/pi-agents',
      '--cwd',
      root,
    ])
    const contexts = JSON.parse(
      fs.readFileSync(path.join(root, 'Alpha', 'contexts.json'), 'utf8'),
    )
    const ctxResFile = contexts.contexts['GitHub: Sullux/pi-agents'].sessionFile

    out.length = 0
    assert.equal(
      await cli.run([
        'follow',
        'Alpha',
        '--context',
        'GitHub: Sullux/pi-agents',
        '--await',
        'do work',
      ]),
      0,
    )
    assert.equal(out[0], 'response:follow:do work')

    out.length = 0
    assert.equal(await cli.run(['steer', 'Alpha', '--json', 'redirect now']), 0)
    assert.equal(JSON.parse(out[0]).ok, true)

    out.length = 0
    assert.equal(
      await cli.run(['interrupt', 'Alpha', '--cancel', 'emergency']),
      0,
    )
    const intReq = sent.find((r) => r.op === 'interrupt')
    assert.equal(intReq.cancel, true)
    assert.equal(intReq.message, 'emergency')
    assert.ok(out[0].includes('cleared 2 queued'))
    assert.deepEqual(err, [])
  })

  it('starts an agent without a project argument and launches gh loop independently', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-start-'))
    const wsDir = path.join(root, 'Alpha', 'pp')
    fs.mkdirSync(wsDir, { recursive: true })
    let startedOpts = null
    let loopOpts = null

    const cli = Cli({
      configLoader: {
        agentsRoot: root,
        profile: {},
        project: {
          load: (alias) =>
            alias === 'pp' ? { repo: 'Sullux/pitcairn-portal' } : undefined,
        },
        agent: {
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
        startedOpts = opts
        return { code: 0 }
      },
      githubFactory: () => ({}),
      dispatchFactory: () => async () => ({}),
      ghLoopFactory: (opts) => {
        loopOpts = opts
        return { run: async () => ({ stopped: true }) }
      },
      stdout: () => {},
      stderr: () => {},
    })

    assert.equal(await cli.run(['start', 'Alpha']), 0)
    assert.equal(startedOpts.agent, 'Alpha')
    assert.equal(startedOpts.context.name, 'Workspace: default')

    assert.equal(await cli.run(['loop', 'gh', 'Alpha', 'pp']), 0)
    assert.equal(loopOpts.repo, 'Sullux/pitcairn-portal')
  })
})
