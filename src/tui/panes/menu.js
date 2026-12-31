const { THEME, paneBorderStyle } = require('../theme')
const { computeScope } = require('../state')
const { isPluginRelevant } = require('../plugins')

const renderPluginIcon = (plugin, capabilities) => {
  if (capabilities?.kittyGraphics && plugin.icon?.svg) {
    return {
      type: 'image',
      text: plugin.icon.svg,
      width: 2,
      height: 1,
      scale: 'fit',
    }
  }
  return {
    type: 'text',
    text: plugin.icon?.text || '◆ ',
    fg: THEME.cyan,
    width: 2,
  }
}

const fallbackBadge = (plugin, { height, selected, capabilities }) => ({
  type: 'layout',
  direction: 'vertical',
  height,
  bg: selected ? THEME.cardBg : THEME.panelBg,
  inner: [
    {
      type: 'layout',
      direction: 'horizontal',
      height: 1,
      inner: [
        renderPluginIcon(plugin, capabilities),
        {
          type: 'text',
          text: plugin.name,
          fg: selected ? THEME.accent : THEME.fg,
          bold: selected,
          width: 'fill',
        },
        ...(plugin.gotoKey
          ? [{ type: 'text', text: `[g ${plugin.gotoKey}]`, fg: THEME.muted }]
          : []),
      ],
    },
    ...(height >= 3
      ? [
          {
            type: 'text',
            text: `  scope: ${plugin.scopes.join('/')}`,
            fg: THEME.muted,
          },
          {
            type: 'text',
            text: '  [Space/Enter] focus panel',
            fg: THEME.muted,
          },
        ]
      : []),
  ],
})

const renderMenu = ({
  state,
  plugins = [],
  onHighlightItem,
  onEnterItem,
  onOpenAgents,
  onToggleRail,
}) => {
  if (!state.railOpen) return { type: 'text', text: '', isVisible: false }
  const scope = computeScope(state)
  const items = plugins.filter((p) => isPluginRelevant(p, scope))
  const menuFocused = state.focusRing === 'menu' && !state.agentsModalOpen
  const cursor = Math.min(Math.max(0, items.length - 1), state.menuCursor)

  const agentDot = (ag) => {
    const st =
      ag.lifecycleState ||
      (ag.enabled === false
        ? 'disabled'
        : !ag.running
          ? 'asleep'
          : ag.busy || (ag.queuedFollowUps || 0) > 0
            ? 'active'
            : 'awake')
    return st === 'disabled'
      ? '🔴'
      : st === 'asleep'
        ? '🟡'
        : st === 'active'
          ? '🔵'
          : '🟢'
  }
  const headerTitle = scope.agent
    ? `${agentDot(scope.agent)} ${scope.agent.slug}`
    : `◈ ${state.profile || 'default'}`
  const headerSub = scope.agent
    ? `${scope.agent.model || 'default'}${scope.agent.contextPct != null ? ` • ${scope.agent.contextPct}%` : ''}`
    : `${state.agents.filter((a) => a.running).length}/${state.agents.length} running`

  const menuCards = items.map((plugin, idx) => {
    const highlighted = idx === cursor || state.activeItemId === plugin.id
    const badgeHeight = highlighted ? 3 : 1
    let innerBadge = null
    if (plugin.renderBadge) {
      try {
        innerBadge = plugin.renderBadge({
          width: 26,
          height: badgeHeight,
          selected: highlighted,
          scope,
          capabilities: state.capabilities,
        })
      } catch {
        innerBadge = null
      }
    }
    return {
      type: 'layout',
      id: `menu-item-${idx}`,
      direction: 'vertical',
      height: badgeHeight,
      bg: highlighted ? THEME.cardBg : undefined,
      onClick: () => {
        state.menuCursor = idx
        if (state.activeItemId === plugin.id) {
          onEnterItem?.(plugin, idx)
        } else {
          onHighlightItem?.(plugin, idx)
        }
      },
      inner: [
        innerBadge ||
          fallbackBadge(plugin, {
            height: badgeHeight,
            selected: highlighted,
            capabilities: state.capabilities,
          }),
      ],
    }
  })

  return {
    type: 'border',
    id: 'menuPane',
    focusable: true,
    order: 2,
    width: 30,
    height: 'fill',
    clip: true,
    ...paneBorderStyle(menuFocused),
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: menuFocused ? THEME.navBadgeBg : THEME.headerBg,
            inner: [
              {
                type: 'text',
                text: ` ${headerTitle}`,
                fg: menuFocused ? THEME.fg : THEME.accent,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[a]',
                fg: THEME.yellow,
                onClick: () => onOpenAgents?.(),
              },
              {
                type: 'text',
                text: ' [◄ b] ',
                fg: THEME.muted,
                onClick: () => onToggleRail?.(),
              },
            ],
          },
          {
            type: 'text',
            text: ` ${headerSub}`,
            fg: THEME.muted,
            bg: THEME.headerBg,
          },
          {
            type: 'scroll',
            id: 'menuScroll',
            height: 'fill',
            ensureVisible: `menu-item-${cursor}`,
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [0, 1, 0, 0],
                inner: menuCards.length
                  ? menuCards
                  : [
                      {
                        type: 'text',
                        text: '  (no menu items)',
                        fg: THEME.muted,
                      },
                    ],
              },
            ],
          },
        ],
      },
    ],
  }
}

module.exports = {
  renderPluginIcon,
  renderMenu,
}
