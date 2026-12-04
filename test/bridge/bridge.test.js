const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { BridgeCore, BridgeServer, ControlClient } = require('../../src/bridge')

describe('BridgeCore (Option 2 FIFO queue & telemetry)', () => {
  const createHarness = () => {
    const sent = []
    let abortedCount = 0
    let switchedTo = null
    let idle = true

    const core = BridgeCore({
      sendUserMessage: (msg, opts) => {
        sent.push({ msg, opts })
        idle = false
      },
      abort: () => {
        abortedCount += 1
      },
      switchSession: (file) => {
        switchedTo = file
      },
      getInfo: () => ({
        agent: 'Alpha',
        sessionId: 'sess-1',
        sessionFile: '/tmp/sess-1.jsonl',
        cwd: '/tmp/work',
      }),
      isIdle: () => idle,
    })

    const completeTurn = ({ text, toolName, aborted = false } = {}) => {
      core.onAgentStart()
      if (toolName) core.onToolExecutionEnd({ toolName })
      if (text) {
        core.onTurnEnd({
          message: { role: 'assistant', content: [{ type: 'text', text }] },
        })
      }
      idle = true
      core.onAgentSettled({ aborted })
    }

    return {
      core,
      sent,
      getAbortedCount: () => abortedCount,
      getSwitchedTo: () => switchedTo,
      completeTurn,
    }
  }

  it('queues concurrent follow --await requests and resolves each individually (Option 2)', async () => {
    const h = createHarness()
    const results = []

    h.core.handleRequest(
      { id: '1', op: 'follow', message: 'task 1', await: true },
      (r) => results.push({ id: '1', r }),
    )
    h.core.handleRequest(
      { id: '2', op: 'follow', message: 'task 2', await: true },
      (r) => results.push({ id: '2', r }),
    )
    h.core.handleRequest(
      { id: '3', op: 'follow', message: 'task 3', await: true },
      (r) => results.push({ id: '3', r }),
    )

    assert.equal(h.sent.length, 1)
    assert.equal(h.sent[0].msg, 'task 1')

    h.completeTurn({ text: 'done 1', toolName: 'read' })
    assert.equal(results.length, 1)
    assert.equal(results[0].r.assistantText, 'done 1')
    assert.equal(results[0].r.hadToolUse, true)
    assert.equal(results[0].r.hadEdit, false)
    assert.equal(h.sent.length, 2)
    assert.equal(h.sent[1].msg, 'task 2')

    h.completeTurn({ text: 'done 2', toolName: 'edit' })
    assert.equal(results.length, 2)
    assert.equal(results[1].r.assistantText, 'done 2')
    assert.equal(results[1].r.hadEdit, true)
    assert.equal(h.sent[2].msg, 'task 3')

    h.completeTurn({ text: 'Idle' })
    assert.equal(results.length, 3)
    assert.equal(results[2].r.assistantText, 'Idle')
    assert.equal(results[2].r.isIdleExit, true)
  })

  it('injects steer mid-run while follow waits in queue', () => {
    const h = createHarness()
    const results = []

    h.core.handleRequest(
      { id: '1', op: 'follow', message: 'task 1', await: true },
      (r) => results.push({ id: '1', r }),
    )
    h.core.handleRequest(
      { id: '2', op: 'follow', message: 'task 2', await: true },
      (r) => results.push({ id: '2', r }),
    )
    h.core.handleRequest(
      { id: 's', op: 'steer', message: 'check tests too', await: false },
      (r) => results.push({ id: 's', r }),
    )

    assert.equal(results[0].id, 's')
    assert.equal(results[0].r.delivered, 'steer')
    assert.equal(h.sent[1].msg, 'check tests too')
    assert.deepEqual(h.sent[1].opts, { deliverAs: 'steer' })
  })

  it('supports surgical interrupt (jumps queue) and cancel interrupt (flushes queue)', () => {
    const h = createHarness()
    const res = {}

    h.core.handleRequest(
      { id: '1', op: 'follow', message: 'active', await: true },
      (r) => (res['1'] = r),
    )
    h.core.handleRequest(
      { id: '2', op: 'follow', message: 'queued', await: true },
      (r) => (res['2'] = r),
    )
    h.core.handleRequest(
      { id: 'int', op: 'interrupt', message: 'urgent', await: true },
      (r) => (res.int = r),
    )

    assert.equal(h.getAbortedCount(), 1)
    h.completeTurn({ text: 'partial', aborted: true })
    assert.equal(res['1'].aborted, true)
    assert.equal(h.sent[1].msg, 'urgent')

    h.completeTurn({ text: 'urgent done' })
    assert.equal(res.int.assistantText, 'urgent done')
    assert.equal(h.sent[2].msg, 'queued')

    // Now test --cancel flushing queued items
    const res2 = {}
    h.core.handleRequest(
      { id: '3', op: 'follow', message: 'queued-a', await: true },
      (r) => (res2['3'] = r),
    )
    h.core.handleRequest(
      {
        id: 'int2',
        op: 'interrupt',
        message: 'reset',
        cancel: true,
        await: true,
      },
      (r) => (res2.int2 = r),
    )
    assert.equal(res2['3'].cancelled, true)
    assert.equal(res2['3'].aborted, true)

    h.completeTurn({ aborted: true })
    assert.equal(h.sent[3].msg, 'reset')
    h.completeTurn({ text: 'reset ok' })
    assert.equal(res2.int2.assistantText, 'reset ok')
  })

  it('refuses switch_context while busy and allows it when idle', () => {
    const h = createHarness()
    let reply
    h.core.handleRequest(
      { op: 'follow', message: 'work', await: false },
      () => {},
    )
    h.core.handleRequest(
      { op: 'switch_context', sessionFile: '/tmp/other.jsonl' },
      (r) => (reply = r),
    )
    assert.equal(reply.ok, false)

    h.completeTurn({ text: 'done' })
    h.core.handleRequest(
      { op: 'switch_context', sessionFile: '/tmp/other.jsonl' },
      (r) => (reply = r),
    )
    assert.equal(reply.ok, true)
    assert.equal(h.getSwitchedTo(), '/tmp/other.jsonl')
  })
})

describe('BridgeServer + ControlClient over Unix domain socket', () => {
  it('delivers FIFO --await responses and cleans up disconnected waiters', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-sock-'))
    const socketPath = path.join(dir, '.control.sock')
    let idle = true

    const core = BridgeCore({
      sendUserMessage: (msg) => {
        idle = false
        setTimeout(() => {
          core.onAgentStart()
          core.onToolExecutionEnd({ toolName: 'edit' })
          core.onTurnEnd({
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: `reply:${msg}` }],
            },
          })
          idle = true
          core.onAgentSettled({ aborted: false })
        }, 15)
      },
      getInfo: () => ({
        agent: 'Alpha',
        sessionFile: '/tmp/s.jsonl',
        cwd: dir,
      }),
      isIdle: () => idle,
    })

    const server = BridgeServer({ socketPath, core })
    await server.start()

    try {
      const client = ControlClient({ socketPath })
      const p1 = client.request({ op: 'follow', message: 'one', await: true })
      const p2 = client.request({ op: 'follow', message: 'two', await: true })

      const [r1, r2] = await Promise.all([p1, p2])
      assert.equal(r1.assistantText, 'reply:one')
      assert.equal(r1.hadEdit, true)
      assert.equal(r2.assistantText, 'reply:two')

      const st = await client.request({ op: 'status' })
      assert.equal(st.ok, true)
      assert.equal(st.agent, 'Alpha')
      assert.equal(st.busy, false)
    } finally {
      await server.stop()
    }
    assert.equal(fs.existsSync(socketPath), false)
  })
})
