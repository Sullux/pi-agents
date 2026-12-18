const { DatabaseSync } = require('node:sqlite')
const {
  deriveChannelId,
  deriveInteractionId,
} = require('@sullux/event-engine-email-plugin/lib/bridge')
const { normalizeMessage } = require('./normalize')
const { deriveDraftId, deriveEmailId } = require('./schema')
const { extractSnippet, sliceLines } = require('./snippet')

const parseJsonSafe = (raw, fallback) => {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

const tokenizeFts = (raw = '') =>
  String(raw || '')
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/"/g, '').trim())
    .filter(Boolean)
    .map((part) => `"${part}"`)
    .join(' ')

const extractBodyFromComsContent = (contentJson) => {
  const nodes = parseJsonSafe(contentJson, [])
  if (!Array.isArray(nodes)) return ''
  return (
    nodes.find((c) => c?.type === 'text/markdown')?.value ||
    nodes.find((c) => c?.type === 'text/plain')?.value ||
    ''
  )
}

const mapJoinedEmailRow = (row) => {
  if (!row) return null
  const bodyMd =
    extractBodyFromComsContent(row.coms_content) || row.body_raw || ''
  return {
    id: row.email_id,
    interactionId: row.interaction_id,
    seq: Number(row.seq || 0),
    account: row.account || 'default',
    folder: row.msg_folder || row.folder || 'INBOX',
    uidValidity: Number(row.msg_uid_validity ?? row.uid_validity ?? 0),
    uid: Number(row.msg_uid ?? row.uid ?? 0),
    messageId: row.message_id || '',
    conversationId: row.coms_conversation_id || row.conversation_id || '',
    inReplyTo: row.in_reply_to || '',
    references: parseJsonSafe(row.references_json, []),
    fromAddress: row.from_address || '',
    fromName: row.from_name || '',
    to: parseJsonSafe(row.to_json, []),
    cc: parseJsonSafe(row.cc_json, []),
    subject: row.subject || row.coms_title || '',
    normalizedSubject: row.normalized_subject || '',
    bodyMarkdown: bodyMd,
    bodyRaw: row.body_raw || '',
    flags: parseJsonSafe(row.msg_flags_json || row.flags_json, []),
    receivedAt: Number(row.received_at || 0),
    trustStatus: row.trust_status || 'pending',
    quarantineReason: row.quarantine_reason || '',
    triageSummary: row.triage_summary || '',
    decidedBy: row.decided_by || '',
    decidedAt: Number(row.decided_at || 0),
    deletedAt: Number(row.deleted_at || 0),
  }
}

const EmailStore = ({ dbPath, eventsClient, now = Date.now } = {}) => {
  if (!dbPath) throw new Error('EmailStore requires profile events.db path')
  if (!eventsClient || typeof eventsClient.emit !== 'function') {
    throw new Error(
      'EmailStore requires an eventsClient connected to events daemon',
    )
  }

  const rawDb = new DatabaseSync(dbPath, { readOnly: true })

  const emitEvent = (evt) => eventsClient.emit(evt)

  const BASE_SELECT = `
    SELECT t.*,
           i.content AS coms_content,
           i.conversation_id AS coms_conversation_id,
           c.title AS coms_title,
           m.folder AS msg_folder,
           m.uid AS msg_uid,
           m.uid_validity AS msg_uid_validity,
           m.flags_json AS msg_flags_json
    FROM email_triage t
    LEFT JOIN coms_interactions i ON i.id = t.interaction_id
    LEFT JOIN coms_conversations c ON c.id = i.conversation_id
    LEFT JOIN email_messages m ON m.account = t.account AND m.message_id = t.message_id AND m.uid > 0
  `

  const get = (idOrMsgId, { lines = null } = {}) => {
    const clean = String(idOrMsgId || '').trim()
    const row = rawDb
      .prepare(
        `${BASE_SELECT}
         WHERE t.email_id = ? OR t.interaction_id = ? OR t.message_id = ?
         LIMIT 1`,
      )
      .get(clean, clean, clean)
    if (!row) return null
    const mapped = mapJoinedEmailRow(row)
    if (lines) {
      const sliced = sliceLines(mapped.bodyMarkdown || mapped.bodyRaw, lines)
      return {
        ...mapped,
        bodyMarkdown: sliced.text,
        slicedRange: sliced.range,
        totalLines: sliced.totalLines,
      }
    }
    return mapped
  }

  const isAllowlisted = (emailAddress = '') => {
    const clean = String(emailAddress || '')
      .trim()
      .toLowerCase()
    if (!clean) return false
    const domain = clean.includes('@') ? `@${clean.split('@')[1]}` : ''
    const rows = rawDb.prepare(`SELECT pattern FROM email_allowlist`).all()
    return rows.some(
      (r) => r.pattern === clean || (domain && r.pattern === domain),
    )
  }

  const ingestEmail = async ({
    account = 'default',
    rawMsg,
    backfill = false,
  }) => {
    const norm = normalizeMessage({ account, rawMsg, now })
    const id = deriveEmailId({
      account: norm.account,
      messageId: norm.messageId,
      folder: norm.folder,
      uid: norm.uid,
    })

    const existing = get(id)
    if (existing) {
      let moved = false
      let flagsChanged = false
      if (norm.folder && existing.folder !== norm.folder) {
        await emitEvent({
          type: 'email.moved',
          version: '1.0.0',
          payload: {
            account: norm.account,
            messageId: existing.messageId,
            fromFolder: existing.folder,
            toFolder: norm.folder,
            uid: norm.uid,
            uidValidity: norm.uidValidity,
          },
        })
        moved = true
      }
      if (JSON.stringify(existing.flags) !== JSON.stringify(norm.flags)) {
        await emitEvent({
          type: 'email.flags.changed',
          version: '1.0.0',
          payload: {
            account: norm.account,
            folder: norm.folder,
            uid: norm.uid,
            messageId: existing.messageId,
            flags: norm.flags,
          },
        })
        flagsChanged = true
      }
      return {
        id,
        status: existing.trustStatus,
        created: false,
        moved,
        flagsChanged,
      }
    }

    const fromHeader = norm.fromName
      ? `${norm.fromName} <${norm.fromAddress}>`
      : norm.fromAddress || 'unknown@email.com'

    await emitEvent({
      type: 'email.received',
      version: '1.0.0',
      payload: {
        account: norm.account,
        messageId: norm.messageId,
        from: fromHeader,
        to: norm.to,
        cc: norm.cc,
        subject: norm.subject,
        date: norm.receivedAt,
        receivedAt: norm.receivedAt,
        ...(norm.inReplyTo ? { inReplyTo: norm.inReplyTo } : {}),
        references: norm.references,
        text: norm.bodyMarkdown || norm.bodyRaw || '',
        folder: norm.folder,
        uid: Number(norm.uid || 0),
        uidValidity: Number(norm.uidValidity || 0),
        flags: norm.flags,
      },
    })

    const recorded = get(id)
    if (backfill && recorded && recorded.trustStatus === 'pending') {
      await emitEvent({
        type: 'email.allowed',
        version: '1.0.0',
        deduplicationId: `triage-allowed:${id}`,
        payload: {
          emailId: id,
          interactionId: recorded.interactionId,
          account: norm.account,
          folder: norm.folder,
          from: norm.fromAddress,
          fromAddress: norm.fromAddress,
          subject: norm.subject,
          bodyMarkdown: norm.bodyMarkdown,
          receivedAt: norm.receivedAt,
          decidedBy: 'backfill',
          reason: 'historical backfill',
        },
      })
    }

    const after = get(id)
    return {
      id,
      interactionId:
        after?.interactionId || deriveInteractionId(norm.messageId),
      status: after?.trustStatus || 'pending',
      created: true,
      moved: false,
      flagsChanged: false,
    }
  }

  const allowEmail = async (
    idOrMsgId,
    { decidedBy = 'triage', reason = 'Allowed by triage' } = {},
  ) => {
    const email = get(idOrMsgId)
    if (!email) throw new Error(`Email not found: ${idOrMsgId}`)
    await emitEvent({
      type: 'email.allowed',
      version: '1.0.0',
      payload: {
        emailId: email.id,
        interactionId: email.interactionId,
        account: email.account,
        folder: email.folder,
        messageId: email.messageId,
        from: email.fromAddress,
        fromAddress: email.fromAddress,
        subject: email.subject,
        bodyMarkdown: email.bodyMarkdown,
        receivedAt: email.receivedAt,
        decidedBy,
        reason,
      },
    })
    return get(email.id)
  }

  const quarantineEmail = async (
    idOrMsgId,
    {
      summary = '',
      reason = 'Quarantined by triage',
      decidedBy = 'triage',
    } = {},
  ) => {
    const email = get(idOrMsgId)
    if (!email) throw new Error(`Email not found: ${idOrMsgId}`)
    if (!String(summary || '').trim()) {
      throw new Error(
        'Quarantine requires --summary describing the email safely',
      )
    }
    await emitEvent({
      type: 'email.quarantined',
      version: '1.0.0',
      payload: {
        emailId: email.id,
        interactionId: email.interactionId,
        account: email.account,
        folder: email.folder,
        messageId: email.messageId,
        from: email.fromAddress,
        subject: email.subject,
        receivedAt: email.receivedAt,
        decidedBy,
        reason,
        summary: String(summary).trim(),
      },
    })
    return get(email.id)
  }

  const triggerSync = async ({
    account = null,
    folder = null,
    direction = 'catchup',
    sinceUid = undefined,
    beforeUid = undefined,
    limit = undefined,
  } = {}) => {
    const payload = { direction }
    if (account) payload.account = account
    if (folder) payload.folder = folder
    if (sinceUid !== undefined) payload.sinceUid = Number(sinceUid)
    if (beforeUid !== undefined) payload.beforeUid = Number(beforeUid)
    if (limit !== undefined) payload.limit = Number(limit)
    return emitEvent({
      type: 'email.sync.requested',
      version: '1.0.0',
      payload,
    })
  }

  const recordMove = async (
    idOrMsgId,
    { toFolder, uid = 0, uidValidity = 0 } = {},
  ) => {
    const email = get(idOrMsgId)
    if (!email) throw new Error(`Email not found: ${idOrMsgId}`)
    await emitEvent({
      type: 'email.moved',
      version: '1.0.0',
      payload: {
        account: email.account,
        messageId: email.messageId,
        fromFolder: email.folder,
        toFolder,
        uid: Number(uid || email.uid || 0),
        uidValidity: Number(uidValidity || email.uidValidity || 0),
      },
    })
    return get(email.id)
  }

  const recordFlagsChanged = async (idOrMsgId, { flags = [] } = {}) => {
    const email = get(idOrMsgId)
    if (!email) throw new Error(`Email not found: ${idOrMsgId}`)
    await emitEvent({
      type: 'email.flags.changed',
      version: '1.0.0',
      payload: {
        account: email.account,
        folder: email.folder,
        uid: Number(email.uid || 0),
        messageId: email.messageId,
        flags,
      },
    })
    return get(email.id)
  }

  const recordFolderCreated = async ({ account = 'default', folder }) => {
    await emitEvent({
      type: 'email.folder.created',
      version: '1.0.0',
      payload: { account, folder },
    })
    return { account, folder }
  }

  const ensureComsParticipants = async ({
    account,
    to = [],
    cc = [],
    conversationId = null,
    subject = '(no subject)',
  }) => {
    const senderChanId = deriveChannelId('email', account)
    await emitEvent({
      type: 'coms.channel.created',
      version: '1.0.0',
      payload: { id: senderChanId, type: 'email', address: account },
    })

    const recipients = []
    for (const addr of to) {
      const chId = deriveChannelId('email', addr)
      await emitEvent({
        type: 'coms.channel.created',
        version: '1.0.0',
        payload: { id: chId, type: 'email', address: addr },
      })
      recipients.push({ channelId: chId, role: 'to' })
    }
    for (const addr of cc) {
      const chId = deriveChannelId('email', addr)
      await emitEvent({
        type: 'coms.channel.created',
        version: '1.0.0',
        payload: { id: chId, type: 'email', address: addr },
      })
      recipients.push({ channelId: chId, role: 'cc' })
    }

    let convId = conversationId
    if (!convId) {
      convId = `conv-${deriveEmailId({ account, messageId: `${subject}:${now()}` })}`
      await emitEvent({
        type: 'coms.conversation.created',
        version: '1.0.0',
        payload: {
          id: convId,
          title: subject || '(no subject)',
          status: 'active',
          tags: ['email'],
        },
      })
    }

    return { senderChanId, recipients, conversationId: convId }
  }

  const saveDraft = async ({
    draftId = deriveDraftId(),
    account = 'default',
    folder = 'Drafts',
    inReplyToEmailId = '',
    to = [],
    cc = [],
    subject = '',
    body = '',
    localOnly = false,
    hasImap = false,
  }) => {
    const replyTarget = inReplyToEmailId ? get(inReplyToEmailId) : null
    const { senderChanId, recipients, conversationId } =
      await ensureComsParticipants({
        account,
        to,
        cc,
        conversationId: replyTarget?.conversationId || null,
        subject,
      })

    if (!localOnly && hasImap) {
      await emitEvent({
        type: 'coms.draft.save.requested',
        version: '1.0.0',
        payload: {
          id: draftId,
          conversationId,
          channelId: senderChanId,
          recipients,
          ...(replyTarget?.interactionId
            ? { replyToInteractionId: replyTarget.interactionId }
            : {}),
          content: [{ type: 'text/markdown', value: body || '' }],
          meta: { subject },
        },
      })
    } else {
      await emitEvent({
        type: 'coms.draft.saved',
        version: '1.0.0',
        payload: {
          id: draftId,
          conversationId,
          channelId: senderChanId,
          recipients,
          ...(replyTarget?.interactionId
            ? { replyToInteractionId: replyTarget.interactionId }
            : {}),
          content: [{ type: 'text/markdown', value: body || '' }],
          meta: {
            account,
            folder,
            subject,
            to,
            cc,
            inReplyToEmailId,
          },
          status: 'local',
        },
      })
    }

    const row = rawDb
      .prepare(`SELECT * FROM coms_drafts WHERE id = ?`)
      .get(draftId)
    const meta = parseJsonSafe(row?.meta, {})
    const providerDraftId = row?.provider_draft_id || ''
    const uidPart = providerDraftId.includes(':')
      ? Number(providerDraftId.split(':').pop() || 0)
      : 0
    return {
      ...(row || { id: draftId, status: localOnly ? 'local' : 'synced' }),
      id: draftId,
      account: meta.account || account,
      folder: meta.folder || folder,
      imap_uid: Number.isFinite(uidPart) ? uidPart : 0,
      subject: meta.subject || subject,
      to: meta.to || to,
      cc: meta.cc || cc,
      body: body || '',
    }
  }

  const dispatchSend = async ({
    account = 'default',
    to = [],
    cc = [],
    subject = '',
    body = '',
    inReplyToEmailId = '',
  }) => {
    const replyTarget = inReplyToEmailId ? get(inReplyToEmailId) : null
    const { senderChanId, recipients, conversationId } =
      await ensureComsParticipants({
        account,
        to,
        cc,
        conversationId: replyTarget?.conversationId || null,
        subject,
      })

    const interactionId = `int-${deriveDraftId().slice(3)}`
    await emitEvent({
      type: 'coms.interaction.dispatch.requested',
      version: '1.0.0',
      payload: {
        id: interactionId,
        conversationId,
        channelId: senderChanId,
        recipients,
        ...(replyTarget?.interactionId
          ? { replyToInteractionId: replyTarget.interactionId }
          : {}),
        tags: ['email'],
        content: [{ type: 'text/markdown', value: body || '' }],
        meta: { subject },
      },
    })

    const failEvt = rawDb
      .prepare(
        `SELECT payload FROM events
         WHERE type = 'coms.interaction.failed'
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get()
    if (failEvt) {
      const p = parseJsonSafe(failEvt.payload, {})
      if (p.interactionId === interactionId) {
        throw new Error(p.reason || 'Email dispatch failed')
      }
    }

    const sentRow = rawDb
      .prepare(`SELECT provider_unique_id FROM coms_interactions WHERE id = ?`)
      .get(interactionId)

    return {
      sent: true,
      interactionId,
      messageId: sentRow?.provider_unique_id || '',
      to,
      cc,
      subject,
    }
  }

  const addAllowlist = async (pattern, { note = '' } = {}) => {
    const clean = String(pattern || '')
      .trim()
      .toLowerCase()
    if (!clean) throw new Error('Allowlist pattern is required')
    const scope = clean.startsWith('@') ? 'domain' : 'sender'
    await emitEvent({
      type: 'email.allowlist.added',
      version: '1.0.0',
      payload: { pattern: clean, scope, note },
    })
    return { pattern: clean, scope, note }
  }

  const removeAllowlist = async (pattern) => {
    const clean = String(pattern || '')
      .trim()
      .toLowerCase()
    await emitEvent({
      type: 'email.allowlist.removed',
      version: '1.0.0',
      payload: { pattern: clean },
    })
    return { removed: clean }
  }

  const listAllowlist = () =>
    rawDb.prepare(`SELECT * FROM email_allowlist ORDER BY added_at DESC`).all()

  const search = ({
    query = '',
    account = null,
    folder = null,
    from = null,
    trustStatus = null,
    includeQuarantined = false,
    limit = 15,
    snippetChars = 240,
  } = {}) => {
    const ftsQuery = tokenizeFts(query)
    const where = ['t.deleted_at = 0']
    const params = []
    if (account) {
      where.push('t.account = ?')
      params.push(account)
    }
    if (folder) {
      where.push('COALESCE(m.folder, t.folder) = ?')
      params.push(folder)
    }
    if (from) {
      where.push('LOWER(t.from_address) LIKE ?')
      params.push(`%${String(from).toLowerCase()}%`)
    }
    if (trustStatus) {
      where.push('t.trust_status = ?')
      params.push(trustStatus)
    } else if (!includeQuarantined) {
      where.push(`t.trust_status != 'quarantined'`)
    }

    const sql = ftsQuery
      ? `SELECT t.*, i.content AS coms_content, i.conversation_id AS coms_conversation_id,
                c.title AS coms_title, m.folder AS msg_folder, m.uid AS msg_uid,
                m.uid_validity AS msg_uid_validity, m.flags_json AS msg_flags_json,
                bm25(coms_interactions_fts) AS rank
         FROM coms_interactions_fts f
         JOIN email_triage t ON t.interaction_id = f.interaction_id
         LEFT JOIN coms_interactions i ON i.id = t.interaction_id
         LEFT JOIN coms_conversations c ON c.id = i.conversation_id
         LEFT JOIN email_messages m ON m.account = t.account AND m.message_id = t.message_id AND m.uid > 0
         WHERE coms_interactions_fts MATCH ? AND ${where.join(' AND ')}
         ORDER BY rank ASC, t.received_at DESC
         LIMIT ?`
      : `${BASE_SELECT}
         WHERE ${where.join(' AND ')}
         ORDER BY t.received_at DESC
         LIMIT ?`

    const rows = rawDb
      .prepare(sql)
      .all(...(ftsQuery ? [ftsQuery, ...params, limit] : [...params, limit]))

    return rows.map((row) => {
      const mapped = mapJoinedEmailRow(row)
      const sourceText =
        mapped.trustStatus === 'quarantined'
          ? mapped.triageSummary || '[quarantined]'
          : mapped.bodyMarkdown || mapped.subject
      const snip = extractSnippet(sourceText, query, snippetChars)
      return {
        id: mapped.id,
        interactionId: mapped.interactionId,
        account: mapped.account,
        folder: mapped.folder,
        uid: mapped.uid,
        messageId: mapped.messageId,
        conversationId: mapped.conversationId,
        fromAddress: mapped.fromAddress,
        fromName: mapped.fromName,
        subject: mapped.subject,
        receivedAt: mapped.receivedAt,
        trustStatus: mapped.trustStatus,
        snippet: snip.snippet,
        lineCount: snip.lineCount,
      }
    })
  }

  const getThread = (idOrConversationId) => {
    const clean = String(idOrConversationId || '').trim()
    const direct = get(clean)
    const convId = direct ? direct.conversationId : clean
    const rows = rawDb
      .prepare(
        `${BASE_SELECT}
         WHERE (i.conversation_id = ? OR t.conversation_id = ?) AND t.deleted_at = 0
         ORDER BY t.received_at ASC`,
      )
      .all(convId, convId)
    return rows.map(mapJoinedEmailRow)
  }

  const getSyncState = (account, folder) =>
    rawDb
      .prepare(
        `SELECT * FROM email_sync_state WHERE account = ? AND folder = ?`,
      )
      .get(account, folder) || null

  const listEvents = ({ sinceSeq = 0, type = null, limit = 100 } = {}) => {
    const where = ['rowid > ?']
    const params = [Number(sinceSeq || 0)]
    if (type) {
      where.push('type = ?')
      params.push(type)
    }
    const rows = rawDb
      .prepare(
        `SELECT rowid AS seq, id, type, version, timestamp, payload
         FROM events
         WHERE ${where.join(' AND ')}
         ORDER BY rowid ASC
         LIMIT ?`,
      )
      .all(...params, limit)
    return rows.map((r) => ({
      seq: Number(r.seq),
      id: r.id,
      type: r.type,
      version: r.version,
      timestamp: Number(r.timestamp),
      payload: parseJsonSafe(r.payload, {}),
    }))
  }

  const getDispatchCursor = (subscriptionId) => {
    const row = rawDb
      .prepare(
        `SELECT last_event_seq FROM email_dispatch_cursors WHERE subscription_id = ?`,
      )
      .get(subscriptionId)
    return Number(row?.last_event_seq || 0)
  }

  const setDispatchCursor = async (subscriptionId, lastEventSeq) => {
    await emitEvent({
      type: 'email.dispatch.checkpoint',
      version: '1.0.0',
      payload: {
        subscriptionId: String(subscriptionId),
        lastEventSeq: Number(lastEventSeq || 0),
      },
    })
  }

  const close = () => {
    rawDb.close()
  }

  return {
    rawDb,
    isAllowlisted,
    get,
    ingestEmail,
    allowEmail,
    quarantineEmail,
    triggerSync,
    recordMove,
    recordFlagsChanged,
    recordFolderCreated,
    saveDraft,
    dispatchSend,
    addAllowlist,
    removeAllowlist,
    listAllowlist,
    search,
    getThread,
    getSyncState,
    listEvents,
    getDispatchCursor,
    setDispatchCursor,
    close,
  }
}

module.exports = { EmailStore }
