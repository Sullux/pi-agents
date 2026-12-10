const fs = require('node:fs')
const path = require('node:path')
const { SqliteDb } = require('@sullux/event-engine/db/sqlite')
const { createEmailEngine } = require('./events')
const { normalizeMessage } = require('./normalize')
const {
  deriveDraftId,
  deriveEmailId,
  initEmailSchema,
  mapEmailRow,
} = require('./schema')
const { extractSnippet, sliceLines } = require('./snippet')

const tokenizeFts = (raw = '') =>
  String(raw || '')
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/"/g, '').trim())
    .filter(Boolean)
    .map((part) => `"${part}"`)
    .join(' ')

const EmailStore = ({ dbPath, now = Date.now }) => {
  if (dbPath && dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = SqliteDb({ dbPath: dbPath || ':memory:' })
  const rawDb = db._getDb()
  initEmailSchema(rawDb)
  const engine = createEmailEngine({ db, rawDb, now })

  const isAllowlisted = (emailAddress = '') => {
    const clean = String(emailAddress || '')
      .trim()
      .toLowerCase()
    if (!clean) return false
    const domain = clean.includes('@') ? `@${clean.split('@')[1]}` : ''
    const rows = rawDb.prepare(`SELECT pattern FROM allowlist`).all()
    return rows.some(
      (r) => r.pattern === clean || (domain && r.pattern === domain),
    )
  }

  const get = (idOrMsgId, { lines = null } = {}) => {
    const clean = String(idOrMsgId || '').trim()
    const row = rawDb
      .prepare(`SELECT * FROM emails WHERE id = ? OR message_id = ? LIMIT 1`)
      .get(clean, clean)
    if (!row) return null
    const mapped = mapEmailRow(row)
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
        await engine.ingress({
          type: 'email.moved',
          version: '1.0.0',
          payload: {
            emailId: id,
            account: norm.account,
            fromFolder: existing.folder,
            toFolder: norm.folder,
            uid: norm.uid,
            uidValidity: norm.uidValidity,
            messageId: existing.messageId,
            from: existing.fromAddress,
            subject: existing.subject,
          },
        })
        moved = true
      }
      if (JSON.stringify(existing.flags) !== JSON.stringify(norm.flags)) {
        await engine.ingress({
          type: 'email.flags.changed',
          version: '1.0.0',
          payload: {
            emailId: id,
            account: norm.account,
            folder: norm.folder,
            uid: norm.uid,
            flags: norm.flags,
            from: existing.fromAddress,
            subject: existing.subject,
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

    await engine.ingress({
      type: 'email.received',
      version: '1.0.0',
      payload: {
        id,
        ...norm,
        trustStatus: initialTrust,
        decidedBy: backfill && allowlisted ? 'allowlist' : '',
        decidedAt: backfill && allowlisted ? now() : 0,
      },
    })

    let trustStatus = initialTrust
    if (!backfill && autoAllowAllowlist && allowlisted) {
      await engine.ingress({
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
    await engine.ingress({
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
    await engine.ingress({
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
    await engine.ingress({
      type: 'email.moved',
      version: '1.0.0',
      payload: {
        emailId: email.id,
        account: email.account,
        fromFolder: email.folder,
        toFolder,
        uid,
        uidValidity,
        messageId: email.messageId,
        from: email.fromAddress,
        subject: email.subject,
      },
    })
    return get(email.id)
  }

  const recordFlagsChanged = async (idOrMsgId, { flags = [] } = {}) => {
    const email = get(idOrMsgId)
    if (!email) throw new Error(`Email not found: ${idOrMsgId}`)
    await engine.ingress({
      type: 'email.flags.changed',
      version: '1.0.0',
      payload: {
        emailId: email.id,
        account: email.account,
        folder: email.folder,
        uid: email.uid,
        flags,
        from: email.fromAddress,
        subject: email.subject,
      },
    })
    return get(email.id)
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
    await engine.ingress({
      type: 'email.draft.created',
      version: '1.0.0',
      payload: {
        draftId,
        account,
        folder,
        imapUid,
        inReplyToEmailId,
        to,
        cc,
        subject,
        body,
        messageId,
      },
    })
    return rawDb.prepare(`SELECT * FROM drafts WHERE id = ?`).get(draftId)
  }

  const recordSent = async ({
    draftId = '',
    account = 'default',
    messageId = '',
    to = [],
    subject = '',
    inReplyToEmailId = '',
  }) => {
    await engine.ingress({
      type: 'email.sent',
      version: '1.0.0',
      payload: { draftId, account, messageId, to, subject, inReplyToEmailId },
    })
  }

  const addAllowlist = async (pattern, { note = '' } = {}) => {
    const clean = String(pattern || '')
      .trim()
      .toLowerCase()
    if (!clean) throw new Error('Allowlist pattern is required')
    const scope = clean.startsWith('@') ? 'domain' : 'sender'
    await engine.ingress({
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
    await engine.ingress({
      type: 'email.allowlist.removed',
      version: '1.0.0',
      payload: { pattern: clean },
    })
    return { removed: clean }
  }

  const listAllowlist = () =>
    rawDb.prepare(`SELECT * FROM allowlist ORDER BY added_at DESC`).all()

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
    const where = ['e.deleted_at = 0']
    const params = []
    if (account) {
      where.push('e.account = ?')
      params.push(account)
    }
    if (folder) {
      where.push('e.folder = ?')
      params.push(folder)
    }
    if (from) {
      where.push('LOWER(e.from_address) LIKE ?')
      params.push(`%${String(from).toLowerCase()}%`)
    }
    if (trustStatus) {
      where.push('e.trust_status = ?')
      params.push(trustStatus)
    }

    const sql = ftsQuery
      ? `SELECT e.*, bm25(emails_fts) AS rank
         FROM emails_fts f
         JOIN emails e ON e.id = f.id
         WHERE emails_fts MATCH ? AND ${where.join(' AND ')}
         ORDER BY rank ASC, e.received_at DESC
         LIMIT ?`
      : `SELECT e.*, 0 AS rank
         FROM emails e
         WHERE ${where.join(' AND ')}
         ORDER BY e.received_at DESC
         LIMIT ?`

    const rows = rawDb
      .prepare(sql)
      .all(...(ftsQuery ? [ftsQuery, ...params, limit] : [...params, limit]))

    return rows.map((row) => {
      const mapped = mapEmailRow(row)
      const sourceText =
        mapped.trustStatus === 'quarantined'
          ? mapped.triageSummary || '[quarantined]'
          : mapped.bodyMarkdown || mapped.subject
      const snip = extractSnippet(sourceText, query, snippetChars)
      return {
        id: mapped.id,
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
        `SELECT * FROM emails
         WHERE conversation_id = ? AND deleted_at = 0
         ORDER BY received_at ASC`,
      )
      .all(convId)
    return rows.map(mapEmailRow)
  }

  const getSyncState = (account, folder) =>
    rawDb
      .prepare(
        `SELECT * FROM folder_sync_state WHERE account = ? AND folder = ?`,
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
    await engine.ingress({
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
        `SELECT id, uid, flags_json, message_id, from_address, subject
         FROM emails
         WHERE account = ? AND folder = ? AND uid > 0 AND deleted_at = 0`,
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
        `SELECT last_event_seq FROM dispatch_cursors WHERE subscription_id = ?`,
      )
      .get(subscriptionId)
    return Number(row?.last_event_seq || 0)
  }

  const setDispatchCursor = (subscriptionId, lastEventSeq) => {
    rawDb
      .prepare(
        `INSERT INTO dispatch_cursors (subscription_id, last_event_seq, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(subscription_id) DO UPDATE SET
           last_event_seq = excluded.last_event_seq,
           updated_at = excluded.updated_at`,
      )
      .run(subscriptionId, Number(lastEventSeq), now())
  }

  const close = () => db.close()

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
