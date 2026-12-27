const { THEME, paneBorderStyle } = require('./theme')
const { computeScope } = require('./state')
const { isPluginRelevant } = require('./plugins')
const { buildWhichKeyHints } = require('./keymap')
const { renderAgentsPicker } = require('./panes/agentsPicker')
const { renderMenu } = require('./panes/menu')
const { renderOverlay } = require('./panes/overlays')

const buildTopBar = ({
  state,
  onOpenAgents,
  onToggleRail,
  onToggleSplit,
  onToggleHelp,
}) => {
  const scope = computeScope(state)
  const crumbs = [
    state.profile || 'default',
    scope.agent ? scope.agent.slug : 'Global Profile',
    ...(scope.context ? [scope.context.title || scope.context.slug] : []),
    ...(state.focusRing === 'agents' ? ['Agents'] : [state.activeItemId]),
  ].join(' > ')

  return {
    type: 'layout',
    direction: 'horizontal',
    height: 1,
    bg: THEME.headerBg,
    inner: [
      ...(state.focusRing !== 'agents' && !state.railOpen
        ? [
            {
              type: 'text',
              text: ' [b ► Menu]',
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
      {
        type: 'text',
        text: ' [a Agents]',
        fg: THEME.cyan,
        onClick: () => onOpenAgents?.(),
      },
      {
        type: 'text',
        text: state.splitStage ? ' [v Split●]' : ' [v Split]',
        fg: state.splitStage ? THEME.green : THEME.muted,
        onClick: () => onToggleSplit?.(),
      },
      {
        type: 'text',
        text: ' [/ ?] ',
        fg: THEME.muted,
        onClick: () => onToggleHelp?.(),
      },
    ],
  }
}

const renderPluginBody = ({ plugin, scope, width, height }) => {
  if (!plugin) {
    return {
      type: 'text',
      text: 'Select a view from the left menu.',
      fg: THEME.muted,
      halign: 'center',
      valign: 'middle',
    }
  }
  try {
    return (
      plugin.renderMain?.({ width, height, scope }) || {
        type: 'text',
        text: `${plugin.name} has no main panel at scope '${scope.level}'.`,
        fg: THEME.muted,
      }
    )
  } catch (err) {
    return {
      type: 'text',
      text: `Plugin '${plugin.id}' render error: ${err.message}`,
      fg: THEME.red,
    }
  }
}

const buildMainStage = ({ state, plugins, cols, rows, setFocus, redraw }) => {
  const scope = computeScope(state)
  const relevantPlugins = plugins.filter((p) => isPluginRelevant(p, scope))
  const stageW = Math.max(30, cols - (state.railOpen ? 30 : 0))
  const stageH = Math.max(10, rows - 2)
  const mainFocused =
    (state.focusRing === 'main' || state.focusRing === 'edit') &&
    !state.agentsModalOpen

  const activePlugin =
    relevantPlugins.find((p) => p.id === state.activeItemId) ||
    relevantPlugins[0] ||
    null

  const wrapMain = (content) => ({
    type: 'border',
    id: 'mainPane',
    focusable: true,
    order: 10,
    width: 'fill',
    height: 'fill',
    clip: true,
    ...paneBorderStyle(mainFocused, state.focusRing === 'edit'),
    onClick: (_ctx, ev) => {
      if (ev?.target?.type === 'input') {
        state.focusRing = 'main'
        state.mode = 'edit'
        return
      }
      if (state.mode === 'edit' && state.onCancelEdit) {
        return
      }
      state.focusRing = 'main'
      state.mode = 'nav'
      setFocus?.('mainPane')
      redraw?.()
    },
    inner: [content],
  })

  if (!state.splitStage || !scope.agent) {
    return wrapMain(
      renderPluginBody({
        plugin: activePlugin,
        scope,
        width: stageW,
        height: stageH,
      }),
    )
  }

  const livePlugin =
    relevantPlugins.find((p) => p.id === 'live') || activePlugin
  const secondaryPlugin =
    (activePlugin?.id !== 'live' ? activePlugin : null) ||
    relevantPlugins.find((p) => p.id === state.lastSecondaryId) ||
    relevantPlugins.find((p) => p.id !== 'live') ||
    null

  return wrapMain({
    type: 'layout',
    direction: 'horizontal',
    width: 'fill',
    height: 'fill',
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        width: '50%',
        height: 'fill',
        inner: [
          renderPluginBody({
            plugin: livePlugin,
            scope,
            width: Math.floor(stageW / 2),
            height: stageH,
          }),
        ],
      },
      {
        type: 'layout',
        direction: 'vertical',
        width: 'fill',
        height: 'fill',
        inner: [
          renderPluginBody({
            plugin: secondaryPlugin,
            scope,
            width: Math.floor(stageW / 2),
            height: stageH,
          }),
        ],
      },
    ],
  })
}

const buildFooterBar = ({ state, plugins }) => {
  const ringLabel = state.agentsModalOpen
    ? 'AGENTS'
    : state.focusRing.toUpperCase()
  const badgeText =
    state.pendingSeq === 'g'
      ? ' g → '
      : state.selectMode
        ? ` HIGHLIGHT ${state.selectRect ? 'RECT' : 'FLOW'} `
        : state.mode === 'edit'
          ? ' EDIT '
          : ` ${ringLabel} `
  const badgeBg =
    state.pendingSeq === 'g'
      ? THEME.seqBadgeBg
      : state.selectMode
        ? THEME.magenta
        : state.mode === 'edit'
          ? THEME.green
          : THEME.navBadgeBg

  let hintText = state.selectMode
    ? ` h/j/k/l move │ Space ${state.selectAnchored ? 'finish & copy' : 'anchor'} │ m flow/rect │ Enter copy │ Esc cancel`
    : state.mode === 'edit'
      ? ' Esc: cancel/main │ Enter: send/save │ Ctrl+T: follow/steer │ Ctrl+P: palette │ Ctrl+/: help'
      : state.focusRing === 'agents' || state.agentsModalOpen
        ? ' j/k move │ Enter open │ n new │ r start/stop │ x int │ f follow │ d remove'
        : state.focusRing === 'menu'
          ? ' j/k preview │ Space/Enter focus main │ a agents │ Esc back to agents'
          : ' j/k scroll │ i write │ Esc menu │ a agents │ g→ goto │ : palette │ / help'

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
    loader,
    runtime,
    getPlugins,
    getActions,
    keyRouter,
    onOpenAgents,
    onToggleRail,
    onToggleSplit,
    onToggleHelp,
    setFocus,
    redraw,
    stdout,
  }) =>
  () => {
    const cols = stdout?.columns || 100
    const rows = stdout?.rows || 30
    const plugins = getPlugins?.() || []
    const actions = getActions?.() || []

    const workspaceBody =
      state.focusRing === 'agents'
        ? renderAgentsPicker({
            state,
            loader,
            plugins,
            isModal: false,
            onSelectItem: (item) => keyRouter.activatePickerItem(item),
            onSubmitQuickFollow: (target, msg) =>
              runtime.dispatchAgent({
                agent: target,
                op: 'follow',
                message: msg,
              }),
            setFocus,
            redraw,
          })
        : {
            type: 'layout',
            direction: 'horizontal',
            width: 'fill',
            height: 'fill',
            inner: [
              renderMenu({
                state,
                plugins,
                onHighlightItem: (plugin) => {
                  state.activeItemId = plugin.id
                  if (plugin.id !== 'live' && plugin.id !== 'overview') {
                    state.lastSecondaryId = plugin.id
                  }
                  state.focusRing = 'menu'
                  setFocus?.('menuPane')
                  redraw?.()
                },
                onEnterItem: (plugin) => {
                  state.activeItemId = plugin.id
                  state.focusRing = 'main'
                  setFocus?.('mainPane')
                  redraw?.()
                },
                onOpenAgents,
                onToggleRail,
              }),
              buildMainStage({
                state,
                plugins,
                cols,
                rows,
                setFocus,
                redraw,
              }),
            ],
          }

    const shell = {
      type: 'layout',
      direction: 'vertical',
      width: 'fill',
      height: 'fill',
      bg: THEME.bg,
      inner: [
        buildTopBar({
          state,
          onOpenAgents,
          onToggleRail,
          onToggleSplit,
          onToggleHelp,
        }),
        workspaceBody,
        buildFooterBar({ state, plugins }),
      ],
    }

    const agentsModal = state.agentsModalOpen
      ? renderAgentsPicker({
          state,
          loader,
          plugins,
          isModal: true,
          onSelectItem: (item) => keyRouter.activatePickerItem(item),
          onSubmitQuickFollow: (target, msg) =>
            runtime.dispatchAgent({
              agent: target,
              op: 'follow',
              message: msg,
            }),
          setFocus,
          redraw,
        })
      : null

    const overlay = renderOverlay({
      state,
      actions,
      plugins,
      catalogState: runtime?.getModelCatalogState?.() || { models: [] },
      onSubmitCreateAgent: () => keyRouter.submitCreateAgent(),
      onOpenModelPicker: () =>
        keyRouter.openCreateModelPicker(state.overlay?.model || ''),
      onPickModelOption: (opt) => keyRouter.closeModelPicker({ applyOpt: opt }),
      onCancelModelPicker: () => keyRouter.closeModelPicker(),
      redraw,
      setFocus,
    })

    return {
      type: 'canvas',
      width: 'fill',
      height: 'fill',
      bg: THEME.bg,
      inner: [
        { ...shell, x: 0, y: 0, width: '100%', height: '100%' },
        ...(agentsModal
          ? [
              {
                ...agentsModal,
                x: Math.max(1, Math.floor(cols * 0.04)),
                y: Math.max(1, Math.floor(rows * 0.07)),
              },
            ]
          : []),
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
