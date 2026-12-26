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

const spanToAnsi = (span, plain) => {
  if (!span || !span.text) return ''
  if (plain) return String(span.text)
  const codes = []
  if (span.fg && ansi[span.fg]) codes.push(ansi[span.fg])
  if (span.bold) codes.push(ansi.bold)
  if (span.dim) codes.push(ansi.dim)
  if (span.italic) codes.push(ansi.italic)
  if (!codes.length) return String(span.text)
  return `${codes.join('')}${span.text}${ansi.reset}`
}

const spansToString = (spans = [], plain = false) =>
  spans.map((sp) => spanToAnsi(sp, plain)).join('')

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

const textToLineSpans = (text, spanStyle = {}) =>
  String(text || '')
    .split('\n')
    .map((line) => [{ text: line, ...spanStyle }])

const formatEntryModel = (
  entry,
  { noThinking = false, compactTools = false, full = false } = {},
) => {
  if (!entry || typeof entry !== 'object') return null
  const ts = formatTime(entry.timestamp)
  const tsSpan = ts ? { text: `[${ts}]`, dim: true } : null
  const id = entry.id || `${entry.type || 'entry'}-${ts || '0'}`
  const withPrefix = (...rest) =>
    (tsSpan ? [tsSpan, { text: ' ' }, ...rest] : rest).filter(
      (s) => s && s.text !== '',
    )

  if (entry.type === 'session') {
    return {
      id,
      kind: 'session',
      timestamp: ts,
      headerSpans: withPrefix(
        { text: 'SESSION', fg: 'blue' },
        { text: ` ${entry.id || ''} cwd=${entry.cwd || '-'}` },
      ),
      blocks: [],
    }
  }

  if (entry.type === 'model_change') {
    return {
      id,
      kind: 'model_change',
      timestamp: ts,
      headerSpans: withPrefix(
        { text: 'MODEL', fg: 'magenta' },
        { text: ` ${entry.provider || ''}/${entry.modelId || ''}` },
      ),
      blocks: [],
    }
  }

  if (entry.type === 'thinking_level_change') {
    return {
      id,
      kind: 'thinking_level_change',
      timestamp: ts,
      headerSpans: withPrefix(
        { text: 'THINKING', fg: 'magenta' },
        { text: ` level=${entry.thinkingLevel || '-'}` },
      ),
      blocks: [],
    }
  }

  if (entry.type === 'compaction') {
    const body = full
      ? entry.summary || ''
      : truncateBlock(entry.summary || '', 800, 12)
    return {
      id,
      kind: 'compaction',
      timestamp: ts,
      headerSpans: withPrefix(
        { text: 'COMPACTION', fg: 'yellow' },
        { text: ` tokensBefore=${entry.tokensBefore ?? '-'}` },
      ),
      blocks: body
        ? [
            {
              id: 'summary',
              kind: 'summary',
              collapsible: true,
              summarySpans: [
                { text: 'compaction summary', dim: true, italic: true },
              ],
              lines: textToLineSpans(body),
            },
          ]
        : [],
    }
  }

  if (entry.type === 'branch_summary') {
    const body = entry.summary ? truncateBlock(entry.summary, 800, 12) : ''
    return {
      id,
      kind: 'branch_summary',
      timestamp: ts,
      headerSpans: withPrefix(
        { text: 'BRANCH', fg: 'yellow' },
        { text: ` from=${entry.fromId || '-'}` },
      ),
      blocks: body
        ? [
            {
              id: 'branch',
              kind: 'summary',
              collapsible: true,
              summarySpans: [{ text: 'branch summary', dim: true }],
              lines: textToLineSpans(body),
            },
          ]
        : [],
    }
  }

  if (entry.type === 'custom_message') {
    const body = renderTextBlocks(entry.content)
    return {
      id,
      kind: 'custom_message',
      timestamp: ts,
      headerSpans: withPrefix({
        text: `CUSTOM(${entry.customType || 'ext'})`,
        fg: 'cyan',
      }),
      blocks: [
        {
          id: 'custom',
          kind: 'text',
          collapsible: false,
          lines: textToLineSpans(body),
        },
      ],
    }
  }

  if (entry.type === 'usage') {
    const tok = entry.usage?.totalTokens ?? 0
    return {
      id,
      kind: 'usage',
      timestamp: ts,
      headerSpans: withPrefix({
        text: `USAGE(${entry.kind || 'turn'}) ${entry.model || ''} tokens=${tok}`,
        dim: true,
      }),
      blocks: [],
    }
  }

  if (entry.type === 'session_info') {
    return {
      id,
      kind: 'session_info',
      timestamp: ts,
      headerSpans: withPrefix({
        text: `SESSION_INFO name=${entry.name || '-'}`,
        dim: true,
      }),
      blocks: [],
    }
  }

  if (entry.type === 'label') {
    return {
      id,
      kind: 'label',
      timestamp: ts,
      headerSpans: withPrefix({
        text: `LABEL ${entry.label || '(cleared)'} -> ${entry.targetId || '-'}`,
        dim: true,
      }),
      blocks: [],
    }
  }

  if (entry.type !== 'message') {
    return {
      id,
      kind: entry.type || 'entry',
      timestamp: ts,
      headerSpans: withPrefix({ text: entry.type || 'entry', dim: true }),
      blocks: [],
    }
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
    return {
      id,
      kind: 'system',
      timestamp: ts,
      headerSpans: withPrefix({
        text: `SYSTEM ${[sections, added, removed].filter(Boolean).join(' ')}`,
        dim: true,
      }),
      blocks: [],
    }
  }

  if (role === 'user') {
    const body = renderTextBlocks(msg.content)
    return {
      id,
      kind: 'user',
      timestamp: ts,
      headerSpans: withPrefix({ text: 'USER', fg: 'green', bold: true }),
      blocks: [
        {
          id: 'user-text',
          kind: 'text',
          collapsible: false,
          lines: textToLineSpans(body),
        },
      ],
    }
  }

  if (role === 'toolResult') {
    const label = `TOOL_RESULT ${msg.toolName || 'tool'}${msg.isError ? ' (ERROR)' : ''}`
    const body = renderTextBlocks(msg.content)
    const firstLine = body ? body.split('\n')[0].slice(0, 120) : ''
    return {
      id,
      kind: 'toolResult',
      timestamp: ts,
      isError: Boolean(msg.isError),
      headerSpans: withPrefix({
        text: label,
        fg: msg.isError ? 'red' : 'yellow',
      }),
      blocks: body
        ? [
            {
              id: 'tool-result',
              kind: 'toolResult',
              collapsible: true,
              summarySpans: [
                {
                  text: `${msg.toolName || 'tool'}: ${firstLine || '(output)'}`,
                  dim: true,
                },
              ],
              lines: textToLineSpans(full ? body : truncateBlock(body)),
            },
          ]
        : [],
    }
  }

  if (role === 'assistant') {
    const headerParts = [{ text: 'ASSISTANT', fg: 'cyan', bold: true }]
    if (msg.model) headerParts.push({ text: ` (${msg.model})`, dim: true })
    if (msg.usage?.totalTokens) {
      headerParts.push({ text: ` [${msg.usage.totalTokens} tok]`, dim: true })
    }
    const rawBlocks = Array.isArray(msg.content)
      ? msg.content
      : typeof msg.content === 'string'
        ? [{ type: 'text', text: msg.content }]
        : []

    const blocks = []
    rawBlocks.forEach((blk, idx) => {
      if (!blk || typeof blk !== 'object') return
      if (blk.type === 'thinking' && !noThinking && blk.thinking) {
        const t = full ? blk.thinking : truncateBlock(blk.thinking, 800, 10)
        blocks.push({
          id: `thinking-${idx}`,
          kind: 'thinking',
          collapsible: true,
          summarySpans: [
            {
              text: `thinking (${String(blk.thinking).length} chars)`,
              dim: true,
              italic: true,
            },
          ],
          lines: textToLineSpans(`thinking: ${t}`, {
            dim: true,
            italic: true,
          }),
        })
      } else if (blk.type === 'toolCall') {
        const rawArgs = JSON.stringify(blk.arguments || {})
        const argStr = compactTools
          ? rawArgs.slice(0, 100) + (rawArgs.length > 100 ? '…' : '')
          : full
            ? rawArgs
            : truncateBlock(rawArgs, 500, 6)
        blocks.push({
          id: `tool-${idx}`,
          kind: 'toolCall',
          collapsible: true,
          summarySpans: [
            { text: `tool:${blk.name || 'unknown'}`, fg: 'yellow' },
            { text: ` ${rawArgs.slice(0, 60)}`, dim: true },
          ],
          lines: [
            [
              { text: `tool:${blk.name || 'unknown'}`, fg: 'yellow' },
              { text: ` ${argStr}`, dim: true },
            ],
          ],
        })
      } else if (blk.type === 'text' && blk.text) {
        blocks.push({
          id: `text-${idx}`,
          kind: 'text',
          collapsible: false,
          lines: textToLineSpans(blk.text),
        })
      }
    })

    return {
      id,
      kind: 'assistant',
      timestamp: ts,
      headerSpans: withPrefix(...headerParts),
      blocks,
    }
  }

  return {
    id,
    kind: role,
    timestamp: ts,
    headerSpans: withPrefix({
      text: `${role}: ${renderTextBlocks(msg.content)}`,
      dim: true,
    }),
    blocks: [],
  }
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
  const model = formatEntryModel(entry, { noThinking, compactTools, full })
  if (!model) return ''
  const s = style(plain)
  const meta = model.timestamp ? s(ansi.dim, `[${model.timestamp}]`) : ''

  if (model.kind === 'toolResult') {
    const msg = entry.message || {}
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

  const headerLine = spansToString(model.headerSpans, plain).trim()
  if (!model.blocks.length) return headerLine
  const blockTexts = model.blocks.map((b) =>
    indent(b.lines.map((line) => spansToString(line, plain)).join('\n')),
  )
  return [headerLine, ...blockTexts].join('\n')
}

const formatEntries = (entries = [], opts = {}) =>
  entries
    .map((item) => formatEntry(item.entry || item, opts))
    .filter(Boolean)
    .join('\n\n')

module.exports = {
  formatEntryModel,
  formatEntry,
  formatEntries,
  spansToString,
}
