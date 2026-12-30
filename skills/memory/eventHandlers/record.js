#!/usr/bin/env node
const fs = require('node:fs')
const { parseArgs } = require('../lib/cli')
const { MemoryStore } = require('../lib/store')

const readStdin = () => {
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

const getNested = (obj, dotPath) => {
  let cur = obj
  for (const part of String(dotPath || '')
    .split('.')
    .filter(Boolean)) {
    if (cur === null || cur === undefined || typeof cur !== 'object')
      return undefined
    cur = cur[part]
  }
  return cur
}

const interpolate = (tpl, event) =>
  String(tpl || '').replace(/\{\{([^}]+)\}\}/g, (_, k) => {
    const key = k.trim()
    const direct = getNested(event, key)
    if (direct !== undefined && direct !== null) return String(direct)
    const fromPayload = getNested(event.payload || {}, key)
    if (fromPayload !== undefined && fromPayload !== null) {
      return String(fromPayload)
    }
    return ''
  })

const main = () => {
  const { flags } = parseArgs(process.argv.slice(2))
  const params = flags.params ? JSON.parse(String(flags.params)) : {}
  const rawEvt = readStdin().trim() || flags.event || '{}'
  const event = JSON.parse(rawEvt)

  const summary =
    interpolate(params.summary || '{{type}}: {{subject}}', event).trim() ||
    `${event.type || 'event'} recorded`
  const topic = interpolate(params.topic || 'events', event).trim() || 'events'
  const importance = Math.min(
    1,
    Math.max(0.1, Number(params.importance || 0.6) || 0.6),
  )

  const store = MemoryStore({
    ...(params.agent ? { agentName: String(params.agent) } : {}),
  })
  try {
    const entry = store.record({
      topic,
      summary,
      importance,
      source: `event:${event.type || 'unknown'}`,
      tags: ['event', ...(event.type ? [String(event.type)] : [])],
    })
    process.stdout.write(`${JSON.stringify({ ok: true, id: entry.id })}\n`)
  } finally {
    store.close()
  }
}

if (require.main === module) {
  main()
}

module.exports = { main, interpolate }
