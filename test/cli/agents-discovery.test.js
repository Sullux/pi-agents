const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Cli } = require('../../src/cli')
const { ConfigLoader } = require('../../src/config')

describe('CLI agent identity, peer discovery, and control authorization', () => {
  it('registers separate slug vs given name + description and enforces discovery/follow authorization', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-cli-peers-'))
    const loader = ConfigLoader({ homeDir: tmp })
    const out = []
    const err = []

    const cliHuman = Cli({
      configLoader: loader,
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    await cliHuman.run([
      'agents',
      'add',
      'oh1-alpha-assistant',
      '--name',
      'Alpha',
      '--description',
      'Personal coordinator',
    ])
    await cliHuman.run([
      'agents',
      'add',
      'email-triage',
      '--name',
      'Triage',
      '--description',
      'Untrusted email screener',
      '--discoverable',
      'false',
      '--peers',
      'none',
    ])
    await cliHuman.run([
      'agents',
      'add',
      'coder',
      '--name',
      'Coder',
      '--description',
      'Software engineer',
    ])

    // Human list sees all 3 with slug, name, description
    out.length = 0
    assert.equal(await cliHuman.run(['agents', 'list', '--json']), 0)
    const allAgents = JSON.parse(out[0]).agents
    assert.equal(allAgents.length, 3)
    const alpha = allAgents.find((a) => a.slug === 'oh1-alpha-assistant')
    assert.equal(alpha.name, 'Alpha')
    assert.equal(alpha.description, 'Personal coordinator')

    // Human table output surfaces SLUG, NAME, and DESCRIPTION
    out.length = 0
    assert.equal(await cliHuman.run(['agents', 'list']), 0)
    assert.match(out[0], /oh1-alpha-assistant/)
    assert.match(out[0], /Alpha/)
    assert.match(out[0], /Personal coordinator/)

    // When invoked by agent 'oh1-alpha-assistant', non-discoverable 'email-triage' is hidden
    out.length = 0
    const cliAsAlpha = Cli({
      configLoader: loader,
      env: { PAGE_AGENT: 'oh1-alpha-assistant' },
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })
    assert.equal(await cliAsAlpha.run(['agents', 'list', '--json']), 0)
    assert.deepEqual(
      JSON.parse(out[0]).agents.map((a) => a.slug),
      ['coder'],
    )

    // 'agents.<slug> peers' reports authorized peers
    out.length = 0
    assert.equal(
      await cliHuman.run(['agents.oh1-alpha-assistant', 'peers', '--json']),
      0,
    )
    assert.deepEqual(
      JSON.parse(out[0]).peers.map((p) => p.slug),
      ['coder'],
    )

    // Untrusted 'email-triage' (peers: [none]) is blocked from calling follow on coder
    err.length = 0
    let controlCalled = false
    const cliAsTriage = Cli({
      configLoader: loader,
      env: { PAGE_AGENT: 'email-triage' },
      controlClientFactory: () => ({
        request: async () => {
          controlCalled = true
          return { ok: true }
        },
      }),
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })
    const blockedCode = await cliAsTriage.run([
      'agents.coder',
      'follow',
      'hello',
    ])
    assert.equal(blockedCode, 1)
    assert.equal(controlCalled, false)
    assert.match(err[0], /not authorized to interact/)

    // Authorized peer follow succeeds
    err.length = 0
    const cliAsCoder = Cli({
      configLoader: loader,
      env: { PAGE_AGENT: 'coder' },
      controlClientFactory: () => ({
        request: async () => {
          controlCalled = true
          return { ok: true, id: 'turn-1' }
        },
      }),
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })
    const allowedCode = await cliAsCoder.run([
      'agents.oh1-alpha-assistant',
      'follow',
      'Alpha, status please',
    ])
    assert.equal(allowedCode, 0)
    assert.equal(controlCalled, true)

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('injects identity instruction, PAGE_AGENT_DISPLAY_NAME, and default page skill on start', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-start-id-'))
    const loader = ConfigLoader({ homeDir: tmp })
    let captured = null
    const cli = Cli({
      configLoader: loader,
      startImpl: async (opts) => {
        captured = opts
        return { code: 0, pid: 99 }
      },
      stdout: () => {},
      stderr: () => {},
    })

    await cli.run([
      'agents',
      'add',
      'oh1-alpha-assistant',
      '--name',
      'Alpha',
      '--description',
      'Primary assistant',
    ])
    assert.equal(await cli.run(['agents.oh1-alpha-assistant', 'start']), 0)
    assert.equal(captured.name, 'Alpha')
    assert.equal(captured.description, 'Primary assistant')
    assert.ok(
      captured.instructions[0].includes("slug is 'oh1-alpha-assistant'") &&
        captured.instructions[0].includes("given name is 'Alpha'"),
    )
    const linkedPage = path.join(captured.home, '.agents', 'skills', 'page')
    assert.equal(fs.lstatSync(linkedPage).isSymbolicLink(), true)

    fs.rmSync(tmp, { recursive: true, force: true })
  })
})
