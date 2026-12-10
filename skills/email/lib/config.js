const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const YAML = require('yaml')

const resolveDefaultEmailHome = ({
  env = process.env,
  homeDir = os.homedir(),
} = {}) =>
  env.PAGE_AGENT_HOME
    ? path.join(env.PAGE_AGENT_HOME, 'email')
    : path.join(homeDir, '.page', 'email')

const resolveEmailDbPath = ({
  dbPath,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  if (dbPath) return dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath)
  if (env.PAGE_EMAIL_DB) return path.resolve(env.PAGE_EMAIL_DB)
  return path.join(resolveDefaultEmailHome({ env, homeDir }), 'email.db')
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
    name: raw.name || emailAddress,
    emailAddress,
    folders,
    draftsFolder: raw.draftsFolder || 'Drafts',
    allowSend: Boolean(raw.allowSend),
    imap,
    smtp,
  }
}

const loadEmailConfig = ({
  configPath = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  const defaultDir = resolveDefaultEmailHome({ env, homeDir })
  const candidates = [
    configPath,
    env.PAGE_EMAIL_CONFIG,
    path.join(defaultDir, 'config.yaml'),
    path.join(defaultDir, 'config.yml'),
    path.join(defaultDir, 'config.json'),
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

  const rawAccounts =
    Array.isArray(fileData.accounts) && fileData.accounts.length > 0
      ? fileData.accounts
      : [fileData]
  const accounts = rawAccounts.map((acc, idx) =>
    idx === 0 ? normalizeAccount(acc, env) : normalizeAccount(acc, {}),
  )

  return {
    loadedFrom,
    comsDb: env.PAGE_EMAIL_COMS_DB || fileData.comsDb || null,
    allowSend: Boolean(fileData.allowSend || env.PAGE_EMAIL_ALLOW_SEND === '1'),
    accounts,
    subscriptions: Array.isArray(fileData.subscriptions)
      ? fileData.subscriptions
      : null,
    targets: Array.isArray(fileData.targets) ? fileData.targets : [],
    memoryTarget: fileData.memoryTarget || null,
  }
}

module.exports = {
  resolveDefaultEmailHome,
  resolveEmailDbPath,
  loadEmailConfig,
}
