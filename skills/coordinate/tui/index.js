const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { ownerOf } = require('../lib/coord/owner')

const execFileAsync = promisify(execFile)

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="#e0af68" stroke-width="2"/><circle cx="8" cy="8" r="2" fill="#f7768e"/></svg>'

module.exports = (host) => {
  const state = {
    issues: [],
    selectedIndex: 0,
    loading: false,
    error: null,
  }

  const refresh = async () => {
    state.loading = true
    try {
      const { stdout } = await execFileAsync(
        'gh',
        [
          'issue',
          'list',
          '--state',
          'open',
          '--limit',
          '40',
          '--json',
          'number,title,labels,comments,url',
        ],
        { cwd: host.profileRoot || process.cwd(), timeout: 8000 },
      )
      const parsed = JSON.parse(stdout || '[]')
      state.issues = Array.isArray(parsed)
        ? parsed.map((iss) => {
            const labels = (iss.labels || []).map((l) => l.name)
            return {
              number: iss.number,
              title: iss.title,
              labels,
              needsUser: labels.includes('needs-user'),
              owner: ownerOf(iss) || null,
              url: iss.url,
              commentsCount: (iss.comments || []).length,
            }
          })
        : []
      state.error = null
    } catch (err) {
      state.error = err.message
    } finally {
      state.loading = false
      host.redraw()
    }
  }

  const visibleIssues = (scope) => {
    if (scope.level !== 'profile' && scope.agent?.slug) {
      const slug = scope.agent.slug.toLowerCase()
      const owned = state.issues.filter(
        (i) => (i.owner || '').toLowerCase() === slug || i.needsUser,
      )
      return owned
    }
    return [...state.issues].sort(
      (a, b) => Number(b.needsUser) - Number(a.needsUser),
    )
  }

  return {
    id: 'coordinate',
    name: 'Coord',
    icon: { svg: SVG_ICON, text: '◈ ' },
    gotoKey: 'o',
    scopes: ['profile', 'agent'],

    onMount: () => {
      refresh().catch(() => {})
    },

    renderBadge: ({ height, selected, scope, capabilities }) => {
      const list = visibleIssues(scope)
      const needsCount = list.filter((i) => i.needsUser).length
      return {
        type: 'layout',
        direction: 'vertical',
        height,
        bg: selected ? '#24283b' : undefined,
        inner: [
          {
            type: 'layout',
            direction: 'horizontal',
            height: 1,
            inner: [
              capabilities?.kittyGraphics
                ? { type: 'image', text: SVG_ICON, width: 2, height: 1 }
                : { type: 'text', text: '◈ ', fg: '#e0af68', width: 2 },
              {
                type: 'text',
                text: ' Coord',
                fg: selected ? '#7aa2f7' : '#c0caf5',
                bold: selected,
                width: 'fill',
              },
              {
                type: 'text',
                text: needsCount ? `${needsCount}!` : `${list.length}`,
                fg: needsCount ? '#f7768e' : '#9ece6a',
                bold: needsCount > 0,
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `   ${needsCount} needs-user • ${list.length} open`,
                  fg: needsCount ? '#f7768e' : '#565f89',
                },
                {
                  type: 'text',
                  text: '   [g o] board & needs-user',
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      const list = visibleIssues(scope)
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
                text: ` GitHub Coordinate (${scope.agent ? scope.agent.slug : 'all'}) — ${list.length} issues`,
                fg: '#e0af68',
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: state.loading
                  ? 'loading... '
                  : '[r:refresh] [Enter:open owner] ',
                fg: '#565f89',
              },
            ],
          },
          {
            type: 'scroll',
            id: 'coordMainScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: list.length
                  ? list.map((iss, idx) => {
                      const sel = idx === state.selectedIndex
                      return {
                        type: 'layout',
                        direction: 'horizontal',
                        height: 1,
                        bg: sel ? '#24283b' : undefined,
                        onClick: () => {
                          state.selectedIndex = idx
                          host.redraw()
                        },
                        inner: [
                          {
                            type: 'text',
                            text: `${sel ? '▸ ' : '  '}#${iss.number} `,
                            fg: iss.needsUser ? '#f7768e' : '#7aa2f7',
                            bold: true,
                          },
                          {
                            type: 'text',
                            text: iss.needsUser ? '[NEEDS-USER] ' : '',
                            fg: '#f7768e',
                            bold: true,
                          },
                          {
                            type: 'text',
                            text: iss.title,
                            fg: '#c0caf5',
                            width: 'fill',
                          },
                          {
                            type: 'text',
                            text: iss.owner ? ` @${iss.owner}` : '',
                            fg: '#9ece6a',
                          },
                        ],
                      }
                    })
                  : [
                      {
                        type: 'text',
                        text: state.error
                          ? `gh error: ${state.error}`
                          : 'No matching open issues.',
                        fg: '#565f89',
                      },
                    ],
              },
            ],
          },
        ],
      }
    },

    onKey: (stroke, _ev, scope) => {
      const list = visibleIssues(scope)
      if (stroke === 'j' || stroke === 'down') {
        state.selectedIndex = Math.min(
          Math.max(0, list.length - 1),
          state.selectedIndex + 1,
        )
        return true
      }
      if (stroke === 'k' || stroke === 'up') {
        state.selectedIndex = Math.max(0, state.selectedIndex - 1)
        return true
      }
      return false
    },

    actions: [
      {
        id: 'coord.refresh',
        title: 'Coord: Refresh GitHub Issues',
        keyContext: 'plugin:coordinate',
        defaultKey: 'r',
        run: () => refresh(),
      },
      {
        id: 'coord.issue.openOwner',
        title: 'Coord: Jump to Issue Owner Session',
        keyContext: 'plugin:coordinate',
        defaultKey: 'space',
        run: async () => {
          const list = visibleIssues(host.getScope())
          const iss = list[state.selectedIndex]
          if (!iss?.owner) {
            host.notify('Selected issue has no claimed owner', 'warn')
            return
          }
          await host.openContext({
            agent: iss.owner,
            context: `Issue #${iss.number}`,
          })
        },
      },
    ],
  }
}
