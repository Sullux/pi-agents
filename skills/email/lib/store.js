const fs = require('node:fs')
const path = require('node:path')
const { EventsEngine } = require('@sullux/event-engine')
const { SqliteDb } = require('@sullux/event-engine/db/sqlite')
const communicationsPlugin = require('@sullux/event-engine-communications-plugin')
const { emailPluginFactory } = require('@sullux/event-engine-email-plugin')
const {
  deriveChannelId,
  deriveInteractionId,
} = require('@sullux/event-engine-email-plugin/lib/bridge')
const { normalizeMessage } = require('./normalize')
const { deriveDraftId, deriveEmailId } = require('./schema')
const { extractSnippet, sliceLines } = require('./snippet')
const { createTriagePlugin } = require('./triagePlugin')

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

const EmailStore = ({
  dbPath,
  now = Date.now,
  accountConfig = {},
  eventsClient = null,
} = {}) => {
  if (dbPath && dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = SqliteDb({ dbPath: dbPath || ':memory:' })
  const rawDb = db._getDb()
  const emailPlugin = emailPluginFactory({ config: accountConfig })
  const triagePlugin = createTriagePlugin({ now })

  communicationsPlugin.applySchema(db)
  emailPlugin.applySchema(db)
  triagePlugin.applySchema(db)

  const engine = EventsEngine({
    db,
    plugins: [
      communicationsPlugin,
      {
        name: emailPlugin.name,
        definitions: emailPlugin.definitions,
        upcasters: emailPlugin.upcasters,
        projections: emailPlugin.projections,
        sideEffects: (emailPlugin.sideEffects || [])
          .filter(
            (eff) =>
              eff.predicate === 'email.received' ||
              eff.predicate === 'coms.interaction.dispatch.requested' ||
              eff.predicate === 'coms.draft.save.requested' ||
              eff.predicate === 'coms.draft.discard.requested',
          )
          .map((eff) => ({
            ...eff,
            handler: (evt, ctx) =>
              eff.handler(evt, {
                ...ctx,
                engine,
                db,
                rawDb,
                context: { ...(ctx?.context || {}), config: accountConfig },
              }),
          })),
      },
      triagePlugin,
    ],
    nowFn: now,
  })

  const ingress = async (evt) => {
    const receipt = await engine.ingress(evt)
    if (eventsClient && receipt.status !== 'duplicate') {
      await eventsClient.emit({
        ...evt,
        id: receipt.id,
        partitionKey: receipt.partitionKey,
        deduplicationId: receipt.deduplicationId || receipt.id,
        timestamp: receipt.timestamp,
      })
    }
    return receipt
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

  const ingestEmail = async ({
    account = 'default',
    rawMsg,
    backfill = false,
    autoAllowAllowlist = true,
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
        await ingress({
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
        await ingress({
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

    const allowlisted = isAllowlisted(norm.fromAddress)
    const initialTrust = backfill
      ? allowlisted
        ? 'allowed'
        : 'archived'
      : 'pending'

    const fromHeader = norm.fromName
      ? `${norm.fromName} <${norm.fromAddress}>`
      : norm.fromAddress || 'unknown@email.com'

    await ingress({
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

    const interactionId = deriveInteractionId(norm.messageId)
    await ingress({
      type: 'email.triage.recorded',
      version: '1.0.0',
      payload: {
        emailId: id,
        interactionId,
        account: norm.account,
        folder: norm.folder,
        uidValidity: norm.uidValidity,
        uid: norm.uid,
        messageId: norm.messageId,
        conversationId: norm.conversationId,
        inReplyTo: norm.inReplyTo,
        references: norm.references,
        fromAddress: norm.fromAddress,
        fromName: norm.fromName,
        to: norm.to,
        cc: norm.cc,
        subject: norm.subject,
        normalizedSubject: norm.normalizedSubject,
        bodyRaw: norm.bodyRaw,
        flags: norm.flags,
        receivedAt: norm.receivedAt,
        trustStatus: initialTrust,
        decidedBy: backfill && allowlisted ? 'allowlist' : '',
        decidedAt: backfill && allowlisted ? now() : 0,
      },
    })

    let trustStatus = initialTrust
    if (!backfill && autoAllowAllowlist && allowlisted) {
      await ingress({
        type: 'email.allowed',
        version: '1.0.0',
        payload: {
          emailId: id,
          account: norm.account,
          folder: norm.folder,
          messageId: norm.messageId,
          from: norm.fromAddress,
          subject: norm.subject,
          receivedAt: norm.receivedAt,
          decidedBy: 'allowlist',
          reason: 'Matched sender/domain allowlist',
        },
      })
      trustStatus = 'allowed'
    }

    return {
      id,
      interactionId,
      status: trustStatus,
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
    await ingress({
      type: 'email.allowed',
      version: '1.0.0',
      payload: {
        emailId: email.id,
        account: email.account,
        folder: email.folder,
        messageId: email.messageId,
        from: email.fromAddress,
        subject: email.subject,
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
    await ingress({
      type: 'email.quarantined',
      version: '1.0.0',
      payload: {
        emailId: email.id,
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

  const recordMove = async (
    idOrMsgId,
    { toFolder, uid = 0, uidValidity = 0 } = {},
  ) => {
    const email = get(idOrMsgId)
    if (!email) throw new Error(`Email not found: ${idOrMsgId}`)
    await ingress({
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
    await ingress({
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
    await ingress({
      type: 'email.folder.created',
      version: '1.0.0',
      payload: { account, folder },
    })
    return { account, folder }
  }

  const recordDraft = async ({
    draftId = deriveDraftId(),
    account = 'default',
    folder = 'Drafts',
    imapUid = 0,
    inReplyToEmailId = '',
    to = [],
    cc = [],
    subject = '',
    body = '',
    messageId = '',
  }) => {
    const senderChanId = deriveChannelId('email', account)
    await ingress({
      type: 'coms.channel.created',
      version: '1.0.0',
      payload: { id: senderChanId, type: 'email', address: account },
    })

    const recipients = []
    for (const addr of to) {
      const chId = deriveChannelId('email', addr)
      await ingress({
        type: 'coms.channel.created',
        version: '1.0.0',
        payload: { id: chId, type: 'email', address: addr },
      })
      recipients.push({ channelId: chId, role: 'to' })
    }
    for (const addr of cc) {
      const chId = deriveChannelId('email', addr)
      await ingress({
        type: 'coms.channel.created',
        version: '1.0.0',
        payload: { id: chId, type: 'email', address: addr },
      })
      recipients.push({ channelId: chId, role: 'cc' })
    }

    const replyTarget = inReplyToEmailId ? get(inReplyToEmailId) : null
    const providerDraftId = imapUid > 0 ? `${folder}:${imapUid}` : undefined

    await ingress({
      type: 'coms.draft.saved',
      version: '1.0.0',
      payload: {
        id: draftId,
        ...(replyTarget?.conversationId
          ? { conversationId: replyTarget.conversationId }
          : {}),
        channelId: senderChanId,
        recipients,
        ...(replyTarget?.interactionId
          ? { replyToInteractionId: replyTarget.interactionId }
          : {}),
        content: [{ type: 'text/markdown', value: body || '' }],
        meta: {
          account,
          folder,
          imapUid,
          subject,
          to,
          cc,
          inReplyToEmailId,
          messageId,
        },
        ...(providerDraftId ? { providerDraftId } : {}),
        status: imapUid > 0 ? 'synced' : 'local',
      },
    })

    if (imapUid > 0) {
      await ingress({
        type: 'email.draft.created',
        version: '1.0.0',
        payload: {
          account,
          folder,
          uid: imapUid,
          messageId: messageId || `<${draftId}@page-email>`,
          to,
          ...(cc.length > 0 ? { cc } : {}),
          subject,
          ...(replyTarget?.messageId
            ? { inReplyTo: replyTarget.messageId }
            : {}),
          comsDraftId: draftId,
        },
      })
    }

    const row = rawDb
      .prepare(`SELECT * FROM coms_drafts WHERE id = ?`)
      .get(draftId)
    const meta = parseJsonSafe(row?.meta, {})
    return {
      ...row,
      account: meta.account || account,
      folder: meta.folder || folder,
      imap_uid: Number(meta.imapUid || imapUid || 0),
      subject: meta.subject || subject,
      to: meta.to || to,
      cc: meta.cc || cc,
      body: body || '',
    }
  }

  const recordSent = async ({
    draftId = '',
    account = 'default',
    messageId = '',
    to = [],
    cc = [],
    subject = '',
    body = '',
    inReplyToEmailId = '',
  }) => {
    const replyTarget = inReplyToEmailId ? get(inReplyToEmailId) : null
    await ingress({
      type: 'email.sent',
      version: '1.0.0',
      payload: {
        account,
        ...(messageId ? { messageId } : {}),
        from: account,
        to,
        ...(cc.length > 0 ? { cc } : {}),
        subject,
        text: body || '',
        ...(replyTarget?.messageId ? { inReplyTo: replyTarget.messageId } : {}),
      },
    })

    const senderChanId = deriveChannelId('email', account)
    const convId =
      replyTarget?.conversationId ||
      `conv-${deriveEmailId({ account, messageId })}`
    const interactionId = deriveInteractionId(messageId || `${Date.now()}`)
    const recipients = to.map((addr) => ({
      channelId: deriveChannelId('email', addr),
      role: 'to',
    }))

    await ingress({
      type: 'coms.channel.created',
      version: '1.0.0',
      payload: { id: senderChanId, type: 'email', address: account },
    })
    await ingress({
      type: 'coms.conversation.created',
      version: '1.0.0',
      payload: {
        id: convId,
        title: subject || '(no subject)',
        status: 'active',
        tags: ['email'],
      },
    })
    await ingress({
      type: 'coms.interaction.emitted',
      version: '1.0.0',
      payload: {
        id: interactionId,
        conversationId: convId,
        channelId: senderChanId,
        recipients,
        ...(replyTarget?.interactionId
          ? { replyToInteractionId: replyTarget.interactionId }
          : {}),
        ...(messageId ? { providerUniqueId: messageId } : {}),
        occurredAt: now(),
        tags: ['email', 'Sent'],
        content: [{ type: 'text/markdown', value: body || '' }],
      },
    })
    await ingress({
      type: 'coms.interaction.delivered',
      version: '1.0.0',
      payload: {
        interactionId,
        deliveredAt: now(),
        ...(draftId ? { draftId } : {}),
      },
    })
  }

  const addAllowlist = async (pattern, { note = '' } = {}) => {
    const clean = String(pattern || '')
      .trim()
      .toLowerCase()
    if (!clean) throw new Error('Allowlist pattern is required')
    const scope = clean.startsWith('@') ? 'domain' : 'sender'
    await ingress({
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
    await ingress({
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

  const saveSyncState = async ({
    account,
    folder,
    uidValidity = 0,
    lowestUid = 0,
    highestUid = 0,
    backfillDone = false,
  }) => {
    await ingress({
      type: 'email.sync.checkpoint',
      version: '1.0.0',
      payload: {
        account,
        folder,
        uidValidity,
        lowestUid,
        highestUid,
        backfillDone,
      },
    })
    return getSyncState(account, folder)
  }

  const listActiveFolderUids = (account, folder) =>
    rawDb
      .prepare(
        `SELECT t.email_id AS id,
                COALESCE(m.uid, t.uid) AS uid,
                COALESCE(m.flags_json, t.flags_json) AS flags_json,
                t.message_id, t.from_address, t.subject
         FROM email_triage t
         LEFT JOIN email_messages m ON m.account = t.account AND m.message_id = t.message_id AND m.uid > 0
         WHERE t.account = ? AND COALESCE(m.folder, t.folder) = ?
           AND COALESCE(m.uid, t.uid) > 0 AND t.deleted_at = 0`,
      )
      .all(account, folder)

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
      payload: JSON.parse(r.payload || '{}'),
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
    await ingress({
      type: 'email.dispatch.checkpoint',
      version: '1.0.0',
      payload: {
        subscriptionId: String(subscriptionId),
        lastEventSeq: Number(lastEventSeq || 0),
      },
    })
  }

  const close = () => engine.close()

  return {
    rawDb,
    engine,
    isAllowlisted,
    get,
    ingestEmail,
    allowEmail,
    quarantineEmail,
    recordMove,
    recordFlagsChanged,
    recordFolderCreated,
    recordDraft,
    recordSent,
    addAllowlist,
    removeAllowlist,
    listAllowlist,
    search,
    getThread,
    getSyncState,
    saveSyncState,
    listActiveFolderUids,
    listEvents,
    getDispatchCursor,
    setDispatchCursor,
    close,
  }
}

module.exports = { EmailStore }
