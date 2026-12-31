const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const {
  formatEpochDate,
  parseDateInput,
  renderDateInputRow,
} = require('../../src/tui/dateField')

describe('TUI dateField control helpers', () => {
  it('formats epoch ms year-first with optional time and explicit timezone', () => {
    const sampleMs = 1798711936822 // 2026-12-31T10:12:16.822Z
    assert.equal(
      formatEpochDate(sampleMs, { timeZone: 'America/New_York' }),
      '2026-12-31 05:12',
    )
    assert.equal(
      formatEpochDate(sampleMs, {
        includeTime: false,
        timeZone: 'America/New_York',
      }),
      '2026-12-31',
    )
    assert.equal(
      formatEpochDate(sampleMs, { timeZone: 'UTC' }),
      '2026-12-31 10:12',
    )
    assert.equal(formatEpochDate(null), '')
    assert.equal(formatEpochDate('not-a-date'), '')
  })

  it('parses YYYY-MM-DD and YYYY-MM-DD HH:MM cleanly without UTC day-shift bugs', () => {
    const dateOnlyNy = parseDateInput('2026-12-31', {
      timeZone: 'America/New_York',
    })
    assert.equal(dateOnlyNy.ok, true)
    assert.equal(
      formatEpochDate(dateOnlyNy.value, { timeZone: 'America/New_York' }),
      '2026-12-31 00:00',
    )

    const dtNy = parseDateInput('2026-12-31 05:12', {
      timeZone: 'America/New_York',
    })
    assert.equal(dtNy.ok, true)
    assert.equal(
      formatEpochDate(dtNy.value, { timeZone: 'UTC' }),
      '2026-12-31 10:12',
    )

    const localOnly = parseDateInput('2026-12-31')
    assert.equal(localOnly.ok, true)
    assert.equal(formatEpochDate(localOnly.value), '2026-12-31 00:00')

    assert.deepEqual(parseDateInput('   '), { ok: true, value: null })
    assert.equal(parseDateInput('2026-02-30').ok, false)
    assert.equal(parseDateInput('2026-12-31 25:00').ok, false)
    assert.equal(parseDateInput('not-a-date').ok, false)
  })

  it('renders a standard TUI date input row with timezone hint', () => {
    const row = renderDateInputRow({
      label: 'Start Date',
      value: '2026-12-31 05:12',
      inputId: 'dtInput',
      active: true,
      timeZone: 'America/New_York',
    })
    assert.equal(row.type, 'layout')
    assert.equal(row.inner[1].id, 'dtInput')
    assert.equal(row.inner[2].text, ' [America/New_York]')
  })
})
