const ansi = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
  blue: '\x1b[34m',
}

const style = (plain) => (code, text) =>
  plain ? String(text) : `${code}${text}${ansi.reset}`

const formatTime = (ts) => {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return String(ts)
  return d.toISOString().slice(11, 19)
}

const truncateBlock = (text, maxChars = 1600, maxLines = 24) => {
  const raw = String(text || '')
  const lines = raw.split('\n')
  if (lines.length <= maxLines && raw.length <= maxChars) return raw
  const clippedLines = lines.slice(0, maxLines).join('\n')
  const clipped =
    clippedLines.length > maxChars
      ? clippedLines.slice(0, maxChars)
      : clippedLines
  return `${clipped}\n... [truncated ${raw.length} chars, ${lines.length} lines]`
}

const indent = (text, prefix = '  ') =>
  String(text || '')
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n')

const renderTextBlocks = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && b.type === 'text' && b.text)
    .map((b) => b.text)
    .join('\n')
}

const formatEntry = (
  entry,
  {
    noThinking = false,
    compactTools = false,
    full = false,
    plain = Boolean(process.env.NO_COLOR),
  } = {},
) => {
  if (!entry || typeof entry !== 'object') return ''
  const s = style(plain)
  const ts = formatTime(entry.timestamp)
  const meta = ts ? s(ansi.dim, `[${ts}]`) : ''

  if (entry.type === 'session') {
    return `${meta} ${s(ansi.blue, 'SESSION')} ${entry.id || ''} cwd=${entry.cwd || '-'}`
  }

  if (entry.type === 'model_change') {
    return `${meta} ${s(ansi.magenta, 'MODEL')} ${entry.provider || ''}/${entry.modelId || ''}`
  }

  if (entry.type === 'thinking_level_change') {
    return `${meta} ${s(ansi.magenta, 'THINKING')} level=${entry.thinkingLevel || '-'}`
  }

  if (entry.type === 'compaction') {
    const body = full
      ? entry.summary || ''
      : truncateBlock(entry.summary || '', 800, 12)
    return [
      `${meta} ${s(ansi.yellow, 'COMPACTION')} tokensBefore=${entry.tokensBefore ?? '-'}`,
      body ? indent(body) : '',
    ]
      .filter(Boolean)
      .join('\n')
  }

  if (entry.type === 'branch_summary') {
    return [
      `${meta} ${s(ansi.yellow, 'BRANCH')} from=${entry.fromId || '-'}`,
      entry.summary ? indent(truncateBlock(entry.summary, 800, 12)) : '',
    ]
      .filter(Boolean)
      .join('\n')
  }

  if (entry.type === 'custom_message') {
    return [
      `${meta} ${s(ansi.cyan, `CUSTOM(${entry.customType || 'ext'})`)}`,
      indent(renderTextBlocks(entry.content)),
    ].join('\n')
  }

  if (entry.type === 'usage') {
    const tok = entry.usage?.totalTokens ?? 0
    return `${meta} ${s(ansi.dim, `USAGE(${entry.kind || 'turn'}) ${entry.model || ''} tokens=${tok}`)}`
  }

  if (entry.type === 'session_info') {
    return `${meta} ${s(ansi.dim, `SESSION_INFO name=${entry.name || '-'}`)}`
  }

  if (entry.type === 'label') {
    return `${meta} ${s(ansi.dim, `LABEL ${entry.label || '(cleared)'} -> ${entry.targetId || '-'}`)}`
  }

  if (entry.type !== 'message') {
    return `${meta} ${s(ansi.dim, entry.type || 'entry')}`
  }

  const msg = entry.message || {}
  const role = msg.role || 'message'

  if (role === 'system') {
    const sections = msg.sections ? Object.keys(msg.sections).join(', ') : ''
    const added = msg.toolsAdded?.length
      ? `+tools(${msg.toolsAdded.length})`
      : ''
    const removed = msg.toolsRemoved?.length
      ? `-tools(${msg.toolsRemoved.length})`
      : ''
    return `${meta} ${s(ansi.dim, `SYSTEM ${[sections, added, removed].filter(Boolean).join(' ')}`)}`
  }

  if (role === 'user') {
    const body = renderTextBlocks(msg.content)
    return [`${meta} ${s(ansi.green + ansi.bold, 'USER')}`, indent(body)].join(
      '\n',
    )
  }

  if (role === 'toolResult') {
    const header = `${meta} ${s(
      msg.isError ? ansi.red : ansi.yellow,
      `TOOL_RESULT ${msg.toolName || 'tool'}${msg.isError ? ' (ERROR)' : ''}`,
    )}`
    const body = renderTextBlocks(msg.content)
    if (!body) return header
    if (compactTools) {
      const firstLine = body.split('\n')[0].slice(0, 120)
      return `${header} ${s(ansi.dim, firstLine)}`
    }
    const rendered = full ? body : truncateBlock(body)
    return `${header}\n${indent(rendered)}`
  }

  if (role === 'assistant') {
    const modelTag = msg.model ? s(ansi.dim, `(${msg.model})`) : ''
    const tokTag = msg.usage?.totalTokens
      ? s(ansi.dim, `[${msg.usage.totalTokens} tok]`)
      : ''
    const parts = [
      `${meta} ${s(ansi.cyan + ansi.bold, 'ASSISTANT')} ${modelTag} ${tokTag}`.trim(),
    ]
    const blocks = Array.isArray(msg.content)
      ? msg.content
      : typeof msg.content === 'string'
        ? [{ type: 'text', text: msg.content }]
        : []

    for (const blk of blocks) {
      if (!blk || typeof blk !== 'object') continue
      if (blk.type === 'thinking' && !noThinking && blk.thinking) {
        const t = full ? blk.thinking : truncateBlock(blk.thinking, 800, 10)
        parts.push(indent(s(ansi.dim + ansi.italic, `thinking: ${t}`)))
      } else if (blk.type === 'toolCall') {
        const rawArgs = JSON.stringify(blk.arguments || {})
        const argStr = compactTools
          ? rawArgs.slice(0, 100) + (rawArgs.length > 100 ? '…' : '')
          : full
            ? rawArgs
            : truncateBlock(rawArgs, 500, 6)
        parts.push(
          indent(
            `${s(ansi.yellow, `tool:${blk.name || 'unknown'}`)} ${s(ansi.dim, argStr)}`,
          ),
        )
      } else if (blk.type === 'text' && blk.text) {
        parts.push(indent(blk.text))
      }
    }
    return parts.join('\n')
  }

  return `${meta} ${s(ansi.dim, `${role}: ${renderTextBlocks(msg.content)}`)}`
}

const formatEntries = (entries = [], opts = {}) =>
  entries
    .map((item) => formatEntry(item.entry || item, opts))
    .filter(Boolean)
    .join('\n\n')

module.exports = {
  formatEntry,
  formatEntries,
}
