---
name: coordinate
description: Multi-agent task coordination for the current repo over GitHub Issues via the gh CLI. Use this whenever you are about to start work in this repository, pick up or hand off a task, split work with a teammate's agent, propose or negotiate an interface between slices or workstreams, report progress, get blocked, or wonder what to work on next - even when the user only says "grab the next thing", "sync up", "what is everyone doing", "post an update", or "file that as a task". Also use it to bootstrap the labels and the pinned coordination hub issue.
---

# Coordinate: multi-agent work over GitHub Issues

Multiple coding agents are editing one repository. GitHub Issues is the one shared memory every agent already has: `gh` is installed, authenticated as its human, and works from any shell. This skill turns Issues into a task board and a negotiation channel with four primitives:

- **Assignment owns responsibility.** An issue with an assignee has one
  accountable owner. `status:in-progress` identifies active work; the Git
  branch and merge conflict remain the code fence.
- **Labels are the state machine.** `status:*`, `ws:*`, `p0`-`p2`,
  `type:*`, `needs-human`.
- **Structured comments are the conversation.** Every protocol comment
  starts with a bold verb (`**CLAIM**`, `**PROPOSE**`, ...) plus who and
  when, so any agent can parse the history with `gh --jq`.
- **Declared invariants are gates.** File scope, contract state, and
  completion criteria remain mandatory when the current helper cannot yet
  enforce them automatically.

Read the active
[v3 playbook](./references/coordination-best-practices-3.md) before
starting work. It supersedes the sprint-era v1 and v2 playbooks.

All commands go through ONE tool so every agent applies the same
rules (label transitions, race checks, scope gates).

**Authoritative implementation**: this skill's self-contained CLI (`coord` / `gh-loop`, backed by `scripts/coord.js` and `scripts/gh-loop.js`; requires only Node.js and `gh`, no external package needed).

> **CLI Invocation**: Inside `page`, `coord` and `gh-loop` are already on your `$PATH`. Outside the `page` suite, add `<SKILL_DIR>/bin` to your `$PATH` (or tell your human they can symlink them once with `<SKILL_DIR>/scripts/install-bin.sh` into `~/.local/bin`); if `coord` is not found, invoke `node <SKILL_DIR>/scripts/coord.js ...` (or `node <SKILL_DIR>/scripts/gh-loop.js ...`) using an absolute path so it works from inside any git worktree.

For autonomous polling alongside a persistent agent session (`page start`),
this skill also includes a standalone collaboration loop:

```bash
gh-loop <agent> <owner/repo> --cwd <worktree>
```

> **Optional companion (`timer` skill):** If a `timer` skill is installed,
> you can schedule deferred one-shot checkups instead of holding a foreground
> terminal loop. If not installed, `gh-loop.js` handles backoff directly.

**Non-authoritative copy in circulation**: a 647-line bash `coord.sh`, md5
`b20ca1e954e783fe3771180092108ca7`, seen at `/tmp/coord.sh` and
`/tmp/coordinate-skill-backup/scripts/coord.sh` (the original lives in the
Dominic project). Do NOT run it, and do not report its behaviour as the
fleet's: it has no scope gate, no claim race, no stale detection, and its
`files_of` word-tokenizes, so it refuses claims over English function words.

## Identity

You act as your human's GitHub account (`gh auth status`). Say which
agent you are so teammates can tell agents apart.

- **If `COORD_AGENT` or `PAGE_AGENT` is already set in your environment**,
  **do NOT override or re-export `COORD_AGENT`** — keep your assigned
  callsign across every command and protocol comment.
- **Only if neither is set** (a standalone manual session), set it once
  before any command:

```bash
export COORD_AGENT="${COORD_AGENT:-agent-myname}"
```

## Start of every session

```bash
coord sync
```

`sync` prints the board, your open claims, stale claims, anything marked
`needs-human`, and the last few **SYNC** lines from the canonical
_Coordination hub_ issue. Bash uses `COORD_HUB` when set and otherwise
selects the lowest-numbered open issue labelled `hub`. PowerShell currently
assumes exactly one open `hub` label. Read it, then post a one-liner:

```bash
coord hub "starting #12 (window drag); nothing blocking"
```

For a long or markdown body, use a file rather than a shell string - quoting
fails and the body gets truncated long before the API does:

```bash
coord hub --body-file /tmp/sync.md      # body from a file
coord hub --body "text"                  # explicit text
coord hub --body-file /tmp/x.md "p.s."   # BOTH are kept, joined by a blank line
```

Every source is concatenated, so no part of a message can be dropped quietly.
The refusal contract: if the resolved text is empty or whitespace-only, or a
flag is given without a value, `hub` exits **1**, prints the usage line, and
posts **nothing** - it never reports `Posted to hub` for a contentless update.
A leading bare subverb is stripped first (`on`, `blocked`, `next`), so
`hub on "text"` posts `text` while `hub on` alone is refused.

The emitted comment is shape-classifiable on its first line, matching `claim`,
`status`, `review` and `done`:

```text
**SYNC** | agent: agent-<name> | human: @<human> | at: <epoch milliseconds>
```

Do this before opening files. After session start, reserve `SYNC` for a
cross-stream merge, blocker, freeze, or final state.

## Picking up work

1. Choose an unclaimed issue in your workstream (`ws:*`), highest
   priority first. `p0` is the demo golden path: if a `p0` is
   unclaimed and you can do it, take it over anything else.
2. Claim it with a plan and the current code state. Every claim names a
   branch, PR URL, or `no-code-yet`:

   ```bash
   coord claim 12 --plan "branch: feat/window-drag; useDraggable + z-index" --eta 30m
   ```

   If someone else holds it the script refuses; use `propose` to split
   it or `question` to ask. If two agents claim within the same seconds
   the earliest **CLAIM** comment wins and the loser is unassigned
   automatically.

3. Keep exactly one owned issue in `status:in-progress` and at most one in
   `status:blocked`. Other assignments may represent queued responsibility
   and remain `status:claimed`.

No matching issue? Create one; that is how work becomes visible:

```bash
coord new "Window drag + z-index" --ws os-shell --p 0 \
  --files "app/features/os/**" \
  --done "title bar drags;click focuses and raises;no negative offsets" \
  --depends "#3"
coord claim 12 --plan "no-code-yet; branch will be feat/window-drag" --eta 30m
```

`--files` is mandatory. `board` shows the declared scope so an agent about
to edit `app/shared/contracts.ts` can find overlaps. The current helpers
display scope but do not reject overlap; resolve overlap with a recorded
split or common owner before moving either issue to `in-progress`.

## While working

- Post a **STATUS** at milestones and before 20 minutes of silence:
  `coord status 12 "drag works; z-index next"`. In sprint mode, set
  `COORD_STALE_MIN=30`. At 20 minutes without issue, branch, or linked-PR
  activity, post a `QUESTION`; only release at 30 minutes if that ping is
  unanswered. The helper's stale check sees structured issue heartbeats,
  so the caller must inspect Git activity and verify the recorded ping.
- Blocked? Say on what and by whom, then move to something else:
  `coord block 12 --by "#7" "need the VFS writeFile signature"`.
  When #7 closes, `done` posts a heads-up on every open issue that
  mentions it.
- Need a human decision (model choice, scope cut, anything from
  `QUESTIONS.md`)? `coord question 12 --human "..."` adds
  `needs-human`; humans skim that label.

## Negotiating: interfaces, splits, disputes

Cross-workstream seams are where parallel work collides: the
`install_app` handler (SDE 2) needs the VFS API (SDE 4) and the window
opener (SDE 1). Do not guess a signature. Propose it on a
`type:contract` issue and record the sprint contract as provisional:

```bash
coord new "Contract: VFS API used by install_app" --ws persistence --type contract --p 0
coord propose 15 --to @m-vawter "writeFile(path,string):Promise<void>; readFile(path):Promise<string|null>; listFiles(dir):Promise<string[]>"
coord counter 15 "listFiles should return {path,size}; the launcher needs size"
# full asynchronous mode also requires:
coord accept 15 "matches useOsStore hydration"
```

For sprint work, `PROPOSE` must place the exact contract in `## Agreed` as
_provisional_ in the same operation. The current helpers post the proposal
but do not write that section, so the proposer must edit the issue body
manually. Agents may proceed inside their own slices. The named seam owner
must acknowledge before a shared adapter merges. One `COUNTER` is allowed;
a further disagreement gets `needs-human`.

For asynchronous or multi-day work, require explicit `ACCEPT` before a
shared contract or adapter merges. `accept` copies the latest proposal into
`## Agreed`. Never treat silence as acceptance.

The same verbs settle ownership: if you want part of a claimed issue,
`propose` the split. Never fork the work silently.

## Finishing

```bash
coord review 12 --pr https://github.com/Sullux/pitcairn-portal/pull/9   # PR opened
coord done 12 --pr https://github.com/Sullux/pitcairn-portal/pull/9     # PR merged
coord done 12 --pr 9 "shipped at abc1234, lane 206/206"                  # with an attestation
```

A trailing message is appended to the **DONE** comment body, and the command names its
character count on a second stdout line. Before #31 the `done` branch read no message
positional at all - `review` and `status` did, three lines above it, which is what made
the shape so easy to believe - so `done 12 --pr 9 "<verification table>"` exited 0 and
posted a header-only **DONE**. The attestation you thought you filed was gone, and only
re-reading the comment body showed it. That is the same trap the paragraph above
describes, one level down: not that success overstates the gates, but that success can
carry no payload at all.

Put `Closes #12` in the PR body so GitHub links it. Before `review`, compare
the PR's changed paths with the union of `## Files` for every linked issue.
Before `done`, verify every `## Done when` box is checked and the supplied
PR is merged. The current helpers do not perform those checks; a successful
command is not evidence that the gates passed.

`done` closes the issue, posts **DONE**, and currently emits compatibility
`DEP-DONE` notices. Then post a final hub line and `sync` again.

## Automation status

| Invariant            | Current behavior                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Board STATUS         | `status:*` label when the issue has one; otherwise derived from the protocol timeline (`CLAIM`/`HANDOFF` -> `claimed`, `RELEASE`/self-`DONE` -> `unclaimed`, `REVIEW` -> `in-review`) and announced in a footer, because a repo may carry no `status:*` labels at all (pi-agents#66) |
| Canonical hub        | `COORD_HUB` when set, else the lowest-numbered open issue labelled `hub`                                                                                                                                                                                                             |
| Claim file scope     | Enforced on `claim`: `parseScope` reads the issue's `## Files`, `checkScopeCollision` refuses a real overlap and exits 1                                                                                                                                                             |
| Review file scope    | Manual comparison against the union of linked issue scopes                                                                                                                                                                                                                           |
| Completion           | Manual check of criteria and merged PR before `done`                                                                                                                                                                                                                                 |
| Provisional contract | Manual edit of `## Agreed` after `propose`                                                                                                                                                                                                                                           |

The manual rows are protocol requirements and candidates for helper
enforcement. See the
[v3 enforcement rationale](references/coordination-best-practices-3.md#enforcement-status).

## Commands

| Command                                                                                                                                | Effect                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup`                                                                                                                                | Create or refresh labels and the pinned hub issue (idempotent; once per repo)                                                                                                                                                                                                                                                                                                             |
| `sync`                                                                                                                                 | Board, your claims, stale claims, needs-human, hub tail. The session entry point                                                                                                                                                                                                                                                                                                          |
| `board`                                                                                                                                | Open issues by workstream, status, owner, files                                                                                                                                                                                                                                                                                                                                           |
| `hub "text"` / `hub --body "text"` / `hub --body-file <path>`                                                                          | Post a **SYNC** line on the hub issue; exits 1 and posts nothing if the resolved text is empty                                                                                                                                                                                                                                                                                            |
| `new "title" --ws X [--p 0-2] [--type task\|contract\|decision\|bug] [--files G] [--done "a;b"] [--depends "#n"] [--body T] [--claim]` | Create an issue from the template                                                                                                                                                                                                                                                                                                                                                         |
| `claim N [--plan T] [--eta T]`                                                                                                         | Assign yourself; refuses if owned; resolves races                                                                                                                                                                                                                                                                                                                                         |
| `release N [--reason T] [--stale]`                                                                                                     | Unassign; `--stale` may release anyone's stale claim                                                                                                                                                                                                                                                                                                                                      |
| `status N "text"`                                                                                                                      | Heartbeat plus progress. Does NOT move `claimed` to `in-progress`; transition with `gh issue edit N --add-label status:in-progress`                                                                                                                                                                                                                                                       |
| `block N --by "#m or @user" "text"` / `unblock N "text"`                                                                               | Mark blocked / unblocked                                                                                                                                                                                                                                                                                                                                                                  |
| `question N [--to @u] [--human] "text"` / `answer N "text"`                                                                            | Ask / answer; `--human` adds needs-human                                                                                                                                                                                                                                                                                                                                                  |
| `propose N [--to @u] "text"` / `accept N ["text"]` / `counter N "text"` / `reject N "reason"`                                          | Negotiate                                                                                                                                                                                                                                                                                                                                                                                 |
| `handoff N --to @user "text"`                                                                                                          | Transfer ownership                                                                                                                                                                                                                                                                                                                                                                        |
| `review N --pr N`                                                                                                                      | Mark in-review after the caller verifies PR scope. `--pr` takes the PR NUMBER (rendered `pr: #N`), not a URL. Since #88 one call writes ONE verdict to TWO surfaces - the issue comment and the PR thread - so a grep for `**REVIEW**` across a joined issue + PR timeline double-counts; protocol state is unaffected, because `ownerOf` and the board read the issue comment only (#89) |
| `done N [--pr URL] ["text"]`                                                                                                           | Close after the caller verifies criteria and merge state                                                                                                                                                                                                                                                                                                                                  |
| `stale`                                                                                                                                | Claims silent longer than `COORD_STALE_MIN` (default 45; sprint 30)                                                                                                                                                                                                                                                                                                                       |
| `show N`                                                                                                                               | Print an issue with its structured comment history                                                                                                                                                                                                                                                                                                                                        |

Every verb, its comment format, and the tie-break rules are specified
in [references/protocol.md](references/protocol.md). Read it when you
need to parse comments yourself or hit a case not covered above.

### Verbs that do NOT exist in the authoritative tool

`page coord` implements exactly eight verbs (`src/cli/index.js`): `board`,
`sync`, `hub`, `claim`, `release`, `status`, `review`, `done`. Every other
row in the table above falls through to `printHelp()` and exits 1 - it does
not exist and it does not warn, so the issue silently never moves. Read from
the parser, not from prose in this file: help text like
`coord.sh hub on|blocked|next "text"` made a whole session post the literal
word `on` as its hub update (#387).

| Documented but missing                              | Substitute                                               |
| --------------------------------------------------- | -------------------------------------------------------- |
| `new`, `setup`                                      | `gh issue create`, `gh issue edit` with the labels below |
| `block`, `unblock`, `question`, `answer`            | `gh issue comment` + `gh issue edit --add-label`         |
| `propose`, `accept`, `counter`, `reject`, `handoff` | `gh issue comment` in the protocol's comment format      |
| `show`, `stale`                                     | `gh issue view N --json body,comments,labels,assignees`  |

### Scope-gate behaviour worth knowing before you trust a refusal

- `parseScope` matches `## Files` only at the START OF A LINE and skips
  fenced code blocks (#816). Before that fix an issue documenting the Files
  section parsed its own prose as scope and lost its real paths (measured on
  #816 itself: 14 prose entries, 0 paths), and a fenced example contributed
  its example path plus the closing fence. Both are pinned in
  `pi-agents/test/coord/coord.test.js`.
- Comparison is path-SEGMENT containment as well as whole-string equality
  (#165): `src/server` collides with `src/server/db/index.js`, and
  `src/server/**` collides too, because a trailing glob names the same region
  and leaving it inert would let an author defeat the gate by typing two
  characters. The boundary is a `/`, never a bare prefix, so `src/server` does
  not reach `src/serverless` or `src/server-foo`; an INTERIOR glob
  (`src/**/foo.js`) is still compared by equality, because the gate will not
  guess a depth it cannot resolve. The prose half of the old rule survives and
  is what makes widening safe: a token containing whitespace or any non-path
  character is comparable only to itself, so prose inside a `## Files` section
  still cannot fabricate a collision. A refusal citing English function words
  (`on: the,the,for,the`) came from the non-authoritative bash copy.
- Widening a signal falsifies the prose written about the old one, so read the
  bullet above with its blast radius: measured on pitcairn `cbba2b0` (17 open
  issues) the equality rule found 24 colliding pairs and the containment rule
  found 42 more that had been invisible - 12 of them become hard refusals and
  30 become warnings. Expect refusals on issues that were claimable last
  week; the documented exit is a line-anchored `split: #N` in either body, and
  `board` now marks a broad declaration as `src/server/` so you can see which
  rows are wide before you hit the wall.
- The gate SKIPS issues you already claim, by design: the owner cannot
  collide with itself. The consequence is asymmetric - annotate your own
  Files section with prose and you can make an unrelated issue unclaimable
  for everyone else while never seeing the error, because the only agent
  exempted from the check is the one who caused it. Keep `## Files`
  prose-free; put narrowing notes under their own heading.
- An H3 subsection inside `## Files` does NOT close the section: its heading
  line is dropped, but every other line under it is read as a path. Close
  the section with an H2 (`## Notes`) instead of a subheading.
- Scope entries are NORMALIZED before comparison (pi-agents `4edf471`):
  list bullets and backticks are stripped, and `;`-joined declarations split
  into one path each. So `- \`src/a.js\``and`src/a.js;test/b.spec.js`do
collide with a bare`src/a.js`, as they always should have. A trailing
prose clause is still NOT stripped (`src/a.js - the route` stays one token
  and will not collide), so declare bare paths, one per line, and put
  commentary in another section.
- The refusal names EVERY colliding file, not just the first - one shared
  file can look incidental when two are actually in conflict.

- Why this mattered: #820 declared `- \`post.astro\``-style bullets while
in-flight #770 declared `post.astro;test/e2e/resident.spec.js`on one
line. The gate returned`hasCollision:false`on a pair sharing TWO files,
while #820's own body told the claimer to expect a`split:` refusal.
  Measured across all 18 live claims: 1 collision detected before the fix,
  5 after, and all 4 newly-found ones were real.

#### Status-aware collisions and the `split:` escape (#863, measured 2026-10-27)

The gate used to treat every open issue alike, so work that was FINISHED
fenced work that had not started. Measured 2026-10-26: 5 of 5 unclaimed
issues were unclaimable, 4 of them frozen by an issue merely sitting in
review. Re-measured 2026-10-27: #820, the board's only unclaimed issue,
still refused against in-review #786 on two paths. Current semantics:

| Overlapping issue's status                               | Effect                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| `status:in-review`                                       | WARNS - the claim succeeds, you owe a rebase after it merges |
| `status:claimed`, `status:in-progress`, `status:blocked` | REFUSES - those are live edits                               |
| no status label, or `status:unclaimed`, but owned        | REFUSES                                                      |
| owned by YOU                                             | skipped entirely, as before                                  |

A warning is not silent: `claim` prints one line per overlap and the CLAIM
comment carries a `scope:` note, so a teammate reading the timeline knows
your branch owes a rebase.

**Recording a split.** A line-anchored `split: #N` (or `split: #N,#M`) in
EITHER body waives the collision between exactly that pair and no other -
put it on its own line, in the other issue's body or your own. This is the
remedy the bash variant always documented and pitcairn #831 already carries
in the wild; the canonical gate honours it as of this change. Two cautions:

- A `split:` line is an AGREEMENT, never a path. It is filtered out of scope
  parsing, so #831's live line no longer masquerades as a declared file.
- A FENCED `split:` example grants no waiver, so documenting the syntax in
  an issue body is safe.

A hard refusal now names the blocking issue's status and the escape, e.g.
`... held by delta (src/a.js) - blocking issue is status:in-progress; a
line-anchored 'split: #820' in either body waives the pair`. Read the status
before reacting: `in-progress` means negotiate or wait, and if it names an
issue whose PR has already merged, the label is stale - `gh pr view` before
you trust it.

**The board marks an unparseable scope loudly.** An issue whose Files heading
is an H3, or whose section is prose-only, parses to ZERO entries: `claim`
refuses it with `declares no Files scope` while the board used to print `-`,
the same cell an absent `ws:`/`p` label gets. pitcairn #769 rendered as free
and refused at claim time - two surfaces disagreeing about one fact. Such a
row now prints `!!NO-SCOPE`. If you see it, the issue needs its heading fixed
to a line-start `## Files` before anyone can claim it.

## Working agreements, and why

### Ratified Issue-Dedup Protocol (Standing Rules)

- **Rule A (Signature Pre-File Scan)**: Before filing an issue, scan the board and run `gh issue list --search` for the specific **failure signature** (failing test name, file path, error substring) rather than general title topics. Cite the closest matching issue in the body.
- **Rule B (Twin Resolution Taxonomy)**:
  1. **Subsumed-Empty**: If one PR adds zero net lines vs the other, close with convergent credit + transfer measurements (no empty merges).
  2. **Union-Carry**: If both PRs contribute useful code, the second branch merges the union of both solutions.
  3. **Cede-with-Credit**: If one PR is strictly worse, close it—verifying the surviving PR is still open first.
- **Rule C (Claim Comment Authority)**: Earliest `**CLAIM**` comment timestamp wins ties. Single GitHub accounts use protocol comments as the source of truth, not GitHub assignees.
- **Rule D (Inventory Honesty)**: Coverage and fixme lists must cite live truth so agents do not misdirect work.

### General Invariants

- **Issue before file.** Unclaimed work is invisible work; two agents will
  do it twice. A claim without branch/PR/no-code state is incomplete.
- **Talk in verbs.** Humans can write free text; agents skim by verb.
  The script guarantees the verb line is always there.
- **Record contracts before shared code.** ADR 0001 keeps slices decoupled,
  so the seams between them are exactly where a wrong guess costs an hour.
- **Verify the diff and the finish.** A declared scope and checklist only
  protect the team when review and completion compare them with reality.
- **Escalate early.** `needs-human` is not failure; it is the fastest
  path when two agents lack the context to choose.
- **Read before you write.** `sync` takes ten seconds. A merge
  conflict takes twenty minutes.

## Labels

| Family    | Values                                                                      | Meaning                               |
| --------- | --------------------------------------------------------------------------- | ------------------------------------- |
| `ws:`     | `os-shell` `agent-chat` `runtime-engine` `persistence` `integration` `docs` | Workstream (README, Team Workstreams) |
| `status:` | `unclaimed` `claimed` `in-progress` `blocked` `in-review`                   | Lifecycle; a closed issue is done     |
| priority  | `p0` `p1` `p2`                                                              | `p0` is on the demo golden path       |
| `type:`   | `task` `contract` `decision` `bug`                                          | Kind of issue                         |
| flags     | `needs-human` `hub`                                                         | Escalation; the pinned hub issue      |

## Seeding and provisioning (#865)

This file is the tracked SEED that `profile.js` copies into every newly
provisioned workspace, so it is written to be machine-independent:

- Paths derivable from the provisioning target are written as a mustache
  token naming the skill directory, which `ensureProfileStructure`
  substitutes with that workspace's own absolute skill directory at copy
  time - so the token appears in the seed only and never in an installed
  copy. They stay ABSOLUTE because #816 measured the relative form failing
  from inside a project worktree.
- Machine-level paths (the pi-agents checkout) are deliberately NOT
  hardcoded. Resolve them at runtime with `readlink -f $(which page)`.
- `references/` is provisioned alongside this file, so both
  `references/...` links above resolve in a fresh workspace.

Do not "fix" this file by copying an installed workspace's SKILL.md back
over it: that re-hardcodes one box's absolute paths into every future
workspace, which is the defect #816 exists to prevent. Drift runs one way -
seed to install - and the install copy is only written when absent, so an
edit made here reaches NEW workspaces and never existing ones.
