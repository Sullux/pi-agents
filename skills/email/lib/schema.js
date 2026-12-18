const crypto = require('node:crypto')

const VALID_TRUST_STATUSES = new Set([
  'pending',
  'allowed',
  'quarantined',
  'archived',
])

const deriveEmailId = ({
  account = '',
  messageId = '',
  folder = '',
  uid = 0,
}) => {
  const cleanMsgId = String(messageId || '')
    .trim()
    .replace(/^<|>$/g, '')
  const seed = cleanMsgId
    ? `email:${account.toLowerCase()}:${cleanMsgId}`
    : `email-uid:${account.toLowerCase()}:${folder}:${uid}`
  return `em-${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16)}`
}

const deriveDraftId = () => `dr-${crypto.randomUUID().slice(0, 12)}`

module.exports = {
  VALID_TRUST_STATUSES,
  deriveEmailId,
  deriveDraftId,
}
