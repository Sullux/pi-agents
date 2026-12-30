#!/usr/bin/env node
const { runCli } = require('../lib/cli')

runCli(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`${err?.message || err}\n`)
    process.exit(1)
  })
