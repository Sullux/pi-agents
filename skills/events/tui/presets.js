const { deriveAgentChannelId } = require('../lib/coms')
const { parseFieldState, renderEnvInputRow } = require('./envField')

const toSlug = (v) =>
  String(v || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const listPresets = (manifests = []) => {
  const out = []
  for (const m of manifests) {
    for (const p of m.presets || []) out.push(p)
  }
  return out
}

const createPresetState = (presets = [], agentChoices = []) => {
  const first = presets[0] || null
  const values = {}
  if (first) {
    for (const inp of first.inputs || []) {
      values[inp.key] =
        inp.type === 'agent'
          ? agentChoices.includes(inp.default)
            ? inp.default
            : agentChoices[0] || inp.default || ''
          : parseFieldState(inp.default || '')
    }
  }
  return {
    presetIdx: 0,
    fieldIdx: 0,
    values,
    error: null,
  }
}

const initPresetValues = (preset, agentChoices = []) => {
  const values = {}
  for (const inp of preset?.inputs || []) {
    values[inp.key] =
      inp.type === 'agent'
        ? agentChoices.includes(inp.default)
          ? inp.default
          : agentChoices[0] || inp.default || ''
        : parseFieldState(inp.default || '')
  }
  return values
}

const interpolateVars = (tpl, vars) =>
  String(tpl || '').replace(/\{\{([^}]+)\}\}/g, (_, k) => {
    const key = k.trim()
    return vars[key] !== undefined ? String(vars[key]) : `{{${key}}}`
  })

const buildRulesFromPreset = (preset, values) => {
  const vars = {}
  for (const inp of preset.inputs || []) {
    const raw =
      inp.type === 'agent'
        ? String(values[inp.key] || inp.default || '')
        : String(values[inp.key]?.value ?? inp.default ?? '').trim()
    vars[inp.key] = raw
  }
  const acct = vars.account || '*'
  vars.accountSlug = acct === '*' ? 'all' : toSlug(acct) || 'all'
  vars.agentChannelId = vars.agent ? deriveAgentChannelId(vars.agent) : ''

  return (preset.rules || []).map((r) => {
    const id = interpolateVars(r.id, vars)
    const whereAccount = r.whereAccount
      ? interpolateVars(r.whereAccount, vars)
      : null
    const where = [
      ...(Array.isArray(r.where)
        ? r.where.map((w) => interpolateVars(w, vars))
        : []),
      ...(whereAccount && whereAccount !== '*'
        ? [`account=${whereAccount}`]
        : []),
    ]
    const params = {}
    for (const [k, v] of Object.entries(r.params || {})) {
      params[k] = typeof v === 'string' ? interpolateVars(v, vars) : v
    }
    return {
      id,
      enabled: true,
      ...(r.type ? { type: r.type } : {}),
      ...(r.recipientChannelId
        ? { recipientChannelId: interpolateVars(r.recipientChannelId, vars) }
        : {}),
      ...(where.length ? { where } : {}),
      from: 'now',
      handler: r.handler || 'agent',
      params,
    }
  })
}

const renderPresetPanel = ({
  presetState,
  presets,
  onSelectPreset,
  onSelectField,
  onApply,
  onCancel,
}) => {
  const preset = presets[presetState.presetIdx] || null
  if (!preset) {
    return {
      type: 'layout',
      direction: 'vertical',
      height: 'fill',
      padding: [1, 1, 1, 1],
      inner: [
        {
          type: 'text',
          text: 'No presets found in skill manifests.',
          fg: '#565f89',
        },
        {
          type: 'text',
          text: '[Esc: Back]',
          fg: '#7aa2f7',
          onClick: (_ctx, ev) => {
            ev?.stopPropagation?.()
            onCancel()
          },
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
            text: ` Workflow Presets (${presets.length} available)`,
            fg: '#bb9af7',
            bold: true,
            width: 'fill',
          },
          {
            type: 'text',
            text: '[◀/▶:preset] [Tab:field] [Enter:apply] [Esc:cancel] ',
            fg: '#565f89',
          },
        ],
      },
      {
        type: 'scroll',
        id: 'eventsPresetScroll',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            padding: [1, 1, 1, 1],
            inner: [
              {
                type: 'layout',
                direction: 'horizontal',
                height: 1,
                inner: presets.map((p, idx) => ({
                  type: 'text',
                  text:
                    idx === presetState.presetIdx
                      ? ` ▸ ${p.name} `
                      : `   ${p.name} `,
                  fg: idx === presetState.presetIdx ? '#7aa2f7' : '#565f89',
                  bold: idx === presetState.presetIdx,
                  onClick: (_ctx, ev) => {
                    ev?.stopPropagation?.()
                    onSelectPreset(idx)
                  },
                })),
              },
              {
                type: 'text',
                text: `  ${preset.description}`,
                fg: '#c0caf5',
                wrap: true,
              },
              { type: 'text', text: '', height: 1 },
              ...(preset.inputs || []).map((inp, idx) => {
                const active = idx === presetState.fieldIdx
                if (inp.type === 'agent') {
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
                        text: `${active ? '▸ ' : '  '}${inp.label.padEnd(13)} `,
                        fg: active ? '#7aa2f7' : '#c0caf5',
                        bold: active,
                      },
                      {
                        type: 'text',
                        text: `< ${presetState.values[inp.key] || '(none)'} >`,
                        fg: '#7dcfff',
                        width: 'fill',
                      },
                    ],
                  }
                }
                return renderEnvInputRow({
                  field: { ...inp, kind: 'text' },
                  fieldState: presetState.values[inp.key],
                  inputId: `evPreset_${inp.key}`,
                  active,
                  onSelect: () => onSelectField(idx),
                  onChange: (value) => {
                    presetState.values[inp.key].value = value
                  },
                  onSubmit: onApply,
                })
              }),
              { type: 'text', text: '', height: 1 },
              {
                type: 'layout',
                direction: 'horizontal',
                height: 1,
                inner: [
                  {
                    type: 'text',
                    text: `  [Enter: Stamp ${preset.rules.length} Hook Rules] `,
                    fg: '#9ece6a',
                    bold: true,
                    onClick: (_ctx, ev) => {
                      ev?.stopPropagation?.()
                      onApply()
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
  listPresets,
  createPresetState,
  initPresetValues,
  buildRulesFromPreset,
  renderPresetPanel,
}
