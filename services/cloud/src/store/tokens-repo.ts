import type {
  CreatePairingTokenInput,
  CreateRefreshTokenInput,
  OAuthProvider,
  RedeemedPairingToken,
  RotateRefreshTokenResult,
  StoredOAuthStateRecord
} from '../types.js';
import {
  asNumber,
  asOptionalString,
  asString,
  type SqliteContext,
  type SqlRow
} from './sqlite-helpers.js';

export class TokensRepo {
  private readonly ctx: SqliteContext;

  constructor(ctx: SqliteContext) {
    this.ctx = ctx;
  }

  createRefreshToken(input: CreateRefreshTokenInput): void {
    this.ctx.db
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
    return this.ctx.withTransaction(() => {
      const row = this.ctx.db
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
        this.ctx.db
          .prepare(
            'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?'
          )
          .run(params.now, familyId);
        return { status: 'reused', userId, familyId };
      }

      if (expiresAt <= params.now) {
        this.ctx.db
          .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?')
          .run(params.now, params.currentTokenHash);
        return { status: 'invalid' };
      }

      this.ctx.db
        .prepare(
          'UPDATE refresh_tokens SET revoked_at = ?, replaced_by_hash = ? WHERE token_hash = ?'
        )
        .run(params.now, params.newTokenHash, params.currentTokenHash);

      this.ctx.db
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
    const result = this.ctx.db
      .prepare(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE token_hash = ?'
      )
      .run(now, tokenHash);
    return Number(result.changes) > 0;
  }

  revokeRefreshTokenFamily(tokenHash: string, now: number): number {
    return this.ctx.withTransaction(() => {
      const row = this.ctx.db
        .prepare('SELECT family_id FROM refresh_tokens WHERE token_hash = ?')
        .get(tokenHash) as SqlRow | undefined;
      if (!row) {
        return 0;
      }
      const familyId = asString(row.family_id, 'family_id');
      const result = this.ctx.db
        .prepare(
          'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ? AND revoked_at IS NULL'
        )
        .run(now, familyId);
      return Number(result.changes);
    });
  }

  revokeAllUserRefreshTokens(userId: string, now: number): number {
    const result = this.ctx.db
      .prepare(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ? AND revoked_at IS NULL'
      )
      .run(now, userId);
    return Number(result.changes);
  }

  revokeDeviceRefreshTokens(userId: string, deviceId: string, now: number): number {
    const result = this.ctx.db
      .prepare(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL'
      )
      .run(now, userId, deviceId);
    return Number(result.changes);
  }

  createOAuthState(record: StoredOAuthStateRecord): void {
    this.ctx.db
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
    return this.ctx.withTransaction(() => {
      const row = this.ctx.db
        .prepare(
          'SELECT state, provider, redirect_uri, expires_at, created_at FROM oauth_states WHERE state = ? AND provider = ?'
        )
        .get(state, provider) as SqlRow | undefined;
      if (!row) {
        return null;
      }
      this.ctx.db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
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
    this.ctx.db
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
    return this.ctx.withTransaction(() => {
      const row = this.ctx.db
        .prepare(
          'SELECT user_id, target_device_id, expires_at FROM pairing_tokens WHERE token_hash = ?'
        )
        .get(tokenHash) as SqlRow | undefined;
      if (!row) {
        return null;
      }
      this.ctx.db.prepare('DELETE FROM pairing_tokens WHERE token_hash = ?').run(tokenHash);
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
}
