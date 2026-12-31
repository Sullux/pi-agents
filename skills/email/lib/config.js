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

const resolveDefaultEmailHome = ({
  profileFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (env.PAGE_EMAIL_HOME) return path.resolve(env.PAGE_EMAIL_HOME)
  const profile = resolveActiveProfileDir({ profileFlag, env, homeDir })
  if (profile) {
    return path.join(profile.path, '.page', 'email')
  }
  return path.join(homeDir, '.page', 'email')
}

const parseConfigFile = (filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return {}
  const raw = fs.readFileSync(filePath, 'utf8')
  if (/\.ya?ml$/i.test(filePath)) {
    return YAML.parse(raw) || {}
  }
  return JSON.parse(raw) || {}
}

const resolveConfigValue = (val, env = process.env) => {
  if (val && typeof val === 'object' && typeof val.env === 'string') {
    const varName = val.env.trim().replace(/^\$/, '')
    return varName && env[varName] !== undefined ? String(env[varName]) : ''
  }
  return val === undefined || val === null ? '' : String(val)
}

const parseStartDateMs = (raw) => {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  const str = String(raw).trim()
  if (!str) return null
  if (/^-?\d{10,16}$/.test(str)) {
    const n = Number(str)
    return Number.isFinite(n) ? n : null
  }
  const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnly) {
    const d = new Date(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]),
      0,
      0,
      0,
      0,
    )
    return Number.isFinite(d.getTime()) ? d.getTime() : null
  }
  const parsed = Date.parse(str)
  return Number.isFinite(parsed) ? parsed : null
}

const normalizeAccount = (
  raw = {},
  env = process.env,
  { applyGlobalEnv = true } = {},
) => {
  const gEnv = applyGlobalEnv ? env : {}
  const rawEmail = resolveConfigValue(raw.emailAddress || raw.address, env)
  const rawImapUser = resolveConfigValue(raw.imap?.username, env)
  const rawSmtpUser = resolveConfigValue(raw.smtp?.username, env)
  const emailAddress =
    gEnv.COMS_EMAIL_EMAIL_ADDRESS ||
    gEnv.PAGE_EMAIL_ADDRESS ||
    rawEmail ||
    rawImapUser ||
    'default'
  const id = raw.id || raw.name || emailAddress
  const imap = {
    host: gEnv.COMS_EMAIL_IMAP_HOST || resolveConfigValue(raw.imap?.host, env),
    port: Number(
      gEnv.COMS_EMAIL_IMAP_PORT ||
        resolveConfigValue(raw.imap?.port, env) ||
        993,
    ),
    username: gEnv.COMS_EMAIL_IMAP_USERNAME || rawImapUser || emailAddress,
    password:
      gEnv.COMS_EMAIL_IMAP_PASSWORD ||
      resolveConfigValue(raw.imap?.password, env),
    rejectUnauthorized:
      gEnv.COMS_EMAIL_IMAP_REJECT_UNAUTHORIZED !== undefined
        ? gEnv.COMS_EMAIL_IMAP_REJECT_UNAUTHORIZED !== 'false' &&
          gEnv.COMS_EMAIL_IMAP_REJECT_UNAUTHORIZED !== '0'
        : raw.imap?.rejectUnauthorized !== false,
  }
  const smtp = {
    host: gEnv.COMS_EMAIL_SMTP_HOST || resolveConfigValue(raw.smtp?.host, env),
    port: Number(
      gEnv.COMS_EMAIL_SMTP_PORT ||
        resolveConfigValue(raw.smtp?.port, env) ||
        465,
    ),
    username: gEnv.COMS_EMAIL_SMTP_USERNAME || rawSmtpUser || emailAddress,
    password:
      gEnv.COMS_EMAIL_SMTP_PASSWORD ||
      resolveConfigValue(raw.smtp?.password, env),
    rejectUnauthorized:
      gEnv.COMS_EMAIL_SMTP_REJECT_UNAUTHORIZED !== undefined
        ? gEnv.COMS_EMAIL_SMTP_REJECT_UNAUTHORIZED !== 'false' &&
          gEnv.COMS_EMAIL_SMTP_REJECT_UNAUTHORIZED !== '0'
        : raw.smtp?.rejectUnauthorized !== false,
  }
  const folders =
    Array.isArray(raw.folders) && raw.folders.length > 0
      ? raw.folders
      : ['INBOX']
  const startDate = parseStartDateMs(raw.startDate)

  return {
    id,
    name: raw.name || emailAddress,
    emailAddress,
    ...(raw.agent ? { agent: String(raw.agent) } : {}),
    ...(startDate !== null ? { startDate } : {}),
    folders,
    draftsFolder: raw.draftsFolder || 'Drafts',
    allowSend: Boolean(raw.allowSend),
    imap,
    smtp,
  }
}

const loadEmailConfig = ({
  configPath = null,
  profileFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  const emailHome = resolveDefaultEmailHome({ profileFlag, env, homeDir })
  const candidates = [
    configPath,
    env.PAGE_EMAIL_CONFIG,
    path.join(emailHome, 'config.yaml'),
    path.join(emailHome, 'config.yml'),
    path.join(emailHome, 'config.json'),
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

  const rawAccounts =
    Array.isArray(fileData.accounts) && fileData.accounts.length > 0
      ? fileData.accounts
      : [fileData]
  const accounts = rawAccounts.map((acc, idx) =>
    normalizeAccount(acc, env, { applyGlobalEnv: idx === 0 }),
  )

  return {
    emailHome,
    loadedFrom,
    comsDb: env.PAGE_EMAIL_COMS_DB || fileData.comsDb || null,
    allowSend: Boolean(fileData.allowSend || env.PAGE_EMAIL_ALLOW_SEND === '1'),
    accounts,
  }
}

module.exports = {
  resolveConfigValue,
  resolveActiveProfileDir,
  resolveDefaultEmailHome,
  loadEmailConfig,
}
