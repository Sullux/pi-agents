const { THEME } = require('../../theme')
const {
  INPUT_CARET,
  formatFieldDisplay,
  parseFieldState,
} = require('./envField')
const { renderResourceForm } = require('./listView')

const renderAddPromptBar = ({ promptForm, onChange, onSubmit }) => {
  if (!promptForm) return []
  return [
    {
      type: 'border',
      fg: THEME.cyan,
      padding: [0, 1, 0, 1],
      inner: [
        {
          type: 'layout',
          direction: 'vertical',
          inner: [
            {
              type: 'text',
              text: 'Add Prompt File (Enter save • Esc cancel)',
              fg: THEME.cyan,
              bold: true,
            },
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                {
                  type: 'text',
                  text: ' Filename: ',
                  fg: THEME.cyan,
                  width: 12,
                },
                {
                  type: 'input',
                  id: 'grpPromptInput',
                  value: promptForm.name,
                  width: 'fill',
                  caret: INPUT_CARET,
                  placeholder: 'e.g. SENIOR_SDE.md',
                  onChange: (_c, { value }) => onChange(value),
                  onSubmit: () => onSubmit(),
                },
              ],
            },
            ...(promptForm.error
              ? [{ type: 'text', text: ` ${promptForm.error}`, fg: THEME.red }]
              : []),
          ],
        },
      ],
    },
  ]
}

const renderAddEnvBar = ({ envForm, onKeyChange, onValChange, onSubmit }) => {
  if (!envForm) return []
  const isEnv = envForm.fieldState?.mode === 'env'
  return [
    {
      type: 'border',
      fg: THEME.cyan,
      padding: [0, 1, 0, 1],
      inner: [
        {
          type: 'layout',
          direction: 'vertical',
          inner: [
            {
              type: 'text',
              text: 'Group Env Var (Tab switch • Ctrl+E text/env • Enter save • Esc cancel)',
              fg: THEME.cyan,
              bold: true,
            },
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                {
                  type: 'text',
                  text: ' Env Key:   ',
                  fg: THEME.cyan,
                  width: 13,
                },
                {
                  type: 'input',
                  id: 'grpEnvKeyInput',
                  value: envForm.key,
                  width: 'fill',
                  caret: INPUT_CARET,
                  placeholder: 'e.g. OBSIDIAN_VAULT',
                  onChange: (_c, { value }) => onKeyChange(value),
                  onSubmit: () => onSubmit(),
                },
              ],
            },
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                {
                  type: 'text',
                  text: ' Value:     ',
                  fg: THEME.cyan,
                  width: 13,
                },
                ...(isEnv
                  ? [{ type: 'text', text: '$ ', fg: THEME.cyan, bold: true }]
                  : []),
                {
                  type: 'input',
                  id: 'grpEnvValInput',
                  value: String(envForm.fieldState?.value || ''),
                  width: 'fill',
                  caret: INPUT_CARET,
                  fg: isEnv ? THEME.cyan : THEME.fg,
                  placeholder: isEnv ? 'HOST_ENV_VAR' : 'literal value',
                  onChange: (_c, { value }) => onValChange(value),
                  onSubmit: () => onSubmit(),
                },
                {
                  type: 'text',
                  text: isEnv ? ' [env │ ^E:text]' : ' [text │ ^E:env]',
                  fg: isEnv ? THEME.cyan : THEME.muted,
                },
              ],
            },
            ...(envForm.error
              ? [{ type: 'text', text: ` ${envForm.error}`, fg: THEME.red }]
              : []),
          ],
        },
      ],
    },
  ]
}

const renderRow = ({ item, selected, inlineEdit, handlers }) => {
  const rowId = `grp-row-${item.id}`
  if (inlineEdit && inlineEdit.itemId === item.id) {
    const isEnv = inlineEdit.fieldState?.mode === 'env'
    return {
      type: 'layout',
      id: rowId,
      direction: 'horizontal',
      height: 1,
      bg: THEME.cardBg,
      inner: [
        {
          type: 'text',
          text: `  ▸ ${(item.label || item.key || '').padEnd(16)} `,
          fg: THEME.green,
          bold: true,
          width: 21,
        },
        ...(isEnv
          ? [{ type: 'text', text: '$ ', fg: THEME.cyan, bold: true }]
          : []),
        {
          type: 'input',
          id: 'grpInlineInput',
          value: String(inlineEdit.fieldState?.value ?? ''),
          width: 'fill',
          caret: INPUT_CARET,
          fg: isEnv ? THEME.cyan : THEME.fg,
          onChange: (_c, { value }) => handlers.onInlineChange(value),
          onSubmit: () => handlers.onInlineSubmit(),
        },
        ...(inlineEdit.allowEnv
          ? [
              {
                type: 'text',
                text: isEnv ? ' [env │ ^E:text]' : ' [text │ ^E:env]',
                fg: isEnv ? THEME.cyan : THEME.muted,
              },
            ]
          : []),
      ],
    }
  }

  const bg = selected ? THEME.cardBg : undefined
  const prefix = selected ? '  ▸ ' : '    '

  if (
    item.kind === 'resourceToggle' ||
    item.kind === 'skillToggle' ||
    item.kind === 'agentToggle'
  ) {
    const box = item.checked ? '[x] ' : '[ ] '
    const label =
      item.kind === 'agentToggle' ? `${item.slug} (${item.name})` : item.name
    const meta =
      item.kind === 'resourceToggle'
        ? `${item.exists ? '✓' : '✗'} ${item.resolvedPath}`
        : item.description || ''
    return {
      type: 'layout',
      id: rowId,
      direction: 'horizontal',
      height: 1,
      bg,
      onClick: () => handlers.onSelectAndActivate(item),
      inner: [
        {
          type: 'text',
          text: `${prefix}${box}${label}`,
          fg: selected ? THEME.accent : item.checked ? THEME.green : THEME.fg,
          bold: selected,
          width: 34,
        },
        { type: 'text', text: meta, fg: THEME.muted, width: 'fill' },
      ],
    }
  }

  if (item.kind === 'promptFile') {
    return {
      type: 'layout',
      id: rowId,
      direction: 'horizontal',
      height: 1,
      bg,
      onClick: () => handlers.onSelectAndActivate(item),
      inner: [
        {
          type: 'text',
          text: `${prefix}${item.exists ? '✓' : '✗'} ${item.name}`,
          fg: selected ? THEME.accent : THEME.fg,
          bold: selected,
          width: 34,
        },
        {
          type: 'text',
          text: '[Enter/p: $EDITOR]  [d: Remove]',
          fg: THEME.muted,
          width: 'fill',
        },
      ],
    }
  }

  if (item.kind === 'envVar') {
    const display = formatFieldDisplay(parseFieldState(item.rawValue))
    return {
      type: 'layout',
      id: rowId,
      direction: 'horizontal',
      height: 1,
      bg,
      onClick: () => handlers.onSelectAndActivate(item),
      inner: [
        {
          type: 'text',
          text: `${prefix}${item.key}`,
          fg: selected ? THEME.accent : THEME.fg,
          bold: selected,
          width: 24,
        },
        { type: 'text', text: display, fg: THEME.cyan, width: 'fill' },
        ...(selected
          ? [{ type: 'text', text: '[Enter: Edit] [d: Del]', fg: THEME.muted }]
          : []),
      ],
    }
  }

  if (
    item.kind === 'addPrompt' ||
    item.kind === 'addEnv' ||
    item.kind === 'addResource'
  ) {
    return {
      type: 'layout',
      id: rowId,
      direction: 'horizontal',
      height: 1,
      bg,
      onClick: () => handlers.onSelectAndActivate(item),
      inner: [
        {
          type: 'text',
          text: `${prefix}${item.label}`,
          fg: selected ? THEME.accent : THEME.cyan,
          bold: selected,
          width: 'fill',
        },
      ],
    }
  }

  const displayVal = item.value || item.placeholder || '(unset)'
  const hint =
    item.kind === 'cycle'
      ? '[Space/Enter: Cycle]'
      : item.kind === 'model'
        ? '[Enter: Pick Model]'
        : '[Enter: Edit]'
  return {
    type: 'layout',
    id: rowId,
    direction: 'horizontal',
    height: 1,
    bg,
    onClick: () => handlers.onSelectAndActivate(item),
    inner: [
      {
        type: 'text',
        text: `${prefix}${item.label}`,
        fg: selected ? THEME.accent : THEME.fg,
        bold: selected,
        width: 24,
      },
      {
        type: 'text',
        text: String(displayVal),
        fg:
          item.value && item.value !== '(inherit)' && item.value !== '(none)'
            ? THEME.fg
            : THEME.muted,
        width: 'fill',
      },
      ...(selected ? [{ type: 'text', text: hint, fg: THEME.muted }] : []),
    ],
  }
}

const renderGroupEditor = ({
  group,
  items,
  cursor,
  inlineEdit,
  promptForm,
  envForm,
  resourceForm,
  handlers,
}) => {
  const idx = Math.min(Math.max(0, cursor), Math.max(0, items.length - 1))
  const rows = []
  let lastSection = null

  items.forEach((item, i) => {
    if (item.section !== lastSection) {
      if (lastSection !== null) rows.push({ type: 'text', text: '', height: 1 })
      rows.push({
        type: 'text',
        text: `  ${item.section}`,
        fg: THEME.cyan,
        bold: true,
      })
      lastSection = item.section
    }
    rows.push(
      renderRow({
        item,
        selected: i === idx,
        inlineEdit,
        handlers,
      }),
    )
  })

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
            text:
              group.data?.name && group.data.name !== group.slug
                ? ` ⊞ Group: ${group.data.name} (${group.slug})`
                : ` ⊞ Group: ${group.slug}`,
            fg: THEME.magenta,
            bold: true,
            width: 'fill',
          },
          {
            type: 'text',
            text: '[Space/Enter: Toggle/Edit]  [y: Raw YAML]  [p: Prompt]  [Esc: Back] ',
            fg: THEME.muted,
            onClick: () => handlers.onBack(),
          },
        ],
      },
      ...renderAddPromptBar({
        promptForm,
        onChange: handlers.onPromptNameChange,
        onSubmit: handlers.onSubmitPrompt,
      }),
      ...renderAddEnvBar({
        envForm,
        onKeyChange: handlers.onEnvKeyChange,
        onValChange: handlers.onEnvValChange,
        onSubmit: handlers.onSubmitEnv,
      }),
      ...renderResourceForm({
        resourceForm,
        onNameChange: handlers.onResNameChange,
        onPathChange: handlers.onResPathChange,
        onSubmit: handlers.onSubmitResource,
      }),
      {
        type: 'scroll',
        id: 'groupEditorScroll',
        height: 'fill',
        ensureVisible: items[idx] ? `grp-row-${items[idx].id}` : undefined,
        scrollPadding: 2,
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            padding: [1, 0, 1, 0],
            inner: rows,
          },
        ],
      },
    ],
  }
}

module.exports = { renderGroupEditor }
