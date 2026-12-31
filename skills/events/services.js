const defaultFs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const { loadEventsConfig } = require('./lib/config')
const {
  daemonStatus,
  startDaemonBackground,
  stopDaemon,
} = require('./lib/daemonManager')
const {
  loadHooks,
  routerStatus,
  startRouterBackground,
  stopRouter,
} = require('./lib/hooks')

const readYamlSafe = (filePath, fs = defaultFs) => {
  if (!filePath || !fs.existsSync(filePath)) return null
  try {
    return YAML.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

module.exports = ({ profileRoot, fs = defaultFs } = {}) => {
  const dirFlag = profileRoot ? path.join(profileRoot, '.page', 'events') : null
  const cfg = loadEventsConfig({ ...(dirFlag ? { dirFlag } : {}) })
  const scriptPath = path.resolve(__dirname, 'scripts', 'events.js')

  const hooks = loadHooks(cfg.hooksPath, fs, { hooksDir: cfg.hooksDir })
  const enabledHooks = hooks.filter((h) => h.enabled !== false)

  const emailCfg = profileRoot
    ? readYamlSafe(path.join(profileRoot, '.page', 'email', 'config.yaml'), fs)
    : null
  const emailCount = Array.isArray(emailCfg?.accounts)
    ? emailCfg.accounts.length
    : 0

  const tgCfg = profileRoot
    ? readYamlSafe(
        path.join(profileRoot, '.page', 'telegram', 'config.yaml'),
        fs,
      )
    : null
  const tgBots = Array.isArray(tgCfg?.bots) ? tgCfg.bots.length : 0
  const hasManagerBot = Boolean(tgCfg?.managerBot?.token)

  const hasRooms = Boolean(
    profileRoot &&
    fs.existsSync(path.join(profileRoot, '.page', 'rooms', 'rooms.db')),
  )

  const daemonConfigured = Boolean(
    enabledHooks.length > 0 ||
    emailCount > 0 ||
    tgBots > 0 ||
    hasManagerBot ||
    hasRooms ||
    (cfg.configPath && fs.existsSync(cfg.configPath)) ||
    (cfg.dbPath && fs.existsSync(cfg.dbPath)),
  )

  const summaryParts = []
  if (emailCount) summaryParts.push(`${emailCount} email`)
  if (tgBots) summaryParts.push(`${tgBots} bot${tgBots === 1 ? '' : 's'}`)
  if (enabledHooks.length) {
    summaryParts.push(
      `${enabledHooks.length} hook${enabledHooks.length === 1 ? '' : 's'}`,
    )
  }

  return [
    {
      id: 'events.daemon',
      name: 'Events Daemon',
      description: 'Event bus, IMAP email sync, Telegram poller & schedules',
      order: 10,
      dependsOn: [],
      configured: daemonConfigured,
      configSummary: summaryParts.length
        ? summaryParts.join(', ')
        : 'no integrations configured',
      logPath: path.join(cfg.eventsHome, 'daemon.log'),
      status: async () => {
        const st = await daemonStatus({ config: cfg, fs })
        return { running: Boolean(st.running), pid: st.pid || null }
      },
      start: async () => {
        const res = await startDaemonBackground({
          config: cfg,
          scriptPath,
          fs,
        })
        return {
          started: Boolean(res.started || res.alreadyRunning),
          pid: res.pid || null,
        }
      },
      stop: async () => {
        const res = await stopDaemon({ config: cfg, fs })
        return { stopped: Boolean(res.stopped), pid: res.pid || null }
      },
    },
    {
      id: 'events.router',
      name: 'Events Hook Router',
      description: 'Dispatches hooks (email triage/inbox, agent inbox, timers)',
      order: 20,
      dependsOn: ['events.daemon'],
      configured: enabledHooks.length > 0,
      configSummary: enabledHooks.length
        ? `${enabledHooks.length} enabled hook${enabledHooks.length === 1 ? '' : 's'}`
        : 'no enabled hooks',
      logPath: path.join(cfg.eventsHome, 'router.log'),
      status: async () => {
        const st = routerStatus({ config: cfg, fs })
        return { running: Boolean(st.running), pid: st.pid || null }
      },
      start: async () => {
        const res = startRouterBackground({
          config: cfg,
          scriptPath,
          fs,
        })
        return {
          started: Boolean(res.started || res.alreadyRunning),
          pid: res.pid || null,
        }
      },
      stop: async () => {
        const res = stopRouter({ config: cfg, fs })
        return { stopped: Boolean(res.stopped), pid: res.pid || null }
      },
    },
  ]
}
