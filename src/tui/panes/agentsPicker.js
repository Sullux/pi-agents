const { THEME, paneBorderStyle } = require('../theme')

const buildScopeItems = ({ state, loader, plugins = [] }) => {
  const runningCount = state.agents.filter((a) => a.running).length
  const profileRoot = loader?.profileRoot || loader?.agentsRoot || '-'
  const skillCount = plugins.filter((p) => !p.isBuiltin).length

  return [
    {
      kind: 'profile',
      depth: 0,
      id: '__profile__',
      label: `${state.profile || 'default'} (Global Profile)`,
      runningCount,
      totalCount: state.agents.length,
      profileRoot,
      skillCount,
    },
    ...state.agents.map((ag) => ({
      kind: 'agent',
      depth: 0,
      id: ag.slug,
      agent: ag,
    })),
  ]
}

const renderScopeCard = ({ item, index, selected, onClick }) => {
  const indent = '  '.repeat(item.depth || 0)
  const bg = selected ? THEME.cardBg : THEME.panelBg

  if (item.kind === 'profile') {
    return {
      type: 'border',
      height: 5,
      margin: [0, 0, 0, 1],
      ...paneBorderStyle(selected),
      bg,
      onClick,
      inner: [
        {
          type: 'layout',
          direction: 'horizontal',
          height: 3,
          bg,
          inner: [
            {
              type: 'layout',
              direction: 'vertical',
              width: '48%',
              bg,
              inner: [
                {
                  type: 'text',
                  text: `${indent}${selected ? '▸ ' : '  '}◈ ${item.label}`,
                  fg: selected ? THEME.accent : THEME.cyan,
                  bold: true,
                },
                {
                  type: 'text',
                  text: `${indent}  agents: ${item.runningCount} / ${item.totalCount} active   plugins: ${item.skillCount}`,
                  fg: THEME.fg,
                },
                {
                  type: 'text',
                  text: `${indent}  dir: ${item.profileRoot}`,
                  fg: THEME.muted,
                },
              ],
            },
            {
              type: 'layout',
              direction: 'vertical',
              width: 'fill',
              bg,
              inner: [
                {
                  type: 'text',
                  text: 'Global Settings & Shared Profile Views',
                  fg: THEME.muted,
                  italic: true,
                },
                {
                  type: 'text',
                  text: 'Config (profile.yaml / AGENTS.md), Events, Coord, Email, TG, Timers',
                  fg: THEME.muted,
                },
                {
                  type: 'text',
                  text: '[Space/Enter] open profile menu',
                  fg: THEME.accent,
                },
              ],
            },
          ],
        },
      ],
    }
  }

  const ag = item.agent
  const dot = ag.busy ? '◐' : ag.running ? '●' : '○'
  const dotFg = ag.busy ? THEME.yellow : ag.running ? THEME.green : THEME.muted
  const statusWord = ag.busy ? 'streaming' : ag.running ? 'idle' : 'stopped'
  const ctxPct =
    ag.contextPct != null
      ? `${ag.contextPct}% (${Math.round((ag.contextTokens || 0) / 1000)}k)`
      : '0%'
  const feedLines = ag.previewLines?.length
    ? ag.previewLines
    : ['(no recent session activity)']

  return {
    type: 'border',
    height: 5,
    margin: [0, 0, 0, 1],
    ...paneBorderStyle(selected),
    bg,
    onClick,
    inner: [
      {
        type: 'layout',
        direction: 'horizontal',
        height: 3,
        bg,
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            width: '48%',
            bg,
            inner: [
              {
                type: 'text',
                text: `${indent}${selected ? '▸ ' : '  '}${dot} ${ag.slug}  [${statusWord}]`,
                fg: selected ? THEME.accent : dotFg,
                bold: true,
              },
              {
                type: 'text',
                text: `${indent}  ${ag.model || 'default'} • ${ag.thinking || 'std'} • ctx:${ctxPct}`,
                fg: THEME.fg,
              },
              {
                type: 'text',
                text: `${indent}  context: ${ag.activeContext || '(none)'}${ag.queuedFollowUps ? `  q:${ag.queuedFollowUps}` : ''}`,
                fg: THEME.muted,
              },
            ],
          },
          {
            type: 'layout',
            direction: 'vertical',
            width: 'fill',
            bg,
            inner: [0, 1, 2].map((i) => ({
              type: 'text',
              text: feedLines[i] ? `│ ${feedLines[i]}` : '│',
              fg: i === feedLines.length - 1 ? THEME.fg : THEME.muted,
            })),
          },
        ],
      },
    ],
  }
}

const renderAgentsPicker = ({
  state,
  loader,
  plugins = [],
  isModal = false,
  onSelectItem,
  onSubmitQuickFollow,
  setFocus,
  redraw,
}) => {
  const items = buildScopeItems({ state, loader, plugins })
  const cursor = Math.min(Math.max(0, items.length - 1), state.pickerCursor)
  const focused = isModal || state.focusRing === 'agents'

  return {
    type: 'border',
    id: isModal ? 'agentsModalPane' : 'agentsViewPane',
    focusable: true,
    order: 1,
    width: isModal ? '92%' : 'fill',
    height: isModal ? '86%' : 'fill',
    clip: true,
    ...paneBorderStyle(focused, Boolean(state.quickFollowTarget)),
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        height: 'fill',
        bg: THEME.panelBg,
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: THEME.headerBg,
            inner: [
              {
                type: 'text',
                text: isModal
                  ? ` Switch Agent / Profile  (${items.length - 1} agents)  [Esc: close]`
                  : ` Agents & Profiles — ${state.profile || 'default'}  (${items.length - 1} agents)`,
                fg: THEME.accent,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[j/k] [Space/Enter:open] [r:start/stop] [x:interrupt] [f:follow] ',
                fg: THEME.muted,
              },
            ],
          },
          {
            type: 'scroll',
            id: isModal ? 'agentsModalScroll' : 'agentsViewScroll',
            height: 'fill',
            ensureVisible: `picker-card-${cursor}`,
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: items.map((item, idx) => ({
                  ...renderScopeCard({
                    item,
                    index: idx,
                    selected: idx === cursor,
                    onClick: () => {
                      state.pickerCursor = idx
                      onSelectItem?.(item)
                      redraw?.()
                    },
                  }),
                  id: `picker-card-${idx}`,
                })),
              },
            ],
          },
          ...(state.quickFollowTarget
            ? [
                {
                  type: 'layout',
                  direction: 'horizontal',
                  height: 1,
                  bg: THEME.cardBg,
                  inner: [
                    {
                      type: 'text',
                      text: ` Quick follow -> ${state.quickFollowTarget}: `,
                      fg: THEME.green,
                      bold: true,
                    },
                    {
                      type: 'input',
                      id: 'quickFollowInput',
                      width: 'fill',
                      value: state.quickFollowText,
                      submitMode: 'enter',
                      clearOnSubmit: true,
                      placeholder: 'Type message & Enter (Esc cancels)...',
                      placeholderStyle: { fg: THEME.muted, italic: true },
                      fg: THEME.fg,
                      bg: THEME.panelBg,
                      onChange: (_ctx, { value }) => {
                        state.quickFollowText = value
                      },
                      onSubmit: (_ctx, { value }) => {
                        const msg = String(value || '').trim()
                        const target = state.quickFollowTarget
                        state.quickFollowTarget = null
                        state.quickFollowText = ''
                        state.mode = 'nav'
                        setFocus?.(
                          isModal ? 'agentsModalPane' : 'agentsViewPane',
                        )
                        if (msg) onSubmitQuickFollow?.(target, msg)
                        redraw?.()
                      },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
    ],
  }
}

module.exports = {
  buildScopeItems,
  renderScopeCard,
  renderAgentsPicker,
}
