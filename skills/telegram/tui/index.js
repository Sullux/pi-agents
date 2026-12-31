const fs = require('node:fs')
const path = require('node:path')
const { loadTelegramConfig, saveTelegramConfig } = require('../lib/config')
const { TelegramStore } = require('../lib/store')
const {
  bridgeStatus,
  startBridgeBackground,
  stopBridge,
} = require('../lib/bridgeRunner')
const {
  createEventsClient,
  ensureTelegramDaemonReady,
  resolveEventsEndpoint,
} = require('../lib/eventsBridge')
const {
  TOPIC_MODES,
  GUIDED_FIELDS,
  FORM_FIELDS,
  SETUP_FIELDS,
  createGuidedAddForm,
  renderGuidedAddForm,
  renderWaitingManaged,
  createBotForm,
  buildBotPayload,
  renderBotForm,
  createSetupForm,
  buildSetupPayload,
  renderSetupForm,
} = require('./form')
const {
  buildNewBotDeepLink,
  formatManagedBotUsername,
  generatePairingCode,
  persistManagedBot,
  persistPairedUserId,
  pollForPairingCode,
  recordPendingManagedBot,
  sendManagedBotPromptButton,
  telegramJsonCall,
  validateTelegramBotUsername,
} = require('../lib/onboarding')
const { buildChecklistItems, renderTelegramMain } = require('./view')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#7aa2f7" d="M14.5 2.5L1.5 7.5l4 1.6 1.5 4.4 2.4-2.3 3.2 2.4z"/></svg>'

module.exports = (host) => {
  const state = {
    bots: [],
    rawBots: [],
    managerBot: null,
    supergroupChatId: null,
    defaultAllowedUserIds: [],
    topics: [],
    bridge: { running: false, pid: null },
    daemonRunning: false,
    navIndex: 0,
    guidedForm: null,
    waitingManaged: null,
    form: null,
    setupForm: null,
    pairing: null,
    mintLink: null,
  }
  let managedSub = null

  const closeManagedSub = () => {
    try {
      managedSub?.close?.()
    } catch {}
    managedSub = null
  }

  const getConfigPath = () =>
    host.profileRoot
      ? path.join(host.profileRoot, '.page', 'telegram', 'config.yaml')
      : loadTelegramConfig().configPath

  const readRawCfg = () => {
    const cfgPath = getConfigPath()
    if (!fs.existsSync(cfgPath)) {
      return {
        cfgPath,
        cfg: {
          bots: [],
          raw: { bots: [] },
          bridgePidPath: path.join(path.dirname(cfgPath), 'bridge.pid'),
          bridgeLogPath: path.join(path.dirname(cfgPath), 'bridge.log'),
        },
      }
    }
    return {
      cfgPath,
      cfg: loadTelegramConfig({ configPath: cfgPath }),
    }
  }

  const refresh = () => {
    try {
      const { cfg } = readRawCfg()
      state.rawBots = Array.isArray(cfg.raw?.bots) ? cfg.raw.bots : []
      state.bots = (cfg.bots || [])
        .filter((b) => b.role !== 'manager' && Boolean(b.agent))
        .map((b) => ({ ...b }))
      state.managerBot = cfg.managerBot || null
      state.supergroupChatId = cfg.supergroupChatId ?? null
      state.defaultAllowedUserIds = Array.isArray(cfg.defaultAllowedUserIds)
        ? cfg.defaultAllowedUserIds
        : []
      state.bridge = bridgeStatus({ config: cfg })
      const evSock = host.profileRoot
        ? path.join(host.profileRoot, '.page', 'events', 'events.sock')
        : null
      state.daemonRunning = Boolean(evSock && fs.existsSync(evSock))
    } catch {
      state.bots = []
      state.rawBots = []
      state.bridge = { running: false, pid: null }
      state.daemonRunning = false
    }

    try {
      const dbPath = host.profileRoot
        ? path.join(host.profileRoot, '.page', 'events', 'events.db')
        : null
      const store = TelegramStore({ dbPath })
      const synced = store.listBots()
      state.bots = state.bots.map((b) => {
        const row = synced.find((r) => r.bot_id === b.id)
        return {
          ...b,
          username: row?.username || b.username || null,
          topicsEnabled: Boolean(row?.has_topics_enabled),
        }
      })
      state.topics = store.listTopics()
    } catch {
      state.topics = []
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

  const getSelectedBot = (topics = []) => {
    const items = buildChecklistItems({ state, topics })
    const item = items[state.navIndex]
    if (item?.kind === 'agent') return item.bot
    return state.bots[0] || null
  }

  const openSetupForm = (fieldIdx = 0) => {
    const { cfg } = readRawCfg()
    state.setupForm = createSetupForm({ raw: cfg.raw, fieldIdx })
    syncSetupFocus()
  }

  const syncSetupFocus = () => {
    if (!state.setupForm) return
    const f = SETUP_FIELDS[state.setupForm.fieldIdx]
    host.enterEditMode?.(`tgSetup_${f.key}`, {
      onCancel: () => {
        state.setupForm = null
      },
      onKey: handleSetupKey,
    })
  }

  const saveSetupForm = async () => {
    const sf = state.setupForm
    if (!sf) return
    const { cfgPath, cfg } = readRawCfg()
    const res = buildSetupPayload(sf, cfg.raw || {})
    if (res.error) {
      sf.error = res.error
      host.redraw()
      return
    }
    const raw = res.raw
    if (
      raw.managerBot &&
      typeof raw.managerBot.token === 'string' &&
      raw.managerBot.token &&
      !raw.managerBot.username
    ) {
      try {
        const me = await telegramJsonCall({
          token: raw.managerBot.token,
          method: 'getMe',
        })
        if (me?.username) raw.managerBot.username = me.username
      } catch {}
    }
    saveTelegramConfig({ configPath: cfgPath, data: raw })
    state.setupForm = null
    host.exitEditMode?.()
    refresh()
    host.notify('Saved Telegram setup', 'ok')
    host.redraw()
  }

  const handleSetupKey = (stroke) => {
    const sf = state.setupForm
    if (!sf) return false
    const f = SETUP_FIELDS[sf.fieldIdx]
    if (stroke === 'tab' || stroke === 'down') {
      sf.fieldIdx = (sf.fieldIdx + 1) % SETUP_FIELDS.length
      syncSetupFocus()
      return true
    }
    if (stroke === 'shift+tab' || stroke === 'up') {
      sf.fieldIdx =
        (sf.fieldIdx - 1 + SETUP_FIELDS.length) % SETUP_FIELDS.length
      syncSetupFocus()
      return true
    }
    if (stroke === 'ctrl+e' && f.allowEnv) {
      const st = sf[f.key]
      st.mode = st.mode === 'env' ? 'text' : 'env'
      sf.error = null
      return true
    }
    if (stroke === 'enter') {
      saveSetupForm()
      return true
    }
    return false
  }

  const startPairing = async () => {
    if (state.pairing) {
      state.pairing = null
      host.notify('Cancelled pairing', 'info')
      host.redraw()
      return
    }
    const bot = state.managerBot || state.bots[0] || null
    if (!bot?.token) {
      host.notify(
        'Configure a Manager Account [o] or enable an agent [n] with a token first',
        'warn',
      )
      return
    }
    if (state.bridge.running) {
      host.notify(
        'Stop the Telegram bridge [s] before running interactive pairing',
        'warn',
      )
      return
    }

    let botUsername = bot.username || bot.id
    try {
      const me = await telegramJsonCall({ token: bot.token, method: 'getMe' })
      if (me?.username) botUsername = me.username
    } catch (err) {
      host.notify(
        `Bot '${bot.id}' failed getMe (${err.message}) — check token`,
        'error',
      )
      return
    }

    const code = generatePairingCode()
    state.pairing = { code, botId: bot.id, botUsername }
    host.redraw()

    pollForPairingCode({ token: bot.token, code, timeoutMs: 60000 })
      .then((hit) => {
        if (!state.pairing || state.pairing.code !== code) return
        if (!hit) {
          state.pairing = null
          host.notify('Pairing timed out', 'warn')
          host.redraw()
          return
        }
        const { cfgPath } = readRawCfg()
        persistPairedUserId({
          configPath: cfgPath,
          userId: hit.userId,
          botId: bot.id,
        })
        state.pairing = null
        refresh()
        host.notify(
          `Paired ${hit.username ? `@${hit.username}` : hit.userId}`,
          'ok',
        )
        host.redraw()
      })
      .catch((err) => {
        state.pairing = null
        host.notify(`Pairing failed: ${err.message}`, 'error')
        host.redraw()
      })
  }

  const reloadTelegramServices = async ({ cfgPath, cfg } = {}) => {
    const eventsDir = host.profileRoot
      ? path.join(host.profileRoot, '.page', 'events')
      : null
    const conn = resolveEventsEndpoint({ eventsDir })
    await ensureTelegramDaemonReady({
      conn,
      telegramConfigPath: cfgPath,
      forceRestart: true,
      noAutostart: true,
    }).catch(() => {})
    if (bridgeStatus({ config: cfg }).running) {
      const freshCfg = loadTelegramConfig({ configPath: cfgPath })
      await stopBridge({ config: freshCfg }).catch(() => {})
      await startBridgeBackground({
        config: freshCfg,
        scriptPath: path.resolve(__dirname, '../scripts/telegram.js'),
      }).catch(() => {})
    }
  }

  const hasManagerReady = () =>
    Boolean(
      state.managerBot?.token &&
      (state.defaultAllowedUserIds.length > 0 ||
        state.managerBot?.allowedUserIds?.length > 0),
    )

  const syncGuidedFocus = () => {
    if (!state.guidedForm) return
    const f = GUIDED_FIELDS[state.guidedForm.fieldIdx]
    const inputId = f.kind === 'text' ? `tgGuided_${f.key}` : 'mainPane'
    host.enterEditMode?.(inputId, {
      onCancel: () => {
        state.guidedForm = null
      },
      onKey: handleGuidedKey,
    })
  }

  const switchToManualFromGuided = (scope = null) => {
    const gf = state.guidedForm || state.waitingManaged
    closeManagedSub()
    state.guidedForm = null
    state.waitingManaged = null
    openBotForm(
      null,
      gf?.agent ? { ...(scope || {}), agent: { slug: gf.agent } } : scope,
    )
  }

  const submitGuidedAdd = async () => {
    const gf = state.guidedForm
    if (!gf) return
    const check = validateTelegramBotUsername(gf.username?.value)
    if (!check.ok) {
      gf.error = check.error
      host.redraw()
      return
    }
    const mgr = { ...state.managerBot }
    const chatId =
      state.defaultAllowedUserIds[0] || mgr?.allowedUserIds?.[0] || null
    if (!mgr?.token || !chatId) {
      gf.error = 'Configure Manager Account and pair your Telegram ID first.'
      host.redraw()
      return
    }
    if (!mgr.username) {
      try {
        const me = await telegramJsonCall({ token: mgr.token, method: 'getMe' })
        if (me?.username) mgr.username = me.username
      } catch {}
    }

    const agentSlug = gf.agent || getAgentChoices()[0] || 'agent'
    const agentInfo = (host.listAgents?.() || []).find(
      (a) => a.slug === agentSlug,
    )
    const suggestedName = String(agentInfo?.name || agentSlug).slice(0, 64)
    const suggestedUsername = check.username
    const { cfgPath, cfg } = readRawCfg()
    const eventsDir = host.profileRoot
      ? path.join(host.profileRoot, '.page', 'events')
      : null
    const conn = resolveEventsEndpoint({ eventsDir })

    gf.error = null
    host.notify(`Sending Telegram prompt for @${suggestedUsername}...`, 'info')
    host.redraw()

    try {
      recordPendingManagedBot({
        configPath: cfgPath,
        agent: agentSlug,
        botId: agentSlug,
        suggestedUsername,
      })
      await ensureTelegramDaemonReady({
        conn,
        telegramConfigPath: cfgPath,
      })
      if (!bridgeStatus({ config: cfg }).running) {
        await startBridgeBackground({
          config: cfg,
          scriptPath: path.resolve(__dirname, '../scripts/telegram.js'),
        }).catch(() => {})
      }
      await sendManagedBotPromptButton({
        token: mgr.token,
        chatId,
        suggestedUsername,
        suggestedName,
      })
    } catch (err) {
      gf.error = err.message || 'Failed to send Telegram prompt'
      host.redraw()
      return
    }

    const deepLink = buildNewBotDeepLink({
      managerUsername: mgr.username,
      suggestedUsername,
      suggestedName,
    })

    state.guidedForm = null
    host.exitEditMode?.()
    state.waitingManaged = {
      agent: agentSlug,
      username: suggestedUsername,
      managerUsername: mgr.username,
      deepLink,
      error: null,
    }
    state.mintLink = { agent: agentSlug, suggestedUsername, deepLink }

    closeManagedSub()
    const eventsClient = createEventsClient(conn)
    const sinceTs = Date.now() - 10000
    const handleManagedEvt = async (evt) => {
      const p = evt?.payload || {}
      if (p.error && !p.token) {
        if (state.waitingManaged) {
          state.waitingManaged.error = p.error
          host.redraw()
        }
        return
      }
      if (!p.token) return
      closeManagedSub()
      const finalUser = p.username || suggestedUsername
      try {
        persistManagedBot({
          configPath: cfgPath,
          botId: agentSlug,
          agent: agentSlug,
          username: finalUser,
          token: p.token,
        })
        await reloadTelegramServices({ cfgPath, cfg })
        state.waitingManaged = null
        state.mintLink = null
        refresh()
        host.notify(`Telegram enabled for '${agentSlug}' (@${finalUser})`, 'ok')
      } catch (err) {
        if (state.waitingManaged) {
          state.waitingManaged.error = err.message
        }
        host.notify(err.message || 'Failed to save Telegram handle', 'error')
      }
      host.redraw()
    }
    managedSub = eventsClient.subscribe({
      id: `tui-managed-${Date.now()}`,
      predicate: { '.type': 'telegram.managed_bot.updated' },
      from: sinceTs,
      onEvent: handleManagedEvt,
      onError: () => {},
    })

    host.notify(
      `Confirm @${suggestedUsername} in Telegram to finish setup`,
      'info',
    )
    host.redraw()
  }

  const handleGuidedKey = (stroke) => {
    const gf = state.guidedForm
    if (!gf) return false
    const f = GUIDED_FIELDS[gf.fieldIdx]
    if (stroke === 'tab' || stroke === 'down') {
      gf.fieldIdx = (gf.fieldIdx + 1) % GUIDED_FIELDS.length
      syncGuidedFocus()
      return true
    }
    if (stroke === 'shift+tab' || stroke === 'up') {
      gf.fieldIdx =
        (gf.fieldIdx - 1 + GUIDED_FIELDS.length) % GUIDED_FIELDS.length
      syncGuidedFocus()
      return true
    }
    if (stroke === 'ctrl+t') {
      switchToManualFromGuided(host.getScope?.())
      return true
    }
    if (f.kind === 'cycleAgent') {
      const choices = getAgentChoices()
      const idx = Math.max(0, choices.indexOf(gf.agent))
      if (stroke === 'right' || stroke === 'space' || stroke === 'l') {
        gf.agent = choices[(idx + 1) % choices.length]
        if (!gf.usernameEdited) {
          gf.username.value = formatManagedBotUsername({ agent: gf.agent })
        }
        gf.error = null
        return true
      }
      if (stroke === 'left' || stroke === 'h') {
        gf.agent = choices[(idx - 1 + choices.length) % choices.length]
        if (!gf.usernameEdited) {
          gf.username.value = formatManagedBotUsername({ agent: gf.agent })
        }
        gf.error = null
        return true
      }
    }
    if (stroke === 'enter') {
      submitGuidedAdd()
      return true
    }
    return false
  }

  const openAddAgent = (scope = null) => {
    if (hasManagerReady()) {
      state.guidedForm = createGuidedAddForm({
        scope,
        agentChoices: getAgentChoices(),
      })
      syncGuidedFocus()
      return
    }
    openBotForm(null, scope)
  }

  const mintViaManager = async (agentSlug) => {
    const mgr = state.managerBot
    if (!mgr?.token || !mgr?.username) {
      host.notify('Configure Manager Account in [o] Setup first', 'warn')
      return
    }
    openAddAgent(
      agentSlug
        ? { level: 'agent', agent: { slug: agentSlug } }
        : host.getScope?.(),
    )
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
    const res = buildBotPayload(form)
    if (res.error) {
      form.error = res.error
      host.redraw()
      return
    }
    const { cfgPath, cfg } = readRawCfg()
    const raw = cfg.raw && typeof cfg.raw === 'object' ? { ...cfg.raw } : {}
    const list = Array.isArray(raw.bots) ? [...raw.bots] : []
    const idx = form.isNew ? -1 : list.findIndex((b) => b.id === form.origId)
    if (idx >= 0) list[idx] = res.bot
    else list.push(res.bot)

    saveTelegramConfig({ configPath: cfgPath, data: { ...raw, bots: list } })
    state.form = null
    host.exitEditMode?.()
    reloadTelegramServices({ cfgPath, cfg }).then(() => {
      refresh()
      host.redraw()
    })
    refresh()
    host.notify(`Enabled Telegram for agent '${res.bot.agent}'`, 'ok')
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
    const rawBot = bot
      ? state.rawBots.find((b) => b.id === bot.id) || null
      : null
    state.form = createBotForm({
      bot,
      rawBot,
      scope,
      agentChoices: getAgentChoices(),
    })
    syncFormFocus()
  }

  const removeBot = async (targetBot) => {
    const bot = targetBot || getSelectedBot([])
    if (!bot) {
      host.notify('No configured agent selected to remove', 'warn')
      return
    }
    const ok = await host.confirm(
      `Remove Telegram access for '${bot.agent || bot.id}' from config.yaml?`,
    )
    if (!ok) return
    const { cfgPath, cfg } = readRawCfg()
    const raw = cfg.raw && typeof cfg.raw === 'object' ? { ...cfg.raw } : {}
    const list = (Array.isArray(raw.bots) ? raw.bots : []).filter(
      (b) => b.id !== bot.id,
    )
    saveTelegramConfig({ configPath: cfgPath, data: { ...raw, bots: list } })
    state.navIndex = Math.max(0, state.navIndex - 1)
    reloadTelegramServices({ cfgPath, cfg }).then(() => {
      refresh()
      host.redraw()
    })
    refresh()
    host.notify(`Removed Telegram access for '${bot.agent || bot.id}'`, 'warn')
  }

  const toggleBridge = async () => {
    const { cfg } = readRawCfg()
    const st = bridgeStatus({ config: cfg })
    host.notify(
      st.running
        ? 'Stopping Telegram bridge...'
        : 'Starting Telegram bridge...',
      'info',
    )
    host.redraw()
    try {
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
    } catch (err) {
      host.notify(err.message || 'Telegram bridge action failed', 'error')
    } finally {
      refresh()
      host.redraw()
    }
  }

  const openEditor = () => {
    const cfgPath = getConfigPath()
    if (!fs.existsSync(cfgPath)) {
      saveTelegramConfig({ configPath: cfgPath, data: { bots: [] } })
    }
    host.openInEditor?.(cfgPath)
    refresh()
  }

  const activateItem = async (item, scope) => {
    if (!item) return
    if (item.kind === 'manager') return openSetupForm(0)
    if (item.kind === 'pairing') return startPairing()
    if (item.kind === 'supergroup') return openSetupForm(2)
    if (item.kind === 'agentsHeader') return openAddAgent(scope)
    if (item.kind === 'agent') return openBotForm(item.bot, scope)
    if (item.kind === 'topic') {
      const t = item.topic
      if (!t?.agent || !t?.context) {
        host.notify('Topic is not bound to a page context', 'warn')
        return
      }
      await host.openContext({ agent: t.agent, context: t.context })
    }
  }

  return {
    id: 'telegram',
    name: 'Telegram',
    icon: { svg: SVG_ICON, text: '✈ ' },
    gotoKey: 't',
    scopes: ['profile', 'agent', 'context'],

    isRelevant: (scope) => {
      if (scope.level === 'profile') return true
      const slug = (scope.agent?.slug || '').toLowerCase()
      if (!slug) return false
      if (scope.level === 'context' && scope.context?.slug) {
        const ctxSlug = scope.context.slug.toLowerCase()
        return state.topics.some(
          (t) =>
            String(t.agent || '').toLowerCase() === slug &&
            String(t.context || '').toLowerCase() === ctxSlug,
        )
      }
      return (
        state.bots.some((b) => String(b.agent || '').toLowerCase() === slug) ||
        state.topics.some((t) => String(t.agent || '').toLowerCase() === slug)
      )
    },

    onMount: () => refresh(),
    onScopeChange: () => {
      closeManagedSub()
      state.navIndex = 0
      state.guidedForm = null
      state.waitingManaged = null
      state.form = null
      state.setupForm = null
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
                  text: `   bridge: ${state.bridge.running ? 'up' : 'stopped'} • ${state.bots.length} agents`,
                  fg: '#565f89',
                },
                {
                  type: 'text',
                  text: `   [g t] ${topics.length} topics • [n] add`,
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      const topics = scopedTopics(scope)
      if (state.setupForm) {
        return renderSetupForm({
          form: state.setupForm,
          onSelectField: (idx) => {
            state.setupForm.fieldIdx = idx
            syncSetupFocus()
          },
          onToggleMode: (f) => {
            const st = state.setupForm[f.key]
            st.mode = st.mode === 'env' ? 'text' : 'env'
            state.setupForm.error = null
            host.redraw()
          },
          onSave: saveSetupForm,
          onCancel: () => {
            state.setupForm = null
            host.exitEditMode?.()
          },
        })
      }
      if (state.waitingManaged) {
        return renderWaitingManaged({
          waiting: state.waitingManaged,
          onManualToken: () => switchToManualFromGuided(scope),
          onCancel: () => {
            closeManagedSub()
            state.waitingManaged = null
            host.redraw()
          },
        })
      }
      if (state.guidedForm) {
        return renderGuidedAddForm({
          form: state.guidedForm,
          onSelectField: (idx) => {
            state.guidedForm.fieldIdx = idx
            syncGuidedFocus()
          },
          onSubmit: submitGuidedAdd,
          onManualToken: () => switchToManualFromGuided(scope),
          onCancel: () => {
            state.guidedForm = null
            host.exitEditMode?.()
          },
        })
      }
      if (state.form) {
        return renderBotForm({
          form: state.form,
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

      const items = buildChecklistItems({ state, topics })
      const navIndex = Math.min(Math.max(0, state.navIndex), items.length - 1)
      return renderTelegramMain({
        state,
        topics,
        items,
        navIndex,
        onSelectNav: (idx) => {
          state.navIndex = idx
          host.redraw()
        },
        onActivateItem: (item) => activateItem(item, scope),
        onToggleBridge: () => toggleBridge(),
        onMint: () => openAddAgent(scope),
        onOpenEditor: () => openEditor(),
        onEditBot: (bot) => openBotForm(bot, scope),
        onDeleteBot: (bot) => removeBot(bot),
      })
    },

    onKey: (stroke, _ev, scope) => {
      if (
        (state.form || state.setupForm || state.guidedForm) &&
        stroke === 'escape'
      ) {
        state.form = null
        state.setupForm = null
        state.guidedForm = null
        host.exitEditMode?.()
        return true
      }
      if (state.waitingManaged) {
        if (stroke === 'escape') {
          closeManagedSub()
          state.waitingManaged = null
          host.notify('Cancelled Telegram setup', 'info')
          return true
        }
        if (stroke === 't' || stroke === 'ctrl+t') {
          switchToManualFromGuided(scope)
          return true
        }
        return false
      }
      if (state.pairing && stroke === 'escape') {
        state.pairing = null
        host.notify('Cancelled pairing', 'info')
        return true
      }
      if (stroke === 'o') {
        openSetupForm(0)
        return true
      }
      if (stroke === 'p') {
        startPairing()
        return true
      }
      if (stroke === 'w') {
        mintViaManager(scope?.agent?.slug)
        return true
      }
      if (stroke === 'n') {
        openAddAgent(scope)
        return true
      }
      const topics = scopedTopics(scope)
      const items = buildChecklistItems({ state, topics })
      if (stroke === 'e') {
        openBotForm(getSelectedBot(topics), scope)
        return true
      }
      if (stroke === 'd') {
        removeBot(getSelectedBot(topics))
        return true
      }
      if (stroke === 'c') {
        openEditor()
        return true
      }
      if (stroke === 'enter' || stroke === 'space') {
        const idx = Math.min(Math.max(0, state.navIndex), items.length - 1)
        activateItem(items[idx], scope)
        return true
      }
      if (stroke === 'j' || stroke === 'down') {
        state.navIndex = Math.min(items.length - 1, state.navIndex + 1)
        return true
      }
      if (stroke === 'k' || stroke === 'up') {
        state.navIndex = Math.max(0, state.navIndex - 1)
        return true
      }
      if (stroke === 'tab') {
        state.navIndex = (state.navIndex + 1) % items.length
        return true
      }
      return false
    },

    actions: [
      {
        id: 'telegram.setup.open',
        title: 'Telegram: Manager & Supergroup Setup',
        keyContext: 'plugin:telegram',
        defaultKey: 'o',
        run: () => openSetupForm(0),
      },
      {
        id: 'telegram.pair',
        title: 'Telegram: Pair Account',
        keyContext: 'plugin:telegram',
        defaultKey: 'p',
        run: () => startPairing(),
      },
      {
        id: 'telegram.mint',
        title: 'Telegram: Mint Agent Bot via Manager',
        keyContext: 'plugin:telegram',
        defaultKey: 'w',
        run: () => mintViaManager(host.getScope()?.agent?.slug),
      },
      {
        id: 'telegram.bot.add',
        title: 'Telegram: Add Agent to Telegram',
        keyContext: 'plugin:telegram',
        defaultKey: 'n',
        run: () => openAddAgent(host.getScope()),
      },
      {
        id: 'telegram.bot.edit',
        title: 'Telegram: Edit Selected Agent',
        keyContext: 'plugin:telegram',
        defaultKey: 'e',
        run: () =>
          openBotForm(
            getSelectedBot(scopedTopics(host.getScope())),
            host.getScope(),
          ),
      },
      {
        id: 'telegram.bot.configEditor',
        title: 'Telegram: Open config.yaml in $EDITOR',
        keyContext: 'plugin:telegram',
        defaultKey: 'c',
        run: () => openEditor(),
      },
      {
        id: 'telegram.bridge.toggle',
        title: 'Telegram: Start / Stop Bridge',
        keyContext: 'plugin:telegram',
        defaultKey: 's',
        run: () => toggleBridge(),
      },
    ],
  }
}
