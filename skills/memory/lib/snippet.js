const tokenizeQuery = (raw = '') =>
  String(raw || '')
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)

const parseLinesSpec = (spec) => {
  if (!spec) return null
  const match = String(spec)
    .trim()
    .match(/^(\d+)(?:\.\.|-|:|,)?(\d+)?$/)
  if (!match) {
    throw new Error(`Invalid --lines specification: ${spec}`)
  }
  const start = Math.max(1, Number(match[1]))
  const end = match[2] ? Math.max(start, Number(match[2])) : start
  return { start, end }
}

const sliceLines = (content = '', linesSpec = null) => {
  const lines = String(content || '').split(/\r?\n/)
  const totalLines = lines.length
  if (!linesSpec) {
    return {
      text: content,
      startLine: 1,
      endLine: totalLines,
      totalLines,
      truncated: false,
    }
  }
  const parsed =
    typeof linesSpec === 'string' ? parseLinesSpec(linesSpec) : linesSpec
  const startLine = Math.min(Math.max(1, parsed.start), totalLines || 1)
  const endLine = Math.min(Math.max(startLine, parsed.end), totalLines || 1)
  const text = lines.slice(startLine - 1, endLine).join('\n')
  return {
    text,
    startLine,
    endLine,
    totalLines,
    truncated: startLine > 1 || endLine < totalLines,
  }
}

const clampWindowAroundMatch = (text, tokens, maxChars) => {
  if (text.length <= maxChars) {
    return { text, clipped: false }
  }
  const lower = text.toLowerCase()
  let matchPos = -1
  for (const tok of tokens) {
    const idx = lower.indexOf(tok)
    if (idx !== -1 && (matchPos === -1 || idx < matchPos)) {
      matchPos = idx
    }
  }
  if (matchPos === -1) {
    return {
      text: `${text.slice(0, Math.max(1, maxChars - 3))}...`,
      clipped: true,
    }
  }
  const half = Math.floor(maxChars / 2)
  const start = Math.max(0, matchPos - half)
  const end = Math.min(text.length, start + maxChars)
  const adjustedStart = Math.max(0, end - maxChars)
  const prefix = adjustedStart > 0 ? '...' : ''
  const suffix = end < text.length ? '...' : ''
  return {
    text: `${prefix}${text.slice(adjustedStart, end)}${suffix}`,
    clipped: true,
  }
}

const extractSnippet = (
  content = '',
  query = '',
  { maxChars = 240, contextLines = 1 } = {},
) => {
  const normalized = String(content || '')
  const lines = normalized.split(/\r?\n/)
  const totalLines = lines.length
  const tokens = tokenizeQuery(query)

  if (normalized.length <= maxChars && totalLines <= contextLines * 2 + 1) {
    return {
      snippet: normalized,
      matchLine: 1,
      startLine: 1,
      endLine: totalLines,
      totalLines,
      truncated: false,
    }
  }

  let bestIdx = 0
  let bestHits = -1
  if (tokens.length > 0) {
    for (let i = 0; i < lines.length; i += 1) {
      const lower = lines[i].toLowerCase()
      let hits = 0
      for (const tok of tokens) {
        if (lower.includes(tok)) hits += 1
      }
      if (hits > bestHits) {
        bestHits = hits
        bestIdx = i
      }
    }
  }

  const startIdx = Math.max(0, bestIdx - contextLines)
  const endIdx = Math.min(totalLines - 1, bestIdx + contextLines)
  const slice = lines.slice(startIdx, endIdx + 1).join('\n')
  const { text, clipped } = clampWindowAroundMatch(slice, tokens, maxChars)
  const hasOmittedLines = startIdx > 0 || endIdx < totalLines - 1
  const prefix = startIdx > 0 && !text.startsWith('...') ? '...\n' : ''
  const suffix = endIdx < totalLines - 1 && !text.endsWith('...') ? '\n...' : ''

  return {
    snippet: `${prefix}${text}${suffix}`,
    matchLine: bestIdx + 1,
    startLine: startIdx + 1,
    endLine: endIdx + 1,
    totalLines,
    truncated: hasOmittedLines || clipped,
  }
}

module.exports = {
  tokenizeQuery,
  parseLinesSpec,
  sliceLines,
  extractSnippet,
}
