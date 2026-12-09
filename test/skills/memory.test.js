const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MemoryStore } = require('../../skills/memory/lib/store')
const {
  MemoryCli,
  resolveMemoryDbPath,
} = require('../../skills/memory/lib/cli')

describe('Phase 3 Step 3: skills/memory (event-sourced SQLite + FTS5)', () => {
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
      // Upsert by key replaces active content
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

      const ctxHits = store.search('deploy', {
        context: 'GitHub: Sullux/pitcairn-portal',
      })
      assert.equal(ctxHits.length, 1)
      assert.equal(ctxHits[0].id, 'm-deploy')

      // Punctuation query falls back gracefully without throwing FTS syntax error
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

  it('MemoryCli resolves PAGE_AGENT_HOME and handles record, search, export, and forget', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-mem-cli-'))
    const home = path.join(tmp, 'Alpha')
    assert.equal(
      resolveMemoryDbPath({ env: { PAGE_AGENT_HOME: home } }),
      path.join(home, 'memory', 'memory.db'),
    )

    const out = []
    const err = []
    const cli = MemoryCli({
      env: { PAGE_AGENT_HOME: home },
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    assert.equal(
      await cli.run([
        'record',
        'Charles prefers vanilla JavaScript without TypeScript',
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

    out.length = 0
    assert.equal(await cli.run(['search', 'vanilla', '--json']), 0)
    assert.equal(JSON.parse(out[0]).length, 1)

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
