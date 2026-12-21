const defaultFs = require('node:fs')
const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { parseInlineYaml } = require('../config/yamlPatch')
const {
  readSessionEntries,
  groupTurns,
  paginateTurns,
  selectEntriesForRead,
  searchEntries,
} = require('../session/reader')
const { formatEntry, formatEntries } = require('../session/formatter')
const { tailSessionFile } = require('../session/tail')
const { toSlug } = require('../slug')

const resolveAgentId = (loader, agentRef) =>
  loader?.agent?.resolveId ? loader.agent.resolveId(agentRef) : agentRef

const resolveTargetContext = ({
  contextManager,
  agentId,
  contextRef,
  stderr,
}) => {
  const ctx = contextRef
    ? contextManager.get(agentId, contextRef)
    : contextManager.getActive(agentId)
  if (!ctx) {
    stderr(
      contextRef
        ? `Error: Context '${contextRef}' not found for agent '${toSlug(agentId)}'.`
        : `Error: No active context for agent '${toSlug(agentId)}'.`,
    )
    return null
  }
  return ctx
}

const handleContextsCollection = ({
  agentRef,
  verb,
  args,
  flags,
  loader,
  contextManager,
  stdout,
  stderr,
}) => {
  const agentId = resolveAgentId(loader, agentRef)
  const slug = toSlug(agentId)

  if (verb === 'list') {
    const res = contextManager.list(agentId)
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return 0
    }
    if (!res.contexts.length) {
      stdout(`No contexts registered for agent '${slug}'.`)
      return 0
    }
    stdout(
      res.contexts
        .map((c) => {
          const mark = c.slug === res.active ? '* ' : '  '
          const titleTag = c.title && c.title !== c.slug ? ` (${c.title})` : ''
          return `${mark}${c.slug}${titleTag} [cwd: ${c.cwd}, id: ${c.sessionId}]`
        })
        .join('\n'),
    )
    return 0
  }

  if (verb === 'add') {
    const title = args.join(' ').trim()
    if (!title) {
      stderr(
        `Usage: page agents.${slug}.contexts add "<title>" [--cwd <path>] [--use] [--json]`,
      )
      return 1
    }
    const res = contextManager.create(agentId, title, {
      cwd: flags.cwd,
      activate: Boolean(flags.use),
    })
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    if (flags.json) {
      stdout(JSON.stringify(res.context, null, 2))
      return 0
    }
    stdout(
      `Created context '${res.context.slug}' (${res.context.title}) for '${slug}' (cwd: ${res.context.cwd})`,
    )
    return 0
  }

  stderr(`Usage: page agents.${slug}.contexts <list|add> ...`)
  return 1
}

const handleContextSessionVerb = async ({
  agentId,
  contextRef,
  verb,
  args,
  flags,
  contextManager,
  fs = defaultFs,
  tailSignal,
  stdout,
  stderr,
}) => {
  const ctx = resolveTargetContext({
    contextManager,
    agentId,
    contextRef: contextRef || flags.context || null,
    stderr,
  })
  if (!ctx) return 1

  const formatOpts = {
    noThinking: Boolean(flags['no-thinking']),
    compactTools: Boolean(flags['compact-tools']),
    full: Boolean(flags.full),
    plain: Boolean(flags.plain),
  }

  if (verb === 'turns') {
    const entries = readSessionEntries(ctx.sessionFile, { fs })
    const turns = groupTurns(entries)
    const limit = flags.n ?? flags.limit ?? 20
    const offset = flags.offset ?? 0
    const page = paginateTurns(turns, {
      limit,
      offset,
      fromStart: Boolean(flags['from-start']),
    })
    const summaries = page.map(({ entries: _e, ...rest }) => rest)

    if (flags.json) {
      stdout(
        JSON.stringify(
          {
            context: ctx.slug,
            totalTurns: turns.length,
            turns: summaries,
          },
          null,
          2,
        ),
      )
      return 0
    }
    if (!summaries.length) {
      stdout(`No turns recorded in context '${ctx.slug}'.`)
      return 0
    }
    const lines = summaries.map((t) => {
      const tools = t.toolCount ? ` tools=${t.toolCount}` : ''
      const tok = t.tokens !== null ? ` tok=${t.tokens}` : ''
      return `#${t.turn} [${t.id}] ${t.role}${tools}${tok}: ${t.preview}`
    })
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'read') {
    const entries = readSessionEntries(ctx.sessionFile, { fs })
    const turns = groupTurns(entries)
    let selected
    try {
      selected = selectEntriesForRead(entries, turns, {
        turn: flags.turn,
        lines: flags.lines,
      })
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
    if (flags.json) {
      stdout(
        JSON.stringify(
          selected.map((i) => i.entry),
          null,
          2,
        ),
      )
      return 0
    }
    const rendered = formatEntries(selected, formatOpts)
    stdout(rendered || '(empty)')
    return 0
  }

  if (verb === 'search') {
    const query = args.join(' ').trim()
    if (!query) {
      stderr(
        `Usage: page agents.${toSlug(agentId)}.contexts.${ctx.slug} search "<query>" [--role <r>] [-n <limit>] [--json]`,
      )
      return 1
    }
    const entries = readSessionEntries(ctx.sessionFile, { fs })
    const limit = Number(flags.n ?? flags.limit ?? 20) || 20
    const matches = searchEntries(entries, query, {
      role: flags.role || null,
      limit,
    })
    if (flags.json) {
      stdout(JSON.stringify({ context: ctx.slug, query, matches }, null, 2))
      return 0
    }
    if (!matches.length) {
      stdout(`No matches for '${query}' in context '${ctx.slug}'.`)
      return 0
    }
    stdout(
      matches
        .map((m) => `L${m.lineNumber} [${m.id || '-'}] ${m.role}: ${m.preview}`)
        .join('\n'),
    )
    return 0
  }

  if (verb === 'tail') {
    const count = Number(flags.n ?? flags.lines ?? 10)
    const follow = Boolean(flags.f || flags.follow) && !flags.once
    const getSessionFile =
      !contextRef && !flags.context
        ? () =>
            contextManager.getActive(agentId)?.sessionFile || ctx.sessionFile
        : null

    await tailSessionFile({
      sessionFile: ctx.sessionFile,
      getSessionFile,
      count: Number.isFinite(count) ? count : 10,
      follow,
      fs,
      signal: tailSignal,
      onEntry: (entry) => {
        if (flags.json) {
          stdout(JSON.stringify(entry))
        } else {
          const formatted = formatEntry(entry, formatOpts)
          if (formatted) stdout(formatted)
        }
      },
    })
    return 0
  }

  return null
}

const handleContextEntity = async ({
  agentRef,
  contextRef,
  verb,
  args,
  flags,
  loader,
  contextManager,
  agentsRoot,
  clientFactory = ControlClient,
  fs = defaultFs,
  tailSignal,
  stdout,
  stderr,
}) => {
  const agentId = resolveAgentId(loader, agentRef)
  const slug = toSlug(agentId)

  if (['turns', 'read', 'search', 'tail'].includes(verb)) {
    return handleContextSessionVerb({
      agentId,
      contextRef,
      verb,
      args,
      flags,
      contextManager,
      fs,
      tailSignal,
      stdout,
      stderr,
    })
  }

  if (verb === 'get') {
    const ctx = contextManager.get(agentId, contextRef)
    if (!ctx) {
      stderr(`Error: Context '${contextRef}' not found for agent '${slug}'.`)
      return 1
    }
    const { active } = contextManager.list(agentId)
    const entries = readSessionEntries(ctx.sessionFile, { fs })
    const turns = groupTurns(entries)
    const payload = {
      ...ctx,
      active: ctx.slug === active,
      entryCount: entries.length,
      turnCount: turns.length,
    }
    if (flags.json) {
      stdout(JSON.stringify(payload, null, 2))
      return 0
    }
    stdout(
      [
        `Context: ${payload.slug} (${payload.title})`,
        `Active: ${payload.active ? 'yes' : 'no'}`,
        `CWD: ${payload.cwd}`,
        `Session ID: ${payload.sessionId}`,
        `Session File: ${payload.sessionFile}`,
        `Turns: ${payload.turnCount} (${payload.entryCount} entries)`,
      ].join('\n'),
    )
    return 0
  }

  if (verb === 'use') {
    const res = contextManager.use(agentId, contextRef)
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    const socketPath = resolveControlSocketPath({ agentsRoot, agent: agentId })
    const client = clientFactory({ socketPath })
    try {
      const status = await client.request({ op: 'status' }, { timeoutMs: 1000 })
      if (status?.ok && status.sessionFile !== res.context.sessionFile) {
        const sw = await client.request({
          op: 'switch_context',
          sessionFile: res.context.sessionFile,
          sessionName: res.context.name || res.context.title,
          cwd: res.context.cwd,
        })
        if (!sw?.ok) {
          stderr(
            `Warning: updated active context on disk, but live switch failed: ${sw?.error}`,
          )
        } else {
          await client.waitForSession({
            targetSessionFile: res.context.sessionFile,
          })
        }
      }
    } catch {}
    if (flags.json) {
      stdout(JSON.stringify({ ok: true, context: res.context }, null, 2))
      return 0
    }
    stdout(
      `Switched active context for '${slug}' to '${res.context.slug}' (${res.context.title})`,
    )
    return 0
  }

  if (verb === 'set') {
    if (!args.length) {
      stderr(
        `Usage: page agents.${slug}.contexts.${contextRef} set <yaml> [--json]`,
      )
      return 1
    }
    let patch
    try {
      patch = parseInlineYaml(args)
    } catch (err) {
      stderr(`Error: ${err.message}`)
      return 1
    }
    const res = contextManager.update(agentId, contextRef, patch)
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    if (flags.json) {
      stdout(JSON.stringify(res.context, null, 2))
      return 0
    }
    stdout(
      `Updated context '${res.context.slug}' (${res.context.title}) for '${slug}'`,
    )
    return 0
  }

  if (verb === 'remove') {
    const res = contextManager.remove(agentId, contextRef, {
      purge: Boolean(flags.purge),
    })
    if (!res.ok) {
      stderr(`Error: ${res.error}`)
      return 1
    }
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return 0
    }
    stdout(
      `Removed context '${res.context.slug}' from '${slug}'${flags.purge ? ' (purged session file)' : ''}`,
    )
    return 0
  }

  stderr(
    `Usage: page agents.${slug}.contexts.${contextRef} <get|use|set|remove|turns|read|search|tail> ...`,
  )
  return 1
}

module.exports = {
  handleContextsCollection,
  handleContextEntity,
  handleContextSessionVerb,
}
