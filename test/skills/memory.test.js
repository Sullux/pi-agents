const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { MemoryStore } = require('../../skills/memory/lib/store')
const {
  MemoryCli,
  parseMemoryArgs,
  resolveMemoryDbPath,
} = require('../../skills/memory/lib/cli')

describe('Phase 3 Step 3 / M1: skills/memory (event-sourced SQLite + FTS5)', () => {
  it('records, upserts by key, searches via FTS5, updates, and forgets without losing ledger history', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-mem-store-'))
    const dbPath = path.join(tmp, 'memory.db')
    let clock = 5000
    const store = MemoryStore({ dbPath, now: () => clock })

    try {
      const m1 = await store.record({
        key: 'style.prettier',
        kind: 'preference',
        tags: ['style', 'prettier'],
        content: 'Use Prettier with no semicolons and trailing commas',
      })
      assert.equal(m1.key, 'style.prettier')

      clock += 100
      const m1b = await store.record({
        key: 'style.prettier',
        kind: 'preference',
        tags: ['style', 'prettier', 'yaml'],
        content: 'Use Prettier with 80 printWidth and no semicolons',
      })
      assert.equal(m1b.id, m1.id)
      assert.ok(m1b.content.includes('80 printWidth'))

      await store.record({
        id: 'm-deploy',
        kind: 'fact',
        context: 'GitHub: Sullux/pitcairn-portal',
        tags: ['deploy'],
        content: 'Run ./deploy.sh after tagging release',
      })

      const hits = store.search('printWidth')
      assert.equal(hits.length, 1)
      assert.equal(hits[0].key, 'style.prettier')
      assert.ok(hits[0].score > 0)

      const ctxHits = store.search('deploy', {
        context: 'GitHub: Sullux/pitcairn-portal',
      })
      assert.equal(ctxHits.length, 1)
      assert.equal(ctxHits[0].id, 'm-deploy')

      const slashHits = store.search('Sullux/pitcairn-portal')
      assert.ok(Array.isArray(slashHits))

      await store.update('m-deploy', {
        content: 'Run yarn test and ./deploy.sh after bumping package.json',
      })
      assert.ok(store.get('m-deploy').content.includes('yarn test'))

      await store.forget('style.prettier', 'superseded')
      assert.equal(store.search('printWidth').length, 0)
      assert.equal(store.list().length, 1)
      assert.equal(store.list({ includeForgotten: true }).length, 2)
      assert.ok(store.history(10).length >= 5)
    } finally {
      await store.close()
    }
  })

  it('extracts centered snippets on search and slices lines on get --lines', async () => {
    const store = MemoryStore({ dbPath: ':memory:', now: () => 10_000 })
    try {
      const longBody = Array.from({ length: 20 }, (_, idx) =>
        idx === 12
          ? 'Line 13: critical prettier formatting needle here'
          : `Line ${idx + 1}: routine context filler`,
      ).join('\n')

      await store.record({
        key: 'long-doc',
        kind: 'note',
        content: longBody,
      })

      const hits = store.search('prettier formatting', { snippetChars: 160 })
      assert.equal(hits.length, 1)
      assert.equal(hits[0].snippetRange.matchLine, 13)
      assert.equal(hits[0].snippetRange.startLine, 12)
      assert.equal(hits[0].snippetRange.endLine, 14)
      assert.equal(hits[0].snippetRange.totalLines, 20)
      assert.equal(hits[0].snippetRange.truncated, true)
      assert.ok(hits[0].content.includes('Line 13:'))
      assert.ok(!hits[0].content.includes('Line 1:'))

      const full = store.get('long-doc')
      assert.equal(full.totalLines, 20)
      assert.ok(full.content.includes('Line 1:'))

      const sliced = store.get('long-doc', { lines: '12..14' })
      assert.equal(sliced.slice.startLine, 12)
      assert.equal(sliced.slice.endLine, 14)
      assert.equal(sliced.slice.truncated, true)
      assert.ok(sliced.content.startsWith('Line 12:'))
      assert.ok(sliced.content.endsWith('Line 14: routine context filler'))
    } finally {
      await store.close()
    }
  })

  it('ranks by match + recency + usefulness and tracks touch / markRecalled events', async () => {
    let clock = 1_000_000
    const store = MemoryStore({ dbPath: ':memory:', now: () => clock })
    try {
      const oldUseful = await store.record({
        key: 'old-useful',
        kind: 'decision',
        content: 'Deployment checklist uses deploy.sh verification',
      })
      clock += 10 * 86_400_000 // +10 days
      await store.record({
        key: 'newer-untouched',
        kind: 'decision',
        content: 'Deployment checklist uses deploy.sh verification',
      })

      // Before touch, newer-untouched ranks first due to recency
      const beforeTouch = store.search('deploy.sh verification')
      assert.equal(beforeTouch[0].key, 'newer-untouched')

      // Touching old-useful resets its recency and increments useful_count
      clock += 1000
      const touched = await store.touch('old-useful', 'applied')
      assert.equal(touched.usefulCount, 1)
      assert.equal(touched.lastUsefulAt, clock)

      await store.markRecalled([oldUseful.id], {
        sessionId: 'sess-1',
        compactionEpoch: 2,
      })
      assert.equal(store.get('old-useful').recallCount, 1)

      const afterTouch = store.search('deploy.sh verification')
      assert.equal(afterTouch[0].key, 'old-useful')

      // Implicit mode weights pitfall/decision above raw episode
      await store.record({
        key: 'ep-1',
        kind: 'episode',
        content: 'Discussed rollback safety valve during session',
      })
      await store.record({
        key: 'pit-1',
        kind: 'pitfall',
        content: 'Never skip rollback safety valve before merge',
      })
      const implicitHits = store.search('rollback safety valve', {
        mode: 'implicit',
      })
      assert.equal(implicitHits[0].key, 'pit-1')
    } finally {
      await store.close()
    }
  })

  it('supports temporal navigation (--walk, --window, around) and live-window exclusion', async () => {
    const DAY = 86_400_000
    const HOUR = 3_600_000
    let clock = 1_700_000_000_000
    const store = MemoryStore({ dbPath: ':memory:', now: () => clock })

    try {
      await store.record({
        key: 'day1-prettier',
        kind: 'note',
        tags: ['prettier'],
        content: 'Prettier pin discussion on day one',
        sessionId: 'sess-1',
      })

      clock += 2 * HOUR
      await store.record({
        key: 'day1-unrelated',
        kind: 'note',
        tags: ['tests'],
        content: 'Test runner discussion on day one',
        sessionId: 'sess-1',
      })

      clock += 22 * HOUR // +1 day from start
      const compactTs = clock - 1000
      await store.record({
        key: '1138',
        kind: 'episode',
        tags: ['prettier'],
        content: 'Anchor memory 1138 on day two',
        sessionId: 'sess-1',
      })

      clock += 60_000
      await store.record({
        key: 'other-sess',
        kind: 'fact',
        tags: ['prettier'],
        content: 'Prettier note from sibling session',
        sessionId: 'sess-2',
      })

      // Walk -1d from key 1138 within 12h window filtered by tag prettier
      const walked = store.search('', {
        anchor: '1138',
        walk: '-1d',
        window: '12h',
        tags: ['prettier'],
      })
      assert.equal(walked.length, 1)
      assert.equal(walked[0].key, 'day1-prettier')

      // Walk -2 sequences from key 1138
      const seqWalk = store.search('', {
        anchor: '1138',
        walk: '-2',
        window: '0',
      })
      assert.equal(seqWalk.length, 1)
      assert.equal(seqWalk[0].key, 'day1-prettier')

      // Around by sequence neighborhood
      const neighbors = store.around('day1-unrelated', { prev: 1, next: 1 })
      assert.equal(neighbors.length, 3)
      assert.equal(neighbors[0].key, 'day1-prettier')
      assert.equal(neighbors[1].isAnchor, true)
      assert.equal(neighbors[2].key, '1138')

      // Live-window exclusion skips sess-1 entries >= compactTs, keeps pre-compact & sess-2
      const filtered = store.search('prettier', {
        excludeSessionSince: `sess-1:${compactTs}`,
      })
      const keys = filtered.map((m) => m.key)
      assert.ok(keys.includes('day1-prettier'))
      assert.ok(keys.includes('other-sess'))
      assert.ok(!keys.includes('1138'))
    } finally {
      await store.close()
    }
  })

  it('migrates legacy v1 memory.db schemas seamlessly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-mem-v1-'))
    const dbPath = path.join(tmp, 'memory.db')

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE memories (
        id TEXT PRIMARY KEY,
        mem_key TEXT UNIQUE,
        kind TEXT NOT NULL DEFAULT 'fact',
        context TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]',
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        confidence REAL NOT NULL DEFAULT 1.0,
        forgotten INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO memories (id, mem_key, kind, context, tags, content, source, confidence, forgotten, created_at, updated_at)
      VALUES ('legacy-1', 'k1', 'fact', '', '[]', 'Legacy row content', '', 1.0, 0, 1000, 1000);
    `)
    legacy.close()

    const store = MemoryStore({ dbPath, now: () => 2000 })
    try {
      const row = store.get('k1')
      assert.equal(row.id, 'legacy-1')
      assert.equal(row.seq, 1)
      assert.equal(row.usefulCount, 0)
      const touched = await store.touch('k1')
      assert.equal(touched.usefulCount, 1)
    } finally {
      await store.close()
    }
  })

  it('MemoryCli parses negative --walk args and handles search, get --lines --touch, around, export, and forget', async () => {
    const parsed = parseMemoryArgs([
      'search',
      'prettier',
      '--key',
      '1138',
      '--walk',
      '-1d',
      '--window',
      '12h',
      '--tags',
      'prettier',
      '--json',
    ])
    assert.equal(parsed.command, 'search')
    assert.equal(parsed.flags.walk, '-1d')
    assert.equal(parsed.flags.key, '1138')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-mem-cli-'))
    const home = path.join(tmp, 'Alpha')
    assert.equal(
      resolveMemoryDbPath({ env: { PAGE_AGENT_HOME: home } }),
      path.join(home, 'memory', 'memory.db'),
    )

    let clock = 1_700_000_000_000
    const out = []
    const err = []
    const cli = MemoryCli({
      env: { PAGE_AGENT_HOME: home },
      now: () => clock,
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    assert.equal(
      await cli.run([
        'record',
        'Line one\nCharles prefers vanilla JavaScript\nLine three',
        '--key',
        'lang.js',
        '--kind',
        'preference',
        '--tags',
        'js,style',
        '--json',
      ]),
      0,
    )
    const rec = JSON.parse(out[0])
    assert.equal(rec.key, 'lang.js')

    clock += 86_400_000
    out.length = 0
    assert.equal(
      await cli.run([
        'record',
        'Anchor milestone',
        '--key',
        '1138',
        '--kind',
        'episode',
        '--tags',
        'js',
      ]),
      0,
    )

    out.length = 0
    assert.equal(
      await cli.run([
        'search',
        '--key',
        '1138',
        '--walk',
        '-1d',
        '--window',
        '12h',
        '--tags',
        'js',
        '--json',
      ]),
      0,
    )
    const walkHits = JSON.parse(out[0])
    assert.equal(walkHits.length, 1)
    assert.equal(walkHits[0].key, 'lang.js')

    out.length = 0
    assert.equal(
      await cli.run(['get', 'lang.js', '--lines', '2..2', '--touch', '--json']),
      0,
    )
    const sliced = JSON.parse(out[0])
    assert.equal(sliced.content, 'Charles prefers vanilla JavaScript')
    assert.equal(sliced.usefulCount, 1)

    out.length = 0
    assert.equal(
      await cli.run(['around', '1138', '--prev', '1', '--next', '1', '--json']),
      0,
    )
    assert.equal(JSON.parse(out[0]).length, 2)

    out.length = 0
    assert.equal(await cli.run(['export']), 0)
    assert.ok(out[0].includes('# Agent Memory'))
    assert.ok(out[0].includes('vanilla JavaScript'))

    out.length = 0
    assert.equal(await cli.run(['forget', 'lang.js']), 0)
    assert.ok(out[0].includes('Forgot memory'))
    assert.deepEqual(err, [])
  })
})
