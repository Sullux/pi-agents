const { test } = require('node:test')
const assert = require('node:assert')
const { CoordCli } = require('../../skills/coordinate/lib/cli/coordCli')
const Cli = (opts) => { const c = CoordCli(opts); return { run: (argv) => c.run(argv[0] === 'coord' ? argv.slice(1) : argv) } }
const { CoordService } = require('../../skills/coordinate/lib/coord')
const {
  linkedIssues,
  pullRequestRefusal,
  USAGE,
} = require('../../skills/coordinate/lib/coord/issueNumber')

// pi-agents#30 - a coord verb takes an ISSUE number, and its only guard (`isIssueNumber`, #13) is a
// NUMBER check. GitHub issues and pull requests share one number sequence and `gh` resolves either,
// so a PR number passed today posts a protocol comment and stamps a label on a tree. Measured twice
// on pitcairn: `review 1138 --pr 1138` (intending `review 1136`) printed `Moved #1138 to in-review`,
// exit 0, and left the issue the board reads with nothing; a second run stamped merged PR #1110 and
// put a finished artifact back on the board as live.
//
// These arms fire on the API OBJECT'S SHAPE - the double answers `pull_request` present or absent for
// the same number - so no list of "numbers that happen to be PRs" can make them pass.
//
// #54: that sentence was only true of the POSITIONAL until now. The probe used to ignore the number it
// was handed and return one fixture-wide flag, which made the flag's own semantics (`--pr` legitimately
// addresses a pull request, so it must NOT be kind-checked) unfalsifiable: a guard that refused on the
// flag answered identically to the shipped one, and box 3 stayed green. `prNumbers` below makes the
// probe per-number, and the fixture floor arm keeps it that way.

const VERBS = ['claim', 'release', 'status', 'review', 'done']

const recorder = ({
  isPullRequest,
  prNumbers = [],
  body = '',
  title = 'feat: the thing',
  // #106: state rides the same payload as kind. The default is the OPEN shape so every pre-#106
  // arm keeps measuring the guard it was written for; a `undefined`-state double also passes (the
  // service treats only an explicit 'CLOSED' as finished), which is what keeps this field from
  // quietly refusing fixtures that never learned it.
  state = 'OPEN',
  stateReason = '',
} = {}) => {
  const writes = []
  // #54: numbers arrive as CLI strings on the `--pr` path and as integers from a programmatic caller,
  // so the set is normalized on both sides - otherwise a fixture that writes `prNumbers: [47]` and an
  // arm that calls `review(21, { pr: '47' })` silently disagree and the blindness is back.
  const prSet = new Set(prNumbers.map(String))
  return {
    writes,
    repo: 'Sullux/pi-agents',
    // #30: the kind probe is the ONLY thing that can see a PR - `gh issue view --json` has no
    // pull_request / isPullRequest field (measured: `Unknown JSON field`), so the service has to ask.
    issueKind: async (number) => ({
      isPullRequest: isPullRequest || prSet.has(String(number)),
      number,
      title,
      body,
      state,
      stateReason,
    }),
    listIssues: async () => [],
    viewIssue: async () => ({
      number: 21,
      title: 'an issue',
      labels: [{ name: 'status:unclaimed' }],
      body: '## Files\nsrc/x.js\n',
      // #28's ownership guard is live, so `done` refuses without a self-claim: the issue-shaped arm
      // has to carry one or box 2 measures that guard instead of this one.
      comments: [
        { body: '**CLAIM** | agent: agent-delta | human: @Sullux | at: 1' },
      ],
    }),
    commentIssue: async (number, body) => {
      writes.push(['comment', number, body])
      return ''
    },
    commentPr: async () => '',
    // #89: `review --pr` now reads the PR head to attest WHICH commit it signed.
    viewPr: async () => '78130cc760566033ce97fe9a73363fa1c8d1a57e',
    editIssue: async (number, opts = {}) => {
      writes.push(['edit', number, opts])
      return ''
    },
    closeIssue: async (number) => {
      writes.push(['close', number])
      return ''
    },
  }
}

const serviceOver = (github) =>
  CoordService({ github, agent: 'delta', human: 'Sullux', now: () => 1 })

const callEach = async (github) => {
  const coord = serviceOver(github)
  return [
    ['claim', await coord.claim(21)],
    ['release', await coord.release(21)],
    ['status', await coord.status(21, 'text')],
    ['review', await coord.review(21, { pr: '34', text: 'verdict' })],
    ['done', await coord.done(21, { pr: '34' })],
  ]
}

test('box 1: every mutating verb refuses a number whose API object carries pull_request', async () => {
  const github = recorder({
    isPullRequest: true,
    body: 'Closes #21\n\nSome implementation prose.',
  })
  const results = await callEach(github)
  assert.equal(results.length, 5)
  for (const [verb, res] of results) {
    assert.equal(res.ok, false, `${verb} must refuse a pull request`)
    assert.match(
      res.error,
      /#21 is a PULL REQUEST/,
      `${verb}: names the number and the kind`,
    )
    assert.match(res.error, /not an issue/, `${verb}: says what it expected`)
    assert.match(
      res.error,
      /you meant issue #21/,
      `${verb}: prints the resolvable candidate`,
    )
    assert.match(
      res.error,
      new RegExp(`Usage: page coord ${verb}`),
      `${verb}: keeps the usage line`,
    )
  }
})

test('box 2: the SAME number passes when the API object has no pull_request key (fires on shape, not on a number list)', async () => {
  const asIssue = recorder({ isPullRequest: false })
  const results = await callEach(asIssue)
  for (const [verb, res] of results) {
    assert.notEqual(
      res.ok,
      false,
      `${verb}: an issue-number-shaped object is not refused`,
    )
  }
  // ...and the number is byte-identical between the two arms: 21 in both, so nothing here is a list.
  const asPull = recorder({ isPullRequest: true })
  const pullResults = await callEach(asPull)
  assert.ok(pullResults.every(([, r]) => r.ok === false))
  assert.ok(
    results.every(([, r]) => r.ok !== false),
    'the issue-shaped arm reached the verb bodies at all (never a silent refuse)',
  )
})

test('box 2: the guard reads the shape, not a hardcoded number - a never-seen number refuses identically', async () => {
  const github = recorder({
    isPullRequest: true,
    body: 'no closing keyword here',
  })
  const coord = serviceOver(github)
  const res = await coord.review(987654, { pr: '34', text: 'verdict' })
  assert.equal(
    res.ok,
    false,
    'an arbitrary number is judged by its object, not by a table',
  )
  assert.match(res.error, /#987654 is a PULL REQUEST/)
  assert.match(
    res.error,
    /No linked issue is resolvable/,
    'and it says so rather than inventing one',
  )
})

test('box 4: the refusal path writes NOTHING - no comment, no label, no close', async () => {
  const github = recorder({ isPullRequest: true, body: 'Refs #21' })
  const results = await callEach(github)
  assert.deepEqual(
    results.map(([, r]) => r.ok),
    [false, false, false, false, false],
  )
  assert.deepEqual(
    github.writes,
    [],
    'a typo must not half-apply the way the measured incident did',
  )
})

test('box 3: --pr stays a legitimate pull-request number (the guard checks the positional only)', async () => {
  // #54: 47 resolves AS a pull request in the double now, so this arm can actually see a guard that
  // kind-checked the flag - before the fixture change it got the same `isPullRequest: false` for 21 and
  // 47 and passed under any mutation of the positional/flag distinction.
  const github = recorder({ isPullRequest: false, prNumbers: ['47', 51] })
  const coord = serviceOver(github)
  const res = await coord.review(21, { pr: '47', text: 'verdict on the tree' })
  assert.notEqual(
    res.ok,
    false,
    'review with a real PR number in --pr must still work',
  )
  // The integer form, because the probe normalizes: a caller that passes a number instead of a string
  // is the same legitimate usage, and it is the half that rots first if normalization ever breaks.
  const resInt = await coord.review(21, {
    pr: 51,
    text: 'same verdict, integer flag',
  })
  assert.notEqual(
    resInt.ok,
    false,
    'a pull-request number given as an integer is still legal usage',
  )
  assert.ok(
    github.writes.some((w) => w[0] === 'comment' && w[2].includes('pr: #47')),
    'and the PR reference survives into the protocol comment',
  )
  assert.match(
    USAGE.review,
    /^review <issue>/,
    'the usage line names the positional as an issue',
  )
})

test('box 3b: done keeps --pr a legitimate pull-request number (the guard checks the positional only)', async () => {
  // #60: box 3 made the flag contract falsifiable for `review`, but `done` takes the same
  // flag (`page coord done 30 --pr 48`) and had no arm. Measured on main at da2d87a: adding
  // `if (pr) refuseIfPullRequest('done', pr)` after done's own early return reddened nothing
  // - guard file 11/11, full lane 331/331 - because callEach only ever exercises `done` under
  // the flat flag, where the positional and the flag answer identically. This arm uses the
  // per-number fixture so the flag number really resolves as a pull request, and a guard that
  // kind-checks it gets caught.
  const github = recorder({ isPullRequest: false, prNumbers: ['47', 51] })
  const coord = serviceOver(github)
  const res = await coord.done(21, { pr: '47' })
  assert.notEqual(
    res.ok,
    false,
    'done with a real PR number in --pr must still work',
  )
  // The integer form too, for the reason box 3 carries it: the CLI hands over a string and a
  // programmatic caller hands over a number, and normalization is the half that rots first.
  const resInt = await coord.done(21, { pr: 51 })
  assert.notEqual(
    resInt.ok,
    false,
    'a pull-request number given as an integer is still legal usage',
  )
  assert.ok(
    github.writes.some((w) => w[0] === 'comment' && w[2].includes('pr: #47')),
    'and the PR reference survives into the **DONE** comment, not just the return value',
  )
  assert.match(
    USAGE.done,
    /^done <issue>/,
    'the usage line names the positional as an issue, same shape as review',
  )
})

test('the #13 guards still hold unchanged (NaN, 0, 13.5, missing positional)', async () => {
  const github = recorder({ isPullRequest: false })
  const coord = serviceOver(github)
  for (const bad of [NaN, 0, 13.5, undefined, -2, Infinity]) {
    const res = await coord.claim(bad)
    assert.equal(res.ok, false, `${String(bad)} must still be refused`)
    assert.match(
      res.error,
      /invalid issue number/,
      `${String(bad)}: keeps #13's wording`,
    )
  }
  assert.deepEqual(github.writes, [], 'and none of them reached a write either')

  for (const bad of ['abc', '0', '', undefined]) {
    const out = []
    const err = []
    const cli = Cli({
      github: { repo: 'Sullux/pi-agents' },
      coordFactory: ({ agent }) =>
        CoordService({ github, agent, human: 'Sullux', now: () => 1 }),
      provenance: { describe: () => '', note: () => '' },
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
    })
    const status = await cli.run([
      'coord',
      'claim',
      ...(bad === undefined ? [] : [bad]),
    ])
    assert.equal(
      status,
      1,
      `${JSON.stringify(bad)}: the CLI still refuses before anything else`,
    )
    assert.match(
      err.join(' '),
      /missing issue number|invalid issue number/,
      `${String(bad)}`,
    )
  }
})

test('CLI: a pull-request positional exits 1 and prints the refusal, not a transition', async () => {
  const github = recorder({ isPullRequest: true, body: 'Closes #21' })
  const out = []
  const err = []
  const cli = Cli({
    github: { repo: 'Sullux/pi-agents' },
    coordFactory: ({ agent }) =>
      CoordService({ github, agent, human: 'Sullux', now: () => 1 }),
    provenance: { describe: () => '', note: () => '' },
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
  })
  // the measured accident, re-run: `review <n> --pr <n>` where <n> was a pull request
  const status = await cli.run([
    'coord',
    'review',
    '21',
    '--pr',
    '21',
    'verdict',
  ])
  assert.equal(status, 1, 'exit 1, the way a refusal must exit')
  assert.match(err.join(' '), /#21 is a PULL REQUEST/)
  assert.match(err.join(' '), /you meant issue #21/)
  assert.deepEqual(
    out,
    [],
    'nothing reaches stdout, so no grep can read this as a board move',
  )
  assert.deepEqual(
    github.writes,
    [],
    'the CLI refused before the service could write',
  )
})

test('linkedIssues reads the keywords GitHub itself parses, plus the fleet Refs form, and dedupes', () => {
  assert.deepEqual(linkedIssues('Closes #21'), ['21'])
  assert.deepEqual(linkedIssues('closes #21 and Fixes #30'), ['21', '30'])
  assert.deepEqual(
    linkedIssues('CLOSED #7\nfixed: #9\nresolves #11\nRefs #13'),
    ['7', '9', '11', '13'],
  )
  assert.deepEqual(
    linkedIssues('Refs #13 and ref #13'),
    ['13'],
    'one candidate per issue, not per mention',
  )
  assert.deepEqual(linkedIssues('this closes nothing and has no number'), [])
  assert.deepEqual(
    linkedIssues(undefined),
    [],
    'no body is no candidates, not a crash',
  )
  assert.deepEqual(
    linkedIssues('refactor #5 is not a closing keyword'),
    [],
    'a bare "ref" inside a subject line does not become a candidate',
  )
})

test('pullRequestRefusal names the number, the kind, the title, and stays one line', () => {
  const msg = pullRequestRefusal('done', 1138, {
    isPullRequest: true,
    title: 'feat(cli): done takes --force',
    body: 'Closes #1136',
  })
  assert.match(msg, /^Error: coord done: #1138 is a PULL REQUEST/)
  assert.match(
    msg,
    /feat\(cli\): done takes --force/,
    'the title disambiguates at a glance',
  )
  assert.match(msg, /issue #1136/)
  assert.match(
    msg,
    /Nothing was written/,
    'and it states the side-effect contract it keeps',
  )
  assert.equal(
    msg.split('\n').length,
    1,
    'one line, so it cannot be read as a multi-line report',
  )
})

test("the recorder's probe answers per-number - the fixture's own non-vacuity floor (#54)", async () => {
  const github = recorder({ isPullRequest: false, prNumbers: ['47', 51] })
  assert.equal(
    (await github.issueKind(21)).isPullRequest,
    false,
    'the issue-shaped number stays an issue',
  )
  assert.equal(
    (await github.issueKind('47')).isPullRequest,
    true,
    'a listed PR answers as a PR as a string',
  )
  assert.equal(
    (await github.issueKind(51)).isPullRequest,
    true,
    'and as an integer - the normalization is the point',
  )
  const blind = recorder({ isPullRequest: false })
  assert.equal(
    (await blind.issueKind(47)).isPullRequest,
    false,
    'with no prNumbers the probe is blind again, which is the state this floor exists to catch',
  )
})

test('#118 re-pins this arm: a read that answers nothing is a REFUSAL, not a pass-through', async () => {
  // It used to assert the opposite - "a missing kind probe falls through to the verb" - because a
  // double that knew nothing and a target that was open were the same `undefined`. #118 separated
  // them, so silence about the target now costs a retry instead of a write onto somebody's board.
  const github = {
    ...recorder({ isPullRequest: false }),
    issueKind: async () => undefined,
  }
  const coord = serviceOver(github)
  const res = await coord.status(21, 'text')
  assert.equal(
    res.ok,
    false,
    'a verb cannot post onto a target it could not read',
  )
  assert.match(
    res.error,
    /could not be READ/,
    'and the message names a failed read',
  )
  assert.match(
    res.error,
    /state=null, not OPEN/,
    'naming the value it got, so the operator can tell silence from CLOSED',
  )
  assert.deepEqual(github.writes, [], 'nothing was written')
})

// #106: the STATE half. pitcairn#1218 is the witness: auto-closed by PR #1225's Closes trailer at
// 03:27:28Z, then `page coord review 1218 --pr 1225` ran at 03:28:21Z - rc=0, printed `Moved #1218
// to in-review`, posted a **REVIEW** onto the CLOSED issue, and re-stamped `status:in-review` on
// finished work. The kind guard above cannot see it: the artifact WAS an issue, it just was not an
// OPEN one. The Done-when asks for refusals proven on the mock's CALL LIST, not on the message - a
// refusal that writes first and complains after is the measured incident wearing a nicer error.

test('#106 box 1: every mutating verb refuses an ISSUE-shaped object whose state is CLOSED, and zero writes land', async () => {
  const github = recorder({
    isPullRequest: false,
    state: 'CLOSED',
    stateReason: 'COMPLETED',
  })
  const results = await callEach(github)
  assert.equal(results.length, 5)
  for (const [verb, res] of results) {
    assert.equal(res.ok, false, `${verb} must refuse a closed issue`)
    assert.match(
      res.error,
      /#21 is CLOSED \(COMPLETED\)/,
      `${verb}: names the number, the state, and the reason`,
    )
    assert.match(
      res.error,
      /Nothing was written/,
      `${verb}: says the write never happened`,
    )
    assert.match(
      res.error,
      /gh pr comment/,
      `${verb}: sends merged attestations to the PR thread`,
    )
    assert.match(
      res.error,
      /gh issue reopen/,
      `${verb}: makes resuming a deliberate, named step`,
    )
    assert.match(
      res.error,
      new RegExp(`Usage: page coord ${verb}`),
      `${verb}: keeps the usage line`,
    )
  }
  assert.deepEqual(
    github.writes,
    [],
    'the proof is the CALL LIST: commentIssue/editIssue/closeIssue were never invoked',
  )
})

test('#106 box 2 (positive control): the SAME fixture with state OPEN passes - a guard that refuses everything cannot be told from this one', async () => {
  const github = recorder({ isPullRequest: false, state: 'OPEN' })
  const results = await callEach(github)
  for (const [verb, res] of results) {
    assert.notEqual(
      res.ok,
      false,
      `${verb}: an open issue is not refused by the state guard`,
    )
  }
  assert.ok(
    github.writes.length > 0,
    'and the verbs really wrote, so box 1 silence is the guard, not a dead fixture',
  )
})

test('#106 #1218 replay: review --pr against a CLOSED/COMPLETED target refuses BEFORE the PR thread is touched', async () => {
  // The measured sequence: verdict composed while the PR merged; the merge closed #1218; the verb
  // then ran and stamped the CLOSED issue. A guard that only blocks the LABEL write but still
  // posts the comment half would reproduce 3 of the 4 observable faces - so this arm intercepts
  // commentPr AND viewPr, not just the issue-side recorder writes.
  const github = recorder({
    isPullRequest: false,
    state: 'CLOSED',
    stateReason: 'COMPLETED',
  })
  const prCalls = []
  github.commentPr = async (...args) => {
    prCalls.push(args)
    return ''
  }
  github.viewPr = async (...args) => {
    prCalls.push(['view', ...args])
    return 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
  }
  const coord = serviceOver(github)
  const res = await coord.review(21, { pr: '31', text: 'verdict' })
  assert.equal(res.ok, false, 'review refuses its closed positional')
  assert.match(res.error, /CLOSED/)
  assert.deepEqual(prCalls, [], 'the --pr thread is not read or written either')
  assert.deepEqual(
    github.writes,
    [],
    'no label, no protocol comment on the closed artifact',
  )
})

test('#106 box 3, re-pinned by #118: the state test is an ALLOW-LIST - only an explicit OPEN passes', async () => {
  // #106 chose a deny-list (`=== 'CLOSED'` refuses, everything else writes) so that no pre-#106
  // fixture would be quietly refused. #118 takes the quiet refusal back as the price, because the
  // "everything else" bucket is where a failed read was living: pitcairn#1218's write and a `gh`
  // blip produced identical values. Every double in this repo now opts into `state: 'OPEN'`
  // explicitly (31 single-line sites plus the shims' transport payloads), which is what the #106
  // comment called fixture ergonomics and #118 calls an unguarded default.
  const github = {
    ...recorder({ isPullRequest: false }),
    issueKind: async (number) => ({
      isPullRequest: false,
      number,
      title: 'an issue',
      body: '',
    }),
  }
  const results = await callEach(github)
  for (const [verb, res] of results) {
    assert.equal(
      res.ok,
      false,
      `${verb}: a state this guard cannot name must not be written to`,
    )
    assert.match(
      res.error,
      /could not be READ/,
      `${verb}: same refusal, read-shaped`,
    )
  }
  assert.deepEqual(
    github.writes,
    [],
    'five verbs, zero protocol lines - the refusal is the whole effect',
  )
})

// #119: two sentences in `src/coord/index.js`'s guard comment were invisible to every arm above, so a
// future edit could break both while this file stayed green. Measured at `9784b072` before these arms
// existed: neutering the state branch reddened exactly 2 of the 21 arms in this file plus
// `test/github/github.test.js` (box 1 and the #1218 replay), while BOTH of the mutations below —
// reordering the two checks, and threading `--force` into the state test — left all 21 green. Neither
// green was the code being right; it was the fixture population. The scan that showed it: `state:` is
// passed at 3 sites in this file (box 1, box 2's OPEN control, the #1218 replay), and a brace-balanced
// sweep of main's copy for a literal carrying `state:` AND `isPullRequest: true` returned 0.

test('#119 arm 1: a double that is BOTH a pull request and CLOSED gets the PULL-REQUEST diagnosis, so the kind-first ordering is load-bearing', async () => {
  // This is the artifact that caused the original #30 accident: a MERGED PR. Measured against the live
  // API it arrives as `state=closed` with `state_reason = null` (pi-agents #112), which is why this
  // fixture omits `stateReason` - and why the ordering matters more than it looks. `closedRefusal`
  // interpolates the reason only when truthy, so if the state check were allowed to run first, a
  // merged PR would be told "is CLOSED, not open": the wrong kind AND no reason, strictly less
  // information than the guard is capable of giving.
  const github = recorder({
    isPullRequest: true,
    state: 'CLOSED',
  })
  const results = await callEach(github)
  assert.equal(results.length, 5)
  for (const [verb, res] of results) {
    assert.equal(
      res.ok,
      false,
      `${verb}: a PR number is refused whichever state it carries`,
    )
    assert.match(
      res.error,
      /is a PULL REQUEST/,
      `${verb}: the kind diagnosis wins, because it is the more specific one`,
    )
    assert.doesNotMatch(
      res.error,
      /is CLOSED/,
      `${verb}: the state check must not be reached first - this is the arm the ordering needs`,
    )
  }
  assert.deepEqual(github.writes, [], 'and the refusal still writes nothing')
})

test('#119 arm 2: done --force against a CLOSED target still refuses - "force does NOT override" becomes falsifiable', async () => {
  // The comment promises this to whoever next "optimises" the guard, and nothing above could see a
  // violation: `force` appears 0 times in the #106 arms, and threading `&& !force` through the state
  // test kept every arm green, because no arm ever calls `done` with force on. `--force` means "close
  // it even though the Done-when boxes are unticked" (#34); it has no reading in which it should also
  // mean "the target is not a live board artifact".
  const github = recorder({
    isPullRequest: false,
    state: 'CLOSED',
    stateReason: 'COMPLETED',
  })
  const coord = serviceOver(github)
  const res = await coord.done(21, { force: true })
  assert.equal(
    res.ok,
    false,
    'force skips the tick check, it does not skip the state check',
  )
  assert.match(
    res.error,
    /#21 is CLOSED \(COMPLETED\)/,
    'same refusal, same advice',
  )
  assert.match(res.error, /Nothing was written/)
  assert.deepEqual(
    github.writes,
    [],
    'the proof is the CALL LIST: no protocol comment, no label, no close under --force',
  )
})

// --------------------------------------------------------------------------- #118
// Three facts this file did not have, and the guard could not have had before the read itself was
// able to say "I failed". Each arm is written so that REVERTING the allow-list turns it green while
// the arms above stay green too - that is the discrimination the issue's box 4 asks for, run here
// rather than described there.

test('#118: every mutating verb refuses when the kind read THROWS - a gh blip is not OPEN', async () => {
  const github = {
    ...recorder({ isPullRequest: false }),
    issueKind: async () => {
      throw new Error('gh: HTTP 502')
    },
  }
  const results = await callEach(github)
  assert.equal(
    results.length,
    5,
    'all five mutating verbs are behind this guard',
  )
  for (const [verb, res] of results) {
    assert.equal(res.ok, false, `${verb}: an unreadable target must refuse`)
    assert.match(
      res.error,
      /could not be READ/,
      `${verb}: the message names a read failure`,
    )
    assert.match(
      res.error,
      /502/,
      `${verb}: and quotes the transport error, not a stack`,
    )
    assert.match(
      res.error,
      /`--force` does not override/,
      `${verb}: says what force does NOT mean, since #106 made CLOSED non-forceable too`,
    )
  }
  assert.deepEqual(
    github.writes,
    [],
    'the board is untouched: no comment, no label, no close - the pitcairn#1218 write never happens',
  )
})

test('#118 control: a double that opts into state OPEN lets all five verbs through (the refusal is conditional)', async () => {
  // The pair that makes the arm above a measurement rather than a tautology: identical harness,
  // identical recorder, one field different. If the guard refused unconditionally this arm reddens,
  // and if it still failed open the arm above reddens - so both directions are pinned.
  const github = recorder({ isPullRequest: false, state: 'OPEN' })
  const results = await callEach(github)
  for (const [verb, res] of results) {
    assert.notEqual(
      res.ok,
      false,
      `${verb}: OPEN must reach the write path, got ${res.error}`,
    )
  }
  assert.ok(
    github.writes.length >= 5,
    'the control proves the verbs actually wrote, so the zero above bites - got ' +
      github.writes.length,
  )
})

test('#118: done --force does not override an unreadable read', async () => {
  // #106 made "--force does not override" a claim about CLOSED alone (delta pinned that at arm 577
  // with a CLOSED target). The unreadable branch inherits the same rule by construction, and the
  // sentence in `unreadableRefusal` is a promise this arm can falsify: force means "I know it is
  // closed", never "I could not look".
  const github = {
    ...recorder({ isPullRequest: false }),
    issueKind: async () => {
      throw new Error('gh: rate limit exceeded')
    },
  }
  const coord = serviceOver(github)
  const res = await coord.done(21, { force: true })
  assert.equal(
    res.ok,
    false,
    'force skips the tick check, it does not skip the read',
  )
  assert.match(
    res.error,
    /could not be READ/,
    'the refusal is the read-shaped one',
  )
  assert.match(res.error, /rate limit exceeded/, 'with the real cause quoted')
  assert.deepEqual(github.writes, [], 'and --force writes nothing here either')
})
