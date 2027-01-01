const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ContextManager } = require('../../src/context')

describe('ContextManager', () => {
  const makeTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'page-ctx-'))

  it('creates named contexts with v3 session headers and lists them', () => {
    const root = makeTmp()
    let seq = 0
    const mgr = ContextManager({
      agentsRoot: root,
      uuid: () => `uuid-${++seq}`,
      now: () => 1700000000000 + seq,
    })

    assert.deepEqual(mgr.list('Alpha'), {
      active: null,
      activeTitle: null,
      contexts: [],
    })

    const first = mgr.create('Alpha', 'GitHub: Sullux/pitcairn-portal', {
      cwd: '/tmp/alpha/pp',
    })
    assert.equal(first.ok, true)
    assert.equal(first.active, true)
    assert.equal(first.context.sessionId, 'uuid-1')
    assert.ok(fs.existsSync(first.context.sessionFile))
    const header = JSON.parse(
      fs.readFileSync(first.context.sessionFile, 'utf8').trim(),
    )
    assert.equal(header.type, 'session')
    assert.equal(header.version, 3)
    assert.equal(header.id, 'uuid-1')
    assert.equal(header.cwd, '/tmp/alpha/pp')

    const second = mgr.create('Alpha', 'Email: sullux@gmail.com', {
      cwd: '/tmp/alpha/email',
    })
    assert.equal(second.ok, true)
    assert.equal(second.active, false)

    const listed = mgr.list('Alpha')
    assert.equal(listed.active, 'github-sullux-pitcairn-portal')
    assert.equal(listed.activeTitle, 'GitHub: Sullux/pitcairn-portal')
    assert.equal(listed.contexts.length, 2)
  })

  it('rejects duplicate, slug-colliding, or empty names and supports ensure, use, and rename', () => {
    const root = makeTmp()
    const mgr = ContextManager({ agentsRoot: root, uuid: () => 'id-1' })

    assert.equal(mgr.create('Alpha', '  ').ok, false)

    const e1 = mgr.ensure('Alpha', 'GitHub: Sullux/pi-agents', {
      cwd: '/tmp/a',
    })
    assert.equal(e1.created, true)
    assert.equal(e1.context.slug, 'github-sullux-pi-agents')
    const e2 = mgr.ensure('Alpha', 'GitHub: Sullux/pi-agents', {
      cwd: '/tmp/a',
    })
    assert.equal(e2.created, false)
    assert.equal(mgr.create('Alpha', 'GitHub: Sullux/pi-agents').ok, false)
    const collision = mgr.create('Alpha', 'github.sullux.pi.agents')
    assert.equal(collision.ok, false)
    assert.ok(collision.error.includes('conflicts with existing context'))

    const renamed = mgr.rename(
      'Alpha',
      'github-sullux-pi-agents',
      'GitHub: Sullux/page',
    )
    assert.equal(renamed.ok, true)
    assert.equal(mgr.getActive('Alpha').slug, 'github-sullux-page')
    assert.equal(mgr.getActive('Alpha').name, 'GitHub: Sullux/page')
    assert.equal(mgr.use('Alpha', 'missing').ok, false)

    // Default workspace directory is created automatically when cwd is omitted
    const tg = mgr.create('Alpha', 'Telegram')
    assert.equal(tg.ok, true)
    assert.equal(tg.context.cwd, path.join(root, 'Alpha', 'workspace'))
    assert.ok(fs.existsSync(tg.context.cwd))
  })
})
