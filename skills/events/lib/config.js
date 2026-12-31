const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')

const readJsonSafe = (filePath) => {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

const parseConfigFile = (filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return {}
  const raw = fs.readFileSync(filePath, 'utf8')
  if (/\.ya?ml$/i.test(filePath)) return YAML.parse(raw) || {}
  return JSON.parse(raw) || {}
}

const resolveEnvValue = (val, env = process.env) => {
  if (val && typeof val === 'object' && typeof val.env === 'string') {
    const varName = val.env.trim().replace(/^\$/, '')
    return varName && env[varName] !== undefined ? String(env[varName]) : ''
  }
  return val
}

const resolveEnvDeep = (node, env = process.env) => {
  if (node && typeof node === 'object' && typeof node.env === 'string') {
    return resolveEnvValue(node, env)
  }
  if (Array.isArray(node)) return node.map((x) => resolveEnvDeep(x, env))
  if (node && typeof node === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(node)) {
      out[k] = resolveEnvDeep(v, env)
    }
    return out
  }
  return node
}

const normalizeTelegramConfigForDaemon = (
  rawTelegramConfig,
  { eventsHome, env = process.env },
) => {
  if (!rawTelegramConfig) return null
  const defaultAllowed = (
    Array.isArray(rawTelegramConfig.defaultAllowedUserIds)
      ? rawTelegramConfig.defaultAllowedUserIds
      : []
  )
    .map(Number)
    .filter((uid) => Number.isFinite(uid) && uid > 0)

  const normalizeBot = (b, overrides = {}) => {
    const token =
      resolveEnvValue(b?.token, env) ||
      (b?.tokenEnv ? String(env[b.tokenEnv] || '') : '')
    const rawAllowed = (
      Array.isArray(b?.allowedUserIds) ? b.allowedUserIds : []
    )
      .map(Number)
      .filter((uid) => Number.isFinite(uid) && uid > 0)
    const allowedUserIds = [...new Set([...defaultAllowed, ...rawAllowed])]
    return {
      ...b,
      ...overrides,
      token: token === undefined || token === null ? '' : String(token),
      allowedUserIds,
    }
  }

  const bots = (
    Array.isArray(rawTelegramConfig.bots) ? rawTelegramConfig.bots : []
  ).map((b) =>
    normalizeBot(b, {
      ignoreGroupInbound:
        b?.ignoreGroupInbound !== undefined
          ? Boolean(b.ignoreGroupInbound)
          : Boolean(rawTelegramConfig.supergroupChatId) &&
            b?.role !== 'manager' &&
            !b?.canManageBots,
    }),
  )

  if (
    rawTelegramConfig.managerBot &&
    typeof rawTelegramConfig.managerBot === 'object'
  ) {
    const mgr = normalizeBot(
      {
        id: rawTelegramConfig.managerBot.id || 'manager',
        role: 'manager',
        canManageBots: true,
        allowPairing: true,
        ignoreGroupInbound: false,
        ...rawTelegramConfig.managerBot,
      },
      { canManageBots: true, allowPairing: true, ignoreGroupInbound: false },
    )
    if (mgr.token && !bots.some((b) => b.id === mgr.id)) {
      bots.push(mgr)
    }
  }

  return {
    ...rawTelegramConfig,
    filesDir: rawTelegramConfig.filesDir || path.join(eventsHome, 'files'),
    bots,
  }
}

const resolveActiveProfileDir = ({
  profileFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  const cfgDir = path.join(homeDir, '.config', 'page')
  const sysCfg = readJsonSafe(path.join(cfgDir, 'config.json')) || {}
  const profiles = readJsonSafe(path.join(cfgDir, 'profiles.json')) || {}
  const activeName =
    profileFlag || env.PAGE_PROFILE || sysCfg.activeProfile || 'default'
  const entry = profiles[activeName]
  if (entry && entry.path) {
    return { name: activeName, path: entry.path }
  }
  return null
}

const resolveEventsHome = ({
  dirFlag = null,
  profileFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (dirFlag) return path.resolve(dirFlag)
  if (env.PAGE_EVENTS_HOME) return path.resolve(env.PAGE_EVENTS_HOME)
  const profile = resolveActiveProfileDir({ profileFlag, env, homeDir })
  if (profile) {
    return path.join(profile.path, '.page', 'events')
  }
  return path.join(homeDir, '.page', 'events')
}

const loadEventsConfig = ({
  dirFlag = null,
  profileFlag = null,
  configPath = null,
  endpointFlag = null,
  tokenFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  const eventsHome = resolveEventsHome({
    dirFlag,
    profileFlag,
    env,
    homeDir,
  })
  const candidates = [
    configPath,
    env.PAGE_EVENTS_CONFIG,
    path.join(eventsHome, 'config.yaml'),
    path.join(eventsHome, 'config.yml'),
    path.join(eventsHome, 'config.json'),
  ].filter(Boolean)

  let fileData = {}
  let loadedFrom = null
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      fileData = parseConfigFile(candidate)
      loadedFrom = candidate
      break
    }
  }

  const dbPath = path.resolve(
    env.PAGE_EVENTS_DB || fileData.dbPath || path.join(eventsHome, 'events.db'),
  )
  const socketPath = path.resolve(
    env.PAGE_EVENTS_SOCKET ||
      fileData.socketPath ||
      path.join(eventsHome, 'events.sock'),
  )
  const endpoint =
    endpointFlag ||
    env.PAGE_EVENTS_URL ||
    fileData.endpoint ||
    `unix://${socketPath}`
  const token =
    tokenFlag ||
    env.PAGE_EVENTS_TOKEN ||
    fileData.token ||
    fileData.authToken ||
    ''

  const resolvedEmailConfigPath = fileData.emailConfigPath
    ? path.isAbsolute(fileData.emailConfigPath)
      ? fileData.emailConfigPath
      : path.resolve(eventsHome, fileData.emailConfigPath)
    : null
  const rawEmailConfig =
    fileData.email ||
    (resolvedEmailConfigPath && fs.existsSync(resolvedEmailConfigPath)
      ? parseConfigFile(resolvedEmailConfigPath)
      : null)
  const emailConfig = rawEmailConfig
    ? resolveEnvDeep(rawEmailConfig, env)
    : null

  const defaultTelegramConfigPath = path.resolve(
    eventsHome,
    '..',
    'telegram',
    'config.yaml',
  )
  const resolvedTelegramConfigPath = fileData.telegramConfigPath
    ? path.isAbsolute(fileData.telegramConfigPath)
      ? fileData.telegramConfigPath
      : path.resolve(eventsHome, fileData.telegramConfigPath)
    : env.PAGE_TELEGRAM_CONFIG
      ? path.resolve(env.PAGE_TELEGRAM_CONFIG)
      : fs.existsSync(defaultTelegramConfigPath)
        ? defaultTelegramConfigPath
        : null
  const rawTelegramConfig =
    fileData.telegram ||
    (resolvedTelegramConfigPath && fs.existsSync(resolvedTelegramConfigPath)
      ? parseConfigFile(resolvedTelegramConfigPath)
      : null)
  const telegramConfig = normalizeTelegramConfigForDaemon(rawTelegramConfig, {
    eventsHome,
    env,
  })

  return {
    loadedFrom,
    eventsHome,
    dbPath,
    socketPath,
    endpoint,
    token,
    host: fileData.host || '127.0.0.1',
    port: fileData.port !== undefined ? Number(fileData.port) : undefined,
    authToken: fileData.authToken || token || undefined,
    authTokens: Array.isArray(fileData.authTokens)
      ? fileData.authTokens
      : undefined,
    heartbeatMs:
      fileData.heartbeatMs !== undefined ? Number(fileData.heartbeatMs) : 15000,
    schedulesConfig: fileData.schedules || {},
    emailConfig,
    telegramConfig,
    plugins: Array.isArray(fileData.plugins) ? fileData.plugins : [],
    disableDefaultPlugins: Array.isArray(fileData.disableDefaultPlugins)
      ? fileData.disableDefaultPlugins
      : [],
    daemonPidPath: path.join(eventsHome, 'daemon.pid'),
    routerPidPath: path.join(eventsHome, 'router.pid'),
    hooksPath: path.join(eventsHome, 'subscriptions.yaml'),
    hooksDir: path.join(eventsHome, 'hooks'),
    nodeId:
      fileData.nodeId || path.basename(path.dirname(eventsHome)) || 'default',
  }
}

module.exports = {
  resolveActiveProfileDir,
  resolveEventsHome,
  loadEventsConfig,
}
