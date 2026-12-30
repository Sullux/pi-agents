const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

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
  if (entry && entry.path) return { name: activeName, path: entry.path }
  return null
}

const resolveRoomsConfig = ({
  dirFlag = null,
  eventsDirFlag = null,
  profileFlag = null,
  endpointFlag = null,
  tokenFlag = null,
  env = process.env,
  homeDir = os.homedir(),
} = {}) => {
  const profile = resolveActiveProfileDir({ profileFlag, env, homeDir })
  const baseProfile = profile?.path || homeDir

  const roomsHome = dirFlag
    ? path.resolve(dirFlag)
    : env.PAGE_ROOMS_HOME
      ? path.resolve(env.PAGE_ROOMS_HOME)
      : path.join(baseProfile, '.page', 'rooms')

  const eventsHome = eventsDirFlag
    ? path.resolve(eventsDirFlag)
    : env.PAGE_EVENTS_HOME
      ? path.resolve(env.PAGE_EVENTS_HOME)
      : path.join(baseProfile, '.page', 'events')

  const socketPath = path.resolve(
    env.PAGE_EVENTS_SOCKET || path.join(eventsHome, 'events.sock'),
  )
  const eventsDbPath = path.resolve(
    env.PAGE_EVENTS_DB || path.join(eventsHome, 'events.db'),
  )
  const endpoint = endpointFlag || env.PAGE_EVENTS_URL || `unix://${socketPath}`
  const token = tokenFlag || env.PAGE_EVENTS_TOKEN || ''

  return {
    roomsHome,
    cursorsDbPath: path.join(roomsHome, 'cursors.db'),
    fallbackDbPath: path.join(roomsHome, 'rooms.db'),
    routerPidPath: path.join(roomsHome, 'router.pid'),
    routerLogPath: path.join(roomsHome, 'router.log'),
    eventsHome,
    socketPath,
    eventsDbPath,
    endpoint,
    token,
  }
}

module.exports = {
  toSlug,
  resolveRoomsConfig,
}
