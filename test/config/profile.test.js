const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { ProfileManager } = require('../../src/config/profile')

describe('ProfileManager', () => {
  it('resolves active profile with correct precedence (flag > env > config > default)', () => {
    let mockFiles = {
      '/mock/home/.config/page/config.json': JSON.stringify({
        activeProfile: 'work',
      }),
      '/mock/home/.config/page/profiles.json': JSON.stringify({
        work: { path: '/mock/work/agents' },
        personal: { path: '/mock/home/agents' },
      }),
    }

    const mockFs = {
      existsSync: (p) => Boolean(mockFiles[p]),
      readFileSync: (p) => mockFiles[p] || '',
      writeFileSync: (p, data) => {
        mockFiles[p] = data
      },
      mkdirSync: () => {},
    }

    const mgr = ProfileManager({ fs: mockFs, homeDir: '/mock/home' })

    assert.equal(mgr.resolveActiveProfileName({}), 'work')
    assert.equal(
      mgr.resolveActiveProfileName({}, { PAGE_PROFILE: 'personal' }),
      'personal',
    )
    assert.equal(
      mgr.resolveActiveProfileName(
        { profile: 'work' },
        { PAGE_PROFILE: 'personal' },
      ),
      'work',
    )
  })

  it('addProfile initializes clean .page and .agents/skills structure and registers profile', () => {
    let createdDirs = []
    let createdFiles = {}

    const mockFs = {
      existsSync: (p) => Boolean(createdFiles[p]),
      readFileSync: (p) => createdFiles[p] || '',
      writeFileSync: (p, data) => {
        createdFiles[p] = data
      },
      mkdirSync: (p) => {
        createdDirs.push(p)
      },
    }

    const mgr = ProfileManager({ fs: mockFs, homeDir: '/mock/home' })
    const profile = mgr.addProfile('personal', '/mock/home/agents')

    assert.equal(profile.name, 'personal')
    assert.equal(profile.path, '/mock/home/agents')
    assert.ok(createdFiles['/mock/home/agents/.page/profile.json'])
    assert.ok(createdFiles['/mock/home/agents/.page/profile.env'])
    assert.ok(createdDirs.includes('/mock/home/agents/.page/templates'))
    assert.ok(createdDirs.includes('/mock/home/agents/.page/agents'))
    assert.ok(createdDirs.includes('/mock/home/agents/.agents/skills'))
    assert.ok(createdFiles['/mock/home/.config/page/profiles.json'])

    const list = mgr.listProfiles()
    assert.equal(list.length, 1)
    assert.equal(list[0].name, 'personal')
  })

  it('getProfile ensures structure exists on disk even if previously missing', () => {
    let createdFiles = {}
    let mockProfiles = {
      default: { path: '/mock/home/agents' },
    }

    const mockFs = {
      existsSync: (p) =>
        p.includes('profiles.json') ? true : Boolean(createdFiles[p]),
      readFileSync: (p) =>
        p.includes('profiles.json')
          ? JSON.stringify(mockProfiles)
          : createdFiles[p] || '',
      writeFileSync: (p, data) => {
        createdFiles[p] = data
      },
      mkdirSync: () => {},
    }

    const mgr = ProfileManager({ fs: mockFs, homeDir: '/mock/home' })
    const profile = mgr.getProfile('default')

    assert.equal(profile.name, 'default')
    assert.ok(createdFiles['/mock/home/agents/.page/profile.json'])
  })

  it('useProfile sets active profile', () => {
    let createdFiles = {
      '/mock/home/.config/page/profiles.json': JSON.stringify({
        work: { path: '/mock/work/agents' },
        personal: { path: '/mock/home/agents' },
      }),
    }

    const mockFs = {
      existsSync: (p) => Boolean(createdFiles[p]),
      readFileSync: (p) => createdFiles[p] || '',
      writeFileSync: (p, data) => {
        createdFiles[p] = data
      },
      mkdirSync: () => {},
    }

    const mgr = ProfileManager({ fs: mockFs, homeDir: '/mock/home' })
    mgr.useProfile('work')

    const config = JSON.parse(
      createdFiles['/mock/home/.config/page/config.json'],
    )
    assert.equal(config.activeProfile, 'work')
  })
})

describe('Bundled coordinate skill self-containment (#865 / #871)', () => {
  const skillDir = path.resolve(__dirname, '../../skills/coordinate')

  const relativeLinksOf = () => {
    const body = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8')
    return [...body.matchAll(/\]\(([^)\s]+)\)/g)]
      .map((m) => m[1])
      .filter((l) => !/^(https?:|mailto:|#)/.test(l))
  }

  it('resolves every relative link in SKILL.md and leaks no machine-specific /home/ path', () => {
    const relative = relativeLinksOf()
    assert.equal(
      relative.length,
      3,
      `expected 3 relative links, found ${relative.length}`,
    )

    const dead = relative
      .map((l) => l.split('#')[0])
      .filter((p) => p && !fs.existsSync(path.resolve(skillDir, p)))
    assert.deepEqual(dead, [], 'SKILL.md links that resolve to nothing')

    for (const f of ['coordination-best-practices-3.md', 'protocol.md']) {
      const p = path.join(skillDir, 'references', f)
      assert.ok(fs.existsSync(p), `references/${f} missing`)
      assert.ok(fs.statSync(p).size > 1000, `references/${f} empty`)
    }

    const body = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8')
    assert.deepEqual(
      body.split('\n').filter((l) => l.includes('/home/')),
      [],
      'SKILL.md hardcodes a machine-specific path',
    )
  })

  it('standalone coord.js exits cleanly on help and propagates exit 1 on unknown verb (#816)', () => {
    const coordJs = path.join(skillDir, 'scripts', 'coord.js')
    const ok = spawnSync(process.execPath, [coordJs, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(ok.status, 0)
    assert.match(ok.stdout, /Usage: coord <verb>/)

    const bad = spawnSync(process.execPath, [coordJs, 'frobnicate'], {
      encoding: 'utf8',
    })
    assert.equal(bad.status, 1)
  })
})
