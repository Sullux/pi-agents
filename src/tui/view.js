const { THEME, paneBorderStyle } = require('./theme')
const { computeScope } = require('./state')
const { isPluginRelevant } = require('./plugins')
const { buildWhichKeyHints } = require('./keymap')
const { renderRail } = require('./panes/rail')
const { renderSessionPane } = require('./panes/session')
const { renderOverviewPane, renderLogsPane } = require('./panes/overview')
const { renderOverlay } = require('./panes/overlays')

const buildTopBar = ({ state, plugins, onToggleRail, setFocus, redraw }) => {
  const scope = computeScope(state)
  const relevantPlugins = plugins.filter((p) => isPluginRelevant(p, scope))
  const crumbs = [
    state.profile || 'default',
    ...(scope.agent ? [scope.agent.slug] : []),
    ...(scope.context ? [scope.context.title || scope.context.slug] : []),
  ].join(' > ')

  const tabs = [
    {
      id: scope.agent ? 'session' : 'overview',
      label: scope.agent ? '[s] Session' : '[h] Overview',
    },
    ...(scope.agent ? [{ id: 'logs', label: '[l] Logs' }] : []),
    ...relevantPlugins.map((p) => ({
      id: `plugin:${p.id}`,
      label: p.gotoKey ? `[${p.gotoKey}] ${p.name}` : p.name,
      pluginId: p.id,
    })),
  ]

  return {
    type: 'layout',
    direction: 'horizontal',
    height: 1,
    bg: THEME.headerBg,
    inner: [
      ...(!state.railOpen
        ? [
            {
              type: 'text',
              text: ' [a ►]',
              fg: THEME.yellow,
              bold: true,
              onClick: () => onToggleRail?.(),
            },
          ]
        : []),
      {
        type: 'text',
        text: ` ${crumbs}`,
        fg: THEME.accent,
        bold: true,
        width: 'fill',
      },
      ...tabs.map((tab) => {
        const active = state.activeTab === tab.id
        return {
          type: 'text',
          text: ` ${tab.label} `,
          fg: active ? THEME.bg : THEME.fg,
          bg: active ? THEME.accent : THEME.headerBg,
          bold: active,
          onClick: () => {
            state.activeTab = tab.id
            if (tab.pluginId) state.lastPluginId = tab.pluginId
            state.focusedPane = 'stage'
            setFocus?.('stageFocus')
            redraw?.()
          },
        }
      }),
      {
        type: 'text',
        text: state.splitStage ? ' [v Split●]' : ' [v Split]',
        fg: state.splitStage ? THEME.green : THEME.muted,
        onClick: () => {
          state.splitStage = !state.splitStage
          redraw?.()
        },
      },
      {
        type: 'text',
        text: ' [/ ?] ',
        fg: THEME.muted,
        onClick: () => {
          state.overlay =
            state.overlay?.kind === 'help' ? null : { kind: 'help' }
          redraw?.()
        },
      },
    ],
  }
}

const renderPluginMainPane = ({
  plugin,
  state,
  scope,
  width,
  height,
  setFocus,
  redraw,
}) => {
  if (!plugin) {
    return {
      type: 'border',
      id: 'stageFocus',
      focusable: true,
      order: 10,
      height: 'fill',
      ...paneBorderStyle(state.focusedPane === 'stage'),
      inner: [
        {
          type: 'text',
          text: 'Select a plugin from the left rail or tab bar.',
          fg: THEME.muted,
          halign: 'center',
          valign: 'middle',
        },
      ],
    }
  }
  let innerNode = null
  try {
    innerNode = plugin.renderMain?.({ width, height, scope })
  } catch (err) {
    innerNode = {
      type: 'text',
      text: `Plugin '${plugin.id}' render error: ${err.message}`,
      fg: THEME.red,
    }
  }
  return {
    type: 'border',
    id: 'stageFocus',
    focusable: true,
    order: 10,
    height: 'fill',
    clip: true,
    ...paneBorderStyle(state.focusedPane === 'stage'),
    onClick: () => {
      state.focusedPane = 'stage'
      state.mode = 'nav'
      setFocus?.('stageFocus')
      redraw?.()
    },
    inner: [
      innerNode || {
        type: 'text',
        text: `${plugin.name} has no main panel at scope '${scope.level}'.`,
        fg: THEME.muted,
      },
    ],
  }
}

const buildMainStage = ({
  state,
  runtime,
  plugins,
  cols,
  rows,
  onSelectAgent,
  onSelectPlugin,
  setFocus,
  redraw,
}) => {
  const scope = computeScope(state)
  const relevantPlugins = plugins.filter((p) => isPluginRelevant(p, scope))
  const stageW = Math.max(30, cols - (state.railOpen ? 30 : 0))
  const stageH = Math.max(10, rows - 2)

  const renderPrimary = () => {
    if (state.activeTab === 'logs') {
      return renderLogsPane({ state, setFocus, redraw })
    }
    if (state.activeTab === 'session' && scope.agent) {
      return renderSessionPane({ state, runtime, setFocus, redraw })
    }
    if (state.activeTab.startsWith('plugin:')) {
      const pid = state.activeTab.slice(7)
      const plugin = relevantPlugins.find((p) => p.id === pid)
      return renderPluginMainPane({
        plugin,
        state,
        scope,
        width: stageW,
        height: stageH,
        setFocus,
        redraw,
      })
    }
    return renderOverviewPane({
      state,
      plugins,
      onSelectAgent,
      onSelectPlugin,
      setFocus,
      redraw,
    })
  }

  if (!state.splitStage) return renderPrimary()

  const leftPane = scope.agent
    ? renderSessionPane({ state, runtime, setFocus, redraw })
    : renderOverviewPane({
        state,
        plugins,
        onSelectAgent,
        onSelectPlugin,
        setFocus,
        redraw,
      })

  const rightPlugin =
    relevantPlugins.find((p) => p.id === state.lastPluginId) ||
    relevantPlugins[0] ||
    null

  const rightPane = rightPlugin
    ? renderPluginMainPane({
        plugin: rightPlugin,
        state,
        scope,
        width: Math.floor(stageW / 2),
        height: stageH,
        setFocus,
        redraw,
      })
    : renderLogsPane({ state, setFocus, redraw })

  return {
    type: 'layout',
    direction: 'horizontal',
    width: 'fill',
    height: 'fill',
    inner: [
      { ...leftPane, width: '50%' },
      { ...rightPane, width: 'fill' },
    ],
  }
}

const buildFooterBar = ({ state, plugins }) => {
  const badgeText =
    state.pendingSeq === 'g'
      ? ' g → '
      : state.mode === 'edit'
        ? ' EDIT '
        : ' NAV '
  const badgeBg =
    state.pendingSeq === 'g'
      ? THEME.seqBadgeBg
      : state.mode === 'edit'
        ? THEME.green
        : THEME.navBadgeBg

  let hintText =
    state.mode === 'edit'
      ? ' Esc: nav │ Enter: send │ Ctrl+T: follow/steer │ Ctrl+P: palette │ Ctrl+/: help'
      : ' j/k move │ h/l pane │ Space/Enter act │ i write │ g→ goto │ : palette │ / help'

  if (state.pendingSeq === 'g') {
    hintText = buildWhichKeyHints({ state, plugins })
      .map(([k, label]) => ` [${k}] ${label}`)
      .join(' ')
  }

  const toastFg =
    state.toast?.level === 'error'
      ? THEME.red
      : state.toast?.level === 'warn'
        ? THEME.yellow
        : state.toast?.level === 'ok'
          ? THEME.green
          : THEME.cyan

  return {
    type: 'layout',
    direction: 'horizontal',
    height: 1,
    bg: THEME.footerBg,
    inner: [
      {
        type: 'text',
        text: badgeText,
        fg: THEME.bg,
        bg: badgeBg,
        bold: true,
      },
      {
        type: 'text',
        text: hintText,
        fg: THEME.muted,
        width: 'fill',
      },
      ...(state.toast?.text
        ? [
            {
              type: 'text',
              text: ` ${state.toast.text} `,
              fg: toastFg,
              bold: true,
            },
          ]
        : []),
    ],
  }
}

const buildRootView =
  ({
    state,
    runtime,
    getPlugins,
    getActions,
    keyRouter,
    onToggleRail,
    onSelectAgent,
    onSelectContext,
    onSelectPlugin,
    setFocus,
    redraw,
    stdout,
  }) =>
  () => {
    const cols = stdout?.columns || 100
    const rows = stdout?.rows || 30
    const plugins = getPlugins?.() || []
    const actions = getActions?.() || []

    const shell = {
      type: 'layout',
      direction: 'vertical',
      width: 'fill',
      height: 'fill',
      bg: THEME.bg,
      inner: [
        buildTopBar({ state, plugins, onToggleRail, setFocus, redraw }),
        {
          type: 'layout',
          direction: 'horizontal',
          width: 'fill',
          height: 'fill',
          inner: [
            renderRail({
              state,
              plugins,
              onSelectAgent,
              onSelectContext,
              onSelectPlugin,
              onToggleRail,
              setFocus,
            }),
            buildMainStage({
              state,
              runtime,
              plugins,
              cols,
              rows,
              onSelectAgent,
              onSelectPlugin,
              setFocus,
              redraw,
            }),
          ],
        },
        buildFooterBar({ state, plugins }),
      ],
    }

    const overlay = renderOverlay({ state, actions, plugins, redraw, setFocus })

    return {
      type: 'canvas',
      width: 'fill',
      height: 'fill',
      bg: THEME.bg,
      onKeyPreview: (ctx, ev) => keyRouter?.handleKeyPreview(ctx, ev),
      inner: [
        { ...shell, x: 0, y: 0, width: '100%', height: '100%' },
        ...(overlay
          ? [
              {
                ...overlay,
                x: Math.max(2, Math.floor(cols * 0.1)),
                y: Math.max(1, Math.floor(rows * 0.1)),
              },
            ]
          : []),
      ],
    }
  }

module.exports = {
  buildTopBar,
  buildMainStage,
  buildFooterBar,
  buildRootView,
}
