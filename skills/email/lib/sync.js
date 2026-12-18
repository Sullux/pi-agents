const { Imap } = require('@sullux/email-client')

const createDraft = async ({
  store,
  account,
  to,
  cc = [],
  subject,
  body,
  inReplyToEmailId = '',
  folder = null,
  localOnly = false,
}) => {
  const replyTarget = inReplyToEmailId ? store.get(inReplyToEmailId) : null
  const toList =
    Array.isArray(to) && to.length > 0
      ? to
      : replyTarget?.fromAddress
        ? [replyTarget.fromAddress]
        : []
  if (toList.length === 0) {
    throw new Error(
      'Draft requires at least one recipient (--to or reply target)',
    )
  }

  const resolvedSubject =
    subject ||
    (replyTarget
      ? /^re:/i.test(replyTarget.subject)
        ? replyTarget.subject
        : `Re: ${replyTarget.subject}`
      : '(no subject)')

  const draftsFolder = folder || account.draftsFolder || 'Drafts'
  const hasImap = Boolean(account.imap?.host && account.imap?.username)

  return store.saveDraft({
    account: account.emailAddress,
    folder: draftsFolder,
    inReplyToEmailId: replyTarget?.id || inReplyToEmailId || '',
    to: toList,
    cc,
    subject: resolvedSubject,
    body: body || '',
    localOnly,
    hasImap,
  })
}

const sendEmail = async ({
  store,
  account,
  to,
  cc = [],
  subject,
  body,
  inReplyToEmailId = '',
  allowSend = false,
}) => {
  if (!allowSend && !account.allowSend) {
    throw new Error(
      'Direct email sending is disabled by default (enable allowSend: true in config and pass --confirm-send). Use `email draft` instead.',
    )
  }
  const toList = Array.isArray(to) ? to : [to].filter(Boolean)
  if (toList.length === 0) {
    throw new Error('Send requires --to <addresses>')
  }

  return store.dispatchSend({
    account: account.emailAddress,
    to: toList,
    cc,
    subject: subject || '(no subject)',
    body: body || '',
    inReplyToEmailId,
  })
}

const moveEmail = async ({
  store,
  account,
  emailId,
  targetFolder,
  imapImpl = Imap,
}) => {
  const email = store.get(emailId)
  if (!email) throw new Error(`Email not found: ${emailId}`)
  if (!targetFolder) throw new Error('Usage: email move <id> <targetFolder>')

  if (account?.imap?.host && email.uid > 0) {
    const imap = imapImpl(account.imap)
    if (typeof imap.move === 'function') {
      await imap.move({
        folder: email.folder,
        targetFolder,
        uid: email.uid,
      })
    }
  }
  return store.recordMove(email.id, { toFolder: targetFolder })
}

const flagEmail = async ({
  store,
  account,
  emailId,
  addFlags = [],
  removeFlags = [],
  imapImpl = Imap,
}) => {
  const email = store.get(emailId)
  if (!email) throw new Error(`Email not found: ${emailId}`)

  if (account?.imap?.host && email.uid > 0) {
    const imap = imapImpl(account.imap)
    if (typeof imap.setFlags === 'function') {
      await imap.setFlags({
        folder: email.folder,
        uid: email.uid,
        add: addFlags,
        remove: removeFlags,
      })
    }
  }

  const nextFlags = new Set(email.flags || [])
  for (const f of addFlags) nextFlags.add(f)
  for (const f of removeFlags) nextFlags.delete(f)
  return store.recordFlagsChanged(email.id, { flags: [...nextFlags] })
}

const createFolder = async ({ store, account, folder, imapImpl = Imap }) => {
  if (!folder) throw new Error('Usage: email folder create <name>')
  if (account?.imap?.host) {
    const imap = imapImpl(account.imap)
    if (typeof imap.createFolder === 'function') {
      await imap.createFolder(folder)
    }
  }
  return store.recordFolderCreated({
    account: account.emailAddress,
    folder,
  })
}

module.exports = {
  createDraft,
  sendEmail,
  moveEmail,
  flagEmail,
  createFolder,
}
