const { execSync } = require('node:child_process')
const fs = require('node:fs')
const { parseArgs } = require('./parseArgs')
const { ConfigLoader } = require('../config')
const { SessionTracker } = require('../runtime/sessionTracker')
const { ContextManager } = require('../context')
const { RuntimeIdentity } = require('../runtime-identity')
const { handleContextCommand } = require('./context')
const {
  handleControlCommand,
  handleInspectCommand,
  handleLastCommand,
} = require('./control')
const { handleStartCommand } = require('./start')
const { handleSetCommand, handleSettingsCommand } = require('./settings')
const { handleSkillsCommand } = require('./skills')
const { normalizeCliFlags } = require('../config/settings')

const pad = (str, len) => String(str ?? '').padEnd(len)

const printHelp = (sink = console.log) => {
  sink(`
Usage: page <command> [subcommand] [args...] [flags]

Global Flags:
  -p, --profile <name>               Target a specific profile (default: active profile)

Session Commands:
  start <agent> [--context <name>]   Start persistent interactive agent session
  stop <agent> [--kill]              Stop an active agent session
  status [context]                   Display active agent sessions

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

Skills Commands:
  skills list [--agent <name>]       List bundled and installed skills
  skills install <name|--all>        Symlink skill into profile, global (-g), or --agent
  skills remove <name>               Remove an installed skill symlink

Profile Commands:
  profiles list                      List all registered profiles (* marks active)
  profiles add <name> <path>         Register a profile root directory
  profiles remove <name>             Unregister a profile
  profiles show [name]               Show profile details
  use <name>                         Set active persistent profile

Agent Commands:
  agents list                        List registered agents
  agents add <name> [--template <t>] Register an agent (--model, --thinking, --home)
  agents show <name>                 Show agent details and resolved settings

System Commands:
  env show <agent>                   Show resolved environment variables for an agent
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
  runtimeIdentity = RuntimeIdentity(),
  contextManager: customContextManager,
  controlClientFactory,
  startImpl,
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
        if (resolvedHome && !fs.existsSync(resolvedHome)) {
          fs.mkdirSync(resolvedHome, { recursive: true })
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
      const contextFilter = positionals[0]
      const sessions = tracker.listSessions(contextFilter)
      if (!sessions.length) {
        stdout(
          contextFilter
            ? `No active agent sessions running for '${contextFilter}'.`
            : 'No active agent sessions running.',
        )
        return 0
      }

      const header = `${pad('AGENT', 12)} ${pad('CONTEXT', 24)} ${pad('PID', 8)} ${pad('STATUS', 16)} ${pad('UPTIME', 10)} ${pad('RUNTIME', 12)}`
      const lines = [header]

      for (const s of sessions) {
        const uptime = formatUptime(Date.now() - s.startedAt)
        const ctxName = s.context || s.project || '-'
        lines.push(
          `${pad(s.agent, 12)} ${pad(ctxName, 24)} ${pad(String(s.pid), 8)} ${pad(s.status, 16)} ${pad(uptime, 10)} ${pad(s.runtime?.commit || '-', 12)}`,
        )
      }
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

    if (command === 'skills' || command === 'skill') {
      return handleSkillsCommand({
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
      const [, agent] = positionals
      if (!agent) {
        stderr('Usage: page env show <agent>')
        return 1
      }
      const env = loader.resolveInstanceEnv(agent, '', flags)
      stdout(JSON.stringify(env, null, 2))
      return 0
    }

    printHelp(stdout)
    return 1
  }

  return { run }
}

module.exports = { Cli }
