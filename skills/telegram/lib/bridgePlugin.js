const BRIDGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS telegram_context_bindings (
  conversation_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  message_thread_id INTEGER NOT NULL DEFAULT 0,
  agent TEXT NOT NULL,
  context TEXT NOT NULL,
  context_title TEXT DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_tg_bindings_agent_ctx
  ON telegram_context_bindings(agent, context, bot_id);

CREATE TABLE IF NOT EXISTS telegram_dispatch_cursors (
  subscription_id TEXT PRIMARY KEY,
  last_event_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
`.trim()

const rawSqliteDb = (db) =>
  typeof db?._getDb === 'function' ? db._getDb() : db?._rawDb

const applyBridgeSchema = (db) => {
  const rawDb = rawSqliteDb(db)
  if (!rawDb) return
  rawDb.exec(BRIDGE_SCHEMA_SQL)
}

const createTelegramBridgePlugin = ({ now = Date.now } = {}) => {
  const definitions = [
    {
      type: 'telegram.context.bound',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ conversationId }) => `tgbind#${conversationId}`,
    },
    {
      type: 'telegram.dispatch.checkpoint',
      version: '1.0.0',
      persisted: true,
      partitionKey: ({ subscriptionId }) => `tgdispatch#${subscriptionId}`,
    },
  ]

  const projections = {
    'telegram.context.bound': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyBridgeSchema(db)
      const p = evt.payload || {}
      rawDb
        .prepare(
          `INSERT INTO telegram_context_bindings (
             conversation_id, bot_id, chat_id, message_thread_id,
             agent, context, context_title, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(conversation_id) DO UPDATE SET
             bot_id = excluded.bot_id,
             chat_id = excluded.chat_id,
             message_thread_id = excluded.message_thread_id,
             agent = excluded.agent,
             context = excluded.context,
             context_title = excluded.context_title,
             updated_at = excluded.updated_at`,
        )
        .run(
          String(p.conversationId),
          String(p.botId),
          Number(p.chatId || 0),
          Number(p.messageThreadId || 0),
          String(p.agent),
          String(p.context),
          String(p.contextTitle || p.context || ''),
          Number(p.boundAt || evt.timestamp || now()),
        )
    },

    'telegram.topic.synced': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyBridgeSchema(db)
      const p = evt.payload || {}
      if (!p.conversationId || !p.title) return
      rawDb
        .prepare(
          `UPDATE telegram_context_bindings
           SET context_title = ?, updated_at = ?
           WHERE conversation_id = ?`,
        )
        .run(String(p.title), evt.timestamp || now(), String(p.conversationId))
    },

    'telegram.dispatch.checkpoint': (evt, { db }) => {
      const rawDb = rawSqliteDb(db)
      if (!rawDb) return
      applyBridgeSchema(db)
      const p = evt.payload || {}
      rawDb
        .prepare(
          `INSERT INTO telegram_dispatch_cursors (
             subscription_id, last_event_seq, updated_at
           ) VALUES (?, ?, ?)
           ON CONFLICT(subscription_id) DO UPDATE SET
             last_event_seq = CASE
               WHEN excluded.last_event_seq > telegram_dispatch_cursors.last_event_seq
               THEN excluded.last_event_seq
               ELSE telegram_dispatch_cursors.last_event_seq
             END,
             updated_at = excluded.updated_at`,
        )
        .run(
          String(p.subscriptionId || 'default'),
          Number(p.lastEventSeq || 0),
          evt.timestamp || now(),
        )
    },
  }

  return {
    name: '@sullux/page-telegram-bridge',
    version: '1.0.0',
    definitions,
    schemaSql: BRIDGE_SCHEMA_SQL,
    applySchema: applyBridgeSchema,
    projections,
  }
}

module.exports = {
  BRIDGE_SCHEMA_SQL,
  applyBridgeSchema,
  createTelegramBridgePlugin,
  ...createTelegramBridgePlugin(),
}
