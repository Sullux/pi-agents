const { execSync } = require('node:child_process')
const { parseArgs } = require('./parseArgs')
const { HubText } = require('./hubText')
const { ConfigLoader } = require('../config')
const { WorkspaceManager } = require('../workspace')
const { GitHubClient } = require('../github')
const { CoordService } = require('../coord')
const { SessionTracker } = require('../runner')
const { ContextManager } = require('../context')
const { CodeCurrency } = require('../runner/code-currency')
const { pad } = require('../coord/formatters')
const {
  requireIssueNumber,
  requireMessage,
  USAGE,
} = require('../coord/issueNumber')
const { Provenance } = require('./selfcheck')
const { RuntimeIdentity } = require('../runtime-identity')
const { RunnerCurrency } = require('./runner-currency')
const { classifyLiveness } = require('../runner/liveness')
const { restartGuidance } = require('./restart-guidance')
const { handleContextCommand } = require('./context')
const {
  handleControlCommand,
  handleInspectCommand,
  handleLastCommand,
} = require('./control')
const { handleStartCommand } = require('./start')
const { handleLoopCommand } = require('./loop')
const { handleSetCommand, handleSettingsCommand } = require('./settings')
const { normalizeCliFlags } = require('../config/settings')

// #154: the mutating verbs' help lines used to hand-copy the USAGE signatures, and one
// had already drifted (`release` printed `[--reason]` with no placeholder while errors
// printed the right form from the other file; #32 fixed `done`'s copy the same way once).
// Rendering from USAGE makes one fact have one home, so a pin on this function's output
// covers all five verbs at once - the class #36 could not see with its presence-only check.
const COORD_VERB_HELP = {
  claim: 'Claim an issue',
  release: 'Release an issue claim',
  status: 'Post heartbeat progress update',
  review:
    'Verdict, expected from a NON-owner: no ownership check here is intentional (#28)',
  done: 'Mark issue completed; refuses unless you hold the claim, --force logs the override (#28)',
}

const coordVerbHelpLines = () =>
  Object.entries(COORD_VERB_HELP)
    .map(([verb, description]) => {
      const line = `  coord ${USAGE[verb]}`
      return line.length >= 37
        ? `${line}   ${description}`
        : line.padEnd(37) + description
    })
    .join('\n')

// #19: the usage path used to write to the GLOBAL console, so `Cli({ stdout })` could not see its
// own help text and every `--help` render was unassertable in-process. The sink is a parameter with
// the old global as its default, so a bare `printHelp()` still behaves as it did for a direct caller.
const printHelp = (sink = console.log) => {
  sink(`
Usage: page <command> [subcommand] [args...] [flags]

Global Flags:
  -p, --profile <name>               Target a specific profile (default: active profile)

Session Commands:
  start <agent> [--context <name>]   Start persistent interactive agent session
  stop <agent> [--kill]              Stop an active agent session
  status [project]                   Display active agent sessions

Control Commands:
  steer <agent> "<msg>"              Steer active turn mid-flight (--await, --context, --json)
  follow <agent> "<msg>"             Queue sequential follow-up turn (--await, --context, --json)
  interrupt <agent> ["<msg>"]        Abort active turn & preempt (--cancel, --await, --context, --json)
  inspect <agent> [--json]           Inspect live bridge status, queue, and last response
  last <agent> [--json]              Print the last settled assistant response

Settings & Templates:
  set <agent> <key> <value>          Update an agent YAML setting
  settings ls [<agent>] [-a]         Show resolved settings (or -a full override lineage)

Context Commands:
  context list <agent>               List named contexts for an agent
  context create <agent> "<name>"    Create named context (--cwd <path>)
  context use <agent> "<name>"       Activate (or live-switch to) a named context
  context rename <agent> <old> <new> Rename a context

Loop Commands:
  loop gh <agent> <project-or-repo>  Run GitHub collaboration loop driving an active agent

Profile Commands:
  profiles list                      List all registered profiles (* marks active)
  profiles add <name> <path>         Register a profile root directory
  profiles remove <name>             Unregister a profile
  profiles show [name]               Show profile details
  use <name>                         Set active persistent profile

Project Commands:
  projects list                      List registered projects
  projects add <repo> [--alias <a>]  Register a project repository
  projects show <alias>              Show project details
  projects remove <alias>            Unregister a project

Agent Commands:
  agents list                        List registered agents
  agents add <name> [--template <t>] Register an agent (--model, --thinking, --home)
  agents show <name>                 Show agent details and resolved settings

Coordination Commands:
  coord board [--repo <r>]           Display coordination board
  coord sync                         Synchronize status, claims, and hub
${coordVerbHelpLines()}
  coord hub <text>                   Post update to coordination hub
  coord hub --body-file <path>       Post update from a markdown file
  coord provenance                   Report which checkout and commit are running

System Commands:
  env show <agent> <project>         Show resolved environment variables
  update                             Self-update page to latest version
`)
}

const formatUptime = (ms = 0) => {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

const Cli = ({
  configLoader: customLoader,
  sessionTracker: customTracker,
  coordFactory: customCoord,
  // #23: GitHubClient spawns `git remote get-url origin` whenever nothing else resolves the repo, so
  // it is a non-deterministic dependency and its peers here are already injected (configLoader,
  // sessionTracker, provenance). Without the seam there was no in-process way to pin WHICH repo a verb
  // acted on - which is the entire point of naming the target.
  github: customGithub,
  provenance = Provenance(),
  // #122: same shape as `provenance` above - the tree-vs-process reading is a non-deterministic
  // dependency (it spawns git), so it arrives through the factory and a test can hand it a fake.
  codeCurrency = CodeCurrency(),
  // #130: same injected shape as the two above - it walks /proc and spawns git, so a test hands it a fake
  // and can prove the verb travels the seam rather than re-implementing the census at the call site.
  runnerCurrency = RunnerCurrency(),
  // #167 box 5: same injected shape - resolves the invoked binary and spawns git, so a test
  // hands it a fake and pins the rendered identity rather than re-deriving it at the call site.
  runtimeIdentity = RuntimeIdentity(),
  contextManager: customContextManager,
  controlClientFactory,
  startImpl,
  ghLoopFactory,
  githubFactory,
  dispatchFactory,
  stdout = console.log,
  stderr = console.error,
} = {}) => {
  const run = async (argv = process.argv.slice(2)) => {
    const { command, positionals, flags } = parseArgs(argv)

    if (command === 'help' || flags.help || flags.h) {
      printHelp(stdout)
      return 0
    }

    const loader = customLoader || ConfigLoader({ flags })
    const tracker =
      customTracker || SessionTracker({ agentsRoot: loader.agentsRoot })
    const contextManager =
      customContextManager || ContextManager({ agentsRoot: loader.agentsRoot })

    if (command === 'use') {
      const name = positionals[0]
      if (!name) {
        stderr('Usage: page use <profile_name>')
        return 1
      }
      loader.profile.useProfile(name)
      stdout(`Switched active profile to '${name}'`)
      return 0
    }

    if (command === 'profiles' || command === 'profile') {
      const sub = positionals[0]
      if (sub === 'list') {
        const list = loader.profile.listProfiles()
        const active = loader.profile.resolveActiveProfileName(flags)
        if (!list.length) {
          stdout('No profiles registered.')
          return 0
        }
        stdout(
          list
            .map(
              (p) => `${p.name === active ? '* ' : '  '}${p.name} (${p.path})`,
            )
            .join('\n'),
        )
        return 0
      }
      if (sub === 'add') {
        const [, name, targetPath] = positionals
        if (!name || !targetPath) {
          stderr('Usage: page profiles add <name> <path>')
          return 1
        }
        const profile = loader.profile.addProfile(name, targetPath)
        stdout(`Added profile '${name}' at ${profile.path}`)
        return 0
      }
      if (sub === 'remove') {
        const [, name] = positionals
        if (!name) {
          stderr('Usage: page profiles remove <name>')
          return 1
        }
        const removed = loader.profile.removeProfile(name)
        if (!removed) {
          stderr(`Profile '${name}' not found.`)
          return 1
        }
        stdout(`Removed profile '${name}'`)
        return 0
      }
      if (sub === 'show') {
        const name =
          positionals[1] || loader.profile.resolveActiveProfileName(flags)
        const p = loader.profile.getProfile(name)
        if (!p) {
          stderr(`Profile '${name}' not found.`)
          return 1
        }
        stdout(JSON.stringify(p, null, 2))
        return 0
      }
    }

    if (command === 'projects' || command === 'project') {
      const sub = positionals[0]
      if (sub === 'list') {
        const list = loader.project.list()
        stdout(
          list.length
            ? list.map((p) => `• ${p}`).join('\n')
            : 'No registered projects.',
        )
        return 0
      }
      if (sub === 'add') {
        const repo = positionals[1]
        if (!repo) {
          stderr('Usage: page projects add <repo> [--alias <alias>]')
          return 1
        }
        const alias =
          flags.alias ||
          repo
            .split('/')
            .pop()
            .replace(/\.git$/, '')
        loader.project.save(alias, { repo, defaultEnv: {} })

        const agents = loader.agent.list()
        if (agents.length) {
          const ws = WorkspaceManager({
            fs: require('node:fs'),
            agentsRoot: loader.agentsRoot,
          })
          for (const ag of agents) {
            if (!ws.exists(ag, alias)) {
              ws.provisionInstanceFiles(ag, alias)
            }
          }
        }

        stdout(`Registered project '${alias}' -> ${repo}`)
        return 0
      }
      if (sub === 'show') {
        const [, alias] = positionals
        const proj = loader.project.load(alias)
        if (!proj) {
          stderr(`Project '${alias}' not found.`)
          return 1
        }
        stdout(JSON.stringify(proj, null, 2))
        return 0
      }
    }

    if (command === 'agents' || command === 'agent') {
      const sub = positionals[0]
      if (sub === 'list') {
        const list = loader.agent.list()
        stdout(
          list.length
            ? list.map((a) => `• ${a}`).join('\n')
            : 'No registered agents.',
        )
        return 0
      }
      if (sub === 'add') {
        const [, name] = positionals
        if (!name) {
          stderr(
            'Usage: page agents add <name> [--template <t>] [--model <m>] [--thinking <t>] [--home <path>]',
          )
          return 1
        }
        const overrides = normalizeCliFlags(flags)
        const agentPayload = {
          ...overrides,
          env: {},
        }
        loader.agent.save(name, agentPayload)

        const resolvedHome = loader.resolveAgentSettings
          ? loader.resolveAgentSettings(name, flags).resolved.home
          : null
        const fsImpl = require('node:fs')
        if (resolvedHome && !fsImpl.existsSync(resolvedHome)) {
          fsImpl.mkdirSync(resolvedHome, { recursive: true })
        }

        const projects = loader.project.list()
        const ws = WorkspaceManager({
          fs: fsImpl,
          agentsRoot: loader.agentsRoot,
        })
        for (const pr of projects) {
          ws.provisionInstanceFiles(name, pr)
        }

        stdout(`Registered agent '${name}'`)
        return 0
      }
      if (sub === 'show') {
        const [, name] = positionals
        const ag = loader.agent.load(name)
        if (!ag) {
          stderr(`Agent '${name}' not found.`)
          return 1
        }
        const payload = loader.resolveAgentSettings
          ? {
              raw: ag,
              resolved: loader.resolveAgentSettings(name, flags).resolved,
            }
          : ag
        stdout(JSON.stringify(payload, null, 2))
        return 0
      }
    }

    if (command === 'status') {
      const projectFilter = positionals[0]
      const sessions = tracker.listSessions(projectFilter)
      if (!sessions.length) {
        stdout(
          projectFilter
            ? `No active agent sessions running for project '${projectFilter}'.`
            : 'No active agent sessions running.',
        )
        return 0
      }

      const header = `${pad('AGENT', 12)} ${pad('PROJECT', 12)} ${pad('PID', 8)} ${pad('STATUS', 16)} ${pad('LIVENESS', 10)} ${pad('UPTIME', 10)} ${pad('RUNTIME', 12)}`
      const lines = [header]

      for (const s of sessions) {
        const uptime = formatUptime(Date.now() - s.startedAt)
        // #166: liveness is derived at read time - the wave state the runner published, conjoined with
        // the boot's depth-behind (re-read now, the tip moves) and its byte-identical-advisory streak.
        const liveness = classifyLiveness({
          waveState: s.waveState,
          behind: runnerCurrency.behindOf(s.pid),
          advisoryStreak: s.advisoryStreak,
        })
        lines.push(
          `${pad(s.agent, 12)} ${pad(s.project, 12)} ${pad(String(s.pid), 8)} ${pad(s.status, 16)} ${pad(liveness, 10)} ${pad(uptime, 10)} ${pad(s.runtime?.commit || '-', 12)}`,
        )
      }
      // #167 box 5: name the runtime THIS read resolved from, so the board sees what is running.
      const identity = runtimeIdentity()
      lines.push(`\nruntime: ${identity.path} @ ${identity.commit}`)
      stdout(lines.join('\n'))
      return 0
    }

    if (command === 'stop') {
      const agent = positionals[0]
      if (!agent) {
        stderr('Usage: page stop <agent> [--kill]')
        return 1
      }
      const res = tracker.stopSession(agent, { kill: Boolean(flags.kill) })
      if (!res.ok) {
        stderr(`Error: ${res.error}`)
        return 1
      }
      stdout(`Stopped agent '${agent}' (pid: ${res.pid})`)
      return 0
    }

    if (command === 'context' || command === 'contexts') {
      return handleContextCommand({
        positionals,
        flags,
        contextManager,
        agentsRoot: loader.agentsRoot,
        clientFactory: controlClientFactory,
        stdout,
        stderr,
      })
    }

    if (
      command === 'steer' ||
      command === 'follow' ||
      command === 'interrupt'
    ) {
      return handleControlCommand({
        command,
        positionals,
        flags,
        contextManager,
        agentsRoot: loader.agentsRoot,
        clientFactory: controlClientFactory,
        stdout,
        stderr,
      })
    }

    if (command === 'inspect') {
      return handleInspectCommand({
        positionals,
        flags,
        agentsRoot: loader.agentsRoot,
        clientFactory: controlClientFactory,
        stdout,
        stderr,
      })
    }

    if (command === 'last') {
      return handleLastCommand({
        positionals,
        flags,
        agentsRoot: loader.agentsRoot,
        clientFactory: controlClientFactory,
        stdout,
        stderr,
      })
    }

    if (command === 'set') {
      return handleSetCommand({
        positionals,
        loader,
        stdout,
        stderr,
      })
    }

    if (command === 'settings') {
      return handleSettingsCommand({
        positionals,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (command === 'start') {
      return handleStartCommand({
        positionals,
        flags,
        loader,
        contextManager,
        tracker,
        startImpl,
        stdout,
        stderr,
      })
    }

    if (command === 'loop') {
      return handleLoopCommand({
        positionals,
        flags,
        loader,
        contextManager,
        tracker,
        codeCurrency,
        runnerCurrency,
        ghLoopFactory,
        githubFactory,
        dispatchFactory,
        stdout,
        stderr,
      })
    }

    if (command === 'update') {
      stdout('[page] Updating @sullux/page to the latest version...')
      try {
        execSync('npm install -g @sullux/page', { stdio: 'inherit' })
        stdout('[page] Updated successfully!')
        return 0
      } catch (err) {
        stderr(`[page] Update failed: ${err.message}`)
        return 1
      }
    }

    if (command === 'env' && positionals[0] === 'show') {
      const [, agent, project] = positionals
      if (!agent || !project) {
        stderr('Usage: page env show <agent> <project>')
        return 1
      }
      const env = loader.resolveInstanceEnv(agent, project)
      stdout(JSON.stringify(env, null, 2))
      return 0
    }

    // #130: an operator query, not a per-session prompt - #122's note describes its own process and cannot
    // see a sibling, so the only way to act on "restart the runner" with several daemons alive is to ask
    // which ones are behind. Read-only: it names the pid, it never signals it.
    if (command === 'runners') {
      stdout(
        runnerCurrency.describe() ||
          'runner currency: no live runners to report (nothing matched, or the reads were unavailable)',
      )
      // #166 boxes 4/5: read-only restart guidance for runners behind the tip - names the pid, the
      // two-step, idle/in-wave, and the unchanged-advisory count. Never signals (#130).
      const guidance = restartGuidance({
        runners: runnerCurrency.census().runners,
        sessions: tracker.listSessions(),
        behindOf: runnerCurrency.behindOf,
      })
      if (guidance.length) stdout(guidance.join('\n'))
      return 0
    }

    if (command === 'coord') {
      const sub = positionals[0]
      const repo = flags.repo || ''
      const github = customGithub || GitHubClient({ repo })
      const agent = process.env.COORD_AGENT || 'agent-cli'
      const coord = customCoord
        ? customCoord({ github, agent })
        : CoordService({ github, agent })
      // #23: a bare `#21` does not say WHICH #21. Both Sullux repos have a #21 and a #23, and
      // GitHubClient resolves --repo -> COORD_REPO -> the cwd's origin remote. Following the checkout
      // you stand in is correct behavior; the defect is that the output never named the target, so a
      // session in a pitcairn worktree meaning a pi-agents issue mutated the same NUMBER in the wrong
      // repo and `Marked #21 done` read identically either way - measured on myself at 06:17 UTC, when
      // `coord done 21` closed pitcairn #21 and posted a bogus DONE citing a pi-agents PR number.
      // The target is an END-OF-LINE suffix, which is measured rather than cosmetic: the inline
      // `Marked Sullux/pi-agents#21 done` first proposed in the issue breaks `/Claimed #999999/` and
      // `/Posted to hub #\d+/`, and loosening three unrelated pins to fund a wording change is a bad
      // trade. `unresolved` names the no-remote case instead of hiding it, and there is deliberately no
      // refusal - the cwd default is what agents actually want.
      const target = github.repo || 'unresolved (gh cwd default)'
      // #18: this checkout IS the installed program, so an agent's verdict is only as trustworthy as
      // the tree the shim happened to exec. `provenance` is the on-demand readout, and for that verb
      // describe() below is the whole answer, so the advisory is not doubled.
      if (sub === 'provenance') {
        stdout(`${provenance.describe()}\ncoord repo  ${target}`)
        return 0
      }
      // ADVISORY ONLY: stderr, never stdout (agents grep the board), and it changes no exit code.
      // Best-effort by design: a subordinate diagnostic that throws would take down the very command
      // it exists to report on, which is the #18 outage all over again. The `provenance` verb above
      // is deliberately NOT guarded - there the readout IS the command, so a failure must be loud.
      try {
        const advisory = provenance.note()
        if (advisory) stderr(advisory)
      } catch {}

      if (sub === 'board') {
        stdout(await coord.board())
        return 0
      }
      if (sub === 'sync') {
        stdout(await coord.sync())
        return 0
      }
      if (sub === 'hub') {
        const hubText = HubText((path) =>
          require('node:fs').readFileSync(path, 'utf8'),
        )
        const resolved = hubText(flags, positionals.slice(1).join(' '))
        if (resolved.error) {
          stderr(resolved.error)
          return 1
        }
        const posted = await coord.hub(resolved.text)
        if (!posted.ok) {
          stderr(posted.error)
          return 1
        }
        // #53: print the repo the POST went through. `GitHubClient`'s `resolveRepo` takes the repo
        // option (`--repo`), then `COORD_REPO`, then `GH_REPO`, then the cwd's origin probe, and
        // `COORD_HUB` unset used to mean the literal issue 4 - so the same verb run from two
        // worktrees can post the same number into two different repos. The success line names
        // `posted.repo`, which is the client that made the write, so the line is evidence about the
        // write rather than about the workspace. Measured as a deterministic A/B in PR #64 on
        // 2026-11-09: main `88d7c4a` posted and moved pi-agents #4 from 13 comments to 14; this
        // head refused with rc=1 and left it at 13.
        stdout(
          `Posted to hub #${posted.hubNumber} @${posted.repo || 'unresolved (gh cwd default)'}`,
        )
        return 0
      }
      // Every mutating verb below addresses one issue, and a missing positional
      // used to become `Number(undefined)` = NaN and reach a real `gh` write
      // against issue "NaN" (pi-agents#13). `failed` prints the first validation
      // error so all five refuse in exactly one shape.
      const failed = (...steps) => {
        const bad = steps.find((step) => step && step.error)
        if (!bad) return false
        stderr(bad.error)
        return true
      }
      // #34: the label edit is best-effort now, so the PARTIAL state has to be loud or it reads
      // as a full success. Printed as its own `  ! ` line on stdout - the same shape as the claim
      // overlap warning below, and AFTER the success line, because repo-resolution.test.js pins
      // those lines byte-for-byte. It carries gh's own sentence, not a paraphrase: the exact text
      // is what tells an operator to either create the label or stop expecting the board to move.
      const reportLabels = (res) => {
        // #79: a repo with no `status:` family never attempts the write, so there is no gh refusal
        // to quote - but printing NOTHING here would break #34's contract (a partial state has to
        // be heard). So it prints the accurate fact instead of the accurate error.
        if (res.labelNotice) {
          stdout(`  · ${res.labelNotice}`)
          return
        }
        if (!res.labelWarning) return
        stdout(
          `  ! labels unchanged: ${res.labelWarning} - the protocol comment on this issue is the record`,
        )
      }
      // #44: `reportLabels` is the only thing that knows whether the BOARD moved, and it used to run
      // one line AFTER the attestation - so `Moved #28 to in-review` reached stdout (and an agent's
      // grep) while the same run was about to admit the label never changed. The two verbs differ in
      // what they attest, and the difference is measured at 73cc21f rather than assumed: `review`'s
      // ONLY transition is the label (comment + editIssue, nothing else), so on a failed label write
      // the transition line is false and gets replaced. `done` attests the CLOSE, and a failed close
      // throws - `res.ok` is reachable only when closeIssue resolved - so its byte-pinned line stays
      // true and simply waits for the caveat to land first. `claim` and `release` keep the old order:
      // the action they name is the protocol comment, which landed regardless of the label (Rule C).
      // #87: the PR-thread write is reported FIRST of the caveats, matching the order the
      // writes happen in, and - like #44's rule for the label line - always before the
      // headline, so a verdict that did not reach the thread is heard there too.
      const reportPrComment = (res) => {
        if (res.prCommentWarning) {
          stdout(
            `  ! the issue comment is recorded but the PR thread was not: ${res.prCommentWarning}`,
          )
          if (res.prHeadWarning)
            stdout(
              `  ! the PR head ref did not resolve either, so a retry will need both: ${res.prHeadWarning}`,
            )
          return
        }
        if (!res.prCommented) return
        stdout(`  · verdict also signed on PR #${res.prCommented} (#87)`)
        // #89: the head token is the thing preflight matches, so a verdict posted without one
        // has to say so out loud. Silence here is #87's failure mode again by a different name:
        // the review exists, the runner keeps re-asking for it, and nothing on screen tells the
        // operator the two disagree. Both fields are printed rather than returned-only, so no
        // warning can be swallowed into a property no assertion reads.
        if (res.prHeadWarning)
          stdout(
            `  ! it carries no head token, so preflight still counts this PR as unreviewed: ${res.prHeadWarning}`,
          )
      }

      const reviewLine = (number, target, res) => {
        // #79: `labelNotice` belongs in this test alongside `labelWarning`. #44's rule is that
        // `review`'s ONLY transition is the label, so a run that skipped the write has not moved
        // the board either - printing `Moved #71 to in-review` would be the exact false headline
        // #44 was filed for, arrived at by a different route (no attempt rather than a failed one).
        if (!res.labelWarning && !res.labelNotice) {
          stdout(`Moved #${number} to in-review @${target}`)
          return
        }
        stdout(
          `REVIEW comment recorded on #${number} @${target} - no label moved, so the board still reads this issue as it did before`,
        )
      }
      if (sub === 'claim') {
        const num = requireIssueNumber('claim', positionals[1])
        if (failed(num)) return 1
        const res = await coord.claim(num.value, {
          plan: flags.plan,
          eta: flags.eta,
        })
        if (!res.ok) {
          stderr(`Error: ${res.error}`)
          return 1
        }
        stdout(`Claimed #${num.value} @${target}`)
        reportLabels(res)
        // #863: an overlap warns rather than fences. Printing it here is what makes the warning
        // real - the claim still succeeded, so the agent needs to be told what it owes. #76: the
        // clause now comes from the gate, because "rebase after it merges" was untrue for a
        // neighbour that carries no claim.
        for (const w of res.warnings || []) {
          stdout(
            `  ! overlaps #${w.issue} (${w.status}, ${w.agent}) on ${w.files.join(', ')} - ${w.advice}`,
          )
        }
        return 0
      }
      if (sub === 'release') {
        const num = requireIssueNumber('release', positionals[1])
        // #154: `release` was the one mutating verb that ignored a positional, so the call
        // shape `status`/`review` train you to use printed `reason: unspecified` and exited 0.
        // Both forms now work; when both are present the FLAG wins and the positional is not
        // concatenated (pinned in test/coord/release-reason.test.js). No message anywhere is
        // now a refusal, which is what makes the library's 'unspecified' fallback
        // library-only instead of the fleet's default sentence.
        const msg = requireMessage(
          'release',
          flags.reason ?? positionals.slice(2).join(' '),
        )
        if (failed(num, msg)) return 1
        const res = await coord.release(num.value, { reason: msg.value })
        // The four verbs below used to print success without reading `res`, so a
        // service-level refusal (including the #13 guard) stayed invisible. The
        // success line is what made a failed write look like a completed one.
        if (!res.ok) {
          stderr(`Error: ${res.error}`)
          return 1
        }
        stdout(`Released #${num.value} @${target}`)
        reportLabels(res)
        return 0
      }
      if (sub === 'status') {
        const num = requireIssueNumber('status', positionals[1])
        const msg = requireMessage('status', positionals.slice(2).join(' '))
        if (failed(num, msg)) return 1
        const res = await coord.status(num.value, msg.value)
        if (!res.ok) {
          stderr(`Error: ${res.error}`)
          return 1
        }
        stdout(`Status updated on #${num.value} @${target}`)
        return 0
      }
      if (sub === 'review') {
        const num = requireIssueNumber('review', positionals[1])
        const msg = requireMessage('review', positionals.slice(2).join(' '))
        if (failed(num, msg)) return 1
        const res = await coord.review(num.value, {
          pr: flags.pr,
          text: msg.value,
        })
        if (!res.ok) {
          stderr(`Error: ${res.error}`)
          return 1
        }
        // #44: the caveat lands FIRST, then the attestation that cannot be read as a
        // board move when the label did not move
        reportPrComment(res)
        reportLabels(res)
        reviewLine(num.value, target, res)
        return 0
      }
      if (sub === 'done') {
        const num = requireIssueNumber('done', positionals[1])
        if (failed(num)) return 1
        // #31: `review` and `status` both read positionals.slice(2) and forward it as
        // the payload; `done` never did, so `coord done 1135 --pr 1137 "<verification
        // table>"` printed `Marked #1135 done`, exited 0, and posted a header-only
        // **DONE** line - the service always rendered `text` (it is `(text ? ...) : ''`
        // in src/coord/index.js) and was simply unreachable from here. The drop was
        // unconditional, not conditional on the issue already being closed, which is
        // the wrong explanation I published for it before reading the dispatch.
        const text = positionals.slice(2).join(' ').trim()
        const res = await coord.done(num.value, {
          pr: flags.pr,
          text,
          force: Boolean(flags.force),
        })
        if (!res.ok) {
          stderr(`Error: ${res.error}`)
          return 1
        }
        // #44: caveat first, then the byte-pinned line - `Marked #N done` attests the close,
        // which really did happen (a failed close throws), unlike review's label-only transition
        reportLabels(res)
        stdout(`Marked #${num.value} done @${target}`)
        // #28: the override has to leave a trace in the caller's own output, because on the shared
        // account nothing else attributes the close. `forced` is only true when the guard WOULD have
        // refused - a routine self-close stays one clean line.
        if (res.forced) {
          stdout(
            `  ! --force used: the ownership check was bypassed on #${num.value}${res.owner ? ` (held by agent-${res.owner})` : ' (unheld)'}`,
          )
        }
        // A SECOND line, never an appended clause: repo-resolution.test.js asserts the
        // success line byte-for-byte for every mutating verb, and #23 chose the
        // end-of-line suffix shape precisely so three unrelated pins would not have to
        // be loosened to fund a wording change.
        if (text) {
          stdout(
            `Attached ${text.length}-character message to the DONE comment`,
          )
        }
        return 0
      }
    }

    printHelp(stdout)
    return 1
  }

  return { run }
}

module.exports = { Cli }
