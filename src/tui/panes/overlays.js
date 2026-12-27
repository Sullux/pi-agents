const { THEME, paneBorderStyle } = require('../theme')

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
    ['r / x / f', 'In Agents list: start/stop, interrupt, or quick-follow'],
    ['Ctrl+X', 'Interrupt active agent turn'],
    ['J / K, G / g g', 'Scroll stage / pin bottom / jump top'],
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
                      text: key.padEnd(18),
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

const renderConfirmOverlay = ({ state, redraw }) => ({
  type: 'border',
  ...paneBorderStyle(true),
  fg: THEME.yellow,
  bg: THEME.cardBg,
  width: '60%',
  height: 7,
  padding: [1, 1, 1, 1],
  inner: [
    {
      type: 'layout',
      direction: 'vertical',
      inner: [
        {
          type: 'text',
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

const renderOverlay = ({ state, actions, plugins, redraw, setFocus }) => {
  if (!state.overlay) return null
  if (state.overlay.kind === 'help') {
    return renderHelpOverlay({ actions, plugins })
  }
  if (state.overlay.kind === 'palette') {
    return renderPaletteOverlay({ state, actions, redraw, setFocus })
  }
  if (state.overlay.kind === 'confirm') {
    return renderConfirmOverlay({ state, redraw })
  }
  return null
}

module.exports = {
  renderOverlay,
}
