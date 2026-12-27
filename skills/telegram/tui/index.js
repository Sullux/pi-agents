const fs = require('node:fs')
const path = require('node:path')
const {
  loadTelegramConfig,
  saveTelegramConfig,
  toSlug,
} = require('../lib/config')
const { TelegramStore } = require('../lib/store')
const {
  bridgeStatus,
  startBridgeBackground,
  stopBridge,
} = require('../lib/bridgeRunner')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#7aa2f7" d="M14.5 2.5L1.5 7.5l4 1.6 1.5 4.4 2.4-2.3 3.2 2.4z"/></svg>'

const TOPIC_MODES = ['lazy', 'always', 'off']

const FORM_FIELDS = [
  { key: 'id', label: 'Bot ID', kind: 'text', placeholder: 'e.g. alpha-bot' },
  { key: 'agent', label: 'Agent', kind: 'cycleAgent' },
  {
    key: 'token',
    label: 'Bot Token',
    kind: 'password',
    placeholder: '123456:ABC... (or use Token Env)',
  },
  {
    key: 'tokenEnv',
    label: 'Token Env',
    kind: 'text',
    placeholder: 'optional e.g. TELEGRAM_BOT_TOKEN',
  },
  {
    key: 'allowedUserIds',
    label: 'Allowed IDs',
    kind: 'text',
    placeholder: 'comma-separated Telegram user IDs',
  },
  { key: 'topicMode', label: 'Topic Mode', kind: 'cycleTopic' },
]

module.exports = (host) => {
  const state = {
    bots: [],
    topics: [],
    bridge: { running: false, pid: null },
    selectedIndex: 0,
    botIndex: 0,
    form: null,
  }

  const getConfigPath = () =>
    host.profileRoot
      ? path.join(host.profileRoot, '.page', 'telegram', 'config.yaml')
      : loadTelegramConfig().configPath

  const refresh = () => {
    try {
      const cfgPath = getConfigPath()
      const cfg = loadTelegramConfig({
        configPath: fs.existsSync(cfgPath) ? cfgPath : null,
      })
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

  const getAgentChoices = () => {
    const slugs = (host.listAgents?.() || []).map((a) => a.slug)
    return slugs.length ? slugs : ['default']
  }

  const syncFormFocus = () => {
    if (!state.form) return
    const f = FORM_FIELDS[state.form.fieldIdx]
    const inputId =
      f.kind === 'text' || f.kind === 'password'
        ? `tgForm_${f.key}`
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
    const id = toSlug(form.id || '') || String(form.id || '').trim()
    if (!id) {
      form.error = 'Bot ID is required.'
      host.redraw()
      return
    }
    const allowedUserIds = String(form.allowedUserIds || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0)

    const cfgPath = getConfigPath()
    const cfg = loadTelegramConfig({
      configPath: fs.existsSync(cfgPath) ? cfgPath : null,
    })
    const raw = cfg.raw && typeof cfg.raw === 'object' ? { ...cfg.raw } : {}
    const list = Array.isArray(raw.bots) ? [...raw.bots] : []

    const nextBot = {
      id,
      agent: form.agent || id,
      ...(String(form.token || '').trim()
        ? { token: String(form.token).trim() }
        : {}),
      ...(String(form.tokenEnv || '').trim()
        ? { tokenEnv: String(form.tokenEnv).trim() }
        : {}),
      allowedUserIds,
      topicMode: form.topicMode || 'lazy',
    }

    const idx = form.isNew ? -1 : list.findIndex((b) => b.id === form.origId)
    if (idx >= 0) list[idx] = nextBot
    else list.push(nextBot)

    saveTelegramConfig({ configPath: cfgPath, data: { ...raw, bots: list } })
    state.form = null
    host.exitEditMode?.()
    refresh()
    host.notify(`Saved Telegram bot '${id}'`, 'ok')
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
      const idx = Math.max(0, choices.indexOf(form.agent))
      if (stroke === 'right' || stroke === 'space' || stroke === 'l') {
        form.agent = choices[(idx + 1) % choices.length]
        return true
      }
      if (stroke === 'left' || stroke === 'h') {
        form.agent = choices[(idx - 1 + choices.length) % choices.length]
        return true
      }
    }
    if (f.kind === 'cycleTopic') {
      const idx = Math.max(0, TOPIC_MODES.indexOf(form.topicMode || 'lazy'))
      if (stroke === 'right' || stroke === 'space' || stroke === 'l') {
        form.topicMode = TOPIC_MODES[(idx + 1) % TOPIC_MODES.length]
        return true
      }
      if (stroke === 'left' || stroke === 'h') {
        form.topicMode =
          TOPIC_MODES[(idx - 1 + TOPIC_MODES.length) % TOPIC_MODES.length]
        return true
      }
    }
    if (stroke === 'enter') {
      saveForm()
      return true
    }
    return false
  }

  const openBotForm = (bot = null, scope = null) => {
    const choices = getAgentChoices()
    state.form = {
      isNew: !bot,
      origId: bot?.id || null,
      fieldIdx: 0,
      id: bot?.id || (scope?.agent?.slug ? `${scope.agent.slug}-bot` : ''),
      agent: bot?.agent || scope?.agent?.slug || choices[0] || 'default',
      token: bot?.token || '',
      tokenEnv: bot?.tokenEnv || '',
      allowedUserIds: Array.isArray(bot?.allowedUserIds)
        ? bot.allowedUserIds.join(', ')
        : '',
      topicMode: bot?.topicMode || 'lazy',
      error: null,
    }
    syncFormFocus()
  }

  const removeSelectedBot = async () => {
    const bot = state.bots[state.botIndex]
    if (!bot) {
      host.notify('No bot selected to remove', 'warn')
      return
    }
    const ok = await host.confirm(
      `Remove Telegram bot '${bot.id}' from config.yaml?`,
    )
    if (!ok) return
    const cfgPath = getConfigPath()
    const cfg = loadTelegramConfig({
      configPath: fs.existsSync(cfgPath) ? cfgPath : null,
    })
    const raw = cfg.raw && typeof cfg.raw === 'object' ? { ...cfg.raw } : {}
    const list = (Array.isArray(raw.bots) ? raw.bots : []).filter(
      (b) => b.id !== bot.id,
    )
    saveTelegramConfig({ configPath: cfgPath, data: { ...raw, bots: list } })
    state.botIndex = Math.max(0, state.botIndex - 1)
    refresh()
    host.notify(`Removed Telegram bot '${bot.id}'`, 'warn')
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
      state.botIndex = 0
      state.form = null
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
                  text: `   [g t] ${topics.length} topics • [n] new bot`,
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      const topics = scopedTopics(scope)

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
                  text: ` ${form.isNew ? 'Add Telegram Bot' : `Edit Bot: ${form.origId}`}`,
                  fg: '#7aa2f7',
                  bold: true,
                  width: 'fill',
                },
                {
                  type: 'text',
                  text: '[Tab/↑/↓:field] [←/→/Space:cycle] [Enter:save] [Esc:cancel] ',
                  fg: '#565f89',
                },
              ],
            },
            {
              type: 'scroll',
              id: 'tgFormScroll',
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
                              id: `tgForm_${f.key}`,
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
                          : f.kind === 'cycleAgent' || f.kind === 'cycleTopic'
                            ? `< ${val || '?'} >`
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
                              f.kind === 'cycleAgent' || f.kind === 'cycleTopic'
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
                          text: '  [Enter: Save Bot] ',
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
                text: ` Telegram Bridge (${state.bridge.running ? `pid=${state.bridge.pid}` : 'stopped'}) — ${topics.length} topics`,
                fg: '#7aa2f7',
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[n:new] [e:edit] [d:del] [c:$EDITOR] [s:start/stop] ',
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
                    ? state.bots.map((b, idx) => {
                        const sel = idx === state.botIndex
                        return {
                          type: 'text',
                          text: `${sel ? '▸ ' : '  '}${b.id} (${b.username ? `@${b.username}` : 'unsynced'}) -> agent:${b.agent}  topics:${b.topicMode}`,
                          fg: sel ? '#7aa2f7' : '#c0caf5',
                          bg: sel ? '#24283b' : undefined,
                          bold: sel,
                          onClick: () => {
                            state.botIndex = idx
                            host.redraw()
                          },
                        }
                      })
                    : [
                        {
                          type: 'text',
                          text: '  (no bots configured — press [n] to add or [c] for $EDITOR)',
                          fg: '#e0af68',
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
      if (stroke === 'n') {
        openBotForm(null, scope)
        return true
      }
      if (stroke === 'e') {
        openBotForm(state.bots[state.botIndex] || state.bots[0] || null, scope)
        return true
      }
      if (stroke === 'd') {
        removeSelectedBot()
        return true
      }
      if (stroke === 'c') {
        const cfgPath = getConfigPath()
        if (!fs.existsSync(cfgPath)) {
          saveTelegramConfig({ configPath: cfgPath, data: { bots: [] } })
        }
        host.openInEditor?.(cfgPath)
        refresh()
        return true
      }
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
      if (stroke === 'tab' && state.bots.length) {
        state.botIndex = (state.botIndex + 1) % state.bots.length
        return true
      }
      return false
    },

    actions: [
      {
        id: 'telegram.bot.add',
        title: 'Telegram: Add Bot',
        keyContext: 'plugin:telegram',
        defaultKey: 'n',
        run: () => openBotForm(null, host.getScope()),
      },
      {
        id: 'telegram.bot.edit',
        title: 'Telegram: Edit Selected Bot',
        keyContext: 'plugin:telegram',
        defaultKey: 'e',
        run: () =>
          openBotForm(state.bots[state.botIndex] || null, host.getScope()),
      },
      {
        id: 'telegram.bot.configEditor',
        title: 'Telegram: Open config.yaml in $EDITOR',
        keyContext: 'plugin:telegram',
        defaultKey: 'c',
        run: () => {
          const cfgPath = getConfigPath()
          if (!fs.existsSync(cfgPath)) {
            saveTelegramConfig({ configPath: cfgPath, data: { bots: [] } })
          }
          host.openInEditor?.(cfgPath)
          refresh()
        },
      },
      {
        id: 'telegram.bridge.toggle',
        title: 'Telegram: Start / Stop Bridge',
        keyContext: 'plugin:telegram',
        defaultKey: 's',
        run: async () => {
          const cfgPath = getConfigPath()
          const cfg = loadTelegramConfig({
            configPath: fs.existsSync(cfgPath) ? cfgPath : null,
          })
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
