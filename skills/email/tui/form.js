const {
  parseFieldState,
  serializeFieldState,
  renderEnvInputRow,
} = require('./envField')

const pad2 = (x) => String(x).padStart(2, '0')

const fallbackFormatDate = (ms, { includeTime = true } = {}) => {
  if (ms === null || ms === undefined || ms === '') return ''
  const n = Number(ms)
  if (!Number.isFinite(n)) return ''
  const d = new Date(n)
  if (Number.isNaN(d.getTime())) return ''
  const datePart = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  return includeTime
    ? `${datePart} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
    : datePart
}

const fallbackParseDate = (raw) => {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return { ok: true, value: null }
  if (/^-?\d{10,16}$/.test(trimmed)) return { ok: true, value: Number(trimmed) }
  const dOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dOnly) {
    const d = new Date(
      Number(dOnly[1]),
      Number(dOnly[2]) - 1,
      Number(dOnly[3]),
      0,
      0,
      0,
      0,
    )
    return Number.isFinite(d.getTime())
      ? { ok: true, value: d.getTime() }
      : { ok: false, error: `Invalid date '${trimmed}'.` }
  }
  const ms = Date.parse(trimmed)
  return Number.isFinite(ms)
    ? { ok: true, value: ms }
    : { ok: false, error: `Invalid date '${trimmed}'.` }
}

const FORM_FIELDS = [
  { key: 'id', label: 'Account ID', kind: 'text', placeholder: 'e.g. work' },
  {
    key: 'emailAddress',
    label: 'Email',
    kind: 'text',
    allowEnv: true,
    placeholder: 'alice@example.com',
  },
  {
    key: 'startDate',
    label: 'Start Date',
    kind: 'date',
    includeTime: true,
    placeholder: 'YYYY-MM-DD HH:MM (blank = all)',
  },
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

const createAccountForm = ({
  acct = null,
  rawAcct = null,
  dateField = null,
  now = Date.now,
} = {}) => {
  const src = rawAcct || acct || {}
  const fmt = dateField?.formatEpochDate || fallbackFormatDate
  const initialStartMs = !acct ? now() : (src.startDate ?? null)
  return {
    isNew: !acct,
    origId: acct?.id || null,
    origRaw: rawAcct ? { ...rawAcct } : null,
    fieldIdx: 0,
    id: parseFieldState(src.id),
    emailAddress: parseFieldState(src.emailAddress || src.address),
    startDate: fmt(initialStartMs, { includeTime: true }),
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

const buildAccountPayload = (form, { dateField = null } = {}) => {
  const id = String(form.id?.value || '').trim()
  const emailAddress = serializeFieldState(form.emailAddress)
  if (!id || !emailAddress) {
    return { error: 'Account ID and Email are required.' }
  }
  const parseDate = dateField?.parseDateInput || fallbackParseDate
  const parsedStart = parseDate(form.startDate)
  if (!parsedStart.ok) {
    return { error: parsedStart.error }
  }
  const orig = { ...(form.origRaw || {}) }
  delete orig.agent
  if (parsedStart.value !== null) {
    orig.startDate = parsedStart.value
  } else {
    delete orig.startDate
  }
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
      allowSend: Boolean(form.allowSend),
      imap,
      smtp,
    },
  }
}

const renderAccountForm = ({
  form,
  dateField = null,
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
              if (f.kind === 'date') {
                if (dateField?.renderDateInputRow) {
                  return dateField.renderDateInputRow({
                    label: f.label,
                    value: form[f.key],
                    inputId: `emailForm_${f.key}`,
                    active,
                    includeTime: f.includeTime !== false,
                    timeZone: f.timeZone || null,
                    placeholder: f.placeholder,
                    onSelect: () => onSelectField(idx),
                    onChange: (value) => {
                      form[f.key] = value
                      form.error = null
                    },
                    onSubmit: onSave,
                  })
                }
                return renderEnvInputRow({
                  field: f,
                  fieldState: {
                    mode: 'text',
                    value: String(form[f.key] || ''),
                  },
                  inputId: `emailForm_${f.key}`,
                  active,
                  onSelect: () => onSelectField(idx),
                  onChange: (value) => {
                    form[f.key] = value
                    form.error = null
                  },
                  onToggleMode: () => {},
                  onSubmit: onSave,
                })
              }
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
              const display = `< ${form.allowSend ? 'yes' : 'no'} >`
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
