const os = require('node:os')
const path = require('node:path')
const {
  discoverProfileServices,
  getServiceStatuses,
  startServices,
  stopServices,
  getBootAutostartStatus,
  enableBootAutostart,
  disableBootAutostart,
} = require('../services')

const pad = (s, w) => String(s || '').padEnd(w)

const handleServicesCommand = async ({
  verb = 'status',
  serviceId = null,
  args = [],
  flags = {},
  loader,
  homeDir = os.homedir(),
  repoRoot = path.resolve(__dirname, '../..'),
  stdout = console.log,
  stderr = console.error,
} = {}) => {
  const profileName =
    flags.profile ||
    loader?.activeProfileName ||
    loader?.getProfileInfo?.()?.active ||
    'default'
  const profileRoot =
    loader?.profileRoot || loader?.activeProfile?.path || loader?.agentsRoot

  const services = discoverProfileServices({
    profileRoot,
    homeDir,
    repoRoot,
  })

  if (verb === 'list' || verb === 'status') {
    const statuses = await getServiceStatuses(services)
    const autostart = await getBootAutostartStatus({ profileName, homeDir })
    if (flags.json) {
      stdout(
        JSON.stringify(
          {
            profile: profileName,
            services: statuses.map(({ service, ...rest }) => rest),
            autostart,
          },
          null,
          2,
        ),
      )
      return 0
    }
    const lines = [
      `Profile '${profileName}' services:`,
      `${pad('SERVICE', 18)} ${pad('STATE', 16)} ${pad('PID', 8)} SUMMARY`,
    ]
    for (const s of statuses) {
      const stateLabel = s.running
        ? 'running'
        : s.configured
          ? 'stopped'
          : 'unconfigured'
      lines.push(
        `${pad(s.id, 18)} ${pad(stateLabel, 16)} ${pad(s.pid ? String(s.pid) : '-', 8)} ${s.configSummary || s.description}`,
      )
    }
    lines.push(
      `Boot Autostart: ${autostart.enabled ? `enabled (${autostart.backend})` : autostart.supported ? `disabled (${autostart.backend})` : 'unsupported'}`,
    )
    if (autostart.linger === false) {
      lines.push(
        `Tip: run 'loginctl enable-linger $USER' so services persist when logged out.`,
      )
    }
    stdout(lines.join('\n'))
    return 0
  }

  if (verb === 'start') {
    const targetId = serviceId || args[0] || null
    const res = await startServices({
      services,
      onlyConfigured: !flags.all && !targetId,
      serviceId: targetId,
    })
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return res.errors.length ? 1 : 0
    }
    for (const s of res.started) {
      stdout(
        s.alreadyRunning
          ? `${s.id}: already running (pid ${s.pid || '?'})`
          : `${s.id}: started (pid ${s.pid || '?'})`,
      )
    }
    for (const e of res.errors) stderr(`${e.id}: ${e.error}`)
    if (!res.started.length && !res.errors.length) {
      stdout('No configured services to start.')
    }
    return res.errors.length ? 1 : 0
  }

  if (verb === 'stop') {
    const targetId = serviceId || args[0] || null
    const res = await stopServices({ services, serviceId: targetId })
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return res.errors.length ? 1 : 0
    }
    for (const s of res.stopped) {
      stdout(`${s.id}: stopped (pid ${s.pid || '?'})`)
    }
    for (const e of res.errors) stderr(`${e.id}: ${e.error}`)
    if (!res.stopped.length && !res.errors.length) {
      stdout('No running services to stop.')
    }
    return res.errors.length ? 1 : 0
  }

  if (verb === 'restart') {
    const targetId = serviceId || args[0] || null
    await stopServices({ services, serviceId: targetId })
    const res = await startServices({
      services,
      onlyConfigured: !flags.all && !targetId,
      serviceId: targetId,
    })
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return res.errors.length ? 1 : 0
    }
    for (const s of res.started) {
      stdout(`${s.id}: started (pid ${s.pid || '?'})`)
    }
    for (const e of res.errors) stderr(`${e.id}: ${e.error}`)
    return res.errors.length ? 1 : 0
  }

  if (verb === 'up') {
    const res = await startServices({ services, onlyConfigured: !flags.all })
    if (!flags.foreground) {
      if (flags.json) stdout(JSON.stringify(res, null, 2))
      else {
        for (const s of res.started) {
          stdout(
            s.alreadyRunning
              ? `${s.id}: already running (pid ${s.pid || '?'})`
              : `${s.id}: started (pid ${s.pid || '?'})`,
          )
        }
      }
      return res.errors.length ? 1 : 0
    }

    stdout(`Supervising services for profile '${profileName}'...`)
    return new Promise((resolve) => {
      let stopping = false
      const timer = setInterval(async () => {
        if (stopping) return
        try {
          const fresh = discoverProfileServices({
            profileRoot,
            homeDir,
            repoRoot,
          })
          await startServices({ services: fresh, onlyConfigured: !flags.all })
        } catch {}
      }, 15000)
      timer.unref?.()

      const shutdown = async () => {
        if (stopping) return
        stopping = true
        clearInterval(timer)
        try {
          const fresh = discoverProfileServices({
            profileRoot,
            homeDir,
            repoRoot,
          })
          await stopServices({ services: fresh })
        } catch {}
        resolve(0)
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
  }

  if (verb === 'autostart') {
    const action = (args[0] || 'status').toLowerCase()
    let res
    if (action === 'enable' || action === 'on') {
      res = await enableBootAutostart({ profileName, profileRoot, homeDir })
    } else if (action === 'disable' || action === 'off') {
      res = await disableBootAutostart({ profileName, homeDir })
    } else {
      res = await getBootAutostartStatus({ profileName, homeDir })
    }
    if (flags.json) {
      stdout(JSON.stringify(res, null, 2))
      return res.ok === false ? 1 : 0
    }
    stdout(
      `Boot Autostart (${res.backend}): ${res.enabled ? 'enabled' : 'disabled'}${res.unitPath ? ` [${res.unitPath}]` : ''}`,
    )
    if (res.linger === false) {
      stdout(
        `Tip: run 'loginctl enable-linger $USER' so services persist when logged out.`,
      )
    }
    if (res.warning) stderr(`Warning: ${res.warning}`)
    if (res.error) stderr(`Error: ${res.error}`)
    return res.ok === false ? 1 : 0
  }

  stderr(
    'Usage: page services <status|start|stop|restart|up|autostart> [<id>] [--foreground] [--json]',
  )
  return 1
}

module.exports = { handleServicesCommand }
