const defaultFs = require('node:fs')
const path = require('node:path')
const { findTemplateFile, readYamlFile } = require('../config/template')
const { toSlug } = require('../slug')

const scanTemplates = ({ searchDirs = [], fs = defaultFs }) => {
  const bySlug = new Map()
  for (const dir of searchDirs) {
    if (!dir || !fs.existsSync || !fs.existsSync(dir)) continue
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const fname = typeof entry === 'string' ? entry : entry.name
      if (!/\.(ya?ml)$/i.test(fname)) continue
      const name = fname.replace(/\.(ya?ml)$/i, '')
      const slug = toSlug(name)
      if (bySlug.has(slug)) continue
      const filePath = path.join(dir, fname)
      const loaded = readYamlFile({ fs, filePath })
      bySlug.set(slug, {
        slug,
        name,
        filePath,
        displayPath: loaded?.displayPath || filePath,
        extends: loaded?.data?.extends || null,
        data: loaded?.data || {},
      })
    }
  }
  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug))
}

const handleTemplatesCollection = ({
  verb,
  flags,
  loader,
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  if (verb !== 'list') {
    stderr('Usage: page templates list [--json]')
    return 1
  }
  const searchDirs = loader.getTemplateSearchDirs
    ? loader.getTemplateSearchDirs()
    : []
  const templates = scanTemplates({ searchDirs, fs })
  if (flags.json) {
    stdout(JSON.stringify({ searchDirs, templates }, null, 2))
    return 0
  }
  if (!templates.length) {
    stdout('No templates found.')
    return 0
  }
  stdout(
    templates
      .map(
        (t) =>
          `• ${t.slug}${t.extends ? ` (extends: ${t.extends})` : ''} -> ${t.displayPath}`,
      )
      .join('\n'),
  )
  return 0
}

const handleTemplateEntity = ({
  templateRef,
  verb,
  flags,
  loader,
  homeDir,
  fs = defaultFs,
  stdout,
  stderr,
}) => {
  if (verb !== 'get') {
    stderr(`Usage: page templates.${templateRef} get [--json]`)
    return 1
  }
  const searchDirs = loader.getTemplateSearchDirs
    ? loader.getTemplateSearchDirs()
    : []
  const filePath = findTemplateFile({
    fs,
    homeDir,
    templateRef,
    searchDirs,
  })
  const loaded = filePath
    ? readYamlFile({ fs, filePath })
    : scanTemplates({ searchDirs, fs }).find(
        (t) => t.slug === toSlug(templateRef),
      )

  if (!loaded) {
    stderr(`Template '${templateRef}' not found.`)
    return 1
  }

  const payload = {
    slug: toSlug(loaded.name || templateRef),
    name:
      loaded.name || path.basename(loaded.filePath).replace(/\.(ya?ml)$/i, ''),
    path: loaded.displayPath || loaded.filePath,
    data: loaded.data,
  }

  if (flags.json) {
    stdout(JSON.stringify(payload, null, 2))
    return 0
  }

  const lines = [
    `Template: ${payload.slug}`,
    `Path: ${payload.path}`,
    `YAML:\n${JSON.stringify(payload.data, null, 2)}`,
  ]
  stdout(lines.join('\n'))
  return 0
}

module.exports = {
  handleTemplatesCollection,
  handleTemplateEntity,
}
