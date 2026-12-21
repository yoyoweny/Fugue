import { randomUUID } from 'node:crypto';
import type { CloudAuthProvider, CloudUserProfile } from '@fugue/protocol';
import type {
  OAuthProvider,
  StoredEmailOtpRecord,
  StoredUserRecord
} from '../types.js';
import {
  asNumber,
  asOptionalString,
  asString,
  defaultDisplayNameFromEmail,
  toUserProfile,
  type SqliteContext,
  type SqlRow
} from './sqlite-helpers.js';

export class UsersRepo {
  private readonly ctx: SqliteContext;

  constructor(ctx: SqliteContext) {
    this.ctx = ctx;
  }

  getUserById(userId: string): CloudUserProfile | null {
    const row = this.ctx.db
      .prepare(
        'SELECT user_id, email, display_name, avatar_url, providers_json, created_at FROM users WHERE user_id = ?'
      )
      .get(userId) as SqlRow | undefined;
    return row ? toUserProfile(row) : null;
  }

  getUserByEmail(email: string): StoredUserRecord | null {
    const normalized = email.trim().toLowerCase();
    const row = this.ctx.db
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

    this.ctx.db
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
    this.ctx.db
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
    return this.ctx.withTransaction(() => {
      const existingIdentity = this.ctx.db
        .prepare('SELECT user_id FROM oauth_identities WHERE provider = ? AND subject = ?')
        .get(params.provider, params.subject) as SqlRow | undefined;

      const normalizedEmail = params.email?.trim().toLowerCase();

      if (existingIdentity) {
        const userId = asString(existingIdentity.user_id, 'user_id');
        const userRow = this.ctx.db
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

        this.ctx.db
          .prepare(
            'UPDATE users SET display_name = ?, avatar_url = ?, providers_json = ? WHERE user_id = ?'
          )
          .run(nextDisplayName, nextAvatar ?? null, JSON.stringify(providers), userId);

        return {
          ...profile,
          displayName: nextDisplayName,
          ...(nextAvatar !== undefined ? { avatarUrl: nextAvatar } : {}),
          providers
        };
      }

      if (normalizedEmail && params.emailVerified) {
        const existingUserRow = this.ctx.db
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

          this.ctx.db
            .prepare('UPDATE users SET avatar_url = ?, providers_json = ? WHERE user_id = ?')
            .run(nextAvatar ?? null, JSON.stringify(providers), profile.userId);

          this.ctx.db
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

      this.ctx.db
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

      this.ctx.db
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
    const row = this.ctx.db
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
    this.ctx.db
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
    return this.ctx.withTransaction(() => {
      const normalized = email.trim().toLowerCase();
      this.ctx.db
        .prepare(
          'UPDATE email_otp_codes SET attempts = attempts + 1, updated_at = ? WHERE email = ?'
        )
        .run(now, normalized);
      const row = this.ctx.db
        .prepare('SELECT attempts FROM email_otp_codes WHERE email = ?')
        .get(normalized) as SqlRow | undefined;
      return row ? asNumber(row.attempts, 'attempts') : 0;
    });
  }

  deleteEmailOtp(email: string): void {
    this.ctx.db
      .prepare('DELETE FROM email_otp_codes WHERE email = ?')
      .run(email.trim().toLowerCase());
  }

  deleteUserAccount(userId: string, now: number): boolean {
    return this.ctx.withTransaction(() => {
      const userRow = this.ctx.db
        .prepare('SELECT email FROM users WHERE user_id = ?')
        .get(userId) as SqlRow | undefined;
      if (!userRow) {
        return false;
      }

      const emails = new Set<string>();
      const primaryEmail = asOptionalString(userRow.email)?.trim().toLowerCase();
      if (primaryEmail) {
        emails.add(primaryEmail);
      }
      const oauthRows = this.ctx.db
        .prepare('SELECT email FROM oauth_identities WHERE user_id = ?')
        .all(userId) as SqlRow[];
      for (const row of oauthRows) {
        const oauthEmail = asOptionalString(row.email)?.trim().toLowerCase();
        if (oauthEmail) {
          emails.add(oauthEmail);
        }
      }

      // Explicitly revoke refresh tokens before purging every user-owned table atomically.
      this.ctx.db
        .prepare(
          'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?'
        )
        .run(now, userId);

      const deleteOtpStmt = this.ctx.db.prepare('DELETE FROM email_otp_codes WHERE email = ?');
      for (const email of emails) {
        deleteOtpStmt.run(email);
      }

      const userOwnedTables = [
        'pairing_tokens',
        'refresh_tokens',
        'push_tokens',
        'devices',
        'sync_items',
        'sync_events',
        'user_sync_cursors',
        'sync_envelopes',
        'oauth_identities'
      ] as const;
      for (const table of userOwnedTables) {
        this.ctx.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
      }

      const deletedUser = this.ctx.db
        .prepare('DELETE FROM users WHERE user_id = ?')
        .run(userId);
      return Number(deletedUser.changes) > 0;
    });
  }
}
