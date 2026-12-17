import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { SqlRow } from './types.js';

const MAX_CACHED_STATEMENTS = 128;

export function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string for column "${field}", received ${typeof value}`);
  }
  return value;
}

export function asOptionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return String(value);
}

export function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new Error(`Expected number for column "${field}", received ${typeof value}`);
}

export function parseStringArray(value: unknown, field: string): string[] {
  const raw = asString(value, field);
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string')) {
    throw new Error(`Expected JSON string[] for column "${field}"`);
  }
  return parsed;
}

/**
 * Low-level SQLite WAL connection wrapper providing statement caching,
 * nested SAVEPOINT transactions, rollback hooks, and WAL checkpointing.
 */
export class DbConnection {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  private readonly stmtCache = new Map<string, StatementSync>();
  private readonly rollbackListeners = new Set<() => void>();
  private txDepth = 0;
  private closed = false;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:' && !dbPath.startsWith('file:')) {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA wal_autocheckpoint = 200;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  onRollback(listener: () => void): void {
    this.rollbackListeners.add(listener);
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** Returns a cached prepared statement for static SQL queries. */
  prepare(sql: string): StatementSync {
    const cached = this.stmtCache.get(sql);
    if (cached) {
      return cached;
    }
    const stmt = this.db.prepare(sql);
    if (this.stmtCache.size < MAX_CACHED_STATEMENTS) {
      this.stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  /** Prepares a one-off statement without polluting the statement cache (for dynamic SQL). */
  prepareDynamic(sql: string): StatementSync {
    return this.db.prepare(sql);
  }

  getJournalMode(): string {
    const row = this.prepare('PRAGMA journal_mode;').get() as SqlRow | undefined;
    return row ? asString(row.journal_mode, 'journal_mode') : '';
  }

  listTableNames(): string[] {
    const rows = this.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
    ).all() as SqlRow[];
    return rows.map((row) => asString(row.name, 'name'));
  }

  /**
   * Executes a synchronous unit of work inside an IMMEDIATE SQLite transaction,
   * supporting nested invocations transparently via SQLite SAVEPOINTs.
   */
  withTransaction<T>(fn: () => T): T {
    const depth = this.txDepth;
    const savepoint = `sp_orch_${depth}`;

    if (depth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
    } else {
      this.db.exec(`SAVEPOINT ${savepoint}`);
    }

    this.txDepth += 1;
    try {
      const result = fn();
      if (depth === 0) {
        this.db.exec('COMMIT');
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }
      return result;
    } catch (err) {
      try {
        if (depth === 0) {
          this.db.exec('ROLLBACK');
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
      } catch {
        // Best-effort rollback if SQLite already aborted the transaction.
      }
      for (const listener of this.rollbackListeners) {
        listener();
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  checkpointWal(): void {
    if (this.closed || this.dbPath === ':memory:') {
      return;
    }
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Best-effort WAL truncation on shutdown.
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.checkpointWal();
    this.closed = true;
    this.stmtCache.clear();
    this.db.close();
  }
}
