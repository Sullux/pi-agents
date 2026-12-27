const fs = require('node:fs')
const path = require('node:path')
const { loadEventsConfig } = require('../lib/config')
const { EventsClient } = require('../lib/client')
const {
  daemonStatus,
  startDaemonBackground,
  stopDaemon,
} = require('../lib/daemonManager')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#7dcfff" d="M9 1L3 9h4l-1 6 7-8H9z"/></svg>'

module.exports = (host) => {
  const resolveDir = () =>
    host.profileRoot ? path.join(host.profileRoot, '.page', 'events') : null

  const state = {
    daemon: { running: false, pid: null },
    events: [],
    selectedIndex: 0,
    typeFilter: '',
    error: null,
    sub: null,
  }

  const getCfg = () => {
    const dir = resolveDir()
    return loadEventsConfig({
      ...(dir ? { dirFlag: dir } : {}),
    })
  }

  const refresh = async () => {
    try {
      const cfg = getCfg()
      state.daemon = await daemonStatus({ config: cfg })
      if (!state.daemon.running) {
        state.events = []
        state.error = null
        return
      }
      const client = EventsClient({
        endpoint: cfg.endpoint,
        token: cfg.token,
      })
      const res = await client.query({ limit: 40 })
      state.events = (res?.events || []).slice(-40).reverse()
      state.error = null
    } catch (err) {
      state.error = err.message
    }
  }

  const startStream = () => {
    if (state.sub) return
    try {
      const cfg = getCfg()
      if (!fs.existsSync(cfg.socketPath) && cfg.endpoint.startsWith('unix:')) {
        return
      }
      const client = EventsClient({ endpoint: cfg.endpoint, token: cfg.token })
      state.sub = client.subscribe({
        from: 'now',
        onEvent: (ev) => {
          state.events = [ev, ...state.events].slice(0, 60)
          host.redraw()
        },
        onError: () => {},
      })
    } catch {}
  }

  const visibleEvents = (scope) => {
    let list = state.events
    if (scope.level !== 'profile' && scope.agent?.slug) {
      const slug = scope.agent.slug.toLowerCase()
      const scoped = list.filter((e) =>
        JSON.stringify(e.payload || {})
          .toLowerCase()
          .includes(slug),
      )
      if (scoped.length) list = scoped
    }
    if (state.typeFilter) {
      const f = state.typeFilter.toLowerCase()
      list = list.filter((e) =>
        String(e.type || '')
          .toLowerCase()
          .includes(f),
      )
    }
    return list
  }

  return {
    id: 'events',
    name: 'Events',
    icon: { svg: SVG_ICON, text: '⚡' },
    gotoKey: 'e',
    scopes: ['profile', 'agent', 'context'],

    onMount: async () => {
      await refresh()
      startStream()
    },

    onUnmount: () => {
      state.sub?.close?.()
      state.sub = null
    },

    renderBadge: ({ height, selected, capabilities }) => ({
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
              : { type: 'text', text: '⚡', fg: '#7dcfff', width: 2 },
            {
              type: 'text',
              text: ' Events',
              fg: selected ? '#7aa2f7' : '#c0caf5',
              bold: selected,
              width: 'fill',
            },
            {
              type: 'text',
              text: state.daemon.running ? `${state.events.length}` : 'off',
              fg: state.daemon.running ? '#9ece6a' : '#565f89',
            },
          ],
        },
        ...(height >= 3
          ? [
              {
                type: 'text',
                text: `   daemon: ${state.daemon.running ? `up (pid=${state.daemon.pid})` : 'stopped'}`,
                fg: '#565f89',
              },
              {
                type: 'text',
                text: '   [g e] live stream',
                fg: '#565f89',
              },
            ]
          : []),
      ],
    }),

    renderMain: ({ scope }) => {
      const list = visibleEvents(scope)
      const picked = list[state.selectedIndex] || list[0] || null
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
                text: ` Events Bus (${state.daemon.running ? 'running' : 'stopped'}) — ${list.length} shown`,
                fg: '#7dcfff',
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[r:refresh] [s:start/stop] ',
                fg: '#565f89',
              },
            ],
          },
          {
            type: 'scroll',
            id: 'eventsMainScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: list.length
                  ? list.map((ev, idx) => {
                      const sel = idx === state.selectedIndex
                      return {
                        type: 'layout',
                        direction: 'vertical',
                        bg: sel ? '#24283b' : undefined,
                        onClick: () => {
                          state.selectedIndex = idx
                          host.redraw()
                        },
                        inner: [
                          {
                            type: 'text',
                            text: `${sel ? '▸ ' : '  '}${ev.type}@${ev.version || '1.0.0'}  ${ev.timestamp || ''}`,
                            fg: sel ? '#7aa2f7' : '#e0af68',
                            bold: sel,
                          },
                          ...(sel && picked
                            ? [
                                {
                                  type: 'text',
                                  wrap: true,
                                  text: `    ${JSON.stringify(picked.payload || {}, null, 2)}`,
                                  fg: '#c0caf5',
                                },
                              ]
                            : []),
                        ],
                      }
                    })
                  : [
                      {
                        type: 'text',
                        text: state.daemon.running
                          ? 'No events match current scope/filter.'
                          : 'Events daemon is stopped. Press [s] to start.',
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
      const list = visibleEvents(scope)
      if (stroke === 'j' || stroke === 'down') {
        state.selectedIndex = Math.min(
          Math.max(0, list.length - 1),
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
        id: 'events.refresh',
        title: 'Events: Refresh Query',
        keyContext: 'plugin:events',
        defaultKey: 'r',
        run: async () => {
          await refresh()
          startStream()
          host.notify('Events refreshed', 'ok')
        },
      },
      {
        id: 'events.daemon.toggle',
        title: 'Events: Start / Stop Daemon',
        keyContext: 'plugin:events',
        defaultKey: 's',
        run: async () => {
          try {
            const cfg = getCfg()
            const st = await daemonStatus({ config: cfg })
            if (st.running) {
              await stopDaemon({ config: cfg })
              state.sub?.close?.()
              state.sub = null
              host.notify('Events daemon stopped', 'warn')
            } else {
              host.notify('Starting events daemon...', 'info')
              await startDaemonBackground({
                config: cfg,
                scriptPath: path.resolve(__dirname, '../scripts/events.js'),
              })
              startStream()
              host.notify('Events daemon started', 'ok')
            }
            await refresh()
          } catch (err) {
            state.error = err.message
            host.notify(`Events daemon error: ${err.message}`, 'error')
          }
        },
      },
    ],
  }
}
