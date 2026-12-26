const path = require('node:path')
const { loadTelegramConfig } = require('../lib/config')
const { TelegramStore } = require('../lib/store')
const {
  bridgeStatus,
  startBridgeBackground,
  stopBridge,
} = require('../lib/bridgeRunner')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#7aa2f7" d="M14.5 2.5L1.5 7.5l4 1.6 1.5 4.4 2.4-2.3 3.2 2.4z"/></svg>'

module.exports = (host) => {
  const state = {
    bots: [],
    topics: [],
    bridge: { running: false, pid: null },
    selectedIndex: 0,
  }

  const refresh = () => {
    try {
      const cfg = loadTelegramConfig()
      state.bridge = bridgeStatus({ config: cfg })
      const dbPath = host.profileRoot
        ? path.join(host.profileRoot, '.page', 'events', 'events.db')
        : null
      const store = TelegramStore({ dbPath })
      const synced = store.listBots()
      state.bots = (cfg.bots || []).map((b) => {
        const row = synced.find((r) => r.bot_id === b.id)
        return {
          ...b,
          username: row?.username || null,
          topicsEnabled: Boolean(row?.has_topics_enabled),
        }
      })
      state.topics = store.listTopics()
    } catch {
      state.bots = []
      state.topics = []
      state.bridge = { running: false, pid: null }
    }
  }

  const scopedTopics = (scope) => {
    if (scope.level === 'profile') return state.topics
    const slug = (scope.agent?.slug || '').toLowerCase()
    const filtered = state.topics.filter(
      (t) => !t.agent || String(t.agent).toLowerCase() === slug,
    )
    if (scope.level === 'context' && scope.context?.slug) {
      return filtered.filter(
        (t) =>
          !t.context ||
          String(t.context).toLowerCase() === scope.context.slug.toLowerCase(),
      )
    }
    return filtered
  }

  return {
    id: 'telegram',
    name: 'Telegram',
    icon: { svg: SVG_ICON, text: '✈ ' },
    gotoKey: 't',
    scopes: ['profile', 'agent', 'context'],

    onMount: () => refresh(),
    onScopeChange: () => {
      state.selectedIndex = 0
      refresh()
    },

    renderBadge: ({ height, selected, scope, capabilities }) => {
      const topics = scopedTopics(scope)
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
                : { type: 'text', text: '✈ ', fg: '#7aa2f7', width: 2 },
              {
                type: 'text',
                text: ' Telegram',
                fg: selected ? '#7aa2f7' : '#c0caf5',
                bold: selected,
                width: 'fill',
              },
              {
                type: 'text',
                text: state.bridge.running ? `${topics.length}` : 'off',
                fg: state.bridge.running ? '#9ece6a' : '#565f89',
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `   bridge: ${state.bridge.running ? 'up' : 'stopped'} • ${state.bots.length} bots`,
                  fg: '#565f89',
                },
                {
                  type: 'text',
                  text: `   [g t] ${topics.length} bound topics`,
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      const topics = scopedTopics(scope)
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
                text: ` Telegram Bridge (${state.bridge.running ? `pid=${state.bridge.pid}` : 'stopped'}) — ${topics.length} topics`,
                fg: '#7aa2f7',
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[s:start/stop] [Enter:open context] ',
                fg: '#565f89',
              },
            ],
          },
          {
            type: 'scroll',
            id: 'telegramMainScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: [
                  {
                    type: 'text',
                    text: 'Configured Bots:',
                    fg: '#7dcfff',
                    bold: true,
                  },
                  ...(state.bots.length
                    ? state.bots.map((b) => ({
                        type: 'text',
                        text: `  • ${b.id} (${b.username ? `@${b.username}` : 'unsynced'}) -> agent:${b.agent}  topics:${b.topicMode}`,
                        fg: '#c0caf5',
                      }))
                    : [
                        {
                          type: 'text',
                          text: '  (no bots configured)',
                          fg: '#565f89',
                        },
                      ]),
                  {
                    type: 'text',
                    text: 'Topics & Context Bindings:',
                    fg: '#7dcfff',
                    bold: true,
                    margin: [0, 1, 0, 0],
                  },
                  ...(topics.length
                    ? topics.map((t, idx) => {
                        const sel = idx === state.selectedIndex
                        return {
                          type: 'text',
                          text: `${sel ? '▸ ' : '  '}[${t.bot_id}] "${t.title || t.context_title || 'General'}"  ->  ${t.agent || '?'}/${t.context || '?'}`,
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
                          text: '  (no topics recorded)',
                          fg: '#565f89',
                        },
                      ]),
                ],
              },
            ],
          },
        ],
      }
    },

    onKey: (stroke, _ev, scope) => {
      const topics = scopedTopics(scope)
      if (stroke === 'j' || stroke === 'down') {
        state.selectedIndex = Math.min(
          Math.max(0, topics.length - 1),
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
        id: 'telegram.bridge.toggle',
        title: 'Telegram: Start / Stop Bridge',
        keyContext: 'plugin:telegram',
        defaultKey: 's',
        run: async () => {
          const cfg = loadTelegramConfig()
          const st = bridgeStatus({ config: cfg })
          if (st.running) {
            await stopBridge({ config: cfg })
            host.notify('Telegram bridge stopped', 'warn')
          } else {
            await startBridgeBackground({
              config: cfg,
              scriptPath: path.resolve(__dirname, '../scripts/telegram.js'),
            })
            host.notify('Telegram bridge started', 'ok')
          }
          refresh()
        },
      },
      {
        id: 'telegram.topic.openContext',
        title: 'Telegram: Open Bound Agent Context',
        keyContext: 'plugin:telegram',
        defaultKey: 'space',
        run: async () => {
          const topics = scopedTopics(host.getScope())
          const t = topics[state.selectedIndex]
          if (!t?.agent || !t?.context) {
            host.notify('Topic is not bound to a page context', 'warn')
            return
          }
          await host.openContext({ agent: t.agent, context: t.context })
        },
      },
    ],
  }
}
