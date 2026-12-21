const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Cli } = require('../../src/cli')
const { ConfigLoader } = require('../../src/config')
const { parseInlineYaml } = require('../../src/config/yamlPatch')
const { toSlug, assertNoSlugConflict } = require('../../src/slug')

describe('Slug rules, collision detection, inline YAML set/unset, and templates', () => {
  it('normalizes slugs to lowercase hyphenated strings and rejects collisions', () => {
    assert.equal(toSlug('Alpha PM'), 'alpha-pm')
    assert.equal(
      toSlug('Email: charles@sullux.com'),
      'email-charles-sullux-com',
    )
    assert.equal(
      toSlug('  GitHub: Sullux/pi-agents  '),
      'github-sullux-pi-agents',
    )

    assert.throws(
      () =>
        assertNoSlugConflict(
          [{ slug: 'alpha-pm', name: 'Alpha PM' }],
          'alpha.pm',
          {
            kind: 'agent',
          },
        ),
      /conflicts with existing agent "Alpha PM" \(slug "alpha-pm"\)/,
    )
  })

  it('parses flow YAML, unbraced comma-separated YAML, and key:value/key=value tokens', () => {
    assert.deepEqual(
      parseInlineYaml([
        '{ thinking: high, compaction: { thresholdTokens: 200000 } }',
      ]),
      { thinking: 'high', compaction: { thresholdTokens: 200000 } },
    )
    assert.deepEqual(
      parseInlineYaml(['thinking: high, maxContextTokens: 300000']),
      { thinking: 'high', maxContextTokens: 300000 },
    )
    assert.deepEqual(
      parseInlineYaml([
        'thinking:high',
        'model=anthropic:claude-3-5-sonnet-latest',
        'skills=[memory,email]',
      ]),
      {
        thinking: 'high',
        model: 'anthropic:claude-3-5-sonnet-latest',
        skills: ['memory', 'email'],
      },
    )
  })

  it('enforces slug collisions across profiles, agents, and contexts and supports set/unset/remove', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-slug-cli-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })
    const out = []
    const err = []

    const cli = Cli({
      configLoader: loader,
      homeDir,
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    // Profiles slug + collision + set/unset
    assert.equal(
      await cli.run(['profiles', 'add', 'Work Team', path.join(tmp, 'work')]),
      0,
    )
    assert.equal(
      await cli.run(['profiles', 'add', 'work.team', path.join(tmp, 'work2')]),
      1,
    )
    assert.ok(err.pop().includes('conflicts with existing profile'))

    assert.equal(
      await cli.run([
        'profiles.work-team',
        'set',
        'thinking: high, defaultModel: openai/gpt-5',
      ]),
      0,
    )
    out.length = 0
    assert.equal(await cli.run(['profiles.work-team', 'get', '--json']), 0)
    assert.equal(JSON.parse(out[0]).settings.model, 'openai/gpt-5')
    assert.equal(await cli.run(['profiles.work-team', 'unset', 'model']), 0)

    // Agents slug + collision + set/unset + env + remove
    assert.equal(await cli.run(['agents', 'add', 'Alpha PM']), 0)
    assert.equal(await cli.run(['agents', 'add', 'alpha.pm']), 1)
    assert.ok(err.pop().includes('conflicts with existing agent'))

    assert.equal(
      await cli.run([
        'agents.alpha-pm',
        'set',
        'thinking:high',
        'skills=[memory,email]',
      ]),
      0,
    )
    assert.equal(
      await cli.run(['agents.alpha-pm.env', 'set', 'API_MODE: strict']),
      0,
    )
    out.length = 0
    assert.equal(await cli.run(['agents.alpha-pm.env', 'get', '--json']), 0)
    assert.equal(JSON.parse(out[0]).API_MODE, 'strict')

    assert.equal(await cli.run(['agents.alpha-pm.env', 'unset', 'API_MODE']), 0)

    // Contexts collision + remove --purge
    assert.equal(
      await cli.run([
        'agents.alpha-pm.contexts',
        'add',
        'Email: charles@sullux.com',
        '--cwd',
        tmp,
      ]),
      0,
    )
    assert.equal(
      await cli.run([
        'agents.alpha-pm.contexts',
        'add',
        'email charles sullux com',
        '--cwd',
        tmp,
      ]),
      1,
    )
    assert.ok(err.pop().includes('conflicts with existing context'))

    assert.equal(
      await cli.run([
        'agents.alpha-pm.contexts.email-charles-sullux-com',
        'remove',
        '--purge',
      ]),
      0,
    )
    assert.equal(await cli.run(['agents.alpha-pm', 'remove', '--purge']), 0)
    assert.equal(loader.agent.load('alpha-pm'), undefined)

    // Templates list & get
    out.length = 0
    assert.equal(await cli.run(['templates', 'list', '--json']), 0)
    const tList = JSON.parse(out[0])
    assert.ok(tList.templates.some((t) => t.slug === 'base'))
    out.length = 0
    assert.equal(
      await cli.run(['templates.gh-collaborator', 'get', '--json']),
      0,
    )
    assert.equal(JSON.parse(out[0]).slug, 'gh-collaborator')
    assert.deepEqual(err, [])
  })
})
