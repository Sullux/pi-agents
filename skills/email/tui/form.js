const {
  parseFieldState,
  serializeFieldState,
  renderEnvInputRow,
} = require('./envField')

const FORM_FIELDS = [
  { key: 'id', label: 'Account ID', kind: 'text', placeholder: 'e.g. work' },
  {
    key: 'emailAddress',
    label: 'Email',
    kind: 'text',
    allowEnv: true,
    placeholder: 'alice@example.com',
  },
  { key: 'agent', label: 'Agent', kind: 'cycleAgent' },
  { key: 'allowSend', label: 'Allow Send', kind: 'bool' },
  {
    key: 'imapHost',
    label: 'IMAP Host',
    kind: 'text',
    allowEnv: true,
    placeholder: 'imap.gmail.com',
  },
  {
    key: 'imapPort',
    label: 'IMAP Port',
    kind: 'text',
    allowEnv: true,
    placeholder: '993',
  },
  {
    key: 'imapUser',
    label: 'IMAP User',
    kind: 'text',
    allowEnv: true,
    placeholder: '(same as Email)',
  },
  {
    key: 'imapPass',
    label: 'IMAP Pass',
    kind: 'password',
    allowEnv: true,
    placeholder: 'app password',
  },
  {
    key: 'smtpHost',
    label: 'SMTP Host',
    kind: 'text',
    allowEnv: true,
    placeholder: 'smtp.gmail.com',
  },
  {
    key: 'smtpPort',
    label: 'SMTP Port',
    kind: 'text',
    allowEnv: true,
    placeholder: '465',
  },
  {
    key: 'smtpUser',
    label: 'SMTP User',
    kind: 'text',
    allowEnv: true,
    placeholder: '(same as Email)',
  },
  {
    key: 'smtpPass',
    label: 'SMTP Pass',
    kind: 'password',
    allowEnv: true,
    placeholder: 'app password',
  },
]

const createAccountForm = ({ acct = null, rawAcct = null, scope = null }) => {
  const src = rawAcct || acct || {}
  return {
    isNew: !acct,
    origId: acct?.id || null,
    origRaw: rawAcct ? { ...rawAcct } : null,
    fieldIdx: 0,
    id: parseFieldState(src.id),
    emailAddress: parseFieldState(src.emailAddress || src.address),
    agent: src.agent || scope?.agent?.slug || '(shared)',
    allowSend: Boolean(src.allowSend),
    imapHost: parseFieldState(src.imap?.host),
    imapPort: parseFieldState(src.imap?.port, '993'),
    imapUser: parseFieldState(src.imap?.username),
    imapPass: parseFieldState(src.imap?.password),
    smtpHost: parseFieldState(src.smtp?.host),
    smtpPort: parseFieldState(src.smtp?.port, '465'),
    smtpUser: parseFieldState(src.smtp?.username),
    smtpPass: parseFieldState(src.smtp?.password),
    error: null,
  }
}

const buildAccountPayload = (form) => {
  const id = String(form.id?.value || '').trim()
  const emailAddress = serializeFieldState(form.emailAddress)
  if (!id || !emailAddress) {
    return { error: 'Account ID and Email are required.' }
  }
  const orig = form.origRaw || {}
  const imap = {
    ...(orig.imap || {}),
    host: serializeFieldState(form.imapHost),
    port: serializeFieldState(form.imapPort, { asNumber: true, fallback: 993 }),
    username: serializeFieldState(form.imapUser, { fallback: emailAddress }),
    password: serializeFieldState(form.imapPass),
  }
  const smtp = {
    ...(orig.smtp || {}),
    host: serializeFieldState(form.smtpHost),
    port: serializeFieldState(form.smtpPort, { asNumber: true, fallback: 465 }),
    username: serializeFieldState(form.smtpUser, { fallback: emailAddress }),
    password: serializeFieldState(form.smtpPass),
  }
  return {
    account: {
      ...orig,
      id,
      emailAddress,
      ...(form.agent && form.agent !== '(shared)' ? { agent: form.agent } : {}),
      allowSend: Boolean(form.allowSend),
      imap,
      smtp,
    },
  }
}

const renderAccountForm = ({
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
          text: ` ${form.isNew ? 'Add Email Account' : `Edit Account: ${form.origId}`}`,
          fg: '#bb9af7',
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
              if (f.kind === 'text' || f.kind === 'password') {
                return renderEnvInputRow({
                  field: f,
                  fieldState: form[f.key],
                  inputId: `emailForm_${f.key}`,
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
              const display =
                f.kind === 'bool'
                  ? `< ${form.allowSend ? 'yes' : 'no'} >`
                  : `< ${form.agent || '(shared)'} >`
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
  FORM_FIELDS,
  createAccountForm,
  buildAccountPayload,
  renderAccountForm,
}
