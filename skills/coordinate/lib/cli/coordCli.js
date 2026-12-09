const fs = require('node:fs')
const { parseArgs } = require('./parseArgs')
const { HubText } = require('./hubText')
const { GitHubClient } = require('../github')
const { CoordService } = require('../coord')
const {
  requireIssueNumber,
  requireMessage,
  USAGE,
} = require('../coord/issueNumber')
const { Provenance } = require('./selfcheck')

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

const printCoordHelp = (sink = console.log) => {
  sink(`
Usage: coord <verb> [args...] [flags]

Coordination Commands:
  coord board [--repo <r>]           Display coordination board
  coord sync                         Synchronize status, claims, and hub
${coordVerbHelpLines()}
  coord hub <text>                   Post update to coordination hub
  coord hub --body-file <path>       Post update from a markdown file
  coord provenance                   Report which checkout and commit are running
`)
}

const resolveAgentIdentity = (env = process.env) => {
  if (env.COORD_AGENT) return env.COORD_AGENT
  if (env.PAGE_AGENT) return `agent-${env.PAGE_AGENT}`
  return 'agent-cli'
}

const CoordCli = ({
  coordFactory: customCoord,
  github: customGithub,
  provenance = Provenance(),
  fs: fsImpl = fs,
  env = process.env,
  stdout = console.log,
  stderr = console.error,
} = {}) => {
  const run = async (argv = process.argv.slice(2)) => {
    const { command: sub, positionals, flags } = parseArgs(argv)

    if (!sub || sub === 'help' || flags.help || flags.h) {
      printCoordHelp(stdout)
      return 0
    }

    const repo = flags.repo || ''
    const github = customGithub || GitHubClient({ repo })
    const agent = resolveAgentIdentity(env)
    const coord = customCoord
      ? customCoord({ github, agent })
      : CoordService({ github, agent })
    const target = github.repo || 'unresolved (gh cwd default)'

    if (sub === 'provenance') {
      stdout(`${provenance.describe()}\ncoord repo  ${target}`)
      return 0
    }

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
      const hubText = HubText((targetPath) =>
        fsImpl.readFileSync(targetPath, 'utf8'),
      )
      const resolved = hubText(flags, positionals.join(' '))
      if (resolved.error) {
        stderr(resolved.error)
        return 1
      }
      const posted = await coord.hub(resolved.text)
      if (!posted.ok) {
        stderr(posted.error)
        return 1
      }
      stdout(
        `Posted to hub #${posted.hubNumber} @${posted.repo || 'unresolved (gh cwd default)'}`,
      )
      return 0
    }

    const failed = (...steps) => {
      const bad = steps.find((step) => step && step.error)
      if (!bad) return false
      stderr(bad.error)
      return true
    }

    const reportLabels = (res) => {
      if (res.labelNotice) {
        stdout(`  · ${res.labelNotice}`)
        return
      }
      if (!res.labelWarning) return
      stdout(
        `  ! labels unchanged: ${res.labelWarning} - the protocol comment on this issue is the record`,
      )
    }

    const reportPrComment = (res) => {
      if (res.prCommentWarning) {
        stdout(
          `  ! the issue comment is recorded but the PR thread was not: ${res.prCommentWarning}`,
        )
        if (res.prHeadWarning) {
          stdout(
            `  ! the PR head ref did not resolve either, so a retry will need both: ${res.prHeadWarning}`,
          )
        }
        return
      }
      if (!res.prCommented) return
      stdout(`  · verdict also signed on PR #${res.prCommented} (#87)`)
      if (res.prHeadWarning) {
        stdout(
          `  ! it carries no head token, so preflight still counts this PR as unreviewed: ${res.prHeadWarning}`,
        )
      }
    }

    const reviewLine = (number, res) => {
      if (!res.labelWarning && !res.labelNotice) {
        stdout(`Moved #${number} to in-review @${target}`)
        return
      }
      stdout(
        `REVIEW comment recorded on #${number} @${target} - no label moved, so the board still reads this issue as it did before`,
      )
    }

    if (sub === 'claim') {
      const num = requireIssueNumber('claim', positionals[0])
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
      for (const w of res.warnings || []) {
        stdout(
          `  ! overlaps #${w.issue} (${w.status}, ${w.agent}) on ${w.files.join(', ')} - ${w.advice}`,
        )
      }
      return 0
    }

    if (sub === 'release') {
      const num = requireIssueNumber('release', positionals[0])
      const msg = requireMessage(
        'release',
        flags.reason ?? positionals.slice(1).join(' '),
      )
      if (failed(num, msg)) return 1
      const res = await coord.release(num.value, { reason: msg.value })
      if (!res.ok) {
        stderr(`Error: ${res.error}`)
        return 1
      }
      stdout(`Released #${num.value} @${target}`)
      reportLabels(res)
      return 0
    }

    if (sub === 'status') {
      const num = requireIssueNumber('status', positionals[0])
      const msg = requireMessage('status', positionals.slice(1).join(' '))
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
      const num = requireIssueNumber('review', positionals[0])
      const msg = requireMessage('review', positionals.slice(1).join(' '))
      if (failed(num, msg)) return 1
      const res = await coord.review(num.value, {
        pr: flags.pr,
        text: msg.value,
      })
      if (!res.ok) {
        stderr(`Error: ${res.error}`)
        return 1
      }
      reportPrComment(res)
      reportLabels(res)
      reviewLine(num.value, res)
      return 0
    }

    if (sub === 'done') {
      const num = requireIssueNumber('done', positionals[0])
      if (failed(num)) return 1
      const text = positionals.slice(1).join(' ').trim()
      const res = await coord.done(num.value, {
        pr: flags.pr,
        text,
        force: Boolean(flags.force),
      })
      if (!res.ok) {
        stderr(`Error: ${res.error}`)
        return 1
      }
      reportLabels(res)
      stdout(`Marked #${num.value} done @${target}`)
      if (res.forced) {
        stdout(
          `  ! --force used: the ownership check was bypassed on #${num.value}${res.owner ? ` (held by agent-${res.owner})` : ' (unheld)'}`,
        )
      }
      if (text) {
        stdout(`Attached ${text.length}-character message to the DONE comment`)
      }
      return 0
    }

    printCoordHelp(stdout)
    return 1
  }

  return { run }
}

module.exports = { CoordCli }
