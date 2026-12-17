const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ConfigLoader } = require('../../src/config')
const { handleSkillsCommand } = require('../../src/cli/skills')
const { Cli } = require('../../src/cli')

describe('Phase 3 Step 1: page skills & core decoupling', () => {
  it('installs, lists, and removes bundled skills via symlinks for profile, global (-g), and --agent', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-skills-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })
    const out = []
    const err = []

    const runSkills = (argv) => {
      const { parseArgs } = require('../../src/cli/parseArgs')
      const { positionals, flags } = parseArgs(argv)
      return handleSkillsCommand({
        positionals,
        flags,
        loader,
        homeDir,
        stdout: (m) => out.push(m),
        stderr: (m) => err.push(m),
      })
    }

    // 1. Install all bundled skills globally (-g --all)
    assert.equal(runSkills(['skills', 'install', '--all', '-g']), 0)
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

    // 2. Install into agent-local home (--agent Alpha)
    assert.equal(
      runSkills(['skills', 'install', 'coordinate', '--agent', 'Alpha']),
      0,
    )
    const agentLink = path.join(
      loader.agentsRoot,
      'Alpha',
      '.agents',
      'skills',
      'coordinate',
    )
    assert.ok(fs.lstatSync(agentLink).isSymbolicLink())

    // 3. List --json
    out.length = 0
    assert.equal(runSkills(['skills', 'list', '--agent', 'Alpha', '--json']), 0)
    const listed = JSON.parse(out[0])
    assert.ok(listed.bundled.some((s) => s.name === 'coordinate'))
    assert.ok(listed.bundled.some((s) => s.name === 'email'))
    assert.ok(listed.bundled.some((s) => s.name === 'events'))
    assert.ok(listed.bundled.some((s) => s.name === 'timer'))
    assert.ok(listed.bundled.some((s) => s.name === 'memory'))
    assert.ok(listed.installed.global.some((s) => s.name === 'coordinate'))
    assert.ok(
      listed.installed['agent:Alpha'].some((s) => s.name === 'coordinate'),
    )

    // 4. Refuse removing non-symlink directory without --force
    const manualDir = path.join(
      loader.agentsRoot,
      '.agents',
      'skills',
      'custom-local',
    )
    fs.mkdirSync(manualDir, { recursive: true })
    assert.equal(runSkills(['skills', 'remove', 'custom-local']), 1)
    assert.ok(err.pop().includes('not a symlink'))

    // 5. Remove symlink cleanly
    assert.equal(runSkills(['skills', 'remove', 'coordinate', '-g']), 0)
    assert.equal(fs.existsSync(globalLink), false)
    assert.deepEqual(err, [])
  })

  it('no longer exposes coord, projects, or loop in page CLI', async () => {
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
    ]) {
      out.length = 0
      const code = await cli.run(legacy)
      assert.equal(code, 1)
      assert.ok(out[0].includes('Usage: page <command>'))
    }
  })
})
