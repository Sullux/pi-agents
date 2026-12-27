const { toSlug } = require('../lib/config')
const {
  parseFieldState,
  serializeFieldState,
  renderEnvInputRow,
} = require('./envField')

const TOPIC_MODES = ['lazy', 'always', 'off']

const FORM_FIELDS = [
  { key: 'id', label: 'Bot ID', kind: 'text', placeholder: 'e.g. alpha-bot' },
  { key: 'agent', label: 'Agent', kind: 'cycleAgent' },
  {
    key: 'token',
    label: 'Bot Token',
    kind: 'password',
    allowEnv: true,
    placeholder: '123456:ABC... (Ctrl+E for env)',
  },
  {
    key: 'allowedUserIds',
    label: 'Allowed IDs',
    kind: 'text',
    placeholder: 'comma-separated Telegram user IDs',
  },
  { key: 'topicMode', label: 'Topic Mode', kind: 'cycleTopic' },
]

const createBotForm = ({
  bot = null,
  rawBot = null,
  scope = null,
  agentChoices = [],
}) => {
  const src = rawBot || bot || {}
  const initialToken =
    src.token !== undefined
      ? src.token
      : src.tokenEnv
        ? { env: src.tokenEnv }
        : ''
  return {
    isNew: !bot,
    origId: bot?.id || null,
    origRaw: rawBot ? { ...rawBot } : null,
    fieldIdx: 0,
    id: parseFieldState(
      src.id || (scope?.agent?.slug ? `${scope.agent.slug}-bot` : ''),
    ),
    agent: src.agent || scope?.agent?.slug || agentChoices[0] || 'default',
    token: parseFieldState(initialToken),
    allowedUserIds: parseFieldState(
      Array.isArray(src.allowedUserIds) ? src.allowedUserIds.join(', ') : '',
    ),
    topicMode: src.topicMode || 'lazy',
    error: null,
  }
}

const buildBotPayload = (form) => {
  const rawId = String(form.id?.value || '').trim()
  const id = toSlug(rawId) || rawId
  if (!id) return { error: 'Bot ID is required.' }

  const allowedUserIds = String(form.allowedUserIds?.value || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)

  const tokenVal = serializeFieldState(form.token, { fallback: null })
  const orig = { ...(form.origRaw || {}) }
  delete orig.token
  delete orig.tokenEnv

  return {
    bot: {
      ...orig,
      id,
      agent: form.agent || id,
      ...(tokenVal ? { token: tokenVal } : {}),
      allowedUserIds,
      topicMode: form.topicMode || 'lazy',
    },
  }
}

const renderBotForm = ({
  form,
  onSelectField,
  onToggleMode,
  onSave,
  onCancel,
}) => ({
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
          text: '[Tab/↑/↓:field] [Ctrl+E:env/text] [Enter:save] [Esc:cancel] ',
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
              if (f.kind === 'text' || f.kind === 'password') {
                return renderEnvInputRow({
                  field: f,
                  fieldState: form[f.key],
                  inputId: `tgForm_${f.key}`,
                  active,
                  onSelect: () => onSelectField(idx),
                  onChange: (value) => {
                    form[f.key].value = value
                    form.error = null
                  },
                  onToggleMode: () => onToggleMode(f),
                  onSubmit: onSave,
                })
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
                    text: `< ${form[f.key] || '?'} >`,
                    fg: '#7dcfff',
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
                  ? [{ type: 'text', text: `   ${form.error}`, fg: '#f7768e' }]
                  : []),
              ],
            },
          ],
        },
      ],
    },
  ],
})

module.exports = {
  TOPIC_MODES,
  FORM_FIELDS,
  createBotForm,
  buildBotPayload,
  renderBotForm,
}
