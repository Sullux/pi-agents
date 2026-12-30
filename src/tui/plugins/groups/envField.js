const { INPUT_CARET } = require('../../theme')

const parseFieldState = (raw, fallback = '') => {
  if (raw && typeof raw === 'object' && typeof raw.env === 'string') {
    return { mode: 'env', value: raw.env.trim().replace(/^\$/, '') }
  }
  const str = raw === undefined || raw === null ? String(fallback) : String(raw)
  return { mode: 'text', value: str }
}

const serializeFieldState = (fieldState, { fallback = '' } = {}) => {
  if (!fieldState || typeof fieldState !== 'object') return fallback
  const raw = String(fieldState.value ?? '').trim()
  if (fieldState.mode === 'env') {
    const cleanVar = raw.replace(/^\$/, '').trim()
    return cleanVar ? { env: cleanVar } : fallback
  }
  return raw || fallback
}

const formatFieldDisplay = (fieldState) => {
  const st =
    fieldState && typeof fieldState === 'object'
      ? fieldState
      : parseFieldState(fieldState)
  if (st.mode === 'env') {
    return st.value ? `$${st.value}  (env)` : '(env unset)'
  }
  return st.value || '(unset)'
}

module.exports = {
  INPUT_CARET,
  parseFieldState,
  serializeFieldState,
  formatFieldDisplay,
}
