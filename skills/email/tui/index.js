const { loadEmailConfig } = require('../lib/config')
const { EmailStore } = require('../lib/store')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1" y="3" width="14" height="10" rx="1.5" fill="none" stroke="#bb9af7" stroke-width="1.5"/><path d="M1.5 4l6.5 5 6.5-5" fill="none" stroke="#bb9af7" stroke-width="1.5"/></svg>'

module.exports = (host) => {
  const state = {
    accounts: [],
    quarantined: [],
    recent: [],
    selectedIndex: 0,
  }

  const loadData = () => {
    try {
      const cfg = loadEmailConfig()
      state.accounts = cfg.accounts || []
      const store = EmailStore({ dbPath: cfg.dbPath })
      try {
        state.quarantined = store.search({
          triageStatus: 'quarantined',
          limit: 30,
        })
        state.recent = store.search({ limit: 30 })
      } finally {
        store.close()
      }
    } catch {
      state.accounts = []
      state.quarantined = []
      state.recent = []
    }
  }

  const scopedMessages = (scope) => {
    if (scope.level === 'profile') return state.quarantined
    const slug = (scope.agent?.slug || '').toLowerCase()
    const acct = state.accounts.find(
      (a) => String(a.agent || '').toLowerCase() === slug,
    )
    if (!acct) return state.recent
    return state.recent.filter(
      (m) => m.accountId === acct.id || m.account_id === acct.id,
    )
  }

  return {
    id: 'email',
    name: 'Email',
    icon: { svg: SVG_ICON, text: '✉ ' },
    gotoKey: 'm',
    scopes: ['profile', 'agent'],

    isRelevant: (scope) => {
      if (scope.level === 'profile') return true
      if (!state.accounts.length) return true
      const slug = (scope.agent?.slug || '').toLowerCase()
      return state.accounts.some(
        (a) => !a.agent || String(a.agent).toLowerCase() === slug,
      )
    },

    onMount: () => {
      loadData()
    },

    onScopeChange: () => {
      state.selectedIndex = 0
      loadData()
    },

    renderBadge: ({ height, selected, scope, capabilities }) => {
      const qCount = state.quarantined.length
      const msgs = scopedMessages(scope)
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
                : { type: 'text', text: '✉ ', fg: '#bb9af7', width: 2 },
              {
                type: 'text',
                text: ' Email',
                fg: selected ? '#7aa2f7' : '#c0caf5',
                bold: selected,
                width: 'fill',
              },
              {
                type: 'text',
                text: qCount ? `${qCount}q` : `${msgs.length}`,
                fg: qCount ? '#e0af68' : '#9ece6a',
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text:
                    scope.level === 'profile'
                      ? `   ${state.accounts.length} accts • ${qCount} quarantined`
                      : `   ${msgs.length} messages (${scope.agent?.slug})`,
                  fg: '#565f89',
                },
                {
                  type: 'text',
                  text: '   [g m] triage & inbox',
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      const items = scopedMessages(scope)
      const isProfile = scope.level === 'profile'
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
                text: isProfile
                  ? ` Email Global (${state.accounts.length} accounts, ${state.quarantined.length} quarantined)`
                  : ` Agent Inbox (${scope.agent?.slug}) — ${items.length} messages`,
                fg: '#bb9af7',
                bold: true,
                width: 'fill',
              },
              { type: 'text', text: '[r:refresh] ', fg: '#565f89' },
            ],
          },
          {
            type: 'scroll',
            id: 'emailMainScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: [
                  ...(isProfile
                    ? [
                        {
                          type: 'text',
                          text: 'Configured Accounts:',
                          fg: '#7dcfff',
                          bold: true,
                        },
                        ...(state.accounts.length
                          ? state.accounts.map((a) => ({
                              type: 'text',
                              text: `  • ${a.id} (${a.email || a.user || '?'}) -> agent:${a.agent || 'shared'}`,
                              fg: '#c0caf5',
                            }))
                          : [
                              {
                                type: 'text',
                                text: '  (no accounts configured)',
                                fg: '#565f89',
                              },
                            ]),
                        {
                          type: 'text',
                          text: 'Quarantined Messages:',
                          fg: '#e0af68',
                          bold: true,
                          margin: [0, 1, 0, 0],
                        },
                      ]
                    : []),
                  ...(items.length
                    ? items.map((m, idx) => {
                        const sel = idx === state.selectedIndex
                        const subj = m.subject || '(no subject)'
                        const from = m.from_addr || m.from || 'unknown'
                        return {
                          type: 'text',
                          text: `${sel ? '▸ ' : '  '}[${m.triage_status || m.triageStatus || 'ok'}] ${from}: ${subj}`,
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
                          text: '  (no messages)',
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
      const list = scopedMessages(scope)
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
        id: 'email.refresh',
        title: 'Email: Refresh Accounts & Inbox',
        keyContext: 'plugin:email',
        defaultKey: 'r',
        run: () => {
          loadData()
          host.notify('Email data refreshed', 'ok')
        },
      },
    ],
  }
}
