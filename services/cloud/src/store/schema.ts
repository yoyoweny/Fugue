import type { DatabaseSync } from 'node:sqlite';
import {
  CloudSchemaVersionError,
  LATEST_CLOUD_SCHEMA_VERSION,
  runCloudSchemaMigrations,
  type CloudMigrationResult,
  type CloudSchemaMigration
} from './migrations.js';

export {
  CloudSchemaVersionError,
  LATEST_CLOUD_SCHEMA_VERSION,
  runCloudSchemaMigrations,
  type CloudMigrationResult,
  type CloudSchemaMigration
};

function applyV1CoreSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      password_hash TEXT,
      providers_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS oauth_identities (
      provider TEXT NOT NULL,
      subject TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      email TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (provider, subject)
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON oauth_identities(user_id);

    CREATE TABLE IF NOT EXISTS email_otp_codes (
      email TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      window_started_at INTEGER NOT NULL,
      send_count_in_window INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      family_id TEXT NOT NULL,
      device_id TEXT,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      replaced_by_hash TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens(family_id);

    CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      redirect_uri TEXT,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pairing_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      target_device_id TEXT,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS devices (
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      is_host_node INTEGER NOT NULL DEFAULT 0,
      active_run_count INTEGER NOT NULL DEFAULT 0,
      engines_json TEXT NOT NULL,
      app_version TEXT,
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, device_id)
    );
    CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);

    CREATE TABLE IF NOT EXISTS sync_envelopes (
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      domain TEXT NOT NULL,
      version INTEGER NOT NULL,
      kdf_salt_b64 TEXT NOT NULL,
      iv_b64 TEXT NOT NULL,
      ciphertext_b64 TEXT NOT NULL,
      auth_tag_b64 TEXT NOT NULL,
      key_fingerprint TEXT NOT NULL,
      revision INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by_device_id TEXT NOT NULL,
      PRIMARY KEY (user_id, domain)
    );

    CREATE TABLE IF NOT EXISTS push_tokens (
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      push_provider TEXT NOT NULL,
      token TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, device_id, push_provider)
    );
    CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id);

    CREATE TABLE IF NOT EXISTS user_sync_cursors (
      user_id TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
      latest_seq INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sync_items (
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      item_kind TEXT NOT NULL,
      item_key TEXT NOT NULL,
      calibrated_ts_ms INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      envelope_json TEXT NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (user_id, item_kind, item_key)
    );
    CREATE INDEX IF NOT EXISTS idx_sync_items_user_seq ON sync_items(user_id, seq);

    CREATE TABLE IF NOT EXISTS sync_events (
      user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      event_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      calibrated_ts_ms INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      envelope_json TEXT NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (user_id, event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_sync_events_user_seq ON sync_events(user_id, seq);
  `);
}

export const CLOUD_SCHEMA_MIGRATIONS: readonly CloudSchemaMigration[] = [
  {
    version: 1,
    name: 'v1_core_auth_sync_schema',
    up: applyV1CoreSchema
  }
];

export function initCloudSchema(db: DatabaseSync): CloudMigrationResult {
  return runCloudSchemaMigrations(db, CLOUD_SCHEMA_MIGRATIONS);
}

export function pruneExpiredAuthData(db: DatabaseSync, now: number): number {
  const otpChanges = Number(
    db
      .prepare('DELETE FROM email_otp_codes WHERE expires_at <= ? AND window_started_at <= ?')
      .run(now, now - 24 * 60 * 60 * 1000).changes
  );
  const oauthChanges = Number(
    db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(now).changes
  );
  const pairChanges = Number(
    db.prepare('DELETE FROM pairing_tokens WHERE expires_at <= ?').run(now).changes
  );
  const refreshGraceCutoff = now - 24 * 60 * 60 * 1000;
  const refreshChanges = Number(
    db
      .prepare('DELETE FROM refresh_tokens WHERE expires_at <= ?')
      .run(refreshGraceCutoff).changes
  );
  return otpChanges + oauthChanges + pairChanges + refreshChanges;
}
