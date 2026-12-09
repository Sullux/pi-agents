const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { Cli } = require('../../src/cli')
const { CoordCli } = require('../../skills/coordinate/lib/cli/coordCli')

const UsageAnchor = 'Usage: page <command> [subcommand] [args...] [flags]'
const SectionAnchor = 'Skills Commands:'
const VerbAnchor = 'skills install'

const CoordUsageAnchor = 'Usage: coord <verb> [args...] [flags]'
const CoordSectionAnchor = 'Coordination Commands:'
const CoordVerbAnchor = 'coord board [--repo <r>]'

const harness = () => {
  const out = []
  const err = []
  const cli = Cli({
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  })
  return { out, err, run: (argv) => cli.run(argv) }
}

const coordHarness = ({ note = () => '' } = {}) => {
  const out = []
  const err = []
  const cli = CoordCli({
    coordFactory: () => ({}),
    provenance: { note, describe: () => 'D' },
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
  })
  return { out, err, run: (argv) => cli.run(argv) }
}

const renderedUsage = (lines, anchor = UsageAnchor) =>
  assert.ok(
    lines.some((l) => l.includes(anchor)),
    `the injected sink never received the usage header (got ${JSON.stringify(lines)})`,
  )

const withGlobalCaptured = async (body) => {
  const real = console.log
  const seen = []
  console.log = (...args) => seen.push(args.join(' '))
  try {
    return { result: await body(), seen }
  } finally {
    console.log = real
  }
}

describe('Cli: the usage path honors the injected sink (#19)', () => {
  it('`page help` lands its usage text in the injected stdout and exits 0', async () => {
    const h = harness()
    assert.equal(await h.run(['help']), 0)
    assert.equal(
      h.out.length,
      1,
      'the help path wrote a different number of lines than one render',
    )
    renderedUsage(h.out)
    assert.ok(
      h.out[0].includes(SectionAnchor),
      'the Skills Commands section is missing',
    )
    assert.ok(h.out[0].includes(VerbAnchor), 'the skills verb list is missing')
    assert.deepEqual(h.err, [], 'the help path wrote to stderr')
  })

  it('`page --help` renders the same usage into the sink and exits 0', async () => {
    const h = harness()
    assert.equal(await h.run(['--help']), 0)
    renderedUsage(h.out)
  })

  it('`page -h` takes the same path', async () => {
    const h = harness()
    assert.equal(await h.run(['-h']), 0)
    renderedUsage(h.out)
  })

  it('coord unknown-verb fall-through renders coord usage into the sink and exits 1', async () => {
    const note = 'coord note: #19 ADVISORY'
    const h = coordHarness({ note: () => note })
    assert.equal(
      await h.run(['frobnicate']),
      1,
      'the unknown verb changed its exit code',
    )
    assert.deepEqual(h.err, [note])
    renderedUsage(h.out, CoordUsageAnchor)
    assert.ok(h.out[0].includes(CoordSectionAnchor))
    assert.ok(h.out[0].includes(CoordVerbAnchor))
  })

  it('neither usage render touches the global console (the defect itself)', async () => {
    for (const argv of [['help'], ['--help'], ['unknown-cmd']]) {
      const h = harness()
      const { result, seen } = await withGlobalCaptured(() => h.run(argv))
      const leaked = seen.filter((line) => line.includes(UsageAnchor))
      assert.deepEqual(
        leaked,
        [],
        `${JSON.stringify(argv)} wrote usage text to the global console`,
      )
      assert.ok(
        h.out.some((l) => l.includes(UsageAnchor)),
        `${JSON.stringify(argv)} exited ${result} without rendering usage into the injected sink`,
      )
    }
  })

  it('the real binary with no injected sinks still prints usage to stdout', () => {
    const root = join(__dirname, '..', '..')
    const text = execFileSync(
      process.execPath,
      [join(root, 'bin', 'page'), 'help'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    )
    assert.ok(
      text.includes(UsageAnchor),
      'the shipped binary stopped printing its usage',
    )
    assert.ok(
      text.includes(SectionAnchor),
      'the shipped binary lost the skills section',
    )
  })
})
