const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  resolveComputedContextFiles,
} = require('../../src/runtime/contextRoots')

describe('contextRoots (multi-root AGENTS.md walk & computed prompt)', () => {
  it('walks agentDir, contextRoots, and cwd for AGENTS.md and .agents/AGENTS.md, skipping CLAUDE.md and deduping symlinks', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-ctxroots-'))
    const realTmp = fs.realpathSync(tmp)
    const homeDir = path.join(realTmp, 'home')
    const dotAgents = path.join(homeDir, '.agents')
    const piAgentDir = path.join(homeDir, '.pi', 'agent')
    const agentHome = path.join(homeDir, 'agents', 'Alpha')
    const repoDir = path.join(realTmp, 'work', 'repo')

    fs.mkdirSync(dotAgents, { recursive: true })
    fs.mkdirSync(piAgentDir, { recursive: true })
    fs.mkdirSync(path.join(agentHome, '.agents'), { recursive: true })
    fs.mkdirSync(path.join(repoDir, '.agents'), { recursive: true })

    // Global ~/.agents/AGENTS.md symlinked into ~/.pi/agent/AGENTS.md
    const globalAgents = path.join(dotAgents, 'AGENTS.md')
    fs.writeFileSync(globalAgents, 'global-rule')
    fs.symlinkSync(globalAgents, path.join(piAgentDir, 'AGENTS.md'))

    // Branded CLAUDE.md must be ignored
    fs.writeFileSync(path.join(repoDir, 'CLAUDE.md'), 'should-not-load')

    // Agent home uses AGENTS.override.md over AGENTS.md, plus .agents/AGENTS.md
    fs.writeFileSync(path.join(agentHome, 'AGENTS.md'), 'agent-base')
    fs.writeFileSync(
      path.join(agentHome, 'AGENTS.override.md'),
      'agent-override',
    )
    fs.writeFileSync(
      path.join(agentHome, '.agents', 'AGENTS.md'),
      'agent-dot-agents',
    )

    // Repo cwd files
    fs.writeFileSync(path.join(repoDir, 'AGENTS.md'), 'repo-root')
    fs.writeFileSync(
      path.join(repoDir, '.agents', 'AGENTS.md'),
      'repo-dot-agents',
    )

    const files = resolveComputedContextFiles({
      cwd: repoDir,
      agentDir: piAgentDir,
      contextRoots: [agentHome],
      instructions: ['Role: collaborate carefully'],
      homeDir,
    })

    const contents = files.map((f) => f.content)
    // Global file appears exactly once despite existing in both piAgentDir symlink and homeDir/.agents
    assert.equal(contents.filter((c) => c === 'global-rule').length, 1)
    assert.ok(!contents.includes('should-not-load'))
    assert.ok(!contents.includes('agent-base'))
    assert.ok(contents.includes('agent-override'))
    assert.ok(contents.includes('agent-dot-agents'))
    assert.ok(contents.includes('Role: collaborate carefully'))
    assert.ok(contents.includes('repo-root'))
    assert.ok(contents.includes('repo-dot-agents'))

    // Ordering: global -> agent home -> template instructions -> cwd
    assert.ok(
      contents.indexOf('global-rule') < contents.indexOf('agent-override'),
    )
    assert.ok(
      contents.indexOf('agent-override') <
        contents.indexOf('Role: collaborate carefully'),
    )
    assert.ok(
      contents.indexOf('Role: collaborate carefully') <
        contents.indexOf('repo-root'),
    )
  })
})
