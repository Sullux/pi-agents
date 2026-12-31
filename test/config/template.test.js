const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ConfigLoader } = require('../../src/config')
const { loadTemplateChain } = require('../../src/config/template')

describe('Phase 2 YAML template cascade, inheritance, symlinks, and mutation', () => {
  it('resolves template extends chains, additive lists, !exclusions, and rejects cycles', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-tpl-'))
    fs.writeFileSync(
      path.join(tmp, 'parent.yaml'),
      [
        'model: anthropic/claude-sonnet-4',
        'skills:',
        '  - coordinate',
        '  - memory',
        'compaction:',
        '  thresholdTokens: 225000',
        '  preserve:',
        '    - parent rule',
      ].join('\n'),
    )
    fs.writeFileSync(
      path.join(tmp, 'child.yaml'),
      [
        'extends: parent',
        'thinking: high',
        'skills:',
        '  - "!memory"',
        '  - timers',
        'compaction:',
        '  maxContextTokens: 512000',
        '  thresholdPercent: 50',
        '  preserve:',
        '    - child rule',
      ].join('\n'),
    )

    const chain = loadTemplateChain({
      homeDir: tmp,
      templateRef: 'child',
      searchDirs: [tmp],
    })
    assert.deepEqual(
      chain.map((c) => c.name),
      ['parent', 'child'],
    )

    fs.writeFileSync(path.join(tmp, 'a.yaml'), 'extends: b\n')
    fs.writeFileSync(path.join(tmp, 'b.yaml'), 'extends: a\n')
    assert.throws(
      () =>
        loadTemplateChain({
          homeDir: tmp,
          templateRef: 'a',
          searchDirs: [tmp],
        }),
      /Cycle detected/,
    )
  })

  it('resolves outer-to-inner cascade with symlink provenance and explicit compaction mode', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cascade-'))
    const homeDir = path.join(tmp, 'home')
    const vaultDir = path.join(tmp, 'vault')
    const profileDir = path.join(homeDir, 'agents')
    fs.mkdirSync(path.join(profileDir, '.page', 'templates'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(profileDir, '.page', 'agents'), { recursive: true })
    fs.mkdirSync(vaultDir, { recursive: true })

    // Symlinked agent YAML stored in vault
    const realYaml = path.join(vaultDir, 'Alpha.yaml')
    fs.writeFileSync(
      realYaml,
      [
        'template: gh-collaborator',
        'thinking: high',
        'skills:',
        '  - "!coordinate"',
        '  - custom-skill',
        'compaction:',
        '  maxContextTokens: 512000',
        '  thresholdPercent: 50',
        'env:',
        '  ROLE: reviewer',
      ].join('\n'),
    )
    fs.symlinkSync(
      realYaml,
      path.join(profileDir, '.page', 'agents', 'Alpha.yaml'),
    )

    fs.writeFileSync(
      path.join(profileDir, '.page', 'profile.yaml'),
      ['model: openai/gpt-5', 'env:', '  PROFILE_KEY: p1'].join('\n'),
    )

    const loader = ConfigLoader({ homeDir })
    const { resolved, provenance, templateChain } = loader.resolveAgentSettings(
      'Alpha',
      { model: 'anthropic/claude-opus-4' },
    )

    assert.deepEqual(
      templateChain.map((t) => t.name),
      ['base', 'unattended', 'gh-collaborator'],
    )
    assert.equal(resolved.model, 'anthropic/claude-opus-4')
    assert.equal(resolved.thinking, 'high')
    assert.equal(resolved.home, path.join(profileDir, 'Alpha'))
    assert.deepEqual(resolved.skills, ['page', 'custom-skill'])
    assert.equal(resolved.compaction.maxContextTokens, 512000)
    assert.equal(resolved.compaction.thresholdPercent, 50)
    assert.equal(resolved.compaction.explicitMode, 'percent')
    assert.equal(resolved.env.PROFILE_KEY, 'p1')
    assert.equal(resolved.env.ROLE, 'reviewer')
    assert.ok(resolved.contextRoots.includes(resolved.home))

    const agentStep = provenance.thinking.find((s) => s.layer === 'agent')
    assert.ok(agentStep.source.includes('->'))
    assert.ok(agentStep.source.includes(realYaml))
    assert.equal(provenance.model.at(-1).layer, 'cli')
  })

  it('mutates agent YAML via setAgentSetting for scalars, lists, and env keys', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-set-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })

    loader.setAgentSetting('Beta', 'template', 'gh-collaborator')
    loader.setAgentSetting('Beta', 'thinking', 'medium')
    loader.setAgentSetting('Beta', 'compaction.thresholdTokens', '180000')
    loader.setAgentSetting('Beta', 'skills', '+extra')
    loader.setAgentSetting('Beta', 'skills', '!coordinate')
    loader.setAgentSetting('Beta', 'env.API_MODE', 'strict')

    const { resolved } = loader.resolveAgentSettings('Beta')
    assert.equal(resolved.template, 'gh-collaborator')
    assert.equal(resolved.thinking, 'medium')
    assert.equal(resolved.compaction.thresholdTokens, 180000)
    assert.equal(resolved.compaction.explicitMode, 'tokens')
    assert.deepEqual(resolved.skills, ['page', 'extra'])
    assert.equal(resolved.env.API_MODE, 'strict')
  })

  it('resolves built-in and local skills and extensions by precedence', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-res-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })
    const agentHome = path.join(loader.agentsRoot, 'Alpha')

    const coordSkill = loader.resolveSkillPath('coordinate', agentHome)
    assert.ok(
      coordSkill && coordSkill.endsWith(path.join('skills', 'coordinate')),
    )

    const compactExt = loader.resolveExtensionPath('auto-compact.ts', agentHome)
    assert.ok(compactExt && compactExt.endsWith('auto-compact.ts'))
  })
})
