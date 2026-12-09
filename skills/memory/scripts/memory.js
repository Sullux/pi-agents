#!/usr/bin/env node
const { MemoryCli } = require('../lib/cli')

MemoryCli()
  .run(process.argv.slice(2))
  .then((code) => process.exit(Number.isInteger(code) ? code : 0))
  .catch((err) => {
    console.error(`Error: ${err?.message || err}`)
    process.exit(1)
  })
