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

const initEmailSchema = (rawDb) => {
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS emails (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL DEFAULT 0,
      account TEXT NOT NULL,
      folder TEXT NOT NULL DEFAULT 'INBOX',
      uid_validity INTEGER DEFAULT 0,
      uid INTEGER DEFAULT 0,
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
      snippet TEXT NOT NULL DEFAULT '',
      body_markdown TEXT NOT NULL DEFAULT '',
      body_raw TEXT NOT NULL DEFAULT '',
      flags_json TEXT NOT NULL DEFAULT '[]',
      received_at INTEGER NOT NULL,
      synced_at INTEGER NOT NULL,
      trust_status TEXT NOT NULL DEFAULT 'pending',
      quarantine_reason TEXT DEFAULT '',
      triage_summary TEXT DEFAULT '',
      decided_by TEXT DEFAULT '',
      decided_at INTEGER DEFAULT 0,
      deleted_at INTEGER DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_emails_account_folder_uid
      ON emails(account, folder, uid);
    CREATE INDEX IF NOT EXISTS idx_emails_conv
      ON emails(conversation_id, received_at);
    CREATE INDEX IF NOT EXISTS idx_emails_trust
      ON emails(trust_status, received_at DESC);
    CREATE INDEX IF NOT EXISTS idx_emails_msgid
      ON emails(message_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS emails_fts USING fts5(
      id UNINDEXED,
      subject,
      from_address,
      from_name,
      folder,
      triage_summary,
      body_markdown
    );

    CREATE TABLE IF NOT EXISTS folder_sync_state (
      account TEXT NOT NULL,
      folder TEXT NOT NULL,
      uid_validity INTEGER NOT NULL DEFAULT 0,
      lowest_uid INTEGER NOT NULL DEFAULT 0,
      highest_uid INTEGER NOT NULL DEFAULT 0,
      last_synced_at INTEGER NOT NULL DEFAULT 0,
      backfill_done INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (account, folder)
    );

    CREATE TABLE IF NOT EXISTS allowlist (
      pattern TEXT PRIMARY KEY,
      scope TEXT NOT NULL DEFAULT 'sender',
      note TEXT DEFAULT '',
      added_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drafts (
      id TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      folder TEXT NOT NULL DEFAULT 'Drafts',
      imap_uid INTEGER DEFAULT 0,
      in_reply_to_email_id TEXT DEFAULT '',
      to_json TEXT NOT NULL DEFAULT '[]',
      cc_json TEXT NOT NULL DEFAULT '[]',
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      message_id TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dispatch_cursors (
      subscription_id TEXT PRIMARY KEY,
      last_event_seq INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `)
}

const syncEmailFts = (rawDb, row) => {
  rawDb.prepare(`DELETE FROM emails_fts WHERE id = ?`).run(row.id)
  if (!row.deleted_at) {
    rawDb
      .prepare(
        `INSERT INTO emails_fts(id, subject, from_address, from_name, folder, triage_summary, body_markdown)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.subject || '',
        row.from_address || '',
        row.from_name || '',
        row.folder || '',
        row.triage_summary || '',
        row.body_markdown || '',
      )
  }
}

const parseJsonSafe = (raw, fallback) => {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

const mapEmailRow = (row) =>
  row
    ? {
        id: row.id,
        seq: Number(row.seq || 0),
        account: row.account,
        folder: row.folder,
        uidValidity: Number(row.uid_validity || 0),
        uid: Number(row.uid || 0),
        messageId: row.message_id || '',
        conversationId: row.conversation_id || '',
        inReplyTo: row.in_reply_to || '',
        references: parseJsonSafe(row.references_json, []),
        fromAddress: row.from_address || '',
        fromName: row.from_name || '',
        to: parseJsonSafe(row.to_json, []),
        cc: parseJsonSafe(row.cc_json, []),
        subject: row.subject || '',
        normalizedSubject: row.normalized_subject || '',
        snippet: row.snippet || '',
        bodyMarkdown: row.body_markdown || '',
        bodyRaw: row.body_raw || '',
        flags: parseJsonSafe(row.flags_json, []),
        receivedAt: Number(row.received_at || 0),
        syncedAt: Number(row.synced_at || 0),
        trustStatus: row.trust_status || 'pending',
        quarantineReason: row.quarantine_reason || '',
        triageSummary: row.triage_summary || '',
        decidedBy: row.decided_by || '',
        decidedAt: Number(row.decided_at || 0),
        deletedAt: Number(row.deleted_at || 0),
      }
    : null

module.exports = {
  VALID_TRUST_STATUSES,
  deriveEmailId,
  deriveDraftId,
  initEmailSchema,
  syncEmailFts,
  mapEmailRow,
}
