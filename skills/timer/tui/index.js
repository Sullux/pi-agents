const path = require('node:path')
const { TimerStore } = require('../lib/store')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="9" r="5.5" fill="none" stroke="#9ece6a" stroke-width="1.5"/><path d="M8 6v3l2 1.5M6 2h4" stroke="#9ece6a" stroke-width="1.5" fill="none"/></svg>'

module.exports = (host) => {
  const state = {
    timers: [],
    selectedIndex: 0,
  }

  const refresh = () => {
    try {
      const dbPath = host.profileRoot
        ? path.join(host.profileRoot, '.page', 'events', 'events.db')
        : null
      const store = TimerStore({ dbPath })
      try {
        state.timers = store.list({ includeDone: false }) || []
      } finally {
        store.close()
      }
    } catch {
      state.timers = []
    }
  }

  const scopedTimers = (scope) => {
    if (scope.level === 'profile') return state.timers
    const slug = (scope.agent?.slug || '').toLowerCase()
    const filtered = state.timers.filter((t) =>
      JSON.stringify(t.target || t.payload || {})
        .toLowerCase()
        .includes(slug),
    )
    return filtered.length ? filtered : state.timers
  }

  return {
    id: 'timer',
    name: 'Timers',
    icon: { svg: SVG_ICON, text: '⏱ ' },
    gotoKey: 'r',
    scopes: ['profile', 'agent'],

    onMount: () => refresh(),
    onScopeChange: () => {
      state.selectedIndex = 0
      refresh()
    },

    renderBadge: ({ height, selected, scope, capabilities }) => {
      const timers = scopedTimers(scope)
      return {
        type: 'layout',
        direction: 'vertical',
        height,
        bg: selected ? '#24283b' : undefined,
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            inner: [
              capabilities?.kittyGraphics
                ? { type: 'image', text: SVG_ICON, width: 2, height: 1 }
                : { type: 'text', text: '⏱ ', fg: '#9ece6a', width: 2 },
              {
                type: 'text',
                text: ' Timers',
                fg: selected ? '#7aa2f7' : '#c0caf5',
                bold: selected,
                width: 'fill',
              },
              {
                type: 'text',
                text: `${timers.length}`,
                fg: timers.length ? '#9ece6a' : '#565f89',
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `   ${timers.length} active schedules`,
                  fg: '#565f89',
                },
                {
                  type: 'text',
                  text: '   [g r] view schedules',
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      const timers = scopedTimers(scope)
      return {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: '#1f2335',
            inner: [
              {
                type: 'text',
                text: ` Timers & Schedules — ${timers.length} active`,
                fg: '#9ece6a',
                bold: true,
                width: 'fill',
              },
              { type: 'text', text: '[r:refresh] ', fg: '#565f89' },
            ],
          },
          {
            type: 'scroll',
            id: 'timerMainScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: timers.length
                  ? timers.map((tm, idx) => {
                      const sel = idx === state.selectedIndex
                      const nextRun = tm.nextRunAt
                        ? new Date(tm.nextRunAt).toISOString().slice(11, 19)
                        : tm.cron || '-'
                      return {
                        type: 'text',
                        text: `${sel ? '▸ ' : '  '}[${tm.status || 'active'}] ${tm.name || tm.id}  next=${nextRun}`,
                        fg: sel ? '#7aa2f7' : '#c0caf5',
                        bg: sel ? '#24283b' : undefined,
                        bold: sel,
                        onClick: () => {
                          state.selectedIndex = idx
                          host.redraw()
                        },
                      }
                    })
                  : [
                      {
                        type: 'text',
                        text: '  (no active timers)',
                        fg: '#565f89',
                      },
                    ],
              },
            ],
          },
        ],
      }
    },

    onKey: (stroke, _ev, scope) => {
      const timers = scopedTimers(scope)
      if (stroke === 'j' || stroke === 'down') {
        state.selectedIndex = Math.min(
          Math.max(0, timers.length - 1),
          state.selectedIndex + 1,
        )
        return true
      }
      if (stroke === 'k' || stroke === 'up') {
        state.selectedIndex = Math.max(0, state.selectedIndex - 1)
        return true
      }
      return false
    },

    actions: [
      {
        id: 'timer.refresh',
        title: 'Timers: Refresh Schedules',
        keyContext: 'plugin:timer',
        defaultKey: 'r',
        run: () => {
          refresh()
          host.notify('Timers refreshed', 'ok')
        },
      },
    ],
  }
}
