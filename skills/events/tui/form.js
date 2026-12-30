const {
  parseFieldState,
  serializeFieldState,
  renderEnvInputRow,
} = require('./envField')
const { listKnownEvents } = require('../lib/manifests')

const AGENT_MODES = ['follow', 'steer', 'interrupt']

const getHandlerOptions = (manifests = []) => {
  const opts = [
    { id: 'agent', label: 'agent (dispatch page agent)' },
    { id: 'exec', label: 'exec (run shell / script)' },
    { id: 'forward', label: 'forward (remote events bus)' },
  ]
  for (const m of manifests) {
    for (const h of m.handlers || []) {
      opts.push({ id: h.qualifiedId, label: h.name, def: h })
    }
  }
  return opts
}

const detectHookHandler = (hook = {}) => {
  if (hook.handler) return String(hook.handler)
  if (hook.follow || hook.agent) return 'agent'
  if (hook.exec) return 'exec'
  if (hook.forward) return 'forward'
  return 'agent'
}

const getFormFields = (form, manifests = []) => {
  const fields = [
    {
      key: 'id',
      label: 'Rule ID',
      kind: 'text',
      placeholder: 'e.g. email-work-inbox',
    },
    { key: 'enabled', label: 'Enabled', kind: 'bool' },
    {
      key: 'type',
      label: 'Event Type',
      kind: 'eventType',
      placeholder: 'e.g. email.allowed (←/→ cycles known)',
    },
    {
      key: 'where',
      label: 'Filter',
      kind: 'text',
      placeholder: 'key=val, ... (e.g. account=work)',
    },
    { key: 'handler', label: 'Handler', kind: 'cycleHandler' },
  ]

  if (form.handler === 'agent') {
    fields.push(
      { key: 'p_agent', label: 'Agent', kind: 'cycleAgent', paramKey: 'agent' },
      { key: 'p_mode', label: 'Mode', kind: 'cycleMode', paramKey: 'mode' },
      {
        key: 'p_prompt',
        label: 'Prompt',
        kind: 'text',
        paramKey: 'prompt',
        placeholder: '(blank sends structured event YAML)',
      },
    )
  } else if (form.handler === 'exec') {
    fields.push({
      key: 'p_command',
      label: 'Command',
      kind: 'text',
      paramKey: 'command',
      placeholder: 'e.g. ./my-handler.sh',
    })
  } else if (form.handler === 'forward') {
    fields.push(
      {
        key: 'p_endpoint',
        label: 'Endpoint',
        kind: 'text',
        paramKey: 'endpoint',
        placeholder: 'https://host:7420',
      },
      {
        key: 'p_token',
        label: 'Token',
        kind: 'password',
        allowEnv: true,
        paramKey: 'token',
        placeholder: 'bearer token (Ctrl+E for env)',
      },
    )
  } else if (String(form.handler).startsWith('skill:')) {
    const opt = getHandlerOptions(manifests).find((o) => o.id === form.handler)
    for (const p of opt?.def?.params || []) {
      fields.push({
        key: `p_${p.key}`,
        label: p.label,
        kind:
          p.type === 'agent'
            ? 'cycleAgent'
            : p.options?.length
              ? 'cycleOption'
              : 'text',
        options: p.options || [],
        paramKey: p.key,
        placeholder: p.placeholder || '',
      })
    }
  }
  return fields
}

const createRuleForm = ({
  hook = null,
  prefill = null,
  scope = null,
  manifests = [],
  agentChoices = [],
} = {}) => {
  const src = hook || prefill || {}
  const handler = detectHookHandler(src)
  const srcParams = src.params || {}
  const defaultAgent =
    srcParams.agent ||
    src.agent ||
    src.follow ||
    scope?.agent?.slug ||
    agentChoices[0] ||
    ''

  const form = {
    isNew: !hook,
    origId: hook?.id || null,
    origRaw: hook ? { ...hook } : null,
    fieldIdx: 0,
    id: parseFieldState(src.id || ''),
    enabled: src.enabled !== false,
    type: parseFieldState(src.type || ''),
    where: parseFieldState(
      Array.isArray(src.where) ? src.where.join(', ') : '',
    ),
    handler,
    params: {
      agent: defaultAgent,
      mode: srcParams.mode || src.mode || 'follow',
      context: parseFieldState(srcParams.context ?? src.context ?? ''),
      prompt: parseFieldState(srcParams.prompt ?? src.prompt ?? ''),
      command: parseFieldState(srcParams.command ?? src.exec ?? ''),
      endpoint: parseFieldState(srcParams.endpoint ?? src.forward ?? ''),
      token: parseFieldState(srcParams.token ?? src.forwardToken ?? ''),
    },
    error: null,
  }

  for (const opt of getHandlerOptions(manifests)) {
    for (const p of opt.def?.params || []) {
      if (form.params[p.key] !== undefined) continue
      const val = srcParams[p.key] !== undefined ? srcParams[p.key] : p.default
      form.params[p.key] =
        p.type === 'agent' || p.options?.length
          ? String(val || '')
          : parseFieldState(val)
    }
  }

  return form
}

const buildHookPayload = (form, manifests = []) => {
  const id = String(form.id?.value || '').trim()
  if (!id) return { error: 'Rule ID is required.' }
  const type = String(form.type?.value || '').trim()
  const where = String(form.where?.value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const base = {
    id,
    enabled: Boolean(form.enabled),
    ...(type && type !== '*' ? { type } : {}),
    ...(where.length ? { where } : {}),
    from: form.origRaw?.from || 'now',
    handler: form.handler,
  }

  const params = {}
  if (form.handler === 'agent') {
    if (!form.params.agent) return { error: 'Target agent is required.' }
    params.agent = form.params.agent
    params.mode = form.params.mode || 'follow'
    const ctx = serializeFieldState(form.params.context)
    const prompt = serializeFieldState(form.params.prompt)
    if (ctx) params.context = ctx
    if (prompt) params.prompt = prompt
  } else if (form.handler === 'exec') {
    const command = serializeFieldState(form.params.command)
    if (!command) return { error: 'Command is required.' }
    params.command = command
  } else if (form.handler === 'forward') {
    const endpoint = serializeFieldState(form.params.endpoint)
    if (!endpoint) return { error: 'Forward endpoint is required.' }
    params.endpoint = endpoint
    const tok = serializeFieldState(form.params.token, { fallback: null })
    if (tok) params.token = tok
  } else if (String(form.handler).startsWith('skill:')) {
    const opt = getHandlerOptions(manifests).find((o) => o.id === form.handler)
    for (const p of opt?.def?.params || []) {
      const val = form.params[p.key]
      if (p.type === 'agent' || p.options?.length) {
        if (val) params[p.key] = String(val)
      } else {
        const s = serializeFieldState(val)
        if (s !== '') params[p.key] = s
      }
    }
  }

  return { hook: { ...base, params } }
}

const renderRuleForm = ({
  form,
  manifests = [],
  liveEvents = [],
  onSelectField,
  onCycleEvent,
  onToggleMode,
  onSave,
  onCancel,
}) => {
  const fields = getFormFields(form, manifests)
  const known = listKnownEvents(manifests, liveEvents)
  const curEvt = known.find(
    (e) => e.type === String(form.type?.value || '').trim(),
  )
  const varHint = curEvt?.fields?.length
    ? `Vars: ${curEvt.fields.map((f) => `{{${f.name}}}`).join(' ')}`
    : 'Tip: use {{field}} in Prompt (e.g. {{account}}, {{subject}})'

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
            text: ` ${form.isNew ? 'New Event Rule' : `Edit Rule: ${form.origId}`}`,
            fg: '#7dcfff',
            bold: true,
            width: 'fill',
          },
          {
            type: 'text',
            text: '[Tab/↑/↓:field] [←/→:pick] [Ctrl+E:env] [Enter:save] [Esc:cancel] ',
            fg: '#565f89',
          },
        ],
      },
      {
        type: 'scroll',
        id: 'eventsFormScroll',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            padding: [1, 1, 1, 1],
            inner: [
              ...fields.map((f, idx) => {
                const active = idx === form.fieldIdx
                if (f.kind === 'eventType') {
                  return renderEnvInputRow({
                    field: f,
                    fieldState: form.type,
                    inputId: `evForm_${f.key}`,
                    active,
                    onSelect: () => onSelectField(idx),
                    onChange: (value) => {
                      form.type.value = value
                      form.error = null
                    },
                    onSubmit: onSave,
                    extraControls: [
                      {
                        type: 'text',
                        text: ' [◀]',
                        fg: '#7aa2f7',
                        onClick: (_ctx, ev) => {
                          ev?.stopPropagation?.()
                          onCycleEvent(-1)
                        },
                      },
                      {
                        type: 'text',
                        text: '[▶]',
                        fg: '#7aa2f7',
                        onClick: (_ctx, ev) => {
                          ev?.stopPropagation?.()
                          onCycleEvent(1)
                        },
                      },
                    ],
                  })
                }
                if (f.kind === 'text' || f.kind === 'password') {
                  const st = f.paramKey ? form.params[f.paramKey] : form[f.key]
                  return renderEnvInputRow({
                    field: f,
                    fieldState: st,
                    inputId: `evForm_${f.key}`,
                    active,
                    onSelect: () => onSelectField(idx),
                    onChange: (value) => {
                      st.value = value
                      form.error = null
                    },
                    onToggleMode: () => onToggleMode(st),
                    onSubmit: onSave,
                  })
                }

                let display = ''
                if (f.kind === 'bool') {
                  display = `< ${form.enabled ? 'yes' : 'no'} >`
                } else if (f.kind === 'cycleHandler') {
                  const opt = getHandlerOptions(manifests).find(
                    (o) => o.id === form.handler,
                  )
                  display = `< ${opt ? opt.label : form.handler} >`
                } else if (f.paramKey) {
                  display = `< ${form.params[f.paramKey] || '(none)'} >`
                }

                return {
                  type: 'layout',
                  direction: 'horizontal',
                  height: 1,
                  bg: active ? '#24283b' : undefined,
                  onClick: (_ctx, ev) => {
                    ev?.stopPropagation?.()
                    onSelectField(idx)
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
                      fg: '#7dcfff',
                      width: 'fill',
                    },
                  ],
                }
              }),
              { type: 'text', text: '', height: 1 },
              { type: 'text', text: `  ${varHint}`, fg: '#565f89', wrap: true },
              { type: 'text', text: '', height: 1 },
              {
                type: 'layout',
                direction: 'horizontal',
                height: 1,
                inner: [
                  {
                    type: 'text',
                    text: '  [Enter: Save Rule] ',
                    fg: '#9ece6a',
                    bold: true,
                    onClick: (_ctx, ev) => {
                      ev?.stopPropagation?.()
                      onSave()
                    },
                  },
                  {
                    type: 'text',
                    text: '  [Esc: Cancel]',
                    fg: '#565f89',
                    onClick: (_ctx, ev) => {
                      ev?.stopPropagation?.()
                      onCancel()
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

module.exports = {
  AGENT_MODES,
  getHandlerOptions,
  getFormFields,
  createRuleForm,
  buildHookPayload,
  renderRuleForm,
}
