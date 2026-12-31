const defaultFs = require('node:fs')
const path = require('node:path')
const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { normalizeCliFlags } = require('../config/settings')
const { parseInlineYaml } = require('../config/yamlPatch')
const { filterDiscoverableAgents } = require('../config/peers')
const { scanSkillDir } = require('./skillsScan')
const { toSlug } = require('../slug')

const pad = (str, len) => String(str ?? '').padEnd(len)
const clip = (str, len) => {
  const s = String(str ?? '')
  return s.length > len ? `${s.slice(0, Math.max(0, len - 1))}…` : s
}

const probeBridgeStatus = async ({
  agentsRoot,
  agentId,
  clientFactory = ControlClient,
}) => {
  try {
    const socketPath = resolveControlSocketPath({ agentsRoot, agent: agentId })
    const client = clientFactory({ socketPath })
    const res = await client.request({ op: 'status' }, { timeoutMs: 300 })
    return res?.ok ? res : null
  } catch {
    return null
  }
}

const formatValue = (val) => {
  if (val === null || val === undefined) return '(none)'
  if (Array.isArray(val)) return val.length ? val.join(', ') : '[]'
  if (typeof val === 'object') return JSON.stringify(val)
  return String(val)
}

const renderLineage = (provenance = {}) => {
  const lines = ['', 'Lineage (outer -> inner):']
  for (const [key, steps] of Object.entries(provenance)) {
    lines.push(`  ${key}:`)
    for (const step of steps) {
      lines.push(
        `    - [${step.layer}] (${step.action}) ${formatValue(step.value)}  <- ${step.source}`,
      )
    }
  }
  return lines.join('\n')
}

const handleAgentsCollection = async ({
  verb,
  args,
  flags,
  loader,
  tracker,
  contextManager,
  clientFactory = ControlClient,
  env = process.env,
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  if (verb === 'list') {
    const entries = loader.agent.listEntries
      ? loader.agent.listEntries()
      : (loader.agent.list() || []).map((id) => ({
          id,
          slug: toSlug(id),
          name: id,
        }))
    const sessions = tracker ? tracker.listSessions() : []
    const sessionBySlug = new Map()
    for (const s of sessions) {
      sessionBySlug.set(toSlug(s.agent), s)
      if (!entries.some((e) => e.slug === toSlug(s.agent))) {
        entries.push({ id: s.agent, slug: toSlug(s.agent), name: s.agent })
      }
    }

    const rows = []
    for (const entry of entries) {
      const session = sessionBySlug.get(entry.slug) || null
      if (flags.running && !session) continue

      let resolved = {}
      try {
        resolved = loader.resolveAgentSettings
          ? loader.resolveAgentSettings(entry.id, flags).resolved
          : {}
      } catch {}

      const activeCtx = contextManager?.getActive
        ? contextManager.getActive(entry.id)
        : null
      const bridge = session
        ? await probeBridgeStatus({
            agentsRoot: loader.agentsRoot,
            agentId: entry.id,
            clientFactory,
          })
        : null

      rows.push({
        slug: entry.slug,
        name: resolved.name || entry.name || entry.id,
        description: resolved.description || entry.description || null,
        discoverable: resolved.discoverable !== false,
        peers: resolved.peers || [],
        groups: resolved.groups || [],
        template: resolved.template || null,
        model: resolved.model || null,
        thinking: resolved.thinking || null,
        activeContext:
          bridge?.sessionName ||
          activeCtx?.slug ||
          activeCtx?.title ||
          resolved.context ||
          null,
        running: Boolean(session),
        pid: session?.pid || null,
        state: session
          ? bridge?.busy
            ? `busy(${bridge.activeOp || 'run'})`
            : 'idle'
          : 'stopped',
        queueDepth: bridge?.queueDepth ?? 0,
        runtime: session?.runtime || null,
      })
    }

    const callerRef = flags.for
      ? String(flags.for)
      : !flags.all && env?.PAGE_AGENT
        ? String(env.PAGE_AGENT)
        : null
    let visibleRows = rows
    if (callerRef) {
      let callerResolved = {}
      try {
        callerResolved = loader.resolveAgentSettings
          ? loader.resolveAgentSettings(callerRef, flags).resolved
          : {}
      } catch {}
      visibleRows = filterDiscoverableAgents({
        caller: {
          slug: toSlug(callerRef),
          groups: callerResolved.groups || [],
          peers: callerResolved.peers || [],
        },
        agents: rows,
      })
    }

    if (flags.json) {
      stdout(JSON.stringify({ agents: visibleRows }, null, 2))
      return 0
    }

    if (!visibleRows.length) {
      stdout(
        flags.running
          ? 'No active agent sessions running.'
          : callerRef
            ? `No discoverable peer agents for '${toSlug(callerRef)}'.`
            : 'No registered agents.',
      )
      return 0
    }

    const header = `${pad('SLUG', 20)} ${pad('NAME', 16)} ${pad('STATE', 12)} ${pad('PID', 7)} ${pad('CONTEXT', 20)} ${pad('MODEL', 24)} ${pad('QUEUE', 6)} DESCRIPTION`
    const lines = [header]
    for (const r of visibleRows) {
      lines.push(
        `${pad(clip(r.slug, 20), 20)} ${pad(clip(r.name, 16), 16)} ${pad(clip(r.state, 12), 12)} ${pad(r.pid ? String(r.pid) : '-', 7)} ${pad(clip(r.activeContext || '-', 20), 20)} ${pad(clip(r.model || '-', 24), 24)} ${pad(String(r.queueDepth), 6)} ${r.description || '-'}`,
      )
    }
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'add') {
    const [name, ...yamlRest] = args
    if (!name) {
      stderr(
        'Usage: page agents add <id-or-name> [yaml] [--name "<givenName>"] [--description "<desc>"] [--discoverable true|false] [--peers <a,b>] [--template <t>] [--model <m>] [--thinking <t>] [--home <path>] [--json]',
      )
      return 1
    }

    let yamlPatch = {}
    if (yamlRest.length) {
      try {
        yamlPatch = parseInlineYaml(yamlRest)
      } catch (err) {
        stderr(`Error: ${err.message}`)
        return 1
      }
    }

    const cliOverrides = normalizeCliFlags(flags)
    const payload = {
      ...yamlPatch,
      ...cliOverrides,
      env: { ...(yamlPatch.env || {}) },
    }

    let created
    try {
      created = loader.agent.create
        ? loader.agent.create(name, payload)
        : (() => {
            loader.agent.save(name, payload)
            return { slug: toSlug(name), name, data: payload }
          })()
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }

    const resolvedHome = loader.resolveAgentSettings
      ? loader.resolveAgentSettings(created.slug, flags).resolved.home
      : null
    if (resolvedHome && !fs.existsSync(resolvedHome) && fs.mkdirSync) {
      fs.mkdirSync(resolvedHome, { recursive: true })
    }

    if (flags.json) {
      stdout(JSON.stringify({ ...created, home: resolvedHome }, null, 2))
      return 0
    }
    stdout(`Registered agent '${created.slug}' (${created.name})`)
    return 0
  }

  stderr('Usage: page agents <list|add> ...')
  return 1
}

const handleAgentEntity = async ({
  agentRef,
  verb,
  args,
  flags,
  loader,
  tracker,
  contextManager,
  clientFactory = ControlClient,
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  const loaded = loader.agent.loadWithSource
    ? loader.agent.loadWithSource(agentRef)
    : (() => {
        const d = loader.agent.load(agentRef)
        return d ? { id: agentRef, slug: toSlug(agentRef), data: d } : null
      })()

  if (!loaded) {
    stderr(`Agent '${agentRef}' not found.`)
    return 1
  }

  const agentId = loaded.id || agentRef
  const slug = loaded.slug || toSlug(agentId)

  if (verb === 'get') {
    const showLineage = Boolean(flags.lineage || flags.a || flags.all)
    const settingsRes = loader.resolveAgentSettings
      ? loader.resolveAgentSettings(agentId, flags)
      : { resolved: loaded.data, provenance: {}, templateChain: [] }
    const resolved = settingsRes.resolved
    const ctxState = contextManager?.list
      ? contextManager.list(agentId)
      : { active: null, contexts: [] }
    const sessions = tracker ? tracker.listSessions() : []
    const session = sessions.find((s) => toSlug(s.agent) === slug) || null
    const bridge = session
      ? await probeBridgeStatus({
          agentsRoot: loader.agentsRoot,
          agentId,
          clientFactory,
        })
      : null
    const symlinkSkills = resolved.home
      ? scanSkillDir(path.join(resolved.home, '.agents', 'skills'), fs)
      : []

    const payload = {
      slug,
      id: agentId,
      name: resolved.name || loaded.name || agentId,
      configFile: loaded.displayPath || loaded.filePath || null,
      raw: loaded.data,
      resolved,
      ...(showLineage
        ? {
            templateChain: settingsRes.templateChain,
            provenance: settingsRes.provenance,
          }
        : {}),
      contexts: ctxState,
      skills: {
        config: resolved.skills || [],
        symlinks: symlinkSkills,
      },
      runtime: {
        running: Boolean(session),
        session,
        bridge,
      },
    }

    if (flags.json) {
      stdout(JSON.stringify(payload, null, 2))
      return 0
    }

    const lines = [
      `Agent: ${payload.slug} (name: ${payload.name})`,
      ...(resolved.description ? [`Description: ${resolved.description}`] : []),
      `Config: ${payload.configFile || '(none)'}`,
      `Template: ${formatValue(resolved.template)}`,
      `Model: ${formatValue(resolved.model)} | Thinking: ${formatValue(resolved.thinking)}`,
      `Home: ${formatValue(resolved.home)}`,
      `CWD: ${formatValue(resolved.cwd || resolved.home)}`,
      `Groups: ${formatValue(resolved.groups)}`,
      `Discoverable: ${resolved.discoverable !== false ? 'true' : 'false'} | Peers: ${formatValue(resolved.peers)}`,
      `Resources: ${formatValue(resolved.resources)}`,
      `Prompts: ${formatValue(resolved.promptFiles)}`,
      `Active Context: ${formatValue(ctxState.active || resolved.context)}`,
      `Skills (config): ${formatValue(resolved.skills)}`,
      `Skills (symlinks): ${formatValue(symlinkSkills.map((s) => s.name))}`,
      `Extensions: ${formatValue(resolved.extensions)}`,
      `Context Roots: ${formatValue(resolved.contextRoots)}`,
      `Instructions: ${formatValue(resolved.instructions)}`,
      `Compaction: thresholdTokens=${formatValue(resolved.compaction?.thresholdTokens)}, maxContextTokens=${formatValue(resolved.compaction?.maxContextTokens)}, thresholdPercent=${formatValue(resolved.compaction?.thresholdPercent)}, mode=${formatValue(resolved.compaction?.explicitMode)}`,
      `State: ${resolved.enabled === false ? 'disabled' : !session ? 'asleep' : bridge?.busy || (bridge?.queueDepth ?? 0) > 0 ? `active (${bridge?.activeOp || 'queued'})` : 'awake'}${session ? ` (pid: ${session.pid})` : ''}`,
    ]
    if (showLineage) {
      lines.push(renderLineage(settingsRes.provenance))
    }
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'enable' || verb === 'disable') {
    const nextEnabled = verb === 'enable'
    try {
      const merged = loader.mergeAgentSettings(agentId, {
        enabled: nextEnabled,
      })
      let stoppedPid = null
      if (!nextEnabled && tracker) {
        const stopped = tracker.stopSession(agentId)
        if (stopped?.ok) stoppedPid = stopped.pid
      }
      if (flags.json) {
        stdout(
          JSON.stringify(
            {
              ok: true,
              agent: slug,
              enabled: nextEnabled,
              stoppedPid,
              filePath: merged.filePath,
            },
            null,
            2,
          ),
        )
        return 0
      }
      stdout(
        nextEnabled
          ? `Enabled agent '${slug}' (wake-on-message active).`
          : `Disabled agent '${slug}'${stoppedPid ? ` (stopped pid ${stoppedPid})` : ''}.`,
      )
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'set') {
    if (!args.length) {
      stderr(`Usage: page agents.${slug} set <yaml> [--json]`)
      return 1
    }
    try {
      const res = loader.mergeAgentSettings(agentId, args)
      const synced = loader.syncAgentLinks
        ? loader.syncAgentLinks(agentId, flags)
        : null
      if (flags.json) {
        stdout(
          JSON.stringify({ ...res, ...(synced ? { synced } : {}) }, null, 2),
        )
        return 0
      }
      stdout(`Updated agent '${slug}' (${res.filePath})`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'sync') {
    try {
      const synced = loader.syncAgentLinks
        ? loader.syncAgentLinks(agentId, flags)
        : { resources: [], skills: [] }
      if (flags.json) {
        stdout(JSON.stringify({ ok: true, agent: slug, ...synced }, null, 2))
        return 0
      }
      stdout(
        `Synced '${slug}': resources=[${synced.resources.join(', ')}] skills=[${synced.skills.join(', ')}]`,
      )
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'reset' || verb === 'new-session') {
    const resolved = loader.resolveAgentSettings
      ? loader.resolveAgentSettings(agentId, flags).resolved
      : {}
    const cwd = flags.cwd || resolved.cwd || resolved.home || null
    const rotated = contextManager?.rotateSession
      ? contextManager.rotateSession(agentId, { cwd })
      : null
    if (!rotated?.ok) {
      stderr(`Error: ${rotated?.error || 'Failed to rotate session.'}`)
      return 1
    }
    const sessions = tracker ? tracker.listSessions() : []
    const running = sessions.find((s) => toSlug(s.agent) === slug)
    let switchedLive = false
    if (running) {
      try {
        const client = clientFactory({
          socketPath: resolveControlSocketPath({
            agentsRoot: loader.agentsRoot,
            agent: agentId,
          }),
        })
        const sw = await client.request({
          op: 'switch_context',
          sessionFile: rotated.context.sessionFile,
          sessionName: rotated.context.name,
          cwd: rotated.context.cwd,
        })
        switchedLive = Boolean(sw?.ok)
      } catch {}
    }
    if (flags.json) {
      stdout(JSON.stringify({ ...rotated, switchedLive }, null, 2))
      return 0
    }
    stdout(
      `Rotated session for '${slug}' -> ${rotated.context.sessionFile}${switchedLive ? ' (live switched)' : ''}`,
    )
    return 0
  }

  if (verb === 'unset') {
    if (!args.length) {
      stderr(`Usage: page agents.${slug} unset <key...> [--json]`)
      return 1
    }
    try {
      const res = loader.unsetAgentSettings(agentId, args)
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(
        `Unset [${res.removed.join(', ') || 'none'}] on '${slug}' (${res.filePath})`,
      )
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'peers') {
    const callerResolved = loader.resolveAgentSettings
      ? loader.resolveAgentSettings(agentId, flags).resolved
      : loaded.data || {}
    const entries = loader.agent.listEntries
      ? loader.agent.listEntries()
      : (loader.agent.list() || []).map((id) => ({
          id,
          slug: toSlug(id),
          name: id,
        }))
    const sessions = tracker ? tracker.listSessions() : []
    const sessionBySlug = new Map(sessions.map((s) => [toSlug(s.agent), s]))
    const candidates = entries.map((e) => {
      let r = {}
      try {
        r = loader.resolveAgentSettings
          ? loader.resolveAgentSettings(e.id, flags).resolved
          : {}
      } catch {}
      const sess = sessionBySlug.get(e.slug)
      return {
        slug: e.slug,
        name: r.name || e.name || e.id,
        description: r.description || e.description || null,
        discoverable: r.discoverable !== false,
        groups: r.groups || [],
        running: Boolean(sess),
      }
    })
    const peers = filterDiscoverableAgents({
      caller: {
        slug,
        groups: callerResolved.groups || [],
        peers: callerResolved.peers || [],
      },
      agents: candidates,
    })
    if (flags.json) {
      stdout(
        JSON.stringify(
          {
            agent: slug,
            discoverable: callerResolved.discoverable !== false,
            configuredPeers: callerResolved.peers || [],
            peers,
          },
          null,
          2,
        ),
      )
      return 0
    }
    if (!peers.length) {
      stdout(`No authorized peers for '${slug}'.`)
      return 0
    }
    const header = `${pad('SLUG', 20)} ${pad('NAME', 16)} ${pad('STATE', 10)} ${pad('ACCESS', 14)} ${pad('GROUPS', 18)} DESCRIPTION`
    const lines = [header]
    for (const p of peers) {
      lines.push(
        `${pad(clip(p.slug, 20), 20)} ${pad(clip(p.name, 16), 16)} ${pad(p.running ? 'running' : 'stopped', 10)} ${pad(p.accessReason || '-', 14)} ${pad(clip((p.groups || []).join(',') || '-', 18), 18)} ${p.description || '-'}`,
      )
    }
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'remove') {
    const res = loader.agent.remove(agentId, { purge: Boolean(flags.purge) })
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return 0
    }
    stdout(
      `Removed agent '${res.slug}'${flags.purge ? ' (purged home directory)' : ''}`,
    )
    return 0
  }

  stderr(`Unknown verb '${verb}' for agents.${slug}`)
  return 1
}

const handleAgentEnv = ({
  agentRef,
  verb,
  args,
  flags,
  loader,
  stdout,
  stderr,
}) => {
  const loaded = loader.agent.loadWithSource
    ? loader.agent.loadWithSource(agentRef)
    : null
  const agentId = loaded?.id || agentRef

  if (verb === 'get') {
    const env = loader.resolveInstanceEnv(agentId, '', flags)
    if (flags.json) {
      stdout(JSON.stringify(env, null, 2))
      return 0
    }
    const keys = Object.keys(env).sort()
    stdout(
      keys.length
        ? keys.map((k) => `${k}=${env[k]}`).join('\n')
        : '(no environment variables)',
    )
    return 0
  }

  if (verb === 'set') {
    if (!args.length) {
      stderr(`Usage: page agents.${agentRef}.env set <yaml> [--json]`)
      return 1
    }
    try {
      const patch = parseInlineYaml(args)
      const res = loader.mergeAgentSettings(agentId, { env: patch })
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(`Updated env on '${res.agent}' (${res.filePath})`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  if (verb === 'unset') {
    if (!args.length) {
      stderr(`Usage: page agents.${agentRef}.env unset <KEY...> [--json]`)
      return 1
    }
    try {
      const res = loader.unsetAgentSettings(
        agentId,
        args.map((k) => `env.${k}`),
      )
      if (flags.json) {
        stdout(JSON.stringify(res, null, 2))
        return 0
      }
      stdout(`Unset env [${args.join(', ')}] on '${res.agent}'`)
      return 0
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
  }

  stderr(`Usage: page agents.${agentRef}.env <get|set|unset> ...`)
  return 1
}

module.exports = {
  handleAgentsCollection,
  handleAgentEntity,
  handleAgentEnv,
}
