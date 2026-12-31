const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')
const { Tui } = require('@sullux/tui')
const { detectCapabilities } = require('./theme')
const { createInitialState, computeScope } = require('./state')
const {
  loadTuiConfig,
  loadSkillPlugins,
  resolveProfileRoot,
} = require('./plugins')
const { openInEditorAsync } = require('./editor')
const dateField = require('./dateField')
const { buildCoreActions, KeyRouter, focusIdForRing } = require('./keymap')
const { TuiRuntime } = require('./runtime')
const { buildRootView } = require('./view')
const { LiveBuiltinPlugin } = require('./plugins/live')
const { GroupsBuiltinPlugin } = require('./plugins/groups')
const { LogsBuiltinPlugin } = require('./plugins/logs')
const { ConfigBuiltinPlugin } = require('./plugins/config')
const { OverviewBuiltinPlugin } = require('./plugins/overview')
const { ensureSkillBinsInPath } = require('../services/env')

const createPageTui = ({
  flags = {},
  loader,
  tracker,
  contextManager,
  controlClientFactory,
  startImpl,
  tailImpl,
  spawnImpl,
  execFileImpl,
  readClipboard,
  homeDir = os.homedir(),
  repoRoot = path.resolve(__dirname, '../..'),
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  tuiFactory = Tui,
  fs,
} = {}) => {
  const profileName =
    flags.profile ||
    loader?.activeProfileName ||
    loader?.getProfileInfo?.()?.active ||
    loader?.profileName ||
    'default'

  const state = createInitialState({
    profile: profileName,
    initialAgent: flags.agent || null,
    initialContext: flags.context || null,
    initialPlugin: flags.plugin || null,
  })
  state.capabilities = detectCapabilities(env)

  const tuiConfig = loadTuiConfig({ loader, homeDir, fs })
  let app = null
  let plugins = []
  let runtime = null
  let keyRouter = null
  let suspending = false

  const redraw = () => app?.redraw?.()
  const setFocus = (id) => {
    if (app?.ctx?.setFocus) app.ctx.setFocus(id)
  }

  const suspendTui = (fn) => {
    if (!app) return fn?.()
    const prevFocus = app?.ctx?.focusedId || focusIdForRing(state)
    suspending = true
    app.stop()
    try {
      return fn?.()
    } finally {
      suspending = false
      app.start()
      if (prevFocus) setFocus(prevFocus)
      runtime?.refreshWorkspace?.()?.then?.(() => redraw())
      redraw()
    }
  }

  const openAgentsModal = () => {
    if (state.focusRing === 'agents') return
    state._preModalRing = state.focusRing
    state.agentsModalOpen = true
    const idx = state.selectedAgentSlug
      ? state.agents.findIndex((a) => a.slug === state.selectedAgentSlug)
      : -1
    state.pickerCursor = idx >= 0 ? idx + 1 : 0
    setFocus('agentsModalPane')
    redraw()
  }

  const openCreateAgentOverlay = () => {
    const templates = runtime?.listAvailableTemplates?.() || ['(none)']
    const defaultIdx = Math.max(0, templates.indexOf('assistant'))
    state.overlay = {
      kind: 'createAgent',
      returnRing: state.focusRing,
      field: 'name',
      name: '',
      description: '',
      templates,
      templateIdx: defaultIdx,
      model: '',
      thinkingIdx: 0,
      error: null,
    }
    state.mode = 'edit'
    setFocus('createAgentNameInput')
    runtime?.loadModels?.()
    redraw()
  }

  const openModelPicker = ({
    title = 'Select Model',
    initialValue = '',
    allowUnset = true,
    onSelect,
    onCancel,
  } = {}) => {
    const parentOverlay =
      state.overlay && state.overlay.kind !== 'modelPicker'
        ? state.overlay
        : null
    state.overlay = {
      kind: 'modelPicker',
      title,
      query: initialValue,
      cursor: 0,
      allowUnset,
      parentOverlay,
      returnRing: parentOverlay ? parentOverlay.returnRing : state.focusRing,
      onSelect,
      onCancel,
    }
    state.mode = 'edit'
    setFocus('modelPickerInput')
    const cat = runtime?.getModelCatalogState?.()
    if (!cat?.loaded) {
      runtime?.loadModels?.()?.then?.(() => redraw())
    }
    redraw()
  }

  const getPlugins = () => plugins
  const getActions = () => [
    ...buildCoreActions({
      state,
      runtime,
      pluginsRef: getPlugins,
      setFocus,
      openAgentsModal,
      openCreateAgentOverlay,
    }),
    ...plugins.flatMap((p) =>
      (p.actions || []).map((a) => ({
        ...a,
        run: (payload) => a.run(host, payload),
      })),
    ),
  ]

  const host = {
    getScope: () => computeScope(state),
    get capabilities() {
      return state.capabilities
    },
    redraw,
    notify: (text, level = 'info') => {
      state.toast = { text: String(text), level }
      redraw()
    },
    confirm: (prompt) =>
      new Promise((resolve) => {
        state.overlay = { kind: 'confirm', prompt, resolve }
        redraw()
      }),
    openContext: async ({ agent, context }) => {
      if (agent) await runtime?.selectScope(agent)
      if (context) await runtime?.selectContext(context)
      state.activeItemId = 'live'
      state.agentsModalOpen = false
      state.focusRing = 'main'
      setFocus('mainPane')
      redraw()
    },
    enterEditMode: (inputId, { onCancel, onKey } = {}) => {
      state.mode = 'edit'
      state.onCancelEdit = typeof onCancel === 'function' ? onCancel : null
      state.onEditKey = typeof onKey === 'function' ? onKey : null
      if (inputId) setFocus(inputId)
      redraw()
    },
    openModelPicker,
    openPropertyHelp: (meta) => {
      state.overlay = {
        kind: 'propertyHelp',
        meta: meta || {},
        returnRing: state.focusRing,
      }
      setFocus('propertyHelpOverlay')
      redraw()
    },
    openChecklistPicker: ({
      title = 'Select Items',
      subtitle = '',
      items = [],
      onConfirm,
    } = {}) => {
      state.overlay = {
        kind: 'checklistPicker',
        title,
        subtitle,
        items: items.map((it) => ({ ...it })),
        cursor: 0,
        returnRing: state.focusRing,
        onConfirm,
      }
      state.mode = 'edit'
      setFocus('checklistPickerOverlay')
      redraw()
    },
    dateField,
    exitEditMode: () => {
      state.onCancelEdit = null
      state.onEditKey = null
      state.mode = 'nav'
      state.focusRing = 'main'
      setFocus('mainPane')
      redraw()
    },
    openInEditor: (filePath) => {
      const res = openInEditorAsync({
        filePath,
        editorConfig: tuiConfig.editor,
        env,
        fs,
        suspendTui,
        ...(spawnImpl ? { spawnImpl } : {}),
      })
      state.toast = res.ok
        ? {
            text:
              res.mode === 'terminal'
                ? `Closed ${path.basename(filePath)} (${res.bin})`
                : `Opened ${path.basename(filePath)} (${res.bin})`,
            level: 'ok',
          }
        : { text: res.error, level: 'error' }
      redraw()
      return res
    },
    dispatchAgent: (opts) => runtime?.dispatchAgent(opts),
    runAction: (id, payload) => keyRouter.runActionById(id, payload),
    loadYaml: (absPath, modules) =>
      app?.loader?.loadFile?.(absPath, modules) || YAML.parse,
    listAgents: () => state.agents,
    listContexts: () => state.contexts,
    getAgentSettings: (scope) => {
      if (!scope?.agent?.slug) return []
      const out = []
      for (const p of getPlugins()) {
        if (typeof p.getAgentSettings !== 'function') continue
        try {
          const rows = p.getAgentSettings({ scope, agent: scope.agent })
          if (Array.isArray(rows)) out.push(...rows)
        } catch {}
      }
      return out
    },
    profileRoot: resolveProfileRoot(loader),
    agentsRoot: loader?.agentsRoot || null,
    homeDir,
    repoRoot,
  }

  runtime = TuiRuntime({
    state,
    loader,
    tracker,
    contextManager,
    clientFactory: controlClientFactory,
    tailImpl,
    startImpl,
    execFileImpl,
    homeDir,
    fs,
    redraw,
    getPlugins,
  })

  const scrollStageBy = (mode) => {
    const scrollId =
      state.activeItemId === 'logs'
        ? 'logsScroll'
        : state.activeItemId === 'live'
          ? 'sessionScroll'
          : null
    const node = scrollId ? app?.ctx?.elementById?.(scrollId) : null
    const cur = node?.effectiveScroll ?? 0
    const max = node?.maxScroll ?? 0
    if (mode === 'bottom') {
      state.stickyScroll = true
      state.stageScrollTarget = undefined
      return
    }
    state.stickyScroll = false
    if (mode === 'top') state.stageScrollTarget = 0
    else if (mode === 'down') state.stageScrollTarget = Math.min(max, cur + 10)
    else if (mode === 'up') state.stageScrollTarget = Math.max(0, cur - 10)
    else if (mode === 'downLine')
      state.stageScrollTarget = Math.min(max, cur + 2)
    else if (mode === 'upLine') state.stageScrollTarget = Math.max(0, cur - 2)
  }

  keyRouter = KeyRouter({
    state,
    loader,
    runtime,
    getPlugins,
    getActions,
    getCtx: () => app?.ctx,
    openModelPicker,
    keybindings: tuiConfig.keybindings,
    setFocus,
    redraw,
    onScrollStage: scrollStageBy,
    ...(readClipboard ? { readClipboard } : {}),
  })

  const builtinFactories = [
    OverviewBuiltinPlugin({
      state,
      loader,
      getPlugins,
      onOpenAgents: openAgentsModal,
      homeDir,
      repoRoot,
      fs,
    }),
    LiveBuiltinPlugin({ state, runtime, setFocus, redraw }),
    LogsBuiltinPlugin({ state }),
    ConfigBuiltinPlugin({ runtime, fs }),
    GroupsBuiltinPlugin({ state, loader, runtime, homeDir, repoRoot, fs }),
  ]

  const loaded = loadSkillPlugins({
    host,
    tuiConfig,
    builtinFactories,
    loader,
    homeDir,
    repoRoot,
    fs,
  })
  plugins = loaded.plugins

  const rootViewFactory = buildRootView({
    state,
    loader,
    runtime,
    getPlugins,
    getActions,
    keyRouter,
    onOpenAgents: openAgentsModal,
    onToggleRail: () => keyRouter.runActionById('core.rail.toggle'),
    onToggleSplit: () => keyRouter.runActionById('core.stage.split.toggle'),
    onToggleHelp: () => keyRouter.runActionById('core.help.toggle'),
    setFocus,
    redraw,
    stdout,
  })

  app = tuiFactory({
    view: {
      type: 'layout',
      width: 'fill',
      height: 'fill',
      onKeyPreview: (ctx, ev) => keyRouter?.handleKeyPreview(ctx, ev),
      inner: '@root:render',
    },
    modules: {
      root: { render: rootViewFactory },
    },
    state: {
      focusedId: focusIdForRing(state),
    },
    truecolor: state.capabilities.truecolor,
    mouse: true,
    onCopy: (_ctx, meta) => {
      if (!meta?.text) return
      state.toast = {
        text: `Selection copied to clipboard (${meta.chars} chars)`,
        level: 'ok',
      }
      redraw()
    },
    autoFocus: false,
    stdin,
    stdout,
  })

  const start = async ({ poll = true } = {}) => {
    ensureSkillBinsInPath({ repoRoot })
    await runtime.onScopeUpdated()
    for (const p of plugins) {
      try {
        await p.onMount?.()
      } catch {}
    }
    if (poll) runtime.startPolling()
    app.start()
    return app
  }

  const stop = async () => {
    runtime.stop()
    for (const p of plugins) {
      try {
        await p.onUnmount?.()
      } catch {}
    }
    app.stop()
  }

  return {
    app,
    state,
    host,
    runtime,
    keyRouter,
    plugins,
    pluginErrors: loaded.errors,
    isSuspending: () => suspending,
    start,
    stop,
  }
}

const runPageTui = async (opts = {}) => {
  const tui = createPageTui(opts)
  await tui.start()
  await new Promise((resolve) => {
    tui.app.onExit(() => {
      if (tui.isSuspending?.()) return
      tui.runtime.stop()
      resolve()
    })
  })
  return 0
}

module.exports = {
  createPageTui,
  runPageTui,
}
