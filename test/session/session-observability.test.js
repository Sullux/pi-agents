const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Cli } = require('../../src/cli')
const { ConfigLoader } = require('../../src/config')
const { ContextManager } = require('../../src/context')
const { tailSessionFile } = require('../../src/session/tail')
const { runRpcSupervisor } = require('../../src/runtime/rpcSupervisor')

const sampleEntries = [
  {
    type: 'session',
    version: 3,
    id: 'sess-1',
    timestamp: '2026-04-01T10:00:00.000Z',
    cwd: '/tmp/work',
  },
  {
    type: 'message',
    id: 'e1',
    parentId: null,
    timestamp: '2026-04-01T10:00:01.000Z',
    message: { role: 'user', content: 'Check test coverage' },
  },
  {
    type: 'message',
    id: 'e2',
    parentId: 'e1',
    timestamp: '2026-04-01T10:00:02.000Z',
    message: {
      role: 'assistant',
      model: 'claude-sonnet-4',
      usage: { totalTokens: 420 },
      content: [
        { type: 'thinking', thinking: 'Let us inspect tests first.' },
        {
          type: 'toolCall',
          id: 'tc1',
          name: 'bash',
          arguments: { command: 'yarn test' },
        },
      ],
    },
  },
  {
    type: 'message',
    id: 'e3',
    parentId: 'e2',
    timestamp: '2026-04-01T10:00:03.000Z',
    message: {
      role: 'toolResult',
      toolCallId: 'tc1',
      toolName: 'bash',
      isError: false,
      content: [{ type: 'text', text: '862 passing' }],
    },
  },
  {
    type: 'message',
    id: 'e4',
    parentId: 'e3',
    timestamp: '2026-04-01T10:00:04.000Z',
    message: {
      role: 'assistant',
      model: 'claude-sonnet-4',
      usage: { totalTokens: 610 },
      content: [{ type: 'text', text: 'All 862 tests passed cleanly.' }],
    },
  },
  {
    type: 'compaction',
    id: 'e5',
    parentId: 'e4',
    timestamp: '2026-04-01T10:05:00.000Z',
    summary: 'Verified 862 tests pass.',
    firstKeptEntryId: 'e4',
    tokensBefore: 18000,
  },
]

describe('Session .jsonl observability (turns, read, search, tail, format) & detached RPC supervisor', () => {
  it('supports turns, read, search, tail (once + -f live), and standalone format filter', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-session-obs-'))
    const homeDir = path.join(tmp, 'home')
    const loader = ConfigLoader({ homeDir })
    const ctxMgr = ContextManager({ agentsRoot: loader.agentsRoot })
    const out = []
    const err = []

    const cli = Cli({
      configLoader: loader,
      contextManager: ctxMgr,
      homeDir,
      stdout: (m) => out.push(m),
      stderr: (m) => err.push(m),
    })

    assert.equal(await cli.run(['agents', 'add', 'Alpha']), 0)
    assert.equal(
      await cli.run([
        'agents.alpha.contexts',
        'add',
        'Repo Check',
        '--cwd',
        tmp,
        '--use',
      ]),
      0,
    )
    const ctx = ctxMgr.get('alpha', 'repo-check')
    fs.writeFileSync(
      ctx.sessionFile,
      `${sampleEntries.map((e) => JSON.stringify(e)).join('\n')}\n`,
    )

    // 1. turns (via agent shortcut and explicit context path)
    out.length = 0
    assert.equal(await cli.run(['agents.alpha', 'turns', '--json']), 0)
    const turnsRes = JSON.parse(out[0])
    assert.equal(turnsRes.context, 'repo-check')
    assert.equal(turnsRes.totalTurns, 2)
    assert.equal(turnsRes.turns[0].toolCount, 1)
    assert.equal(turnsRes.turns[1].role, 'compaction')

    // 2. read --turn 1 --no-thinking --plain
    out.length = 0
    assert.equal(
      await cli.run([
        'agents.alpha.contexts.repo-check',
        'read',
        '--turn',
        '1',
        '--no-thinking',
        '--plain',
      ]),
      0,
    )
    assert.ok(out[0].includes('USER'))
    assert.ok(out[0].includes('862 passing'))
    assert.ok(!out[0].includes('thinking:'))

    // 3. search
    out.length = 0
    assert.equal(await cli.run(['agents.alpha', 'search', '862', '--json']), 0)
    const searchRes = JSON.parse(out[0])
    assert.equal(searchRes.matches.length, 3)

    // 4. tail once (Unix default) --json -> pipe through page format
    out.length = 0
    assert.equal(
      await cli.run(['agents.alpha', 'tail', '-n', '2', '--json']),
      0,
    )
    assert.equal(out.length, 2)
    assert.equal(JSON.parse(out[1]).type, 'compaction')

    const ndjsonPayload = out.join('\n') + '\n'
    const stdin = new PassThrough()
    const fmtOut = []
    const fmtCli = Cli({
      stdin,
      stdout: (m) => fmtOut.push(m),
      stderr: (m) => err.push(m),
    })
    const fmtPromise = fmtCli.run(['format', '--plain'])
    stdin.end(ndjsonPayload)
    assert.equal(await fmtPromise, 0)
    assert.equal(fmtOut.length, 2)
    assert.ok(fmtOut[0].includes('All 862 tests passed cleanly.'))
    assert.ok(fmtOut[1].includes('COMPACTION'))

    // 5. tail -f live streaming with partial-line buffering
    const controller = new AbortController()
    const streamed = []
    const tailPromise = tailSessionFile({
      sessionFile: ctx.sessionFile,
      count: 1,
      follow: true,
      signal: controller.signal,
      pollIntervalMs: 25,
      onEntry: (entry) => streamed.push(entry),
    })

    await new Promise((r) => setTimeout(r, 40))
    fs.appendFileSync(
      ctx.sessionFile,
      '{"type":"message","id":"e6","timestamp":"2026-04-01T10:06:00.000Z",',
    )
    await new Promise((r) => setTimeout(r, 40))
    fs.appendFileSync(
      ctx.sessionFile,
      '"message":{"role":"user","content":"Streamed live!"}}\n',
    )
    await new Promise((r) => setTimeout(r, 80))
    controller.abort()
    await tailPromise

    assert.equal(streamed.length, 2)
    assert.equal(streamed[0].id, 'e5')
    assert.equal(streamed[1].message.content, 'Streamed live!')
    assert.deepEqual(err, [])
  })

  it('runRpcSupervisor keeps pi --mode rpc stdin open, drains stdout/stderr to agent.log, and shuts down on SIGTERM', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-rpc-sup-'))
    const logPath = path.join(tmp, 'alpha', 'agent.log')
    const socketPath = path.join(tmp, 'alpha', 'control.sock')
    fs.mkdirSync(path.dirname(socketPath), { recursive: true })

    let spawnedCmd = null
    let spawnedArgs = null
    const fakeChild = new EventEmitter()
    fakeChild.pid = 43210
    fakeChild.stdin = new PassThrough()
    fakeChild.stdout = new PassThrough()
    fakeChild.stderr = new PassThrough()
    let stdinEnded = false
    fakeChild.stdin.on('finish', () => {
      stdinEnded = true
    })
    let killedSig = null
    fakeChild.kill = (sig) => {
      killedSig = sig
      fakeChild.emit('close', 0)
    }

    const ipcMessages = []
    let exitCode = null

    const supPromise = runRpcSupervisor({
      config: {
        agent: 'alpha',
        contextName: 'workspace-default',
        cwd: tmp,
        args: ['--model', 'qw/qwen4-max'],
        childEnv: { ...process.env },
        socketPath,
        logPath,
        agentsRoot: tmp,
      },
      spawnImpl: (cmd, args) => {
        spawnedCmd = cmd
        spawnedArgs = args
        setTimeout(() => {
          fs.writeFileSync(socketPath, '')
          fakeChild.stdout.write('{"type":"session_start"}\n')
          fakeChild.stderr.write('rpc ready\n')
        }, 30)
        return fakeChild
      },
      sendIpc: (msg) => ipcMessages.push(msg),
      exit: (code) => {
        exitCode = code
      },
      socketWaitMs: 500,
    })

    await supPromise
    assert.equal(spawnedCmd, 'pi')
    assert.equal(spawnedArgs[0], '--mode')
    assert.equal(spawnedArgs[1], 'rpc')
    assert.equal(stdinEnded, false)
    assert.equal(ipcMessages.length, 1)
    assert.equal(ipcMessages[0].ok, true)
    assert.equal(ipcMessages[0].piPid, 43210)

    const logContent = fs.readFileSync(logPath, 'utf8')
    assert.ok(logContent.includes('session_start'))
    assert.ok(logContent.includes('rpc ready'))

    // Simulate clean shutdown
    fakeChild.kill('SIGTERM')
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(killedSig, 'SIGTERM')
    assert.equal(exitCode, 0)
  })
})
