const { THEME } = require('../theme')
const { renderSessionPane } = require('../panes/session')
const { isBlockCollapsed, toggleBlockCollapsed } = require('../state')
const { formatEntryModel } = require('../../session/formatter')

const LiveBuiltinPlugin =
  ({ state, runtime, setFocus, redraw }) =>
  (host) => ({
    id: 'live',
    name: 'Live',
    icon: { text: '● ' },
    gotoKey: 'l',
    scopes: ['agent', 'context'],

    renderBadge: ({ height, selected, scope }) => {
      const ag = scope.agent || {}
      const st =
        ag.lifecycleState ||
        (ag.enabled === false
          ? 'disabled'
          : !ag.running
            ? 'asleep'
            : ag.busy || (ag.queuedFollowUps || 0) > 0
              ? 'active'
              : 'awake')
      const dot =
        st === 'disabled'
          ? '🔴'
          : st === 'asleep'
            ? '🟡'
            : st === 'active'
              ? '🔵'
              : '🟢'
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
              {
                type: 'text',
                text: `${dot} `,
                width: 3,
              },
              {
                type: 'text',
                text: 'Live',
                fg: selected ? THEME.accent : THEME.fg,
                bold: selected,
                width: 'fill',
              },
              {
                type: 'text',
                text: ag.contextPct != null ? `${ag.contextPct}%` : '',
                fg: THEME.muted,
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `  ${ag.model || 'default'} • ${state.entries.length} entries`,
                  fg: THEME.muted,
                },
                {
                  type: 'text',
                  text: `  [i] write  [N] new session`,
                  fg: THEME.muted,
                },
              ]
            : []),
        ],
      }
    },

    renderMain: () =>
      renderSessionPane({
        state,
        runtime,
        setFocus,
        redraw,
      }),

    onKey: (stroke) => {
      if (stroke === 'i') {
        state.focusRing = 'edit'
        state.mode = 'edit'
        setFocus?.('composerInput')
        return true
      }
      if (stroke === 'shift+n') {
        runtime?.rotateSession?.(state.selectedAgentSlug)
        return true
      }
      if (stroke === 'space' || stroke === 'enter') {
        for (let i = state.entries.length - 1; i >= 0; i--) {
          const entry = state.entries[i]?.entry || state.entries[i]
          const model = formatEntryModel(entry)
          const blk = model?.blocks?.find((b) => b.collapsible)
          if (blk) {
            isBlockCollapsed(state, model.id, blk.id, true)
            toggleBlockCollapsed(state, model.id, blk.id, true)
            return true
          }
        }
      }
      return false
    },

    actions: [
      {
        id: 'live.composer.write',
        title: 'Live: Focus Composer (Write)',
        keyContext: 'plugin:live',
        run: () => {
          if (!state.selectedAgentSlug) return
          state.activeItemId = 'live'
          state.focusRing = 'edit'
          state.mode = 'edit'
          setFocus?.('composerInput')
        },
      },
    ],
  })

module.exports = { LiveBuiltinPlugin }
