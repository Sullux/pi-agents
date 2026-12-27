const INPUT_CARET = {
  mode: 'block',
  bg: '#e0af68',
  fg: '#16161e',
}

const parseFieldState = (raw, fallback = '') => {
  if (raw && typeof raw === 'object' && typeof raw.env === 'string') {
    return { mode: 'env', value: raw.env.trim().replace(/^\$/, '') }
  }
  const str = raw === undefined || raw === null ? String(fallback) : String(raw)
  return { mode: 'text', value: str }
}

const serializeFieldState = (
  fieldState,
  { asNumber = false, fallback = '' } = {},
) => {
  if (!fieldState || typeof fieldState !== 'object') {
    return fallback
  }
  const raw = String(fieldState.value ?? '').trim()
  if (fieldState.mode === 'env') {
    const cleanVar = raw.replace(/^\$/, '').trim()
    return cleanVar ? { env: cleanVar } : fallback
  }
  if (!raw && fallback !== '') return fallback
  return asNumber ? Number(raw) || fallback : raw
}

const formatFieldDisplay = (fieldState, { isPassword = false } = {}) => {
  const st =
    fieldState && typeof fieldState === 'object'
      ? fieldState
      : { mode: 'text', value: String(fieldState || '') }
  if (st.mode === 'env') {
    return st.value ? `$${st.value}  (env)` : '(env unset)'
  }
  if (isPassword) {
    return st.value
      ? '•'.repeat(Math.min(12, String(st.value).length))
      : '(unset)'
  }
  return st.value || '(unset)'
}

const renderEnvInputRow = ({
  field,
  fieldState,
  inputId,
  active,
  onSelect,
  onChange,
  onToggleMode,
  onSubmit,
}) => {
  const st =
    fieldState && typeof fieldState === 'object'
      ? fieldState
      : { mode: 'text', value: String(fieldState || '') }
  const isEnv = st.mode === 'env'
  const isPassword = field.kind === 'password' && !isEnv

  if (active) {
    return {
      type: 'layout',
      direction: 'horizontal',
      height: 1,
      bg: '#24283b',
      onClick: (_ctx, ev) => {
        ev?.stopPropagation?.()
        onSelect?.()
      },
      inner: [
        {
          type: 'text',
          text: `▸ ${field.label.padEnd(13)} `,
          fg: '#9ece6a',
          bold: true,
        },
        ...(isEnv
          ? [{ type: 'text', text: '$ ', fg: '#7dcfff', bold: true }]
          : []),
        {
          type: 'input',
          id: inputId,
          width: 'fill',
          caret: INPUT_CARET,
          ...(isPassword ? { mask: '*' } : {}),
          value: String(st.value || ''),
          placeholder: isEnv
            ? 'ENV_VAR_NAME (e.g. IMAP_PASSWORD)'
            : field.placeholder || '',
          placeholderStyle: { fg: '#565f89', italic: true },
          fg: isEnv ? '#7dcfff' : '#c0caf5',
          bg: '#16161e',
          onChange: (_ctx, { value }) => onChange?.(value),
          onSubmit: () => onSubmit?.(),
        },
        ...(field.allowEnv
          ? [
              {
                type: 'text',
                text: isEnv ? ' [env │ ^E:text]' : ' [text │ ^E:env]',
                fg: isEnv ? '#7dcfff' : '#565f89',
                onClick: (_ctx, ev) => {
                  ev?.stopPropagation?.()
                  onToggleMode?.()
                },
              },
            ]
          : []),
      ],
    }
  }

  return {
    type: 'layout',
    direction: 'horizontal',
    height: 1,
    onClick: (_ctx, ev) => {
      ev?.stopPropagation?.()
      onSelect?.()
    },
    inner: [
      {
        type: 'text',
        text: `  ${field.label.padEnd(13)} `,
        fg: '#c0caf5',
      },
      {
        type: 'text',
        text: formatFieldDisplay(st, { isPassword: field.kind === 'password' }),
        fg: isEnv ? '#7dcfff' : st.value ? '#c0caf5' : '#565f89',
        width: 'fill',
      },
    ],
  }
}

module.exports = {
  INPUT_CARET,
  parseFieldState,
  serializeFieldState,
  formatFieldDisplay,
  renderEnvInputRow,
}
