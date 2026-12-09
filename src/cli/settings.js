const formatValue = (val) => {
  if (val === null || val === undefined) return '(none)'
  if (Array.isArray(val)) return val.length ? val.join(', ') : '[]'
  if (typeof val === 'object') return JSON.stringify(val)
  return String(val)
}

const handleSetCommand = ({ positionals, loader, stdout, stderr }) => {
  const [agent, key, ...rest] = positionals
  if (!agent || !key || rest.length === 0) {
    stderr('Usage: page set <agent> <key> <value>')
    return 1
  }
  const value = rest.join(' ')
  try {
    const res = loader.setAgentSetting(agent, key, value)
    stdout(
      `Set ${agent}.${res.key} = ${formatValue(res.value)} (${res.filePath})`,
    )
    return 0
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }
}

const renderSimpleSettings = (resolved) => {
  const lines = [
    `name: ${formatValue(resolved.name)}`,
    `template: ${formatValue(resolved.template)}`,
    `model: ${formatValue(resolved.model)}`,
    `thinking: ${formatValue(resolved.thinking)}`,
    `home: ${formatValue(resolved.home)}`,
    `context: ${formatValue(resolved.context)}`,
    `cwd: ${formatValue(resolved.cwd)}`,
    `contextRoots: ${formatValue(resolved.contextRoots)}`,
    `skills: ${formatValue(resolved.skills)}`,
    `extensions: ${formatValue(resolved.extensions)}`,
    `instructions: ${formatValue(resolved.instructions)}`,
    `compaction.thresholdTokens: ${formatValue(resolved.compaction?.thresholdTokens)}`,
    `compaction.maxContextTokens: ${formatValue(resolved.compaction?.maxContextTokens)}`,
    `compaction.thresholdPercent: ${formatValue(resolved.compaction?.thresholdPercent)}`,
    `compaction.explicitMode: ${formatValue(resolved.compaction?.explicitMode)}`,
    `compaction.preserve: ${formatValue(resolved.compaction?.preserve)}`,
    `env: ${JSON.stringify(resolved.env || {})}`,
  ]
  return lines.join('\n')
}

const renderAllLineage = ({ resolved, provenance }) => {
  const simple = renderSimpleSettings(resolved)
  const lineageLines = ['', 'Lineage (outer -> inner):']
  for (const [key, steps] of Object.entries(provenance || {})) {
    lineageLines.push(`  ${key}:`)
    for (const step of steps) {
      lineageLines.push(
        `    - [${step.layer}] (${step.action}) ${formatValue(step.value)}  <- ${step.source}`,
      )
    }
  }
  return `${simple}\n${lineageLines.join('\n')}`
}

const handleSettingsCommand = ({
  positionals,
  flags,
  loader,
  stdout,
  stderr,
}) => {
  const [sub, agent] = positionals
  if (sub !== 'ls' && sub !== 'list') {
    stderr(
      'Usage: page settings ls [<agent>] [-a] [--model <m>] [--thinking <t>] [--json]',
    )
    return 1
  }

  let result
  try {
    result = loader.resolveAgentSettings(agent || null, flags)
  } catch (err) {
    stderr(`Error: ${err.message}`)
    return 1
  }

  if (flags.json) {
    stdout(
      JSON.stringify(flags.a || flags.all ? result : result.resolved, null, 2),
    )
    return 0
  }

  if (flags.a || flags.all) {
    stdout(renderAllLineage(result))
  } else {
    stdout(renderSimpleSettings(result.resolved))
  }
  return 0
}

module.exports = {
  handleSetCommand,
  handleSettingsCommand,
}
