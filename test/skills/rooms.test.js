const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { resolveRoomsConfig } = require('../../skills/rooms/lib/config')
const { RoomStore } = require('../../skills/rooms/lib/store')
const { dispatchRoomMessage } = require('../../skills/rooms/lib/router')
const { runCli } = require('../../skills/rooms/lib/cli')

describe('skills/rooms (multi-agent rooms & coalesced unread batching)', () => {
  it('projects rooms/messages, pages unread batches by byte cap with cursor tracking, and suppresses self-echo', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-rooms-store-'))
    const config = resolveRoomsConfig({
      dirFlag: path.join(tmp, 'rooms'),
      eventsDirFlag: path.join(tmp, 'events'),
      env: {},
    })
    const store = RoomStore({ config })

    try {
      const room = await store.createRoom({
        title: 'Auth Refactor',
        members: ['aria', 'coder', 'qa'],
      })
      assert.equal(room.id, 'auth-refactor')

      // Aria posts 3 large messages + Coder posts 1 own message
      await store.postMessage({
        roomId: 'auth-refactor',
        from: 'aria',
        text: `M1 ${'A'.repeat(400)}`,
      })
      await store.postMessage({
        roomId: 'auth-refactor',
        from: 'coder',
        text: 'Self message from coder that should not trigger coder echo',
      })
      await store.postMessage({
        roomId: 'auth-refactor',
        from: 'aria',
        text: `M2 ${'B'.repeat(400)}`,
      })
      await store.postMessage({
        roomId: 'auth-refactor',
        from: 'qa',
        text: `M3 ${'C'.repeat(400)}`,
      })

      // Pull for coder with small maxBytes=600 -> gets batch 1 (M1) with remainingCount=2 & hasMore=true
      const p1 = await store.pullUnread({
        roomId: 'auth-refactor',
        agent: 'coder',
        maxBytes: 600,
      })
      assert.equal(p1.skip, false)
      assert.equal(p1.count, 1)
      assert.equal(p1.remainingCount, 2)
      assert.equal(p1.hasMore, true)
      assert.ok(p1.message.includes('... 2 more unread messages remain'))
      assert.ok(p1.message.includes('Ready for the remaining messages.'))
      assert.ok(!p1.message.includes('Self message from coder'))

      // Pull batch 2 -> gets M2, remainingCount=1
      const p2 = await store.pullUnread({
        roomId: 'auth-refactor',
        agent: 'coder',
        maxBytes: 600,
      })
      assert.equal(p2.count, 1)
      assert.equal(p2.remainingCount, 1)
      assert.equal(p2.hasMore, true)

      // Pull batch 3 -> gets M3, hasMore=false
      const p3 = await store.pullUnread({
        roomId: 'auth-refactor',
        agent: 'coder',
        maxBytes: 600,
      })
      assert.equal(p3.count, 1)
      assert.equal(p3.hasMore, false)

      // Pull again -> skip=true
      const p4 = await store.pullUnread({
        roomId: 'auth-refactor',
        agent: 'coder',
        maxBytes: 600,
      })
      assert.equal(p4.skip, true)
    } finally {
      store.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('dispatches coalesced follow wakes to peer members, honors askHuman & pause, and supports CLI', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-rooms-router-'))
    const config = resolveRoomsConfig({
      dirFlag: path.join(tmp, 'rooms'),
      eventsDirFlag: path.join(tmp, 'events'),
      env: {},
    })
    const store = RoomStore({ config })

    try {
      await store.createRoom({
        id: 'api-sync',
        title: 'API Sync',
        members: ['aria', 'coder', 'qa'],
      })

      const calls = []
      const execImpl = async (bin, args) => {
        calls.push({ bin, args })
        return { exitCode: 0, stdout: '{}', stderr: '' }
      }

      // Broadcast from aria wakes coder and qa (NOT aria!) with --coalesce & --pull-cmd
      await dispatchRoomMessage({
        event: {
          type: 'room.message.posted',
          payload: { roomId: 'api-sync', from: 'aria', to: [], text: 'Hello' },
        },
        store,
        config,
        execImpl,
      })

      const follows = calls.filter((c) => c.args[1] === 'follow')
      assert.deepEqual(
        follows.map((f) => f.args[0]),
        ['agents.coder', 'agents.qa'],
      )
      assert.ok(follows[0].args.includes('--coalesce'))
      assert.ok(follows[0].args.includes('room:api-sync'))
      assert.ok(follows[0].args.includes('--pull-cmd'))

      // --ask-human without explicit peer target holds peer wakes
      calls.length = 0
      await dispatchRoomMessage({
        event: {
          type: 'room.message.posted',
          payload: {
            roomId: 'api-sync',
            from: 'coder',
            to: [],
            askHuman: true,
            text: 'Need decision',
          },
        },
        store,
        config,
        execImpl,
      })
      assert.equal(calls.length, 0)

      // CLI smoke: list & say
      const out = []
      const code = await runCli(
        [
          'say',
          'api-sync',
          '--dir',
          config.roomsHome,
          '--events-dir',
          config.eventsHome,
          'CLI msg',
        ],
        { stdout: (s) => out.push(s), env: {} },
      )
      assert.equal(code, 0)
      assert.ok(out.join('\n').includes("Posted to 'api-sync'"))
    } finally {
      store.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
