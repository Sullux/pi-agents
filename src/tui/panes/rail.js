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
          text: ` ${plugin.name}`,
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
            text: `   scope: ${plugin.scopes.join('/')}`,
            fg: THEME.muted,
          },
          {
            type: 'text',
            text: '   [Enter] open panel',
            fg: THEME.muted,
          },
        ]
      : []),
  ],
})

const renderRail = ({
  state,
  plugins = [],
  onSelectAgent,
  onSelectContext,
  onSelectPlugin,
  onToggleRail,
  setFocus,
}) => {
  if (!state.railOpen) return { type: 'text', text: '', isVisible: false }
  const scope = computeScope(state)
  const relevantPlugins = plugins.filter((p) => isPluginRelevant(p, scope))

  const agentRows = [
    {
      type: 'text',
      text: `${!state.selectedAgentSlug ? '▸ ' : '  '}◈ Profile (Global)`,
      fg: !state.selectedAgentSlug ? THEME.accent : THEME.fg,
      bold: !state.selectedAgentSlug,
      bg: !state.selectedAgentSlug ? THEME.cardBg : undefined,
      onClick: () => {
        state.focusedPane = 'agents'
        setFocus?.('railAgents')
        onSelectAgent?.(null)
      },
    },
    ...state.agents.map((ag) => {
      const selected = state.selectedAgentSlug === ag.slug
      const dot = ag.busy ? '◐' : ag.running ? '●' : '○'
      const dotFg = ag.busy
        ? THEME.yellow
        : ag.running
          ? THEME.green
          : THEME.muted
      return {
        type: 'layout',
        direction: 'horizontal',
        height: 1,
        bg: selected ? THEME.cardBg : undefined,
        onClick: () => {
          state.focusedPane = 'agents'
          setFocus?.('railAgents')
          onSelectAgent?.(ag.slug)
        },
        inner: [
          { type: 'text', text: selected ? '▸ ' : '  ', fg: THEME.accent },
          { type: 'text', text: `${dot} `, fg: dotFg },
          {
            type: 'text',
            text: ag.slug,
            fg: selected ? THEME.fg : THEME.fg,
            bold: selected,
            width: 'fill',
          },
        ],
      }
    }),
  ]

  const contextRows = state.contexts.map((c) => {
    const selected = state.selectedContextSlug === c.slug
    return {
      type: 'text',
      text: `${selected ? '* ' : '  '}${c.title || c.slug}`,
      fg: selected ? THEME.cyan : THEME.fg,
      bold: selected,
      bg: selected ? THEME.cardBg : undefined,
      onClick: () => {
        state.focusedPane = 'contexts'
        setFocus?.('railContexts')
        onSelectContext?.(c.slug)
      },
    }
  })

  const pluginCards = relevantPlugins.map((plugin, idx) => {
    const selected =
      idx === state.selectedPluginIndex ||
      state.activeTab === `plugin:${plugin.id}`
    const badgeHeight = selected ? 3 : 1
    let innerBadge
    if (plugin.renderBadge) {
      try {
        innerBadge = plugin.renderBadge({
          width: 26,
          height: badgeHeight,
          selected,
          scope,
          capabilities: state.capabilities,
        })
      } catch {
        innerBadge = null
      }
    }
    return {
      type: 'layout',
      direction: 'vertical',
      height: badgeHeight,
      onClick: () => {
        state.selectedPluginIndex = idx
        state.focusedPane = 'plugins'
        onSelectPlugin?.(plugin)
      },
      inner: [
        innerBadge ||
          fallbackBadge(plugin, {
            height: badgeHeight,
            selected,
            capabilities: state.capabilities,
          }),
      ],
    }
  })

  return {
    type: 'border',
    width: 30,
    height: 'fill',
    clip: true,
    ...paneBorderStyle(
      ['agents', 'contexts', 'plugins'].includes(state.focusedPane),
    ),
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
            bg: THEME.headerBg,
            inner: [
              {
                type: 'text',
                text: ` ${state.profile || 'default'}`,
                fg: THEME.accent,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[◄ a] ',
                fg: THEME.muted,
                onClick: () => onToggleRail?.(),
              },
            ],
          },
          {
            type: 'border',
            id: 'railAgents',
            focusable: true,
            order: 1,
            height: Math.min(10, Math.max(4, agentRows.length + 2)),
            ...paneBorderStyle(state.focusedPane === 'agents'),
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                inner: [
                  {
                    type: 'text',
                    text: ' Agents [g a]',
                    fg: THEME.muted,
                    bold: state.focusedPane === 'agents',
                  },
                  ...agentRows,
                ],
              },
            ],
          },
          ...(state.selectedAgentSlug
            ? [
                {
                  type: 'border',
                  id: 'railContexts',
                  focusable: true,
                  order: 2,
                  height: Math.min(8, Math.max(4, contextRows.length + 3)),
                  ...paneBorderStyle(state.focusedPane === 'contexts'),
                  inner: [
                    {
                      type: 'layout',
                      direction: 'vertical',
                      inner: [
                        {
                          type: 'text',
                          text: ' Contexts [g c]',
                          fg: THEME.muted,
                          bold: state.focusedPane === 'contexts',
                        },
                        ...(contextRows.length
                          ? contextRows
                          : [
                              {
                                type: 'text',
                                text: '  (no contexts)',
                                fg: THEME.muted,
                              },
                            ]),
                      ],
                    },
                  ],
                },
              ]
            : []),
          {
            type: 'border',
            id: 'railPlugins',
            focusable: true,
            order: 3,
            height: 'fill',
            ...paneBorderStyle(state.focusedPane === 'plugins'),
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                height: 'fill',
                inner: [
                  {
                    type: 'text',
                    text: ' Plugins [g p]',
                    fg: THEME.muted,
                    bold: state.focusedPane === 'plugins',
                  },
                  {
                    type: 'scroll',
                    id: 'railPluginsScroll',
                    height: 'fill',
                    inner: [
                      {
                        type: 'layout',
                        direction: 'vertical',
                        inner: pluginCards.length
                          ? pluginCards
                          : [
                              {
                                type: 'text',
                                text: '  (no plugins)',
                                fg: THEME.muted,
                              },
                            ],
                      },
                    ],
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
  renderRail,
}
