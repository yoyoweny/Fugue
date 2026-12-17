import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  ALL_CLOUD_SYNC_DOMAINS,
  type CloudAuthProvider,
  type CloudDeltaPullResponse,
  type CloudDeltaPushEventAck,
  type CloudDeltaPushItemAck,
  type CloudDeltaPushRequest,
  type CloudDeltaPushResponse,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudPushTokenRegistration,
  type CloudSyncConversationEventType,
  type CloudSyncDomain,
  type CloudSyncEventRecord,
  type CloudSyncItemKind,
  type CloudSyncItemRecord,
  type CloudSyncPullResponse,
  type CloudSyncPushRequest,
  type CloudSyncPushResponse,
  type CloudUserProfile,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import {
  CloudHttpError,
  type CloudStore,
  type CreatePairingTokenInput,
  type CreateRefreshTokenInput,
  type OAuthProvider,
  type RedeemedPairingToken,
  type RotateRefreshTokenResult,
  type StoredEmailOtpRecord,
  type StoredOAuthStateRecord,
  type StoredPushToken,
  type StoredUserRecord,
  type UpsertDeviceInput
} from './types.js';

const DEVICE_PLATFORM_SET = new Set<string>(ALL_CLOUD_DEVICE_PLATFORMS);
const PUSH_PLATFORM_SET = new Set<string>(['ios', 'android', 'harmonyos']);
const PUSH_PROVIDER_SET = new Set<string>(['apns', 'fcm', 'expo', 'pushkit']);

type SqlRow = Record<string, unknown>;

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string for column "${field}", received ${typeof value}`);
  }
  return value;
}

function asOptionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return String(value);
}

function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new Error(`Expected number for column "${field}", received ${typeof value}`);
}

function parseProvidersJson(value: unknown): CloudAuthProvider[] {
  const raw = asString(value, 'providers_json');
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return ['email'];
  }
  const valid = new Set<CloudAuthProvider>(['email', 'github', 'google', 'apple']);
  const result: CloudAuthProvider[] = [];
  for (const item of parsed) {
    if (typeof item === 'string' && valid.has(item as CloudAuthProvider)) {
      const provider = item as CloudAuthProvider;
      if (!result.includes(provider)) {
        result.push(provider);
      }
    }
  }
  return result;
}

function parseEnginesJson(value: unknown): CloudDeviceEngineCapability[] {
  const raw = asString(value, 'engines_json');
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return [];
  }
  const engines: CloudDeviceEngineCapability[] = [];
  for (const item of parsed) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as CloudDeviceEngineCapability).engineType === 'string' &&
      typeof (item as CloudDeviceEngineCapability).displayName === 'string' &&
      typeof (item as CloudDeviceEngineCapability).available === 'boolean'
    ) {
      const cap = item as CloudDeviceEngineCapability;
      engines.push({
        engineType: cap.engineType,
        displayName: cap.displayName,
        available: cap.available,
        ...(cap.modelId !== undefined ? { modelId: cap.modelId } : {})
      });
    }
  }
  return engines;
}

function toUserProfile(row: SqlRow): CloudUserProfile {
  const avatarUrl = asOptionalString(row.avatar_url);
  return {
    userId: asString(row.user_id, 'user_id'),
    email: asString(row.email, 'email'),
    displayName: asString(row.display_name, 'display_name'),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
    providers: parseProvidersJson(row.providers_json),
    createdAt: asNumber(row.created_at, 'created_at')
  };
}

function parseDevicePlatform(value: unknown): CloudDevicePlatform {
  const raw = asString(value, 'platform');
  if (!DEVICE_PLATFORM_SET.has(raw)) {
    throw new Error(`Unsupported device platform "${raw}"`);
  }
  return raw as CloudDevicePlatform;
}

function parsePushPlatform(
  value: unknown
): CloudPushTokenRegistration['platform'] {
  const raw = asString(value, 'platform');
  if (!PUSH_PLATFORM_SET.has(raw)) {
    throw new Error(`Unsupported push platform "${raw}"`);
  }
  return raw as CloudPushTokenRegistration['platform'];
}

function parsePushProvider(
  value: unknown
): CloudPushTokenRegistration['pushProvider'] {
  const raw = asString(value, 'push_provider');
  if (!PUSH_PROVIDER_SET.has(raw)) {
    throw new Error(`Unsupported push provider "${raw}"`);
  }
  return raw as CloudPushTokenRegistration['pushProvider'];
}

function parseEnvelopeJson(value: unknown): E2eeEncryptedEnvelope {
  const raw = asString(value, 'envelope_json');
  return JSON.parse(raw) as E2eeEncryptedEnvelope;
}

function toDeviceSummary(row: SqlRow): CloudDeviceSummary {
  const appVersion = asOptionalString(row.app_version);
  return {
    deviceId: asString(row.device_id, 'device_id'),
    name: asString(row.name, 'name'),
    platform: parseDevicePlatform(row.platform),
    isHostNode: asNumber(row.is_host_node, 'is_host_node') === 1,
    online: false,
    lastSeenAt: asNumber(row.last_seen_at, 'last_seen_at'),
    activeRunCount: asNumber(row.active_run_count, 'active_run_count'),
    engines: parseEnginesJson(row.engines_json),
    ...(appVersion !== undefined ? { appVersion } : {})
  };
}

function toSyncItemRecord(row: SqlRow): CloudSyncItemRecord {
  const deleted = asNumber(row.deleted, 'deleted') !== 0;
  return {
    itemKind: asString(row.item_kind, 'item_kind') as CloudSyncItemKind,
    itemKey: asString(row.item_key, 'item_key'),
    calibratedTsMs: asNumber(row.calibrated_ts_ms, 'calibrated_ts_ms'),
    deviceId: asString(row.device_id, 'device_id'),
    ...(deleted ? { deleted: true } : {}),
    envelope: parseEnvelopeJson(row.envelope_json),
    seq: asNumber(row.seq, 'seq')
  };
}

function toSyncEventRecord(row: SqlRow): CloudSyncEventRecord {
  return {
    eventId: asString(row.event_id, 'event_id'),
    conversationId: asString(row.conversation_id, 'conversation_id'),
    eventType: asString(
      row.event_type,
      'event_type'
    ) as CloudSyncConversationEventType,
    calibratedTsMs: asNumber(row.calibrated_ts_ms, 'calibrated_ts_ms'),
    deviceId: asString(row.device_id, 'device_id'),
    envelope: parseEnvelopeJson(row.envelope_json),
    seq: asNumber(row.seq, 'seq')
  };
}

function toEnvelope(row: SqlRow): E2eeEncryptedEnvelope {
  return {
    version: 1,
    kdfSaltBase64: asString(row.kdf_salt_b64, 'kdf_salt_b64'),
    ivBase64: asString(row.iv_b64, 'iv_b64'),
    ciphertextBase64: asString(row.ciphertext_b64, 'ciphertext_b64'),
    authTagBase64: asString(row.auth_tag_b64, 'auth_tag_b64'),
    keyFingerprint: asString(row.key_fingerprint, 'key_fingerprint'),
    revision: asNumber(row.revision, 'revision'),
    updatedAt: asNumber(row.updated_at, 'updated_at'),
    updatedByDeviceId: asString(row.updated_by_device_id, 'updated_by_device_id')
  };
}

function defaultDisplayNameFromEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex > 0) {
    return email.slice(0, atIndex);
  }
  return 'Fugue User';
}

export class SqliteCloudStore implements CloudStore {
  private readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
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

  private withTransaction<T>(fn: () => T): T {
    const depth = this.txDepth;
    const savepoint = `sp_cloud_${depth}`;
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
        // Ignore rollback errors if connection already aborted.
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  getUserById(userId: string): CloudUserProfile | null {
    const row = this.db
      .prepare(
        'SELECT user_id, email, display_name, avatar_url, providers_json, created_at FROM users WHERE user_id = ?'
      )
      .get(userId) as SqlRow | undefined;
    return row ? toUserProfile(row) : null;
  }

  getUserByEmail(email: string): StoredUserRecord | null {
    const normalized = email.trim().toLowerCase();
    const row = this.db
      .prepare(
        'SELECT user_id, email, display_name, avatar_url, password_hash, providers_json, created_at FROM users WHERE email = ?'
      )
      .get(normalized) as SqlRow | undefined;
    if (!row) {
      return null;
    }
    const passwordHash = asOptionalString(row.password_hash);
    return {
      user: toUserProfile(row),
      ...(passwordHash !== undefined ? { passwordHash } : {})
    };
  }

  createUserWithEmail(params: {
    email: string;
    displayName: string;
    passwordHash?: string;
    now: number;
  }): CloudUserProfile {
    const normalizedEmail = params.email.trim().toLowerCase();
    const userId = randomUUID();
    const displayName =
      params.displayName.trim() || defaultDisplayNameFromEmail(normalizedEmail);
    const providers: CloudAuthProvider[] = ['email'];

    this.db
      .prepare(
        `INSERT INTO users (user_id, email, display_name, avatar_url, password_hash, providers_json, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?)`
      )
      .run(
        userId,
        normalizedEmail,
        displayName,
        params.passwordHash ?? null,
        JSON.stringify(providers),
        params.now
      );

    return {
      userId,
      email: normalizedEmail,
      displayName,
      providers,
      createdAt: params.now
    };
  }

  setUserPasswordHash(userId: string, passwordHash: string): void {
    this.db
      .prepare('UPDATE users SET password_hash = ? WHERE user_id = ?')
      .run(passwordHash, userId);
  }

  findOrLinkOAuthUser(params: {
    provider: OAuthProvider;
    subject: string;
    email?: string;
    emailVerified: boolean;
    displayName?: string;
    avatarUrl?: string;
    now: number;
  }): CloudUserProfile {
    return this.withTransaction(() => {
      const existingIdentity = this.db
        .prepare(
          'SELECT user_id FROM oauth_identities WHERE provider = ? AND subject = ?'
        )
        .get(params.provider, params.subject) as SqlRow | undefined;

      const normalizedEmail = params.email?.trim().toLowerCase();

      if (existingIdentity) {
        const userId = asString(existingIdentity.user_id, 'user_id');
        const userRow = this.db
          .prepare(
            'SELECT user_id, email, display_name, avatar_url, providers_json, created_at FROM users WHERE user_id = ?'
          )
          .get(userId) as SqlRow | undefined;
        if (!userRow) {
          throw new Error(`Orphaned OAuth identity for user ${userId}`);
        }
        const profile = toUserProfile(userRow);
        const providers = profile.providers.includes(params.provider)
          ? profile.providers
          : [...profile.providers, params.provider];
        const nextDisplayName =
          profile.displayName ||
          params.displayName?.trim() ||
          defaultDisplayNameFromEmail(profile.email);
        const nextAvatar = profile.avatarUrl ?? params.avatarUrl;

        this.db
          .prepare(
            'UPDATE users SET display_name = ?, avatar_url = ?, providers_json = ? WHERE user_id = ?'
          )
          .run(
            nextDisplayName,
            nextAvatar ?? null,
            JSON.stringify(providers),
            userId
          );

        return {
          ...profile,
          displayName: nextDisplayName,
          ...(nextAvatar !== undefined ? { avatarUrl: nextAvatar } : {}),
          providers
        };
      }

      if (normalizedEmail && params.emailVerified) {
        const existingUserRow = this.db
          .prepare(
            'SELECT user_id, email, display_name, avatar_url, providers_json, created_at FROM users WHERE email = ?'
          )
          .get(normalizedEmail) as SqlRow | undefined;

        if (existingUserRow) {
          const profile = toUserProfile(existingUserRow);
          const providers = profile.providers.includes(params.provider)
            ? profile.providers
            : [...profile.providers, params.provider];
          const nextAvatar = profile.avatarUrl ?? params.avatarUrl;

          this.db
            .prepare(
              'UPDATE users SET avatar_url = ?, providers_json = ? WHERE user_id = ?'
            )
            .run(nextAvatar ?? null, JSON.stringify(providers), profile.userId);

          this.db
            .prepare(
              `INSERT INTO oauth_identities (provider, subject, user_id, email, created_at)
               VALUES (?, ?, ?, ?, ?)`
            )
            .run(
              params.provider,
              params.subject,
              profile.userId,
              normalizedEmail,
              params.now
            );

          return {
            ...profile,
            ...(nextAvatar !== undefined ? { avatarUrl: nextAvatar } : {}),
            providers
          };
        }
      }

      const fallbackEmail =
        normalizedEmail && normalizedEmail.length > 0
          ? normalizedEmail
          : `${params.provider}_${Buffer.from(params.subject, 'utf8').toString('base64url').slice(0, 24)}@privaterelay.invalid`;
      const userId = randomUUID();
      const displayName =
        params.displayName?.trim() || defaultDisplayNameFromEmail(fallbackEmail);
      const providers: CloudAuthProvider[] = [params.provider];

      this.db
        .prepare(
          `INSERT INTO users (user_id, email, display_name, avatar_url, password_hash, providers_json, created_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?)`
        )
        .run(
          userId,
          fallbackEmail,
          displayName,
          params.avatarUrl ?? null,
          JSON.stringify(providers),
          params.now
        );

      this.db
        .prepare(
          `INSERT INTO oauth_identities (provider, subject, user_id, email, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          params.provider,
          params.subject,
          userId,
          normalizedEmail ?? null,
          params.now
        );

      return {
        userId,
        email: fallbackEmail,
        displayName,
        ...(params.avatarUrl !== undefined ? { avatarUrl: params.avatarUrl } : {}),
        providers,
        createdAt: params.now
      };
    });
  }

  getEmailOtp(email: string): StoredEmailOtpRecord | null {
    const normalized = email.trim().toLowerCase();
    const row = this.db
      .prepare(
        `SELECT email, code_hash, expires_at, attempts, window_started_at, send_count_in_window, updated_at
         FROM email_otp_codes WHERE email = ?`
      )
      .get(normalized) as SqlRow | undefined;
    if (!row) {
      return null;
    }
    return {
      email: asString(row.email, 'email'),
      codeHash: asString(row.code_hash, 'code_hash'),
      expiresAt: asNumber(row.expires_at, 'expires_at'),
      attempts: asNumber(row.attempts, 'attempts'),
      windowStartedAt: asNumber(row.window_started_at, 'window_started_at'),
      sendCountInWindow: asNumber(row.send_count_in_window, 'send_count_in_window'),
      updatedAt: asNumber(row.updated_at, 'updated_at')
    };
  }

  upsertEmailOtp(record: StoredEmailOtpRecord): void {
    const normalized = record.email.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO email_otp_codes (
           email, code_hash, expires_at, attempts, window_started_at, send_count_in_window, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET
           code_hash = excluded.code_hash,
           expires_at = excluded.expires_at,
           attempts = excluded.attempts,
           window_started_at = excluded.window_started_at,
           send_count_in_window = excluded.send_count_in_window,
           updated_at = excluded.updated_at`
      )
      .run(
        normalized,
        record.codeHash,
        record.expiresAt,
        record.attempts,
        record.windowStartedAt,
        record.sendCountInWindow,
        record.updatedAt
      );
  }

  incrementEmailOtpAttempts(email: string, now: number): number {
    return this.withTransaction(() => {
      const normalized = email.trim().toLowerCase();
      this.db
        .prepare(
          'UPDATE email_otp_codes SET attempts = attempts + 1, updated_at = ? WHERE email = ?'
        )
        .run(now, normalized);
      const row = this.db
        .prepare('SELECT attempts FROM email_otp_codes WHERE email = ?')
        .get(normalized) as SqlRow | undefined;
      return row ? asNumber(row.attempts, 'attempts') : 0;
    });
  }

  deleteEmailOtp(email: string): void {
    this.db
      .prepare('DELETE FROM email_otp_codes WHERE email = ?')
      .run(email.trim().toLowerCase());
  }

  createRefreshToken(input: CreateRefreshTokenInput): void {
    this.db
      .prepare(
        `INSERT INTO refresh_tokens (
           token_hash, user_id, family_id, device_id, expires_at, revoked_at, replaced_by_hash, created_at
         ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`
      )
      .run(
        input.tokenHash,
        input.userId,
        input.familyId,
        input.deviceId ?? null,
        input.expiresAt,
        input.now
      );
  }

  rotateRefreshToken(params: {
    currentTokenHash: string;
    newTokenHash: string;
    newExpiresAt: number;
    now: number;
  }): RotateRefreshTokenResult {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT token_hash, user_id, family_id, device_id, expires_at, revoked_at
           FROM refresh_tokens WHERE token_hash = ?`
        )
        .get(params.currentTokenHash) as SqlRow | undefined;
      if (!row) {
        return { status: 'invalid' };
      }
      const userId = asString(row.user_id, 'user_id');
      const familyId = asString(row.family_id, 'family_id');
      const deviceId = asOptionalString(row.device_id);
      const expiresAt = asNumber(row.expires_at, 'expires_at');

      if (row.revoked_at !== null && row.revoked_at !== undefined) {
        // Token reuse detected: revoke the entire rotation family immediately.
        this.db
          .prepare(
            'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?'
          )
          .run(params.now, familyId);
        return { status: 'reused', userId, familyId };
      }

      if (expiresAt <= params.now) {
        this.db
          .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?')
          .run(params.now, params.currentTokenHash);
        return { status: 'invalid' };
      }

      this.db
        .prepare(
          'UPDATE refresh_tokens SET revoked_at = ?, replaced_by_hash = ? WHERE token_hash = ?'
        )
        .run(params.now, params.newTokenHash, params.currentTokenHash);

      this.db
        .prepare(
          `INSERT INTO refresh_tokens (
             token_hash, user_id, family_id, device_id, expires_at, revoked_at, replaced_by_hash, created_at
           ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`
        )
        .run(
          params.newTokenHash,
          userId,
          familyId,
          deviceId ?? null,
          params.newExpiresAt,
          params.now
        );

      return {
        status: 'ok',
        userId,
        familyId,
        ...(deviceId !== undefined ? { deviceId } : {})
      };
    });
  }

  revokeRefreshToken(tokenHash: string, now: number): boolean {
    const result = this.db
      .prepare(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ?'
      )
      .run(now, tokenHash);
    return Number(result.changes) > 0;
  }

  revokeAllUserRefreshTokens(userId: string, now: number): number {
    const result = this.db
      .prepare(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ? AND revoked_at IS NULL'
      )
      .run(now, userId);
    return Number(result.changes);
  }

  revokeDeviceRefreshTokens(userId: string, deviceId: string, now: number): number {
    const result = this.db
      .prepare(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL'
      )
      .run(now, userId, deviceId);
    return Number(result.changes);
  }

  createOAuthState(record: StoredOAuthStateRecord): void {
    this.db
      .prepare(
        `INSERT INTO oauth_states (state, provider, redirect_uri, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        record.state,
        record.provider,
        record.redirectUri ?? null,
        record.expiresAt,
        record.createdAt
      );
  }

  consumeOAuthState(
    state: string,
    provider: OAuthProvider,
    now: number
  ): StoredOAuthStateRecord | null {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          'SELECT state, provider, redirect_uri, expires_at, created_at FROM oauth_states WHERE state = ? AND provider = ?'
        )
        .get(state, provider) as SqlRow | undefined;
      if (!row) {
        return null;
      }
      this.db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
      const expiresAt = asNumber(row.expires_at, 'expires_at');
      if (expiresAt <= now) {
        return null;
      }
      const redirectUri = asOptionalString(row.redirect_uri);
      return {
        state: asString(row.state, 'state'),
        provider: asString(row.provider, 'provider') as OAuthProvider,
        ...(redirectUri !== undefined ? { redirectUri } : {}),
        expiresAt,
        createdAt: asNumber(row.created_at, 'created_at')
      };
    });
  }

  createPairingToken(input: CreatePairingTokenInput): void {
    this.db
      .prepare(
        `INSERT INTO pairing_tokens (token_hash, user_id, target_device_id, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        input.tokenHash,
        input.userId,
        input.targetDeviceId ?? null,
        input.expiresAt,
        input.now
      );
  }

  redeemPairingToken(tokenHash: string, now: number): RedeemedPairingToken | null {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          'SELECT user_id, target_device_id, expires_at FROM pairing_tokens WHERE token_hash = ?'
        )
        .get(tokenHash) as SqlRow | undefined;
      if (!row) {
        return null;
      }
      this.db.prepare('DELETE FROM pairing_tokens WHERE token_hash = ?').run(tokenHash);
      const expiresAt = asNumber(row.expires_at, 'expires_at');
      if (expiresAt <= now) {
        return null;
      }
      const targetDeviceId = asOptionalString(row.target_device_id);
      return {
        userId: asString(row.user_id, 'user_id'),
        ...(targetDeviceId !== undefined ? { targetDeviceId } : {})
      };
    });
  }

  upsertDevice(input: UpsertDeviceInput): CloudDeviceSummary {
    if (!DEVICE_PLATFORM_SET.has(input.platform)) {
      throw new CloudHttpError(
        400,
        'invalid_platform',
        `Unsupported device platform: ${input.platform}`
      );
    }

    return this.withTransaction(() => {
      if (input.maxDevicesPerUser !== undefined && input.maxDevicesPerUser > 0) {
        const existing = this.db
          .prepare(
            'SELECT 1 AS present FROM devices WHERE user_id = ? AND device_id = ?'
          )
          .get(input.userId, input.deviceId) as SqlRow | undefined;
        if (!existing) {
          const countRow = this.db
            .prepare('SELECT COUNT(*) AS cnt FROM devices WHERE user_id = ?')
            .get(input.userId) as SqlRow | undefined;
          const cnt = countRow ? asNumber(countRow.cnt, 'cnt') : 0;
          if (cnt >= input.maxDevicesPerUser) {
            throw new CloudHttpError(
              403,
              'device_limit_reached',
              'Maximum registered devices limit reached for this account'
            );
          }
        }
      }

      this.db
        .prepare(
          `INSERT INTO devices (
             user_id, device_id, name, platform, is_host_node, active_run_count, engines_json, app_version, last_seen_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, device_id) DO UPDATE SET
             name = excluded.name,
             platform = excluded.platform,
             is_host_node = excluded.is_host_node,
             active_run_count = excluded.active_run_count,
             engines_json = excluded.engines_json,
             app_version = excluded.app_version,
             last_seen_at = excluded.last_seen_at`
        )
        .run(
          input.userId,
          input.deviceId,
          input.name,
          input.platform,
          input.isHostNode ? 1 : 0,
          input.activeRunCount,
          JSON.stringify(input.engines),
          input.appVersion ?? null,
          input.now
        );

      return {
        deviceId: input.deviceId,
        name: input.name,
        platform: input.platform,
        isHostNode: input.isHostNode,
        online: true,
        lastSeenAt: input.now,
        activeRunCount: input.activeRunCount,
        engines: input.engines,
        ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {})
      };
    });
  }

  touchDeviceLastSeen(userId: string, deviceId: string, now: number): void {
    this.db
      .prepare(
        'UPDATE devices SET last_seen_at = ? WHERE user_id = ? AND device_id = ?'
      )
      .run(now, userId, deviceId);
  }

  listDevices(userId: string): CloudDeviceSummary[] {
    const rows = this.db
      .prepare(
        `SELECT device_id, name, platform, is_host_node, active_run_count, engines_json, app_version, last_seen_at
         FROM devices WHERE user_id = ? ORDER BY last_seen_at DESC`
      )
      .all(userId) as SqlRow[];
    return rows.map(toDeviceSummary);
  }

  deleteDevice(userId: string, deviceId: string): boolean {
    return this.withTransaction(() => {
      const result = this.db
        .prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?')
        .run(userId, deviceId);
      this.db
        .prepare('DELETE FROM push_tokens WHERE user_id = ? AND device_id = ?')
        .run(userId, deviceId);
      this.revokeDeviceRefreshTokens(userId, deviceId, Date.now());
      return Number(result.changes) > 0;
    });
  }

  pullSyncEnvelopes(
    userId: string,
    domains?: readonly CloudSyncDomain[]
  ): CloudSyncPullResponse {
    const targetDomains =
      domains && domains.length > 0 ? domains : ALL_CLOUD_SYNC_DOMAINS;
    const placeholders = targetDomains.map(() => '?').join(', ');
    const params: string[] = [userId, ...targetDomains];
    const rows = this.db
      .prepare(
        `SELECT domain, version, kdf_salt_b64, iv_b64, ciphertext_b64, auth_tag_b64, key_fingerprint, revision, updated_at, updated_by_device_id
         FROM sync_envelopes
         WHERE user_id = ? AND domain IN (${placeholders})`
      )
      .all(...params) as SqlRow[];

    const items: Partial<Record<CloudSyncDomain, E2eeEncryptedEnvelope>> = {};
    for (const row of rows) {
      const domain = asString(row.domain, 'domain') as CloudSyncDomain;
      items[domain] = toEnvelope(row);
    }
    return { items };
  }

  pushSyncEnvelope(
    userId: string,
    request: CloudSyncPushRequest,
    now: number
  ): CloudSyncPushResponse & { storedEnvelope?: E2eeEncryptedEnvelope } {
    return this.withTransaction(() => {
      const existingRow = this.db
        .prepare(
          `SELECT domain, version, kdf_salt_b64, iv_b64, ciphertext_b64, auth_tag_b64, key_fingerprint, revision, updated_at, updated_by_device_id
           FROM sync_envelopes WHERE user_id = ? AND domain = ?`
        )
        .get(userId, request.domain) as SqlRow | undefined;

      const currentRevision = existingRow
        ? asNumber(existingRow.revision, 'revision')
        : 0;

      if (
        request.expectedRevision !== undefined &&
        request.expectedRevision !== currentRevision
      ) {
        return {
          ok: false,
          domain: request.domain,
          revision: currentRevision,
          ...(existingRow ? { conflictEnvelope: toEnvelope(existingRow) } : {})
        };
      }

      const nextRevision = currentRevision + 1;
      const updatedAt =
        Number.isFinite(request.envelope.updatedAt) &&
        request.envelope.updatedAt > 0
          ? request.envelope.updatedAt
          : now;

      const storedEnvelope: E2eeEncryptedEnvelope = {
        version: 1,
        kdfSaltBase64: request.envelope.kdfSaltBase64,
        ivBase64: request.envelope.ivBase64,
        ciphertextBase64: request.envelope.ciphertextBase64,
        authTagBase64: request.envelope.authTagBase64,
        keyFingerprint: request.envelope.keyFingerprint,
        revision: nextRevision,
        updatedAt,
        updatedByDeviceId: request.envelope.updatedByDeviceId
      };

      this.db
        .prepare(
          `INSERT INTO sync_envelopes (
             user_id, domain, version, kdf_salt_b64, iv_b64, ciphertext_b64, auth_tag_b64, key_fingerprint, revision, updated_at, updated_by_device_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, domain) DO UPDATE SET
             version = excluded.version,
             kdf_salt_b64 = excluded.kdf_salt_b64,
             iv_b64 = excluded.iv_b64,
             ciphertext_b64 = excluded.ciphertext_b64,
             auth_tag_b64 = excluded.auth_tag_b64,
             key_fingerprint = excluded.key_fingerprint,
             revision = excluded.revision,
             updated_at = excluded.updated_at,
             updated_by_device_id = excluded.updated_by_device_id`
        )
        .run(
          userId,
          request.domain,
          storedEnvelope.version,
          storedEnvelope.kdfSaltBase64,
          storedEnvelope.ivBase64,
          storedEnvelope.ciphertextBase64,
          storedEnvelope.authTagBase64,
          storedEnvelope.keyFingerprint,
          storedEnvelope.revision,
          storedEnvelope.updatedAt,
          storedEnvelope.updatedByDeviceId
        );

      return {
        ok: true,
        domain: request.domain,
        revision: nextRevision,
        storedEnvelope
      };
    });
  }

  private getLatestSeq(userId: string): number {
    const row = this.db
      .prepare('SELECT latest_seq FROM user_sync_cursors WHERE user_id = ?')
      .get(userId) as SqlRow | undefined;
    return row ? asNumber(row.latest_seq, 'latest_seq') : 0;
  }

  private allocateNextSeq(userId: string): number {
    this.db
      .prepare(
        `INSERT INTO user_sync_cursors (user_id, latest_seq)
         VALUES (?, 1)
         ON CONFLICT(user_id) DO UPDATE SET latest_seq = user_sync_cursors.latest_seq + 1`
      )
      .run(userId);
    return this.getLatestSeq(userId);
  }

  pushDelta(
    userId: string,
    request: CloudDeltaPushRequest,
    serverTimeMs: number
  ): {
    response: CloudDeltaPushResponse;
    appliedItems: CloudSyncItemRecord[];
    newEvents: CloudSyncEventRecord[];
  } {
    return this.withTransaction(() => {
      const itemAcks: CloudDeltaPushItemAck[] = [];
      const eventAcks: CloudDeltaPushEventAck[] = [];
      const appliedItems: CloudSyncItemRecord[] = [];
      const newEvents: CloudSyncEventRecord[] = [];

      const selectExistingItemStmt = this.db.prepare(
        `SELECT calibrated_ts_ms, device_id, seq
         FROM sync_items
         WHERE user_id = ? AND item_kind = ? AND item_key = ?`
      );
      const upsertItemStmt = this.db.prepare(
        `INSERT INTO sync_items (
           user_id, item_kind, item_key, calibrated_ts_ms, device_id, deleted, envelope_json, seq
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, item_kind, item_key) DO UPDATE SET
           calibrated_ts_ms = excluded.calibrated_ts_ms,
           device_id = excluded.device_id,
           deleted = excluded.deleted,
           envelope_json = excluded.envelope_json,
           seq = excluded.seq`
      );

      for (const item of request.items ?? []) {
        const existingRow = selectExistingItemStmt.get(
          userId,
          item.itemKind,
          item.itemKey
        ) as SqlRow | undefined;

        const existing = existingRow
          ? {
              calibratedTsMs: asNumber(
                existingRow.calibrated_ts_ms,
                'calibrated_ts_ms'
              ),
              deviceId: asString(existingRow.device_id, 'device_id'),
              seq: asNumber(existingRow.seq, 'seq')
            }
          : undefined;

        const shouldAccept =
          !existing ||
          item.calibratedTsMs > existing.calibratedTsMs ||
          (item.calibratedTsMs === existing.calibratedTsMs &&
            item.deviceId >= existing.deviceId);

        if (shouldAccept) {
          const nextSeq = this.allocateNextSeq(userId);
          upsertItemStmt.run(
            userId,
            item.itemKind,
            item.itemKey,
            item.calibratedTsMs,
            item.deviceId,
            item.deleted ? 1 : 0,
            JSON.stringify(item.envelope),
            nextSeq
          );
          itemAcks.push({
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            applied: true,
            seq: nextSeq,
            winnerTsMs: item.calibratedTsMs,
            winnerDeviceId: item.deviceId
          });
          appliedItems.push({
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            calibratedTsMs: item.calibratedTsMs,
            deviceId: item.deviceId,
            ...(item.deleted !== undefined
              ? { deleted: Boolean(item.deleted) }
              : {}),
            envelope: item.envelope,
            seq: nextSeq
          });
        } else {
          itemAcks.push({
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            applied: false,
            seq: existing.seq,
            winnerTsMs: existing.calibratedTsMs,
            winnerDeviceId: existing.deviceId
          });
        }
      }

      const selectExistingEventStmt = this.db.prepare(
        `SELECT seq FROM sync_events WHERE user_id = ? AND event_id = ?`
      );
      const insertEventStmt = this.db.prepare(
        `INSERT INTO sync_events (
           user_id, event_id, conversation_id, event_type, calibrated_ts_ms, device_id, envelope_json, seq
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const event of request.events ?? []) {
        const existingRow = selectExistingEventStmt.get(
          userId,
          event.eventId
        ) as SqlRow | undefined;
        if (existingRow) {
          const existingSeq = asNumber(existingRow.seq, 'seq');
          eventAcks.push({
            eventId: event.eventId,
            accepted: true,
            deduplicated: true,
            seq: existingSeq
          });
        } else {
          const nextSeq = this.allocateNextSeq(userId);
          insertEventStmt.run(
            userId,
            event.eventId,
            event.conversationId,
            event.eventType,
            event.calibratedTsMs,
            event.deviceId,
            JSON.stringify(event.envelope),
            nextSeq
          );
          eventAcks.push({
            eventId: event.eventId,
            accepted: true,
            deduplicated: false,
            seq: nextSeq
          });
          newEvents.push({
            eventId: event.eventId,
            conversationId: event.conversationId,
            eventType: event.eventType,
            calibratedTsMs: event.calibratedTsMs,
            deviceId: event.deviceId,
            envelope: event.envelope,
            seq: nextSeq
          });
        }
      }

      const latestSeq = this.getLatestSeq(userId);
      return {
        response: {
          ok: true,
          serverTimeMs,
          latestSeq,
          itemAcks,
          eventAcks
        },
        appliedItems,
        newEvents
      };
    });
  }

  pullDelta(
    userId: string,
    options: { afterSeq?: number; limit?: number; serverTimeMs?: number } = {}
  ): CloudDeltaPullResponse {
    const rawAfterSeq = options.afterSeq ?? 0;
    const afterSeq = Number.isFinite(rawAfterSeq)
      ? Math.max(0, Math.floor(rawAfterSeq))
      : 0;
    const rawLimit = options.limit ?? 200;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(1000, Math.max(1, Math.floor(rawLimit)))
      : 200;
    const serverTimeMs = options.serverTimeMs ?? Date.now();
    const fetchLimit = limit + 1;

    const itemRows = this.db
      .prepare(
        `SELECT item_kind, item_key, calibrated_ts_ms, device_id, deleted, envelope_json, seq
         FROM sync_items
         WHERE user_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(userId, afterSeq, fetchLimit) as SqlRow[];

    const eventRows = this.db
      .prepare(
        `SELECT event_id, conversation_id, event_type, calibrated_ts_ms, device_id, envelope_json, seq
         FROM sync_events
         WHERE user_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(userId, afterSeq, fetchLimit) as SqlRow[];

    type MergedDeltaEntry =
      | { kind: 'item'; seq: number; record: CloudSyncItemRecord }
      | { kind: 'event'; seq: number; record: CloudSyncEventRecord };

    const merged: MergedDeltaEntry[] = [];
    for (const row of itemRows) {
      const record = toSyncItemRecord(row);
      merged.push({ kind: 'item', seq: record.seq, record });
    }
    for (const row of eventRows) {
      const record = toSyncEventRecord(row);
      merged.push({ kind: 'event', seq: record.seq, record });
    }
    merged.sort((a, b) => a.seq - b.seq);

    const hasMore = merged.length > limit;
    const page = hasMore ? merged.slice(0, limit) : merged;

    const items: CloudSyncItemRecord[] = [];
    const events: CloudSyncEventRecord[] = [];
    for (const entry of page) {
      if (entry.kind === 'item') {
        items.push(entry.record);
      } else {
        events.push(entry.record);
      }
    }

    const lastEntry = page[page.length - 1];
    const latestSeq = hasMore
      ? (lastEntry ? lastEntry.seq : afterSeq)
      : Math.max(this.getLatestSeq(userId), lastEntry ? lastEntry.seq : 0);

    return {
      serverTimeMs,
      latestSeq,
      hasMore,
      items,
      events
    };
  }

  upsertPushToken(
    userId: string,
    registration: CloudPushTokenRegistration,
    now: number
  ): StoredPushToken {
    if (!PUSH_PLATFORM_SET.has(registration.platform)) {
      throw new CloudHttpError(
        400,
        'invalid_platform',
        `Unsupported push platform: ${registration.platform}`
      );
    }
    if (!PUSH_PROVIDER_SET.has(registration.pushProvider)) {
      throw new CloudHttpError(
        400,
        'invalid_push_provider',
        `Unsupported pushProvider: ${registration.pushProvider}`
      );
    }
    this.db
      .prepare(
        `INSERT INTO push_tokens (user_id, device_id, platform, push_provider, token, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id, push_provider) DO UPDATE SET
           platform = excluded.platform,
           token = excluded.token,
           updated_at = excluded.updated_at`
      )
      .run(
        userId,
        registration.deviceId,
        registration.platform,
        registration.pushProvider,
        registration.token,
        now
      );
    return {
      userId,
      deviceId: registration.deviceId,
      platform: registration.platform,
      pushProvider: registration.pushProvider,
      token: registration.token,
      updatedAt: now
    };
  }

  deletePushTokens(
    userId: string,
    deviceId: string,
    pushProvider?: CloudPushTokenRegistration['pushProvider']
  ): number {
    if (pushProvider) {
      const res = this.db
        .prepare(
          'DELETE FROM push_tokens WHERE user_id = ? AND device_id = ? AND push_provider = ?'
        )
        .run(userId, deviceId, pushProvider);
      return Number(res.changes);
    }
    const res = this.db
      .prepare('DELETE FROM push_tokens WHERE user_id = ? AND device_id = ?')
      .run(userId, deviceId);
    return Number(res.changes);
  }

  listPushTokens(userId: string): StoredPushToken[] {
    const rows = this.db
      .prepare(
        `SELECT user_id, device_id, platform, push_provider, token, updated_at
         FROM push_tokens WHERE user_id = ? ORDER BY updated_at DESC`
      )
      .all(userId) as SqlRow[];
    return rows.map((row) => ({
      userId: asString(row.user_id, 'user_id'),
      deviceId: asString(row.device_id, 'device_id'),
      platform: parsePushPlatform(row.platform),
      pushProvider: parsePushProvider(row.push_provider),
      token: asString(row.token, 'token'),
      updatedAt: asNumber(row.updated_at, 'updated_at')
    }));
  }

  close(): void {
    this.db.close();
  }
}
