const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
}

const guessMimeType = (filePath = '') => {
  const ext = path.extname(String(filePath)).toLowerCase()
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

const TelegramStore = ({
  dbPath,
  filesDir = null,
  eventsClient = null,
} = {}) => {
  const withDb = (fn, fallback = null) => {
    if (!dbPath || !fs.existsSync(dbPath)) return fallback
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      return fn(db)
    } catch {
      return fallback
    } finally {
      db.close()
    }
  }

  const listBots = () =>
    withDb(
      (db) =>
        db
          .prepare(
            `SELECT bot_id, username, has_topics_enabled, allows_users_to_create_topics,
                    has_topic_sidebar, last_update_id, updated_at
             FROM telegram_bots ORDER BY bot_id`,
          )
          .all(),
      [],
    )

  const listTopics = ({ botId = null } = {}) =>
    withDb((db) => {
      const sql = botId
        ? `SELECT t.*, b.agent, b.context, b.context_title
           FROM telegram_topics t
           LEFT JOIN telegram_context_bindings b ON b.conversation_id = t.conversation_id
           WHERE t.bot_id = ?
           ORDER BY t.created_at DESC`
        : `SELECT t.*, b.agent, b.context, b.context_title
           FROM telegram_topics t
           LEFT JOIN telegram_context_bindings b ON b.conversation_id = t.conversation_id
           ORDER BY t.created_at DESC`
      return botId ? db.prepare(sql).all(botId) : db.prepare(sql).all()
    }, [])

  const getTopicByConversation = (conversationId) =>
    withDb(
      (db) =>
        db
          .prepare(`SELECT * FROM telegram_topics WHERE conversation_id = ?`)
          .get(String(conversationId)) || null,
      null,
    )

  const getBindingByConversation = (conversationId) =>
    withDb(
      (db) =>
        db
          .prepare(
            `SELECT * FROM telegram_context_bindings WHERE conversation_id = ?`,
          )
          .get(String(conversationId)) || null,
      null,
    )

  const getBindingByAgentContext = ({ agent, context, botId = null } = {}) =>
    withDb((db) => {
      if (botId) {
        return (
          db
            .prepare(
              `SELECT * FROM telegram_context_bindings
               WHERE agent = ? AND context = ? AND bot_id = ?
               ORDER BY updated_at DESC LIMIT 1`,
            )
            .get(String(agent), String(context), String(botId)) || null
        )
      }
      return (
        db
          .prepare(
            `SELECT * FROM telegram_context_bindings
             WHERE agent = ? AND context = ?
             ORDER BY updated_at DESC LIMIT 1`,
          )
          .get(String(agent), String(context)) || null
      )
    }, null)

  const listBindings = ({ botId = null, agent = null } = {}) =>
    withDb((db) => {
      const clauses = []
      const params = []
      if (botId) {
        clauses.push('bot_id = ?')
        params.push(String(botId))
      }
      if (agent) {
        clauses.push('agent = ?')
        params.push(String(agent))
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
      return db
        .prepare(
          `SELECT * FROM telegram_context_bindings ${where} ORDER BY updated_at DESC`,
        )
        .all(...params)
    }, [])

  const resolveBlobFile = (ref, customFilesDir = null) => {
    const baseFilesDir = customFilesDir || filesDir
    if (!ref || !baseFilesDir) return null
    const linkRow = withDb((db) => {
      try {
        const direct = db
          .prepare(
            `SELECT l.link_id, l.path, l.blob_id, b.size_in_bytes, b.content_type
             FROM file_links l
             LEFT JOIN file_blobs b ON b.blob_id = l.blob_id
             WHERE l.link_id = ?`,
          )
          .get(String(ref))
        if (direct) return direct
      } catch {}
      const evtRow = db
        .prepare(
          `SELECT payload FROM events
           WHERE type = 'file.link.created'
             AND json_extract(payload, '$.linkId') = ?
           ORDER BY rowid DESC LIMIT 1`,
        )
        .get(String(ref))
      if (!evtRow) return null
      const parsed = JSON.parse(evtRow.payload || '{}')
      let contentType = null
      let sizeInBytes = null
      if (parsed.blobId) {
        const blobEvt = db
          .prepare(
            `SELECT payload FROM events
             WHERE type = 'file.blob.registered'
               AND json_extract(payload, '$.blobId') = ?
             ORDER BY rowid DESC LIMIT 1`,
          )
          .get(String(parsed.blobId))
        if (blobEvt) {
          const bp = JSON.parse(blobEvt.payload || '{}')
          contentType = bp.contentType || null
          sizeInBytes = bp.sizeInBytes ?? null
        }
      }
      return {
        link_id: parsed.linkId,
        path: parsed.path || null,
        blob_id: parsed.blobId || null,
        content_type: contentType,
        size_in_bytes: sizeInBytes,
      }
    }, null)
    const blobId = linkRow?.blob_id || String(ref)
    const safeBlobId = path.basename(String(blobId))
    const blobPath = path.join(baseFilesDir, 'blobs', safeBlobId)
    return {
      ref: String(ref),
      blobId: safeBlobId,
      virtualPath: linkRow?.path || null,
      contentType: linkRow?.content_type || null,
      sizeInBytes: linkRow?.size_in_bytes || null,
      filePath: blobPath,
      exists: fs.existsSync(blobPath),
    }
  }

  const getInteractionMedia = (interactionId, customFilesDir = null) =>
    withDb((db) => {
      const row = db
        .prepare(
          `SELECT id, conversation_id, content_json FROM coms_interactions WHERE id = ?`,
        )
        .get(String(interactionId))
      if (!row) return []
      let nodes = []
      try {
        nodes = JSON.parse(row.content_json || '[]')
      } catch {
        nodes = []
      }
      return nodes
        .filter((n) => n && n.ref)
        .map((n) => ({
          ...n,
          resolved: resolveBlobFile(n.ref, customFilesDir),
        }))
    }, [])

  const hasOutboundDispatchSince = ({ conversationId, sinceTs = 0 } = {}) =>
    withDb((db) => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM events
           WHERE type IN ('coms.interaction.dispatch.requested', 'telegram.message.edit.requested')
             AND timestamp >= ?
             AND json_extract(payload, '$.conversationId') = ?`,
        )
        .get(Number(sinceTs || 0), String(conversationId))
      return Number(row?.cnt || 0) > 0
    }, false)

  const storeOutboundFile = async ({
    filePath,
    mimeType = null,
    mediaHint = null,
    customFilesDir = null,
  } = {}) => {
    const absPath = path.resolve(String(filePath))
    const buffer = fs.readFileSync(absPath)
    const fileName = path.basename(absPath)
    const contentType = mimeType || guessMimeType(absPath)
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex')
    const baseFilesDir = customFilesDir || filesDir
    if (!baseFilesDir) {
      throw new Error('filesDir is required to store outbound media')
    }
    const blobsDir = path.join(baseFilesDir, 'blobs')
    fs.mkdirSync(blobsDir, { recursive: true })
    const targetPath = path.join(blobsDir, sha256)
    if (!fs.existsSync(targetPath)) {
      fs.writeFileSync(targetPath, buffer)
    }

    const linkSeed = `${sha256}:/telegram/outbound/${fileName}`
    const linkId = crypto
      .createHash('sha256')
      .update(linkSeed)
      .digest('hex')
      .slice(0, 32)

    if (eventsClient) {
      await eventsClient.emit({
        type: 'file.blob.registered',
        version: '1.0.0',
        payload: {
          blobId: sha256,
          sizeInBytes: buffer.length,
          contentType,
          type: 'raw',
        },
      })
      await eventsClient.emit({
        type: 'file.link.created',
        version: '1.0.0',
        payload: {
          linkId,
          path: `/telegram/outbound/${fileName}`,
          blobId: sha256,
        },
      })
    }

    return {
      type: contentType,
      name: fileName,
      ref: linkId,
      ...(mediaHint ? { meta: { telegramMedia: mediaHint } } : {}),
    }
  }

  return {
    listBots,
    listTopics,
    getTopicByConversation,
    getBindingByConversation,
    getBindingByAgentContext,
    listBindings,
    resolveBlobFile,
    getInteractionMedia,
    hasOutboundDispatchSince,
    storeOutboundFile,
  }
}

module.exports = {
  guessMimeType,
  TelegramStore,
}
