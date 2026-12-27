const defaultFs = require('node:fs')
const { THEME } = require('../theme')

const ConfigBuiltinPlugin =
  ({ runtime, fs = defaultFs }) =>
  (host) => {
    let cursor = 0

    const getFiles = (scope) => runtime?.listScopeConfigFiles?.(scope) || []

    const readPreview = (filePath) => {
      if (!filePath || !fs.existsSync?.(filePath)) {
        return '(file does not exist yet — press [e] or [Space] to create & open in editor)'
      }
      try {
        const raw = fs.readFileSync(filePath, 'utf8')
        return raw.slice(0, 8000) || '(empty file)'
      } catch (err) {
        return `Error reading file: ${err.message}`
      }
    }

    return {
      id: 'config',
      name: 'Config',
      icon: { text: '⚙ ' },
      scopes: ['profile', 'agent', 'context'],

      onScopeChange: () => {
        cursor = 0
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
                    text: '  [e/Space] open in $EDITOR',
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
                  text: ` Config & AGENTS.md Cascade (${scope.agent?.slug || scope.profile || 'profile'})`,
                  fg: THEME.magenta,
                  bold: true,
                  width: 'fill',
                },
                {
                  type: 'text',
                  text: '[j/k:select] [e/Space:open in editor] ',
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
                  width: '40%',
                  height: 'fill',
                  inner: [
                    {
                      type: 'layout',
                      direction: 'vertical',
                      padding: [1, 0, 1, 0],
                      inner: files.length
                        ? files.map((f, idx) => {
                            const sel = idx === clamped
                            return {
                              type: 'text',
                              text: `${sel ? '▸ ' : '  '}[${f.layer}] ${f.label}${f.exists ? '' : ' (new)'}`,
                              fg: sel
                                ? THEME.accent
                                : f.exists
                                  ? THEME.fg
                                  : THEME.muted,
                              bg: sel ? THEME.cardBg : undefined,
                              bold: sel,
                              onClick: () => {
                                cursor = idx
                                host.redraw()
                              },
                            }
                          })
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
                              text: picked.path,
                              fg: THEME.cyan,
                              bold: true,
                            },
                            {
                              type: 'text',
                              wrap: true,
                              text: readPreview(picked.path),
                              fg: THEME.fg,
                              margin: [0, 1, 0, 0],
                            },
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
        if (stroke === 'j' || stroke === 'down') {
          cursor = Math.min(Math.max(0, files.length - 1), cursor + 1)
          return true
        }
        if (stroke === 'k' || stroke === 'up') {
          cursor = Math.max(0, cursor - 1)
          return true
        }
        if (stroke === 'e' || stroke === 'space' || stroke === 'enter') {
          const picked = files[cursor]
          if (picked) host.openInEditor?.(picked.path)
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
      ],
    }
  }

module.exports = { ConfigBuiltinPlugin }
