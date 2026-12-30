const crypto = require('node:crypto')
const fs = require('node:fs')
const YAML = require('yaml')
const { loadTelegramConfig, saveTelegramConfig, toSlug } = require('./config')

const generatePairingCode = () => String(crypto.randomInt(100000, 999999))

const buildNewBotDeepLink = ({
  managerUsername,
  suggestedUsername,
  suggestedName = null,
}) => {
  const mgr = String(managerUsername || '')
    .replace(/^@/, '')
    .trim()
  const botUser = String(suggestedUsername || '')
    .replace(/^@/, '')
    .trim()
  if (!mgr || !botUser) return ''
  const base = `https://t.me/newbot/${encodeURIComponent(mgr)}/${encodeURIComponent(botUser)}`
  return suggestedName
    ? `${base}?name=${encodeURIComponent(suggestedName)}`
    : base
}

const telegramJsonCall = async ({
  token,
  method,
  body = {},
  fetchImpl = globalThis.fetch,
  baseUrl = 'https://api.telegram.org',
}) => {
  if (!token) throw new Error('Bot token is required')
  const res = await fetchImpl(
    `${baseUrl.replace(/\/+$/, '')}/bot${token}/${method}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  )
  const parsed = await res.json().catch(() => null)
  if (!res.ok || !parsed?.ok) {
    throw new Error(
      `Telegram ${method} failed (${parsed?.error_code || res.status}): ${parsed?.description || res.statusText}`,
    )
  }
  return parsed.result
}

const sendManagedBotPromptButton = async ({
  token,
  chatId,
  requestId = crypto.randomInt(1, 2147483647),
  suggestedUsername,
  suggestedName,
  text,
  fetchImpl = globalThis.fetch,
}) => {
  await telegramJsonCall({
    token,
    method: 'setMySettings',
    body: { can_manage_bots: true },
    fetchImpl,
  }).catch(() => {})

  return telegramJsonCall({
    token,
    method: 'sendMessage',
    body: {
      chat_id: Number(chatId),
      text:
        text ||
        `Tap the button below to create bot @${suggestedUsername} (${suggestedName || suggestedUsername}) and link it automatically:`,
      reply_markup: {
        keyboard: [
          [
            {
              text: `Create Bot: ${suggestedName || suggestedUsername}`,
              request_managed_bot: {
                request_id: requestId,
                ...(suggestedName ? { suggested_name: suggestedName } : {}),
                ...(suggestedUsername
                  ? { suggested_username: suggestedUsername }
                  : {}),
              },
            },
          ],
        ],
        one_time_keyboard: true,
        resize_keyboard: true,
      },
    },
    fetchImpl,
  })
}

const pollForPairingCode = async ({
  token,
  code,
  timeoutMs = 30000,
  pollTimeoutSec = 5,
  fetchImpl = globalThis.fetch,
}) => {
  const deadline = Date.now() + timeoutMs
  let offset
  const re = new RegExp(`^\\/(?:pair|start)\\s+(?:pair_)?${code}\\b`, 'i')

  while (Date.now() < deadline) {
    const updates = await telegramJsonCall({
      token,
      method: 'getUpdates',
      body: {
        ...(offset !== undefined ? { offset } : {}),
        timeout: Math.min(
          pollTimeoutSec,
          Math.max(1, Math.ceil((deadline - Date.now()) / 1000)),
        ),
      },
      fetchImpl,
    })

    for (const u of updates || []) {
      if (typeof u.update_id === 'number') {
        offset = Math.max(offset || 0, u.update_id + 1)
      }
      const msg = u.message
      const from = msg?.from
      const text = String(msg?.text || '').trim()
      if (!msg || !from || from.is_bot) continue
      if (re.test(text)) {
        return {
          userId: Number(from.id),
          username: from.username || null,
          displayName: [from.first_name, from.last_name]
            .filter(Boolean)
            .join(' '),
          chatId: Number(msg.chat?.id || from.id),
        }
      }
    }
  }
  return null
}

const readRawTelegramFile = (configPath) => {
  if (!configPath || !fs.existsSync(configPath)) return {}
  try {
    return YAML.parse(fs.readFileSync(configPath, 'utf8')) || {}
  } catch {
    return {}
  }
}

const persistPairedUserId = ({ configPath, userId, botId = null }) => {
  const uid = Number(userId)
  if (!Number.isFinite(uid) || uid <= 0) {
    throw new Error('Valid numeric Telegram userId is required')
  }
  const cfg = loadTelegramConfig({ configPath })
  const targetPath = cfg.configPath
  const raw = readRawTelegramFile(targetPath)
  const defaults = Array.isArray(raw.defaultAllowedUserIds)
    ? raw.defaultAllowedUserIds.map(Number).filter(Number.isFinite)
    : []
  if (!defaults.includes(uid)) defaults.push(uid)
  raw.defaultAllowedUserIds = defaults

  if (botId && Array.isArray(raw.bots)) {
    raw.bots = raw.bots.map((b) => {
      if (b.id !== botId) return b
      const list = Array.isArray(b.allowedUserIds)
        ? b.allowedUserIds.map(Number).filter(Number.isFinite)
        : []
      if (!list.includes(uid)) list.push(uid)
      return { ...b, allowedUserIds: list }
    })
  }

  saveTelegramConfig({ configPath: targetPath, data: raw })
  return {
    configPath: targetPath,
    userId: uid,
    defaultAllowedUserIds: defaults,
  }
}

const persistManagedBot = ({
  configPath,
  botId = null,
  agent = null,
  username = null,
  token,
}) => {
  const cfg = loadTelegramConfig({ configPath })
  const targetPath = cfg.configPath
  const raw = readRawTelegramFile(targetPath)
  const bots = Array.isArray(raw.bots) ? [...raw.bots] : []
  const resolvedAgent = toSlug(agent || botId || username || 'assistant')
  const resolvedId = toSlug(botId || resolvedAgent || username) || 'bot'

  const entry = {
    id: resolvedId,
    agent: resolvedAgent,
    ...(username ? { username: String(username).replace(/^@/, '') } : {}),
    ...(token ? { token } : {}),
    topicMode: 'lazy',
  }

  const idx = bots.findIndex((b) => b.id === resolvedId)
  if (idx >= 0) bots[idx] = { ...bots[idx], ...entry }
  else bots.push(entry)
  raw.bots = bots

  saveTelegramConfig({ configPath: targetPath, data: raw })
  return { configPath: targetPath, bot: entry }
}

module.exports = {
  generatePairingCode,
  buildNewBotDeepLink,
  telegramJsonCall,
  sendManagedBotPromptButton,
  pollForPairingCode,
  persistPairedUserId,
  persistManagedBot,
}
