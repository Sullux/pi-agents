const defaultFs = require('node:fs')
const path = require('node:path')
const { INPUT_CARET, THEME } = require('../theme')
const { getPropertyMeta } = require('../propertyRegistry')

const THINKING_CYCLE = ['(unset)', 'off', 'low', 'medium', 'high']

const formatProvenance = (rawProv) => {
  if (!rawProv) return ''
  if (typeof rawProv === 'string') return rawProv
  if (Array.isArray(rawProv) && rawProv.length) {
    const last = rawProv[rawProv.length - 1]
    if (last?.source) return path.basename(last.source)
    if (last?.layer) return String(last.layer)
  }
  if (typeof rawProv === 'object') {
    if (rawProv.source) return path.basename(rawProv.source)
    if (rawProv.layer) return String(rawProv.layer)
  }
  return ''
}

const getByDotPath = (obj, dotPath) => {
  const parts = String(dotPath).split('.').filter(Boolean)
  let cur = obj
  for (const p of parts) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = cur[p]
  }
  return cur
}

const isYamlFile = (file) =>
  Boolean(file?.path && /\.(ya?ml)$/i.test(file.path))

const formatVal = (val) => {
  if (val === undefined || val === null || val === '') return '(unset)'
  if (Array.isArray(val)) return val.length ? val.join(', ') : '[]'
  if (typeof val === 'object') return JSON.stringify(val)
  return String(val)
}

const parseFieldInput = (field, rawText) => {
  const trimmed = String(rawText ?? '').trim()
  if (!trimmed) return { unset: true }
  if (field.kind === 'number') {
    const num = Number(trimmed)
    if (!Number.isFinite(num)) {
      return { error: `${field.key} must be a number.` }
    }
    return { value: num }
  }
  if (field.kind === 'list') {
    if (trimmed === '[]') return { value: [] }
    return {
      value: trimmed
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    }
  }
  return { value: trimmed }
}

const applyListTokens = (base = [], tokens = []) => {
  const out = [...base]
  for (const raw of tokens) {
    const s = String(raw || '').trim()
    if (!s) continue
    if (s.startsWith('!')) {
      const target = s.slice(1)
      const idx = out.indexOf(target)
      if (idx >= 0) out.splice(idx, 1)
    } else if (s.startsWith('+')) {
      const target = s.slice(1)
      if (target && !out.includes(target)) out.push(target)
    } else if (!out.includes(s)) {
      out.push(s)
    }
  }
  return out
}

const computeInheritedListSet = ({ effective, key, excludeLayer }) => {
  const steps = Array.isArray(effective?.provenance?.[key])
    ? effective.provenance[key]
    : []
  let acc = []
  for (const step of steps) {
    if (step?.layer === excludeLayer) continue
    if (step?.action === 'replace' && Array.isArray(step.value)) {
      acc = [...step.value]
      continue
    }
    const vals = Array.isArray(step?.value)
      ? step.value
      : step?.value !== undefined && step?.value !== null
        ? [String(step.value)]
        : []
    if (step?.action === 'remove' || step?.action === 'exclude') {
      acc = acc.filter((x) => !vals.includes(x))
    } else {
      acc = applyListTokens(acc, vals)
    }
  }
  return new Set(acc)
}

const buildChecklistForField = ({
  field,
  picked,
  effective,
  runtime,
  host,
}) => {
  const localList = Array.isArray(field.localVal)
    ? field.localVal.map((v) => String(v).trim()).filter(Boolean)
    : []
  const supportsOverride = picked?.layer === 'agent' && field.key !== 'groups'
  const inheritedSet = supportsOverride
    ? computeInheritedListSet({
        effective,
        key: field.key,
        excludeLayer: 'agent',
      })
    : new Set()

  const buildOverrideState = (id) => {
    if (supportsOverride) {
      if (inheritedSet.has(id)) {
        return {
          inherited: true,
          allowOverride: true,
          state: localList.includes(`!${id}`) ? 'excluded' : 'inherited',
        }
      }
      const isAdded = localList.includes(`+${id}`) || localList.includes(id)
      return {
        inherited: false,
        allowOverride: true,
        state: isAdded ? 'added' : 'off',
      }
    }
    return {
      inherited: false,
      allowOverride: false,
      state: localList.includes(id) ? 'on' : 'off',
    }
  }

  const candidates = new Map()
  if (field.key === 'groups') {
    for (const g of runtime?.listAvailableGroups?.() || []) {
      candidates.set(g.slug, {
        id: g.slug,
        label: g.name && g.name !== g.slug ? `${g.name} (${g.slug})` : g.slug,
        detail: g.data?.description || '',
      })
    }
  } else if (field.key === 'resources') {
    const resMap = runtime?.listAvailableResources?.() || {}
    for (const [k, v] of Object.entries(resMap)) {
      candidates.set(k, { id: k, label: k, detail: String(v || '') })
    }
  } else if (field.key === 'skills') {
    for (const sk of runtime?.listAvailableSkills?.() || []) {
      candidates.set(sk.name, {
        id: sk.name,
        label: sk.name,
        detail: sk.description || '',
      })
    }
  } else if (field.key === 'peers') {
    candidates.set('*', {
      id: '*',
      label: '* (all discoverable)',
      detail: 'Allow all discoverable agents',
    })
    candidates.set('groups', {
      id: 'groups',
      label: 'groups (teammates)',
      detail: 'Allow agents sharing a group',
    })
    candidates.set('none', {
      id: 'none',
      label: 'none (block all)',
      detail: 'Reset/deny peer access unless explicitly listed after',
    })
    for (const ag of host?.listAgents?.() || []) {
      candidates.set(ag.slug, {
        id: ag.slug,
        label:
          ag.name && ag.name !== ag.slug ? `${ag.name} (${ag.slug})` : ag.slug,
        detail: ag.description || '',
      })
    }
  }

  for (const id of [
    ...inheritedSet,
    ...localList.map((s) => s.replace(/^[+!]/, '')),
  ]) {
    if (id && !candidates.has(id)) {
      candidates.set(id, { id, label: id, detail: '' })
    }
  }

  const items = Array.from(candidates.values()).map((c) => ({
    ...c,
    ...buildOverrideState(c.id),
  }))

  const serializeItems = (finalItems) => {
    if (!supportsOverride) {
      return finalItems
        .filter((it) => it.state === 'on' || it.state === 'added')
        .map((it) => it.id)
    }
    const tokens = []
    for (const it of finalItems) {
      if (it.inherited && it.state === 'excluded') tokens.push(`!${it.id}`)
      else if (!it.inherited && it.state === 'added') tokens.push(`+${it.id}`)
    }
    return tokens
  }

  return { items, supportsOverride, serializeItems }
}

const buildFieldRows = ({
  file,
  localData,
  effective,
  templates = [],
  pluginSettings = [],
}) => {
  const isAgentFile = file?.label === 'agent.yaml' || file?.layer === 'agent'
  const baseFields = [
    ...(isAgentFile
      ? [
          { key: 'name', kind: 'text' },
          { key: 'description', kind: 'text' },
          {
            key: 'enabled',
            kind: 'cycle',
            choices: ['(unset)', 'true', 'false'],
            asBool: true,
          },
          { key: 'idleTimeout', kind: 'text' },
        ]
      : []),
    {
      key: 'template',
      kind: 'cycle',
      choices: ['(unset)', ...templates.filter((t) => t !== '(none)')],
    },
    { key: 'model', kind: 'model' },
    { key: 'thinking', kind: 'cycle', choices: THINKING_CYCLE },
    { key: 'cwd', kind: 'text' },
    { key: 'groups', kind: 'checklist' },
    {
      key: 'discoverable',
      kind: 'cycle',
      choices: ['(unset)', 'true', 'false'],
      asBool: true,
    },
    { key: 'peers', kind: 'checklist' },
    ...(isAgentFile
      ? pluginSettings.map((s) => ({
          key: s.key,
          kind: 'pluginToggle',
          setting: s,
        }))
      : []),
    { key: 'resources', kind: 'checklist' },
    { key: 'prompts', kind: 'list' },
    { key: 'compaction.thresholdTokens', kind: 'number' },
    { key: 'compaction.thresholdPercent', kind: 'number' },
    { key: 'compaction.maxContextTokens', kind: 'number' },
    { key: 'skills', kind: 'checklist' },
    { key: 'instructions', kind: 'list' },
  ]

  return baseFields.map((f) => {
    const meta = getPropertyMeta(f.key, {
      label: f.setting?.label,
      description: f.setting?.description,
    })
    if (f.kind === 'pluginToggle') {
      return {
        ...f,
        label: meta.label,
        description: meta.description,
        example: meta.example,
      }
    }
    const localVal = getByDotPath(localData, f.key)
    const isLocal = localVal !== undefined
    const effVal = getByDotPath(effective?.resolved || {}, f.key)
    const prov = formatProvenance(
      effective?.provenance?.[f.key] ||
        effective?.provenance?.[f.key.split('.')[0]],
    )
    return {
      ...f,
      label: meta.label,
      description: meta.description,
      example: meta.example,
      localVal,
      isLocal,
      effVal,
      prov,
    }
  })
}

const ConfigBuiltinPlugin =
  ({ runtime, fs = defaultFs }) =>
  (host) => {
    let cursor = 0
    let fieldCursor = 0
    let subPane = 'files' // 'files' | 'fields'
    let rawMode = false
    let editingKey = null
    let editingText = ''

    const getFiles = (scope) => runtime?.listScopeConfigFiles?.(scope) || []

    const getFields = (picked, scope) => {
      if (!isYamlFile(picked)) return []
      const localData = runtime?.readYamlMapping?.(picked.path) || {}
      const effective = runtime?.resolveEffectiveSettings?.(scope) || {
        resolved: {},
        provenance: {},
      }
      const templates = runtime?.listAvailableTemplates?.() || []
      const pluginSettings =
        picked?.layer === 'agent' &&
        picked?.group !== 'inherited' &&
        scope?.agent?.slug
          ? host.getAgentSettings?.(scope) || []
          : []
      return buildFieldRows({
        file: picked,
        localData,
        effective,
        templates,
        pluginSettings,
      })
    }

    const readPreview = (filePath) => {
      if (!filePath || !fs.existsSync?.(filePath)) {
        return '(file does not exist yet — press [e] to create & open in editor)'
      }
      try {
        const raw = fs.readFileSync(filePath, 'utf8')
        return raw.slice(0, 8000) || '(empty file)'
      } catch (err) {
        return `Error reading file: ${err.message}`
      }
    }

    const startEditingField = (field) => {
      editingKey = field.key
      editingText = field.isLocal
        ? Array.isArray(field.localVal)
          ? field.localVal.join(', ')
          : String(field.localVal ?? '')
        : ''
      host.enterEditMode?.('configFieldInput', {
        onCancel: () => {
          editingKey = null
          editingText = ''
        },
      })
      host.redraw()
    }

    const commitFieldEdit = async (picked, field, rawText) => {
      const parsed = parseFieldInput(field, rawText)
      editingKey = null
      editingText = ''
      host.exitEditMode?.()
      if (parsed.error) {
        host.notify?.(parsed.error, 'error')
        host.redraw()
        return
      }
      await runtime?.patchYamlFile?.({
        filePath: picked.path,
        dotPath: field.key,
        value: parsed.value,
        unset: Boolean(parsed.unset),
      })
      host.redraw()
    }

    const cycleOrEditField = async (picked, field, scope) => {
      if (!picked || !field) return
      if (field.kind === 'checklist' && host.openChecklistPicker) {
        const effective = runtime?.resolveEffectiveSettings?.(scope) || {
          resolved: {},
          provenance: {},
        }
        const { items, supportsOverride, serializeItems } =
          buildChecklistForField({
            field,
            picked,
            effective,
            runtime,
            host,
          })
        host.openChecklistPicker({
          title: `${field.label || field.key} (${picked.label})`,
          subtitle: supportsOverride
            ? '[x] inherited  [+] +added  [!] !excluded'
            : 'Toggle items with [Space], save with [Enter]',
          items,
          onConfirm: async (finalItems) => {
            const nextVal = serializeItems(finalItems)
            await runtime?.patchYamlFile?.({
              filePath: picked.path,
              dotPath: field.key,
              value: nextVal,
              unset: nextVal.length === 0,
            })
          },
        })
        return
      }
      if (field.kind === 'model' && host.openModelPicker) {
        host.openModelPicker({
          title: `Config (${picked.label}) — Select Model`,
          initialValue: field.isLocal ? String(field.localVal || '') : '',
          allowUnset: true,
          onSelect: async (val) => {
            await runtime?.patchYamlFile?.({
              filePath: picked.path,
              dotPath: field.key,
              value: val,
              unset: !val,
            })
            host.redraw()
          },
        })
        return
      }
      if (field.kind === 'pluginToggle') {
        const msg = await field.setting?.toggle?.()
        if (msg) host.notify?.(String(msg), 'ok')
        host.redraw()
        return
      }
      if (field.kind === 'cycle') {
        const choices = field.choices || THINKING_CYCLE
        const curStr = field.isLocal ? String(field.localVal) : '(unset)'
        const idx = choices.indexOf(curStr)
        const nextVal = choices[(idx + 1) % choices.length]
        const writeVal = field.asBool
          ? nextVal === 'true'
            ? true
            : nextVal === 'false'
              ? false
              : nextVal
          : nextVal
        await runtime?.patchYamlFile?.({
          filePath: picked.path,
          dotPath: field.key,
          value: writeVal,
          unset: nextVal === '(unset)',
        })
        host.redraw()
        return
      }
      startEditingField(field)
    }

    return {
      id: 'config',
      name: 'Config',
      icon: { text: '⚙ ' },
      scopes: ['profile', 'agent', 'context'],

      onScopeChange: () => {
        cursor = 0
        fieldCursor = 0
        subPane = 'files'
        editingKey = null
        editingText = ''
      },

      renderBadge: ({ height, selected, scope }) => {
        const files = getFiles(scope)
        const existing = files.filter((f) => f.exists).length
        return {
          type: 'layout',
          direction: 'vertical',
          height,
          bg: selected ? THEME.cardBg : undefined,
          inner: [
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                { type: 'text', text: '⚙ ', fg: THEME.magenta, width: 2 },
                {
                  type: 'text',
                  text: 'Config',
                  fg: selected ? THEME.accent : THEME.fg,
                  bold: selected,
                  width: 'fill',
                },
                { type: 'text', text: `${existing}`, fg: THEME.muted },
              ],
            },
            ...(height >= 3
              ? [
                  {
                    type: 'text',
                    text: `  ${existing}/${files.length} YAML & AGENTS.md`,
                    fg: THEME.muted,
                  },
                  {
                    type: 'text',
                    text: '  [Enter] edit fields  [e] $EDITOR',
                    fg: THEME.muted,
                  },
                ]
              : []),
          ],
        }
      },

      renderMain: ({ scope }) => {
        const files = getFiles(scope)
        const clamped = Math.min(Math.max(0, files.length - 1), cursor)
        const picked = files[clamped] || null
        const yamlSelected = isYamlFile(picked) && !rawMode
        const fields = yamlSelected ? getFields(picked, scope) : []
        const clampedField = Math.min(
          Math.max(0, fields.length - 1),
          fieldCursor,
        )

        const headerHint = yamlSelected
          ? subPane === 'fields'
            ? '[j/k] [Space/Enter:edit] [?:help] [u:unset] [r:raw] [e:$EDITOR] [h/Esc:files] '
            : '[j/k:file] [Enter/→:edit fields] [r:raw] [e:$EDITOR] '
          : '[j/k:file] [r:fields] [e/Space:$EDITOR] '

        return {
          type: 'layout',
          direction: 'vertical',
          height: 'fill',
          inner: [
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              bg: THEME.headerBg,
              inner: [
                {
                  type: 'text',
                  text: ` Config (${scope.agent?.slug || scope.profile || 'profile'})`,
                  fg: THEME.magenta,
                  bold: true,
                  width: 'fill',
                },
                {
                  type: 'text',
                  text: headerHint,
                  fg: THEME.muted,
                },
              ],
            },
            {
              type: 'layout',
              direction: 'horizontal',
              height: 'fill',
              inner: [
                {
                  type: 'scroll',
                  id: 'configFilesScroll',
                  width: '36%',
                  height: 'fill',
                  inner: [
                    {
                      type: 'layout',
                      direction: 'vertical',
                      padding: [1, 0, 1, 0],
                      inner: files.length
                        ? (() => {
                            const rows = []
                            let lastGroup = null
                            files.forEach((f, idx) => {
                              const grp = f.group || 'local'
                              if (grp !== lastGroup) {
                                lastGroup = grp
                                if (rows.length) {
                                  rows.push({
                                    type: 'text',
                                    text: '',
                                    height: 1,
                                  })
                                }
                                rows.push({
                                  type: 'text',
                                  text:
                                    grp === 'local'
                                      ? ' ── Local ──'
                                      : ' ── Inherited ──',
                                  fg:
                                    grp === 'local' ? THEME.cyan : THEME.muted,
                                  bold: grp === 'local',
                                })
                              }
                              const sel = idx === clamped
                              const indent = grp === 'local' ? ' ' : '   '
                              rows.push({
                                type: 'text',
                                text: `${indent}${sel && subPane === 'files' ? '▸ ' : sel ? '• ' : '  '}[${f.layer}] ${f.label}${f.exists ? '' : ' (new)'}`,
                                fg: sel
                                  ? THEME.accent
                                  : f.exists
                                    ? grp === 'local'
                                      ? THEME.fg
                                      : THEME.muted
                                    : THEME.muted,
                                bg: sel ? THEME.cardBg : undefined,
                                bold: sel,
                                onClick: () => {
                                  cursor = idx
                                  fieldCursor = 0
                                  subPane = 'files'
                                  editingKey = null
                                  host.redraw()
                                },
                              })
                            })
                            return rows
                          })()
                        : [
                            {
                              type: 'text',
                              text: '  (no config files)',
                              fg: THEME.muted,
                            },
                          ],
                    },
                  ],
                },
                {
                  type: 'scroll',
                  id: 'configPreviewScroll',
                  width: 'fill',
                  height: 'fill',
                  inner: [
                    {
                      type: 'layout',
                      direction: 'vertical',
                      padding: [1, 0, 1, 0],
                      inner: picked
                        ? [
                            {
                              type: 'text',
                              text: `${picked.path}${yamlSelected ? '  [Fields]' : ''}`,
                              fg: THEME.cyan,
                              bold: true,
                            },
                            { type: 'text', text: '', height: 1 },
                            ...(yamlSelected
                              ? fields.map((f, idx) => {
                                  const sel =
                                    subPane === 'fields' && idx === clampedField
                                  if (editingKey === f.key) {
                                    return {
                                      type: 'layout',
                                      direction: 'horizontal',
                                      height: 1,
                                      bg: THEME.cardBg,
                                      inner: [
                                        {
                                          type: 'text',
                                          text: `▸ ${f.key.padEnd(28)} `,
                                          fg: THEME.green,
                                          bold: true,
                                        },
                                        {
                                          type: 'input',
                                          id: 'configFieldInput',
                                          width: 'fill',
                                          caret: INPUT_CARET,
                                          value: editingText,
                                          placeholder:
                                            f.kind === 'list'
                                              ? 'comma-separated (blank to unset)'
                                              : 'value (blank to unset)',
                                          placeholderStyle: {
                                            fg: THEME.muted,
                                            italic: true,
                                          },
                                          fg: THEME.fg,
                                          bg: THEME.panelBg,
                                          onChange: (_ctx, { value }) => {
                                            editingText = value
                                          },
                                          onSubmit: (_ctx, { value }) => {
                                            commitFieldEdit(picked, f, value)
                                          },
                                        },
                                      ],
                                    }
                                  }
                                  const isPluginToggle =
                                    f.kind === 'pluginToggle'
                                  const valText = isPluginToggle
                                    ? `${f.setting?.value ? 'true' : 'false'}${f.setting?.statusText ? `  (${f.setting.statusText})` : ''}`
                                    : f.isLocal
                                      ? formatVal(f.localVal)
                                      : f.effVal !== undefined
                                        ? `${formatVal(f.effVal)}  (inherited${f.prov ? `: ${f.prov}` : ''})`
                                        : '(unset)'
                                  const valFg = isPluginToggle
                                    ? f.setting?.value
                                      ? THEME.green
                                      : THEME.muted
                                    : f.isLocal
                                      ? THEME.green
                                      : THEME.muted
                                  return {
                                    type: 'layout',
                                    direction: 'horizontal',
                                    height: 1,
                                    bg: sel ? THEME.cardBg : undefined,
                                    onClick: () => {
                                      subPane = 'fields'
                                      fieldCursor = idx
                                      cycleOrEditField(picked, f, scope)
                                    },
                                    inner: [
                                      {
                                        type: 'text',
                                        text: `${sel ? '▸ ' : '  '}${String(f.label || f.key).padEnd(28)} `,
                                        fg: sel ? THEME.accent : THEME.fg,
                                        bold: sel,
                                      },
                                      {
                                        type: 'text',
                                        text: valText,
                                        fg: valFg,
                                        width: 'fill',
                                      },
                                    ],
                                  }
                                })
                              : [
                                  {
                                    type: 'text',
                                    wrap: true,
                                    text: readPreview(picked.path),
                                    fg: THEME.fg,
                                  },
                                ]),
                          ]
                        : [],
                    },
                  ],
                },
              ],
            },
          ],
        }
      },

      onKey: (stroke, _ev, scope) => {
        const files = getFiles(scope)
        const clamped = Math.min(Math.max(0, files.length - 1), cursor)
        const picked = files[clamped] || null
        const yamlSelected = isYamlFile(picked) && !rawMode
        const fields = yamlSelected ? getFields(picked, scope) : []

        if (stroke === 'r') {
          rawMode = !rawMode
          if (rawMode) subPane = 'files'
          return true
        }
        if (stroke === 'e') {
          if (picked) host.openInEditor?.(picked.path)
          return true
        }

        if (subPane === 'fields' && yamlSelected) {
          if (stroke === 'j' || stroke === 'down') {
            fieldCursor = Math.min(
              Math.max(0, fields.length - 1),
              fieldCursor + 1,
            )
            return true
          }
          if (stroke === 'k' || stroke === 'up') {
            fieldCursor = Math.max(0, fieldCursor - 1)
            return true
          }
          if (stroke === 'space' || stroke === 'enter') {
            const f = fields[Math.min(fields.length - 1, fieldCursor)]
            if (f) cycleOrEditField(picked, f, scope)
            return true
          }
          if (stroke === '?') {
            const f = fields[Math.min(fields.length - 1, fieldCursor)]
            if (f && host.openPropertyHelp) {
              const curVal =
                f.kind === 'pluginToggle'
                  ? `${f.setting?.value ? 'true' : 'false'}${f.setting?.statusText ? ` (${f.setting.statusText})` : ''}`
                  : f.isLocal
                    ? formatVal(f.localVal)
                    : formatVal(f.effVal)
              host.openPropertyHelp({
                key: f.key,
                label: f.label || f.key,
                description: f.description,
                example: f.example,
                currentValue: curVal,
              })
              return true
            }
          }
          if (stroke === 'u' || stroke === 'backspace' || stroke === 'delete') {
            const f = fields[Math.min(fields.length - 1, fieldCursor)]
            if (f?.kind === 'pluginToggle') {
              if (f.setting?.value) {
                Promise.resolve(f.setting.toggle(false)).then((msg) => {
                  if (msg) host.notify?.(String(msg), 'ok')
                  host.redraw()
                })
              }
              return true
            }
            if (f && picked) {
              runtime?.patchYamlFile?.({
                filePath: picked.path,
                dotPath: f.key,
                unset: true,
              })
            }
            return true
          }
          if (stroke === 'h' || stroke === 'left' || stroke === 'escape') {
            subPane = 'files'
            return true
          }
          return false
        }

        if (stroke === 'j' || stroke === 'down') {
          cursor = Math.min(Math.max(0, files.length - 1), cursor + 1)
          fieldCursor = 0
          return true
        }
        if (stroke === 'k' || stroke === 'up') {
          cursor = Math.max(0, cursor - 1)
          fieldCursor = 0
          return true
        }
        if (
          (stroke === 'space' ||
            stroke === 'enter' ||
            stroke === 'l' ||
            stroke === 'right') &&
          picked
        ) {
          if (yamlSelected) {
            subPane = 'fields'
            fieldCursor = 0
          } else {
            host.openInEditor?.(picked.path)
          }
          return true
        }
        return false
      },

      actions: [
        {
          id: 'config.openEditor',
          title: 'Config: Open Selected File in Editor',
          keyContext: 'plugin:config',
          defaultKey: 'e',
          run: () => {
            const files = getFiles(host.getScope())
            const picked = files[cursor]
            if (picked) host.openInEditor?.(picked.path)
          },
        },
        {
          id: 'config.toggleRaw',
          title: 'Config: Toggle Fields / Raw YAML View',
          keyContext: 'plugin:config',
          defaultKey: 'r',
          run: () => {
            rawMode = !rawMode
            if (rawMode) subPane = 'files'
            host.redraw()
          },
        },
      ],
    }
  }

module.exports = {
  ConfigBuiltinPlugin,
  isYamlFile,
  parseFieldInput,
  buildFieldRows,
}
