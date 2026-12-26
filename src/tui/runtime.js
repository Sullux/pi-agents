const defaultFs = require('node:fs')
const path = require('node:path')
const { ControlClient } = require('../bridge/client')
const { resolveControlSocketPath } = require('../bridge/socketPath')
const { ensureTargetContext } = require('../bridge/ensureContext')
const { tailSessionFile } = require('../session/tail')
const { startAgentSession } = require('../runtime/agentSession')
const { computeScope } = require('./state')
const { isPluginRelevant } = require('./plugins')
const { toSlug } = require('../slug')

const MAX_TAIL_ENTRIES = 120
const MAX_LOG_CHARS = 24000

const TuiRuntime = ({
  state,
  loader,
  tracker,
  contextManager,
  clientFactory = ControlClient,
  tailImpl = tailSessionFile,
  startImpl = startAgentSession,
  fs = defaultFs,
  redraw,
  getPlugins,
} = {}) => {
  let sessionAbort = null
  let logWatcher = null
  let pollTimer = null
  let currentSessionFile = null
  let currentLogFile = null

  const resolveAgentHome = (agentSlug) => {
    try {
      const res = loader.resolveAgentSettings?.(agentSlug, {})
      return res?.resolved?.home || path.join(loader.agentsRoot, agentSlug)
    } catch {
      return path.join(loader.agentsRoot, agentSlug)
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
      agents.push({
        id: entry.id || entry.slug,
        slug: entry.slug,
        name: entry.name || entry.slug,
        running: Boolean(sess),
        pid: sess?.pid || null,
        busy: Boolean(status?.isStreaming),
        model: status?.model || null,
        queuedFollowUps: status?.queuedFollowUps || 0,
        home: resolveAgentHome(entry.slug),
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
    if (state.activeTab.startsWith('plugin:')) {
      const pid = state.activeTab.slice(7)
      const p = plugins.find((x) => x.id === pid)
      if (!isPluginRelevant(p, scope)) {
        state.activeTab = state.selectedAgentSlug ? 'session' : 'overview'
      }
    } else if (
      !state.selectedAgentSlug &&
      (state.activeTab === 'session' || state.activeTab === 'logs')
    ) {
      state.activeTab = 'overview'
    } else if (state.selectedAgentSlug && state.activeTab === 'overview') {
      state.activeTab = 'session'
    }
    for (const p of plugins) {
      try {
        p.onScopeChange?.(scope)
      } catch {}
    }
    redraw?.()
  }

  const selectAgent = async (slug) => {
    state.selectedAgentSlug = slug ? toSlug(slug) : null
    state.selectedContextSlug = null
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

  const dispatchAgent = async ({ agent, context, op = 'follow', message }) => {
    const slug = toSlug(agent || state.selectedAgentSlug)
    if (!slug || !String(message || '').trim()) return { ok: false }
    const socketPath = resolveControlSocketPath({
      agentsRoot: loader.agentsRoot,
      agent: slug,
    })
    const client = clientFactory({ socketPath })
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
    state.toast = { text: `Sending (${op}) to ${slug}...`, level: 'info' }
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

  const interruptSelectedAgent = async () => {
    if (!state.selectedAgentSlug) return
    try {
      const client = clientFactory({
        socketPath: resolveControlSocketPath({
          agentsRoot: loader.agentsRoot,
          agent: state.selectedAgentSlug,
        }),
      })
      await client.request(
        { op: 'interrupt', message: '' },
        { timeoutMs: 1500 },
      )
      state.toast = {
        text: `Interrupted ${state.selectedAgentSlug}`,
        level: 'warn',
      }
      await refreshWorkspace()
      redraw?.()
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
      redraw?.()
    }
  }

  const toggleSelectedAgentRun = async () => {
    const ag = state.agents.find((a) => a.slug === state.selectedAgentSlug)
    if (!ag) return
    if (ag.running && ag.pid) {
      try {
        process.kill(ag.pid, 'SIGTERM')
        state.toast = { text: `Stopped ${ag.slug} (SIGTERM)`, level: 'warn' }
      } catch (err) {
        state.toast = { text: err.message, level: 'error' }
      }
      await refreshWorkspace()
      redraw?.()
      return
    }
    try {
      const resolved = loader.resolveAgentSettings(ag.slug, {}).resolved
      const started = await startImpl({
        agent: ag.slug,
        resolved,
        contextManager,
        tracker,
        interactive: false,
      })
      state.toast = {
        text: `Started ${ag.slug} (pid=${started?.pid || '?'})`,
        level: 'ok',
      }
    } catch (err) {
      state.toast = { text: err.message, level: 'error' }
    }
    await refreshWorkspace()
    redraw?.()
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
    syncWatchers,
    onScopeUpdated,
    selectAgent,
    selectContext,
    dispatchAgent,
    interruptSelectedAgent,
    toggleSelectedAgentRun,
    startPolling,
    stop,
  }
}

module.exports = {
  TuiRuntime,
}
