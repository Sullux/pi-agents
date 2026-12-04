const { isIdleMessage } = require('../runner/sessionTurn')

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
