const fs = require('node:fs')
const path = require('node:path')
const { loadEventsConfig } = require('../lib/config')
const { EventsClient } = require('../lib/client')
const {
  daemonStatus,
  startDaemonBackground,
  stopDaemon,
} = require('../lib/daemonManager')
const {
  getHookFilePath,
  loadHooks,
  removeHook,
  routerStatus,
  saveHookRule,
  startRouterBackground,
  stopRouter,
  ensureRouterIfHooks,
} = require('../lib/hooks')
const {
  getAgentInboxStatus,
  setAgentInboxEnabled,
} = require('../lib/agentInbox')
const {
  buildFlowGraph,
  describeHookTarget,
  discoverSkillManifests,
  listKnownEvents,
} = require('../lib/manifests')
const {
  AGENT_MODES,
  buildHookPayload,
  createRuleForm,
  getFormFields,
  getHandlerOptions,
  renderRuleForm,
} = require('./form')
const {
  buildRulesFromPreset,
  createPresetState,
  initPresetValues,
  listPresets,
  renderPresetPanel,
} = require('./presets')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#7dcfff" d="M9 1L3 9h4l-1 6 7-8H9z"/></svg>'

module.exports = (host) => {
  const resolveDir = () =>
    host.profileRoot ? path.join(host.profileRoot, '.page', 'events') : null

  const state = {
    view: 'workflows', // 'workflows' | 'stream'
    daemon: { running: false, pid: null },
    router: { running: false, pid: null },
    hooks: [],
    manifests: [],
    events: [],
    ruleIndex: 0,
    selectedIndex: 0,
    form: null,
    presetState: null,
    error: null,
    sub: null,
  }

  const getCfg = () => {
    const dir = resolveDir()
    return loadEventsConfig({ ...(dir ? { dirFlag: dir } : {}) })
  }

  const getAgentChoices = () => {
    const slugs = (host.listAgents?.() || []).map((a) => a.slug)
    return slugs.length ? slugs : ['assistant']
  }

  const loadLocal = () => {
    const cfg = getCfg()
    state.hooks = loadHooks(cfg.hooksPath, fs, { hooksDir: cfg.hooksDir })
    state.router = routerStatus({ config: cfg, fs })
    state.manifests = discoverSkillManifests({
      profileRoot: host.profileRoot || null,
      ...(host.homeDir ? { homeDir: host.homeDir } : {}),
      ...(host.repoRoot ? { repoRoot: host.repoRoot } : {}),
      fs,
    })
    if (state.ruleIndex >= state.hooks.length) {
      state.ruleIndex = Math.max(0, state.hooks.length - 1)
    }
  }

  const refresh = async () => {
    loadLocal()
    try {
      const cfg = getCfg()
      state.daemon = await daemonStatus({ config: cfg })
      if (!state.daemon.running) {
        state.events = []
        state.error = null
        return
      }
      const client = EventsClient({ endpoint: cfg.endpoint, token: cfg.token })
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
    return list
  }

  const visibleHooks = (scope) => {
    if (scope.level === 'profile') return state.hooks
    const slug = (scope.agent?.slug || '').toLowerCase()
    return state.hooks.filter((h) => {
      const target = String(h.params?.agent || h.agent || h.follow || '')
      return !target || target.toLowerCase() === slug
    })
  }

  const syncFormFocus = () => {
    if (!state.form) return
    const fields = getFormFields(state.form, state.manifests)
    const f = fields[state.form.fieldIdx] || fields[0]
    const isInput =
      f &&
      (f.kind === 'text' || f.kind === 'password' || f.kind === 'eventType')
    host.enterEditMode?.(isInput ? `evForm_${f.key}` : 'mainPane', {
      onCancel: () => {
        state.form = null
      },
      onKey: handleFormKey,
    })
  }

  const syncPresetFocus = () => {
    if (!state.presetState) return
    const presets = listPresets(state.manifests)
    const preset = presets[state.presetState.presetIdx]
    const inp = preset?.inputs?.[state.presetState.fieldIdx]
    const inputId =
      inp && inp.type !== 'agent' ? `evPreset_${inp.key}` : 'mainPane'
    host.enterEditMode?.(inputId, {
      onCancel: () => {
        state.presetState = null
      },
      onKey: handlePresetKey,
    })
  }

  const saveForm = () => {
    if (!state.form) return
    const res = buildHookPayload(state.form, state.manifests)
    if (res.error) {
      state.form.error = res.error
      host.redraw()
      return
    }
    const cfg = getCfg()
    saveHookRule({
      hooksPath: cfg.hooksPath,
      hooksDir: cfg.hooksDir,
      hook: res.hook,
      origId: state.form.origId,
      fs,
    })
    state.form = null
    host.exitEditMode?.()
    if (state.daemon.running && !state.router.running) {
      ensureRouterIfHooks({
        config: cfg,
        scriptPath: path.resolve(__dirname, '../scripts/events.js'),
        fs,
      })
    }
    loadLocal()
    host.notify(`Saved workflow rule '${res.hook.id}'`, 'ok')
  }

  const cycleEventType = (dir) => {
    if (!state.form) return
    const known = listKnownEvents(state.manifests, state.events)
    if (!known.length) return
    const cur = String(state.form.type.value || '').trim()
    const idx = known.findIndex((e) => e.type === cur)
    const nextIdx =
      idx < 0
        ? dir > 0
          ? 0
          : known.length - 1
        : (idx + dir + known.length) % known.length
    state.form.type.value = known[nextIdx].type
    state.form.error = null
    host.redraw()
  }

  const handleFormKey = (stroke) => {
    const form = state.form
    if (!form) return false
    const fields = getFormFields(form, state.manifests)
    const f = fields[form.fieldIdx] || fields[0]

    if (stroke === 'tab' || stroke === 'down') {
      form.fieldIdx = (form.fieldIdx + 1) % fields.length
      syncFormFocus()
      return true
    }
    if (stroke === 'shift+tab' || stroke === 'up') {
      form.fieldIdx = (form.fieldIdx - 1 + fields.length) % fields.length
      syncFormFocus()
      return true
    }
    if (stroke === 'ctrl+e' && f.allowEnv) {
      const st = f.paramKey ? form.params[f.paramKey] : form[f.key]
      st.mode = st.mode === 'env' ? 'text' : 'env'
      form.error = null
      return true
    }
    if (f.kind === 'eventType' && (stroke === 'left' || stroke === 'right')) {
      cycleEventType(stroke === 'right' ? 1 : -1)
      return true
    }
    if (
      f.kind === 'bool' &&
      ['left', 'right', 'space', 'h', 'l'].includes(stroke)
    ) {
      form.enabled = !form.enabled
      return true
    }
    if (
      f.kind === 'cycleHandler' &&
      ['left', 'right', 'space', 'h', 'l'].includes(stroke)
    ) {
      const opts = getHandlerOptions(state.manifests)
      const idx = Math.max(
        0,
        opts.findIndex((o) => o.id === form.handler),
      )
      const dir = stroke === 'left' || stroke === 'h' ? -1 : 1
      form.handler = opts[(idx + dir + opts.length) % opts.length].id
      return true
    }
    if (
      f.kind === 'cycleAgent' &&
      ['left', 'right', 'space', 'h', 'l'].includes(stroke)
    ) {
      const choices = getAgentChoices()
      const idx = Math.max(0, choices.indexOf(form.params[f.paramKey]))
      const dir = stroke === 'left' || stroke === 'h' ? -1 : 1
      form.params[f.paramKey] =
        choices[(idx + dir + choices.length) % choices.length]
      return true
    }
    if (
      f.kind === 'cycleMode' &&
      ['left', 'right', 'space', 'h', 'l'].includes(stroke)
    ) {
      const idx = Math.max(0, AGENT_MODES.indexOf(form.params.mode))
      const dir = stroke === 'left' || stroke === 'h' ? -1 : 1
      form.params.mode =
        AGENT_MODES[(idx + dir + AGENT_MODES.length) % AGENT_MODES.length]
      return true
    }
    if (
      f.kind === 'cycleOption' &&
      ['left', 'right', 'space', 'h', 'l'].includes(stroke)
    ) {
      const opts = f.options || []
      if (!opts.length) return true
      const idx = Math.max(0, opts.indexOf(form.params[f.paramKey]))
      const dir = stroke === 'left' || stroke === 'h' ? -1 : 1
      form.params[f.paramKey] = opts[(idx + dir + opts.length) % opts.length]
      return true
    }
    if (stroke === 'enter') {
      saveForm()
      return true
    }
    return false
  }

  const applyPreset = () => {
    const ps = state.presetState
    if (!ps) return
    const presets = listPresets(state.manifests)
    const preset = presets[ps.presetIdx]
    if (!preset) return
    const rules = buildRulesFromPreset(preset, ps.values)
    const cfg = getCfg()
    for (const hook of rules) {
      saveHookRule({
        hooksPath: cfg.hooksPath,
        hooksDir: cfg.hooksDir,
        hook,
        fs,
      })
    }
    state.presetState = null
    host.exitEditMode?.()
    if (state.daemon.running && !state.router.running) {
      ensureRouterIfHooks({
        config: cfg,
        scriptPath: path.resolve(__dirname, '../scripts/events.js'),
        fs,
      })
    }
    loadLocal()
    host.notify(`Stamped ${rules.length} workflow rules from preset`, 'ok')
  }

  const handlePresetKey = (stroke) => {
    const ps = state.presetState
    if (!ps) return false
    const presets = listPresets(state.manifests)
    const preset = presets[ps.presetIdx]
    const inputs = preset?.inputs || []
    const inp = inputs[ps.fieldIdx]

    if (stroke === 'tab' || stroke === 'down') {
      if (inputs.length) ps.fieldIdx = (ps.fieldIdx + 1) % inputs.length
      syncPresetFocus()
      return true
    }
    if (stroke === 'shift+tab' || stroke === 'up') {
      if (inputs.length) {
        ps.fieldIdx = (ps.fieldIdx - 1 + inputs.length) % inputs.length
      }
      syncPresetFocus()
      return true
    }
    if (
      inp?.type === 'agent' &&
      ['left', 'right', 'space', 'h', 'l'].includes(stroke)
    ) {
      const choices = getAgentChoices()
      const idx = Math.max(0, choices.indexOf(ps.values[inp.key]))
      const dir = stroke === 'left' || stroke === 'h' ? -1 : 1
      ps.values[inp.key] =
        choices[(idx + dir + choices.length) % choices.length]
      return true
    }
    if (stroke === 'left' || stroke === 'right') {
      const dir = stroke === 'left' ? -1 : 1
      ps.presetIdx = (ps.presetIdx + dir + presets.length) % presets.length
      ps.fieldIdx = 0
      ps.values = initPresetValues(presets[ps.presetIdx], getAgentChoices())
      syncPresetFocus()
      return true
    }
    if (stroke === 'enter') {
      applyPreset()
      return true
    }
    return false
  }

  const openRuleForm = (hook = null, scope = null, prefill = null) => {
    state.form = createRuleForm({
      hook,
      prefill,
      scope,
      manifests: state.manifests,
      agentChoices: getAgentChoices(),
    })
    syncFormFocus()
  }

  const toggleSelectedRule = (scope) => {
    const hooks = visibleHooks(scope)
    const h = hooks[state.ruleIndex]
    if (!h) return
    const cfg = getCfg()
    const updated = { ...h, enabled: h.enabled === false }
    saveHookRule({
      hooksPath: cfg.hooksPath,
      hooksDir: cfg.hooksDir,
      hook: updated,
      fs,
    })
    loadLocal()
    host.notify(
      `Rule '${h.id}' ${updated.enabled ? 'enabled' : 'disabled'}`,
      updated.enabled ? 'ok' : 'warn',
    )
  }

  const removeSelectedRule = async (scope) => {
    const hooks = visibleHooks(scope)
    const h = hooks[state.ruleIndex]
    if (!h) return
    const ok = await host.confirm(`Delete workflow rule '${h.id}'?`)
    if (!ok) return
    const cfg = getCfg()
    removeHook({
      hooksPath: cfg.hooksPath,
      hooksDir: cfg.hooksDir,
      id: h.id,
      fs,
    })
    state.ruleIndex = Math.max(0, state.ruleIndex - 1)
    loadLocal()
    host.notify(`Deleted workflow rule '${h.id}'`, 'warn')
  }

  return {
    id: 'events',
    name: 'Events',
    icon: { svg: SVG_ICON, text: '⚡' },
    gotoKey: 'e',
    scopes: ['profile', 'agent', 'context'],

    getAgentSettings: ({ scope }) => {
      const slug = scope?.agent?.slug
      if (!slug) return []
      const cfg = getCfg()
      const inbox = getAgentInboxStatus({
        hooksPath: cfg.hooksPath,
        hooksDir: cfg.hooksDir,
        agentSlug: slug,
        fs,
      })
      const rStatus = routerStatus({ config: cfg, fs })
      const statusText = inbox.enabled
        ? rStatus.running
          ? `hook: ${inbox.activeHook.id}`
          : `hook: ${inbox.activeHook.id}; router stopped`
        : inbox.disabledHook
          ? `hook disabled: ${inbox.disabledHook.id}`
          : 'no events hook'

      return [
        {
          id: 'events.receiveAgentMessages',
          key: 'receiveAgentMessages',
          label: 'Receive Agent Messages',
          description:
            'Computed status reflecting whether an enabled Events hook routes `coms.interaction.emitted` (`events msg`) to this agent. Toggling updates `events/hooks/` non-destructively.',
          source: 'events',
          value: inbox.enabled,
          statusText,
          toggle: async (nextVal = null) => {
            const next = nextVal === null ? !inbox.enabled : Boolean(nextVal)
            const res = setAgentInboxEnabled({
              hooksPath: cfg.hooksPath,
              hooksDir: cfg.hooksDir,
              agentSlug: slug,
              enabled: next,
              fs,
            })
            if (next && state.daemon.running && !state.router.running) {
              ensureRouterIfHooks({
                config: cfg,
                scriptPath: path.resolve(__dirname, '../scripts/events.js'),
                fs,
              })
            }
            loadLocal()
            return next
              ? `Enabled async agent inbox (${res.hook?.id || 'hook'})`
              : `Disabled async agent inbox for '${slug}'`
          },
        },
      ]
    },

    onMount: async () => {
      await refresh()
      startStream()
    },

    onScopeChange: () => {
      state.selectedIndex = 0
      state.ruleIndex = 0
      state.form = null
      state.presetState = null
      loadLocal()
    },

    onUnmount: () => {
      state.sub?.close?.()
      state.sub = null
    },

    renderBadge: ({ height, selected, capabilities }) => {
      const enabledCount = state.hooks.filter((h) => h.enabled !== false).length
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
                text: state.daemon.running ? `${enabledCount}r` : 'off',
                fg: state.daemon.running ? '#9ece6a' : '#565f89',
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `   daemon:${state.daemon.running ? 'up' : 'off'} • router:${state.router.running ? 'up' : 'off'}`,
                  fg: '#565f89',
                },
                {
                  type: 'text',
                  text: `   [g e] ${enabledCount} rules • ${state.events.length} events`,
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      if (state.form) {
        return renderRuleForm({
          form: state.form,
          manifests: state.manifests,
          liveEvents: state.events,
          onSelectField: (idx) => {
            state.form.fieldIdx = idx
            syncFormFocus()
          },
          onCycleEvent: cycleEventType,
          onToggleMode: (st) => {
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

      if (state.presetState) {
        const presets = listPresets(state.manifests)
        return renderPresetPanel({
          presetState: state.presetState,
          presets,
          onSelectPreset: (idx) => {
            state.presetState.presetIdx = idx
            state.presetState.fieldIdx = 0
            state.presetState.values = initPresetValues(
              presets[idx],
              getAgentChoices(),
            )
            syncPresetFocus()
          },
          onSelectField: (idx) => {
            state.presetState.fieldIdx = idx
            syncPresetFocus()
          },
          onApply: applyPreset,
          onCancel: () => {
            state.presetState = null
            host.exitEditMode?.()
          },
        })
      }

      const hooks = visibleHooks(scope)
      const list = visibleEvents(scope)
      const picked = list[state.selectedIndex] || list[0] || null
      const flowNodes = buildFlowGraph({
        manifests: state.manifests,
        hooks,
      })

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
                text: ` Events (${state.daemon.running ? 'daemon:up' : 'daemon:off'} ${state.router.running ? 'router:up' : 'router:off'})`,
                fg: '#7dcfff',
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text:
                  state.view === 'workflows' ? ' [Workflows] ' : ' Workflows ',
                fg: state.view === 'workflows' ? '#9ece6a' : '#565f89',
                bold: state.view === 'workflows',
                onClick: () => {
                  state.view = 'workflows'
                  host.redraw()
                },
              },
              {
                type: 'text',
                text: state.view === 'stream' ? '[Stream] ' : 'Stream ',
                fg: state.view === 'stream' ? '#9ece6a' : '#565f89',
                bold: state.view === 'stream',
                onClick: () => {
                  state.view = 'stream'
                  host.redraw()
                },
              },
              {
                type: 'text',
                text:
                  state.view === 'workflows'
                    ? '[n:new] [e:edit] [p:presets] [s:start/stop] '
                    : '[h:hook] [r:refresh] [s:start/stop] ',
                fg: '#565f89',
              },
            ],
          },
          state.view === 'workflows'
            ? {
                type: 'scroll',
                id: 'eventsWorkflowScroll',
                height: 'fill',
                inner: [
                  {
                    type: 'layout',
                    direction: 'vertical',
                    padding: [1, 0, 1, 0],
                    inner: [
                      {
                        type: 'layout',
                        direction: 'horizontal',
                        height: 1,
                        inner: [
                          {
                            type: 'text',
                            text: 'Workflow Rules (event -> handler + params):',
                            fg: '#7dcfff',
                            bold: true,
                            width: 'fill',
                          },
                          {
                            type: 'text',
                            text: '[+ New Rule (n)] ',
                            fg: '#9ece6a',
                            bold: true,
                            onClick: () => openRuleForm(null, scope),
                          },
                          {
                            type: 'text',
                            text: '[Presets (p)] ',
                            fg: '#bb9af7',
                            onClick: () => {
                              state.presetState = createPresetState(
                                listPresets(state.manifests),
                                getAgentChoices(),
                              )
                              syncPresetFocus()
                            },
                          },
                        ],
                      },
                      ...(hooks.length
                        ? hooks.map((h, idx) => {
                            const sel = idx === state.ruleIndex
                            const on = h.enabled !== false
                            const whereStr =
                              Array.isArray(h.where) && h.where.length
                                ? ` where:${h.where.join(',')}`
                                : ''
                            return {
                              type: 'text',
                              text: `${sel ? '▸ ' : '  '}${on ? '●' : '○'} [${h.id}] ${h.type || '*'}${whereStr}  ▶  ${describeHookTarget(h)}`,
                              fg: !on ? '#565f89' : sel ? '#7aa2f7' : '#c0caf5',
                              bg: sel ? '#24283b' : undefined,
                              bold: sel,
                              onClick: () => {
                                state.ruleIndex = idx
                                host.redraw()
                              },
                            }
                          })
                        : [
                            {
                              type: 'text',
                              text: '  (no workflow rules — press [n] to create one or [p] for a starter preset)',
                              fg: '#e0af68',
                              onClick: () => openRuleForm(null, scope),
                            },
                          ]),
                      {
                        type: 'text',
                        text: 'Event Flow Map (derived from skills + rules):',
                        fg: '#bb9af7',
                        bold: true,
                        margin: [0, 1, 0, 0],
                      },
                      ...flowNodes.flatMap((node) => {
                        const rows = [
                          {
                            type: 'text',
                            text: `  ${node.type}  (${node.skill})${node.plugin ? `  ──[daemon: ${node.plugin}]──▶` : ''}`,
                            fg: '#e0af68',
                          },
                        ]
                        for (const h of node.hooks) {
                          rows.push({
                            type: 'text',
                            text: `     └─▶ ${h.enabled === false ? '(off) ' : ''}[${h.id}] ${describeHookTarget(h)}`,
                            fg: h.enabled === false ? '#565f89' : '#9ece6a',
                          })
                        }
                        for (const out of node.outputs || []) {
                          const targetText = out.hooks.length
                            ? out.hooks
                                .map(
                                  (h) => `[${h.id}] ${describeHookTarget(h)}`,
                                )
                                .join(' | ')
                            : '(no hook)'
                          rows.push({
                            type: 'text',
                            text: `     ├─▶ ${out.type}  ▶  ${targetText}`,
                            fg: out.hooks.length ? '#9ece6a' : '#565f89',
                          })
                        }
                        if (!node.hooks.length && !node.outputs?.length) {
                          rows.push({
                            type: 'text',
                            text: '     └─ (no hook)',
                            fg: '#565f89',
                          })
                        }
                        return rows
                      }),
                    ],
                  },
                ],
              }
            : {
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
      if ((state.form || state.presetState) && stroke === 'escape') {
        state.form = null
        state.presetState = null
        host.exitEditMode?.()
        return true
      }
      if (stroke === 'v' || stroke === 'tab') {
        state.view = state.view === 'workflows' ? 'stream' : 'workflows'
        return true
      }
      if (stroke === '1') {
        state.view = 'workflows'
        return true
      }
      if (stroke === '2') {
        state.view = 'stream'
        return true
      }

      if (state.view === 'workflows') {
        const hooks = visibleHooks(scope)
        if (stroke === 'n') {
          openRuleForm(null, scope)
          return true
        }
        if (stroke === 'e' || stroke === 'enter') {
          openRuleForm(hooks[state.ruleIndex] || null, scope)
          return true
        }
        if (stroke === 'space') {
          toggleSelectedRule(scope)
          return true
        }
        if (stroke === 'd') {
          removeSelectedRule(scope)
          return true
        }
        if (stroke === 'p') {
          state.presetState = createPresetState(
            listPresets(state.manifests),
            getAgentChoices(),
          )
          syncPresetFocus()
          return true
        }
        if (stroke === 'c') {
          const cfg = getCfg()
          const target = hooks[state.ruleIndex]
            ? getHookFilePath({
                hooksPath: cfg.hooksPath,
                hooksDir: cfg.hooksDir,
                id: hooks[state.ruleIndex].id,
                fs,
              })
            : cfg.hooksPath
          host.openInEditor?.(target)
          loadLocal()
          return true
        }
        if (stroke === 'j' || stroke === 'down') {
          state.ruleIndex = Math.min(
            Math.max(0, hooks.length - 1),
            state.ruleIndex + 1,
          )
          return true
        }
        if (stroke === 'k' || stroke === 'up') {
          state.ruleIndex = Math.max(0, state.ruleIndex - 1)
          return true
        }
        return false
      }

      const list = visibleEvents(scope)
      if (stroke === 'h' && list[state.selectedIndex]) {
        const ev = list[state.selectedIndex]
        const acct = ev?.payload?.account
        openRuleForm(null, scope, {
          id: `${String(ev.type || 'event').replace(/\./g, '-')}-hook`,
          type: ev.type,
          ...(acct ? { where: [`account=${acct}`] } : {}),
        })
        return true
      }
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
        id: 'events.rule.new',
        title: 'Events: New Workflow Rule',
        keyContext: 'plugin:events',
        defaultKey: 'n',
        run: () => openRuleForm(null, host.getScope()),
      },
      {
        id: 'events.presets',
        title: 'Events: Apply Workflow Preset',
        keyContext: 'plugin:events',
        defaultKey: 'p',
        run: () => {
          state.presetState = createPresetState(
            listPresets(state.manifests),
            getAgentChoices(),
          )
          syncPresetFocus()
        },
      },
      {
        id: 'events.refresh',
        title: 'Events: Refresh Rules & Stream',
        keyContext: 'plugin:events',
        defaultKey: 'r',
        run: async () => {
          await refresh()
          startStream()
          host.notify('Events & rules refreshed', 'ok')
        },
      },
      {
        id: 'events.router.toggle',
        title: 'Events: Start / Stop Router Only',
        keyContext: 'plugin:events',
        defaultKey: 'R',
        run: () => {
          const cfg = getCfg()
          const st = routerStatus({ config: cfg, fs })
          if (st.running) {
            stopRouter({ config: cfg, fs })
            host.notify('Events router stopped', 'warn')
          } else {
            startRouterBackground({
              config: cfg,
              scriptPath: path.resolve(__dirname, '../scripts/events.js'),
              fs,
            })
            host.notify('Events router started', 'ok')
          }
          loadLocal()
        },
      },
      {
        id: 'events.daemon.toggle',
        title: 'Events: Start / Stop Daemon & Router',
        keyContext: 'plugin:events',
        defaultKey: 's',
        run: async () => {
          try {
            const cfg = getCfg()
            const st = await daemonStatus({ config: cfg })
            if (st.running) {
              stopRouter({ config: cfg, fs })
              await stopDaemon({ config: cfg })
              state.sub?.close?.()
              state.sub = null
              host.notify('Events daemon & router stopped', 'warn')
            } else {
              host.notify('Starting events daemon...', 'info')
              const scriptPath = path.resolve(__dirname, '../scripts/events.js')
              await startDaemonBackground({ config: cfg, scriptPath })
              ensureRouterIfHooks({ config: cfg, scriptPath, fs })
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
