const { INPUT_CARET, THEME } = require('../../theme')
const { toSlug } = require('../../../slug')

const renderGroupForm = ({ groupForm, onChange, onSubmit }) => {
  if (!groupForm) return []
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
              text: 'New Group (Enter save • Esc cancel)',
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
                  text: ' Group Name: ',
                  fg: THEME.cyan,
                  width: 14,
                },
                {
                  type: 'input',
                  id: 'grpNameInput',
                  value: groupForm.name,
                  width: 'fill',
                  caret: INPUT_CARET,
                  onChange: (_c, { value }) => onChange(value),
                  onSubmit: () => onSubmit(),
                },
              ],
            },
            ...(groupForm.error
              ? [{ type: 'text', text: ` ${groupForm.error}`, fg: THEME.red }]
              : []),
          ],
        },
      ],
    },
  ]
}

const renderResourceForm = ({
  resourceForm,
  onNameChange,
  onPathChange,
  onSubmit,
}) => {
  if (!resourceForm) return []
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
              text: 'Shared Resource (Tab switch • Enter save • Esc cancel)',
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
                  text: ' Resource Name: ',
                  fg: THEME.cyan,
                  width: 17,
                },
                {
                  type: 'input',
                  id: 'resNameInput',
                  value: resourceForm.name,
                  width: 'fill',
                  caret: INPUT_CARET,
                  onChange: (_c, { value }) => onNameChange(value),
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
                  text: ' Target Path:   ',
                  fg: THEME.cyan,
                  width: 17,
                },
                {
                  type: 'input',
                  id: 'resPathInput',
                  value: resourceForm.path,
                  width: 'fill',
                  caret: INPUT_CARET,
                  onChange: (_c, { value }) => onPathChange(value),
                  onSubmit: () => onSubmit(),
                },
              ],
            },
            ...(resourceForm.error
              ? [
                  {
                    type: 'text',
                    text: ` ${resourceForm.error}`,
                    fg: THEME.red,
                  },
                ]
              : []),
          ],
        },
      ],
    },
  ]
}

const renderGroupsList = ({
  scope,
  items,
  navIndex,
  groupForm,
  resourceForm,
  handlers,
}) => {
  const groupItems = items.filter((i) => i.kind === 'group')
  const resItems = items.filter((i) => i.kind === 'resource')
  const idx = Math.min(Math.max(0, navIndex), Math.max(0, items.length - 1))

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
            text: scope.agent
              ? ` ⊞ Groups & Shared Resources (${scope.agent.slug})`
              : ' ⊞ Groups & Shared Resources (Profile)',
            fg: THEME.magenta,
            bold: true,
            width: 'fill',
          },
          {
            type: 'text',
            text: '[n: New Group]  [r: New Resource]  [Enter: Edit Group]  [y: YAML]  [d: Del] ',
            fg: THEME.muted,
          },
        ],
      },
      ...renderGroupForm({
        groupForm,
        onChange: handlers.onGroupNameChange,
        onSubmit: handlers.onSubmitGroup,
      }),
      ...renderResourceForm({
        resourceForm,
        onNameChange: handlers.onResNameChange,
        onPathChange: handlers.onResPathChange,
        onSubmit: handlers.onSubmitResource,
      }),
      {
        type: 'scroll',
        id: 'groupsMainScroll',
        height: 'fill',
        ensureVisible: items[idx] ? `grp-list-${idx}` : undefined,
        scrollPadding: 1,
        inner: [
          {
            type: 'layout',
            direction: 'vertical',
            padding: [1, 0, 1, 0],
            inner: [
              { type: 'text', text: '  Groups', fg: THEME.cyan, bold: true },
              ...(groupItems.length
                ? groupItems.map((item) => {
                    const iIdx = items.indexOf(item)
                    const sel = iIdx === idx
                    const g = item.group
                    const displayName = g.name || g.slug
                    const label =
                      toSlug(displayName) !== g.slug
                        ? `${displayName} (${g.slug})`
                        : displayName
                    const box = scope.agent
                      ? item.member
                        ? '[x] '
                        : '[ ] '
                      : '    '
                    const summary = [
                      g.data.model ? `model:${g.data.model}` : null,
                      g.data.cwd ? `cwd:${g.data.cwd}` : null,
                      g.data.resources?.length
                        ? `res:${g.data.resources.join(',')}`
                        : null,
                      g.data.skills?.length
                        ? `skills:${g.data.skills.join(',')}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' • ')
                    return {
                      type: 'layout',
                      id: `grp-list-${iIdx}`,
                      direction: 'horizontal',
                      height: 1,
                      bg: sel ? THEME.cardBg : undefined,
                      onClick: () => handlers.onClickGroup(iIdx, g.slug),
                      inner: [
                        {
                          type: 'text',
                          text: `${sel ? '▸ ' : '  '}${box}${label}`,
                          fg: sel
                            ? THEME.accent
                            : item.member
                              ? THEME.green
                              : THEME.fg,
                          bold: sel,
                          width: 30,
                        },
                        {
                          type: 'text',
                          text:
                            summary || '(empty group — [Enter/e] edit in TUI)',
                          fg: THEME.muted,
                          width: 'fill',
                        },
                      ],
                    }
                  })
                : [
                    {
                      type: 'text',
                      text: '    (no groups yet — press [n] to create one)',
                      fg: THEME.muted,
                    },
                  ]),
              { type: 'text', text: '', height: 1 },
              {
                type: 'text',
                text: '  Logical Resources (resources.yaml -> $AGENT_HOME/<name>)',
                fg: THEME.cyan,
                bold: true,
              },
              ...(resItems.length
                ? resItems.map((item) => {
                    const iIdx = items.indexOf(item)
                    const sel = iIdx === idx
                    return {
                      type: 'layout',
                      id: `grp-list-${iIdx}`,
                      direction: 'horizontal',
                      height: 1,
                      bg: sel ? THEME.cardBg : undefined,
                      onClick: () => handlers.onClickResource(iIdx, item),
                      inner: [
                        {
                          type: 'text',
                          text: `${sel ? '▸ ' : '  '}${item.exists ? '✓' : '✗'} `,
                          fg: item.exists ? THEME.green : THEME.red,
                          width: 5,
                        },
                        {
                          type: 'text',
                          text: item.name.padEnd(18),
                          fg: sel ? THEME.accent : THEME.fg,
                          bold: sel,
                          width: 19,
                        },
                        {
                          type: 'text',
                          text: item.resolvedPath,
                          fg: THEME.muted,
                          width: 'fill',
                        },
                      ],
                    }
                  })
                : [
                    {
                      type: 'text',
                      text: '    (no shared resources yet — press [r] to map e.g. obsidian -> ~/obsidian)',
                      fg: THEME.muted,
                    },
                  ]),
            ],
          },
        ],
      },
    ],
  }
}

module.exports = { renderGroupsList, renderResourceForm }
