const defaultFs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')
const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { ensureTargetContext } = require('../bridge/ensureContext')
const { tailSessionFile } = require('../session/tail')
const { readSessionEntries } = require('../session/reader')
const { formatEntryModel, spansToString } = require('../session/formatter')
const { startAgentSession } = require('../runtime/agentSession')
const { resolveComputedContextFiles } = require('../runtime/contextRoots')
const { setByDotPath, unsetByDotPath } = require('../config/yamlPatch')
const { computeScope } = require('./state')
const { isPluginRelevant, resolveProfileRoot } = require('./plugins')
const { createModelCatalog } = require('./models')
const { toSlug } = require('../slug')

const MAX_TAIL_ENTRIES = 120
const MAX_LOG_CHARS = 24000

const extractFeedPreviewLines = (sessionFile, fs) => {
  if (!sessionFile || !fs.existsSync || !fs.existsSync(sessionFile)) return []
  try {
    const items = readSessionEntries(sessionFile, { fs }).slice(-6)
    const lines = []
    for (const item of items) {
      const m = formatEntryModel(item.entry, { compactTools: true })
      if (!m) continue
      const hdr = spansToString(m.headerSpans, true).trim()
      if (m.blocks.length) {
        const lastBlk = m.blocks[m.blocks.length - 1]
        const text = lastBlk.lines
          .map((l) => spansToString(l, true))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
        lines.push(`${hdr.split(' ')[1] || m.kind}: ${text}`.slice(0, 72))
      } else {
        lines.push(hdr.slice(0, 72))
      }
    }
    return lines.slice(-3)
  } catch {
    return []
  }
}

const extractSessionUsagePct = (sessionFile, maxTokens = 200000, fs) => {
  if (!sessionFile || !fs.existsSync || !fs.existsSync(sessionFile)) {
    return { tokens: 0, pct: null }
  }
  try {
    const items = readSessionEntries(sessionFile, { fs })
    for (let i = items.length - 1; i >= 0; i--) {
      const e = items[i].entry
      const tok = e?.message?.usage?.totalTokens ?? e?.usage?.totalTokens
      if (typeof tok === 'number' && tok > 0) {
        const pct = maxTokens
          ? Math.min(100, Math.round((tok / maxTokens) * 100))
          : null
        return { tokens: tok, pct }
      }
    }
    return { tokens: 0, pct: null }
  } catch {
    return { tokens: 0, pct: null }
  }
}

const TuiRuntime = ({
  state,
  loader,
  tracker,
  contextManager,
  clientFactory = ControlClient,
  tailImpl = tailSessionFile,
  startImpl = startAgentSession,
  homeDir = loader?.homeDir || os.homedir(),
  execFileImpl,
  modelCatalog = createModelCatalog({ execFileImpl }),
  fs = defaultFs,
  redraw,
  getPlugins,
} = {}) => {
  let sessionAbort = null
  let logWatcher = null
  let pollTimer = null
  let currentSessionFile = null
  let currentLogFile = null

  const resolveAgentSettingsSafe = (agentSlug) => {
    try {
      return loader.resolveAgentSettings?.(agentSlug, {}) || null
    } catch {
      return null
    }
  }

  const resolveAgentHome = (agentSlug) => {
    const res = resolveAgentSettingsSafe(agentSlug)
    return res?.resolved?.home || path.join(loader.agentsRoot, agentSlug)
  }

  const listAvailableTemplates = () => {
    const dirs = loader?.getTemplateSearchDirs?.() || []
    const seen = new Set()
    const names = []
    for (const dir of dirs) {
      if (!dir || !fs.existsSync?.(dir) || !fs.readdirSync) continue
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const fname = typeof entry === 'string' ? entry : entry.name
          if (!/\.(ya?ml)$/i.test(fname)) continue
          const name = fname.replace(/\.(ya?ml)$/i, '')
          if (!seen.has(name)) {
            seen.add(name)
            names.push(name)
          }
        }
      } catch {}
    }
    return ['(none)', ...names]
  }

  const createAgent = async ({
    name,
    description = null,
    template = null,
    model = null,
    thinking = null,
  } = {}) => {
    const cleanName = String(name || '').trim()
    if (!cleanName) return { ok: false, error: 'Agent name is required.' }
    const payload = {}
    if (description && String(description).trim()) {
      payload.description = String(description).trim()
    }
    if (template && template !== '(none)') payload.template = template
    if (model && String(model).trim()) payload.model = String(model).trim()
    if (thinking && thinking !== '(inherit)') payload.thinking = thinking

    try {
      const created = loader.agent?.create
        ? loader.agent.create(cleanName, payload)
        : (() => {
            const slug = toSlug(cleanName)
            loader.agent.save(slug, { name: cleanName, ...payload })
            return { slug, name: cleanName, data: payload }
          })()
      const resolvedHome = resolveAgentSettingsSafe(created.slug)?.resolved
        ?.home
      if (resolvedHome && !fs.existsSync?.(resolvedHome) && fs.mkdirSync) {
        fs.mkdirSync(resolvedHome, { recursive: true })
      }
      await refreshWorkspace()
      const idx = state.agents.findIndex((a) => a.slug === created.slug)
      if (idx >= 0) state.pickerCursor = idx + 1
      state.toast = { text: `Created agent '${created.slug}'`, level: 'ok' }
      redraw?.()
      return { ok: true, ...created }
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
      redraw?.()
      return { ok: false, error: err.message }
    }
  }

  const removeAgent = async (slugRef, { purge = true } = {}) => {
    const slug = toSlug(slugRef || '')
    const ag = state.agents.find((a) => a.slug === slug)
    if (!ag) return { ok: false, error: `Agent '${slugRef}' not found.` }

    if (ag.running && ag.pid) {
      try {
        process.kill(ag.pid, 'SIGTERM')
      } catch {}
    }
    try {
      const res = loader.agent?.remove
        ? loader.agent.remove(ag.slug, { purge })
        : { ok: false, error: 'Agent removal unsupported by loader.' }
      if (!res?.ok) {
        state.toast = { text: res?.error || 'Remove failed', level: 'error' }
        redraw?.()
        return res
      }
      if (state.selectedAgentSlug === ag.slug) {
        state.selectedAgentSlug = null
        state.selectedContextSlug = null
        state.contexts = []
        state.entries = []
      }
      await refreshWorkspace()
      state.pickerCursor = Math.min(state.pickerCursor, state.agents.length)
      state.toast = {
        text: `Removed agent '${ag.slug}'`,
        level: 'warn',
      }
      redraw?.()
      return res
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
      redraw?.()
      return { ok: false, error: err.message }
    }
  }

  const refreshWorkspace = async () => {
    const entries = loader.agent?.listEntries
      ? loader.agent.listEntries()
      : (loader.agent?.list?.() || []).map((id) => ({
          id,
          slug: toSlug(id),
          name: id,
        }))
    const sessions = tracker ? tracker.listSessions() : []
    const sessionBySlug = new Map(sessions.map((s) => [toSlug(s.agent), s]))

    const agents = []
    for (const entry of entries) {
      const sess = sessionBySlug.get(entry.slug) || null
      const resolvedWrap = resolveAgentSettingsSafe(entry.slug)
      const resolved = resolvedWrap?.resolved || {}
      let status = null
      if (sess) {
        try {
          const client = clientFactory({
            socketPath: resolveControlSocketPath({
              agentsRoot: loader.agentsRoot,
              agent: entry.slug,
            }),
          })
          const res = await client.request({ op: 'status' }, { timeoutMs: 200 })
          if (res?.ok) status = res
        } catch {}
      }
      const listedCtx = contextManager?.list?.(entry.slug) || {
        active: null,
        contexts: [],
      }
      const activeCtxObj = listedCtx.active
        ? listedCtx.contexts.find((c) => c.slug === listedCtx.active)
        : listedCtx.contexts[0]
      const maxCtx =
        resolved.compaction?.maxContextTokens ||
        resolved.compaction?.thresholdTokens ||
        200000
      const usage = extractSessionUsagePct(
        activeCtxObj?.sessionFile,
        maxCtx,
        fs,
      )
      const previewLines = extractFeedPreviewLines(
        activeCtxObj?.sessionFile,
        fs,
      )

      const isEnabled = resolved.enabled !== false
      const isBusy = Boolean(status?.isStreaming || status?.busy)
      const qDepth = status?.queuedFollowUps || status?.queueDepth || 0
      const lifecycleState = !isEnabled
        ? 'disabled'
        : !sess
          ? 'asleep'
          : isBusy || qDepth > 0
            ? 'active'
            : 'awake'

      agents.push({
        id: entry.id || entry.slug,
        slug: entry.slug,
        name: resolved.name || entry.name || entry.slug,
        description: resolved.description || entry.description || '',
        enabled: isEnabled,
        idleTimeout: resolved.idleTimeout || '10m',
        lifecycleState,
        discoverable: resolved.discoverable !== false,
        peers: resolved.peers || [],
        running: Boolean(sess),
        pid: sess?.pid || null,
        busy: isBusy,
        model: status?.model || resolved.model || null,
        thinking: resolved.thinking || null,
        activeContext: activeCtxObj?.title || activeCtxObj?.slug || null,
        groups: resolved.groups || [],
        cwd: resolved.cwd || resolved.home || null,
        contextTokens: usage.tokens,
        contextPct: usage.pct,
        previewLines,
        queuedFollowUps: qDepth,
        home: resolved.home || path.join(loader.agentsRoot, entry.slug),
      })
    }

    state.agents = agents
    if (state.selectedAgentSlug) {
      const listed = contextManager?.list?.(state.selectedAgentSlug) || {
        active: null,
        contexts: [],
      }
      state.contexts = listed.contexts || []
      if (
        !state.selectedContextSlug ||
        !state.contexts.some((c) => c.slug === state.selectedContextSlug)
      ) {
        state.selectedContextSlug =
          listed.active || state.contexts[0]?.slug || null
      }
    } else {
      state.contexts = []
      state.selectedContextSlug = null
    }
  }

  const listScopeConfigFiles = (scope) => {
    const localFiles = []
    const inheritedFiles = []
    const seen = new Set()
    const profileRoot = resolveProfileRoot(loader)

    const pushFile = (target, entry) => {
      if (!entry?.path || seen.has(entry.path)) return
      seen.add(entry.path)
      target.push({
        ...entry,
        exists: fs.existsSync?.(entry.path) || false,
      })
    }

    if (scope.agent?.slug) {
      const resolvedWrap = resolveAgentSettingsSafe(scope.agent.slug)
      const agentYaml =
        loader?.agent?.getYamlConfigPath?.(scope.agent.slug) ||
        (profileRoot
          ? path.join(
              profileRoot,
              '.page',
              'agents',
              `${scope.agent.slug}.yaml`,
            )
          : null)
      if (agentYaml) {
        pushFile(localFiles, {
          label: `${scope.agent.slug}.yaml`,
          layer: 'agent',
          group: 'local',
          path: agentYaml,
        })
      }

      const agentHome = resolveAgentHome(scope.agent.slug)
      if (agentHome) {
        pushFile(localFiles, {
          label: 'AGENTS.md',
          layer: 'agent',
          group: 'local',
          path: path.join(agentHome, 'AGENTS.md'),
        })
      }

      const ctxCwd = scope.context?.cwd || resolvedWrap?.resolved?.cwd
      if (ctxCwd && path.resolve(ctxCwd) !== path.resolve(agentHome || '')) {
        pushFile(localFiles, {
          label: 'AGENTS.md',
          layer: 'context',
          group: 'local',
          path: path.join(ctxCwd, 'AGENTS.md'),
        })
      }

      if (profileRoot) {
        pushFile(inheritedFiles, {
          label: 'profile.yaml',
          layer: 'profile',
          group: 'inherited',
          path: path.join(profileRoot, '.page', 'profile.yaml'),
        })
        pushFile(inheritedFiles, {
          label: 'tui/config.yaml',
          layer: 'tui',
          group: 'inherited',
          path: path.join(profileRoot, '.page', 'tui', 'config.yaml'),
        })
      }

      for (const pf of resolvedWrap?.resolved?.promptFiles || []) {
        pushFile(inheritedFiles, {
          label: path.basename(pf),
          layer: 'group:prompt',
          group: 'inherited',
          path: pf,
        })
      }

      const prov = resolvedWrap?.provenance || {}
      for (const steps of Object.values(prov)) {
        for (const step of steps) {
          if (
            step.source &&
            (step.source.endsWith('.yaml') || step.source.endsWith('.yml'))
          ) {
            pushFile(inheritedFiles, {
              label: path.basename(step.source),
              layer: step.layer,
              group: 'inherited',
              path: step.source,
            })
          }
        }
      }

      const roots = resolveComputedContextFiles({
        cwd: ctxCwd || agentHome || profileRoot,
        contextRoots: resolvedWrap?.resolved?.contextRoots || [],
        fs,
      })
      for (const r of roots) {
        if (r?.path && path.isAbsolute(r.path)) {
          pushFile(inheritedFiles, {
            label: path.basename(r.path),
            layer: 'AGENTS.md',
            group: 'inherited',
            path: r.path,
          })
        }
      }
    } else if (profileRoot) {
      pushFile(localFiles, {
        label: 'profile.yaml',
        layer: 'profile',
        group: 'local',
        path: path.join(profileRoot, '.page', 'profile.yaml'),
      })
      pushFile(localFiles, {
        label: 'AGENTS.md',
        layer: 'profile',
        group: 'local',
        path: path.join(profileRoot, 'AGENTS.md'),
      })
      pushFile(localFiles, {
        label: 'tui/config.yaml',
        layer: 'tui',
        group: 'local',
        path: path.join(profileRoot, '.page', 'tui', 'config.yaml'),
      })

      const settingsYaml = path.join(homeDir, '.page', 'settings.yaml')
      pushFile(inheritedFiles, {
        label: 'settings.yaml',
        layer: 'settings',
        group: 'inherited',
        path: settingsYaml,
      })

      const roots = resolveComputedContextFiles({ cwd: profileRoot, fs })
      for (const r of roots) {
        if (r?.path && path.isAbsolute(r.path)) {
          pushFile(inheritedFiles, {
            label: path.basename(r.path),
            layer: 'AGENTS.md',
            group: 'inherited',
            path: r.path,
          })
        }
      }
    }

    return [...localFiles, ...inheritedFiles]
  }

  const readYamlMapping = (filePath) => {
    if (!filePath || !fs.existsSync?.(filePath)) return {}
    try {
      const parsed = YAML.parse(fs.readFileSync(filePath, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : {}
    } catch {
      return {}
    }
  }

  const patchYamlFile = async ({
    filePath,
    dotPath,
    value,
    unset = false,
  } = {}) => {
    if (!filePath) return { ok: false, error: 'Missing file path.' }
    try {
      const data = readYamlMapping(filePath)
      if (unset) unsetByDotPath(data, dotPath)
      else setByDotPath(data, dotPath, value)
      const dir = path.dirname(filePath)
      if (dir && fs.mkdirSync && !fs.existsSync?.(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
      fs.writeFileSync(filePath, YAML.stringify(data))
      if (
        loader?.groupStore &&
        ['groups', 'resources', 'skills'].includes(
          String(dotPath || '').split('.')[0],
        )
      ) {
        try {
          const allAgents = loader.agent?.listEntries?.() || []
          const matched = allAgents.find((a) => a.filePath === filePath)
          if (matched) {
            const { syncAgentLinks } = require('../groups/sync')
            const { resolved } = loader.resolveAgentSettings(matched.slug)
            syncAgentLinks({
              agentSlug: matched.slug,
              agentHome: resolved.home,
              resolved,
              groupStore: loader.groupStore,
              resolveSkillPath: (s, home) => loader.resolveSkillPath(s, home),
              fs,
            })
          }
        } catch {}
      }
      await refreshWorkspace()
      state.toast = {
        text: unset ? `Unset ${dotPath}` : `Saved ${dotPath}`,
        level: 'ok',
      }
      redraw?.()
      return { ok: true, data }
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
      redraw?.()
      return { ok: false, error: err.message }
    }
  }

  const resolveEffectiveSettings = (scope) => {
    if (scope?.agent?.slug) {
      return (
        resolveAgentSettingsSafe(scope.agent.slug) || {
          resolved: {},
          provenance: {},
        }
      )
    }
    const profilePath = loader?.profile?.getProfileYamlPath?.()
    const settingsPath = path.join(homeDir, '.page', 'settings.yaml')
    const settingsData = readYamlMapping(settingsPath)
    const profileData = readYamlMapping(profilePath)
    const merged = {
      ...settingsData,
      ...profileData,
      compaction: {
        ...(settingsData.compaction || {}),
        ...(profileData.compaction || {}),
      },
    }
    const provenance = {}
    for (const k of Object.keys(settingsData)) provenance[k] = 'settings.yaml'
    for (const k of Object.keys(profileData)) provenance[k] = 'profile.yaml'
    return { resolved: merged, provenance }
  }

  const stopWatchers = () => {
    if (sessionAbort) {
      sessionAbort.abort()
      sessionAbort = null
    }
    if (logWatcher) {
      try {
        logWatcher.close()
      } catch {}
      logWatcher = null
    }
    currentSessionFile = null
    currentLogFile = null
  }

  const readLogTail = (logFile) => {
    if (!logFile || !fs.existsSync || !fs.existsSync(logFile)) return ''
    try {
      const raw = fs.readFileSync(logFile, 'utf8')
      return raw.length > MAX_LOG_CHARS ? raw.slice(-MAX_LOG_CHARS) : raw
    } catch {
      return ''
    }
  }

  const syncWatchers = () => {
    const scope = computeScope(state)
    const nextSessionFile = scope.context?.sessionFile || null
    const nextLogFile = scope.agent
      ? path.join(resolveAgentHome(scope.agent.slug), 'agent.log')
      : null

    if (nextSessionFile !== currentSessionFile) {
      if (sessionAbort) {
        sessionAbort.abort()
        sessionAbort = null
      }
      currentSessionFile = nextSessionFile
      state.sessionFile = nextSessionFile
      state.entries = []
      if (nextSessionFile) {
        const controller = new AbortController()
        sessionAbort = controller
        tailImpl({
          sessionFile: nextSessionFile,
          count: MAX_TAIL_ENTRIES,
          follow: true,
          signal: controller.signal,
          fs,
          onEntry: (entry, meta) => {
            state.entries = [
              ...state.entries.slice(-(MAX_TAIL_ENTRIES - 1)),
              {
                entry,
                lineNumber: meta?.lineNumber || state.entries.length + 1,
              },
            ]
            redraw?.()
          },
        }).catch(() => {})
      }
    }

    if (nextLogFile !== currentLogFile) {
      if (logWatcher) {
        try {
          logWatcher.close()
        } catch {}
        logWatcher = null
      }
      currentLogFile = nextLogFile
      state.logFile = nextLogFile
      state.logText = readLogTail(nextLogFile)
      if (nextLogFile && fs.existsSync?.(nextLogFile) && fs.watch) {
        try {
          logWatcher = fs.watch(nextLogFile, () => {
            state.logText = readLogTail(nextLogFile)
            redraw?.()
          })
        } catch {}
      }
    }
  }

  const onScopeUpdated = async () => {
    await refreshWorkspace()
    syncWatchers()
    const scope = computeScope(state)
    const plugins = getPlugins?.() || []
    const relevant = plugins.filter((p) => isPluginRelevant(p, scope))
    if (!relevant.some((p) => p.id === state.activeItemId)) {
      state.activeItemId =
        relevant[0]?.id || (scope.agent ? 'live' : 'overview')
    }
    state.menuCursor = Math.max(
      0,
      relevant.findIndex((p) => p.id === state.activeItemId),
    )
    for (const p of plugins) {
      try {
        p.onScopeChange?.(scope)
      } catch {}
    }
    redraw?.()
  }

  const selectScope = async (slug) => {
    state.selectedAgentSlug = slug ? toSlug(slug) : null
    state.selectedContextSlug = null
    state.activeItemId = state.selectedAgentSlug ? 'live' : 'overview'
    state.menuCursor = 0
    await onScopeUpdated()
  }

  const selectContext = async (slug) => {
    if (!state.selectedAgentSlug || !slug) return
    state.selectedContextSlug = toSlug(slug)
    try {
      contextManager?.use?.(state.selectedAgentSlug, state.selectedContextSlug)
    } catch {}
    await onScopeUpdated()
  }

  const createContext = async (name, cwd = null) => {
    if (!state.selectedAgentSlug || !String(name || '').trim()) return null
    const res = contextManager?.create?.(state.selectedAgentSlug, name, {
      ...(cwd ? { cwd } : {}),
      activate: true,
    })
    if (res?.ok) {
      state.selectedContextSlug = res.context.slug
      await onScopeUpdated()
    }
    return res
  }

  const dispatchAgent = async ({ agent, context, op = 'follow', message }) => {
    const slug = toSlug(agent || state.selectedAgentSlug)
    if (!slug || !String(message || '').trim()) return { ok: false }
    const { wakeAndConnectAgent } = require('../runtime/wakeAgent')
    const wakeRes = await wakeAndConnectAgent({
      agentId: slug,
      loader,
      contextManager,
      tracker,
      agentsRoot: loader.agentsRoot,
      startImpl,
      clientFactory,
    })
    if (!wakeRes.ok) {
      state.toast = { text: wakeRes.error, level: 'error' }
      redraw?.()
      return { ok: false, error: wakeRes.error }
    }
    const client = wakeRes.client
    const ctxObj = context
      ? contextManager?.get?.(slug, context)
      : state.selectedContextSlug
        ? contextManager?.get?.(slug, state.selectedContextSlug)
        : null

    let targetContext = null
    if (ctxObj) {
      if (op === 'follow') {
        targetContext = {
          sessionFile: ctxObj.sessionFile,
          sessionName: ctxObj.name || ctxObj.title,
          cwd: ctxObj.cwd,
        }
      } else {
        await ensureTargetContext({ client, context: ctxObj })
      }
    }

    state.dispatchedPending = true
    state.toast = {
      text: `Sending (${op}) to ${slug}...`,
      level: 'info',
      sticky: true,
    }
    redraw?.()

    try {
      const res = await client.request(
        {
          op,
          message,
          await: true,
          ...(targetContext ? { targetContext } : {}),
        },
        {
          onEvent: (ev) => {
            if (ev?.event === 'dispatched') {
              state.toast = {
                text: `${slug}: dispatched (${op})`,
                level: 'info',
                sticky: true,
              }
              redraw?.()
            }
          },
        },
      )
      state.dispatchedPending = false
      state.toast = res?.ok
        ? { text: `${slug}: turn settled`, level: 'ok' }
        : { text: res?.error || 'Dispatch failed', level: 'error' }
      await refreshWorkspace()
      redraw?.()
      return res
    } catch (err) {
      state.dispatchedPending = false
      state.toast = { text: err.message, level: 'error' }
      redraw?.()
      return { ok: false, error: err.message }
    }
  }

  const interruptAgent = async (slugRef = state.selectedAgentSlug) => {
    const slug = toSlug(slugRef || '')
    if (!slug) return
    try {
      const client = clientFactory({
        socketPath: resolveControlSocketPath({
          agentsRoot: loader.agentsRoot,
          agent: slug,
        }),
      })
      await client.request(
        { op: 'interrupt', message: '' },
        { timeoutMs: 1500 },
      )
      state.toast = { text: `Interrupted ${slug}`, level: 'warn' }
      await refreshWorkspace()
      redraw?.()
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
      redraw?.()
    }
  }

  const toggleAgentRun = async (slugRef = state.selectedAgentSlug) => {
    const slug = toSlug(slugRef || '')
    const ag = state.agents.find((a) => a.slug === slug)
    if (!ag) return
    if (ag.running && ag.pid) {
      try {
        process.kill(ag.pid, 'SIGTERM')
        state.toast = { text: `Slept ${ag.slug} (SIGTERM)`, level: 'warn' }
      } catch (err) {
        state.toast = { text: err.message, level: 'error' }
      }
      await refreshWorkspace()
      redraw?.()
      return
    }
    if (ag.enabled === false) {
      state.toast = {
        text: `Agent '${ag.slug}' is disabled — press [e] to enable`,
        level: 'error',
      }
      redraw?.()
      return
    }
    try {
      const resolved = loader.resolveAgentSettings(ag.slug, {}).resolved
      if (resolved.home && !fs.existsSync?.(resolved.home) && fs.mkdirSync) {
        fs.mkdirSync(resolved.home, { recursive: true })
      }
      const synced = loader.syncAgentLinks?.(ag.slug, {}) || null
      const { resolveAgentContext } = require('../runtime/agentSession')
      const ctxRes = resolveAgentContext({
        contextManager,
        agent: ag.slug,
        cwd: resolved.cwd,
        home: resolved.home,
        fs,
      })
      if (!ctxRes.ok) {
        throw new Error(ctxRes.error || 'Failed to resolve agent session.')
      }
      const cwdMatchesHome =
        resolved.home &&
        path.resolve(ctxRes.context.cwd) === path.resolve(resolved.home)
      const skills =
        synced && resolved.home && !cwdMatchesHome
          ? (synced.skills || []).map((name) =>
              path.join(resolved.home, '.agents', 'skills', name),
            )
          : []
      const extensions = loader.resolveExtensionPath
        ? (resolved.extensions || [])
            .map((e) => loader.resolveExtensionPath(e, resolved.home))
            .filter(Boolean)
        : []
      const displayName = resolved.name || ag.slug
      const identityLine = `Your agent ID/slug is '${ag.slug}' and your given name is '${displayName}'${resolved.description ? ` (${resolved.description})` : ''}. Use '${ag.slug}' in CLI/control calls and '${displayName}' when addressed by name.`
      const started = await startImpl({
        agent: ag.slug,
        name: displayName,
        description: resolved.description || null,
        home: resolved.home,
        context: ctxRes.context,
        sessionsDir: contextManager.getSessionsDir(ag.slug),
        agentsRoot: loader.agentsRoot,
        model: resolved.model,
        thinking: resolved.thinking,
        skills,
        extensions,
        env: resolved.env || {},
        compaction: resolved.compaction,
        contextRoots: resolved.contextRoots,
        promptFiles: resolved.promptFiles || [],
        instructions: [identityLine, ...(resolved.instructions || [])],
        idleTimeoutMs: resolved.idleTimeoutMs ?? 10 * 60 * 1000,
        interactive: false,
        sessionTracker: tracker,
      })
      state.toast = {
        text: `Woke ${ag.slug} (pid=${started?.pid || '?'})`,
        level: 'ok',
      }
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
    }
    await refreshWorkspace()
    redraw?.()
  }

  const toggleAgentEnabled = async (slugRef = state.selectedAgentSlug) => {
    const slug = toSlug(slugRef || '')
    const ag = state.agents.find((a) => a.slug === slug)
    if (!ag) return
    const nextEnabled = ag.enabled === false
    try {
      const yamlPath =
        loader?.agent?.getYamlConfigPath?.(slug) ||
        path.join(loader.agentsRoot, '.page', 'agents', `${slug}.yaml`)
      if (loader?.mergeAgentSettings) {
        loader.mergeAgentSettings(slug, { enabled: nextEnabled })
      } else {
        await patchYamlFile({
          filePath: yamlPath,
          dotPath: 'enabled',
          value: nextEnabled,
        })
      }
      if (!nextEnabled && ag.running && ag.pid) {
        try {
          process.kill(ag.pid, 'SIGTERM')
        } catch {}
      }
      state.toast = {
        text: nextEnabled
          ? `Enabled ${slug} (wake-on-message on)`
          : `Disabled ${slug}`,
        level: nextEnabled ? 'ok' : 'warn',
      }
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
    }
    await refreshWorkspace()
    redraw?.()
  }

  const rotateSession = async (slugRef = state.selectedAgentSlug) => {
    const slug = toSlug(slugRef || '')
    if (!slug || !contextManager?.rotateSession) return { ok: false }
    const resolved = resolveAgentSettingsSafe(slug)?.resolved || {}
    const cwd = resolved.cwd || resolved.home || null
    const rotated = contextManager.rotateSession(slug, { cwd })
    if (!rotated?.ok) {
      state.toast = { text: rotated?.error || 'Reset failed', level: 'error' }
      redraw?.()
      return rotated
    }
    const ag = state.agents.find((a) => a.slug === slug)
    if (ag?.running) {
      try {
        const client = clientFactory({
          socketPath: resolveControlSocketPath({
            agentsRoot: loader.agentsRoot,
            agent: slug,
          }),
        })
        await client.request({
          op: 'switch_context',
          sessionFile: rotated.context.sessionFile,
          sessionName: rotated.context.name,
          cwd: rotated.context.cwd,
        })
      } catch {}
    }
    state.selectedContextSlug = rotated.context.slug
    await onScopeUpdated()
    state.toast = {
      text: `Started fresh session for ${slug}`,
      level: 'ok',
    }
    redraw?.()
    return rotated
  }

  const startPolling = (intervalMs = 2000) => {
    if (pollTimer) return
    pollTimer = setInterval(() => {
      refreshWorkspace()
        .then(() => redraw?.())
        .catch(() => {})
    }, intervalMs)
    pollTimer.unref?.()
  }

  const stop = () => {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    stopWatchers()
  }

  return {
    refreshWorkspace,
    listScopeConfigFiles,
    readYamlMapping,
    patchYamlFile,
    resolveEffectiveSettings,
    syncWatchers,
    onScopeUpdated,
    selectScope,
    selectContext,
    createContext,
    dispatchAgent,
    interruptAgent,
    toggleAgentRun,
    toggleAgentEnabled,
    rotateSession,
    listAvailableTemplates,
    listAvailableSkills: () => {
      const seen = new Set()
      const searchDirs = [
        loader?.profileRoot
          ? path.join(loader.profileRoot, '.agents', 'skills')
          : null,
        homeDir ? path.join(homeDir, '.agents', 'skills') : null,
        path.resolve(__dirname, '../../skills'),
      ].filter(Boolean)
      const { scanSkillDir } = require('../cli/skillsScan')
      const out = []
      for (const dir of searchDirs) {
        for (const sk of scanSkillDir(dir, fs)) {
          if (seen.has(sk.name)) continue
          seen.add(sk.name)
          out.push(sk)
        }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name))
    },
    listAvailableGroups: () => {
      if (!loader?.groupStore) return []
      try {
        return loader.groupStore.listGroups()
      } catch {
        return []
      }
    },
    listAvailableResources: () => {
      if (!loader?.groupStore) return {}
      try {
        return loader.groupStore.loadResources()
      } catch {
        return {}
      }
    },
    getModelCatalogState: () => modelCatalog.getState(),
    loadModels: (opts) => modelCatalog.loadModels(opts),
    createAgent,
    removeAgent,
    startPolling,
    stop,
  }
}

module.exports = {
  extractFeedPreviewLines,
  extractSessionUsagePct,
  TuiRuntime,
}
