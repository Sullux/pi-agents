const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')

const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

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

const resolveDefaultTelegramHome = ({
  profileFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (env.PAGE_TELEGRAM_HOME) return path.resolve(env.PAGE_TELEGRAM_HOME)
  const profile = resolveActiveProfileDir({ profileFlag, env, homeDir })
  if (profile) {
    return path.join(profile.path, '.page', 'telegram')
  }
  return path.join(homeDir, '.page', 'telegram')
}

const resolveConfigValue = (val, env = process.env) => {
  if (val && typeof val === 'object' && typeof val.env === 'string') {
    const varName = val.env.trim().replace(/^\$/, '')
    return varName && env[varName] !== undefined ? String(env[varName]) : ''
  }
  return val === undefined || val === null ? '' : String(val)
}

const normalizeBotConfig = (raw = {}, defaults = {}, env = process.env) => {
  const id = String(raw.id || '').trim()
  if (!id) return null
  const token =
    resolveConfigValue(raw.token, env) ||
    (raw.tokenEnv ? String(env[raw.tokenEnv] || '') : '')
  const rawAllowed = (
    Array.isArray(raw.allowedUserIds) ? raw.allowedUserIds : []
  )
    .map((uid) => Number(uid))
    .filter((uid) => Number.isFinite(uid))
  const defaultAllowed = Array.isArray(defaults.defaultAllowedUserIds)
    ? defaults.defaultAllowedUserIds
    : []
  const allowedUserIds = [...new Set([...defaultAllowed, ...rawAllowed])]
  const role = raw.role ? String(raw.role) : 'agent'
  const isManager = role === 'manager' || Boolean(raw.canManageBots)

  return {
    id,
    role,
    agent: raw.agent === null ? null : toSlug(raw.agent || id) || id,
    token,
    ...(raw.tokenEnv ? { tokenEnv: String(raw.tokenEnv) } : {}),
    username: raw.username ? String(raw.username) : null,
    allowedUserIds,
    canManageBots: isManager,
    allowPairing:
      raw.allowPairing !== undefined ? Boolean(raw.allowPairing) : isManager,
    ignoreGroupInbound:
      raw.ignoreGroupInbound !== undefined
        ? Boolean(raw.ignoreGroupInbound)
        : !isManager && Boolean(defaults.supergroupChatId),
    ...(Array.isArray(raw.allowedGroupChatIds)
      ? {
          allowedGroupChatIds: raw.allowedGroupChatIds
            .map((x) => Number(x))
            .filter((x) => Number.isFinite(x)),
        }
      : {}),
    topicMode: ['lazy', 'always', 'off'].includes(raw.topicMode)
      ? raw.topicMode
      : defaults.topicMode || 'off',
    pollTimeoutSec:
      typeof raw.pollTimeoutSec === 'number'
        ? raw.pollTimeoutSec
        : (defaults.pollTimeoutSec ?? 30),
    parseMode: raw.parseMode || defaults.parseMode || 'HTML',
    maxInlineCodeChars:
      typeof raw.maxInlineCodeChars === 'number'
        ? raw.maxInlineCodeChars
        : (defaults.maxInlineCodeChars ?? 2000),
    defaultContext: raw.defaultContext ? String(raw.defaultContext) : null,
    defaultCwd: raw.defaultCwd ? String(raw.defaultCwd) : null,
    autoCreateContexts: raw.autoCreateContexts !== false,
    autoReply:
      raw.autoReply !== undefined ? Boolean(raw.autoReply) : defaults.autoReply,
  }
}

const loadTelegramConfig = ({
  configPath = null,
  profileFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  const explicitPath = configPath || env.PAGE_TELEGRAM_CONFIG || null
  const resolvedExplicit = explicitPath ? path.resolve(explicitPath) : null
  const telegramHome = resolvedExplicit
    ? path.dirname(resolvedExplicit)
    : resolveDefaultTelegramHome({
        profileFlag,
        env,
        homeDir,
      })
  const defaultPath = resolvedExplicit || path.join(telegramHome, 'config.yaml')
  const candidates = resolvedExplicit
    ? [resolvedExplicit]
    : [
        defaultPath,
        path.join(telegramHome, 'config.yml'),
        path.join(telegramHome, 'config.json'),
      ]

  let fileData = {}
  let loadedFrom = null
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      fileData = parseConfigFile(candidate)
      loadedFrom = path.resolve(candidate)
      break
    }
  }

  const defaultAllowedUserIds = (
    Array.isArray(fileData.defaultAllowedUserIds)
      ? fileData.defaultAllowedUserIds
      : []
  )
    .map((uid) => Number(uid))
    .filter((uid) => Number.isFinite(uid) && uid > 0)

  const supergroupChatId =
    fileData.supergroupChatId !== undefined &&
    fileData.supergroupChatId !== null &&
    fileData.supergroupChatId !== ''
      ? Number(fileData.supergroupChatId)
      : null

  const defaults = {
    defaultAllowedUserIds,
    supergroupChatId: Number.isFinite(supergroupChatId)
      ? supergroupChatId
      : null,
    topicMode: ['lazy', 'always', 'off'].includes(fileData.topicMode)
      ? fileData.topicMode
      : 'off',
    pollTimeoutSec:
      typeof fileData.pollTimeoutSec === 'number'
        ? fileData.pollTimeoutSec
        : 30,
    parseMode: fileData.parseMode || 'HTML',
    maxInlineCodeChars:
      typeof fileData.maxInlineCodeChars === 'number'
        ? fileData.maxInlineCodeChars
        : 2000,
    autoReply: fileData.autoReply !== false,
  }

  const bots = (Array.isArray(fileData.bots) ? fileData.bots : [])
    .map((b) => normalizeBotConfig(b, defaults, env))
    .filter(Boolean)

  let managerBot = null
  if (fileData.managerBot && typeof fileData.managerBot === 'object') {
    managerBot = normalizeBotConfig(
      {
        id: fileData.managerBot.id || 'manager',
        agent: null,
        role: 'manager',
        canManageBots: true,
        allowPairing: true,
        ignoreGroupInbound: false,
        ...fileData.managerBot,
      },
      defaults,
      env,
    )
    if (
      managerBot &&
      managerBot.token &&
      !bots.some((b) => b.id === managerBot.id)
    ) {
      bots.push(managerBot)
    }
  } else {
    managerBot =
      bots.find((b) => b.id === fileData.managerBotId) ||
      bots.find((b) => b.role === 'manager' || b.canManageBots) ||
      null
  }

  return {
    telegramHome,
    configPath: loadedFrom || defaultPath,
    loadedFrom,
    raw: fileData,
    ...defaults,
    managerBot,
    filesDir: fileData.filesDir ? path.resolve(fileData.filesDir) : null,
    bots,
    bridgePidPath: path.join(telegramHome, 'bridge.pid'),
    bridgeLogPath: path.join(telegramHome, 'bridge.log'),
  }
}

const saveTelegramConfig = ({ configPath, data }) => {
  const target = path.resolve(configPath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (/\.json$/i.test(target)) {
    fs.writeFileSync(target, JSON.stringify(data, null, 2), 'utf8')
  } else {
    fs.writeFileSync(target, YAML.stringify(data), 'utf8')
  }
  return target
}

module.exports = {
  toSlug,
  resolveActiveProfileDir,
  resolveDefaultTelegramHome,
  normalizeBotConfig,
  loadTelegramConfig,
  saveTelegramConfig,
}
