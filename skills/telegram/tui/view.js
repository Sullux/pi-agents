const buildChecklistItems = ({ state, topics = [] }) => {
  const mgrOk = Boolean(state.managerBot?.token)
  const mgrValue = mgrOk
    ? state.managerBot.username
      ? `@${state.managerBot.username}`
      : 'Token set'
    : 'Unset'

  const pairedCount = state.defaultAllowedUserIds.length
  const pairOk = pairedCount > 0
  const pairValue = pairOk
    ? `Paired (${state.defaultAllowedUserIds.join(', ')})`
    : 'Not paired'

  const sgOk =
    Number.isFinite(Number(state.supergroupChatId)) &&
    Number(state.supergroupChatId) < 0
  const sgValue = sgOk ? `${state.supergroupChatId}` : 'Unset (for Rooms)'

  const agentsOk = state.bots.length > 0
  const agentsValue = agentsOk ? `${state.bots.length} enabled` : 'None yet'

  const items = [
    {
      kind: 'manager',
      ok: mgrOk,
      label: 'Manager Account',
      value: mgrValue,
      actionLabel: mgrOk ? '[o: Edit]' : '[o: Configure]',
      actionColor: '#7aa2f7',
    },
    {
      kind: 'pairing',
      ok: pairOk,
      label: 'Account Pairing',
      value: pairValue,
      actionLabel: state.pairing ? '[p: Cancel]' : '[p: Pair]',
      actionColor: state.pairing ? '#e0af68' : '#9ece6a',
    },
    {
      kind: 'supergroup',
      ok: sgOk,
      label: 'Rooms Supergroup',
      value: sgValue,
      actionLabel: sgOk ? '[o: Edit]' : '[o: Set Group]',
      actionColor: '#7aa2f7',
    },
    {
      kind: 'agentsHeader',
      ok: agentsOk,
      label: 'Telegram Agents',
      value: agentsValue,
      actionLabel: '[n: Add Agent]',
      actionColor: '#9ece6a',
    },
    ...state.bots.map((bot, botIdx) => ({
      kind: 'agent',
      bot,
      botIdx,
    })),
    ...topics.map((topic, topicIdx) => ({
      kind: 'topic',
      topic,
      topicIdx,
    })),
  ]

  return items
}

const renderChecklistRow = ({ item, selected, onSelect, onActivate }) => {
  const mark = item.ok ? '✓' : '✗'
  const markFg = item.ok ? '#9ece6a' : '#f7768e'
  return {
    type: 'layout',
    direction: 'horizontal',
    height: 1,
    bg: selected ? '#24283b' : undefined,
    onClick: (_ctx, ev) => {
      ev?.stopPropagation?.()
      onSelect()
    },
    inner: [
      {
        type: 'text',
        text: `${selected ? '▸ ' : '  '}${mark} `,
        fg: markFg,
        bold: true,
        width: 5,
      },
      {
        type: 'text',
        text: `${item.label.padEnd(18)} `,
        fg: selected ? '#7aa2f7' : '#c0caf5',
        bold: selected,
        width: 19,
      },
      {
        type: 'text',
        text: item.value,
        fg: item.ok ? '#a9b1d6' : '#565f89',
        width: 'fill',
      },
      {
        type: 'text',
        text: ` ${item.actionLabel} `,
        fg: item.actionColor,
        bold: true,
        onClick: (_ctx, ev) => {
          ev?.stopPropagation?.()
          onActivate()
        },
      },
    ],
  }
}

const renderAgentSubRow = ({ bot, selected, onSelect, onEdit, onDelete }) => {
  const handle = bot.username ? `@${bot.username}` : bot.id
  const userSummary = bot.allowedUserIds?.length
    ? `${bot.allowedUserIds.length} user(s)`
    : 'no users'
  return {
    type: 'layout',
    direction: 'horizontal',
    height: 1,
    bg: selected ? '#24283b' : undefined,
    onClick: (_ctx, ev) => {
      ev?.stopPropagation?.()
      onSelect()
    },
    inner: [
      {
        type: 'text',
        text: `    ${selected ? '▸ ' : '• '}`,
        fg: selected ? '#7aa2f7' : '#565f89',
        width: 6,
      },
      {
        type: 'text',
        text: `${String(bot.agent || bot.id).padEnd(21)} `,
        fg: selected ? '#7aa2f7' : '#c0caf5',
        bold: selected,
        width: 22,
      },
      {
        type: 'text',
        text: `${handle} • topics:${bot.topicMode} • ${userSummary}`,
        fg: '#a9b1d6',
        width: 'fill',
      },
      {
        type: 'text',
        text: ' [e: Edit] ',
        fg: '#7aa2f7',
        onClick: (_ctx, ev) => {
          ev?.stopPropagation?.()
          onEdit()
        },
      },
      {
        type: 'text',
        text: '[d: Remove] ',
        fg: '#f7768e',
        onClick: (_ctx, ev) => {
          ev?.stopPropagation?.()
          onDelete()
        },
      },
    ],
  }
}

const renderTelegramMain = ({
  state,
  topics,
  items,
  navIndex,
  onSelectNav,
  onActivateItem,
  onToggleBridge,
  onMint,
  onOpenEditor,
  onEditBot,
  onDeleteBot,
}) => {
  const topCount = 4
  const topItems = items.slice(0, topCount)
  const agentItems = items.filter((i) => i.kind === 'agent')
  const topicItems = items.filter((i) => i.kind === 'topic')

  return {
    type: 'layout',
    direction: 'vertical',
    height: 'fill',
    inner: [
      {
        type: 'layout',
        direction: 'horizontal',
        height: 1,
        bg: '#1f2335',
        inner: [
          {
            type: 'text',
            text: ` Telegram  •  Bridge: ${state.bridge.running ? `up (pid=${state.bridge.pid})` : 'stopped'}`,
            fg: state.bridge.running ? '#9ece6a' : '#7aa2f7',
            bold: true,
            width: 'fill',
          },
          {
            type: 'text',
            text: state.bridge.running ? '[s: Stop] ' : '[s: Start] ',
            fg: state.bridge.running ? '#f7768e' : '#9ece6a',
            bold: true,
            onClick: (_ctx, ev) => {
              ev?.stopPropagation?.()
              onToggleBridge()
            },
          },
          {
            type: 'text',
            text: '[n: Add Agent] ',
            fg: '#bb9af7',
            onClick: (_ctx, ev) => {
              ev?.stopPropagation?.()
              onMint()
            },
          },
          {
            type: 'text',
            text: '[c: $EDITOR] ',
            fg: '#565f89',
            onClick: (_ctx, ev) => {
              ev?.stopPropagation?.()
              onOpenEditor()
            },
          },
        ],
      },
      ...(!state.daemonRunning ||
      (!state.bridge.running && state.bots.length > 0)
        ? [
            {
              type: 'text',
              text: ` ⚠ ${[!state.daemonRunning ? 'Events Daemon stopped (Overview [s])' : null, !state.bridge.running && state.bots.length > 0 ? 'Bridge stopped ([s] to start)' : null].filter(Boolean).join(' · ')}`,
              fg: '#e0af68',
              bg: '#24283b',
              height: 1,
            },
          ]
        : []),
      {
        type: 'scroll',
        id: 'telegramMainScroll',
        height: 'fill',
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            padding: [1, 0, 1, 0],
            inner: [
              {
                type: 'text',
                text: '  Setup Checklist',
                fg: '#7dcfff',
                bold: true,
              },
              ...topItems.map((item, idx) =>
                renderChecklistRow({
                  item,
                  selected: idx === navIndex,
                  onSelect: () => onSelectNav(idx),
                  onActivate: () => onActivateItem(item),
                }),
              ),
              ...(agentItems.length
                ? agentItems.map((item) => {
                    const idx = items.indexOf(item)
                    return renderAgentSubRow({
                      bot: item.bot,
                      selected: idx === navIndex,
                      onSelect: () => onSelectNav(idx),
                      onEdit: () => onEditBot(item.bot),
                      onDelete: () => onDeleteBot(item.bot),
                    })
                  })
                : [
                    {
                      type: 'text',
                      text: '      (no agents have Telegram enabled — press [n] to enable an agent, or [w] to create a Telegram handle via Manager)',
                      fg: '#565f89',
                    },
                  ]),
              ...(state.pairing
                ? [
                    { type: 'text', text: '', height: 1 },
                    {
                      type: 'text',
                      text: `  ▸ Pairing active — send "/pair ${state.pairing.code}" to @${state.pairing.botUsername} in Telegram  [p / Esc: Cancel]`,
                      fg: '#e0af68',
                      bold: true,
                    },
                  ]
                : []),
              ...(state.mintLink
                ? [
                    { type: 'text', text: '', height: 1 },
                    {
                      type: 'text',
                      wrap: true,
                      text: `  ▸ Mint @${state.mintLink.suggestedUsername}: ${state.mintLink.deepLink}`,
                      fg: '#7dcfff',
                    },
                  ]
                : []),
              { type: 'text', text: '', height: 1 },
              {
                type: 'text',
                text: `  Topics & Context Bindings (${topics.length})`,
                fg: '#7dcfff',
                bold: true,
              },
              ...(topicItems.length
                ? topicItems.map((item) => {
                    const idx = items.indexOf(item)
                    const sel = idx === navIndex
                    const t = item.topic
                    return {
                      type: 'text',
                      text: `    ${sel ? '▸ ' : '• '}[${t.agent || t.bot_id}] "${t.title || t.context_title || 'General'}" -> ${t.context || '?'}`,
                      fg: sel ? '#7aa2f7' : '#c0caf5',
                      bg: sel ? '#24283b' : undefined,
                      bold: sel,
                      onClick: (_ctx, ev) => {
                        ev?.stopPropagation?.()
                        onSelectNav(idx)
                      },
                    }
                  })
                : [
                    {
                      type: 'text',
                      text: '      (none yet — topics appear once an agent receives or sends messages)',
                      fg: '#565f89',
                    },
                  ]),
            ],
          },
        ],
      },
    ],
  }
}

module.exports = {
  buildChecklistItems,
  renderTelegramMain,
}
