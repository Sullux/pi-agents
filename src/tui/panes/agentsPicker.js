const { INPUT_CARET, THEME, paneBorderStyle } = require('../theme')

const buildScopeItems = ({ state, loader, plugins = [] }) => {
  const runningCount = state.agents.filter((a) => a.running).length
  const profileRoot =
    loader?.profileRoot ||
    loader?.activeProfile?.path ||
    loader?.agentsRoot ||
    '-'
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

const renderScopeCard = ({ item, selected, onClick }) => {
  const indent = '  '.repeat(item.depth || 0)
  const bg = selected ? THEME.cardBg : THEME.panelBg

  if (item.kind === 'profile') {
    return {
      type: 'border',
      height: 5,
      padding: [1, 0, 1, 0],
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
                  text: '[Space/Enter] open profile menu   [n] new agent',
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
  const lifecycle =
    ag.lifecycleState ||
    (ag.enabled === false
      ? 'disabled'
      : !ag.running
        ? 'asleep'
        : ag.busy || (ag.queuedFollowUps || 0) > 0
          ? 'active'
          : 'awake')
  const badgeMap = {
    disabled: { dot: '🔴', fg: THEME.red, word: 'disabled' },
    asleep: { dot: '🟡', fg: THEME.yellow, word: 'asleep' },
    awake: { dot: '🟢', fg: THEME.green, word: 'awake' },
    active: { dot: '🔵', fg: THEME.cyan, word: 'active' },
  }
  const {
    dot,
    fg: dotFg,
    word: statusWord,
  } = badgeMap[lifecycle] || badgeMap.asleep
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
    padding: [1, 0, 1, 0],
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
                text: `${indent}${selected ? '▸ ' : '  '}${dot} ${ag.name && ag.name !== ag.slug ? `${ag.name} (${ag.slug})` : ag.slug}  [${statusWord}]`,
                fg: selected ? THEME.accent : dotFg,
                bold: true,
              },
              {
                type: 'text',
                text: `${indent}  ${ag.model || 'default'} • ${ag.thinking || 'off'} • ctx ${ctxPct}`,
                fg: THEME.fg,
              },
              {
                type: 'text',
                text: `${indent}  ${ag.description ? ag.description : ag.groups?.length ? `groups: ${ag.groups.join(',')}` : `cwd: ${ag.cwd || ag.home || '-'}`}${ag.queuedFollowUps ? ` • q:${ag.queuedFollowUps}` : ''}`,
                fg: THEME.muted,
              },
            ],
          },
          {
            type: 'layout',
            direction: 'vertical',
            width: 'fill',
            bg,
            inner: [0, 1, 2].map((lineIdx) => ({
              type: 'text',
              text: feedLines[lineIdx] || '',
              fg: lineIdx === feedLines.length - 1 ? THEME.fg : THEME.muted,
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
  const focused = isModal
    ? state.agentsModalOpen
    : state.focusRing === 'agents' && !state.agentsModalOpen
  const currentItem = items[cursor]
  const runVerb =
    currentItem?.kind === 'agent' && currentItem.agent?.running
      ? 'sleep'
      : 'wake'
  const enableVerb =
    currentItem?.kind === 'agent' && currentItem.agent?.enabled === false
      ? 'enable'
      : 'disable'

  const cardRows = []
  items.forEach((item, idx) => {
    cardRows.push(
      renderScopeCard({
        item,
        selected: idx === cursor,
        onClick: () => {
          state.pickerCursor = idx
          onSelectItem?.(item)
        },
      }),
    )
    if (idx < items.length - 1) {
      cardRows.push({ type: 'text', text: '', height: 1, bg: THEME.bg })
    }
  })

  if (state.agents.length === 0) {
    cardRows.push({
      type: 'text',
      text: '  No agents registered yet — press [n] to create your first agent.',
      fg: THEME.yellow,
      bg: THEME.bg,
      margin: [0, 1, 0, 0],
    })
  }

  return {
    type: 'border',
    id: isModal ? 'agentsModalPane' : 'agentsViewPane',
    focusable: true,
    order: isModal ? 50 : 1,
    width: isModal ? '92%' : 'fill',
    height: isModal ? '86%' : 'fill',
    padding: [1, 0, 1, 0],
    clip: true,
    bg: THEME.bg,
    ...paneBorderStyle(focused, Boolean(state.quickFollowTarget)),
    inner: [
      {
        type: 'layout',
        direction: 'vertical',
        width: 'fill',
        height: 'fill',
        bg: THEME.bg,
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            bg: THEME.bg,
            inner: [
              {
                type: 'text',
                text: ` Agents & Profiles – ${state.profile || 'default'}`,
                fg: THEME.accent,
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: `[Enter:open] [n:new] [e:${enableVerb}] [r:${runVerb}] [x:int] [f:follow] [d:remove]${isModal ? ' [Esc:close]' : ''}`,
                fg: THEME.muted,
              },
            ],
          },
          {
            type: 'scroll',
            id: isModal ? 'agentsModalScroll' : 'agentsViewScroll',
            height: 'fill',
            bg: THEME.bg,
            margin: [0, 1, 0, 0],
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                bg: THEME.bg,
                inner: cardRows,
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
                      text: ` follow @${state.quickFollowTarget} > `,
                      fg: THEME.green,
                      bold: true,
                    },
                    {
                      type: 'input',
                      id: 'quickFollowInput',
                      width: 'fill',
                      caret: INPUT_CARET,
                      value: state.quickFollowText,
                      placeholder:
                        'Quick follow message... (Enter send, Esc cancel)',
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
