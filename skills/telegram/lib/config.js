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
  const allowedUserIds = (
    Array.isArray(raw.allowedUserIds) ? raw.allowedUserIds : []
  )
    .map((uid) => Number(uid))
    .filter((uid) => Number.isFinite(uid))

  return {
    id,
    agent: toSlug(raw.agent || id) || id,
    token,
    ...(raw.tokenEnv ? { tokenEnv: String(raw.tokenEnv) } : {}),
    username: raw.username ? String(raw.username) : null,
    allowedUserIds,
    topicMode: ['lazy', 'always', 'off'].includes(raw.topicMode)
      ? raw.topicMode
      : defaults.topicMode || 'lazy',
    pollTimeoutSec:
      typeof raw.pollTimeoutSec === 'number'
        ? raw.pollTimeoutSec
        : (defaults.pollTimeoutSec ?? 30),
    parseMode: raw.parseMode || defaults.parseMode || 'HTML',
    maxInlineCodeChars:
      typeof raw.maxInlineCodeChars === 'number'
        ? raw.maxInlineCodeChars
        : (defaults.maxInlineCodeChars ?? 2000),
    defaultContext: raw.defaultContext
      ? String(raw.defaultContext)
      : 'Telegram',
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
  const telegramHome = resolveDefaultTelegramHome({
    profileFlag,
    env,
    homeDir,
  })
  const defaultPath = path.join(telegramHome, 'config.yaml')
  const candidates = [
    configPath,
    env.PAGE_TELEGRAM_CONFIG,
    defaultPath,
    path.join(telegramHome, 'config.yml'),
    path.join(telegramHome, 'config.json'),
  ].filter(Boolean)

  let fileData = {}
  let loadedFrom = null
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      fileData = parseConfigFile(candidate)
      loadedFrom = path.resolve(candidate)
      break
    }
  }

  const defaults = {
    topicMode: ['lazy', 'always', 'off'].includes(fileData.topicMode)
      ? fileData.topicMode
      : 'lazy',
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

  return {
    telegramHome,
    configPath: loadedFrom || defaultPath,
    loadedFrom,
    raw: fileData,
    ...defaults,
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
