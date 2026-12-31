const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ConfigLoader } = require('../../src/config')
const { Cli } = require('../../src/cli')
const { ContextManager } = require('../../src/context')
const { GroupStore, syncAgentLinks } = require('../../src/groups')
const {
  resolveComputedContextFiles,
} = require('../../src/runtime/contextRoots')

describe('groups, logical shared resources, prompt injection, and 1-session rotation', () => {
  it('registers unique logical resources, composes multi-group settings/prompts, and symlinks resources + skills into agent home', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-groups-'))
    const homeDir = path.join(tmp, 'home')
    const obsidianDir = path.join(tmp, 'weird-machine-path', 'ObsidianVault')
    const projectDir = path.join(tmp, 'repos', 'alpha-proj')
    fs.mkdirSync(obsidianDir, { recursive: true })
    fs.mkdirSync(projectDir, { recursive: true })
    fs.writeFileSync(path.join(obsidianDir, 'note.md'), '# Vault Note\n')

    const loader = ConfigLoader({ homeDir })
    const store = loader.groupStore

    // 1. Register logical resource & reject reserved names
    assert.throws(() => store.setResource('AGENTS.md', obsidianDir), /reserved/)
    assert.throws(() => store.setResource('bad/name', obsidianDir), /Invalid/)
    store.setResource('obsidian', obsidianDir)

    // 2. Create two composable groups: a role group + a project group
    const roleGrp = store.saveGroup('senior-sde', {
      name: 'Senior SDE',
      prompts: ['SENIOR_SDE.md'],
      skills: ['memory'],
      resources: ['obsidian'],
      env: { ROLE: 'senior-sde' },
    })
    fs.writeFileSync(
      path.join(roleGrp.dir, 'SENIOR_SDE.md'),
      '# Senior SDE Brief\nWrite clean vanilla JS.\n',
    )

    const projGrp = store.saveGroup('project-alpha', {
      name: 'Project Alpha',
      cwd: projectDir,
      prompts: ['PROJECT.md'],
      skills: ['timer'],
      env: { PROJECT: 'alpha' },
    })
    fs.writeFileSync(
      path.join(projGrp.dir, 'PROJECT.md'),
      '# Project Alpha Brief\nTarget repo is alpha-proj.\n',
    )

    // 3. Create agent belonging to BOTH groups + its own AGENTS.md
    loader.agent.create('Aria', {
      groups: ['senior-sde', 'project-alpha'],
    })
    const { resolved, provenance } = loader.resolveAgentSettings('aria')
    assert.deepEqual(resolved.groups, ['senior-sde', 'project-alpha'])
    assert.equal(resolved.cwd, projectDir)
    assert.deepEqual(resolved.resources, ['obsidian'])
    assert.ok(resolved.skills.includes('memory'))
    assert.ok(resolved.skills.includes('timer'))
    assert.equal(resolved.env.ROLE, 'senior-sde')
    assert.equal(resolved.env.PROJECT, 'alpha')
    assert.equal(resolved.promptFiles.length, 2)
    assert.ok(provenance.cwd.some((p) => p.layer === 'group:project-alpha'))

    // 4. Sync symlinks into $AGENT_HOME and $AGENT_HOME/.agents/skills
    fs.mkdirSync(resolved.home, { recursive: true })
    fs.writeFileSync(
      path.join(resolved.home, 'AGENTS.md'),
      '# Aria Personal\nRemember Charles prefers concise replies.\n',
    )
    const synced = loader.syncAgentLinks('aria')
    assert.deepEqual(synced.resources, ['obsidian'])
    assert.ok(synced.skills.includes('memory'))
    assert.ok(synced.skills.includes('timer'))

    const linkedObsidian = path.join(resolved.home, 'obsidian')
    assert.equal(fs.lstatSync(linkedObsidian).isSymbolicLink(), true)
    assert.ok(fs.existsSync(path.join(linkedObsidian, 'note.md')))

    const linkedMemory = path.join(resolved.home, '.agents', 'skills', 'memory')
    assert.equal(fs.lstatSync(linkedMemory).isSymbolicLink(), true)
    assert.ok(fs.existsSync(path.join(linkedMemory, 'SKILL.md')))

    // 5. Option P1: resolveComputedContextFiles injects group prompts without overwriting $AGENT_HOME/AGENTS.md
    const computed = resolveComputedContextFiles({
      cwd: resolved.cwd,
      contextRoots: resolved.contextRoots,
      promptFiles: resolved.promptFiles,
      homeDir,
    })
    const contents = computed.map((f) => f.content).join('\n')
    assert.ok(contents.includes('Senior SDE Brief'))
    assert.ok(contents.includes('Project Alpha Brief'))
    assert.ok(contents.includes('Aria Personal'))

    // 6. Removing group membership cleanly unlinks stale resource & skill symlinks
    loader.mergeAgentSettings('aria', { groups: ['project-alpha'] })
    const resynced = loader.syncAgentLinks('aria')
    assert.deepEqual(resynced.resources, [])
    assert.equal(fs.existsSync(linkedObsidian), false)
    assert.equal(fs.existsSync(linkedMemory), false)
    assert.equal(
      fs.existsSync(path.join(resolved.home, '.agents', 'skills', 'timer')),
      true,
    )

    // 7. Never clobber a non-symlink real file in $AGENT_HOME
    fs.mkdirSync(path.join(resolved.home, 'obsidian'), { recursive: true })
    assert.throws(
      () =>
        syncAgentLinks({
          agentHome: resolved.home,
          resolvedResources: ['obsidian'],
          resourcesMap: { obsidian: obsidianDir },
        }),
      /real file or directory already exists/,
    )

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('supports CLI resources/groups commands, start with symlinked skills + promptFiles, and agents.<slug> reset rotation', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-groups-cli-'))
    const homeDir = path.join(tmp, 'home')
    const sharedDir = path.join(tmp, 'shared-docs')
    fs.mkdirSync(sharedDir, { recursive: true })

    const loader = ConfigLoader({ homeDir })
    const ctxMgr = ContextManager({ agentsRoot: loader.agentsRoot })
    let capturedStart = null
    const out = []

    const cli = Cli({
      configLoader: loader,
      contextManager: ctxMgr,
      startImpl: async (opts) => {
        capturedStart = opts
        return { code: 0, pid: 101 }
      },
      homeDir,
      stdout: (m) => out.push(m),
      stderr: (m) => out.push(`ERR:${m}`),
    })

    try {
      assert.equal(await cli.run(['resources', 'set', 'docs', sharedDir]), 0)
      assert.equal(await cli.run(['groups', 'add', 'Writers']), 0)
      assert.equal(
        await cli.run([
          'groups.writers',
          'set',
          'resources=[docs]',
          'skills=[memory]',
        ]),
        0,
      )
      assert.equal(await cli.run(['agents', 'add', 'Scribe']), 0)
      assert.equal(
        await cli.run(['agents.scribe', 'set', 'groups=[writers]']),
        0,
      )

      // Start injects symlinked skills & promptFiles
      assert.equal(await cli.run(['agents.scribe', 'start']), 0)
      assert.ok(capturedStart)
      const firstSessionFile = capturedStart.context.sessionFile
      assert.ok(fs.existsSync(firstSessionFile))
      assert.equal(
        fs.lstatSync(path.join(capturedStart.home, 'docs')).isSymbolicLink(),
        true,
      )
      assert.equal(
        fs
          .lstatSync(
            path.join(capturedStart.home, '.agents', 'skills', 'memory'),
          )
          .isSymbolicLink(),
        true,
      )

      // Rotate session (`reset`) creates a fresh .jsonl while preserving the old one
      assert.equal(await cli.run(['agents.scribe', 'reset']), 0)
      const activeAfter = ctxMgr.getActive('scribe')
      assert.notEqual(activeAfter.sessionFile, firstSessionFile)
      assert.equal(fs.existsSync(firstSessionFile), true)
      assert.equal(fs.existsSync(activeAfter.sessionFile), true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('renames group directories, updates name, migrates agent/profile/template refs, and guards collisions/global groups', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-group-rename-'))
    const homeDir = path.join(tmp, 'home')
    const vaultDir = path.join(tmp, 'vault')
    fs.mkdirSync(vaultDir, { recursive: true })
    try {
      const loader = ConfigLoader({ homeDir })
      loader.groupStore.setResource('vault', vaultDir)
      const g1 = loader.groupStore.saveGroup('Senior SDE', {
        name: 'Senior SDE',
        resources: ['vault'],
        prompts: ['AGENTS.md'],
      })
      fs.writeFileSync(path.join(g1.dir, 'AGENTS.md'), '# Senior SDE\n', 'utf8')
      loader.groupStore.saveGroup('Other Team', { name: 'Other Team' })

      // Global group outside active profile
      const globalGroupDir = path.join(
        homeDir,
        '.config',
        'page',
        'groups',
        'global-grp',
      )
      fs.mkdirSync(globalGroupDir, { recursive: true })
      fs.writeFileSync(
        path.join(globalGroupDir, 'group.yaml'),
        'name: Global Group\n',
        'utf8',
      )

      loader.agent.create('Alpha')
      loader.mergeAgentSettings('alpha', {
        groups: ['senior-sde', 'other-team'],
      })
      loader.mergeProfileSettings(loader.activeProfileName, {
        groups: ['senior-sde'],
      })

      const tplDir = path.join(loader.agentsRoot, '.page', 'templates')
      fs.mkdirSync(tplDir, { recursive: true })
      const tplFile = path.join(tplDir, 'dev.yaml')
      fs.writeFileSync(tplFile, 'groups:\n  - senior-sde\n', 'utf8')

      // Rename to new slug
      const res = loader.renameGroup('senior-sde', 'Principal Engineers')
      assert.equal(res.renamed, true)
      assert.equal(res.oldSlug, 'senior-sde')
      assert.equal(res.slug, 'principal-engineers')
      assert.equal(res.data.name, 'Principal Engineers')
      assert.equal(fs.existsSync(g1.dir), false)
      assert.equal(fs.existsSync(path.join(res.dir, 'AGENTS.md')), true)
      assert.deepEqual(res.updatedAgents, ['alpha'])
      assert.equal(res.updatedProfile, true)
      assert.deepEqual(res.updatedTemplates, [tplFile])

      assert.deepEqual(loader.agent.load('alpha').groups, [
        'principal-engineers',
        'other-team',
      ])
      assert.deepEqual(
        loader.loadProfileSettings(loader.activeProfileName).data.groups,
        ['principal-engineers'],
      )
      assert.match(fs.readFileSync(tplFile, 'utf8'), /principal-engineers/)
      assert.equal(
        fs
          .lstatSync(path.join(loader.agentsRoot, 'alpha', 'vault'))
          .isSymbolicLink(),
        true,
      )

      // Same-slug casing update does not error or move directory
      const sameSlug = loader.renameGroup(
        'principal-engineers',
        'PRINCIPAL Engineers',
      )
      assert.equal(sameSlug.renamed, false)
      assert.equal(sameSlug.slug, 'principal-engineers')
      assert.equal(sameSlug.data.name, 'PRINCIPAL Engineers')

      // Collision rejected
      assert.throws(
        () => loader.renameGroup('principal-engineers', 'Other Team'),
        /already exists/,
      )

      // Global group rename rejected from profile
      assert.throws(
        () => loader.renameGroup('global-grp', 'Renamed Global'),
        /defined outside the active profile/,
      )

      // CLI rename + set name=
      const out = []
      const cli = Cli({
        homeDir,
        stdout: (s) => out.push(s),
        stderr: () => {},
      })
      assert.equal(
        await cli.run([
          'groups.principal-engineers',
          'rename',
          'Distinguished Eng',
          '--json',
        ]),
        0,
      )
      const cliRes = JSON.parse(out.join('\n'))
      assert.equal(cliRes.slug, 'distinguished-eng')
      assert.equal(cliRes.data.name, 'Distinguished Eng')
      assert.deepEqual(loader.agent.load('alpha').groups, [
        'distinguished-eng',
        'other-team',
      ])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
