import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudDevicePlatform, CloudUserProfile } from '@fugue/protocol';
import {
  generateSixDigitOtp,
  hashPassword,
  sha256Hex,
  timingSafeEqualStrings,
  verifyPassword
} from '../jwt-tokens.js';
import { CloudHttpError } from '../types.js';
import type { CloudRouteContext } from './context.js';
import { DEVICE_PLATFORM_SET, EMAIL_REGEX } from './validators.js';

const REVIEW_DEMO_CODE_RE = /^\d{6}$/;
const REVIEW_DEMO_DISPLAY_NAME = 'App Review Demo';

function resolveReviewDemoCode(
  ctx: CloudRouteContext,
  normalizedEmail: string
): string | null {
  const demoEmail = ctx.config.reviewDemoEmail?.trim().toLowerCase();
  const demoCode = ctx.config.reviewDemoCode?.trim();
  if (
    !demoEmail ||
    !demoCode ||
    !EMAIL_REGEX.test(demoEmail) ||
    !REVIEW_DEMO_CODE_RE.test(demoCode)
  ) {
    return null;
  }
  return normalizedEmail === demoEmail ? demoCode : null;
}

export async function handleEmailRequestCode(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await ctx.readJsonBody<{ email?: unknown }>(req);
  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!EMAIL_REGEX.test(rawEmail)) {
    throw new CloudHttpError(400, 'invalid_email', 'Please provide a valid email address');
  }

  if (resolveReviewDemoCode(ctx, rawEmail) !== null) {
    ctx.sendJson(req, res, 200, {
      ok: true,
      expiresInSec: ctx.config.emailOtpTtlSec
    });
    return;
  }

  const now = Date.now();
  const existing = ctx.store.getEmailOtp(rawEmail);
  let windowStartedAt = now;
  let sendCountInWindow = 1;

  if (existing && now - existing.windowStartedAt < ctx.config.emailOtpWindowMs) {
    if (existing.sendCountInWindow >= ctx.config.emailOtpMaxSendsPerWindow) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((existing.windowStartedAt + ctx.config.emailOtpWindowMs - now) / 1000)
      );
      res.setHeader('Retry-After', String(retryAfterSec));
      throw new CloudHttpError(
        429,
        'rate_limited',
        'Too many verification code requests. Please try again later.',
        { retryAfterSec }
      );
    }
    windowStartedAt = existing.windowStartedAt;
    sendCountInWindow = existing.sendCountInWindow + 1;
  }

  const code = generateSixDigitOtp();
  const codeHash = sha256Hex(`${rawEmail}:${code}`);
  const expiresInSec = ctx.config.emailOtpTtlSec;

  await ctx.emailSender.sendOtp({ email: rawEmail, code, expiresInSec });

  ctx.store.upsertEmailOtp({
    email: rawEmail,
    codeHash,
    expiresAt: now + expiresInSec * 1000,
    attempts: 0,
    windowStartedAt,
    sendCountInWindow,
    updatedAt: now
  });

  ctx.sendJson(req, res, 200, {
    ok: true,
    expiresInSec,
    ...(ctx.config.allowDevCodeHint ? { devCodeHint: code } : {})
  });
}

export async function handleEmailVerify(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await ctx.readJsonBody<{
    email?: unknown;
    code?: unknown;
    password?: unknown;
    displayName?: unknown;
    deviceId?: unknown;
    deviceName?: unknown;
    platform?: unknown;
  }>(req);

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!EMAIL_REGEX.test(rawEmail)) {
    throw new CloudHttpError(400, 'invalid_email', 'Please provide a valid email address');
  }

  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const displayName =
    typeof body.displayName === 'string' ? body.displayName.trim() : '';
  const deviceId =
    typeof body.deviceId === 'string' && body.deviceId.trim().length > 0
      ? body.deviceId.trim()
      : undefined;
  const deviceName =
    typeof body.deviceName === 'string' && body.deviceName.trim().length > 0
      ? body.deviceName.trim()
      : undefined;
  const platform =
    typeof body.platform === 'string' && DEVICE_PLATFORM_SET.has(body.platform)
      ? (body.platform as CloudDevicePlatform)
      : undefined;

  if (!code && !password) {
    throw new CloudHttpError(
      400,
      'missing_credentials',
      'Either a verification code or password is required'
    );
  }

  const now = Date.now();
  let user: CloudUserProfile;

  if (code) {
    const reviewDemoCode = resolveReviewDemoCode(ctx, rawEmail);
    if (reviewDemoCode !== null) {
      if (!timingSafeEqualStrings(code, reviewDemoCode)) {
        throw new CloudHttpError(
          401,
          'invalid_or_expired_code',
          'Verification code is invalid or expired'
        );
      }
    } else {
      const otp = ctx.store.getEmailOtp(rawEmail);
      if (!otp || otp.expiresAt <= now) {
        if (otp) {
          ctx.store.deleteEmailOtp(rawEmail);
        }
        throw new CloudHttpError(
          401,
          'invalid_or_expired_code',
          'Verification code is invalid or expired'
        );
      }
      if (otp.attempts >= ctx.config.emailOtpMaxVerifyAttempts) {
        ctx.store.deleteEmailOtp(rawEmail);
        throw new CloudHttpError(
          429,
          'too_many_attempts',
          'Too many invalid code attempts; please request a new code'
        );
      }
      const candidateHash = sha256Hex(`${rawEmail}:${code}`);
      if (!timingSafeEqualStrings(candidateHash, otp.codeHash)) {
        const attempts = ctx.store.incrementEmailOtpAttempts(rawEmail, now);
        if (attempts >= ctx.config.emailOtpMaxVerifyAttempts) {
          ctx.store.deleteEmailOtp(rawEmail);
        }
        throw new CloudHttpError(
          401,
          'invalid_or_expired_code',
          'Verification code is invalid or expired'
        );
      }

      ctx.store.deleteEmailOtp(rawEmail);
    }

    if (password && password.length < 8) {
      throw new CloudHttpError(400, 'weak_password', 'Password must be at least 8 characters');
    }

    const existing = ctx.store.getUserByEmail(rawEmail);
    if (existing) {
      user = existing.user;
      if (password && !existing.passwordHash) {
        ctx.store.setUserPasswordHash(user.userId, hashPassword(password));
      }
    } else {
      user = ctx.store.createUserWithEmail({
        email: rawEmail,
        displayName: displayName || (reviewDemoCode !== null ? REVIEW_DEMO_DISPLAY_NAME : ''),
        ...(password ? { passwordHash: hashPassword(password) } : {}),
        now
      });
    }
  } else {
    const existing = ctx.store.getUserByEmail(rawEmail);
    if (existing) {
      if (!existing.passwordHash) {
        throw new CloudHttpError(
          401,
          'password_not_set',
          'This account does not have a password set; sign in with email code or OAuth first'
        );
      }
      if (!verifyPassword(password, existing.passwordHash)) {
        throw new CloudHttpError(401, 'invalid_credentials', 'Incorrect email or password');
      }
      user = existing.user;
    } else {
      if (password.length < 8) {
        throw new CloudHttpError(400, 'weak_password', 'Password must be at least 8 characters');
      }
      user = ctx.store.createUserWithEmail({
        email: rawEmail,
        displayName,
        passwordHash: hashPassword(password),
        now
      });
    }
  }

  ctx.recordDeviceMetadataIfAbsent({
    userId: user.userId,
    ...(deviceId ? { deviceId } : {}),
    ...(deviceName ? { deviceName } : {}),
    ...(platform ? { platform } : {}),
    now
  });
  const { session } = ctx.issueSession(user, req, deviceId);
  ctx.sendJson(req, res, 200, session);
}
