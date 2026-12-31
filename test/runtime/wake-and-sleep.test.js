const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { parseIdleTimeoutMs } = require('../../src/config/duration')
const { BridgeCore } = require('../../src/bridge/core')
const { Cli } = require('../../src/cli')
const { ConfigLoader } = require('../../src/config')

describe('Agent lifecycle: enabled, idleTimeout auto-sleep, and wake-on-prompt', () => {
  it('parses idleTimeout durations with 10m default and off/0 support', () => {
    assert.equal(parseIdleTimeoutMs(undefined), 600000)
    assert.equal(parseIdleTimeoutMs('10m'), 600000)
    assert.equal(parseIdleTimeoutMs('30s'), 30000)
    assert.equal(parseIdleTimeoutMs('1h'), 3600000)
    assert.equal(parseIdleTimeoutMs('off'), 0)
    assert.equal(parseIdleTimeoutMs('0'), 0)
    assert.equal(parseIdleTimeoutMs(false), 0)
  })

  it('triggers BridgeCore onIdleTimeout after inactivity, pauses while busy, and ignores status polling', async () => {
    let idleCount = 0
    const core = BridgeCore({
      sendUserMessage: () => {},
      idleTimeoutMs: 60,
      onIdleTimeout: () => {
        idleCount++
      },
    })

    // Status polling must NOT prevent or reset idle sleep
    await new Promise((r) => setTimeout(r, 25))
    core.handleStatus()
    await new Promise((r) => setTimeout(r, 55))
    assert.equal(idleCount, 1)

    // Busy turn cancels idle timer; settling re-arms it
    idleCount = 0
    core.onAgentStart()
    await new Promise((r) => setTimeout(r, 85))
    assert.equal(idleCount, 0)

    core.onAgentSettled({ aborted: false })
    await new Promise((r) => setTimeout(r, 85))
    assert.equal(idleCount, 1)
    core.shutdown()
  })

  it('wakes enabled sleeping agents on follow, steer, and interrupt with prompt, and blocks disabled agents', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-wake-cli-'))
    try {
      const loader = ConfigLoader({ homeDir: tmp })
      const out = []
      const err = []
      let socketAwake = false
      let startCalls = 0
      const delivered = []

      const cli = Cli({
        configLoader: loader,
        startImpl: async (opts) => {
          startCalls++
          socketAwake = true
          return { code: 0, pid: 4321, idleTimeoutMs: opts.idleTimeoutMs }
        },
        controlClientFactory: () => ({
          request: async (req) => {
            if (!socketAwake) {
              const e = new Error('ENOENT')
              e.code = 'ENOENT'
              throw e
            }
            if (req.op === 'status') {
              return { ok: true, busy: false, queueDepth: 0 }
            }
            delivered.push(req)
            return { ok: true, delivered: 'immediate', assistantText: 'ok' }
          },
        }),
        stdout: (m) => out.push(m),
        stderr: (m) => err.push(m),
      })

      await cli.run([
        'agents',
        'add',
        'alpha',
        '--name',
        'Alpha',
        '--idle-timeout',
        '5m',
      ])

      // Empty interrupt on asleep agent is a clean no-op (does not wake)
      assert.equal(await cli.run(['agents.alpha', 'interrupt']), 0)
      assert.equal(startCalls, 0)
      assert.match(out.at(-1), /already asleep/)

      // follow wakes sleeping agent
      assert.equal(await cli.run(['agents.alpha', 'follow', 'hello']), 0)
      assert.equal(startCalls, 1)
      assert.equal(delivered.at(-1).op, 'follow')

      // Sleep again -> steer wakes agent
      socketAwake = false
      assert.equal(await cli.run(['agents.alpha', 'steer', 'adjust']), 0)
      assert.equal(startCalls, 2)
      assert.equal(delivered.at(-1).op, 'steer')

      // Sleep again -> interrupt WITH prompt wakes agent
      socketAwake = false
      assert.equal(
        await cli.run(['agents.alpha', 'interrupt', 'urgent now']),
        0,
      )
      assert.equal(startCalls, 3)
      assert.equal(delivered.at(-1).op, 'interrupt')
      assert.equal(delivered.at(-1).message, 'urgent now')

      // Disable agent -> blocks wake on follow/steer/interrupt-with-prompt
      socketAwake = false
      assert.equal(await cli.run(['agents.alpha', 'disable']), 0)
      assert.equal(await cli.run(['agents.alpha', 'follow', 'wake?']), 1)
      assert.equal(startCalls, 3)
      assert.match(err.at(-1), /disabled/)

      // Re-enable -> wakes again
      assert.equal(await cli.run(['agents.alpha', 'enable']), 0)
      assert.equal(await cli.run(['agents.alpha', 'follow', 'awake now']), 0)
      assert.equal(startCalls, 4)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
