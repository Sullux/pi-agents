const IDLE_EXIT_PHRASE_RE =
  /\b(?:unchanged|no claimable|nothing to claim|nothing claimable|no pending reviews|nothing to review|no actionable|standing by|no work available)\b/i

const IDLE_EXIT_ACTION_RE = /\b(?:exiting|exit|idle|re-engage|wait)\b/i

const isIdleMessage = (text) => {
  const trimmed = String(text || '').trim()
  if (!trimmed) return false
  if (trimmed.toLowerCase() === 'idle') return true
  return IDLE_EXIT_PHRASE_RE.test(trimmed) && IDLE_EXIT_ACTION_RE.test(trimmed)
}

const EDIT_TOOLS = new Set(['edit', 'write'])

const extractAssistantText = (message) => {
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) {
    return ''
  }
  return message.content
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim()
}

const isEditTool = (toolName = '') =>
  EDIT_TOOLS.has(String(toolName).toLowerCase())

const buildTurnResult = (run, { aborted = false } = {}) => {
  const assistantText = run?.assistantText || ''
  const hadEdit = Boolean(run?.hadEdit)
  const hadToolUse = Boolean(run?.hadToolUse)
  return {
    ok: true,
    aborted: Boolean(aborted),
    assistantText,
    hadToolUse,
    hadEdit,
    isIdleExit: !hadEdit && isIdleMessage(assistantText),
  }
}

module.exports = {
  extractAssistantText,
  isEditTool,
  buildTurnResult,
}
