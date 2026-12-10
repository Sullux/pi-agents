const clampText = (text = '', maxChars = 240) => {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, Math.max(0, maxChars - 3))}...`
}

const extractSnippet = (text = '', query = '', maxChars = 240) => {
  const lines = String(text || '').split(/\r?\n/)
  const tokens = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z0-9@._-]/g, ''))
    .filter((t) => t.length >= 2)

  let bestIdx = 0
  if (tokens.length > 0) {
    let bestHits = 0
    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase()
      const hits = tokens.reduce(
        (acc, tok) => (lower.includes(tok) ? acc + 1 : acc),
        0,
      )
      if (hits > bestHits) {
        bestHits = hits
        bestIdx = i
      }
    }
  }

  const start = Math.max(0, bestIdx - 1)
  const end = Math.min(lines.length, bestIdx + 2)
  const windowText = lines.slice(start, end).join(' ').trim()
  return {
    snippet: clampText(windowText || text, maxChars),
    lineCount: lines.length,
    snippetRange: `${start + 1}..${end}`,
  }
}

const sliceLines = (text = '', spec = null) => {
  const lines = String(text || '').split(/\r?\n/)
  if (!spec)
    return {
      text: String(text || ''),
      range: `1..${lines.length}`,
      totalLines: lines.length,
    }
  const match = String(spec)
    .trim()
    .match(/^(\d+)\.\.(\d+)$/)
  if (!match)
    throw new Error(`Invalid --lines range "${spec}" (expected start..end)`)
  const start = Math.max(1, Number(match[1]))
  const end = Math.min(lines.length, Math.max(start, Number(match[2])))
  return {
    text: lines.slice(start - 1, end).join('\n'),
    range: `${start}..${end}`,
    totalLines: lines.length,
  }
}

module.exports = {
  clampText,
  extractSnippet,
  sliceLines,
}
