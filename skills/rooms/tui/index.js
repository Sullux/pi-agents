const fs = require('node:fs')
const path = require('node:path')
const { resolveRoomsConfig } = require('../lib/config')
const { RoomStore } = require('../lib/store')
const {
  routerStatus,
  startRouterBackground,
  stopRouter,
} = require('../lib/router')

const SVG_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#bb9af7" d="M2 3h12v7H6l-4 3V3z"/></svg>'

const INPUT_CARET = { mode: 'block', bg: '#e0af68', fg: '#16161e' }

module.exports = (host) => {
  const getCfg = () =>
    resolveRoomsConfig({
      ...(host.profileRoot
        ? {
            dirFlag: path.join(host.profileRoot, '.page', 'rooms'),
            eventsDirFlag: path.join(host.profileRoot, '.page', 'events'),
          }
        : {}),
    })

  const state = {
    rooms: [],
    messages: [],
    selectedIndex: 0,
    router: { running: false, pid: null },
    form: null, // { kind: 'create' | 'say', ... }
    error: null,
  }

  const visibleRooms = (scope) => {
    if (!scope || scope.level === 'profile' || !scope.agent?.slug) {
      return state.rooms
    }
    const slug = scope.agent.slug.toLowerCase()
    return state.rooms.filter((r) => r.members.includes(slug))
  }

  const refresh = async (scope) => {
    const cfg = getCfg()
    state.router = routerStatus({ config: cfg, fs })
    const store = RoomStore({ config: cfg })
    try {
      state.rooms = await store.listRooms()
      const list = visibleRooms(scope || host.getScope?.())
      if (state.selectedIndex >= list.length) {
        state.selectedIndex = Math.max(0, list.length - 1)
      }
      const picked = list[state.selectedIndex] || null
      state.messages = picked
        ? await store.listMessages(picked.id, { limit: 60 })
        : []
      state.error = null
    } catch (err) {
      state.error = err.message
    } finally {
      store.close()
    }
  }

  const openCreateForm = () => {
    const agents = (host.listAgents?.() || []).map((a) => a.slug).join(', ')
    state.form = {
      kind: 'create',
      fieldIdx: 0,
      title: '',
      members: agents || 'assistant',
      error: null,
    }
    host.enterEditMode?.('roomForm_title', {
      onCancel: () => {
        state.form = null
      },
      onKey: handleFormKey,
    })
  }

  const openSayForm = (scope) => {
    const list = visibleRooms(scope)
    if (!list[state.selectedIndex]) return
    state.form = {
      kind: 'say',
      text: '',
      error: null,
    }
    host.enterEditMode?.('roomSay_text', {
      onCancel: () => {
        state.form = null
      },
      onKey: handleFormKey,
    })
  }

  const submitForm = async () => {
    const f = state.form
    if (!f) return
    const cfg = getCfg()
    const store = RoomStore({ config: cfg })
    try {
      if (f.kind === 'create') {
        const title = String(f.title || '').trim()
        if (!title) {
          f.error = 'Room title is required.'
          host.redraw()
          return
        }
        const members = String(f.members || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        const room = await store.createRoom({ title, members })
        state.form = null
        host.exitEditMode?.()
        await refresh()
        host.notify(`Created room '${room.id}'`, 'ok')
        return
      }
      if (f.kind === 'say') {
        const list = visibleRooms(host.getScope?.())
        const picked = list[state.selectedIndex]
        const text = String(f.text || '').trim()
        if (!picked || !text) {
          f.error = 'Message text is required.'
          host.redraw()
          return
        }
        await store.postMessage({ roomId: picked.id, from: 'human', text })
        state.form = null
        host.exitEditMode?.()
        await refresh()
        host.notify(`Sent to room '${picked.id}'`, 'ok')
      }
    } catch (err) {
      f.error = err.message
      host.redraw()
    } finally {
      store.close()
    }
  }

  const handleFormKey = (stroke) => {
    const f = state.form
    if (!f) return false
    if (
      f.kind === 'create' &&
      (stroke === 'tab' || stroke === 'down' || stroke === 'up')
    ) {
      f.fieldIdx = f.fieldIdx === 0 ? 1 : 0
      host.enterEditMode?.(
        f.fieldIdx === 0 ? 'roomForm_title' : 'roomForm_members',
        {
          onCancel: () => {
            state.form = null
          },
          onKey: handleFormKey,
        },
      )
      return true
    }
    if (stroke === 'enter') {
      submitForm()
      return true
    }
    return false
  }

  return {
    id: 'rooms',
    name: 'Rooms',
    icon: { svg: SVG_ICON, text: '💬' },
    gotoKey: 'u',
    scopes: ['profile', 'agent', 'context'],

    isRelevant: (scope) => {
      if (!scope || scope.level === 'profile') return true
      const slug = scope.agent?.slug?.toLowerCase()
      if (!slug) return false
      if (
        scope.level === 'context' &&
        String(scope.context?.name || '').startsWith('room:')
      ) {
        return true
      }
      return state.rooms.some((r) => r.members.includes(slug))
    },

    onMount: async (scope) => {
      await refresh(scope)
    },

    onScopeChange: async (scope) => {
      state.form = null
      await refresh(scope)
    },

    renderBadge: ({ height, selected, scope, capabilities }) => {
      const list = visibleRooms(scope)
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
                : { type: 'text', text: '💬', fg: '#bb9af7', width: 2 },
              {
                type: 'text',
                text: ' Rooms',
                fg: selected ? '#7aa2f7' : '#c0caf5',
                bold: selected,
                width: 'fill',
              },
              {
                type: 'text',
                text: String(list.length),
                fg: list.length ? '#9ece6a' : '#565f89',
              },
            ],
          },
          ...(height >= 3
            ? [
                {
                  type: 'text',
                  text: `   router:${state.router.running ? 'up' : 'off'} • ${list.length} rooms`,
                  fg: '#565f89',
                },
                {
                  type: 'text',
                  text: '   [g u] multi-agent chat',
                  fg: '#565f89',
                },
              ]
            : []),
        ],
      }
    },

    renderMain: ({ scope }) => {
      if (state.form?.kind === 'create') {
        const f = state.form
        return {
          type: 'layout',
          direction: 'vertical',
          height: 'fill',
          padding: [1, 1, 1, 1],
          inner: [
            {
              type: 'text',
              text: 'New Multi-Agent Room',
              fg: '#bb9af7',
              bold: true,
            },
            { type: 'text', text: '', height: 1 },
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                { type: 'text', text: 'Title:   ', fg: '#c0caf5' },
                {
                  type: 'input',
                  id: 'roomForm_title',
                  width: 'fill',
                  caret: INPUT_CARET,
                  value: f.title,
                  placeholder: 'e.g. Auth Refactor',
                  fg: '#c0caf5',
                  bg: '#16161e',
                  onChange: (_ctx, { value }) => {
                    f.title = value
                  },
                  onSubmit: submitForm,
                },
              ],
            },
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                { type: 'text', text: 'Members: ', fg: '#c0caf5' },
                {
                  type: 'input',
                  id: 'roomForm_members',
                  width: 'fill',
                  caret: INPUT_CARET,
                  value: f.members,
                  placeholder: 'comma-separated agent slugs',
                  fg: '#c0caf5',
                  bg: '#16161e',
                  onChange: (_ctx, { value }) => {
                    f.members = value
                  },
                  onSubmit: submitForm,
                },
              ],
            },
            { type: 'text', text: '', height: 1 },
            {
              type: 'text',
              text: f.error || '[Tab:field] [Enter:create] [Esc:cancel]',
              fg: f.error ? '#f7768e' : '#565f89',
            },
          ],
        }
      }

      if (state.form?.kind === 'say') {
        const f = state.form
        return {
          type: 'layout',
          direction: 'vertical',
          height: 'fill',
          padding: [1, 1, 1, 1],
          inner: [
            {
              type: 'text',
              text: 'Send Message as Human',
              fg: '#9ece6a',
              bold: true,
            },
            { type: 'text', text: '', height: 1 },
            {
              type: 'input',
              id: 'roomSay_text',
              height: 1,
              width: 'fill',
              caret: INPUT_CARET,
              value: f.text,
              placeholder: 'Type message to room...',
              fg: '#c0caf5',
              bg: '#16161e',
              onChange: (_ctx, { value }) => {
                f.text = value
              },
              onSubmit: submitForm,
            },
            { type: 'text', text: '', height: 1 },
            {
              type: 'text',
              text: f.error || '[Enter:send] [Esc:cancel]',
              fg: f.error ? '#f7768e' : '#565f89',
            },
          ],
        }
      }

      const list = visibleRooms(scope)
      const picked = list[state.selectedIndex] || null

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
                text: ` Rooms (${state.router.running ? 'router:up' : 'router:off'})`,
                fg: '#bb9af7',
                bold: true,
                width: 'fill',
              },
              {
                type: 'text',
                text: '[n:new] [s:say] [p:pause] [r:router] ',
                fg: '#565f89',
              },
            ],
          },
          ...(() => {
            const evSock = path.join(getCfg().eventsHome, 'events.sock')
            const daemonUp = fs.existsSync(evSock)
            if (daemonUp && (state.router.running || list.length === 0)) {
              return []
            }
            const parts = []
            if (!daemonUp) parts.push('Events Daemon stopped')
            if (list.length > 0 && !state.router.running) {
              parts.push('Rooms Router stopped ([r] to start)')
            }
            return parts.length
              ? [
                  {
                    type: 'text',
                    text: ` ⚠ ${parts.join(' · ')}`,
                    fg: '#e0af68',
                    bg: '#24283b',
                    height: 1,
                  },
                ]
              : []
          })(),
          {
            type: 'scroll',
            id: 'roomsMainScroll',
            height: 'fill',
            inner: [
              {
                type: 'layout',
                direction: 'vertical',
                padding: [1, 0, 1, 0],
                inner: [
                  ...(list.length
                    ? list.map((r, idx) => {
                        const sel = idx === state.selectedIndex
                        return {
                          type: 'text',
                          text: `${sel ? '▸ ' : '  '}${r.paused ? '[PAUSED] ' : ''}${r.title} (${r.id})  [${r.members.join(', ')}]  ${r.messageCount} msgs`,
                          fg: sel ? '#7aa2f7' : '#c0caf5',
                          bg: sel ? '#24283b' : undefined,
                          bold: sel,
                          onClick: async () => {
                            state.selectedIndex = idx
                            await refresh(scope)
                            host.redraw()
                          },
                        }
                      })
                    : [
                        {
                          type: 'text',
                          text: 'No multi-agent rooms yet. Press [n] to start one.',
                          fg: '#565f89',
                          onClick: openCreateForm,
                        },
                      ]),
                  ...(picked
                    ? [
                        {
                          type: 'text',
                          text: `Transcript (${picked.id}):`,
                          fg: '#7dcfff',
                          bold: true,
                          margin: [0, 1, 0, 0],
                        },
                        ...(state.messages.length
                          ? state.messages.map((m) => ({
                              type: 'text',
                              wrap: true,
                              text: `  ${m.from}${m.to?.length ? ` -> ${m.to.join(',')}` : ''}: ${m.text}`,
                              fg: m.from === 'human' ? '#9ece6a' : '#c0caf5',
                            }))
                          : [
                              {
                                type: 'text',
                                text: '  (no messages yet — press [s] to post)',
                                fg: '#565f89',
                              },
                            ]),
                      ]
                    : []),
                ],
              },
            ],
          },
        ],
      }
    },

    onKey: (stroke, _ev, scope) => {
      if (state.form && stroke === 'escape') {
        state.form = null
        host.exitEditMode?.()
        return true
      }
      const list = visibleRooms(scope)
      if (stroke === 'n') {
        openCreateForm()
        return true
      }
      if (stroke === 's' || stroke === 'enter') {
        openSayForm(scope)
        return true
      }
      if (stroke === 'j' || stroke === 'down') {
        if (list.length) {
          state.selectedIndex = Math.min(
            list.length - 1,
            state.selectedIndex + 1,
          )
          refresh(scope).then(() => host.redraw())
        }
        return true
      }
      if (stroke === 'k' || stroke === 'up') {
        if (list.length) {
          state.selectedIndex = Math.max(0, state.selectedIndex - 1)
          refresh(scope).then(() => host.redraw())
        }
        return true
      }
      return false
    },

    actions: [
      {
        id: 'rooms.create',
        title: 'Rooms: New Multi-Agent Room',
        keyContext: 'plugin:rooms',
        defaultKey: 'n',
        run: () => openCreateForm(),
      },
      {
        id: 'rooms.togglePause',
        title: 'Rooms: Pause / Resume Room',
        keyContext: 'plugin:rooms',
        defaultKey: 'p',
        run: async () => {
          const list = visibleRooms(host.getScope?.())
          const picked = list[state.selectedIndex]
          if (!picked) return
          const cfg = getCfg()
          const store = RoomStore({ config: cfg })
          try {
            if (picked.paused) await store.resumeRoom({ roomId: picked.id })
            else await store.pauseRoom({ roomId: picked.id })
            await refresh()
            host.notify(
              `Room '${picked.id}' ${picked.paused ? 'resumed' : 'paused'}`,
              'ok',
            )
          } finally {
            store.close()
          }
        },
      },
      {
        id: 'rooms.router.toggle',
        title: 'Rooms: Start / Stop Router',
        keyContext: 'plugin:rooms',
        defaultKey: 'r',
        run: async () => {
          const cfg = getCfg()
          const st = routerStatus({ config: cfg, fs })
          if (st.running) {
            stopRouter({ config: cfg, fs })
            host.notify('Rooms router stopped', 'warn')
          } else {
            await startRouterBackground({
              config: cfg,
              scriptPath: path.resolve(__dirname, '../scripts/rooms.js'),
              fs,
            })
            host.notify('Rooms router started', 'ok')
          }
          await refresh()
        },
      },
    ],
  }
}
