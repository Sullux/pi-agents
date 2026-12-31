const {
  deriveInteractionId,
} = require('@sullux/event-engine-email-plugin/lib/bridge')
const { loadEmailConfig } = require('./config')
const { normalizeMessage } = require('./normalize')
const { deriveEmailId } = require('./schema')

const TRIAGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS email_triage (
  email_id TEXT PRIMARY KEY,
  interaction_id TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  account TEXT NOT NULL DEFAULT 'default',
  folder TEXT NOT NULL DEFAULT 'INBOX',
  uid_validity INTEGER NOT NULL DEFAULT 0,
  uid INTEGER NOT NULL DEFAULT 0,
  message_id TEXT DEFAULT '',
  conversation_id TEXT DEFAULT '',
  in_reply_to TEXT DEFAULT '',
  references_json TEXT NOT NULL DEFAULT '[]',
  from_address TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  normalized_subject TEXT NOT NULL DEFAULT '',
  body_raw TEXT DEFAULT '',
  flags_json TEXT NOT NULL DEFAULT '[]',
  received_at INTEGER NOT NULL DEFAULT 0,
  trust_status TEXT NOT NULL DEFAULT 'pending',
  quarantine_reason TEXT DEFAULT '',
  triage_summary TEXT DEFAULT '',
  decided_by TEXT DEFAULT '',
  decided_at INTEGER DEFAULT 0,
  deleted_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_email_triage_interaction ON email_triage(interaction_id);
CREATE INDEX IF NOT EXISTS idx_email_triage_msgid ON email_triage(message_id);
CREATE INDEX IF NOT EXISTS idx_email_triage_conv ON email_triage(conversation_id, received_at);
CREATE INDEX IF NOT EXISTS idx_email_triage_trust ON email_triage(trust_status, received_at DESC);

CREATE TABLE IF NOT EXISTS email_allowlist (
  pattern TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'sender',
  note TEXT DEFAULT '',
  added_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS email_dispatch_cursors (
  subscription_id TEXT PRIMARY KEY,
  last_event_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
`.trim()

const rawSqliteDb = (db) =>
  typeof db?._getDb === 'function' ? db._getDb() : db?._rawDb

const applyTriageSchema = (db) => {
  const rawDb = rawSqliteDb(db)
  if (!rawDb) return
  rawDb.exec(TRIAGE_SCHEMA_SQL)
}

const isAllowlistedAddress = (rawDb, emailAddress = '') => {
  const clean = String(emailAddress || '')
    .trim()
    .toLowerCase()
  if (!clean || !rawDb) return false
  const domain = clean.includes('@') ? `@${clean.split('@')[1]}` : ''
  const rows = rawDb.prepare(`SELECT pattern FROM email_allowlist`).all()
  return rows.some(
    (r) => r.pattern === clean || (domain && r.pattern === domain),
  )
}

const createTriagePlugin = ({
  now = Date.now,
  getAccountStartDate = null,
  configPath = null,
  env = process.env,
} = {}) => {
  const lookupAccountStartDate = (accountRef) => {
    if (typeof getAccountStartDate === 'function') {
      return getAccountStartDate(accountRef)
    }
    try {
      const cfg = loadEmailConfig({ configPath, env })
      const match = (cfg.accounts || []).find(
        (a) =>
          a.id === accountRef ||
          a.name === accountRef ||
          a.emailAddress === accountRef,
      )
      return match?.startDate ?? null
    } catch {
      return null
    }
  }
  const definitions = [
    {
      type: 'email.triage.recorded',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ emailId }) => `email#${emailId}`,
    },
    {
      type: 'email.triage.needed',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ emailId }) => `email#${emailId}`,
    },
    {
      type: 'email.allowed',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ emailId }) => `email#${emailId}`,
    },
    {
      type: 'email.quarantined',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ emailId }) => `email#${emailId}`,
    },
    {
      type: 'email.allowlist.added',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ pattern }) => `allowlist#${pattern}`,
    },
    {
      type: 'email.allowlist.removed',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ pattern }) => `allowlist#${pattern}`,
    },
    {
      type: 'email.dispatch.checkpoint',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ subscriptionId }) => `dispatch#${subscriptionId}`,
    },
  ]

  const projections = {
    'email.triage.recorded': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      const p = evt.payload || {}
      const existing = rawDb
        .prepare(`SELECT email_id FROM email_triage WHERE email_id = ?`)
        .get(p.emailId)
      if (existing) {
        rawDb
          .prepare(
            `UPDATE email_triage
             SET folder = ?, uid_validity = ?, uid = ?, flags_json = ?, updated_at = ?
             WHERE email_id = ?`,
          )
          .run(
            p.folder || 'INBOX',
            Number(p.uidValidity || 0),
            Number(p.uid || 0),
            JSON.stringify(p.flags || []),
            evt.timestamp || now(),
            p.emailId,
          )
        return
      }
      const maxRow = rawDb
        .prepare(`SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM email_triage`)
        .get()
      const seq = Number(maxRow?.maxSeq || 0) + 1
      rawDb
        .prepare(
          `INSERT INTO email_triage (
             email_id, interaction_id, seq, account, folder, uid_validity, uid,
             message_id, conversation_id, in_reply_to, references_json,
             from_address, from_name, to_json, cc_json,
             subject, normalized_subject, body_raw, flags_json, received_at,
             trust_status, decided_by, decided_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          p.emailId,
          p.interactionId || deriveInteractionId(p.messageId),
          seq,
          p.account || 'default',
          p.folder || 'INBOX',
          Number(p.uidValidity || 0),
          Number(p.uid || 0),
          p.messageId || '',
          p.conversationId || '',
          p.inReplyTo || '',
          JSON.stringify(p.references || []),
          p.fromAddress || '',
          p.fromName || '',
          JSON.stringify(p.to || []),
          JSON.stringify(p.cc || []),
          p.subject || '',
          p.normalizedSubject || '',
          p.bodyRaw || '',
          JSON.stringify(p.flags || []),
          Number(p.receivedAt || evt.timestamp || now()),
          p.trustStatus || 'pending',
          p.decidedBy || '',
          Number(p.decidedAt || 0),
          evt.timestamp || now(),
        )
    },

    'email.moved': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      const p = evt.payload || {}
      const emailId = deriveEmailId({
        account: p.account || 'default',
        messageId: p.messageId || '',
        folder: p.fromFolder || '',
        uid: p.uid || 0,
      })
      rawDb
        .prepare(
          `UPDATE email_triage
           SET folder = ?, uid = COALESCE(NULLIF(?, 0), uid),
               uid_validity = COALESCE(NULLIF(?, 0), uid_validity),
               updated_at = ?
           WHERE email_id = ? OR message_id = ?`,
        )
        .run(
          p.toFolder,
          Number(p.uid || 0),
          Number(p.uidValidity || 0),
          evt.timestamp || now(),
          emailId,
          p.messageId || '',
        )
    },

    'email.flags.changed': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      const p = evt.payload || {}
      rawDb
        .prepare(
          `UPDATE email_triage
           SET flags_json = ?, updated_at = ?
           WHERE account = ? AND (message_id = ? OR (folder = ? AND uid = ?))`,
        )
        .run(
          JSON.stringify(p.flags || []),
          evt.timestamp || now(),
          p.account || 'default',
          p.messageId || '',
          p.folder || 'INBOX',
          Number(p.uid || 0),
        )
    },

    'email.allowed': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      const p = evt.payload || {}
      rawDb
        .prepare(
          `UPDATE email_triage
           SET trust_status = 'allowed', quarantine_reason = '',
               decided_by = ?, decided_at = ?, updated_at = ?
           WHERE email_id = ?`,
        )
        .run(
          p.decidedBy || 'triage',
          evt.timestamp || now(),
          evt.timestamp || now(),
          p.emailId,
        )
    },

    'email.quarantined': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      const p = evt.payload || {}
      rawDb
        .prepare(
          `UPDATE email_triage
           SET trust_status = 'quarantined', quarantine_reason = ?, triage_summary = ?,
               decided_by = ?, decided_at = ?, updated_at = ?
           WHERE email_id = ?`,
        )
        .run(
          p.reason || '',
          p.summary || '',
          p.decidedBy || 'triage',
          evt.timestamp || now(),
          evt.timestamp || now(),
          p.emailId,
        )
    },

    'email.allowlist.added': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      const p = evt.payload || {}
      rawDb
        .prepare(
          `INSERT INTO email_allowlist (pattern, scope, note, added_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(pattern) DO UPDATE SET
             scope = excluded.scope, note = excluded.note, added_at = excluded.added_at`,
        )
        .run(
          String(p.pattern || '').toLowerCase(),
          p.scope || 'sender',
          p.note || '',
          evt.timestamp || now(),
        )
    },

    'email.allowlist.removed': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      rawDb
        .prepare(`DELETE FROM email_allowlist WHERE pattern = ?`)
        .run(String(evt.payload?.pattern || '').toLowerCase())
    },

    'email.dispatch.checkpoint': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyTriageSchema(db)
      const p = evt.payload || {}
      rawDb
        .prepare(
          `INSERT INTO email_dispatch_cursors (subscription_id, last_event_seq, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(subscription_id) DO UPDATE SET
             last_event_seq = excluded.last_event_seq,
             updated_at = excluded.updated_at`,
        )
        .run(
          String(p.subscriptionId || ''),
          Number(p.lastEventSeq || 0),
          evt.timestamp || now(),
        )
    },
  }

  const sideEffects = [
    {
      predicate: 'email.received',
      handler: async (evt, { engine, db, rawDb: ctxRawDb }) => {
        if (!engine) return
        const rawDb = ctxRawDb || rawSqliteDb(db)
        if (db) applyTriageSchema(db)
        const p = evt.payload || {}
        const account = p.account || 'default'
        const norm = normalizeMessage({ account, rawMsg: p, now })
        const emailId =
          p.emailId ||
          deriveEmailId({
            account,
            messageId: norm.messageId,
            folder: norm.folder,
            uid: norm.uid,
          })
        const interactionId =
          p.interactionId || deriveInteractionId(norm.messageId)

        const existing = rawDb
          ? rawDb
              .prepare(
                `SELECT email_id, trust_status, folder, uid, flags_json
                 FROM email_triage WHERE email_id = ?`,
              )
              .get(emailId)
          : null

        const backfill = Boolean(p.backfill)
        const rawStartDate =
          p.startDate !== undefined
            ? Number(p.startDate)
            : lookupAccountStartDate(account)
        const isBeforeStartDate =
          typeof rawStartDate === 'number' &&
          Number.isFinite(rawStartDate) &&
          norm.receivedAt < rawStartDate

        const flagsStr = JSON.stringify(norm.flags || [])
        const shouldUpdateRecord =
          !existing ||
          existing.folder !== norm.folder ||
          Number(existing.uid || 0) !== Number(norm.uid || 0) ||
          existing.flags_json !== flagsStr

        if (shouldUpdateRecord) {
          await engine.ingress({
            type: 'email.triage.recorded',
            version: '1.0.0',
            deduplicationId: !existing ? `triage-rec:${emailId}` : undefined,
            payload: {
              emailId,
              interactionId,
              account,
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
              trustStatus:
                existing?.trust_status ||
                (isBeforeStartDate ? 'allowed' : 'pending'),
              ...(isBeforeStartDate && !existing
                ? {
                    decidedBy: 'startDate',
                    decidedAt: evt.timestamp || now(),
                  }
                : {}),
            },
          })
        }

        if (isBeforeStartDate) {
          return
        }

        if (
          existing &&
          (existing.trust_status === 'allowed' ||
            existing.trust_status === 'quarantined')
        ) {
          return
        }

        const allowlisted = isAllowlistedAddress(rawDb, norm.fromAddress)
        if (allowlisted || backfill) {
          await engine.ingress({
            type: 'email.allowed',
            version: '1.0.0',
            deduplicationId: `triage-allowed:${emailId}`,
            payload: {
              emailId,
              interactionId,
              account,
              folder: norm.folder,
              from: norm.fromAddress,
              fromAddress: norm.fromAddress,
              subject: norm.subject,
              bodyMarkdown: norm.bodyMarkdown,
              receivedAt: norm.receivedAt,
              decidedBy: backfill ? 'backfill' : 'allowlist',
              reason: backfill ? 'historical backfill' : 'allowlist match',
            },
          })
          return
        }

        await engine.ingress({
          type: 'email.triage.needed',
          version: '1.0.0',
          deduplicationId: `triage-needed:${emailId}`,
          payload: {
            emailId,
            interactionId,
            account,
            folder: norm.folder,
            from: norm.fromName
              ? `${norm.fromName} <${norm.fromAddress}>`
              : norm.fromAddress,
            fromAddress: norm.fromAddress,
            fromName: norm.fromName,
            subject: norm.subject,
            receivedAt: norm.receivedAt,
          },
        })
      },
    },
  ]

  return {
    name: '@sullux/page-email-triage-plugin',
    version: '1.0.0',
    schemaSql: TRIAGE_SCHEMA_SQL,
    applySchema: applyTriageSchema,
    definitions,
    projections,
    sideEffects,
  }
}

const defaultPlugin = createTriagePlugin()

module.exports = {
  ...defaultPlugin,
  TRIAGE_SCHEMA_SQL,
  applyTriageSchema,
  isAllowlistedAddress,
  createTriagePlugin,
}
