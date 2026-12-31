const os = require('node:os')
const path = require('node:path')
const { THEME } = require('../theme')
const {
  discoverProfileServices,
  getServiceStatuses,
  startServices,
  stopServices,
  getBootAutostartStatus,
  enableBootAutostart,
  disableBootAutostart,
} = require('../../services')

const OverviewBuiltinPlugin =
  ({
    state,
    loader,
    getPlugins,
    onOpenAgents,
    homeDir = os.homedir(),
    repoRoot = path.resolve(__dirname, '../../..'),
    fs,
  }) =>
  (host) => {
    let cursor = 0
    let serviceRows = []
    let autostart = {
      enabled: false,
      backend: process.platform,
      supported: false,
    }
    let busyMsg = null
    let lastError = null

    const getProfileContext = () => ({
      profileName: state.profile || 'default',
      profileRoot:
        loader?.profileRoot ||
        loader?.activeProfile?.path ||
        loader?.agentsRoot ||
        host?.profileRoot ||
        null,
    })

    const refreshServices = async () => {
      const { profileName, profileRoot } = getProfileContext()
      const svcs = discoverProfileServices({
        profileRoot,
        homeDir,
        repoRoot,
        ...(fs ? { fs } : {}),
      })
      serviceRows = await getServiceStatuses(svcs)
      autostart = await getBootAutostartStatus({
        profileName,
        homeDir,
        ...(fs ? { fs } : {}),
      })
    }

    const totalRows = () => serviceRows.length + 1 // services + boot autostart row

    const runAction = async (label, fn) => {
      busyMsg = label
      lastError = null
      host?.redraw?.()
      try {
        await fn()
        await refreshServices()
      } catch (err) {
        lastError = err.message
        host?.notify?.(err.message, 'error')
      } finally {
        busyMsg = null
        host?.redraw?.()
      }
    }

    const startAllConfigured = () =>
      runAction('Starting configured services...', async () => {
        const { profileRoot } = getProfileContext()
        const svcs = discoverProfileServices({
          profileRoot,
          homeDir,
          repoRoot,
          ...(fs ? { fs } : {}),
        })
        const res = await startServices({
          services: svcs,
          onlyConfigured: true,
        })
        if (res.errors.length) {
          const msg = res.errors.map((e) => `${e.id}: ${e.error}`).join('; ')
          lastError = msg
          host?.notify?.(msg, 'error')
        } else {
          const count = res.started.filter((s) => s.started).length
          host?.notify?.(
            count
              ? `Started ${count} service${count === 1 ? '' : 's'}`
              : 'All configured services already running',
            'ok',
          )
        }
      })

    const stopAll = () =>
      runAction('Stopping services...', async () => {
        const { profileRoot } = getProfileContext()
        const svcs = discoverProfileServices({
          profileRoot,
          homeDir,
          repoRoot,
          ...(fs ? { fs } : {}),
        })
        const res = await stopServices({ services: svcs })
        host?.notify?.(
          res.stopped.length
            ? `Stopped ${res.stopped.length} service${res.stopped.length === 1 ? '' : 's'}`
            : 'No running services to stop',
          'warn',
        )
      })

    const toggleAutostart = () =>
      runAction('Updating boot autostart...', async () => {
        const { profileName, profileRoot } = getProfileContext()
        if (autostart.enabled) {
          const res = await disableBootAutostart({
            profileName,
            homeDir,
            ...(fs ? { fs } : {}),
          })
          host?.notify?.(
            res.ok ? 'Disabled boot autostart' : res.error || 'Failed',
            res.ok ? 'warn' : 'error',
          )
        } else {
          const res = await enableBootAutostart({
            profileName,
            profileRoot,
            homeDir,
            ...(fs ? { fs } : {}),
          })
          host?.notify?.(
            res.ok
              ? `Enabled boot autostart (${res.backend})`
              : res.warning || res.error || 'Failed',
            res.ok ? 'ok' : 'error',
          )
        }
      })

    const toggleRow = async (idx) => {
      if (idx === serviceRows.length) {
        await toggleAutostart()
        return
      }
      const row = serviceRows[idx]
      if (!row?.service) return
      await runAction(
        row.running ? `Stopping ${row.name}...` : `Starting ${row.name}...`,
        async () => {
          const { profileRoot } = getProfileContext()
          const svcs = discoverProfileServices({
            profileRoot,
            homeDir,
            repoRoot,
            ...(fs ? { fs } : {}),
          })
          if (row.running) {
            await stopServices({ services: svcs, serviceId: row.id })
            host?.notify?.(`Stopped ${row.name}`, 'warn')
          } else {
            const res = await startServices({
              services: svcs,
              onlyConfigured: false,
              serviceId: row.id,
            })
            if (res.errors.length) {
              lastError = res.errors[0].error
              host?.notify?.(res.errors[0].error, 'error')
            } else {
              host?.notify?.(`Started ${row.name}`, 'ok')
            }
          }
        },
      )
    }

    return {
      id: 'overview',
      name: 'Overview',
      icon: { text: '◈ ' },
      scopes: ['profile'],

      onMount: () => refreshServices(),
      onScopeChange: () => refreshServices(),

      renderBadge: ({ height, selected }) => {
        const upCount = serviceRows.filter((s) => s.running).length
        const cfgCount = serviceRows.filter((s) => s.configured).length
        const activeCount = state.agents.filter(
          (a) => a.lifecycleState === 'active' || a.lifecycleState === 'awake',
        ).length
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
                { type: 'text', text: '◈ ', fg: THEME.accent, width: 2 },
                {
                  type: 'text',
                  text: 'Overview',
                  fg: selected ? THEME.accent : THEME.fg,
                  bold: selected,
                  width: 'fill',
                },
                {
                  type: 'text',
                  text: `${upCount}/${cfgCount || serviceRows.length}`,
                  fg: upCount > 0 ? THEME.green : THEME.muted,
                },
              ],
            },
            ...(height >= 3
              ? [
                  {
                    type: 'text',
                    text: `  ${upCount}/${cfgCount} services • ${activeCount}/${state.agents.length} awake`,
                    fg: THEME.muted,
                  },
                  {
                    type: 'text',
                    text: `  [s] start all  [a] agents`,
                    fg: THEME.muted,
                  },
                ]
              : []),
          ],
        }
      },

      renderMain: () => {
        const skills = (getPlugins?.() || []).filter((p) => !p.isBuiltin)
        const counts = { active: 0, awake: 0, asleep: 0, disabled: 0 }
        for (const a of state.agents) {
          const st =
            a.lifecycleState ||
            (a.enabled === false ? 'disabled' : a.running ? 'awake' : 'asleep')
          counts[st] = (counts[st] || 0) + 1
        }
        const clamped = Math.min(Math.max(0, totalRows() - 1), cursor)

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
                  text: ` Profile Mission Control: ${state.profile || 'default'}`,
                  fg: THEME.accent,
                  bold: true,
                  width: 'fill',
                },
                {
                  type: 'text',
                  text: '[s: Start All] ',
                  fg: THEME.green,
                  bold: true,
                  onClick: () => startAllConfigured(),
                },
                {
                  type: 'text',
                  text: '[X: Stop All] ',
                  fg: THEME.red,
                  onClick: () => stopAll(),
                },
                {
                  type: 'text',
                  text: '[r: Refresh] ',
                  fg: THEME.muted,
                  onClick: () => refreshServices().then(() => host?.redraw?.()),
                },
              ],
            },
            {
              type: 'scroll',
              id: 'overviewScroll',
              height: 'fill',
              inner: [
                {
                  type: 'layout',
                  direction: 'vertical',
                  padding: [1, 1, 1, 1],
                  inner: [
                    ...(busyMsg
                      ? [
                          {
                            type: 'text',
                            text: busyMsg,
                            fg: THEME.yellow,
                            bold: true,
                            margin: [0, 0, 0, 1],
                          },
                        ]
                      : []),
                    ...(lastError
                      ? [
                          {
                            type: 'text',
                            text: `Error: ${lastError}`,
                            fg: THEME.red,
                            bold: true,
                            margin: [0, 0, 0, 1],
                          },
                        ]
                      : []),
                    {
                      type: 'text',
                      text: 'Background Services  ([Space/Enter] toggle selected)',
                      fg: THEME.cyan,
                      bold: true,
                    },
                    ...(serviceRows.length
                      ? serviceRows.map((s, idx) => {
                          const sel = idx === clamped
                          const dot = s.running ? '●' : s.configured ? '○' : '·'
                          const dotFg = s.running
                            ? THEME.green
                            : s.configured
                              ? THEME.yellow
                              : THEME.muted
                          const stLabel = s.running
                            ? `running (pid ${s.pid || '?'})`
                            : s.configured
                              ? 'stopped'
                              : 'unconfigured'
                          return {
                            type: 'layout',
                            direction: 'horizontal',
                            height: 1,
                            bg: sel ? THEME.cardBg : undefined,
                            onClick: () => {
                              cursor = idx
                              toggleRow(idx)
                            },
                            inner: [
                              {
                                type: 'text',
                                text: `${sel ? '▸ ' : '  '}${dot} ${s.name.padEnd(22)} `,
                                fg: sel ? THEME.accent : dotFg,
                                bold: sel,
                              },
                              {
                                type: 'text',
                                text: stLabel.padEnd(22),
                                fg: s.running
                                  ? THEME.green
                                  : s.configured
                                    ? THEME.yellow
                                    : THEME.muted,
                              },
                              {
                                type: 'text',
                                text: s.configSummary || s.description,
                                fg: THEME.muted,
                                width: 'fill',
                              },
                            ],
                          }
                        })
                      : [
                          {
                            type: 'text',
                            text: '  (no service plugins found)',
                            fg: THEME.muted,
                          },
                        ]),
                    { type: 'text', text: '', height: 1 },
                    {
                      type: 'text',
                      text: 'Reboot Persistence',
                      fg: THEME.cyan,
                      bold: true,
                    },
                    {
                      type: 'layout',
                      direction: 'horizontal',
                      height: 1,
                      bg:
                        clamped === serviceRows.length
                          ? THEME.cardBg
                          : undefined,
                      onClick: () => {
                        cursor = serviceRows.length
                        toggleAutostart()
                      },
                      inner: [
                        {
                          type: 'text',
                          text: `${clamped === serviceRows.length ? '▸ ' : '  '}${autostart.enabled ? '[x]' : '[ ]'} ${'Auto-start on Reboot'.padEnd(22)} `,
                          fg: autostart.enabled ? THEME.green : THEME.fg,
                          bold: clamped === serviceRows.length,
                        },
                        {
                          type: 'text',
                          text: autostart.supported
                            ? `${autostart.enabled ? 'enabled' : 'disabled'} (${autostart.backend})`
                            : `unsupported (${autostart.backend})`,
                          fg: autostart.enabled ? THEME.green : THEME.muted,
                          width: 'fill',
                        },
                      ],
                    },
                    ...(autostart.linger === false
                      ? [
                          {
                            type: 'text',
                            text: '    Tip: run `loginctl enable-linger $USER` so systemd --user runs while logged out.',
                            fg: THEME.yellow,
                          },
                        ]
                      : []),
                    { type: 'text', text: '', height: 1 },
                    {
                      type: 'text',
                      text: 'Agents & Plugins',
                      fg: THEME.cyan,
                      bold: true,
                    },
                    {
                      type: 'text',
                      text: `  Agents (${state.agents.length}):  🔵 ${counts.active} active   🟢 ${counts.awake} awake   🟡 ${counts.asleep} asleep   🔴 ${counts.disabled} disabled`,
                      fg: THEME.fg,
                    },
                    {
                      type: 'text',
                      text: `  Skill Plugins: ${skills.length} loaded   |   Agents wake automatically on incoming messages unless disabled.`,
                      fg: THEME.muted,
                    },
                    {
                      type: 'text',
                      text: '  [Open Agents & Profiles Switcher (a)]',
                      fg: THEME.cyan,
                      bold: true,
                      margin: [0, 1, 0, 0],
                      onClick: () => onOpenAgents?.(),
                    },
                  ],
                },
              ],
            },
          ],
        }
      },

      onKey: (stroke) => {
        if (stroke === 'j' || stroke === 'down') {
          cursor = Math.min(Math.max(0, totalRows() - 1), cursor + 1)
          return true
        }
        if (stroke === 'k' || stroke === 'up') {
          cursor = Math.max(0, cursor - 1)
          return true
        }
        if (stroke === 'space' || stroke === 'enter') {
          toggleRow(Math.min(Math.max(0, totalRows() - 1), cursor))
          return true
        }
        if (stroke === 's' || stroke === 'shift+s' || stroke === 'S') {
          startAllConfigured()
          return true
        }
        if (stroke === 'shift+x' || stroke === 'X') {
          stopAll()
          return true
        }
        if (stroke === 'shift+a' || stroke === 'A') {
          toggleAutostart()
          return true
        }
        if (stroke === 'r') {
          refreshServices().then(() => host?.redraw?.())
          return true
        }
        return false
      },
    }
  }

module.exports = { OverviewBuiltinPlugin }
