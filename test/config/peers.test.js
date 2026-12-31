const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ConfigLoader } = require('../../src/config')
const {
  canInteract,
  filterDiscoverableAgents,
} = require('../../src/config/peers')

describe('Agent identity, default page skill, and peer discovery/authorization', () => {
  it('enforces discoverable and peers rules across wildcard, groups, none, explicit, and negation', () => {
    const agents = [
      { slug: 'alpha', discoverable: true, groups: ['core'] },
      { slug: 'coder', discoverable: true, groups: ['core', 'eng'] },
      { slug: 'finops-a', discoverable: false, groups: ['finops'] },
      { slug: 'finops-b', discoverable: false, groups: ['finops'] },
      { slug: 'triage', discoverable: false, groups: [] },
    ]

    // Default (peers unset): sees all discoverable agents except self
    const defaultAlpha = filterDiscoverableAgents({
      caller: { slug: 'alpha', groups: ['core'], peers: [] },
      agents,
    })
    assert.deepEqual(
      defaultAlpha.map((a) => a.slug),
      ['coder'],
    )

    // Private group (discoverable: false, peers: [groups]): members see each other, hidden from outsiders
    const finopsPeers = filterDiscoverableAgents({
      caller: { slug: 'finops-a', groups: ['finops'], peers: ['groups'] },
      agents,
    })
    assert.deepEqual(
      finopsPeers.map((a) => a.slug),
      ['finops-b'],
    )

    // Explicit peer allow reaches non-discoverable agent
    const coordinatorPeers = filterDiscoverableAgents({
      caller: {
        slug: 'alpha',
        groups: ['core'],
        peers: ['*', 'finops-a'],
      },
      agents,
    })
    assert.deepEqual(
      coordinatorPeers.map((a) => a.slug),
      ['coder', 'finops-a'],
    )

    // 'none' clears earlier inherited rules; later explicit slug adds only that peer
    assert.equal(
      canInteract({
        caller: { slug: 'triage', peers: ['groups', 'none'] },
        target: { slug: 'alpha', discoverable: true, groups: ['core'] },
      }).allowed,
      false,
    )
    assert.equal(
      canInteract({
        caller: { slug: 'triage', peers: ['none', 'alpha'] },
        target: { slug: 'alpha', discoverable: true },
      }).allowed,
      true,
    )
    assert.equal(
      canInteract({
        caller: { slug: 'alpha', peers: ['*', '!coder'] },
        target: { slug: 'coder', discoverable: true },
      }).allowed,
      false,
    )
  })

  it('enables bundled page skill + minimal baseline instructions by default and cascades group peers', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-peers-cfg-'))
    try {
      const loader = ConfigLoader({ homeDir: tmp })
      loader.groupStore.saveGroup('finops', {
        name: 'FinOps',
        discoverable: false,
        peers: ['groups'],
      })
      loader.agent.create('oh1-alpha-assistant', {
        name: 'Alpha',
        description: 'Primary personal coordinator',
        groups: ['finops'],
      })

      const { resolved } = loader.resolveAgentSettings('oh1-alpha-assistant')
      assert.equal(resolved.name, 'Alpha')
      assert.equal(resolved.description, 'Primary personal coordinator')
      assert.equal(resolved.discoverable, false)
      assert.deepEqual(resolved.peers, ['groups'])
      assert.ok(resolved.skills.includes('page'))
      assert.ok(
        resolved.instructions.some((line) =>
          line.includes('Pi Agents (page) runtime'),
        ),
      )

      const pageSkillPath = loader.resolveSkillPath('page', resolved.home)
      assert.ok(pageSkillPath)
      for (const doc of ['SKILL.md', 'INSTALL.md', 'SETUP.md', 'INTERACT.md']) {
        assert.equal(fs.existsSync(path.join(pageSkillPath, doc)), true)
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
