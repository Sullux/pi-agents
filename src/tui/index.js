const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')
const { Tui } = require('@sullux/tui')
const { detectCapabilities } = require('./theme')
const { createInitialState, computeScope } = require('./state')
const { loadTuiConfig, loadSkillPlugins } = require('./plugins')
const { buildCoreActions, KeyRouter } = require('./keymap')
const { TuiRuntime } = require('./runtime')
const { buildRootView } = require('./view')
const { isBlockCollapsed, toggleBlockCollapsed } = require('./state')
const { formatEntryModel } = require('../session/formatter')

const createPageTui = ({
  flags = {},
  loader,
  tracker,
  contextManager,
  controlClientFactory,
  startImpl,
  tailImpl,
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

  const redraw = () => app?.redraw?.()
  const setFocus = (id) => {
    if (app?.ctx?.setFocus) app.ctx.setFocus(id)
  }

  const getPlugins = () => plugins
  const getActions = () => [
    ...buildCoreActions({
      state,
      runtime,
      pluginsRef: getPlugins,
      setFocus,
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
      if (agent) await runtime?.selectAgent(agent)
      if (context) await runtime?.selectContext(context)
      state.activeTab = 'session'
      state.focusedPane = 'stage'
      setFocus('stageFocus')
      redraw()
    },
    dispatchAgent: (opts) => runtime?.dispatchAgent(opts),
    runAction: (id, payload) => keyRouter.runActionById(id, payload),
    loadYaml: (absPath, modules) =>
      app?.loader?.loadFile?.(absPath, modules) || YAML.parse,
    listAgents: () => state.agents,
    listContexts: () => state.contexts,
    profileRoot:
      loader?.profileRoot ||
      (loader?.agentsRoot
        ? path.dirname(path.dirname(loader.agentsRoot))
        : null),
    agentsRoot: loader?.agentsRoot || null,
  }

  runtime = TuiRuntime({
    state,
    loader,
    tracker,
    contextManager,
    clientFactory: controlClientFactory,
    tailImpl,
    startImpl,
    fs,
    redraw,
    getPlugins,
  })

  const scrollStageBy = (mode) => {
    const scrollId =
      state.activeTab === 'logs'
        ? 'logsScroll'
        : state.activeTab === 'session'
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

  const toggleLatestBlock = () => {
    for (let i = state.entries.length - 1; i >= 0; i--) {
      const entry = state.entries[i]?.entry || state.entries[i]
      const model = formatEntryModel(entry)
      const blk = model?.blocks?.find((b) => b.collapsible)
      if (blk) {
        isBlockCollapsed(state, model.id, blk.id, true)
        toggleBlockCollapsed(state, model.id, blk.id, true)
        return
      }
    }
  }

  const keyRouter = KeyRouter({
    state,
    runtime,
    getPlugins,
    getActions,
    keybindings: tuiConfig.keybindings,
    setFocus,
    redraw,
    onSelectAgent: (slug) => runtime.selectAgent(slug),
    onSelectContext: (slug) => runtime.selectContext(slug),
    onToggleStageBlock: toggleLatestBlock,
    onScrollStage: scrollStageBy,
  })

  const loaded = loadSkillPlugins({
    host,
    tuiConfig,
    loader,
    homeDir,
    repoRoot,
    fs,
  })
  plugins = loaded.plugins

  const rootViewFactory = buildRootView({
    state,
    runtime,
    getPlugins,
    getActions,
    keyRouter,
    onToggleRail: () => keyRouter.runActionById('core.rail.toggle'),
    onSelectAgent: (slug) => runtime.selectAgent(slug),
    onSelectContext: (slug) => runtime.selectContext(slug),
    onSelectPlugin: (p) => {
      state.activeTab = `plugin:${p.id}`
      state.lastPluginId = p.id
      state.focusedPane = 'stage'
      setFocus('stageFocus')
      redraw()
    },
    setFocus,
    redraw,
    stdout,
  })

  app = tuiFactory({
    view: {
      type: 'layout',
      width: 'fill',
      height: 'fill',
      inner: '@root:render',
    },
    modules: {
      root: { render: rootViewFactory },
    },
    state: {
      focusedId: state.selectedAgentSlug ? 'stageFocus' : 'railAgents',
    },
    truecolor: state.capabilities.truecolor,
    mouse: true,
    autoFocus: false,
    stdin,
    stdout,
  })

  const start = async ({ poll = true } = {}) => {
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
    start,
    stop,
  }
}

const runPageTui = async (opts = {}) => {
  const tui = createPageTui(opts)
  await tui.start()
  await new Promise((resolve) => {
    tui.app.onExit(() => {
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
