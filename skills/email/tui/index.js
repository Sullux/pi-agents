const fs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const { loadEmailConfig } = require('../lib/config')
const { EmailStore } = require('../lib/store')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1" y="3" width="14" height="10" rx="1.5" fill="none" stroke="#bb9af7" stroke-width="1.5"/><path d="M1.5 4l6.5 5 6.5-5" fill="none" stroke="#bb9af7" stroke-width="1.5"/></svg>'

const FORM_FIELDS = [
  { key: 'id', label: 'Account ID', kind: 'text', placeholder: 'e.g. work' },
  {
    key: 'emailAddress',
    label: 'Email',
    kind: 'text',
    placeholder: 'alice@example.com',
  },
  { key: 'agent', label: 'Agent', kind: 'cycleAgent' },
  { key: 'allowSend', label: 'Allow Send', kind: 'bool' },
  {
    key: 'imapHost',
    label: 'IMAP Host',
    kind: 'text',
    placeholder: 'imap.gmail.com',
  },
  { key: 'imapPort', label: 'IMAP Port', kind: 'text', placeholder: '993' },
  {
    key: 'imapUser',
    label: 'IMAP User',
    kind: 'text',
    placeholder: '(same as Email)',
  },
  {
    key: 'imapPass',
    label: 'IMAP Pass',
    kind: 'password',
    placeholder: 'app password',
  },
  {
    key: 'smtpHost',
    label: 'SMTP Host',
    kind: 'text',
    placeholder: 'smtp.gmail.com',
  },
  { key: 'smtpPort', label: 'SMTP Port', kind: 'text', placeholder: '465' },
  {
    key: 'smtpUser',
    label: 'SMTP User',
    kind: 'text',
    placeholder: '(same as Email)',
  },
  {
    key: 'smtpPass',
    label: 'SMTP Pass',
    kind: 'password',
    placeholder: 'app password',
  },
]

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
    try {
      const cfgPath = getConfigPath()
      const cfg = loadEmailConfig({
        configPath: fs.existsSync(cfgPath) ? cfgPath : null,
      })
      state.accounts = cfg.loadedFrom ? cfg.accounts || [] : []
      const store = EmailStore({
        dbPath: path.join(path.dirname(cfgPath), 'email.db'),
      })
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

  const getAgentChoices = () => [
    '(shared)',
    ...(host.listAgents?.() || []).map((a) => a.slug),
  ]

  const syncFormFocus = () => {
    if (!state.form) return
    const f = FORM_FIELDS[state.form.fieldIdx]
    const inputId =
      f.kind === 'text' || f.kind === 'password'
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
    const id = String(form.id || '').trim()
    const emailAddress = String(form.emailAddress || '').trim()
    if (!id || !emailAddress) {
      form.error = 'Account ID and Email are required.'
      host.redraw()
      return
    }
    const raw = readRawYaml()
    const list = Array.isArray(raw.accounts) ? [...raw.accounts] : []
    const nextAcct = {
      id,
      emailAddress,
      ...(form.agent && form.agent !== '(shared)' ? { agent: form.agent } : {}),
      allowSend: Boolean(form.allowSend),
      imap: {
        host: String(form.imapHost || '').trim(),
        port: Number(form.imapPort) || 993,
        username: String(form.imapUser || '').trim() || emailAddress,
        password: String(form.imapPass || ''),
      },
      smtp: {
        host: String(form.smtpHost || '').trim(),
        port: Number(form.smtpPort) || 465,
        username: String(form.smtpUser || '').trim() || emailAddress,
        password: String(form.smtpPass || ''),
      },
    }
    const existingIdx = form.isNew
      ? -1
      : list.findIndex((a) => (a.id || a.emailAddress) === form.origId)
    if (existingIdx >= 0) list[existingIdx] = nextAcct
    else list.push(nextAcct)
    writeRawYaml({ ...raw, accounts: list })
    state.form = null
    host.exitEditMode?.()
    loadData()
    host.notify(`Saved email account '${id}'`, 'ok')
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
    if (f.kind === 'cycleAgent') {
      const choices = getAgentChoices()
      const idx = Math.max(0, choices.indexOf(form.agent || '(shared)'))
      if (stroke === 'right' || stroke === 'space' || stroke === 'l') {
        form.agent = choices[(idx + 1) % choices.length]
        return true
      }
      if (stroke === 'left' || stroke === 'h') {
        form.agent = choices[(idx - 1 + choices.length) % choices.length]
        return true
      }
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

  const openAccountForm = (acct = null, scope = null) => {
    const isNew = !acct
    state.form = {
      isNew,
      origId: acct?.id || null,
      fieldIdx: 0,
      id: acct?.id || '',
      emailAddress: acct?.emailAddress || '',
      agent: acct?.agent || scope?.agent?.slug || '(shared)',
      allowSend: Boolean(acct?.allowSend),
      imapHost: acct?.imap?.host || '',
      imapPort: String(acct?.imap?.port || 993),
      imapUser: acct?.imap?.username || '',
      imapPass: acct?.imap?.password || '',
      smtpHost: acct?.smtp?.host || '',
      smtpPort: String(acct?.smtp?.port || 465),
      smtpUser: acct?.smtp?.username || '',
      smtpPass: acct?.smtp?.password || '',
      error: null,
    }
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
        const form = state.form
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
                  text: ` ${form.isNew ? 'Add Email Account' : `Edit Account: ${form.origId}`}`,
                  fg: '#bb9af7',
                  bold: true,
                  width: 'fill',
                },
                {
                  type: 'text',
                  text: '[Tab/↑/↓:field] [←/→/Space:toggle] [Enter:save] [Esc:cancel] ',
                  fg: '#565f89',
                },
              ],
            },
            {
              type: 'scroll',
              id: 'emailFormScroll',
              height: 'fill',
              inner: [
                {
                  type: 'layout',
                  direction: 'vertical',
                  padding: [1, 1, 1, 1],
                  inner: [
                    ...FORM_FIELDS.map((f, idx) => {
                      const active = idx === form.fieldIdx
                      const val = form[f.key]
                      if (
                        active &&
                        (f.kind === 'text' || f.kind === 'password')
                      ) {
                        return {
                          type: 'layout',
                          direction: 'horizontal',
                          height: 1,
                          bg: '#24283b',
                          inner: [
                            {
                              type: 'text',
                              text: `▸ ${f.label.padEnd(13)} `,
                              fg: '#9ece6a',
                              bold: true,
                            },
                            {
                              type: 'input',
                              id: `emailForm_${f.key}`,
                              width: 'fill',
                              caret: { mode: 'invert' },
                              ...(f.kind === 'password' ? { mask: '*' } : {}),
                              value: String(val || ''),
                              placeholder: f.placeholder || '',
                              placeholderStyle: { fg: '#565f89', italic: true },
                              fg: '#c0caf5',
                              bg: '#16161e',
                              onChange: (_ctx, { value }) => {
                                form[f.key] = value
                                form.error = null
                              },
                              onSubmit: () => saveForm(),
                            },
                          ],
                        }
                      }
                      const display =
                        f.kind === 'password'
                          ? val
                            ? '•'.repeat(Math.min(12, String(val).length))
                            : '(unset)'
                          : f.kind === 'bool'
                            ? `< ${val ? 'yes' : 'no'} >`
                            : f.kind === 'cycleAgent'
                              ? `< ${val || '(shared)'} >`
                              : String(val || '(unset)')
                      return {
                        type: 'layout',
                        direction: 'horizontal',
                        height: 1,
                        bg: active ? '#24283b' : undefined,
                        onClick: () => {
                          form.fieldIdx = idx
                          syncFormFocus()
                        },
                        inner: [
                          {
                            type: 'text',
                            text: `${active ? '▸ ' : '  '}${f.label.padEnd(13)} `,
                            fg: active ? '#7aa2f7' : '#c0caf5',
                            bold: active,
                          },
                          {
                            type: 'text',
                            text: display,
                            fg:
                              f.kind === 'cycleAgent' || f.kind === 'bool'
                                ? '#7dcfff'
                                : val
                                  ? '#c0caf5'
                                  : '#565f89',
                            width: 'fill',
                          },
                        ],
                      }
                    }),
                    { type: 'text', text: '', height: 1 },
                    {
                      type: 'layout',
                      direction: 'horizontal',
                      height: 1,
                      inner: [
                        {
                          type: 'text',
                          text: '  [Enter: Save Account] ',
                          fg: '#9ece6a',
                          bold: true,
                          onClick: () => saveForm(),
                        },
                        {
                          type: 'text',
                          text: '  [Esc: Cancel]',
                          fg: '#565f89',
                          onClick: () => {
                            state.form = null
                            host.exitEditMode?.()
                          },
                        },
                        ...(form.error
                          ? [
                              {
                                type: 'text',
                                text: `   ${form.error}`,
                                fg: '#f7768e',
                              },
                            ]
                          : []),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }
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
                          text: `${sel ? '▸ ' : '  '}${a.id} (${a.emailAddress || '?'}) -> agent:${a.agent || 'shared'}${a.allowSend ? ' [send]' : ' [draft-only]'}`,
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
                          text: '  (no accounts configured — press [n] to add or [c] for $EDITOR)',
                          fg: '#e0af68',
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
      if (stroke === 'n') {
        openAccountForm(null, scope)
        return true
      }
      if (stroke === 'e') {
        const acct =
          state.accounts[state.accountIndex] || state.accounts[0] || null
        openAccountForm(acct, scope)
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
        run: () => openAccountForm(null, host.getScope()),
      },
      {
        id: 'email.account.edit',
        title: 'Email: Edit Selected Account',
        keyContext: 'plugin:email',
        defaultKey: 'e',
        run: () =>
          openAccountForm(
            state.accounts[state.accountIndex] || null,
            host.getScope(),
          ),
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
