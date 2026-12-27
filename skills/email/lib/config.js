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

const normalizeAccount = (raw = {}, env = process.env) => {
  const emailAddress =
    env.COMS_EMAIL_EMAIL_ADDRESS ||
    env.PAGE_EMAIL_ADDRESS ||
    raw.emailAddress ||
    raw.address ||
    raw.imap?.username ||
    'default'
  const id = raw.id || raw.name || emailAddress
  const imap = {
    host: env.COMS_EMAIL_IMAP_HOST || raw.imap?.host || '',
    port: Number(env.COMS_EMAIL_IMAP_PORT || raw.imap?.port || 993),
    username:
      env.COMS_EMAIL_IMAP_USERNAME || raw.imap?.username || emailAddress,
    password: env.COMS_EMAIL_IMAP_PASSWORD || raw.imap?.password || '',
    rejectUnauthorized:
      env.COMS_EMAIL_IMAP_REJECT_UNAUTHORIZED !== undefined
        ? env.COMS_EMAIL_IMAP_REJECT_UNAUTHORIZED !== 'false' &&
          env.COMS_EMAIL_IMAP_REJECT_UNAUTHORIZED !== '0'
        : raw.imap?.rejectUnauthorized !== false,
  }
  const smtp = {
    host: env.COMS_EMAIL_SMTP_HOST || raw.smtp?.host || '',
    port: Number(env.COMS_EMAIL_SMTP_PORT || raw.smtp?.port || 465),
    username:
      env.COMS_EMAIL_SMTP_USERNAME || raw.smtp?.username || emailAddress,
    password: env.COMS_EMAIL_SMTP_PASSWORD || raw.smtp?.password || '',
    rejectUnauthorized:
      env.COMS_EMAIL_SMTP_REJECT_UNAUTHORIZED !== undefined
        ? env.COMS_EMAIL_SMTP_REJECT_UNAUTHORIZED !== 'false' &&
          env.COMS_EMAIL_SMTP_REJECT_UNAUTHORIZED !== '0'
        : raw.smtp?.rejectUnauthorized !== false,
  }
  const folders =
    Array.isArray(raw.folders) && raw.folders.length > 0
      ? raw.folders
      : ['INBOX']

  return {
    id,
    name: raw.name || emailAddress,
    emailAddress,
    ...(raw.agent ? { agent: String(raw.agent) } : {}),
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
    idx === 0 ? normalizeAccount(acc, env) : normalizeAccount(acc, {}),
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
  resolveActiveProfileDir,
  resolveDefaultEmailHome,
  loadEmailConfig,
}
