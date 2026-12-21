const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ConfigLoader } = require('../../src/config')
const { Cli } = require('../../src/cli')

describe('Phase 3 Step 1: skills & agents.<slug>.skills + core decoupling', () => {
  it('installs, reviews, lists, and removes skills across global, profile, and agent scopes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-skills-'))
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

    assert.equal(await cli.run(['agents', 'add', 'Alpha']), 0)

    // 1. Install all bundled skills globally (skills add --all -g)
    assert.equal(await cli.run(['skills', 'add', '--all', '-g']), 0)
    for (const skillName of [
      'coordinate',
      'email',
      'events',
      'memory',
      'timer',
    ]) {
      const globalLink = path.join(homeDir, '.agents', 'skills', skillName)
      assert.ok(fs.lstatSync(globalLink).isSymbolicLink())
      assert.equal(
        fs.realpathSync(globalLink),
        path.resolve(__dirname, `../../skills/${skillName}`),
      )
    }
    const globalLink = path.join(homeDir, '.agents', 'skills', 'coordinate')

    // 2. Install into profile via skills.<slug> install and review via skills.<slug> get
    assert.equal(await cli.run(['skills.memory', 'install']), 0)
    out.length = 0
    assert.equal(await cli.run(['skills.memory', 'get', '--json']), 0)
    const review = JSON.parse(out[0])
    assert.equal(review.name, 'memory')
    assert.equal(review.installed.profile, true)
    assert.ok(review.body.length > 0)

    // 3. Attach skill to agent (config + symlink)
    assert.equal(
      await cli.run(['agents.alpha.skills', 'add', 'coordinate', '--symlink']),
      0,
    )
    assert.equal(await cli.run(['agents.alpha.skills', 'add', 'email']), 0)
    const agentLink = path.join(
      loader.agentsRoot,
      'alpha',
      '.agents',
      'skills',
      'coordinate',
    )
    assert.ok(fs.lstatSync(agentLink).isSymbolicLink())

    out.length = 0
    assert.equal(await cli.run(['agents.alpha.skills', 'list', '--json']), 0)
    const agentSkills = JSON.parse(out[0])
    assert.ok(agentSkills.config.includes('email'))
    assert.ok(agentSkills.symlinks.some((s) => s.name === 'coordinate'))

    // 4. skills list --json
    out.length = 0
    assert.equal(await cli.run(['skills', 'list', '--json']), 0)
    const listed = JSON.parse(out[0])
    assert.ok(listed.bundled.some((s) => s.name === 'coordinate'))
    assert.ok(listed.installed.global.some((s) => s.name === 'coordinate'))
    assert.ok(listed.installed.profile.some((s) => s.name === 'memory'))

    // 5. Refuse removing non-symlink directory without --force
    const manualDir = path.join(
      loader.agentsRoot,
      '.agents',
      'skills',
      'custom-local',
    )
    fs.mkdirSync(manualDir, { recursive: true })
    assert.equal(await cli.run(['skills.custom-local', 'remove']), 1)
    assert.ok(err.pop().includes('not a symlink'))

    // 6. Remove symlink cleanly
    assert.equal(await cli.run(['skills.coordinate', 'remove', '-g']), 0)
    assert.equal(fs.existsSync(globalLink), false)
    assert.deepEqual(err, [])
  })

  it('no longer exposes coord, projects, loop, or legacy top-level shortcuts in page CLI', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-decouple-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })
    const out = []
    const cli = Cli({
      configLoader: loader,
      stdout: (m) => out.push(m),
      stderr: () => {},
    })

    for (const legacy of [
      ['coord', 'board'],
      ['projects', 'list'],
      ['loop', 'gh', 'Alpha', 'Sullux/pi-agents'],
      ['status'],
    ]) {
      out.length = 0
      const code = await cli.run(legacy)
      assert.equal(code, 1)
      assert.ok(out[0].includes('Usage: page <noun-path> <verb>'))
    }
  })
})
