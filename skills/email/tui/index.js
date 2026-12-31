const fs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const { loadEmailConfig } = require('../lib/config')
const {
  createEventsClient,
  hasTriageTable,
  resolveEventsEndpoint,
} = require('../lib/eventsBridge')
const { EmailStore } = require('../lib/store')
const {
  FORM_FIELDS,
  createAccountForm,
  buildAccountPayload,
  renderAccountForm,
} = require('./form')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1" y="3" width="14" height="10" rx="1.5" fill="none" stroke="#bb9af7" stroke-width="1.5"/><path d="M1.5 4l6.5 5 6.5-5" fill="none" stroke="#bb9af7" stroke-width="1.5"/></svg>'

module.exports = (host) => {
  const state = {
    accounts: [],
    quarantined: [],
    recent: [],
    selectedIndex: 0,
    accountIndex: 0,
    form: null,
  }

  const getConfigPath = () =>
    host.profileRoot
      ? path.join(host.profileRoot, '.page', 'email', 'config.yaml')
      : path.join(loadEmailConfig().emailHome, 'config.yaml')

  const readRawYaml = () => {
    const cfgPath = getConfigPath()
    if (!fs.existsSync(cfgPath)) return { accounts: [] }
    try {
      const parsed = YAML.parse(fs.readFileSync(cfgPath, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : { accounts: [] }
    } catch {
      return { accounts: [] }
    }
  }

  const writeRawYaml = (data) => {
    const cfgPath = getConfigPath()
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true })
    fs.writeFileSync(cfgPath, YAML.stringify(data), 'utf8')
  }

  const loadData = () => {
    const cfgPath = getConfigPath()
    try {
      if (fs.existsSync(cfgPath)) {
        const cfg = loadEmailConfig({ configPath: cfgPath })
        state.accounts = cfg.accounts || []
      } else {
        state.accounts = []
      }
    } catch {
      state.accounts = []
    }

    state.quarantined = []
    state.recent = []
    try {
      const eventsDir = host.profileRoot
        ? path.join(host.profileRoot, '.page', 'events')
        : null
      const conn = resolveEventsEndpoint({ eventsDir })
      if (conn?.dbPath && hasTriageTable(conn.dbPath)) {
        const eventsClient = createEventsClient({
          endpoint: conn.endpoint,
          token: conn.token,
        })
        const store = EmailStore({ dbPath: conn.dbPath, eventsClient })
        try {
          state.quarantined = store.search({
            triageStatus: 'quarantined',
            limit: 30,
          })
          state.recent = store.search({ limit: 30 })
        } finally {
          store.close()
        }
      }
    } catch {
      state.quarantined = []
      state.recent = []
    }
  }

  const scopedMessages = (scope) => {
    if (scope.level === 'profile') return state.quarantined
    return state.recent
  }

  const syncFormFocus = () => {
    if (!state.form) return
    const f = FORM_FIELDS[state.form.fieldIdx]
    const inputId =
      f.kind === 'text' || f.kind === 'password' || f.kind === 'date'
        ? `emailForm_${f.key}`
        : 'mainPane'
    host.enterEditMode?.(inputId, {
      onCancel: () => {
        state.form = null
      },
      onKey: handleFormKey,
    })
  }

  const saveForm = () => {
    const form = state.form
    if (!form) return
    const res = buildAccountPayload(form, { dateField: host.dateField })
    if (res.error) {
      form.error = res.error
      host.redraw()
      return
    }
    const raw = readRawYaml()
    const list = Array.isArray(raw.accounts) ? [...raw.accounts] : []
    const existingIdx = form.isNew
      ? -1
      : list.findIndex((a) => (a.id || a.emailAddress) === form.origId)
    if (existingIdx >= 0) list[existingIdx] = res.account
    else list.push(res.account)
    writeRawYaml({ ...raw, accounts: list })
    state.form = null
    host.exitEditMode?.()
    loadData()
    host.notify(`Saved email account '${res.account.id}'`, 'ok')
  }

  const handleFormKey = (stroke) => {
    const form = state.form
    if (!form) return false
    const f = FORM_FIELDS[form.fieldIdx]
    if (stroke === 'tab' || stroke === 'down') {
      form.fieldIdx = (form.fieldIdx + 1) % FORM_FIELDS.length
      syncFormFocus()
      return true
    }
    if (stroke === 'shift+tab' || stroke === 'up') {
      form.fieldIdx =
        (form.fieldIdx - 1 + FORM_FIELDS.length) % FORM_FIELDS.length
      syncFormFocus()
      return true
    }
    if (stroke === 'ctrl+e' && f.allowEnv) {
      const st = form[f.key]
      st.mode = st.mode === 'env' ? 'text' : 'env'
      form.error = null
      return true
    }
    if (f.kind === 'bool') {
      if (
        stroke === 'right' ||
        stroke === 'left' ||
        stroke === 'space' ||
        stroke === 'h' ||
        stroke === 'l'
      ) {
        form.allowSend = !form.allowSend
        return true
      }
    }
    if (stroke === 'enter') {
      saveForm()
      return true
    }
    return false
  }

  const openAccountForm = (acct = null) => {
    const raw = readRawYaml()
    const rawList = Array.isArray(raw.accounts) ? raw.accounts : []
    const rawAcct = acct
      ? rawList.find((a) => (a.id || a.emailAddress) === acct.id) || null
      : null
    state.form = createAccountForm({
      acct,
      rawAcct,
      dateField: host.dateField,
    })
    syncFormFocus()
  }

  const removeSelectedAccount = async () => {
    const acct = state.accounts[state.accountIndex]
    if (!acct) {
      host.notify('No account selected to remove', 'warn')
      return
    }
    const ok = await host.confirm(
      `Remove email account '${acct.id}' from config.yaml?`,
    )
    if (!ok) return
    const raw = readRawYaml()
    const list = (Array.isArray(raw.accounts) ? raw.accounts : []).filter(
      (a) => (a.id || a.emailAddress) !== acct.id,
    )
    writeRawYaml({ ...raw, accounts: list })
    state.accountIndex = Math.max(0, state.accountIndex - 1)
    loadData()
    host.notify(`Removed email account '${acct.id}'`, 'warn')
  }

  const hasEnabledEmailHook = (eventsHome) => {
    if (!eventsHome) return false
    const checkRule = (h) =>
      h && h.enabled !== false && String(h.type || '').startsWith('email.')
    const subsPath = path.join(eventsHome, 'subscriptions.yaml')
    if (fs.existsSync(subsPath)) {
      try {
        const parsed = YAML.parse(fs.readFileSync(subsPath, 'utf8'))
        if (
          Array.isArray(parsed?.subscriptions) &&
          parsed.subscriptions.some(checkRule)
        ) {
          return true
        }
      } catch {}
    }
    const hooksDir = path.join(eventsHome, 'hooks')
    if (fs.existsSync(hooksDir)) {
      try {
        for (const f of fs.readdirSync(hooksDir)) {
          if (!/\.ya?ml$/i.test(f)) continue
          try {
            const h = YAML.parse(
              fs.readFileSync(path.join(hooksDir, f), 'utf8'),
            )
            if (checkRule(h)) return true
          } catch {}
        }
      } catch {}
    }
    return false
  }

  const getPrereqBanner = () => {
    const eventsDir = host.profileRoot
      ? path.join(host.profileRoot, '.page', 'events')
      : null
    const conn = resolveEventsEndpoint({ eventsDir })
    const daemonUp = Boolean(conn?.socketPath && fs.existsSync(conn.socketPath))
    const hasEmailHook = hasEnabledEmailHook(conn?.eventsHome || eventsDir)
    const issues = []
    if (!daemonUp) issues.push('Events Daemon stopped')
    if (state.accounts.length > 0 && !hasEmailHook) {
      issues.push('No email hooks routing mail')
    }
    if (!issues.length) return null
    return `⚠ ${issues.join(' · ')} — start via Overview [s] or add Email preset in Events [g e]`
  }

  return {
    id: 'email',
    name: 'Email',
    icon: { svg: SVG_ICON, text: '✉ ' },
    gotoKey: 'm',
    scopes: ['profile'],

    isRelevant: (scope) => scope.level === 'profile',

    onMount: () => loadData(),

    onScopeChange: () => {
      state.selectedIndex = 0
      state.accountIndex = 0
      state.form = null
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
                  text: '   [g m] triage & [n] new acct',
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

      if (state.form) {
        return renderAccountForm({
          form: state.form,
          dateField: host.dateField,
          onSelectField: (idx) => {
            state.form.fieldIdx = idx
            syncFormFocus()
          },
          onToggleMode: (f) => {
            const st = state.form[f.key]
            st.mode = st.mode === 'env' ? 'text' : 'env'
            state.form.error = null
            host.redraw()
          },
          onSave: saveForm,
          onCancel: () => {
            state.form = null
            host.exitEditMode?.()
          },
        })
      }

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
              {
                type: 'text',
                text: '[n:new] [e:edit] [d:del] [c:$EDITOR] [r:refresh] ',
                fg: '#565f89',
              },
            ],
          },
          ...(() => {
            const warn = isProfile ? getPrereqBanner() : null
            return warn
              ? [
                  {
                    type: 'text',
                    text: ` ${warn}`,
                    fg: '#e0af68',
                    bg: '#24283b',
                    height: 1,
                  },
                ]
              : []
          })(),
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
                  {
                    type: 'text',
                    text: 'Configured Accounts:',
                    fg: '#7dcfff',
                    bold: true,
                  },
                  ...(state.accounts.length
                    ? state.accounts.map((a, idx) => {
                        const sel = idx === state.accountIndex
                        return {
                          type: 'text',
                          text: `${sel ? '▸ ' : '  '}${a.id} (${a.emailAddress || '?'}) ${a.allowSend ? '[send]' : '[draft-only]'}`,
                          fg: sel ? '#7aa2f7' : '#c0caf5',
                          bg: sel ? '#24283b' : undefined,
                          bold: sel,
                          onClick: () => {
                            state.accountIndex = idx
                            host.redraw()
                          },
                        }
                      })
                    : [
                        {
                          type: 'text',
                          text: '  (no accounts configured — press [n] or [Enter] to add, [c] for $EDITOR)',
                          fg: '#e0af68',
                          onClick: () => openAccountForm(null),
                        },
                      ]),
                  {
                    type: 'text',
                    text: isProfile
                      ? 'Quarantined Messages:'
                      : 'Recent Messages:',
                    fg: '#e0af68',
                    bold: true,
                    margin: [0, 1, 0, 0],
                  },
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
      if (state.form && stroke === 'escape') {
        state.form = null
        host.exitEditMode?.()
        return true
      }
      if (stroke === 'n') {
        openAccountForm(null)
        return true
      }
      if (stroke === 'e' || stroke === 'enter' || stroke === 'space') {
        const acct =
          state.accounts[state.accountIndex] || state.accounts[0] || null
        openAccountForm(acct)
        return true
      }
      if (stroke === 'd') {
        removeSelectedAccount()
        return true
      }
      if (stroke === 'c') {
        const cfgPath = getConfigPath()
        if (!fs.existsSync(cfgPath)) writeRawYaml({ accounts: [] })
        host.openInEditor?.(cfgPath)
        loadData()
        return true
      }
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
      if (stroke === 'tab' && state.accounts.length) {
        state.accountIndex = (state.accountIndex + 1) % state.accounts.length
        return true
      }
      return false
    },

    actions: [
      {
        id: 'email.account.add',
        title: 'Email: Add Account',
        keyContext: 'plugin:email',
        defaultKey: 'n',
        run: () => openAccountForm(null),
      },
      {
        id: 'email.account.edit',
        title: 'Email: Edit Selected Account',
        keyContext: 'plugin:email',
        defaultKey: 'e',
        run: () => openAccountForm(state.accounts[state.accountIndex] || null),
      },
      {
        id: 'email.account.configEditor',
        title: 'Email: Open config.yaml in $EDITOR',
        keyContext: 'plugin:email',
        defaultKey: 'c',
        run: () => {
          const cfgPath = getConfigPath()
          if (!fs.existsSync(cfgPath)) writeRawYaml({ accounts: [] })
          host.openInEditor?.(cfgPath)
          loadData()
        },
      },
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
