const { THEME } = require('../theme')

const LogsBuiltinPlugin =
  ({ state }) =>
  () => ({
    id: 'logs',
    name: 'Logs',
    icon: { text: '≡ ' },
    gotoKey: 'g',
    scopes: ['agent', 'context'],

    renderBadge: ({ height, selected }) => {
      const lineCount = state.logText
        ? state.logText.trim().split('\n').length
        : 0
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
              { type: 'text', text: '≡ ', fg: THEME.yellow, width: 2 },
              {
                type: 'text',
                text: 'Logs',
                fg: selected ? THEME.accent : THEME.fg,
                bold: selected,
                width: 'fill',
              },
              { type: 'text', text: `${lineCount}L`, fg: THEME.muted },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `  file: agent.log`,
                  fg: THEME.muted,
                },
                {
                  type: 'text',
                  text: `  ${lineCount} tail lines`,
                  fg: THEME.muted,
                },
              ]
            : []),
        ],
      }
    },

    renderMain: () => ({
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
    }),
  })

module.exports = { LogsBuiltinPlugin }
