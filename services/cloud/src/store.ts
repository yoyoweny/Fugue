import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CloudDeltaPullResponse,
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudDeviceSummary,
  CloudPushTokenRegistration,
  CloudSyncDomain,
  CloudSyncEventRecord,
  CloudSyncItemRecord,
  CloudSyncPullResponse,
  CloudSyncPushRequest,
  CloudSyncPushResponse,
  CloudUserProfile,
  E2eeEncryptedEnvelope
} from '@fugue/protocol';
import { DevicesRepo } from './store/devices-repo.js';
import { initCloudSchema, pruneExpiredAuthData } from './store/schema.js';
import type { SqliteContext } from './store/sqlite-helpers.js';
import {
  compactAllUsersSyncEventsInStore,
  compactUserSyncEventsInStore,
  readPragmaInt,
  readSqliteStorageStats,
  type CloudStorageStats,
  type CompactSyncEventsOptions,
  type CompactSyncEventsResult
} from './store/sync-compaction.js';
import { SyncRepo } from './store/sync-repo.js';
import { TokensRepo } from './store/tokens-repo.js';
import { UsersRepo } from './store/users-repo.js';
import type {
  CloudStore,
  CreatePairingTokenInput,
  CreateRefreshTokenInput,
  OAuthProvider,
  RedeemedPairingToken,
  RotateRefreshTokenResult,
  StoredEmailOtpRecord,
  StoredOAuthStateRecord,
  StoredPushToken,
  StoredUserRecord,
  UpsertDeviceInput
} from './types.js';

export class SqliteCloudStore implements CloudStore, SqliteContext {
  readonly db: DatabaseSync;
  private readonly dbPath: string;
  private txDepth = 0;
  private closed = false;

  private readonly users: UsersRepo;
  private readonly tokens: TokensRepo;
  private readonly devices: DevicesRepo;
  private readonly sync: SyncRepo;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec('PRAGMA foreign_keys = ON;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      if (readPragmaInt(this.db, 'page_count', 'page_count') === 0) {
        this.db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
      }
      if (dbPath !== ':memory:') {
        this.db.exec('PRAGMA journal_mode = WAL;');
      }
      initCloudSchema(this.db);
      this.users = new UsersRepo(this);
      this.tokens = new TokensRepo(this);
      this.devices = new DevicesRepo(this);
      this.sync = new SyncRepo(this);
    } catch (err) {
      this.closed = true;
      try {
        this.db.close();
      } catch {
        // Ignore close error after initialization failure.
      }
      throw err;
    }
  }

  withTransaction<T>(fn: () => T): T {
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

  getSchemaVersion(): number {
    return readPragmaInt(this.db, 'user_version', 'user_version');
  }

  ping(): boolean {
    if (this.closed) {
      return false;
    }
    try {
      this.db.prepare('SELECT 1 AS ok').get();
      return true;
    } catch {
      return false;
    }
  }

  pruneExpired(now = Date.now()): number {
    if (this.closed) {
      return 0;
    }
    return this.withTransaction(() => pruneExpiredAuthData(this.db, now));
  }

  compactUserSyncEvents(
    userId: string,
    options: CompactSyncEventsOptions = {}
  ): CompactSyncEventsResult {
    return compactUserSyncEventsInStore(this, userId, options);
  }

  compactAllUsersSyncEvents(
    options: CompactSyncEventsOptions = {}
  ): CompactSyncEventsResult[] {
    return compactAllUsersSyncEventsInStore(this, options);
  }

  getStorageStats(): CloudStorageStats {
    return readSqliteStorageStats(this.db, this.dbPath);
  }

  getUserById(userId: string): CloudUserProfile | null {
    return this.users.getUserById(userId);
  }

  deleteUserAccount(userId: string, now: number): boolean {
    return this.users.deleteUserAccount(userId, now);
  }

  getUserByEmail(email: string): StoredUserRecord | null {
    return this.users.getUserByEmail(email);
  }

  createUserWithEmail(params: {
    email: string;
    displayName: string;
    passwordHash?: string;
    now: number;
  }): CloudUserProfile {
    return this.users.createUserWithEmail(params);
  }

  setUserPasswordHash(userId: string, passwordHash: string): void {
    this.users.setUserPasswordHash(userId, passwordHash);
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
    return this.users.findOrLinkOAuthUser(params);
  }

  getEmailOtp(email: string): StoredEmailOtpRecord | null {
    return this.users.getEmailOtp(email);
  }

  upsertEmailOtp(record: StoredEmailOtpRecord): void {
    this.users.upsertEmailOtp(record);
  }

  incrementEmailOtpAttempts(email: string, now: number): number {
    return this.users.incrementEmailOtpAttempts(email, now);
  }

  deleteEmailOtp(email: string): void {
    this.users.deleteEmailOtp(email);
  }

  createRefreshToken(input: CreateRefreshTokenInput): void {
    this.tokens.createRefreshToken(input);
  }

  rotateRefreshToken(params: {
    currentTokenHash: string;
    newTokenHash: string;
    newExpiresAt: number;
    now: number;
  }): RotateRefreshTokenResult {
    return this.tokens.rotateRefreshToken(params);
  }

  revokeRefreshToken(tokenHash: string, now: number): boolean {
    return this.tokens.revokeRefreshToken(tokenHash, now);
  }

  revokeRefreshTokenFamily(tokenHash: string, now: number): number {
    return this.tokens.revokeRefreshTokenFamily(tokenHash, now);
  }

  revokeAllUserRefreshTokens(userId: string, now: number): number {
    return this.tokens.revokeAllUserRefreshTokens(userId, now);
  }

  revokeDeviceRefreshTokens(userId: string, deviceId: string, now: number): number {
    return this.tokens.revokeDeviceRefreshTokens(userId, deviceId, now);
  }

  createOAuthState(record: StoredOAuthStateRecord): void {
    this.tokens.createOAuthState(record);
  }

  consumeOAuthState(
    state: string,
    provider: OAuthProvider,
    now: number
  ): StoredOAuthStateRecord | null {
    return this.tokens.consumeOAuthState(state, provider, now);
  }

  createPairingToken(input: CreatePairingTokenInput): void {
    this.tokens.createPairingToken(input);
  }

  redeemPairingToken(tokenHash: string, now: number): RedeemedPairingToken | null {
    return this.tokens.redeemPairingToken(tokenHash, now);
  }

  upsertDevice(input: UpsertDeviceInput): CloudDeviceSummary {
    return this.devices.upsertDevice(input);
  }

  touchDeviceLastSeen(userId: string, deviceId: string, now: number): void {
    this.devices.touchDeviceLastSeen(userId, deviceId, now);
  }

  listDevices(userId: string): CloudDeviceSummary[] {
    return this.devices.listDevices(userId);
  }

  deleteDevice(userId: string, deviceId: string): boolean {
    return this.devices.deleteDevice(userId, deviceId);
  }

  pullSyncEnvelopes(
    userId: string,
    domains?: readonly CloudSyncDomain[]
  ): CloudSyncPullResponse {
    return this.sync.pullSyncEnvelopes(userId, domains);
  }

  pushSyncEnvelope(
    userId: string,
    request: CloudSyncPushRequest,
    now: number
  ): CloudSyncPushResponse & { storedEnvelope?: E2eeEncryptedEnvelope } {
    return this.sync.pushSyncEnvelope(userId, request, now);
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
    return this.sync.pushDelta(userId, request, serverTimeMs);
  }

  pullDelta(
    userId: string,
    options: { afterSeq?: number; limit?: number; serverTimeMs?: number } = {}
  ): CloudDeltaPullResponse {
    return this.sync.pullDelta(userId, options);
  }

  upsertPushToken(
    userId: string,
    registration: CloudPushTokenRegistration,
    now: number
  ): StoredPushToken {
    return this.devices.upsertPushToken(userId, registration, now);
  }

  deletePushTokens(
    userId: string,
    deviceId: string,
    pushProvider?: CloudPushTokenRegistration['pushProvider']
  ): number {
    return this.devices.deletePushTokens(userId, deviceId, pushProvider);
  }

  listPushTokens(userId: string): StoredPushToken[] {
    return this.devices.listPushTokens(userId);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }
}
