const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { GhLoop } = require('../../skills/coordinate/lib/loop/gh')
const { ensureTargetContext } = require('../../src/bridge/ensureContext')
const {
  createCliDispatch,
} = require('../../skills/coordinate/lib/loop/dispatch')

describe('GhLoop (extracted external loop)', () => {
  it('drives the agent via dispatchImpl without creating new sessions', async () => {
    const dispatches = []
    const issues = [
      {
        number: 10,
        labels: [{ name: 'status:unclaimed' }, { name: 'type:task' }],
        comments: [],
      },
    ]

    const mockGithub = {
      listIssues: async (opts = {}) => {
        if ((opts.state || 'open') !== 'closed') return issues
        if (opts.search && opts.search.includes(' closed:<=')) {
          return [{ number: 1, closedAt: new Date().toISOString() }]
        }
        return []
      },
      listPrs: async () => [],
    }

    const waits = []
    const loop = GhLoop({
      github: mockGithub,
      agent: 'Alpha',
      repo: 'Sullux/pitcairn-portal',
      dispatchImpl: async ({ prompt, contextName }) => {
        dispatches.push({ prompt, contextName })
        return {
          ok: true,
          aborted: false,
          hadToolUse: false,
          hadEdit: false,
          assistantText: 'Idle',
          isIdleExit: true,
        }
      },
      waitImpl: async (sec, msg) => {
        waits.push({ sec, msg })
        return false
      },
      log: () => {},
    })

    const res = await loop.run({ maxCycles: 3 })
    assert.equal(res.stopped, true)
    assert.equal(res.reason, 'max_cycles_reached')
    assert.equal(dispatches.length, 3)
    assert.equal(dispatches[0].contextName, 'GitHub: Sullux/pitcairn-portal')
    assert.ok(waits[2].msg.includes('No Progress'))
  })

  it('does not penalize progress streak when a turn is externally aborted', async () => {
    const waits = []
    const mockGithub = {
      listIssues: async (opts = {}) =>
        (opts.state || 'open') !== 'closed'
          ? [
              {
                number: 1,
                labels: [{ name: 'status:unclaimed' }],
                comments: [],
              },
            ]
          : [],
      listPrs: async () => [],
    }

    const loop = GhLoop({
      github: mockGithub,
      agent: 'Alpha',
      repo: 'Sullux/pi-agents',
      dispatchImpl: async () => ({
        ok: true,
        aborted: true,
        hadToolUse: false,
        hadEdit: false,
        assistantText: '',
      }),
      waitImpl: async (sec, msg) => {
        waits.push({ sec, msg })
        return false
      },
      log: () => {},
    })

    await loop.run({ maxCycles: 2 })
    assert.equal(waits.length, 2)
    assert.ok(waits.every((w) => w.msg.includes('Interrupted')))
  })
})

describe('ensureTargetContext', () => {
  it('switches session regardless of cwd differences when target session differs', async () => {
    const calls = []
    let currentFile = '/tmp/a.jsonl'
    let currentCwd = '/repo/pp'
    const client = {
      request: async (req) => {
        calls.push(req)
        if (req.op === 'status') {
          return {
            ok: true,
            agent: 'Alpha',
            sessionFile: currentFile,
            cwd: currentCwd,
          }
        }
        if (req.op === 'switch_context') {
          currentFile = req.sessionFile
          currentCwd = req.cwd || currentCwd
          return { ok: true, switching: true }
        }
      },
      waitForSession: async ({ targetSessionFile }) => {
        assert.equal(targetSessionFile, currentFile)
      },
    }

    await ensureTargetContext({
      client,
      context: {
        name: 'GitHub: Sullux/pp',
        sessionFile: '/tmp/b.jsonl',
        cwd: '/repo/pp',
      },
    })
    assert.equal(
      calls.some((c) => c.op === 'switch_context'),
      true,
    )

    await ensureTargetContext({
      client,
      context: {
        name: 'Email: x',
        sessionFile: '/tmp/c.jsonl',
        cwd: '/other',
      },
    })
    const crossCwdSwitch = calls.find(
      (c) => c.op === 'switch_context' && c.sessionFile === '/tmp/c.jsonl',
    )
    assert.ok(crossCwdSwitch)
    assert.equal(crossCwdSwitch.cwd, '/other')
  })
})

describe('createCliDispatch (decoupled coordinate loop dispatch)', () => {
  it('invokes page follow --await --json with --context and parses telemetry', async () => {
    const calls = []
    const dispatch = createCliDispatch({
      agent: 'Alpha',
      contextName: 'GitHub: Sullux/pi-agents',
      execImpl: async (cmd, args) => {
        calls.push({ cmd, args })
        return {
          stdout: JSON.stringify({
            ok: true,
            aborted: false,
            assistantText: 'done',
            hadToolUse: true,
            hadEdit: true,
          }),
          stderr: '',
        }
      },
    })

    const res = await dispatch({ prompt: 'work on #1' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].cmd, 'page')
    assert.deepEqual(calls[0].args, [
      'agents.alpha',
      'follow',
      '--await',
      '--json',
      '--context',
      'GitHub: Sullux/pi-agents',
      'work on #1',
    ])
    assert.equal(res.hadEdit, true)
    assert.equal(res.assistantText, 'done')
  })
})
