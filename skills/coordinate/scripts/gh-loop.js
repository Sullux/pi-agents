#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { parseArgs } = require('../lib/cli/parseArgs')
const { GitHubClient } = require('../lib/github')
const { GhLoop } = require('../lib/loop/gh')
const { createCliDispatch } = require('../lib/loop/dispatch')
const { CodeCurrency } = require('../lib/loop/code-currency')

const normalizeRepoUrl = (repo) => {
  if (repo.includes('://') || repo.startsWith('git@')) return repo
  if (repo.includes('/')) return `git@github.com:${repo}.git`
  return repo
}

const main = async () => {
  const { positionals, flags } = parseArgs(process.argv.slice(2))
  const [agent, repo] = positionals
  if (!agent || !repo || flags.help || flags.h) {
    console.error(
      'Usage: gh-loop <agent> <owner/repo> [--cwd <path>] [--context "<name>"] [--steering "<msg>"] [--max-cycles <n>]',
    )
    return flags.help || flags.h ? 0 : 1
  }

  const targetCwd = flags.cwd ? path.resolve(flags.cwd) : process.cwd()
  if (!fs.existsSync(targetCwd)) {
    if (flags.clone) {
      fs.mkdirSync(path.dirname(targetCwd), { recursive: true })
      execFileSync('git', ['clone', normalizeRepoUrl(repo), targetCwd], {
        stdio: 'inherit',
      })
    } else {
      console.error(`Error: Working directory does not exist: ${targetCwd}`)
      return 1
    }
  }

  const contextName = flags.context || `GitHub: ${repo}`
  const github = GitHubClient({ repo, cwd: targetCwd })
  const dispatchImpl = createCliDispatch({
    agent,
    contextName,
    pageBin: flags['page-bin'] || 'page',
  })

  console.log(`[gh-loop] Starting GitHub loop for '${agent}' on ${repo}...`)
  console.log(`[gh-loop] Context: ${contextName} (${targetCwd})`)

  const loop = GhLoop({
    github,
    agent,
    repo,
    steering: flags.steering || '',
    dispatchImpl,
    codeCurrency: CodeCurrency(),
    log: console.log,
  })

  const maxCycles = flags['max-cycles'] ? Number(flags['max-cycles']) : Infinity
  const res = await loop.run({ maxCycles })
  return res.stopped ? 0 : 1
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`Error: ${err?.message || err}`)
      process.exit(1)
    })
}

module.exports = {
  main,
  normalizeRepoUrl,
}
