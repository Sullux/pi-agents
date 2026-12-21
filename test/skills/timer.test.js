const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  parseDurationMs,
  parseCronNext,
  parseDueAt,
} = require('../../skills/timer/lib/duration')
const { TimerStore } = require('../../skills/timer/lib/store')
const { runDuePass, watchTimers } = require('../../skills/timer/lib/watcher')
const { TimerCli, resolveTimerDbPath } = require('../../skills/timer/lib/cli')

describe('Phase 3 Step 2: skills/timer (event-sourced scheduler)', () => {
  it('parses durations, timestamps, and 5-field cron expressions', () => {
    assert.equal(parseDurationMs('30s'), 30_000)
    assert.equal(parseDurationMs('5m'), 300_000)
    assert.equal(parseDurationMs('2h'), 7_200_000)
    assert.equal(parseDurationMs('bad'), null)

    const base = new Date(2026, 0, 1, 8, 55, 0).getTime()
    const next = parseCronNext('0 9 * * *', base)
    const nextDate = new Date(next)
    assert.equal(nextDate.getFullYear(), 2026)
    assert.equal(nextDate.getHours(), 9)
    assert.equal(nextDate.getMinutes(), 0)

    const due = parseDueAt({ every: '10m', now: 1000 })
    assert.equal(due.dueAt, 601_000)
    assert.equal(due.intervalMs, 600_000)
  })

  it('persists timers in event-sourced SQLite, deduplicates fires, and supports pause/resume/cancel', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-timer-store-'))
    const dbPath = path.join(tmp, 'timers.db')
    let clock = 1_000_000
    const store = TimerStore({ dbPath, now: () => clock })

    try {
      const t1 = await store.schedule({
        id: 't1',
        label: 'check CI',
        dueAt: 1_005_000,
        cmd: 'echo check',
      })
      assert.equal(t1.status, 'active')
      assert.equal(t1.dueAt, 1_005_000)

      await store.pause('t1')
      assert.equal(store.get('t1').status, 'paused')
      assert.equal(store.listDue(2_000_000).length, 0)

      await store.resume('t1', 1_010_000)
      assert.equal(store.get('t1').status, 'active')
      assert.equal(store.get('t1').dueAt, 1_010_000)

      // Deduplicated markFired never double-increments fireCount
      await store.markFired({
        id: 't1',
        occurrenceAt: 1_010_000,
        nextDueAt: null,
        exitCode: 0,
      })
      await store.markFired({
        id: 't1',
        occurrenceAt: 1_010_000,
        nextDueAt: null,
        exitCode: 0,
      })
      assert.equal(store.get('t1').status, 'completed')
      assert.equal(store.get('t1').fireCount, 1)

      const t2 = await store.schedule({
        id: 't2',
        dueAt: 1_020_000,
        cmd: 'echo two',
      })
      assert.equal(t2.status, 'active')
      await store.cancel('t2', 'not needed')
      assert.equal(store.get('t2').status, 'cancelled')
      assert.ok(store.history(10).length >= 5)
    } finally {
      await store.close()
    }
  })

  it('runDuePass fires due timers and respects missedPolicy skip on stale recurring timers', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-timer-pass-'))
    const dbPath = path.join(tmp, 'timers.db')
    let clock = 100_000
    const store = TimerStore({ dbPath, now: () => clock })
    const ran = []

    try {
      await store.schedule({
        id: 'oneshot',
        dueAt: 105_000,
        cmd: 'echo oneshot',
      })
      await store.schedule({
        id: 'skipper',
        dueAt: 105_000,
        intervalMs: 10_000,
        cmd: 'echo recurring',
        missedPolicy: 'skip',
      })

      clock = 200_000
      const results = await runDuePass({
        store,
        now: () => clock,
        execImpl: async (cmd) => {
          ran.push(cmd)
          return { exitCode: 0 }
        },
      })

      assert.deepEqual(ran, ['echo oneshot'])
      assert.equal(results.find((r) => r.id === 'oneshot').action, 'fired')
      assert.equal(results.find((r) => r.id === 'skipper').action, 'missed')
      assert.equal(store.get('oneshot').status, 'completed')
      assert.equal(store.get('skipper').dueAt, 205_000)
    } finally {
      await store.close()
    }
  })

  it('watchTimers wakes to execute due timer and auto-exits when queue drains', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-timer-watch-'))
    const dbPath = path.join(tmp, 'timers.db')
    const store = TimerStore({ dbPath })
    await store.schedule({
      id: 'quick',
      dueAt: Date.now() + 25,
      cmd: 'echo quick',
    })
    await store.close()

    const ran = []
    await watchTimers({
      dbPath,
      stay: false,
      execImpl: async (cmd) => {
        ran.push(cmd)
        return { exitCode: 0 }
      },
    })

    assert.deepEqual(ran, ['echo quick'])
    const verify = TimerStore({ dbPath })
    try {
      assert.equal(verify.get('quick').status, 'completed')
    } finally {
      await verify.close()
    }
  })

  it('TimerCli resolves PAGE_AGENT_HOME db path and builds page follow commands', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-timer-cli-'))
    const home = path.join(tmp, 'Alpha')
    assert.equal(
      resolveTimerDbPath({ env: { PAGE_AGENT_HOME: home } }),
      path.join(home, 'timers', 'timers.db'),
    )

    const out = []
    const err = []
    const watchers = []
    const cli = TimerCli({
      env: { PAGE_AGENT_HOME: home },
      ensureWatcher: (opts) => watchers.push(opts),
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    assert.equal(
      await cli.run([
        'set',
        '--id',
        'w1',
        '--in',
        '5m',
        '--follow',
        'Alpha',
        '--context',
        'Email: work',
        '--msg',
        'Check inbox',
        '--json',
      ]),
      0,
    )
    const created = JSON.parse(out[0])
    assert.equal(created.id, 'w1')
    assert.ok(
      created.cmd.includes(
        "page agents.alpha follow --context 'Email: work' 'Check inbox'",
      ),
    )
    assert.equal(watchers.length, 1)

    out.length = 0
    assert.equal(await cli.run(['list', '--json']), 0)
    assert.equal(JSON.parse(out[0]).length, 1)

    assert.equal(await cli.run(['cancel', 'w1']), 0)
    assert.deepEqual(err, [])
  })

  it('supports --event targets and unified events daemon mode via schedules-plugin', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-timer-ev-'))
    const { loadEventsConfig } = require('../../skills/events/lib/config')
    const {
      runDaemonForeground,
    } = require('../../skills/events/lib/daemonManager')
    const cfg = loadEventsConfig({ dirFlag: tmp, env: {} })
    const { stop } = await runDaemonForeground({ config: cfg })
    const out = []
    const err = []

    const cli = TimerCli({
      env: { ...process.env, PAGE_EVENTS_HOME: tmp },
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    try {
      const code = await cli.run([
        'set',
        '--id',
        'ev-tmr-1',
        '--in',
        '10m',
        '--event',
        'custom.ping@1.0.0',
        '--payload',
        '{"ok":true}',
        '--label',
        'Ping bus',
        '--no-autostart',
        '--json',
      ])
      assert.equal(code, 0)
      const created = JSON.parse(out[0])
      assert.equal(created.id, 'ev-tmr-1')
      assert.equal(created.targetEvent.type, 'custom.ping')
      assert.deepEqual(created.targetEvent.payload, { ok: true })

      out.length = 0
      assert.equal(await cli.run(['list', '--json']), 0)
      const items = JSON.parse(out[0])
      assert.equal(items.length, 1)
      assert.equal(items[0].id, 'ev-tmr-1')

      out.length = 0
      assert.equal(await cli.run(['log', '--json']), 0)
      const evts = JSON.parse(out[0])
      assert.ok(evts.some((e) => e.type === 'schedule.registered'))

      assert.equal(await cli.run(['pause', 'ev-tmr-1']), 0)
      assert.equal(await cli.run(['resume', 'ev-tmr-1']), 0)
      assert.equal(await cli.run(['cancel', 'ev-tmr-1', '--reason', 'done']), 0)
      assert.deepEqual(err, [])
    } finally {
      await stop()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
