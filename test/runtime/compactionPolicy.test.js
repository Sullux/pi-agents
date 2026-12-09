const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const {
  resolveCompactionPolicy,
  shouldTriggerCompaction,
  isMidRunToolTurn,
  buildCompactionSummaryPrompt,
  parseDurableMemories,
} = require('../../src/runtime/compactionPolicy')

describe('compactionPolicy (225K default, maxContextTokens, mid-run detection)', () => {
  it('defaults to 225000 tokens on large models and clamps to 80% on smaller models', () => {
    const big = resolveCompactionPolicy({ env: {}, reportedWindow: 1000000 })
    assert.equal(big.effectiveLimitTokens, 225000)
    assert.equal(
      shouldTriggerCompaction({ tokens: 224999, policy: big }),
      false,
    )
    assert.equal(shouldTriggerCompaction({ tokens: 225000, policy: big }), true)

    const small = resolveCompactionPolicy({ env: {}, reportedWindow: 128000 })
    assert.equal(small.effectiveLimitTokens, 102400)
    assert.equal(
      shouldTriggerCompaction({ tokens: 102400, policy: small }),
      true,
    )
  })

  it('honors virtual maxContextTokens and explicit percent vs token modes', () => {
    const cappedTokens = resolveCompactionPolicy({
      env: {
        COMPACT_MAX_CONTEXT_TOKENS: '512000',
        COMPACT_EXPLICIT_MODE: 'tokens',
      },
      reportedWindow: 1048576,
    })
    assert.equal(cappedTokens.effectiveWindow, 512000)
    assert.equal(cappedTokens.effectiveLimitTokens, 225000)

    const explicitPercent = resolveCompactionPolicy({
      env: {
        COMPACT_MAX_CONTEXT_TOKENS: '512000',
        COMPACT_PERCENT: '50',
        COMPACT_EXPLICIT_MODE: 'percent',
      },
      reportedWindow: 1048576,
    })
    assert.equal(explicitPercent.effectiveLimitTokens, 256000)
  })

  it('detects mid-run tool turns accurately', () => {
    assert.equal(
      isMidRunToolTurn({
        role: 'assistant',
        stopReason: 'toolUse',
        content: [{ type: 'toolCall', id: '1', name: 'bash' }],
      }),
      true,
    )
    assert.equal(
      isMidRunToolTurn({
        role: 'assistant',
        stopReason: 'stop',
        content: [{ type: 'text', text: 'Done!' }],
      }),
      false,
    )
  })

  it('merges capability preserve bullets into generalized compaction prompt', () => {
    const prompt = buildCompactionSummaryPrompt({
      conversationText: 'User: check repo',
      preserveItems: [
        'Active claim #42',
        'Exact file paths, symbol names, command outputs, and error messages.',
      ],
    })
    assert.ok(prompt.includes('## Active Context & State'))
    assert.ok(prompt.includes('## Durable Memories'))
    assert.ok(prompt.includes('Active claim #42'))
    assert.equal(prompt.match(/Exact file paths, symbol names/g).length, 1)
  })

  it('parses structured durable memories from compaction summaries', () => {
    const summary = `## Next Steps
1. Ship M2

## Durable Memories
- [preference] (key: style.prettier; tags: prettier, formatting, style): Use 80 printWidth with no semicolons
- [pitfall] (tags: git, worktree): Never run git add -A in multi-agent checkouts
- [fact] [None]

## Trailing Section
- [decision] Should not be parsed after Durable Memories closes`

    const parsed = parseDurableMemories(summary)
    assert.equal(parsed.length, 2)
    assert.deepEqual(parsed[0], {
      kind: 'preference',
      key: 'style.prettier',
      tags: ['prettier', 'formatting', 'style'],
      content: 'Use 80 printWidth with no semicolons',
    })
    assert.deepEqual(parsed[1], {
      kind: 'pitfall',
      key: null,
      tags: ['git', 'worktree'],
      content: 'Never run git add -A in multi-agent checkouts',
    })
  })
})
