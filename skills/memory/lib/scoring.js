const MS_PER_DAY = 86_400_000

const EXPLICIT_KIND_WEIGHTS = {
  pitfall: 1.15,
  decision: 1.1,
  preference: 1.1,
  fact: 1.05,
  note: 1.0,
  episode: 0.95,
}

const IMPLICIT_KIND_WEIGHTS = {
  pitfall: 1.25,
  decision: 1.2,
  preference: 1.18,
  fact: 1.1,
  note: 0.95,
  episode: 0.72,
}

const normalizeBm25 = (rawBm25) => {
  if (rawBm25 === null || rawBm25 === undefined) {
    return 0.35
  }
  const magnitude = Math.abs(Number(rawBm25) || 0)
  return magnitude / (0.5 + magnitude)
}

const recencyScore = (row, nowMs, halfLifeDays = 14) => {
  const anchorTs = Math.max(
    Number(row.updatedAt || 0),
    Number(row.lastUsefulAt || 0),
    Number(row.createdAt || 0),
  )
  if (!anchorTs) return 0.5
  const ageDays = Math.max(0, (nowMs - anchorTs) / MS_PER_DAY)
  return Math.exp(-ageDays / Math.max(1, halfLifeDays))
}

const repetitionScore = (row) => {
  const useful = Math.max(0, Number(row.usefulCount || 0))
  const recalls = Math.max(0, Number(row.recallCount || 0))
  const weighted = useful * 2 + recalls * 0.5
  return Math.min(1, Math.log1p(weighted) / Math.log1p(20))
}

const scoreMemory = (
  row,
  {
    hasQuery = true,
    rawBm25 = null,
    nowMs = Date.now(),
    mode = 'explicit',
    preferContext = '',
    halfLifeDays = 14,
  } = {},
) => {
  const match = hasQuery ? normalizeBm25(rawBm25) : 0
  const recency = recencyScore(row, nowMs, halfLifeDays)
  const repetition = repetitionScore(row)
  const weights =
    mode === 'implicit' ? IMPLICIT_KIND_WEIGHTS : EXPLICIT_KIND_WEIGHTS
  const kindWeight = weights[row.kind] ?? 1.0
  const confidence = Math.min(1.5, Math.max(0.2, Number(row.confidence ?? 1.0)))
  const contextAffinity = !preferContext
    ? 1.0
    : row.context === preferContext
      ? 1.15
      : !row.context
        ? 1.0
        : 0.82

  const base = hasQuery
    ? match * 0.58 + recency * 0.22 + repetition * 0.2
    : recency * 0.65 + repetition * 0.35

  const total = Number(
    (base * kindWeight * confidence * contextAffinity).toFixed(4),
  )

  return {
    total,
    breakdown: {
      match: Number(match.toFixed(4)),
      recency: Number(recency.toFixed(4)),
      repetition: Number(repetition.toFixed(4)),
      kindWeight,
      confidence,
      contextAffinity,
    },
  }
}

module.exports = {
  EXPLICIT_KIND_WEIGHTS,
  IMPLICIT_KIND_WEIGHTS,
  normalizeBm25,
  recencyScore,
  repetitionScore,
  scoreMemory,
}
