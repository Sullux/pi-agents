const defaultFs = require('node:fs')
const path = require('node:path')
const { loadTelegramConfig } = require('./lib/config')
const {
  bridgeStatus,
  startBridgeBackground,
  stopBridge,
} = require('./lib/bridgeRunner')

module.exports = ({ profileRoot, fs = defaultFs } = {}) => {
  const cfgPath = profileRoot
    ? path.join(profileRoot, '.page', 'telegram', 'config.yaml')
    : loadTelegramConfig().configPath
  const hasCfg = Boolean(cfgPath && fs.existsSync(cfgPath))
  const cfg = hasCfg
    ? loadTelegramConfig({ configPath: cfgPath })
    : {
        configPath: cfgPath,
        telegramHome: path.dirname(cfgPath),
        bots: [],
        managerBot: null,
        bridgePidPath: path.join(path.dirname(cfgPath), 'bridge.pid'),
        bridgeLogPath: path.join(path.dirname(cfgPath), 'bridge.log'),
      }

  const botCount = Array.isArray(cfg.bots) ? cfg.bots.length : 0
  const hasManager = Boolean(cfg.managerBot?.token)
  const configured = botCount > 0 || hasManager
  const scriptPath = path.resolve(__dirname, 'scripts', 'telegram.js')

  return [
    {
      id: 'telegram.bridge',
      name: 'Telegram Bridge',
      description: 'Routes Telegram DMs & Supergroup topics to/from agents',
      order: 30,
      dependsOn: ['events.daemon'],
      configured,
      configSummary: botCount
        ? `${botCount} agent${botCount === 1 ? '' : 's'}${hasManager ? ' + manager' : ''}`
        : hasManager
          ? 'manager account configured'
          : 'no agents enabled',
      logPath: cfg.bridgeLogPath,
      status: async () => {
        const st = bridgeStatus({ config: cfg, fs })
        return { running: Boolean(st.running), pid: st.pid || null }
      },
      start: async () => {
        const res = await startBridgeBackground({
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
        const res = await stopBridge({ config: cfg, fs })
        return { stopped: Boolean(res.stopped), pid: res.pid || null }
      },
    },
  ]
}
