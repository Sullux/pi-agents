const { Imap, Smtp } = require('@sullux/email-client')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const syncFolderCatchup = async ({
  store,
  account,
  folder = 'INBOX',
  imapImpl = Imap,
  limit = 100,
  reconcileFlags = true,
}) => {
  const imap = imapImpl(account.imap)
  const prevState = store.getSyncState(account.emailAddress, folder)
  let lastUid = Number(prevState?.highest_uid || 0)

  const messages = await imap.sync({
    folder,
    lastUid,
    limit: lastUid > 0 ? null : limit,
  })

  let lowestUid = Number(prevState?.lowest_uid || 0)
  let highestUid = lastUid
  let uidValidity = Number(prevState?.uid_validity || 0)
  let ingested = 0

  if (messages.length > 0) {
    const firstValidity = Number(messages[0].uidValidity || 0)
    if (uidValidity > 0 && firstValidity > 0 && firstValidity !== uidValidity) {
      lastUid = 0
      highestUid = 0
      lowestUid = 0
    }
    if (firstValidity > 0) uidValidity = firstValidity
  }

  for (const msg of messages) {
    const uid = Number(msg.uid || 0)
    if (uid > highestUid) highestUid = uid
    if (uid > 0 && (lowestUid === 0 || uid < lowestUid)) lowestUid = uid
    const res = await store.ingestEmail({
      account: account.emailAddress,
      rawMsg: { ...msg, folder },
      backfill: false,
    })
    if (res.created) ingested++
  }

  let flagsUpdated = 0
  if (
    reconcileFlags &&
    highestUid > 0 &&
    typeof imap.fetchUidFlags === 'function'
  ) {
    const activeRows = store.listActiveFolderUids(account.emailAddress, folder)
    if (activeRows.length > 0) {
      const minUid = Math.min(...activeRows.map((r) => Number(r.uid)))
      const remoteFlags = await imap.fetchUidFlags({
        folder,
        uidRange: `${minUid}:${highestUid}`,
      })
      const byUid = new Map(
        remoteFlags.map((r) => [Number(r.uid), r.flags || []]),
      )
      for (const row of activeRows) {
        const nextFlags = byUid.get(Number(row.uid))
        if (!nextFlags) continue
        if (JSON.stringify(nextFlags) !== row.flags_json) {
          await store.recordFlagsChanged(row.id, { flags: nextFlags })
          flagsUpdated++
        }
      }
    }
  }

  await store.saveSyncState({
    account: account.emailAddress,
    folder,
    uidValidity,
    lowestUid,
    highestUid,
    backfillDone: Boolean(prevState?.backfill_done),
  })

  return {
    account: account.emailAddress,
    folder,
    fetched: messages.length,
    ingested,
    flagsUpdated,
    lowestUid,
    highestUid,
  }
}

const backfillFolder = async ({
  store,
  account,
  folder = 'INBOX',
  imapImpl = Imap,
  batchSize = 50,
  maxBatches = 10,
  delayMs = 250,
}) => {
  const imap = imapImpl(account.imap)
  const state = store.getSyncState(account.emailAddress, folder)
  let lowestUid = Number(state?.lowest_uid || 0)
  let highestUid = Number(state?.highest_uid || 0)
  let uidValidity = Number(state?.uid_validity || 0)
  let batches = 0
  let totalFetched = 0
  let totalIngested = 0
  let done = Boolean(state?.backfill_done)

  if (done) {
    return {
      account: account.emailAddress,
      folder,
      batches: 0,
      totalFetched: 0,
      totalIngested: 0,
      done: true,
    }
  }

  while (batches < maxBatches) {
    if (lowestUid === 1) {
      done = true
      break
    }

    const messages = await imap.sync(
      lowestUid > 1
        ? { folder, beforeUid: lowestUid, limit: batchSize, batchSize }
        : { folder, limit: batchSize, batchSize },
    )

    batches++
    if (!messages || messages.length === 0) {
      done = true
      break
    }

    messages.sort((a, b) => Number(a.uid) - Number(b.uid))
    for (const msg of messages) {
      const uid = Number(msg.uid || 0)
      if (msg.uidValidity) uidValidity = Number(msg.uidValidity)
      if (uid > highestUid) highestUid = uid
      if (uid > 0 && (lowestUid === 0 || uid < lowestUid)) lowestUid = uid
      const res = await store.ingestEmail({
        account: account.emailAddress,
        rawMsg: { ...msg, folder },
        backfill: true,
      })
      totalFetched++
      if (res.created) totalIngested++
    }

    if (messages.length < batchSize || lowestUid <= 1) {
      done = true
    }

    await store.saveSyncState({
      account: account.emailAddress,
      folder,
      uidValidity,
      lowestUid,
      highestUid,
      backfillDone: done,
    })

    if (done) break
    if (delayMs > 0 && batches < maxBatches) await delay(delayMs)
  }

  if (done) {
    await store.saveSyncState({
      account: account.emailAddress,
      folder,
      uidValidity,
      lowestUid,
      highestUid,
      backfillDone: true,
    })
  }

  return {
    account: account.emailAddress,
    folder,
    batches,
    totalFetched,
    totalIngested,
    lowestUid,
    highestUid,
    done,
  }
}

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
  imapImpl = Imap,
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

  const references = replyTarget
    ? [
        ...new Set(
          [...(replyTarget.references || []), replyTarget.messageId].filter(
            Boolean,
          ),
        ),
      ]
    : []
  const draftsFolder = folder || account.draftsFolder || 'Drafts'

  let imapUid = 0
  if (!localOnly && account.imap?.host && account.imap?.username) {
    const imap = imapImpl(account.imap)
    const appended = await imap.append({
      folder: draftsFolder,
      flags: ['\\Draft'],
      message: {
        from: account.emailAddress,
        to: toList.join(', '),
        cc: cc.length > 0 ? cc.join(', ') : undefined,
        subject: resolvedSubject,
        inReplyTo: replyTarget?.messageId || undefined,
        references,
        text: body || '',
      },
    })
    imapUid = Number(appended?.uid || 0)
  }

  return store.recordDraft({
    account: account.emailAddress,
    folder: draftsFolder,
    imapUid,
    inReplyToEmailId: replyTarget?.id || inReplyToEmailId || '',
    to: toList,
    cc,
    subject: resolvedSubject,
    body: body || '',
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
  draftId = '',
  allowSend = false,
  smtpImpl = Smtp,
}) => {
  if (!allowSend && !account.allowSend) {
    throw new Error(
      'Direct email sending is disabled by default; create a Draft via `email draft` or enable `allowSend: true` in config.',
    )
  }
  const replyTarget = inReplyToEmailId ? store.get(inReplyToEmailId) : null
  const toList = Array.isArray(to) ? to : [to].filter(Boolean)
  if (toList.length === 0) {
    throw new Error('Send requires at least one recipient')
  }

  const references = replyTarget
    ? [
        ...new Set(
          [...(replyTarget.references || []), replyTarget.messageId].filter(
            Boolean,
          ),
        ),
      ]
    : []
  const smtp = smtpImpl(account.smtp)
  const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2, 10)}@page-email>`
  await smtp.send({
    from: account.emailAddress,
    to: toList,
    cc,
    subject,
    messageId,
    inReplyTo: replyTarget?.messageId || undefined,
    references,
    text: body || '',
  })

  await store.recordSent({
    draftId,
    account: account.emailAddress,
    messageId,
    to: toList,
    subject,
    inReplyToEmailId: replyTarget?.id || '',
  })
  return { messageId, to: toList, subject }
}

module.exports = {
  syncFolderCatchup,
  backfillFolder,
  createDraft,
  sendEmail,
}
