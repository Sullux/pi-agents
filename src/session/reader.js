const defaultFs = require('node:fs')

const extractTextFromContent = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return ''
      if (block.type === 'text') return block.text || ''
      if (block.type === 'thinking') return block.thinking || ''
      if (block.type === 'toolCall') {
        return `${block.name || 'tool'}(${JSON.stringify(block.arguments || {})})`
      }
      if (block.type === 'image') return `[image:${block.mimeType || 'image'}]`
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

const previewText = (text, maxLen = 100) => {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return '(empty)'
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean
}

const parseJsonlText = (raw) => {
  const entries = []
  const lines = String(raw || '').split('\n')
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx].trim()
    if (!line) continue
    try {
      const entry = JSON.parse(line)
      if (entry && typeof entry === 'object') {
        entries.push({ lineNumber: idx + 1, entry })
      }
    } catch {}
  }
  return entries
}

const readSessionEntries = (sessionFile, { fs = defaultFs } = {}) => {
  if (!sessionFile || !fs.existsSync || !fs.existsSync(sessionFile)) return []
  return parseJsonlText(fs.readFileSync(sessionFile, 'utf8'))
}

const summarizeEntryRole = (entry) => {
  if (entry.type === 'message') return entry.message?.role || 'message'
  return entry.type || 'unknown'
}

const buildTurnSummary = (index, items) => {
  const first = items[0]
  const last = items[items.length - 1]
  const entry = first.entry
  const role = summarizeEntryRole(entry)
  const toolCalls = []
  const toolResults = []
  let usage = null
  const textParts = []

  for (const item of items) {
    const e = item.entry
    if (e.type === 'message') {
      const msg = e.message || {}
      if (msg.usage) usage = msg.usage
      if (msg.role === 'toolResult') {
        toolResults.push({
          toolName: msg.toolName || 'tool',
          isError: Boolean(msg.isError),
        })
      } else if (Array.isArray(msg.content)) {
        for (const blk of msg.content) {
          if (blk?.type === 'toolCall') toolCalls.push(blk.name || 'tool')
          else if (blk?.type === 'text' && blk.text) textParts.push(blk.text)
        }
      } else if (typeof msg.content === 'string') {
        textParts.push(msg.content)
      }
    } else if (e.type === 'compaction' || e.type === 'branch_summary') {
      textParts.push(e.summary || '')
    } else if (e.type === 'custom_message') {
      textParts.push(extractTextFromContent(e.content))
    } else if (e.type === 'model_change') {
      textParts.push(`${e.provider || ''}/${e.modelId || ''}`)
    }
  }

  return {
    turn: index,
    id: entry.id || `line-${first.lineNumber}`,
    timestamp: entry.timestamp || null,
    role,
    lineStart: first.lineNumber,
    lineEnd: last.lineNumber,
    entryCount: items.length,
    toolCount: toolCalls.length,
    toolNames: [...new Set(toolCalls)],
    toolErrors: toolResults.filter((r) => r.isError).length,
    tokens: usage?.totalTokens ?? null,
    preview: previewText(textParts.join(' ')),
    entries: items,
  }
}

const groupTurns = (indexedEntries = []) => {
  const turns = []
  let current = []

  const flush = () => {
    if (!current.length) return
    turns.push(buildTurnSummary(turns.length + 1, current))
    current = []
  }

  for (const item of indexedEntries) {
    const e = item.entry
    if (e.type === 'session') {
      continue
    }
    const role = summarizeEntryRole(e)
    if (role === 'system' && current.length === 0) {
      turns.push(buildTurnSummary(turns.length + 1, [item]))
      continue
    }
    if (role === 'user') {
      flush()
      current.push(item)
      continue
    }
    if (
      role === 'compaction' ||
      role === 'branch_summary' ||
      role === 'model_change'
    ) {
      flush()
      turns.push(buildTurnSummary(turns.length + 1, [item]))
      continue
    }
    if (role === 'assistant' || role === 'toolResult') {
      if (
        current.length > 0 &&
        ['user', 'assistant', 'toolResult'].includes(
          summarizeEntryRole(current[0].entry),
        )
      ) {
        current.push(item)
      } else {
        flush()
        current.push(item)
      }
      continue
    }
    if (current.length) current.push(item)
    else turns.push(buildTurnSummary(turns.length + 1, [item]))
  }
  flush()
  return turns
}

const paginateTurns = (
  turns = [],
  { limit = 20, offset = 0, fromStart = false } = {},
) => {
  const safeLimit = Math.max(1, Number(limit) || 20)
  const safeOffset = Math.max(0, Number(offset) || 0)
  if (fromStart) {
    return turns.slice(safeOffset, safeOffset + safeLimit)
  }
  const end = Math.max(0, turns.length - safeOffset)
  const start = Math.max(0, end - safeLimit)
  return turns.slice(start, end)
}

const parseRange = (spec) => {
  const str = String(spec || '').trim()
  const match = str.match(/^(\d+)\.\.(\d+)$/)
  if (match) return { start: Number(match[1]), end: Number(match[2]) }
  if (/^\d+$/.test(str)) {
    const n = Number(str)
    return { start: n, end: n }
  }
  return null
}

const selectEntriesForRead = (indexedEntries, turns, { turn, lines } = {}) => {
  if (lines) {
    const r = parseRange(lines)
    if (!r) throw new Error(`Invalid --lines range '${lines}'. Use N or A..B.`)
    return indexedEntries.filter(
      (i) => i.lineNumber >= r.start && i.lineNumber <= r.end,
    )
  }
  if (turn !== undefined && turn !== true) {
    const r = parseRange(turn)
    if (r) {
      return turns
        .filter((t) => t.turn >= r.start && t.turn <= r.end)
        .flatMap((t) => t.entries)
    }
    const byId = turns.find((t) => t.id === String(turn))
    if (byId) return byId.entries
    const entryMatch = indexedEntries.find((i) => i.entry?.id === String(turn))
    if (entryMatch) return [entryMatch]
    throw new Error(`Turn or entry '${turn}' not found.`)
  }
  const lastTurn = turns[turns.length - 1]
  return lastTurn ? lastTurn.entries : indexedEntries.slice(-10)
}

const searchEntries = (
  indexedEntries = [],
  query,
  { role = null, limit = 20 } = {},
) => {
  const needle = String(query || '')
    .trim()
    .toLowerCase()
  if (!needle) return []
  const roleFilter = role ? String(role).toLowerCase() : null
  const matches = []
  for (const item of indexedEntries) {
    const e = item.entry
    const r = summarizeEntryRole(e).toLowerCase()
    if (roleFilter && r !== roleFilter) continue
    let hay = ''
    if (e.type === 'message') {
      const m = e.message || {}
      hay = [
        m.toolName || '',
        extractTextFromContent(m.content),
        m.sections ? JSON.stringify(m.sections) : '',
      ].join('\n')
    } else if (e.type === 'compaction' || e.type === 'branch_summary') {
      hay = e.summary || ''
    } else if (e.type === 'custom_message') {
      hay = extractTextFromContent(e.content)
    } else {
      hay = JSON.stringify(e)
    }
    if (hay.toLowerCase().includes(needle)) {
      matches.push({
        lineNumber: item.lineNumber,
        id: e.id || null,
        timestamp: e.timestamp || null,
        role: summarizeEntryRole(e),
        preview: previewText(hay, 140),
        entry: e,
      })
      if (matches.length >= limit) break
    }
  }
  return matches
}

module.exports = {
  extractTextFromContent,
  previewText,
  parseJsonlText,
  readSessionEntries,
  groupTurns,
  paginateTurns,
  selectEntriesForRead,
  searchEntries,
}
