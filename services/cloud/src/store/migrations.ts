import type { DatabaseSync } from 'node:sqlite';
import { readPragmaInt } from './sync-compaction.js';

export const LATEST_CLOUD_SCHEMA_VERSION = 1;

export interface CloudSchemaMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: DatabaseSync) => void;
}

export interface CloudMigrationResult {
  previousVersion: number;
  currentVersion: number;
  appliedVersions: number[];
}

export class CloudSchemaVersionError extends Error {
  readonly currentVersion: number;
  readonly supportedVersion: number;

  constructor(currentVersion: number, supportedVersion: number) {
    super(
      currentVersion > supportedVersion
        ? `Unsupported Cloud SQLite schema version ${currentVersion} (server supports <= ${supportedVersion})`
        : `Invalid Cloud SQLite schema version ${currentVersion}`
    );
    this.name = 'CloudSchemaVersionError';
    this.currentVersion = currentVersion;
    this.supportedVersion = supportedVersion;
  }
}

/**
 * Applies ordered SQLite schema migrations atomically and updates `PRAGMA user_version`.
 * Refuses to open databases written by newer server versions (`user_version > supported`).
 */
export function runCloudSchemaMigrations(
  db: DatabaseSync,
  migrations: readonly CloudSchemaMigration[]
): CloudMigrationResult {
  for (let i = 0; i < migrations.length; i += 1) {
    if (migrations[i]?.version !== i + 1) {
      throw new Error(`Invalid cloud migration sequence at index ${i}`);
    }
  }

  const targetVersion = migrations.length;
  const previousVersion = readPragmaInt(db, 'user_version', 'user_version');
  if (!Number.isInteger(previousVersion) || previousVersion < 0 || previousVersion > targetVersion) {
    throw new CloudSchemaVersionError(previousVersion, targetVersion);
  }

  let currentVersion = previousVersion;
  const appliedVersions: number[] = [];

  for (const migration of migrations) {
    if (migration.version <= currentVersion) {
      continue;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
      currentVersion = migration.version;
      appliedVersions.push(migration.version);
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure on aborted connection handles.
      }
      throw err;
    }
  }

  return {
    previousVersion,
    currentVersion,
    appliedVersions
  };
}
