const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { formatEntryModel, formatEntry } = require('../../src/session/formatter')

describe('session formatter structured model', () => {
  it('builds structured spans and collapsible blocks for assistant/tool/user entries', () => {
    const assistantEntry = {
      id: 'e1',
      type: 'message',
      timestamp: '2026-04-10T14:02:11.000Z',
      message: {
        role: 'assistant',
        model: 'claude-sonnet',
        usage: { totalTokens: 420 },
        content: [
          { type: 'thinking', thinking: 'Checking test failure' },
          {
            type: 'toolCall',
            name: 'bash',
            arguments: { command: 'yarn test' },
          },
          { type: 'text', text: 'All tests passed.' },
        ],
      },
    }

    const model = formatEntryModel(assistantEntry)
    assert.equal(model.kind, 'assistant')
    assert.equal(model.timestamp, '14:02:11')
    assert.ok(model.headerSpans.some((s) => s.text === 'ASSISTANT' && s.bold))
    assert.equal(model.blocks.length, 3)
    assert.equal(model.blocks[0].kind, 'thinking')
    assert.equal(model.blocks[0].collapsible, true)
    assert.equal(model.blocks[1].kind, 'toolCall')
    assert.equal(model.blocks[1].collapsible, true)
    assert.equal(model.blocks[2].kind, 'text')
    assert.equal(model.blocks[2].collapsible, false)

    const plain = formatEntry(assistantEntry, { plain: true })
    assert.ok(plain.includes('[14:02:11] ASSISTANT (claude-sonnet) [420 tok]'))
    assert.ok(plain.includes('thinking: Checking test failure'))
    assert.ok(plain.includes('tool:bash'))
    assert.ok(plain.includes('All tests passed.'))
  })

  it('marks toolResult blocks collapsible and preserves error styling', () => {
    const errTool = {
      id: 'e2',
      type: 'message',
      timestamp: '2026-04-10T14:02:12.000Z',
      message: {
        role: 'toolResult',
        toolName: 'bash',
        isError: true,
        content: [{ type: 'text', text: 'exit code 1' }],
      },
    }
    const model = formatEntryModel(errTool)
    assert.equal(model.kind, 'toolResult')
    assert.equal(model.isError, true)
    assert.ok(model.headerSpans.some((s) => s.fg === 'red'))
    assert.equal(model.blocks[0].collapsible, true)
  })
})
