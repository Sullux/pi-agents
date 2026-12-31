const { execSync } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')
const { ensureSkillBinsInPath } = require('../services/env')
const { parseArgs } = require('./parseArgs')
const { parseNounPath } = require('./nounParser')
const { printHelp } = require('./help')
const { ConfigLoader } = require('../config')
const { SessionTracker } = require('../runtime/sessionTracker')
const { ContextManager } = require('../context')
const { RuntimeIdentity } = require('../runtime-identity')
const { handleProfilesCollection, handleProfileEntity } = require('./profiles')
const {
  handleTemplatesCollection,
  handleTemplateEntity,
} = require('./templates')
const {
  handleResourcesCollection,
  handleGroupsCollection,
  handleGroupEntity,
} = require('./groups')
const {
  handleAgentsCollection,
  handleAgentEntity,
  handleAgentEnv,
} = require('./agents')
const {
  handleStartCommand,
  handleStopCommand,
  handleAgentStatusCommand,
} = require('./start')
const { handleControlCommand, handleLastCommand } = require('./control')
const {
  handleContextsCollection,
  handleContextEntity,
  handleContextSessionVerb,
} = require('./contexts')
const { handleServicesCommand } = require('./services')
const {
  handleSkillsCollection,
  handleSkillEntity,
  handleAgentSkills,
} = require('./skills')
const { handleFormatCommand } = require('./format')
const { runPageTui } = require('../tui')

const Cli = ({
  configLoader: customLoader,
  sessionTracker: customTracker,
  runtimeIdentity = RuntimeIdentity(),
  contextManager: customContextManager,
  controlClientFactory,
  startImpl,
  homeDir = os.homedir(),
  repoRoot,
  env = process.env,
  stdin = process.stdin,
  tailSignal,
  stdout = console.log,
  stderr = console.error,
} = {}) => {
  const run = async (argv = process.argv.slice(2)) => {
    ensureSkillBinsInPath({
      repoRoot: repoRoot || path.resolve(__dirname, '../..'),
      env,
    })
    const { command, positionals, flags } = parseArgs(argv)
    const noun = parseNounPath(command)

    if (
      noun.kind === 'empty' ||
      (noun.kind === 'standalone' && noun.verb === 'help') ||
      flags.help ||
      flags.h
    ) {
      printHelp(stdout)
      return 0
    }

    if (noun.kind === 'standalone' && noun.verb === 'format') {
      return handleFormatCommand({ flags, stdin, stdout })
    }

    if (noun.kind === 'standalone' && noun.verb === 'tui') {
      const tuiLoader =
        customLoader || ConfigLoader({ flags, homeDir, repoRoot })
      const tuiTracker =
        customTracker || SessionTracker({ agentsRoot: tuiLoader.agentsRoot })
      const tuiContextManager =
        customContextManager ||
        ContextManager({ agentsRoot: tuiLoader.agentsRoot })
      return runPageTui({
        flags,
        loader: tuiLoader,
        tracker: tuiTracker,
        contextManager: tuiContextManager,
        controlClientFactory,
        startImpl,
        homeDir,
        repoRoot,
      })
    }

    if (noun.kind === 'standalone' && noun.verb === 'update') {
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

    const loader = customLoader || ConfigLoader({ flags, homeDir, repoRoot })
    const tracker =
      customTracker || SessionTracker({ agentsRoot: loader.agentsRoot })
    const contextManager =
      customContextManager || ContextManager({ agentsRoot: loader.agentsRoot })

    const [verb, ...args] = positionals
    if (!verb && noun.kind !== 'invalid' && noun.kind !== 'unknown') {
      stderr(`Missing verb for '${command}'. Run 'page help' for usage.`)
      return 1
    }

    if (noun.kind === 'profiles') {
      return handleProfilesCollection({
        verb,
        args,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'profile') {
      return handleProfileEntity({
        profileRef: noun.profile,
        verb,
        args,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'templates') {
      return handleTemplatesCollection({
        verb,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'template') {
      return handleTemplateEntity({
        templateRef: noun.template,
        verb,
        flags,
        loader,
        homeDir,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'groups') {
      return handleGroupsCollection({
        verb,
        args,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'group') {
      return handleGroupEntity({
        groupRef: noun.group,
        verb,
        args,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'resources') {
      return handleResourcesCollection({
        verb,
        args,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'services' || noun.kind === 'service') {
      return handleServicesCommand({
        verb,
        serviceId: noun.serviceId || null,
        args,
        flags,
        loader,
        homeDir,
        ...(repoRoot ? { repoRoot } : {}),
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'skills') {
      return handleSkillsCollection({
        verb,
        args,
        flags,
        loader,
        homeDir,
        ...(repoRoot ? { repoRoot } : {}),
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'skill') {
      return handleSkillEntity({
        skillRef: noun.skill,
        verb,
        flags,
        loader,
        homeDir,
        ...(repoRoot ? { repoRoot } : {}),
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'agents') {
      return handleAgentsCollection({
        verb,
        args,
        flags,
        loader,
        tracker,
        contextManager,
        clientFactory: controlClientFactory,
        env,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'agent') {
      if (verb === 'start') {
        return handleStartCommand({
          agentRef: noun.agent,
          flags,
          loader,
          contextManager,
          tracker,
          startImpl,
          stdout,
          stderr,
        })
      }
      if (verb === 'stop') {
        return handleStopCommand({
          agentRef: noun.agent,
          flags,
          loader,
          tracker,
          stdout,
          stderr,
        })
      }
      if (verb === 'status') {
        return handleAgentStatusCommand({
          agentRef: noun.agent,
          flags,
          loader,
          tracker,
          runtimeIdentity,
          clientFactory: controlClientFactory,
          stdout,
        })
      }
      if (verb === 'follow' || verb === 'steer' || verb === 'interrupt') {
        return handleControlCommand({
          agentRef: noun.agent,
          verb,
          args,
          flags,
          loader,
          contextManager,
          tracker,
          agentsRoot: loader.agentsRoot,
          startImpl,
          clientFactory: controlClientFactory,
          env,
          stdout,
          stderr,
        })
      }
      if (verb === 'last') {
        return handleLastCommand({
          agentRef: noun.agent,
          flags,
          loader,
          agentsRoot: loader.agentsRoot,
          clientFactory: controlClientFactory,
          stdout,
          stderr,
        })
      }
      if (['turns', 'read', 'search', 'tail'].includes(verb)) {
        const agentId = loader.agent?.resolveId
          ? loader.agent.resolveId(noun.agent)
          : noun.agent
        return handleContextSessionVerb({
          agentId,
          contextRef: null,
          verb,
          args,
          flags,
          contextManager,
          tailSignal,
          stdout,
          stderr,
        })
      }
      if (verb === 'tui') {
        const agentId = loader.agent?.resolveId
          ? loader.agent.resolveId(noun.agent)
          : noun.agent
        return runPageTui({
          flags: { ...flags, agent: agentId },
          loader,
          tracker,
          contextManager,
          controlClientFactory,
          startImpl,
          homeDir,
          repoRoot,
        })
      }
      return handleAgentEntity({
        agentRef: noun.agent,
        verb,
        args,
        flags,
        loader,
        tracker,
        contextManager,
        clientFactory: controlClientFactory,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'agent.env') {
      return handleAgentEnv({
        agentRef: noun.agent,
        verb,
        args,
        flags,
        loader,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'agent.skills') {
      return handleAgentSkills({
        agentRef: noun.agent,
        verb,
        args,
        flags,
        loader,
        homeDir,
        ...(repoRoot ? { repoRoot } : {}),
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'agent.contexts') {
      return handleContextsCollection({
        agentRef: noun.agent,
        verb,
        args,
        flags,
        loader,
        contextManager,
        stdout,
        stderr,
      })
    }

    if (noun.kind === 'agent.context') {
      return handleContextEntity({
        agentRef: noun.agent,
        contextRef: noun.context,
        verb,
        args,
        flags,
        loader,
        contextManager,
        agentsRoot: loader.agentsRoot,
        clientFactory: controlClientFactory,
        tailSignal,
        stdout,
        stderr,
      })
    }

    printHelp(stdout)
    return 1
  }

  return { run }
}

module.exports = { Cli }
