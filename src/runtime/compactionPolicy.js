const DEFAULT_THRESHOLD_TOKENS = 225000
const DEFAULT_SAFETY_PERCENT = 80

const parsePreserveList = (raw) => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.map((item) => String(item).trim()).filter(Boolean)
      : []
  } catch {
    return []
  }
}

const resolvePercentFromEnv = ({
  env = process.env,
  modelId = '',
  provider = '',
  defaultPercent = DEFAULT_SAFETY_PERCENT,
} = {}) => {
  if (env.COMPACT_MODEL_OVERRIDES) {
    try {
      const overrides = JSON.parse(env.COMPACT_MODEL_OVERRIDES)
      for (const [key, val] of Object.entries(overrides)) {
        if (modelId.toLowerCase().includes(key.toLowerCase())) {
          return { percent: Number(val), explicit: true }
        }
      }
    } catch {}
  }

  const sanitized = modelId.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  const exact = env[`COMPACT_PERCENT_${sanitized}`]
  if (exact) return { percent: Number(exact), explicit: true }

  for (const [envKey, envVal] of Object.entries(env)) {
    if (
      envKey.startsWith('COMPACT_PERCENT_') &&
      envKey !== 'COMPACT_PERCENT_TOKENS'
    ) {
      const suffix = envKey
        .replace('COMPACT_PERCENT_', '')
        .toLowerCase()
        .replace(/_/g, '')
      const cleanModel = modelId.toLowerCase().replace(/[^a-z0-9]/g, '')
      if (suffix && cleanModel.includes(suffix)) {
        return { percent: Number(envVal), explicit: true }
      }
    }
  }

  if (env.PI_COMPACT_PERCENT || env.COMPACT_PERCENT) {
    return {
      percent: Number(env.PI_COMPACT_PERCENT || env.COMPACT_PERCENT),
      explicit: true,
    }
  }

  if (provider === 'qw') {
    return { percent: 20, explicit: false }
  }

  return { percent: defaultPercent, explicit: false }
}

const resolveCompactionPolicy = ({
  env = process.env,
  modelId = '',
  provider = '',
  reportedWindow = 0,
} = {}) => {
  const parsedMax = Number(env.COMPACT_MAX_CONTEXT_TOKENS)
  const maxContextTokens =
    Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : null
  const effectiveWindow = maxContextTokens || Number(reportedWindow) || 0

  const rawTokens = env.PI_COMPACT_TOKENS || env.COMPACT_TOKENS
  const parsedTokens = rawTokens ? Number(rawTokens) : NaN
  const hasExplicitTokens = Number.isFinite(parsedTokens) && parsedTokens > 0

  const { percent: thresholdPercent, explicit: hasExplicitPercent } =
    resolvePercentFromEnv({ env, modelId, provider })

  const explicitMode =
    env.COMPACT_EXPLICIT_MODE === 'percent' ||
    (env.COMPACT_EXPLICIT_MODE !== 'tokens' &&
      hasExplicitPercent &&
      !hasExplicitTokens)
      ? 'percent'
      : 'tokens'

  const thresholdTokens = hasExplicitTokens
    ? parsedTokens
    : DEFAULT_THRESHOLD_TOKENS

  const percentLimit =
    effectiveWindow > 0
      ? Math.round((effectiveWindow * thresholdPercent) / 100)
      : Infinity

  const effectiveLimitTokens =
    explicitMode === 'percent'
      ? percentLimit
      : Math.min(thresholdTokens, percentLimit)

  return {
    explicitMode,
    maxContextTokens,
    effectiveWindow,
    thresholdTokens,
    thresholdPercent,
    effectiveLimitTokens,
  }
}

const shouldTriggerCompaction = ({ tokens = 0, percent = 0, policy } = {}) => {
  if (!policy || !tokens || tokens <= 0) return false
  if (
    Number.isFinite(policy.effectiveLimitTokens) &&
    policy.effectiveLimitTokens > 0
  ) {
    return tokens >= policy.effectiveLimitTokens
  }
  if (policy.explicitMode === 'percent' && percent > 0) {
    return percent >= policy.thresholdPercent
  }
  return false
}

const isMidRunToolTurn = (message) => {
  if (!message || message.role !== 'assistant') return false
  if (message.stopReason === 'toolUse') return true
  if (Array.isArray(message.content)) {
    return message.content.some((block) => block?.type === 'toolCall')
  }
  return false
}

const DEFAULT_PRESERVE_ITEMS = [
  'Key domain decisions, schema/config updates, and completed or pending tasks.',
  'Exact file paths, symbol names, command outputs, and error messages.',
]

const buildCompactionSummaryPrompt = ({
  conversationText,
  previousSummary = '',
  preserveItems = [],
} = {}) => {
  const mergedPreserve = []
  for (const item of [...preserveItems, ...DEFAULT_PRESERVE_ITEMS]) {
    const clean = String(item || '').trim()
    if (clean && !mergedPreserve.includes(clean)) mergedPreserve.push(clean)
  }

  const preserveBlock = mergedPreserve
    .map((item, idx) => `${idx + 1}. ${item}`)
    .join('\n')

  const previousContext = previousSummary
    ? `\n\nPrevious session summary for context:\n${previousSummary}`
    : ''

  return `You are a concise conversation summarizer. Create a structured context checkpoint summary of this conversation.

PRESERVE:
${preserveBlock}

Use this format:
## Goal
[What is the user or agent trying to accomplish?]

## Active Context & State
- [Workspace, active references, claims/PRs/threads, or environment details if applicable]

## Progress
### Done
- [x] [Completed tasks]
### In Progress
- [ ] [Current work]
### Blocked
- [Blockers, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Next actions]

## Durable Memories
- [fact|preference|decision|pitfall] (key: optional.slug; tags: keyword1, keyword2, synonym3): [Concise standalone takeaway worth remembering after compaction, or omit if none]

${previousContext}

<conversation>
${conversationText}
</conversation>`
}

const DURABLE_MEMORY_RE =
  /^[-*]\s*\[(fact|preference|decision|pitfall)\]\s*(?:\(([^)]*)\))?\s*:?\s*(.+)$/i

const parseDurableMemories = (summaryText = '') => {
  const lines = String(summaryText || '').split(/\r?\n/)
  let inSection = false
  const results = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^#{2,3}\s+Durable Memories\b/i.test(trimmed)) {
      inSection = true
      continue
    }
    if (inSection && /^#{1,3}\s+/.test(trimmed)) {
      break
    }
    if (!inSection || !trimmed) continue

    const match = trimmed.match(DURABLE_MEMORY_RE)
    if (!match) continue

    const kind = match[1].toLowerCase()
    const meta = match[2] || ''
    const content = match[3].trim()
    if (!content || /^\[.*\]$/.test(content) || /^none\.?$/i.test(content)) {
      continue
    }

    let key = null
    let tags = []
    if (meta) {
      const keyMatch = meta.match(/\bkey\s*:\s*([^;]+)/i)
      if (keyMatch) {
        const cleanKey = keyMatch[1].trim()
        if (cleanKey && !/^optional/i.test(cleanKey)) {
          key = cleanKey
        }
      }
      const tagsMatch = meta.match(/\btags?\s*:\s*([^;]+)/i)
      if (tagsMatch) {
        tags = tagsMatch[1]
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      }
    }

    results.push({ kind, key, tags, content })
  }

  return results
}

module.exports = {
  DEFAULT_THRESHOLD_TOKENS,
  DEFAULT_SAFETY_PERCENT,
  parsePreserveList,
  resolveCompactionPolicy,
  shouldTriggerCompaction,
  isMidRunToolTurn,
  buildCompactionSummaryPrompt,
  parseDurableMemories,
}
