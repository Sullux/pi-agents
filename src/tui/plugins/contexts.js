const { THEME } = require('../theme')

const ContextsBuiltinPlugin =
  ({ state, runtime, setFocus }) =>
  (host) => {
    let cursor = 0

    const syncCursor = () => {
      const idx = state.contexts.findIndex(
        (c) => c.slug === state.selectedContextSlug,
      )
      if (idx !== -1) cursor = idx
      else if (cursor >= state.contexts.length) cursor = 0
    }

    return {
      id: 'contexts',
      name: 'Contexts',
      icon: { text: '▤ ' },
      gotoKey: 'c',
      scopes: ['agent', 'context'],

      onScopeChange: () => syncCursor(),

      renderBadge: ({ height, selected, scope }) => {
        const count = state.contexts.length
        const activeName =
          scope.context?.title || scope.context?.slug || '(none)'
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
                { type: 'text', text: '▤ ', fg: THEME.cyan, width: 2 },
                {
                  type: 'text',
                  text: 'Contexts',
                  fg: selected ? THEME.accent : THEME.fg,
                  bold: selected,
                  width: 'fill',
                },
                { type: 'text', text: `${count}`, fg: THEME.muted },
              ],
            },
            ...(height >= 3
              ? [
                  {
                    type: 'text',
                    text: `  active: ${activeName}`,
                    fg: THEME.cyan,
                  },
                  {
                    type: 'text',
                    text: '  [Space] switch  [n] new',
                    fg: THEME.muted,
                  },
                ]
              : []),
          ],
        }
      },

      renderMain: ({ scope }) => ({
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
                text: ` Contexts for ${scope.agent?.slug || '?'} (${state.contexts.length})`,
                fg: THEME.cyan,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[Space/Enter: switch & open Live] ',
                fg: THEME.muted,
              },
            ],
          },
          {
            type: 'scroll',
            id: 'contextsMainScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: state.contexts.length
                  ? state.contexts.map((c, idx) => {
                      const sel = idx === cursor
                      const isActive = c.slug === state.selectedContextSlug
                      return {
                        type: 'layout',
                        direction: 'horizontal',
                        height: 1,
                        bg: sel ? THEME.cardBg : undefined,
                        onClick: async () => {
                          cursor = idx
                          await runtime.selectContext(c.slug)
                          state.activeItemId = 'live'
                          state.focusRing = 'main'
                          setFocus?.('mainPane')
                          host.redraw()
                        },
                        inner: [
                          {
                            type: 'text',
                            text: `${sel ? '▸ ' : '  '}${isActive ? '* ' : '  '}${c.title || c.slug}`,
                            fg: isActive ? THEME.cyan : THEME.fg,
                            bold: sel || isActive,
                            width: 28,
                          },
                          {
                            type: 'text',
                            text: c.cwd || '',
                            fg: THEME.muted,
                            width: 'fill',
                          },
                        ],
                      }
                    })
                  : [
                      {
                        type: 'text',
                        text: '  (no contexts yet)',
                        fg: THEME.muted,
                      },
                    ],
              },
            ],
          },
        ],
      }),

      onKey: (stroke) => {
        if (stroke === 'j' || stroke === 'down') {
          cursor = Math.min(Math.max(0, state.contexts.length - 1), cursor + 1)
          return true
        }
        if (stroke === 'k' || stroke === 'up') {
          cursor = Math.max(0, cursor - 1)
          return true
        }
        if (stroke === 'space' || stroke === 'enter') {
          const picked = state.contexts[cursor]
          if (picked) {
            runtime.selectContext(picked.slug).then(() => {
              state.activeItemId = 'live'
              state.focusRing = 'main'
              setFocus?.('mainPane')
              host.redraw()
            })
          }
          return true
        }
        return false
      },
    }
  }

module.exports = { ContextsBuiltinPlugin }
