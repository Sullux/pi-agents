const { EventsEngine } = require('@sullux/event-engine')
const { syncEmailFts } = require('./schema')

const createEmailEngine = ({ db, rawDb, now = Date.now }) => {
  const nextSeq = () => {
    const row = rawDb
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM emails`)
      .get()
    return Number(row?.maxSeq || 0) + 1
  }

  const refreshFtsById = (id) => {
    const row = rawDb.prepare(`SELECT * FROM emails WHERE id = ?`).get(id)
    if (row) syncEmailFts(rawDb, row)
  }

  const definitions = [
    {
      type: 'email.received',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ id }) => `email#${id}`,
    },
    {
      type: 'email.moved',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ emailId }) => `email#${emailId}`,
    },
    {
      type: 'email.flags.changed',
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
      type: 'email.draft.created',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ draftId }) => `draft#${draftId}`,
    },
    {
      type: 'email.sent',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ draftId, messageId }) =>
        `draft#${draftId || messageId || 'sent'}`,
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
      type: 'email.sync.checkpoint',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ account, folder }) => `sync#${account}:${folder}`,
    },
  ]

  const projections = {
    'email.received': (evt) => {
      const p = evt.payload
      const existing = rawDb
        .prepare(`SELECT id, trust_status FROM emails WHERE id = ?`)
        .get(p.id)
      if (existing) {
        rawDb
          .prepare(
            `UPDATE emails
             SET folder = ?, uid_validity = ?, uid = ?, flags_json = ?,
                 synced_at = ?, deleted_at = 0
             WHERE id = ?`,
          )
          .run(
            p.folder || 'INBOX',
            Number(p.uidValidity || 0),
            Number(p.uid || 0),
            JSON.stringify(p.flags || []),
            evt.timestamp,
            p.id,
          )
        refreshFtsById(p.id)
        return
      }
      rawDb
        .prepare(
          `INSERT INTO emails (
            id, seq, account, folder, uid_validity, uid, message_id,
            conversation_id, in_reply_to, references_json,
            from_address, from_name, to_json, cc_json,
            subject, normalized_subject, snippet, body_markdown, body_raw,
            flags_json, received_at, synced_at, trust_status,
            quarantine_reason, triage_summary, decided_by, decided_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          p.id,
          nextSeq(),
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
          p.snippet || '',
          p.bodyMarkdown || '',
          p.bodyRaw || '',
          JSON.stringify(p.flags || []),
          Number(p.receivedAt || evt.timestamp),
          evt.timestamp,
          p.trustStatus || 'pending',
          p.quarantineReason || '',
          p.triageSummary || '',
          p.decidedBy || '',
          Number(p.decidedAt || 0),
        )
      refreshFtsById(p.id)
    },

    'email.moved': (evt) => {
      const p = evt.payload
      rawDb
        .prepare(
          `UPDATE emails
           SET folder = ?, uid = COALESCE(NULLIF(?, 0), uid),
               uid_validity = COALESCE(NULLIF(?, 0), uid_validity),
               synced_at = ?
           WHERE id = ?`,
        )
        .run(
          p.toFolder,
          Number(p.uid || 0),
          Number(p.uidValidity || 0),
          evt.timestamp,
          p.emailId,
        )
      refreshFtsById(p.emailId)
    },

    'email.flags.changed': (evt) => {
      const p = evt.payload
      rawDb
        .prepare(`UPDATE emails SET flags_json = ?, synced_at = ? WHERE id = ?`)
        .run(JSON.stringify(p.flags || []), evt.timestamp, p.emailId)
    },

    'email.allowed': (evt) => {
      const p = evt.payload
      rawDb
        .prepare(
          `UPDATE emails
           SET trust_status = 'allowed', quarantine_reason = '',
               decided_by = ?, decided_at = ?
           WHERE id = ?`,
        )
        .run(p.decidedBy || 'triage', evt.timestamp, p.emailId)
    },

    'email.quarantined': (evt) => {
      const p = evt.payload
      rawDb
        .prepare(
          `UPDATE emails
           SET trust_status = 'quarantined',
               quarantine_reason = ?, triage_summary = ?,
               decided_by = ?, decided_at = ?
           WHERE id = ?`,
        )
        .run(
          p.reason || 'quarantined',
          p.summary || '',
          p.decidedBy || 'triage',
          evt.timestamp,
          p.emailId,
        )
      refreshFtsById(p.emailId)
    },

    'email.draft.created': (evt) => {
      const p = evt.payload
      rawDb
        .prepare(
          `INSERT INTO drafts (
            id, account, folder, imap_uid, in_reply_to_email_id,
            to_json, cc_json, subject, body, status, message_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            imap_uid = excluded.imap_uid,
            folder = excluded.folder,
            updated_at = excluded.updated_at`,
        )
        .run(
          p.draftId,
          p.account || 'default',
          p.folder || 'Drafts',
          Number(p.imapUid || 0),
          p.inReplyToEmailId || '',
          JSON.stringify(p.to || []),
          JSON.stringify(p.cc || []),
          p.subject || '',
          p.body || '',
          p.messageId || '',
          evt.timestamp,
          evt.timestamp,
        )
    },

    'email.sent': (evt) => {
      const p = evt.payload
      if (p.draftId) {
        rawDb
          .prepare(
            `UPDATE drafts SET status = 'sent', message_id = ?, updated_at = ? WHERE id = ?`,
          )
          .run(p.messageId || '', evt.timestamp, p.draftId)
      }
    },

    'email.allowlist.added': (evt) => {
      const p = evt.payload
      rawDb
        .prepare(
          `INSERT INTO allowlist (pattern, scope, note, added_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(pattern) DO UPDATE SET scope = excluded.scope, note = excluded.note`,
        )
        .run(
          String(p.pattern).toLowerCase(),
          p.scope || 'sender',
          p.note || '',
          evt.timestamp,
        )
    },

    'email.allowlist.removed': (evt) => {
      rawDb
        .prepare(`DELETE FROM allowlist WHERE pattern = ?`)
        .run(String(evt.payload.pattern).toLowerCase())
    },

    'email.sync.checkpoint': (evt) => {
      const p = evt.payload
      rawDb
        .prepare(
          `INSERT INTO folder_sync_state (
            account, folder, uid_validity, lowest_uid, highest_uid, last_synced_at, backfill_done
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(account, folder) DO UPDATE SET
            uid_validity = excluded.uid_validity,
            lowest_uid = CASE
              WHEN excluded.lowest_uid > 0 AND (folder_sync_state.lowest_uid = 0 OR excluded.lowest_uid < folder_sync_state.lowest_uid)
              THEN excluded.lowest_uid ELSE folder_sync_state.lowest_uid END,
            highest_uid = CASE
              WHEN excluded.highest_uid > folder_sync_state.highest_uid
              THEN excluded.highest_uid ELSE folder_sync_state.highest_uid END,
            last_synced_at = excluded.last_synced_at,
            backfill_done = MAX(folder_sync_state.backfill_done, excluded.backfill_done)`,
        )
        .run(
          p.account,
          p.folder,
          Number(p.uidValidity || 0),
          Number(p.lowestUid || 0),
          Number(p.highestUid || 0),
          evt.timestamp,
          p.backfillDone ? 1 : 0,
        )
    },
  }

  return EventsEngine({
    db,
    definitions,
    projections,
    now,
    logger: {
      warn: () => {},
      error: () => {},
      info: () => {},
      debug: () => {},
    },
  })
}

module.exports = { createEmailEngine }
