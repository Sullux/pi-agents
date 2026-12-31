const { toSlug } = require('../lib/config')
const { formatManagedBotUsername } = require('../lib/onboarding')
const {
  parseFieldState,
  serializeFieldState,
  renderEnvInputRow,
} = require('./envField')

const TOPIC_MODES = ['off', 'lazy', 'always']

const GUIDED_FIELDS = [
  { key: 'agent', label: 'Agent', kind: 'cycleAgent' },
  {
    key: 'username',
    label: 'Telegram User',
    kind: 'text',
    placeholder: '5–32 chars [a-z0-9_] ending in _bot',
  },
]

const FORM_FIELDS = [
  { key: 'agent', label: 'Agent', kind: 'cycleAgent' },
  {
    key: 'id',
    label: 'Handle ID',
    kind: 'text',
    placeholder: 'optional — defaults to agent slug',
  },
  {
    key: 'token',
    label: 'Token',
    kind: 'password',
    allowEnv: true,
    placeholder: 'from @BotFather or [w] Create Handle (Ctrl+E for env)',
  },
  {
    key: 'allowedUserIds',
    label: 'Allowed IDs',
    kind: 'text',
    placeholder: 'blank = inherit paired user(s)',
  },
  { key: 'topicMode', label: 'Topic Mode', kind: 'cycleTopic' },
]

const SETUP_FIELDS = [
  {
    key: 'managerToken',
    label: 'Manager Token',
    kind: 'password',
    allowEnv: true,
    placeholder: 'from @BotFather (Ctrl+E for env)',
  },
  {
    key: 'managerUsername',
    label: 'Manager @user',
    kind: 'text',
    placeholder: 'blank = auto-detect via getMe',
  },
  {
    key: 'supergroupChatId',
    label: 'Supergroup ID',
    kind: 'text',
    placeholder: 'negative ID e.g. -1001234567890 (for Rooms)',
  },
  {
    key: 'defaultAllowedUserIds',
    label: 'Paired Users',
    kind: 'text',
    placeholder: 'numeric Telegram ID(s) or use [p] Pair',
  },
]

const createSetupForm = ({ raw = {}, fieldIdx = 0 } = {}) => ({
  kind: 'setup',
  fieldIdx: Math.max(0, Math.min(SETUP_FIELDS.length - 1, fieldIdx)),
  managerToken: parseFieldState(raw.managerBot?.token ?? ''),
  managerUsername: parseFieldState(raw.managerBot?.username ?? ''),
  supergroupChatId: parseFieldState(
    raw.supergroupChatId !== undefined && raw.supergroupChatId !== null
      ? String(raw.supergroupChatId)
      : '',
  ),
  defaultAllowedUserIds: parseFieldState(
    Array.isArray(raw.defaultAllowedUserIds)
      ? raw.defaultAllowedUserIds.join(', ')
      : '',
  ),
  error: null,
})

const buildSetupPayload = (form, existingRaw = {}) => {
  const next = { ...(existingRaw || {}) }
  const mgrTok = serializeFieldState(form.managerToken, { fallback: null })
  const mgrUser = String(form.managerUsername?.value || '')
    .trim()
    .replace(/^@/, '')
  if (mgrTok || mgrUser) {
    next.managerBot = {
      ...(next.managerBot || {}),
      id: next.managerBot?.id || 'manager',
      ...(mgrTok ? { token: mgrTok } : {}),
      ...(mgrUser ? { username: mgrUser } : {}),
    }
  } else {
    delete next.managerBot
  }

  const sgRaw = String(form.supergroupChatId?.value || '').trim()
  if (sgRaw) {
    const sg = Number(sgRaw)
    if (!Number.isFinite(sg) || sg >= 0) {
      return {
        error: 'Supergroup ID must be a negative number (e.g. -100...).',
      }
    }
    next.supergroupChatId = sg
  } else {
    delete next.supergroupChatId
  }

  const ids = String(form.defaultAllowedUserIds?.value || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
  next.defaultAllowedUserIds = ids

  return { raw: next }
}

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
    id: parseFieldState(src.id || (scope?.agent?.slug ? scope.agent.slug : '')),
    agent: src.agent || scope?.agent?.slug || agentChoices[0] || 'default',
    token: parseFieldState(initialToken),
    allowedUserIds: parseFieldState(
      Array.isArray(src.allowedUserIds) ? src.allowedUserIds.join(', ') : '',
    ),
    topicMode: src.topicMode || 'off',
    error: null,
  }
}

const buildBotPayload = (form) => {
  const agent = form.agent || 'default'
  const rawId = String(form.id?.value || '').trim() || agent
  const id = toSlug(rawId) || rawId
  if (!id) return { error: 'Handle ID or agent is required.' }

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
      agent,
      ...(tokenVal ? { token: tokenVal } : {}),
      allowedUserIds,
      topicMode: form.topicMode || 'off',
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
          text: ` ${form.isNew ? 'Enable Telegram for Agent' : `Edit Telegram Access: ${form.agent || form.origId}`}`,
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
                  text: '  [Enter: Save] ',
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

const renderSetupForm = ({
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
          text: ' Telegram Setup (Manager Account & Rooms Supergroup)',
          fg: '#bb9af7',
          bold: true,
          width: 'fill',
        },
        {
          type: 'text',
          text: '[Tab/↑/↓:field] [Ctrl+E:env] [Enter:save] [Esc:cancel] ',
          fg: '#565f89',
        },
      ],
    },
    {
      type: 'scroll',
      id: 'tgSetupScroll',
      height: 'fill',
      inner: [
        {
          type: 'layout',
          direction: 'vertical',
          padding: [1, 1, 1, 1],
          inner: [
            ...SETUP_FIELDS.map((f, idx) =>
              renderEnvInputRow({
                field: f,
                fieldState: form[f.key],
                inputId: `tgSetup_${f.key}`,
                active: idx === form.fieldIdx,
                onSelect: () => onSelectField(idx),
                onChange: (value) => {
                  form[f.key].value = value
                  form.error = null
                },
                onToggleMode: () => onToggleMode(f),
                onSubmit: onSave,
              }),
            ),
            { type: 'text', text: '', height: 1 },
            {
              type: 'text',
              text: '  Tip: Create 1 Manager Bot in @BotFather, paste its token above, then use [p] Pair and [w] Mint.',
              fg: '#565f89',
              wrap: true,
            },
            { type: 'text', text: '', height: 1 },
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                {
                  type: 'text',
                  text: '  [Enter: Save Settings] ',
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

const createGuidedAddForm = ({ scope = null, agentChoices = [] } = {}) => {
  const agent = scope?.agent?.slug || agentChoices[0] || 'default'
  return {
    fieldIdx: 0,
    agent,
    username: parseFieldState(formatManagedBotUsername({ agent })),
    usernameEdited: false,
    error: null,
  }
}

const renderGuidedAddForm = ({
  form,
  onSelectField,
  onSubmit,
  onManualToken,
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
          text: ' Add Agent to Telegram',
          fg: '#7aa2f7',
          bold: true,
          width: 'fill',
        },
        {
          type: 'text',
          text: '[←/→:agent] [Tab:field] [Enter:create] [Ctrl+T:manual token] [Esc:cancel] ',
          fg: '#565f89',
        },
      ],
    },
    {
      type: 'scroll',
      id: 'tgGuidedScroll',
      height: 'fill',
      inner: [
        {
          type: 'layout',
          direction: 'vertical',
          padding: [1, 1, 1, 1],
          inner: [
            {
              type: 'text',
              text: '  Choose an agent and its Telegram handle (@username_bot).',
              fg: '#a9b1d6',
            },
            {
              type: 'text',
              text: '  Press Enter to send a 1-tap creation prompt to your Telegram app.',
              fg: '#565f89',
            },
            { type: 'text', text: '', height: 1 },
            ...GUIDED_FIELDS.map((f, idx) => {
              const active = idx === form.fieldIdx
              if (f.kind === 'text') {
                return renderEnvInputRow({
                  field: f,
                  fieldState: form[f.key],
                  inputId: `tgGuided_${f.key}`,
                  active,
                  onSelect: () => onSelectField(idx),
                  onChange: (value) => {
                    form[f.key].value = value
                    form.usernameEdited = true
                    form.error = null
                  },
                  onToggleMode: () => {},
                  onSubmit,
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
                    text: `${active ? '▸ ' : '  '}${f.label.padEnd(14)} `,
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
                  text: '  [Enter: Create in Telegram] ',
                  fg: '#9ece6a',
                  bold: true,
                  onClick: (_ctx, ev) => {
                    ev?.stopPropagation?.()
                    onSubmit()
                  },
                },
                {
                  type: 'text',
                  text: '  [Ctrl+T: Enter Token Manually] ',
                  fg: '#bb9af7',
                  onClick: (_ctx, ev) => {
                    ev?.stopPropagation?.()
                    onManualToken()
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
            ...(form.error
              ? [
                  { type: 'text', text: '', height: 1 },
                  { type: 'text', text: `  ${form.error}`, fg: '#f7768e' },
                ]
              : []),
          ],
        },
      ],
    },
  ],
})

const renderWaitingManaged = ({ waiting, onManualToken, onCancel }) => ({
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
          text: ` Confirm @${waiting.username} in Telegram`,
          fg: '#e0af68',
          bold: true,
          width: 'fill',
        },
        {
          type: 'text',
          text: '[t: Enter Token Manually] [Esc: Cancel] ',
          fg: '#565f89',
        },
      ],
    },
    {
      type: 'layout',
      direction: 'vertical',
      padding: [1, 1, 1, 1],
      inner: [
        {
          type: 'text',
          text: `  ▸ Waiting for Telegram confirmation for agent '${waiting.agent}' (@${waiting.username})...`,
          fg: '#e0af68',
          bold: true,
        },
        { type: 'text', text: '', height: 1 },
        {
          type: 'text',
          text: `  1. Open your chat with @${waiting.managerUsername || 'your Manager Account'} in Telegram.`,
          fg: '#c0caf5',
        },
        {
          type: 'text',
          text: '  2. Tap the Create button and confirm the account in Telegram.',
          fg: '#c0caf5',
        },
        {
          type: 'text',
          text: '     Once confirmed, this screen will link the agent automatically.',
          fg: '#565f89',
        },
        { type: 'text', text: '', height: 1 },
        {
          type: 'text',
          text: '  If Telegram does not prompt you to approve the handle, paste this link into your browser instead:',
          fg: '#a9b1d6',
          wrap: true,
        },
        {
          type: 'text',
          text: `  ${waiting.deepLink}`,
          fg: '#7dcfff',
          wrap: true,
        },
        ...(waiting.error
          ? [
              { type: 'text', text: '', height: 1 },
              {
                type: 'text',
                text: `  Error: ${waiting.error}`,
                fg: '#f7768e',
              },
            ]
          : []),
        { type: 'text', text: '', height: 1 },
        {
          type: 'layout',
          direction: 'horizontal',
          height: 1,
          inner: [
            {
              type: 'text',
              text: '  [t: Enter Token Manually] ',
              fg: '#bb9af7',
              onClick: (_ctx, ev) => {
                ev?.stopPropagation?.()
                onManualToken()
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
})

module.exports = {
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
}
