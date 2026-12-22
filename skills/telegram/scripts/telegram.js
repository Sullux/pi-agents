#!/usr/bin/env node
const { TelegramCli } = require('../lib/cli')

TelegramCli()
  .run(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((err) => {
    process.stderr.write(`Error: ${err.message}\n`)
    process.exitCode = 1
  })
