const { computeScope } = require('./state')
const { isPluginRelevant } = require('./plugins')

const formatStroke = (payload = {}) => {
  const mods = []
  if (payload.ctrl) mods.push('ctrl')
  if (payload.alt) mods.push('alt')
  if (
    payload.shift &&
    (String(payload.key || '').length > 1 || payload.ctrl || payload.alt)
  ) {
    mods.push('shift')
  }
  mods.sort()
  const key = String(payload.key || '').toLowerCase()
  return [...mods, key].join('+')
}

const buildCoreActions = ({ state, runtime, pluginsRef, setFocus }) => [
  {
    id: 'core.rail.toggle',
    title: 'Toggle Workspace Rail',
    defaultKey: 'a',
    editKey: 'ctrl+b',
    run: () => {
      state.railOpen = !state.railOpen
      if (
        !state.railOpen &&
        ['agents', 'contexts', 'plugins'].includes(state.focusedPane)
      ) {
        state.focusedPane = 'stage'
        setFocus?.('stageFocus')
      }
    },
  },
  {
    id: 'core.stage.split.toggle',
    title: 'Toggle Split Stage (Session + Plugin)',
    defaultKey: 'v',
    run: () => {
      state.splitStage = !state.splitStage
    },
  },
  {
    id: 'core.composer.enter',
    title: 'Write Message in Composer',
    defaultKey: 'i',
    run: () => {
      if (!state.selectedAgentSlug) return
      if (state.activeTab !== 'session' && !state.splitStage) {
        state.activeTab = 'session'
      }
      state.focusedPane = 'composer'
      state.mode = 'edit'
      setFocus?.('composerInput')
    },
  },
  {
    id: 'core.composer.mode.toggle',
    title: 'Toggle Composer Mode (follow / steer)',
    defaultKey: 'm',
    editKey: 'ctrl+t',
    run: () => {
      state.composerMode = state.composerMode === 'follow' ? 'steer' : 'follow'
      state.toast = {
        text: `Composer mode: ${state.composerMode}`,
        level: 'info',
      }
    },
  },
  {
    id: 'core.agent.interrupt',
    title: 'Interrupt Active Agent Turn',
    defaultKey: 'ctrl+x',
    editKey: 'ctrl+x',
    run: () => runtime?.interruptSelectedAgent?.(),
  },
  {
    id: 'core.agent.toggleRun',
    title: 'Start / Stop Selected Agent',
    defaultKey: 'r',
    run: () => runtime?.toggleSelectedAgentRun?.(),
  },
  {
    id: 'core.help.toggle',
    title: 'Keyboard Shortcuts Help',
    defaultKey: '/',
    editKey: 'ctrl+/',
    run: () => {
      state.overlay = state.overlay?.kind === 'help' ? null : { kind: 'help' }
    },
  },
  {
    id: 'core.palette.open',
    title: 'Open Action Palette',
    defaultKey: ':',
    editKey: 'ctrl+p',
    run: () => {
      state.paletteQuery = ''
      state.paletteIndex = 0
      state.overlay = { kind: 'palette' }
      state.mode = 'edit'
      setFocus?.('paletteInput')
    },
  },
  {
    id: 'core.goto.agents',
    title: 'Go to Agents List',
    seq: 'g,a',
    run: () => {
      state.railOpen = true
      state.focusedPane = 'agents'
      setFocus?.('railAgents')
    },
  },
  {
    id: 'core.goto.contexts',
    title: 'Go to Contexts List',
    seq: 'g,c',
    run: () => {
      state.railOpen = true
      state.focusedPane = 'contexts'
      setFocus?.('railContexts')
    },
  },
  {
    id: 'core.goto.plugins',
    title: 'Go to Plugins List',
    seq: 'g,p',
    run: () => {
      state.railOpen = true
      state.focusedPane = 'plugins'
      setFocus?.('railPlugins')
    },
  },
  {
    id: 'core.goto.session',
    title: 'Go to Session Tab',
    seq: 'g,s',
    run: () => {
      state.activeTab = state.selectedAgentSlug ? 'session' : 'overview'
      state.focusedPane = 'stage'
      setFocus?.('stageFocus')
    },
  },
  {
    id: 'core.goto.logs',
    title: 'Go to Agent Logs Tab',
    seq: 'g,l',
    run: () => {
      state.activeTab = 'logs'
      state.focusedPane = 'stage'
      setFocus?.('stageFocus')
    },
  },
  {
    id: 'core.goto.overview',
    title: 'Go to Profile Overview',
    seq: 'g,h',
    run: () => {
      state.selectedAgentSlug = null
      state.selectedContextSlug = null
      state.activeTab = 'overview'
      state.focusedPane = 'agents'
      setFocus?.('railAgents')
      runtime?.onScopeUpdated?.()
    },
  },
  ...(pluginsRef?.() || [])
    .filter((p) => p.gotoKey)
    .map((p) => ({
      id: `core.goto.plugin.${p.id}`,
      title: `Go to ${p.name}`,
      seq: `g,${p.gotoKey.toLowerCase()}`,
      run: () => {
        state.activeTab = `plugin:${p.id}`
        state.lastPluginId = p.id
        state.focusedPane = 'stage'
        setFocus?.('stageFocus')
      },
    })),
]

const buildWhichKeyHints = ({ state, plugins = [] }) => {
  if (state.pendingSeq !== 'g') return []
  const hints = [
    ['a', 'Agents'],
    ['c', 'Contexts'],
    ['p', 'Plugins'],
    ['s', 'Session'],
    ['l', 'Logs'],
    ['h', 'Profile'],
  ]
  const scope = computeScope(state)
  for (const p of plugins) {
    if (p.gotoKey && isPluginRelevant(p, scope)) {
      hints.push([p.gotoKey, p.name])
    }
  }
  return hints
}

const KeyRouter = ({
  state,
  runtime,
  getPlugins,
  getActions,
  keybindings = {},
  setFocus,
  redraw,
  onSelectAgent,
  onSelectContext,
  onToggleStageBlock,
  onScrollStage,
} = {}) => {
  const paneOrder = () => {
    const list = []
    if (state.railOpen) {
      list.push(['agents', 'railAgents'])
      if (state.selectedAgentSlug) list.push(['contexts', 'railContexts'])
      list.push(['plugins', 'railPlugins'])
    }
    list.push(['stage', 'stageFocus'])
    if (
      state.selectedAgentSlug &&
      (state.activeTab === 'session' || state.splitStage)
    ) {
      list.push(['composer', 'composerShell'])
    }
    return list
  }

  const cyclePane = (dir) => {
    const panes = paneOrder()
    if (!panes.length) return
    const idx = panes.findIndex(([name]) => name === state.focusedPane)
    const next = panes[(idx + dir + panes.length) % panes.length]
    state.focusedPane = next[0]
    state.mode = 'nav'
    setFocus?.(next[1])
  }

  const runActionById = async (id, payload) => {
    const action = (getActions?.() || []).find((a) => a.id === id)
    if (!action) return false
    await action.run(payload)
    redraw?.()
    return true
  }

  const handleOverlayKey = (ev, stroke) => {
    if (stroke === 'escape') {
      state.overlay = null
      state.mode = 'nav'
      setFocus?.(
        state.focusedPane === 'composer' ? 'composerShell' : 'stageFocus',
      )
      redraw?.()
      return true
    }
    if (state.overlay.kind === 'help') {
      if (stroke === '?' || stroke === '/' || stroke === 'q') {
        state.overlay = null
        redraw?.()
      }
      return true
    }
    if (state.overlay.kind === 'confirm') {
      if (stroke === 'y' || stroke === 'enter') {
        const resolve = state.overlay.resolve
        state.overlay = null
        resolve?.(true)
        redraw?.()
      } else if (stroke === 'n') {
        const resolve = state.overlay.resolve
        state.overlay = null
        resolve?.(false)
        redraw?.()
      }
      return true
    }
    if (state.overlay.kind === 'palette') {
      const actions = getActions?.() || []
      const q = state.paletteQuery.toLowerCase().trim()
      const filtered = q
        ? actions.filter(
            (a) =>
              a.title.toLowerCase().includes(q) ||
              a.id.toLowerCase().includes(q),
          )
        : actions
      if (stroke === 'down' || stroke === 'ctrl+n') {
        state.paletteIndex = Math.min(
          Math.max(0, filtered.length - 1),
          state.paletteIndex + 1,
        )
        redraw?.()
        return true
      }
      if (stroke === 'up' || stroke === 'ctrl+p') {
        state.paletteIndex = Math.max(0, state.paletteIndex - 1)
        redraw?.()
        return true
      }
      if (stroke === 'enter') {
        const chosen = filtered[state.paletteIndex] || filtered[0]
        state.overlay = null
        state.mode = 'nav'
        setFocus?.('stageFocus')
        if (chosen) Promise.resolve(chosen.run()).finally(() => redraw?.())
        else redraw?.()
        return true
      }
      return false
    }
    return false
  }

  const handleKeyPreview = (ctx, ev) => {
    const stroke = formatStroke(ev)
    const actions = getActions?.() || []
    const scope = computeScope(state)
    const plugins = (getPlugins?.() || []).filter((p) =>
      isPluginRelevant(p, scope),
    )

    if (state.overlay) {
      if (handleOverlayKey(ev, stroke)) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
      }
      return
    }

    // Check EDIT mode
    if (state.mode === 'edit') {
      if (stroke === 'escape') {
        state.mode = 'nav'
        state.focusedPane =
          ctx.focusedId === 'composerInput' ? 'composer' : state.focusedPane
        setFocus?.(
          ctx.focusedId === 'composerInput' ? 'composerShell' : 'stageFocus',
        )
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      const editMatch = actions.find((a) => a.editKey === stroke)
      if (editMatch) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
        Promise.resolve(editMatch.run()).finally(() => redraw?.())
        return
      }
      return
    }

    // Pending `g, <key>` sequence in NAV mode
    if (state.pendingSeq === 'g') {
      state.pendingSeq = null
      ev.preventDefault?.()
      ev.stopPropagation?.()
      if (stroke === 'escape') {
        redraw?.()
        return
      }
      if (stroke === 'g') {
        onScrollStage?.('top')
        redraw?.()
        return
      }
      const seqStr = `g,${stroke}`
      const seqAction = actions.find((a) => a.seq === seqStr)
      if (seqAction) {
        Promise.resolve(seqAction.run()).finally(() => redraw?.())
      } else {
        state.toast = { text: `Unknown goto key: g ${stroke}`, level: 'warn' }
        redraw?.()
      }
      return
    }

    // User keybinding override
    if (keybindings[stroke]) {
      ev.preventDefault?.()
      ev.stopPropagation?.()
      runActionById(keybindings[stroke])
      return
    }

    // Initiate `g` sequence
    if (stroke === 'g') {
      state.pendingSeq = 'g'
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }

    // Stage scroll without changing pane
    if (stroke === 'shift+j' || stroke === 'pagedown') {
      onScrollStage?.('down')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }
    if (stroke === 'shift+k' || stroke === 'pageup') {
      onScrollStage?.('up')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }
    if (stroke === 'shift+g' || stroke === 'end') {
      onScrollStage?.('bottom')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }
    if (stroke === 'home') {
      onScrollStage?.('top')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }

    // Pane cycling
    if (stroke === 'tab' || stroke === 'l' || stroke === 'right') {
      cyclePane(1)
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }
    if (stroke === 'shift+tab' || stroke === 'h' || stroke === 'left') {
      cyclePane(-1)
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }

    // Numeric tab shortcuts 1..9
    if (/^[1-9]$/.test(stroke)) {
      const idx = Number(stroke) - 1
      const tabIds = [
        state.selectedAgentSlug ? 'session' : 'overview',
        ...(state.selectedAgentSlug ? ['logs'] : []),
        ...plugins.map((p) => `plugin:${p.id}`),
      ]
      if (tabIds[idx]) {
        state.activeTab = tabIds[idx]
        if (tabIds[idx].startsWith('plugin:')) {
          state.lastPluginId = tabIds[idx].slice(7)
        }
        state.focusedPane = 'stage'
        setFocus?.('stageFocus')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
    }

    // Global NAV actions
    const globalMatch = actions.find(
      (a) =>
        a.defaultKey === stroke && (!a.keyContext || a.keyContext === 'global'),
    )
    if (globalMatch) {
      ev.preventDefault?.()
      ev.stopPropagation?.()
      Promise.resolve(globalMatch.run()).finally(() => redraw?.())
      return
    }

    // Pane-local NAV movement
    if (state.focusedPane === 'agents') {
      const total = state.agents.length + 1 // 0 = Profile Overview
      const curIdx = state.selectedAgentSlug
        ? state.agents.findIndex((a) => a.slug === state.selectedAgentSlug) + 1
        : 0
      if (stroke === 'j' || stroke === 'down') {
        const next = Math.min(total - 1, curIdx + 1)
        onSelectAgent?.(next === 0 ? null : state.agents[next - 1].slug)
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'k' || stroke === 'up') {
        const prev = Math.max(0, curIdx - 1)
        onSelectAgent?.(prev === 0 ? null : state.agents[prev - 1].slug)
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'enter' || stroke === 'space') {
        state.focusedPane = 'stage'
        setFocus?.('stageFocus')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
    }

    if (state.focusedPane === 'contexts') {
      const curIdx = state.contexts.findIndex(
        (c) => c.slug === state.selectedContextSlug,
      )
      if (stroke === 'j' || stroke === 'down') {
        const next = Math.min(state.contexts.length - 1, curIdx + 1)
        if (state.contexts[next]) onSelectContext?.(state.contexts[next].slug)
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'k' || stroke === 'up') {
        const prev = Math.max(0, curIdx - 1)
        if (state.contexts[prev]) onSelectContext?.(state.contexts[prev].slug)
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'enter' || stroke === 'space') {
        state.activeTab = 'session'
        state.focusedPane = 'stage'
        setFocus?.('stageFocus')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
    }

    if (state.focusedPane === 'plugins' && plugins.length) {
      if (stroke === 'j' || stroke === 'down') {
        state.selectedPluginIndex = Math.min(
          plugins.length - 1,
          state.selectedPluginIndex + 1,
        )
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'k' || stroke === 'up') {
        state.selectedPluginIndex = Math.max(0, state.selectedPluginIndex - 1)
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'enter' || stroke === 'space') {
        const picked = plugins[state.selectedPluginIndex] || plugins[0]
        if (picked) {
          state.activeTab = `plugin:${picked.id}`
          state.lastPluginId = picked.id
          state.focusedPane = 'stage'
          setFocus?.('stageFocus')
        }
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
    }

    if (
      state.focusedPane === 'composer' &&
      (stroke === 'enter' || stroke === 'space')
    ) {
      state.mode = 'edit'
      setFocus?.('composerInput')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }

    if (state.focusedPane === 'stage') {
      if (state.activeTab.startsWith('plugin:')) {
        const activePlugin = plugins.find(
          (p) => `plugin:${p.id}` === state.activeTab,
        )
        if (activePlugin?.onKey) {
          const handled = activePlugin.onKey(stroke, ev, scope)
          if (handled) {
            ev.preventDefault?.()
            ev.stopPropagation?.()
            redraw?.()
            return
          }
        }
        const pluginAction = actions.find(
          (a) =>
            a.keyContext === `plugin:${activePlugin?.id}` &&
            a.defaultKey === stroke,
        )
        if (pluginAction) {
          ev.preventDefault?.()
          ev.stopPropagation?.()
          Promise.resolve(pluginAction.run()).finally(() => redraw?.())
          return
        }
      }

      if (stroke === 'j' || stroke === 'down') {
        onScrollStage?.('downLine')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'k' || stroke === 'up') {
        onScrollStage?.('upLine')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'space' || stroke === 'enter') {
        onToggleStageBlock?.()
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
      }
    }
  }

  return {
    handleKeyPreview,
    runActionById,
  }
}

module.exports = {
  formatStroke,
  buildCoreActions,
  buildWhichKeyHints,
  KeyRouter,
}
