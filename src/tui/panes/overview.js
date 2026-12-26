const { THEME, paneBorderStyle } = require('../theme')
const { isPluginRelevant } = require('../plugins')
const { computeScope } = require('../state')

const renderOverviewPane = ({
  state,
  plugins = [],
  onSelectAgent,
  onSelectPlugin,
  setFocus,
  redraw,
}) => {
  const scope = computeScope(state)
  const activePlugins = plugins.filter((p) => isPluginRelevant(p, scope))
  const runningCount = state.agents.filter((a) => a.running).length

  return {
    type: 'border',
    id: 'stageFocus',
    focusable: true,
    order: 10,
    height: 'fill',
    ...paneBorderStyle(state.focusedPane === 'stage'),
    onClick: () => {
      state.focusedPane = 'stage'
      state.mode = 'nav'
      setFocus?.('stageFocus')
      redraw?.()
    },
    inner: [
      {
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
                text: `Profile Overview — ${state.profile || 'default'}`,
                fg: THEME.accent,
                bold: true,
              },
              {
                type: 'text',
                text: `Agents: ${state.agents.length} total, ${runningCount} running   |   Active Skill Plugins: ${activePlugins.length}`,
                fg: THEME.muted,
                margin: [0, 0, 0, 1],
              },
              {
                type: 'text',
                text: 'Agents (click or [g a] + j/k to zoom in):',
                fg: THEME.cyan,
                bold: true,
              },
              ...(state.agents.length
                ? state.agents.map((ag) => ({
                    type: 'layout',
                    direction: 'horizontal',
                    height: 1,
                    onClick: () => onSelectAgent?.(ag.slug),
                    inner: [
                      {
                        type: 'text',
                        text: ag.busy ? ' ◐ ' : ag.running ? ' ● ' : ' ○ ',
                        fg: ag.busy
                          ? THEME.yellow
                          : ag.running
                            ? THEME.green
                            : THEME.muted,
                      },
                      {
                        type: 'text',
                        text: `${ag.slug}`,
                        bold: true,
                        width: 22,
                        fg: THEME.fg,
                      },
                      {
                        type: 'text',
                        text: ag.running
                          ? `pid=${ag.pid}${ag.model ? `  ${ag.model}` : ''}`
                          : 'stopped (press r on agent to start)',
                        fg: THEME.muted,
                      },
                    ],
                  }))
                : [
                    {
                      type: 'text',
                      text: '  No agents registered in this profile yet.',
                      fg: THEME.muted,
                    },
                  ]),
              {
                type: 'text',
                text: 'Skill Plugins:',
                fg: THEME.cyan,
                bold: true,
                margin: [0, 1, 0, 0],
              },
              ...(activePlugins.length
                ? activePlugins.map((p) => ({
                    type: 'text',
                    text: `  ${p.icon?.text || '◆ '} ${p.name}${p.gotoKey ? `  [g ${p.gotoKey}]` : ''}`,
                    fg: THEME.fg,
                    onClick: () => onSelectPlugin?.(p),
                  }))
                : [
                    {
                      type: 'text',
                      text: '  No skill plugins loaded.',
                      fg: THEME.muted,
                    },
                  ]),
            ],
          },
        ],
      },
    ],
  }
}

const renderLogsPane = ({ state, setFocus, redraw }) => ({
  type: 'border',
  id: 'stageFocus',
  focusable: true,
  order: 10,
  height: 'fill',
  ...paneBorderStyle(state.focusedPane === 'stage'),
  onClick: () => {
    state.focusedPane = 'stage'
    state.mode = 'nav'
    setFocus?.('stageFocus')
    redraw?.()
  },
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
              text: ` Agent Log: ${state.logFile || '(none)'}`,
              fg: THEME.yellow,
              bold: true,
              width: 'fill',
            },
            {
              type: 'text',
              text: state.stickyScroll ? '[● LIVE G] ' : '[UNPINNED G] ',
              fg: state.stickyScroll ? THEME.green : THEME.yellow,
            },
          ],
        },
        {
          type: 'scroll',
          id: 'logsScroll',
          height: 'fill',
          scroll: state.stickyScroll ? Infinity : state.stageScrollTarget,
          wheelStep: 3,
          onScroll: (_ctx, info) => {
            state.stageScrollTarget = undefined
            if (info?.source === 'wheel') {
              state.stickyScroll = info.effectiveScroll >= info.maxScroll
            }
          },
          inner: [
            {
              type: 'text',
              ansi: true,
              wrap: true,
              text: state.logText || 'No agent.log output recorded yet.',
              fg: THEME.fg,
            },
          ],
        },
      ],
    },
  ],
})

module.exports = {
  renderOverviewPane,
  renderLogsPane,
}
