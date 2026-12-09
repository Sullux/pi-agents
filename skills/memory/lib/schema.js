const VALID_KINDS = new Set([
  'fact',
  'preference',
  'decision',
  'pitfall',
  'episode',
  'note',
])

const VALID_SOURCES = new Set(['explicit', 'episode', 'compaction'])

const MIGRATION_COLUMNS = [
  ['seq', 'INTEGER NOT NULL DEFAULT 0'],
  ['session_id', "TEXT NOT NULL DEFAULT ''"],
  ['entry_id', "TEXT NOT NULL DEFAULT ''"],
  ['compaction_epoch', 'INTEGER NOT NULL DEFAULT 0'],
  ['recall_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['last_recalled_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['useful_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['last_useful_at', 'INTEGER NOT NULL DEFAULT 0'],
]

const initSchema = (sqliteDb) => {
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      mem_key TEXT UNIQUE,
      kind TEXT NOT NULL DEFAULT 'fact',
      context TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      content TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'explicit',
      confidence REAL NOT NULL DEFAULT 1.0,
      forgotten INTEGER NOT NULL DEFAULT 0,
      seq INTEGER NOT NULL DEFAULT 0,
      session_id TEXT NOT NULL DEFAULT '',
      entry_id TEXT NOT NULL DEFAULT '',
      compaction_epoch INTEGER NOT NULL DEFAULT 0,
      recall_count INTEGER NOT NULL DEFAULT 0,
      last_recalled_at INTEGER NOT NULL DEFAULT 0,
      useful_count INTEGER NOT NULL DEFAULT 0,
      last_useful_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `)

  const existingCols = new Set(
    sqliteDb
      .prepare(`PRAGMA table_info(memories)`)
      .all()
      .map((col) => col.name),
  )
  for (const [colName, colDef] of MIGRATION_COLUMNS) {
    if (!existingCols.has(colName)) {
      sqliteDb.exec(`ALTER TABLE memories ADD COLUMN ${colName} ${colDef}`)
    }
  }

  sqliteDb.exec(`
    UPDATE memories SET seq = rowid WHERE seq = 0;
    CREATE INDEX IF NOT EXISTS idx_memories_ctx_kind ON memories (forgotten, context, kind);
    CREATE INDEX IF NOT EXISTS idx_memories_seq ON memories (seq);
    CREATE INDEX IF NOT EXISTS idx_memories_created ON memories (created_at);
    CREATE INDEX IF NOT EXISTS idx_memories_session ON memories (session_id, created_at);
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      id UNINDEXED,
      mem_key,
      kind,
      context,
      tags,
      content
    );
  `)
}

const mapRow = (row) => {
  if (!row) return null
  let tags = []
  try {
    tags = JSON.parse(row.tags || '[]')
  } catch {}
  const content = String(row.content || '')
  const totalLines = content ? content.split(/\r?\n/).length : 0
  return {
    id: row.id,
    key: row.mem_key || null,
    kind: row.kind,
    context: row.context || '',
    tags,
    content,
    source: row.source || 'explicit',
    confidence: row.confidence,
    forgotten: Boolean(row.forgotten),
    seq: Number(row.seq || 0),
    sessionId: row.session_id || '',
    entryId: row.entry_id || '',
    compactionEpoch: Number(row.compaction_epoch || 0),
    recallCount: Number(row.recall_count || 0),
    lastRecalledAt: Number(row.last_recalled_at || 0),
    usefulCount: Number(row.useful_count || 0),
    lastUsefulAt: Number(row.last_useful_at || 0),
    totalLines,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const syncFtsRow = (rawDb, row) => {
  rawDb.prepare(`DELETE FROM memories_fts WHERE id = ?`).run(row.id)
  if (!row.forgotten) {
    let tagsText = ''
    try {
      tagsText = JSON.parse(row.tags || '[]').join(' ')
    } catch {}
    rawDb
      .prepare(
        `INSERT INTO memories_fts (id, mem_key, kind, context, tags, content) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.mem_key || '',
        row.kind || '',
        row.context || '',
        tagsText,
        row.content || '',
      )
  }
}

module.exports = {
  VALID_KINDS,
  VALID_SOURCES,
  initSchema,
  mapRow,
  syncFtsRow,
}
