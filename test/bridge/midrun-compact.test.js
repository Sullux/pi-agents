const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { BridgeCore } = require('../../src/bridge/core')

describe('BridgeCore mid-run compaction & inspection', () => {
  it('keeps --await waiter alive across mid-run compaction abort + continuation resume', async () => {
    const sent = []
    let idle = true
    const core = BridgeCore({
      sendUserMessage: (msg, opts) => {
        sent.push({ msg, opts })
        idle = false
      },
      isIdle: () => idle,
    })

    let resolved = null
    const awaitPromise = new Promise((resolve) => {
      core.handleRequest(
        { id: '1', op: 'follow', message: 'do multi-step work', await: true },
        (res) => {
          resolved = res
          resolve(res)
        },
      )
    })

    core.onAgentStart()
    core.onToolExecutionEnd({ toolName: 'bash' })
    core.onTurnEnd({
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'mid-way note' }],
      },
    })

    // Mid-run compaction aborts Pi run temporarily
    core.beginMidRunCompaction()
    idle = true
    core.onAgentSettled({ aborted: true })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(
      resolved,
      null,
      'waiter must not resolve during mid-run compact',
    )

    // Continuation turn resumes and settles
    core.endMidRunCompaction()
    idle = false
    core.onAgentStart()
    core.onToolExecutionEnd({ toolName: 'edit' })
    core.onTurnEnd({
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'all finished' }],
      },
    })
    idle = true
    core.onAgentSettled({ aborted: false })

    const final = await awaitPromise
    assert.equal(final.ok, true)
    assert.equal(final.aborted, false)
    assert.equal(final.hadToolUse, true)
    assert.equal(final.hadEdit, true)
    assert.equal(final.assistantText, 'all finished')

    let statusOut
    core.handleRequest({ op: 'status' }, (res) => {
      statusOut = res
    })
    assert.equal(statusOut.lastResult.assistantText, 'all finished')
    assert.deepEqual(statusOut.queue, [])
  })

  it('allows external interrupt to preempt even while mid-run compaction is paused', async () => {
    const sent = []
    let idle = true
    const core = BridgeCore({
      sendUserMessage: (msg) => {
        sent.push(msg)
        idle = false
      },
      abort: () => {
        idle = true
      },
      isIdle: () => idle,
    })

    const first = new Promise((resolve) => {
      core.handleRequest(
        { id: '1', op: 'follow', message: 'long task', await: true },
        resolve,
      )
    })

    core.onAgentStart()
    core.beginMidRunCompaction()
    idle = true
    core.onAgentSettled({ aborted: true })

    const second = new Promise((resolve) => {
      core.handleRequest(
        { id: '2', op: 'interrupt', message: 'urgent override', await: true },
        resolve,
      )
    })

    const firstRes = await first
    assert.equal(firstRes.aborted, true)

    core.onAgentStart()
    core.onTurnEnd({
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'handled urgent' }],
      },
    })
    idle = true
    core.onAgentSettled({ aborted: false })

    const secondRes = await second
    assert.equal(secondRes.ok, true)
    assert.equal(secondRes.assistantText, 'handled urgent')
    assert.deepEqual(sent, ['long task', 'urgent override'])
  })
})
