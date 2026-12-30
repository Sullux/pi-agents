const { formatEntryModel } = require('../../session/formatter')
const { isBlockCollapsed, toggleBlockCollapsed } = require('../state')
const {
  INPUT_CARET,
  THEME,
  paneBorderStyle,
  mapSpanColor,
} = require('../theme')

const toRichSpans = (spans = []) =>
  spans
    .filter((s) => s && s.text !== undefined)
    .map((s) => ({
      text: String(s.text),
      ...(s.fg ? { fg: mapSpanColor(s.fg) } : {}),
      ...(s.bold ? { bold: true } : {}),
      ...(s.dim
        ? { dim: true, fg: s.fg ? mapSpanColor(s.fg) : THEME.muted }
        : {}),
      ...(s.italic ? { italic: true } : {}),
    }))

const renderEntryCard = ({ item, index, state, redraw }) => {
  const entry = item.entry || item
  const model = formatEntryModel(entry)
  if (!model) return null
  const isFocusedEntry = state.focusedEntryIndex === index

  const blockNodes = model.blocks.map((blk) => {
    if (!blk.collapsible) {
      const spans = []
      blk.lines.forEach((line, lIdx) => {
        if (lIdx > 0) spans.push({ text: '\n' })
        spans.push(...toRichSpans(line))
      })
      return {
        type: 'rich',
        margin: [2, 0, 0, 0],
        inner: spans.length ? spans : [{ text: '' }],
      }
    }

    const collapsed = isBlockCollapsed(state, model.id, blk.id, true)
    const toggle = () => {
      toggleBlockCollapsed(state, model.id, blk.id, true)
      redraw?.()
    }

    if (collapsed) {
      return {
        type: 'rich',
        margin: [2, 0, 0, 0],
        onClick: toggle,
        inner: [
          { text: '▶ ', fg: THEME.yellow },
          ...toRichSpans(blk.summarySpans || [{ text: blk.kind, dim: true }]),
          { text: ' [Space]', fg: THEME.muted },
        ],
      }
    }

    const bodySpans = [{ text: '▼ ', fg: THEME.yellow }]
    if (blk.summarySpans) bodySpans.push(...toRichSpans(blk.summarySpans))
    blk.lines.forEach((line) => {
      bodySpans.push({ text: '\n  ' })
      bodySpans.push(...toRichSpans(line))
    })
    return {
      type: 'rich',
      margin: [2, 0, 0, 0],
      onClick: toggle,
      inner: bodySpans,
    }
  })

  return {
    type: 'layout',
    id: `entry-${index}`,
    direction: 'vertical',
    margin: [0, 0, 0, 1],
    bg: isFocusedEntry ? THEME.cardBg : undefined,
    onClick: () => {
      state.focusedEntryIndex = index
      redraw?.()
    },
    inner: [
      {
        type: 'rich',
        inner: toRichSpans(model.headerSpans),
      },
      ...blockNodes,
    ],
  }
}

const renderSessionPane = ({ state, runtime, setFocus, redraw }) => {
  const scope = {
    agent: state.agents.find((a) => a.slug === state.selectedAgentSlug),
    context: state.contexts.find((c) => c.slug === state.selectedContextSlug),
  }

  if (!scope.agent) {
    return {
      type: 'text',
      text: 'Select an agent to view its Live session.',
      fg: THEME.muted,
      halign: 'center',
      valign: 'middle',
    }
  }

  const cards = state.entries
    .map((item, idx) => renderEntryCard({ item, index: idx, state, redraw }))
    .filter(Boolean)

  const scrollValue = state.stickyScroll
    ? Infinity
    : state.stageScrollTarget !== undefined
      ? state.stageScrollTarget
      : undefined

  const isEditComposer = state.mode === 'edit' && state.focusRing === 'edit'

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
            text: ` Live: ${scope.agent.slug}`,
            fg: THEME.cyan,
            bold: true,
            width: 'fill',
          },
          {
            type: 'text',
            text: '[N: New Session] ',
            fg: THEME.muted,
            onClick: (_ctx, ev) => {
              ev?.stopPropagation?.()
              runtime?.rotateSession?.(scope.agent.slug)
            },
          },
          {
            type: 'text',
            text: state.stickyScroll ? '[● LIVE G] ' : '[UNPINNED G] ',
            fg: state.stickyScroll ? THEME.green : THEME.yellow,
            onClick: () => {
              state.stickyScroll = !state.stickyScroll
              state.stageScrollTarget = undefined
              redraw?.()
            },
          },
        ],
      },
      {
        type: 'scroll',
        id: 'sessionScroll',
        height: 'fill',
        scroll: scrollValue,
        wheelStep: 3,
        onScroll: (_ctx, info) => {
          state.stageScrollTarget = undefined
          if (info?.source === 'wheel') {
            state.stickyScroll = info.effectiveScroll >= info.maxScroll
          }
        },
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            inner: cards.length
              ? cards
              : [
                  {
                    type: 'text',
                    text: state.sessionFile
                      ? '  Waiting for session entries... press [i] to write.'
                      : '  No context session file yet.',
                    fg: THEME.muted,
                  },
                ],
          },
        ],
      },
      {
        type: 'border',
        id: 'composerShell',
        height: 'content',
        ...paneBorderStyle(isEditComposer, isEditComposer),
        onClick: (_ctx, ev) => {
          ev?.stopPropagation?.()
          state.focusRing = 'edit'
          state.mode = 'edit'
          setFocus?.('composerInput')
          redraw?.()
        },
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            inner: [
              {
                type: 'layout',
                direction: 'horizontal',
                height: 1,
                inner: [
                  {
                    type: 'text',
                    text: isEditComposer
                      ? ` EDIT  ${scope.agent.slug} (${state.composerMode})`
                      : ` [i] Write to ${scope.agent.slug} (${state.composerMode})`,
                    fg: isEditComposer ? THEME.green : THEME.accent,
                    bold: true,
                    width: 'fill',
                  },
                  {
                    type: 'text',
                    text: isEditComposer
                      ? '[Enter:send] [Shift+Enter:nl] [Esc:main] '
                      : `[${state.composerMode}: m/Ctrl+T] [Interrupt: Ctrl+X] `,
                    fg: THEME.muted,
                  },
                ],
              },
              {
                type: 'input',
                id: 'composerInput',
                order: 12,
                caret: INPUT_CARET,
                multiline: true,
                wrap: true,
                height: 'content',
                maxHeight: 6,
                submitMode: 'enter',
                clearOnSubmit: true,
                placeholder: isEditComposer
                  ? `Type prompt (${state.composerMode})...`
                  : 'Press i to write...',
                placeholderStyle: { fg: THEME.muted, italic: true },
                fg: THEME.fg,
                bg: THEME.panelBg,
                onFocus: () => {
                  state.focusRing = 'edit'
                  state.mode = 'edit'
                },
                onSubmit: (_ctx, { value }) => {
                  const text = String(value || '').trim()
                  if (!text) return
                  if (text === '/new') {
                    runtime?.rotateSession?.(scope.agent.slug)
                    return
                  }
                  state.stickyScroll = true
                  runtime?.dispatchAgent?.({
                    agent: scope.agent.slug,
                    op: state.composerMode,
                    message: text,
                  })
                },
              },
            ],
          },
        ],
      },
    ],
  }
}

module.exports = {
  toRichSpans,
  renderEntryCard,
  renderSessionPane,
}
