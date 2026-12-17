import type { DatabaseSync } from 'node:sqlite';

export function initializeKnowledgeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kb_collections (
      collection_id    TEXT PRIMARY KEY,
      name             TEXT NOT NULL,
      scope            TEXT NOT NULL CHECK (scope IN ('global', 'project')),
      project_id       TEXT,
      default_tier     TEXT NOT NULL CHECK (default_tier IN ('public', 'internal', 'confidential')),
      embedding_model  TEXT NOT NULL,
      embedding_dim    INTEGER NOT NULL,
      created_at       INTEGER NOT NULL,
      CHECK (
        (scope = 'global' AND project_id IS NULL)
        OR (scope = 'project' AND project_id IS NOT NULL)
      )
    );

    CREATE TABLE IF NOT EXISTS kb_documents (
      doc_id             TEXT PRIMARY KEY,
      collection_id      TEXT NOT NULL REFERENCES kb_collections(collection_id) ON DELETE CASCADE,
      lineage_id         TEXT NOT NULL,
      title              TEXT NOT NULL,
      version            TEXT NOT NULL,
      status             TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'archived')),
      effective_from     TEXT NOT NULL,
      effective_until    TEXT,
      supersedes_doc_id  TEXT REFERENCES kb_documents(doc_id) ON DELETE SET NULL,
      change_summary     TEXT,
      access_tier        TEXT NOT NULL CHECK (access_tier IN ('public', 'internal', 'confidential')),
      source_uri         TEXT NOT NULL,
      file_sha256        TEXT NOT NULL,
      indexed_at         INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_kb_docs_temporal
      ON kb_documents(collection_id, status, access_tier, lineage_id);

    CREATE INDEX IF NOT EXISTS idx_kb_docs_lineage_effective
      ON kb_documents(lineage_id, effective_from);

    CREATE TABLE IF NOT EXISTS kb_sections (
      doc_id           TEXT NOT NULL REFERENCES kb_documents(doc_id) ON DELETE CASCADE,
      section_id       TEXT NOT NULL,
      section_path     TEXT NOT NULL,
      heading          TEXT NOT NULL,
      level            INTEGER NOT NULL,
      start_line       INTEGER NOT NULL,
      end_line         INTEGER NOT NULL,
      raw_content      TEXT NOT NULL,
      PRIMARY KEY (doc_id, section_id)
    );

    CREATE TABLE IF NOT EXISTS kb_chunks (
      chunk_rowid      INTEGER PRIMARY KEY AUTOINCREMENT,
      chunk_id         TEXT NOT NULL UNIQUE,
      doc_id           TEXT NOT NULL REFERENCES kb_documents(doc_id) ON DELETE CASCADE,
      section_id       TEXT NOT NULL,
      section_path     TEXT NOT NULL,
      start_line       INTEGER NOT NULL,
      end_line         INTEGER NOT NULL,
      raw_content      TEXT NOT NULL,
      contextual_text  TEXT NOT NULL,
      token_count      INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc_section
      ON kb_chunks(doc_id, section_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
      contextual_text,
      content='kb_chunks',
      content_rowid='chunk_rowid',
      tokenize='trigram'
    );

    CREATE TRIGGER IF NOT EXISTS kb_chunks_ai AFTER INSERT ON kb_chunks BEGIN
      INSERT INTO kb_chunks_fts(rowid, contextual_text)
      VALUES (new.chunk_rowid, new.contextual_text);
    END;

    CREATE TRIGGER IF NOT EXISTS kb_chunks_ad AFTER DELETE ON kb_chunks BEGIN
      INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, contextual_text)
      VALUES ('delete', old.chunk_rowid, old.contextual_text);
    END;

    CREATE TRIGGER IF NOT EXISTS kb_chunks_au AFTER UPDATE ON kb_chunks BEGIN
      INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, contextual_text)
      VALUES ('delete', old.chunk_rowid, old.contextual_text);
      INSERT INTO kb_chunks_fts(rowid, contextual_text)
      VALUES (new.chunk_rowid, new.contextual_text);
    END;

    CREATE TABLE IF NOT EXISTS kb_chunks_vec (
      chunk_rowid      INTEGER PRIMARY KEY REFERENCES kb_chunks(chunk_rowid) ON DELETE CASCADE,
      quant_type       TEXT NOT NULL CHECK (quant_type IN ('int8', 'float32')),
      dim              INTEGER NOT NULL,
      scale            REAL NOT NULL,
      embedding        BLOB NOT NULL
    );
  `);
}
