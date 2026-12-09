#!/usr/bin/env node
const { CoordCli } = require('../lib/cli/coordCli')

CoordCli()
  .run(process.argv.slice(2))
  .then((code) => {
    process.exit(Number.isInteger(code) ? code : 0)
  })
  .catch((err) => {
    console.error(`Error: ${err?.message || err}`)
    process.exit(1)
  })
