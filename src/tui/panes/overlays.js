const { INPUT_CARET, THEME, paneBorderStyle } = require('../theme')
const { toSlug } = require('../../slug')
const { renderModelPickerOverlay } = require('./modelPicker')

const THINKING_CHOICES = ['(inherit)', 'off', 'low', 'medium', 'high']

const renderHelpOverlay = ({ actions = [], plugins = [] }) => {
  const rows = [
    ['j / k, ↑ / ↓', 'Move cursor / scroll'],
    ['Space / Enter', 'Select item, focus Main panel, or enter EDIT'],
    ['Esc', 'Walk outward: EDIT -> Main -> Menu -> Agents (or close modal)'],
    ['a', 'Open Agents & Profiles switcher modal (with 3-line live feed)'],
    ['b / Ctrl+B', 'Toggle left Menu rail'],
    ['v', 'Toggle split-stage (Live + secondary plugin)'],
    ['i', 'Write to agent in Live composer (EDIT mode)'],
    ['m / Ctrl+T', 'Toggle composer mode (follow / steer)'],
    [
      'n / r / x / f / d',
      'In Agents list: new, start/stop, interrupt, follow, remove',
    ],
    ['Ctrl+X', 'Interrupt active agent turn'],
    ['J / K, G / g g', 'Scroll stage / pin bottom / jump top'],
    ['Shift+V', 'Keyboard highlight mode (h/j/k/l, Space, m, Enter)'],
    [': / Ctrl+P', 'Open Action Palette'],
    ['/ / Ctrl+/', 'Toggle this Help overlay'],
    ...plugins
      .filter((p) => p.gotoKey)
      .map((p) => [`g ${p.gotoKey}`, `Jump to ${p.name}`]),
  ]

  return {
    type: 'border',
    ...paneBorderStyle(true),
    bg: THEME.cardBg,
    width: '80%',
    height: '80%',
    padding: [1, 1, 1, 1],
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        inner: [
          {
            type: 'text',
            text: `Keyboard Shortcuts (${actions.length} actions)   [Esc or / to close]`,
            fg: THEME.accent,
            bold: true,
          },
          {
            type: 'scroll',
            id: 'helpScroll',
            height: 'fill',
            margin: [0, 1, 0, 0],
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                inner: rows.map(([key, desc]) => ({
                  type: 'layout',
                  direction: 'horizontal',
                  height: 1,
                  inner: [
                    {
                      type: 'text',
                      text: key.padEnd(20),
                      fg: THEME.yellow,
                      bold: true,
                    },
                    { type: 'text', text: desc, fg: THEME.fg },
                  ],
                })),
              },
            ],
          },
        ],
      },
    ],
  }
}

const renderPaletteOverlay = ({ state, actions = [], redraw, setFocus }) => {
  const q = String(state.paletteQuery || '')
    .toLowerCase()
    .trim()
  const filtered = q
    ? actions.filter(
        (a) =>
          a.title.toLowerCase().includes(q) || a.id.toLowerCase().includes(q),
      )
    : actions

  return {
    type: 'border',
    ...paneBorderStyle(true, true),
    bg: THEME.cardBg,
    width: '72%',
    height: '65%',
    padding: [1, 1, 1, 1],
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        inner: [
          {
            type: 'text',
            text: 'Action Palette   [Enter: run] [↑/↓: select] [Esc: close]',
            fg: THEME.accent,
            bold: true,
          },
          {
            type: 'input',
            id: 'paletteInput',
            caret: INPUT_CARET,
            value: state.paletteQuery,
            placeholder: 'Filter actions...',
            placeholderStyle: { fg: THEME.muted, italic: true },
            fg: THEME.fg,
            bg: THEME.panelBg,
            margin: [0, 1, 0, 1],
            onChange: (_ctx, { value }) => {
              state.paletteQuery = value
              state.paletteIndex = 0
              redraw?.()
            },
          },
          {
            type: 'scroll',
            id: 'paletteScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                inner: filtered.slice(0, 40).map((act, idx) => {
                  const sel = idx === state.paletteIndex
                  const hint = act.seq || act.defaultKey || act.editKey || ''
                  return {
                    type: 'layout',
                    direction: 'horizontal',
                    height: 1,
                    bg: sel ? THEME.navBadgeBg : undefined,
                    onClick: () => {
                      state.overlay = null
                      state.mode = 'nav'
                      setFocus?.(
                        state.focusRing === 'menu' ? 'menuPane' : 'mainPane',
                      )
                      Promise.resolve(act.run()).finally(() => redraw?.())
                    },
                    inner: [
                      {
                        type: 'text',
                        text: `${sel ? '▸ ' : '  '}${act.title}`,
                        fg: THEME.fg,
                        bold: sel,
                        width: 'fill',
                      },
                      {
                        type: 'text',
                        text: hint ? `[${hint}] ` : '',
                        fg: THEME.yellow,
                      },
                    ],
                  }
                }),
              },
            ],
          },
        ],
      },
    ],
  }
}

const renderCreateAgentOverlay = ({
  state,
  onSubmitCreate,
  onOpenModelPicker,
  redraw,
  setFocus,
}) => {
  const ov = state.overlay
  const slugPreview = ov.name.trim() ? toSlug(ov.name.trim()) : '(slug)'
  const tpl = ov.templates[ov.templateIdx] || '(none)'
  const thinking = THINKING_CHOICES[ov.thinkingIdx] || '(inherit)'
  const modelLabel = ov.model ? ov.model : '(inherit from template/profile)'

  const pickField = (field, focusId) => {
    ov.field = field
    setFocus?.(focusId || 'createAgentOverlay')
    redraw?.()
  }

  return {
    type: 'border',
    id: 'createAgentOverlay',
    focusable: true,
    ...paneBorderStyle(true, true),
    bg: THEME.cardBg,
    width: '72%',
    height: 17,
    padding: [1, 1, 1, 1],
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        bg: THEME.cardBg,
        inner: [
          {
            type: 'text',
            text: 'New Agent   [Tab: field] [←/→: cycle] [Enter: create] [Esc: cancel]',
            fg: THEME.accent,
            bold: true,
          },
          { type: 'text', text: '', height: 1, bg: THEME.cardBg },
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: ov.field === 'name' ? THEME.panelBg : THEME.cardBg,
            onClick: () => pickField('name', 'createAgentNameInput'),
            inner: [
              {
                type: 'text',
                text: `${ov.field === 'name' ? '▸ ' : '  '}Name:     `,
                fg: ov.field === 'name' ? THEME.green : THEME.fg,
                bold: ov.field === 'name',
              },
              {
                type: 'input',
                id: 'createAgentNameInput',
                width: 'fill',
                caret: INPUT_CARET,
                value: ov.name,
                placeholder: 'e.g. Research Lead',
                placeholderStyle: { fg: THEME.muted, italic: true },
                fg: THEME.fg,
                bg: THEME.panelBg,
                onChange: (_ctx, { value }) => {
                  ov.name = value
                  ov.error = null
                  redraw?.()
                },
              },
              {
                type: 'text',
                text: `  -> ${slugPreview}`,
                fg: THEME.muted,
              },
            ],
          },
          { type: 'text', text: '', height: 1, bg: THEME.cardBg },
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: ov.field === 'template' ? THEME.panelBg : THEME.cardBg,
            onClick: () => {
              ov.field = 'template'
              ov.templateIdx = (ov.templateIdx + 1) % ov.templates.length
              setFocus?.('createAgentOverlay')
              redraw?.()
            },
            inner: [
              {
                type: 'text',
                text: `${ov.field === 'template' ? '▸ ' : '  '}Template: `,
                fg: ov.field === 'template' ? THEME.green : THEME.fg,
                bold: ov.field === 'template',
              },
              {
                type: 'text',
                text: `< ${tpl} >`,
                fg: THEME.cyan,
                bold: true,
                width: 'fill',
              },
            ],
          },
          { type: 'text', text: '', height: 1, bg: THEME.cardBg },
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: ov.field === 'model' ? THEME.panelBg : THEME.cardBg,
            onClick: () => {
              ov.field = 'model'
              onOpenModelPicker?.()
            },
            inner: [
              {
                type: 'text',
                text: `${ov.field === 'model' ? '▸ ' : '  '}Model:    `,
                fg: ov.field === 'model' ? THEME.green : THEME.fg,
                bold: ov.field === 'model',
              },
              {
                type: 'text',
                text: `< ${modelLabel} >`,
                fg: ov.model ? THEME.cyan : THEME.muted,
                bold: Boolean(ov.model),
                width: 'fill',
              },
              {
                type: 'text',
                text: ' [Space/type: search]',
                fg: THEME.muted,
              },
            ],
          },
          { type: 'text', text: '', height: 1, bg: THEME.cardBg },
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: ov.field === 'thinking' ? THEME.panelBg : THEME.cardBg,
            onClick: () => {
              ov.field = 'thinking'
              ov.thinkingIdx = (ov.thinkingIdx + 1) % THINKING_CHOICES.length
              setFocus?.('createAgentOverlay')
              redraw?.()
            },
            inner: [
              {
                type: 'text',
                text: `${ov.field === 'thinking' ? '▸ ' : '  '}Thinking: `,
                fg: ov.field === 'thinking' ? THEME.green : THEME.fg,
                bold: ov.field === 'thinking',
              },
              {
                type: 'text',
                text: `< ${thinking} >`,
                fg: THEME.cyan,
                bold: true,
                width: 'fill',
              },
            ],
          },
          { type: 'text', text: '', height: 1, bg: THEME.cardBg },
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: ov.field === 'description' ? THEME.panelBg : THEME.cardBg,
            onClick: () => pickField('description', 'createAgentDescInput'),
            inner: [
              {
                type: 'text',
                text: `${ov.field === 'description' ? '▸ ' : '  '}Role/Desc:`,
                fg: ov.field === 'description' ? THEME.green : THEME.fg,
                bold: ov.field === 'description',
              },
              {
                type: 'input',
                id: 'createAgentDescInput',
                width: 'fill',
                caret: INPUT_CARET,
                value: ov.description || '',
                placeholder: 'optional short description of this agent',
                placeholderStyle: { fg: THEME.muted, italic: true },
                fg: THEME.fg,
                bg: THEME.panelBg,
                onChange: (_ctx, { value }) => {
                  ov.description = value
                  ov.error = null
                  redraw?.()
                },
              },
            ],
          },
          { type: 'text', text: '', height: 1, bg: THEME.cardBg },
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: THEME.cardBg,
            inner: [
              {
                type: 'text',
                text: '  [Enter: Create Agent] ',
                fg: THEME.green,
                bold: true,
                onClick: () => onSubmitCreate?.(),
              },
              {
                type: 'text',
                text: '  [Esc: Cancel]',
                fg: THEME.muted,
                onClick: () => {
                  state.overlay = null
                  state.mode = 'nav'
                  redraw?.()
                },
              },
              ...(ov.error
                ? [{ type: 'text', text: `   ${ov.error}`, fg: THEME.red }]
                : []),
            ],
          },
        ],
      },
    ],
  }
}

const renderConfirmOverlay = ({ state, redraw }) => ({
  type: 'border',
  ...paneBorderStyle(true),
  fg: THEME.yellow,
  bg: THEME.cardBg,
  width: '66%',
  height: 7,
  padding: [1, 1, 1, 1],
  inner: [
    {
      type: 'layout',
      direction: 'vertical',
      inner: [
        {
          type: 'text',
          wrap: true,
          text: state.overlay.prompt || 'Confirm action?',
          fg: THEME.fg,
          bold: true,
        },
        {
          type: 'layout',
          direction: 'horizontal',
          margin: [0, 1, 0, 0],
          inner: [
            {
              type: 'text',
              text: ' [y / Enter: Yes] ',
              fg: THEME.green,
              bold: true,
              onClick: () => {
                const res = state.overlay.resolve
                state.overlay = null
                res?.(true)
                redraw?.()
              },
            },
            {
              type: 'text',
              text: '   [n / Esc: No] ',
              fg: THEME.red,
              onClick: () => {
                const res = state.overlay.resolve
                state.overlay = null
                res?.(false)
                redraw?.()
              },
            },
          ],
        },
      ],
    },
  ],
})

const renderPropertyHelpOverlay = ({ state, redraw }) => {
  const ov = state.overlay || {}
  const meta = ov.meta || {}
  const close = () => {
    const returnRing = ov.returnRing
    state.overlay = null
    if (returnRing) state.focusRing = returnRing
    redraw?.()
  }

  return {
    type: 'border',
    id: 'propertyHelpOverlay',
    focusable: true,
    ...paneBorderStyle(true, true),
    bg: THEME.cardBg,
    width: '72%',
    height: 15,
    padding: [1, 1, 1, 1],
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            inner: [
              {
                type: 'text',
                text: `${meta.label || meta.key || 'Property'}`,
                fg: THEME.accent,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '  [Esc / Enter / ?: Close]',
                fg: THEME.muted,
                onClick: close,
              },
            ],
          },
          {
            type: 'text',
            text: `Key: ${meta.key || '-'}`,
            fg: THEME.cyan,
            margin: [0, 1, 0, 0],
          },
          ...(meta.currentValue !== undefined
            ? [
                {
                  type: 'text',
                  text: `Current: ${meta.currentValue}`,
                  fg: THEME.green,
                },
              ]
            : []),
          {
            type: 'text',
            wrap: true,
            text: meta.description || '(no description available)',
            fg: THEME.fg,
            margin: [0, 1, 0, 1],
          },
          ...(meta.example
            ? [
                {
                  type: 'text',
                  text: `Example: ${meta.example}`,
                  fg: THEME.yellow,
                },
              ]
            : []),
        ],
      },
    ],
  }
}

const checklistBadge = (item) => {
  if (item.state === 'inherited')
    return { text: '[x]', fg: THEME.cyan, tag: '(inherited)' }
  if (item.state === 'added' || item.state === 'on') {
    return {
      text: item.state === 'added' ? '[+]' : '[x]',
      fg: THEME.green,
      tag: item.state === 'added' ? '(+added)' : '',
    }
  }
  if (item.state === 'excluded')
    return { text: '[!]', fg: THEME.red, tag: '(!excluded)' }
  return { text: '[ ]', fg: THEME.muted, tag: '' }
}

const cycleChecklistState = (item) => {
  if (item.inherited) {
    return {
      ...item,
      state: item.state === 'excluded' ? 'inherited' : 'excluded',
    }
  }
  if (item.allowOverride) {
    return {
      ...item,
      state: item.state === 'added' ? 'off' : 'added',
    }
  }
  return {
    ...item,
    state: item.state === 'on' ? 'off' : 'on',
  }
}

const renderChecklistPickerOverlay = ({ state, redraw, setFocus }) => {
  const ov = state.overlay || {}
  const items = ov.items || []
  const cursor = Math.min(Math.max(0, items.length - 1), ov.cursor || 0)

  const confirm = () => {
    const onConfirm = ov.onConfirm
    const returnRing = ov.returnRing
    const finalItems = ov.items || []
    state.overlay = null
    if (returnRing) state.focusRing = returnRing
    state.mode = 'nav'
    setFocus?.(returnRing === 'menu' ? 'menuPane' : 'mainPane')
    Promise.resolve(onConfirm?.(finalItems)).finally(() => redraw?.())
  }

  const cancel = () => {
    const returnRing = ov.returnRing
    state.overlay = null
    if (returnRing) state.focusRing = returnRing
    state.mode = 'nav'
    setFocus?.(returnRing === 'menu' ? 'menuPane' : 'mainPane')
    redraw?.()
  }

  return {
    type: 'border',
    id: 'checklistPickerOverlay',
    focusable: true,
    ...paneBorderStyle(true, true),
    bg: THEME.cardBg,
    width: '74%',
    height: '72%',
    padding: [1, 1, 1, 1],
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            inner: [
              {
                type: 'text',
                text: ov.title || 'Select Items',
                fg: THEME.accent,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[Space: toggle] [Enter: save] [Esc: cancel]',
                fg: THEME.muted,
              },
            ],
          },
          ...(ov.subtitle
            ? [
                {
                  type: 'text',
                  text: ov.subtitle,
                  fg: THEME.muted,
                  margin: [0, 0, 0, 1],
                },
              ]
            : []),
          {
            type: 'scroll',
            id: 'checklistScroll',
            height: 'fill',
            scrollPadding: 1,
            margin: [0, 1, 0, 1],
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                inner: items.length
                  ? items.map((item, idx) => {
                      const sel = idx === cursor
                      const badge = checklistBadge(item)
                      return {
                        type: 'layout',
                        id: `chk_${idx}`,
                        direction: 'horizontal',
                        height: 1,
                        bg: sel ? THEME.navBadgeBg : undefined,
                        onClick: () => {
                          ov.cursor = idx
                          ov.items[idx] = cycleChecklistState(ov.items[idx])
                          redraw?.()
                        },
                        inner: [
                          {
                            type: 'text',
                            text: `${sel ? '▸ ' : '  '}${badge.text} `,
                            fg: badge.fg,
                            bold: sel,
                          },
                          {
                            type: 'text',
                            text: item.label || item.id,
                            fg: sel ? THEME.accent : THEME.fg,
                            bold: sel,
                            width: 24,
                          },
                          {
                            type: 'text',
                            text: [badge.tag, item.detail]
                              .filter(Boolean)
                              .join('  '),
                            fg: THEME.muted,
                            width: 'fill',
                          },
                        ],
                      }
                    })
                  : [
                      {
                        type: 'text',
                        text: '  (no items available)',
                        fg: THEME.muted,
                      },
                    ],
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
                text: ' [Enter: Save] ',
                fg: THEME.green,
                bold: true,
                onClick: confirm,
              },
              {
                type: 'text',
                text: '   [Esc: Cancel] ',
                fg: THEME.muted,
                onClick: cancel,
              },
            ],
          },
        ],
      },
    ],
  }
}

const renderOverlay = ({
  state,
  actions,
  plugins,
  catalogState,
  onSubmitCreateAgent,
  onOpenModelPicker,
  onPickModelOption,
  onCancelModelPicker,
  redraw,
  setFocus,
}) => {
  if (!state.overlay) return null
  if (state.overlay.kind === 'help') {
    return renderHelpOverlay({ actions, plugins })
  }
  if (state.overlay.kind === 'propertyHelp') {
    return renderPropertyHelpOverlay({ state, redraw })
  }
  if (state.overlay.kind === 'checklistPicker') {
    return renderChecklistPickerOverlay({ state, redraw, setFocus })
  }
  if (state.overlay.kind === 'palette') {
    return renderPaletteOverlay({ state, actions, redraw, setFocus })
  }
  if (state.overlay.kind === 'createAgent') {
    return renderCreateAgentOverlay({
      state,
      onSubmitCreate: onSubmitCreateAgent,
      onOpenModelPicker,
      redraw,
      setFocus,
    })
  }
  if (state.overlay.kind === 'modelPicker') {
    return renderModelPickerOverlay({
      state,
      catalogState,
      onPickOption: onPickModelOption,
      onCancel: onCancelModelPicker,
      redraw,
    })
  }
  if (state.overlay.kind === 'confirm') {
    return renderConfirmOverlay({ state, redraw })
  }
  return null
}

module.exports = {
  THINKING_CHOICES,
  cycleChecklistState,
  renderOverlay,
}
