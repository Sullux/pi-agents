const { INPUT_CARET, THEME, paneBorderStyle } = require('../theme')
const { filterModels } = require('../models')

const buildModelPickerOptions = ({
  models = [],
  query = '',
  allowUnset = true,
} = {}) => {
  const trimmed = String(query || '').trim()
  const matched = filterModels(models, trimmed)
  const options = []

  if (
    allowUnset &&
    (!trimmed || 'inherit unset none clear'.includes(trimmed.toLowerCase()))
  ) {
    options.push({
      kind: 'unset',
      id: '',
      label: '(inherit from template / profile)',
      meta: 'clear override',
    })
  }

  for (const m of matched) {
    options.push({
      kind: 'model',
      id: m.id,
      model: m,
      label: m.id,
      meta: `${m.context}  max:${m.maxOut}${m.thinking ? '  think' : ''}${m.images ? '  img' : ''}`,
    })
  }

  if (trimmed && !matched.some((m) => m.id === trimmed)) {
    options.push({
      kind: 'custom',
      id: trimmed,
      label: `Use custom: "${trimmed}"`,
      meta: 'manual model spec',
    })
  }

  return options
}

const renderModelPickerOverlay = ({
  state,
  catalogState = { models: [], loading: false, error: null },
  onPickOption,
  onCancel,
  redraw,
}) => {
  const ov = state.overlay
  const options = buildModelPickerOptions({
    models: catalogState.models,
    query: ov.query,
    allowUnset: ov.allowUnset !== false,
  })
  const clamped = Math.min(Math.max(0, options.length - 1), ov.cursor || 0)

  const statusText = catalogState.loading
    ? 'Loading models from pi --list-models...'
    : catalogState.error
      ? `pi --list-models failed: ${catalogState.error}`
      : `${options.length} match${options.length === 1 ? '' : 'es'} (${catalogState.models.length} total)`

  return {
    type: 'border',
    id: 'modelPickerOverlay',
    focusable: true,
    ...paneBorderStyle(true, true),
    bg: THEME.cardBg,
    width: '78%',
    height: '78%',
    padding: [1, 1, 1, 1],
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        bg: THEME.cardBg,
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: THEME.cardBg,
            inner: [
              {
                type: 'text',
                text: ov.title || 'Select Model',
                fg: THEME.accent,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[↑/↓: move] [Enter: pick] [Ctrl+R: refresh] [Esc: back]',
                fg: THEME.muted,
              },
            ],
          },
          { type: 'text', text: '', height: 1, bg: THEME.cardBg },
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: THEME.panelBg,
            inner: [
              {
                type: 'text',
                text: ' Filter: ',
                fg: THEME.green,
                bold: true,
              },
              {
                type: 'input',
                id: 'modelPickerInput',
                width: 'fill',
                caret: INPUT_CARET,
                value: ov.query || '',
                placeholder:
                  'space-separated AND terms (e.g. "radius deep" or "opus 4-8")',
                placeholderStyle: { fg: THEME.muted, italic: true },
                fg: THEME.fg,
                bg: THEME.panelBg,
                onChange: (_ctx, { value }) => {
                  ov.query = value
                  ov.cursor = 0
                  redraw?.()
                },
              },
            ],
          },
          {
            type: 'text',
            text: ` ${statusText}`,
            fg: catalogState.error ? THEME.yellow : THEME.muted,
            height: 1,
            bg: THEME.cardBg,
          },
          {
            type: 'scroll',
            id: 'modelPickerScroll',
            height: 'fill',
            bg: THEME.panelBg,
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                bg: THEME.panelBg,
                inner: options.length
                  ? options.slice(0, 120).map((opt, idx) => {
                      const sel = idx === clamped
                      return {
                        type: 'layout',
                        direction: 'horizontal',
                        height: 1,
                        bg: sel ? THEME.navBadgeBg : THEME.panelBg,
                        onClick: () => onPickOption?.(opt),
                        inner: [
                          {
                            type: 'text',
                            text: `${sel ? '▸ ' : '  '}${opt.label}`,
                            fg:
                              opt.kind === 'unset'
                                ? THEME.muted
                                : opt.kind === 'custom'
                                  ? THEME.yellow
                                  : sel
                                    ? THEME.accent
                                    : THEME.fg,
                            bold: sel,
                            width: 'fill',
                          },
                          {
                            type: 'text',
                            text: opt.meta ? `${opt.meta} ` : '',
                            fg: sel ? THEME.fg : THEME.muted,
                          },
                        ],
                      }
                    })
                  : [
                      {
                        type: 'text',
                        text: '  (no matching models)',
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
            bg: THEME.cardBg,
            inner: [
              {
                type: 'text',
                text: ' [Esc: Cancel] ',
                fg: THEME.muted,
                onClick: () => onCancel?.(),
              },
            ],
          },
        ],
      },
    ],
  }
}

module.exports = {
  buildModelPickerOptions,
  renderModelPickerOverlay,
}
