const { THEME } = require('../theme')

const OverviewBuiltinPlugin =
  ({ state, getPlugins, onOpenAgents }) =>
  () => ({
    id: 'overview',
    name: 'Overview',
    icon: { text: '◈ ' },
    scopes: ['profile'],

    renderBadge: ({ height, selected }) => {
      const running = state.agents.filter((a) => a.running).length
      return {
        type: 'layout',
        direction: 'vertical',
        height,
        bg: selected ? THEME.cardBg : undefined,
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            inner: [
              { type: 'text', text: '◈ ', fg: THEME.accent, width: 2 },
              {
                type: 'text',
                text: 'Overview',
                fg: selected ? THEME.accent : THEME.fg,
                bold: selected,
                width: 'fill',
              },
              {
                type: 'text',
                text: `${running}/${state.agents.length}`,
                fg: THEME.green,
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `  profile: ${state.profile || 'default'}`,
                  fg: THEME.muted,
                },
                {
                  type: 'text',
                  text: `  [a] switch agent`,
                  fg: THEME.muted,
                },
              ]
            : []),
        ],
      }
    },

    renderMain: () => {
      const running = state.agents.filter((a) => a.running).length
      const skills = (getPlugins?.() || []).filter((p) => !p.isBuiltin)
      return {
        type: 'scroll',
        id: 'overviewScroll',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            padding: [1, 1, 1, 1],
            inner: [
              {
                type: 'text',
                text: `Global Profile: ${state.profile || 'default'}`,
                fg: THEME.accent,
                bold: true,
              },
              {
                type: 'text',
                text: `Agents: ${running} running / ${state.agents.length} total   |   Skill Plugins: ${skills.length}`,
                fg: THEME.muted,
                margin: [0, 0, 0, 1],
              },
              {
                type: 'text',
                text: 'Use [a] to open the live multi-agent switcher, or select Config / a Skill Plugin in the left menu.',
                fg: THEME.fg,
                wrap: true,
              },
              {
                type: 'text',
                text: '  [Open Agents & Profiles Switcher (a)]',
                fg: THEME.cyan,
                bold: true,
                margin: [0, 1, 0, 0],
                onClick: () => onOpenAgents?.(),
              },
            ],
          },
        ],
      }
    },
  })

module.exports = { OverviewBuiltinPlugin }
