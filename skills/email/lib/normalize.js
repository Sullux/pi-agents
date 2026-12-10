const {
  parsedEmailAddress,
  parsedEmailAddressList,
  getConversationId,
  normalizeSubject,
  decodeRfc2047,
  parseMimeMessage,
  stripQuotedReply,
} = require('@sullux/email-client')
const { clampText } = require('./snippet')

const extractHeader = (headers = {}, key) => {
  const target = key.toLowerCase()
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === target) return v
  }
  return ''
}

const stripHtmlFallback = (html = '') =>
  String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const normalizeMessage = ({ account = 'default', rawMsg, now = Date.now }) => {
  const headers = rawMsg.headers || {}
  const messageId = String(
    rawMsg.messageId || extractHeader(headers, 'message-id') || '',
  ).trim()
  const inReplyTo = String(
    rawMsg.inReplyTo || extractHeader(headers, 'in-reply-to') || '',
  ).trim()
  const rawRefs =
    rawMsg.references || extractHeader(headers, 'references') || ''
  const references = Array.isArray(rawRefs)
    ? rawRefs.filter(Boolean)
    : String(rawRefs).trim().split(/\s+/).filter(Boolean)

  const rawFrom = rawMsg.from || extractHeader(headers, 'from') || ''
  const fromParsed = parsedEmailAddress(decodeRfc2047(rawFrom)) || {
    address: rawFrom,
    name: '',
  }

  const rawTo = rawMsg.to || extractHeader(headers, 'to') || ''
  const toList = Array.isArray(rawTo)
    ? rawTo
    : parsedEmailAddressList(decodeRfc2047(rawTo)).map((p) => p.address)

  const rawCc = rawMsg.cc || extractHeader(headers, 'cc') || ''
  const ccList = Array.isArray(rawCc)
    ? rawCc
    : parsedEmailAddressList(decodeRfc2047(rawCc)).map((p) => p.address)

  const rawSubject =
    rawMsg.subject || extractHeader(headers, 'subject') || '(no subject)'
  const subject = decodeRfc2047(rawSubject) || '(no subject)'
  const normalizedSubj = normalizeSubject(subject) || subject

  let bodyMarkdown = rawMsg.bodyMarkdown || rawMsg.text || ''
  const bodyRaw = rawMsg.bodyRaw || rawMsg.body || rawMsg.text || ''
  if (!bodyMarkdown && rawMsg.body) {
    try {
      const parsed = parseMimeMessage(headers, rawMsg.body)
      bodyMarkdown =
        stripQuotedReply(parsed.text || '') ||
        stripQuotedReply(stripHtmlFallback(parsed.html || ''))
    } catch {
      bodyMarkdown = stripQuotedReply(rawMsg.body)
    }
  }
  if (!bodyMarkdown && rawMsg.html) {
    bodyMarkdown = stripQuotedReply(stripHtmlFallback(rawMsg.html))
  }

  const dateHeader =
    rawMsg.receivedAt ||
    rawMsg.date ||
    extractHeader(headers, 'date') ||
    rawMsg.internalDate
  const parsedDate =
    typeof dateHeader === 'number'
      ? dateHeader
      : Date.parse(String(dateHeader || ''))
  const receivedAt =
    Number.isFinite(parsedDate) && parsedDate > 0 ? parsedDate : now()

  return {
    account,
    folder: rawMsg.folder || 'INBOX',
    uidValidity: Number(rawMsg.uidValidity || 0),
    uid: Number(rawMsg.uid || 0),
    messageId,
    conversationId:
      rawMsg.conversationId || getConversationId(messageId, references),
    inReplyTo,
    references,
    fromAddress: String(fromParsed.address || '').toLowerCase(),
    fromName: fromParsed.name || '',
    to: toList.filter(Boolean),
    cc: ccList.filter(Boolean),
    subject,
    normalizedSubject: normalizedSubj,
    snippet: clampText(bodyMarkdown || subject, 240),
    bodyMarkdown: String(bodyMarkdown || '').trim(),
    bodyRaw: String(bodyRaw || ''),
    flags: Array.isArray(rawMsg.flags) ? rawMsg.flags : [],
    receivedAt,
  }
}

module.exports = { normalizeMessage }
