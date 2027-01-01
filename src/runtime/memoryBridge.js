const os = require('node:os')
const path = require('node:path')
const { parseDurableMemories } = require('./compactionPolicy')

const MIDRUN_CONTINUATION_PREFIX = 'Context was compacted mid-task.'

const resolveMemoryBridgeDbPath = ({
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (env.PAGE_MEMORY_DB) return path.resolve(env.PAGE_MEMORY_DB)
  if (env.PAGE_AGENT_HOME) {
    return path.join(path.resolve(env.PAGE_AGENT_HOME), 'memory', 'memory.db')
  }
  return path.join(homeDir, '.config', 'page', 'memory.db')
}

const stripInjectedMemoryBlocks = (text = '') =>
  String(text || '')
    .replace(/\[Relevant Memory\][\s\S]*?\[\/Relevant Memory\]/g, '')
    .replace(/\[Reseeded Core Memory\][\s\S]*?\[\/Reseeded Core Memory\]/g, '')
    .trim()

const TRANSPORT_TAG_RE = /^\[([A-Z][A-Z0-9_-]*)(?:\s+[^\]]*|:\s*[^\]]*)\]$/
const HEADER_KV_RE = /^[A-Za-z][A-Za-z0-9_.-]*:\s*/

const parseTransportEnvelope = (text = '') => {
  const clean = stripInjectedMemoryBlocks(text)
  if (!clean) return { channel: '', body: '' }

  const lines = clean.split(/\r?\n/)
  const firstMatch = lines[0]?.trim().match(TRANSPORT_TAG_RE)
  if (!firstMatch) return { channel: '', body: clean }

  const blankIdx = lines.findIndex((line, idx) => idx > 0 && line.trim() === '')
  if (blankIdx === -1) {
    return { channel: firstMatch[1].toLowerCase(), body: clean }
  }

  const headerLines = lines.slice(1, blankIdx)
  const validHeader = headerLines.every(
    (line) => HEADER_KV_RE.test(line) || /^\s+-\s+/.test(line),
  )
  if (!validHeader) {
    return { channel: '', body: clean }
  }

  let body = lines
    .slice(blankIdx + 1)
    .join('\n')
    .replace(/\n---\nRoom Etiquette:[\s\S]*$/, '')
    .trim()

  if (!body) {
    return { channel: firstMatch[1].toLowerCase(), body: clean }
  }

  return {
    channel: firstMatch[1].toLowerCase(),
    body,
  }
}

const GENERIC_CONTEXT_TOKENS = new Set([
  'workspace',
  'default',
  'github',
  'email',
  'telegram',
  'rooms',
  'events',
  'timer',
  'agent',
  'sullux',
])

const PROMPT_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'by',
  'can',
  'continue',
  'do',
  'for',
  'from',
  'go',
  'good',
  'hi',
  'hello',
  'how',
  'i',
  'in',
  'is',
  'it',
  'looks',
  'me',
  'my',
  'no',
  'not',
  'of',
  'ok',
  'okay',
  'on',
  'or',
  'please',
  'proceed',
  'so',
  'sure',
  'thanks',
  'thank',
  'that',
  'the',
  'this',
  'to',
  'up',
  'we',
  'what',
  'when',
  'where',
  'why',
  'with',
  'yes',
  'you',
])

const extractMeaningfulTokens = (text = '', stopSet = PROMPT_STOP_WORDS) =>
  String(text || '')
    .split(/[^a-zA-Z0-9_./-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !stopSet.has(t.toLowerCase()))

const buildCompositeQuery = ({
  prompt = '',
  contextName = '',
  cwd = '',
  recentFiles = [],
} = {}) => {
  const { body } = parseTransportEnvelope(prompt)
  const promptTokens = extractMeaningfulTokens(body)
  if (promptTokens.length < 2 && recentFiles.length === 0) {
    return ''
  }

  const seen = new Set()
  const ordered = []
  const push = (tok) => {
    const clean = String(tok || '').trim()
    if (!clean) return
    const low = clean.toLowerCase()
    if (!seen.has(low)) {
      seen.add(low)
      ordered.push(clean)
    }
  }

  for (const tok of promptTokens.slice(0, 12)) push(tok)

  for (const filePath of recentFiles.slice(-4)) {
    push(path.basename(filePath))
  }

  if (cwd) {
    const base = path.basename(cwd)
    if (base && !GENERIC_CONTEXT_TOKENS.has(base.toLowerCase())) {
      push(base)
    }
  }

  for (const tok of extractMeaningfulTokens(
    contextName,
    GENERIC_CONTEXT_TOKENS,
  )) {
    push(tok)
  }

  return ordered.join(' ')
}

const selectImplicitHits = (
  rawHits = [],
  { injectedIds = new Set(), maxInjectHits = 4, maxEpisodes = 1 } = {},
) => {
  const fresh = rawHits.filter((hit) => !injectedIds.has(hit.id))
  if (fresh.length <= maxInjectHits && maxEpisodes >= maxInjectHits) {
    return fresh.slice(0, maxInjectHits)
  }

  const picked = []
  const deferredEpisodes = []
  let episodeCount = 0

  for (const hit of fresh) {
    if (picked.length >= maxInjectHits) break
    if (hit.kind === 'episode') {
      if (episodeCount < maxEpisodes) {
        picked.push(hit)
        episodeCount += 1
      } else {
        deferredEpisodes.push(hit)
      }
    } else {
      picked.push(hit)
    }
  }

  for (const ep of deferredEpisodes) {
    if (picked.length >= maxInjectHits) break
    picked.push(ep)
  }

  return picked
}

const formatMemoryBullet = (hit) => {
  const keyPart = hit.key ? ` | key=${hit.key}` : ''
  const text = String(hit.snippet || hit.content || '')
    .replace(/\s+/g, ' ')
    .trim()
  return `- [${hit.kind}${keyPart}] ${text}`
}

const formatRecallBlock = (
  hits = [],
  { maxChars = 1600, tag = 'Relevant Memory' } = {},
) => {
  if (!hits.length) return { content: '', selected: [] }
  const header = `[${tag}]`
  const footer =
    '(Use `memory get <key>` or `memory around <key>` for full details or timeline.)\n' +
    `[/${tag}]`

  const lines = [header]
  const selected = []
  let chars = header.length + footer.length + 4

  for (const hit of hits) {
    const line = formatMemoryBullet(hit)
    if (selected.length > 0 && chars + line.length + 1 > maxChars) {
      break
    }
    lines.push(line)
    selected.push(hit)
    chars += line.length + 1
  }

  if (!selected.length) return { content: '', selected: [] }
  lines.push(footer)
  return { content: lines.join('\n'), selected }
}

const condenseText = (text = '', maxChars = 400) => {
  const clean = stripInjectedMemoryBlocks(text).replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, Math.max(1, maxChars - 3))}...`
}

const detectAttendedHits = ({
  hits = [],
  assistantText = '',
  filesTouched = new Set(),
  explicitAttendedKeys = new Set(),
} = {}) => {
  const lowerReply = String(assistantText || '').toLowerCase()
  const fileBases = [...filesTouched].map((f) => path.basename(f).toLowerCase())
  const attended = []

  for (const hit of hits) {
    if (
      explicitAttendedKeys.has(hit.id) ||
      (hit.key && explicitAttendedKeys.has(hit.key))
    ) {
      attended.push(hit)
      continue
    }
    if (hit.key && hit.key.length >= 4) {
      if (lowerReply.includes(hit.key.toLowerCase())) {
        attended.push(hit)
        continue
      }
    }
    const lowerBody =
      `${hit.content || ''} ${(hit.tags || []).join(' ')}`.toLowerCase()
    if (
      fileBases.some((base) => base.length >= 5 && lowerBody.includes(base))
    ) {
      attended.push(hit)
    }
  }
  return attended
}

const MemoryBridge = ({
  store,
  now = Date.now,
  maxInjectTokens = 400,
  minImplicitScore = 0.25,
  maxInjectHits = 4,
  emitTelemetry = null,
} = {}) => {
  let sessionId = ''
  let contextName = ''
  let cwd = ''
  let compactionEpoch = 0
  let lastCompactionAt = 0
  let recentFiles = []
  let currentRun = null
  const injectedIds = new Set()
  const hintedErrorIds = new Set()

  const trackRecentFile = (filePath) => {
    const clean = String(filePath || '').trim()
    if (!clean) return
    recentFiles = [...recentFiles.filter((f) => f !== clean), clean].slice(-6)
  }

  const publish = (type, payload) => {
    const sink =
      typeof emitTelemetry === 'function'
        ? emitTelemetry
        : store?.publishTelemetry
    if (typeof sink === 'function') {
      Promise.resolve(sink({ type, version: '1.0.0', payload })).catch(() => {})
    }
  }

  const onSessionStart = ({
    sessionId: nextSessionId = '',
    sessionName = '',
    cwd: nextCwd = '',
    branchEntries = [],
  } = {}) => {
    sessionId = String(nextSessionId || '').trim()
    contextName = String(sessionName || '').trim()
    cwd = String(nextCwd || '').trim()
    recentFiles = []
    currentRun = null
    injectedIds.clear()
    hintedErrorIds.clear()

    let compactions = 0
    let latestTs = 0
    for (const entry of branchEntries || []) {
      if (entry?.type === 'compaction') {
        compactions += 1
        const parsed = Date.parse(entry.timestamp || '')
        if (Number.isFinite(parsed) && parsed > latestTs) {
          latestTs = parsed
        }
      }
    }
    compactionEpoch = compactions
    lastCompactionAt = latestTs
  }

  const onBeforeAgentStart = ({ prompt = '', messageType = 'user' } = {}) => {
    const cleanPrompt = stripInjectedMemoryBlocks(prompt)
    currentRun = {
      prompt: cleanPrompt,
      messageType,
      toolsUsed: new Set(),
      filesTouched: new Set(),
      explicitAttendedKeys: new Set(),
      injectedHits: [],
      lastAssistantText: '',
    }

    if (
      !cleanPrompt ||
      cleanPrompt.startsWith(MIDRUN_CONTINUATION_PREFIX) ||
      messageType === 'custom'
    ) {
      return null
    }

    const query = buildCompositeQuery({
      prompt: cleanPrompt,
      contextName,
      cwd,
      recentFiles,
    })
    if (!query) return null

    const excludeSessionSince = sessionId
      ? { sessionId, sinceMs: lastCompactionAt }
      : undefined

    const rawHits = store.search(query, {
      preferContext: contextName,
      mode: 'implicit',
      minScore: minImplicitScore,
      excludeSessionSince,
      snippetChars: 220,
      limit: Math.max(maxInjectHits * 3, 12),
    })

    const maxEpisodes = maxInjectHits >= 6 ? 2 : 1
    const freshHits = selectImplicitHits(rawHits, {
      injectedIds,
      maxInjectHits,
      maxEpisodes,
    })

    const { content, selected } = formatRecallBlock(freshHits, {
      maxChars: maxInjectTokens * 4,
      tag: 'Relevant Memory',
    })
    if (!selected.length) return null

    for (const hit of selected) {
      injectedIds.add(hit.id)
      currentRun.injectedHits.push(hit)
    }

    return { content, hits: selected }
  }

  const onToolResult = ({
    toolName = '',
    input = {},
    isError = false,
    resultText = '',
  } = {}) => {
    if (currentRun && toolName) {
      currentRun.toolsUsed.add(toolName)
    }
    const fileArg = input?.path || input?.file_path || input?.filePath
    if (fileArg) {
      const cleanPath = String(fileArg).trim()
      trackRecentFile(cleanPath)
      if (currentRun) currentRun.filesTouched.add(cleanPath)
    }

    if (toolName === 'bash' && typeof input?.command === 'string') {
      const memMatch = input.command.match(
        /\bmemory(?:\.js|\.sh)?\s+(?:get|touch|update)\s+([^\s'"]+)/,
      )
      if (memMatch && currentRun) {
        currentRun.explicitAttendedKeys.add(memMatch[1].trim())
      }
    }

    if (
      !isError ||
      (toolName !== 'bash' && toolName !== 'edit' && toolName !== 'write')
    ) {
      return null
    }

    const firstErrLine = String(resultText || '').split(/\r?\n/)[0] || ''
    const errQuery = [
      input?.command || '',
      fileArg ? path.basename(String(fileArg)) : '',
      firstErrLine,
    ]
      .join(' ')
      .trim()
    if (!errQuery) return null

    const hits = store.search(errQuery, {
      kind: 'pitfall',
      preferContext: contextName,
      mode: 'implicit',
      minScore: 0.4,
      snippetChars: 140,
      limit: 2,
    })

    const hit = hits.find(
      (h) => !hintedErrorIds.has(h.id) && !injectedIds.has(h.id),
    )
    if (!hit) return null

    hintedErrorIds.add(hit.id)
    if (currentRun) currentRun.injectedHits.push(hit)
    return `[Memory hint (${hit.key || hit.id}): ${String(
      hit.snippet || hit.content,
    )
      .replace(/\s+/g, ' ')
      .trim()}]`
  }

  const onTurnEnd = ({ message } = {}) => {
    if (!currentRun || !message || message.role !== 'assistant') return
    if (Array.isArray(message.content)) {
      const text = message.content
        .filter((b) => b?.type === 'text' && b.text)
        .map((b) => b.text)
        .join('\n')
      if (text.trim()) currentRun.lastAssistantText = text
    } else if (typeof message.content === 'string' && message.content.trim()) {
      currentRun.lastAssistantText = message.content
    }
  }

  const onAgentSettled = async ({
    aborted = false,
    sessionId: settledSessionId = '',
    entryId = '',
  } = {}) => {
    const run = currentRun
    currentRun = null
    if (!run) return { recorded: false, recalledCount: 0, attendedCount: 0 }

    const activeSid = String(settledSessionId || sessionId || '').trim()

    let recalledCount = 0
    if (run.injectedHits.length > 0) {
      recalledCount = await store.markRecalled(
        run.injectedHits.map((h) => h.id),
        { sessionId: activeSid, compactionEpoch },
      )
    }

    const attended = detectAttendedHits({
      hits: run.injectedHits,
      assistantText: run.lastAssistantText,
      filesTouched: run.filesTouched,
      explicitAttendedKeys: run.explicitAttendedKeys,
    })
    for (const hit of attended) {
      await store.touch(hit.id, 'attended-in-turn')
    }

    const { channel, body: promptBody } = parseTransportEnvelope(run.prompt)
    const cleanPrompt = condenseText(promptBody, 300)
    const cleanOutcome = condenseText(run.lastAssistantText, 500)
    const isTrivial =
      aborted ||
      cleanPrompt.length < 8 ||
      run.prompt.startsWith(MIDRUN_CONTINUATION_PREFIX) ||
      (!cleanOutcome && run.toolsUsed.size === 0)

    if (isTrivial) {
      return {
        recorded: false,
        recalledCount,
        attendedCount: attended.length,
      }
    }

    const fileBases = [...run.filesTouched].map((f) => path.basename(f))
    const toolList = [...run.toolsUsed]
    const promptPrefix = channel ? `Prompt (${channel})` : 'Prompt'
    const bodyLines = [
      `${promptPrefix}: ${cleanPrompt}`,
      ...(cleanOutcome ? [`Outcome: ${cleanOutcome}`] : []),
      ...(toolList.length || fileBases.length
        ? [
            `Tools/Files: ${[...toolList, ...fileBases].slice(0, 10).join(', ')}`,
          ]
        : []),
    ]

    const tags = [
      ...new Set(
        [...toolList, ...fileBases.slice(0, 4), ...(channel ? [channel] : [])]
          .map((t) => String(t).trim().toLowerCase())
          .filter(Boolean),
      ),
    ].slice(0, 6)

    const episode = await store.record({
      kind: 'episode',
      source: 'episode',
      context: contextName,
      tags,
      content: bodyLines.join('\n'),
      sessionId: activeSid,
      entryId: String(entryId || '').trim(),
      compactionEpoch,
    })

    publish('memory.episode.captured', {
      sessionId: activeSid,
      context: contextName,
      episodeId: episode.id,
      recalledCount,
      attendedCount: attended.length,
    })

    return {
      recorded: true,
      episodeId: episode.id,
      recalledCount,
      attendedCount: attended.length,
    }
  }

  const onSessionCompact = async ({
    summary = '',
    entryId = '',
    timestamp,
  } = {}) => {
    const cleanSummary = String(summary || '').trim()
    const parsedMemories = parseDurableMemories(cleanSummary)
    const distilledIds = []

    for (const mem of parsedMemories) {
      const saved = await store.record({
        key: mem.key || null,
        kind: mem.kind,
        tags: mem.tags,
        content: mem.content,
        context: contextName,
        source: 'compaction',
        sessionId,
        entryId: String(entryId || '').trim(),
        compactionEpoch,
      })
      distilledIds.push(saved.id)
    }

    let chapterId = null
    if (cleanSummary) {
      const chapter = await store.record({
        kind: 'episode',
        source: 'compaction',
        context: contextName,
        tags: ['compaction-chapter'],
        content: cleanSummary,
        sessionId,
        entryId: String(entryId || '').trim(),
        compactionEpoch,
      })
      chapterId = chapter.id
    }

    compactionEpoch += 1
    const parsedTs =
      typeof timestamp === 'number'
        ? timestamp
        : Number.isFinite(Number(timestamp)) && String(timestamp).trim() !== ''
          ? Number(timestamp)
          : Date.parse(String(timestamp || ''))
    lastCompactionAt =
      Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : now()
    injectedIds.clear()
    hintedErrorIds.clear()

    const candidates = store
      .search('', {
        preferContext: contextName,
        mode: 'implicit',
        snippetChars: 200,
        limit: 8,
      })
      .filter((h) => h.kind !== 'episode' && h.kind !== 'note')
      .slice(0, 3)

    const { content: reseedContent, selected } = formatRecallBlock(candidates, {
      maxChars: maxInjectTokens * 4,
      tag: 'Reseeded Core Memory',
    })
    for (const hit of selected) {
      injectedIds.add(hit.id)
    }

    publish('memory.distilled', {
      sessionId,
      context: contextName,
      distilledCount: distilledIds.length,
      distilledIds,
      chapterId,
      compactionEpoch,
      reseedCount: selected.length,
    })

    return {
      distilledCount: distilledIds.length,
      distilledIds,
      chapterId,
      compactionEpoch,
      lastCompactionAt,
      reseedContent,
      reseedIds: selected.map((h) => h.id),
    }
  }

  return {
    getState: () => ({
      sessionId,
      contextName,
      cwd,
      compactionEpoch,
      lastCompactionAt,
      injectedIds: [...injectedIds],
      recentFiles: [...recentFiles],
    }),
    onSessionStart,
    onBeforeAgentStart,
    onToolResult,
    onTurnEnd,
    onAgentSettled,
    onSessionCompact,
  }
}

module.exports = {
  MIDRUN_CONTINUATION_PREFIX,
  resolveMemoryBridgeDbPath,
  stripInjectedMemoryBlocks,
  parseTransportEnvelope,
  buildCompositeQuery,
  selectImplicitHits,
  formatRecallBlock,
  detectAttendedHits,
  MemoryBridge,
}
