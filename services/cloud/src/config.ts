import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CloudAuthProvider } from '@fugue/protocol';
import { extractDomainFromEmail } from './smtp-client.js';
import type { CloudServerConfig } from './types.js';

const PEM_HEADER_PREFIX = ['-----', 'BEGIN '].join('');
const REVIEW_DEMO_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REVIEW_DEMO_CODE_RE = /^\d{6}$/;

function readPositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function readOptionalTrimmed(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no') {
    return false;
  }
  return fallback;
}

/**
 * Normalizes a PEM string (supporting literal `\n` escapes, raw base64 PEM payloads,
 * or reading from a file path on disk) without storing inline PEM literals in source.
 */
export function normalizePrivateKeyPem(
  inlineValue?: string,
  filePath?: string
): string | undefined {
  const pathTrimmed = readOptionalTrimmed(filePath);
  if (pathTrimmed) {
    const fileText = readFileSync(pathTrimmed, 'utf8').trim();
    if (fileText.length > 0) {
      return fileText;
    }
  }
  const raw = readOptionalTrimmed(inlineValue);
  if (!raw) {
    return undefined;
  }
  const unescaped = raw.replace(/\\n/g, '\n').trim();
  if (unescaped.includes(PEM_HEADER_PREFIX)) {
    return unescaped;
  }
  // Support base64-encoded PEM passed via container env vars.
  try {
    const decoded = Buffer.from(unescaped, 'base64').toString('utf8').trim();
    if (decoded.includes(PEM_HEADER_PREFIX)) {
      return decoded;
    }
  } catch {
    // Fall through and return unescaped value for caller validation.
  }
  return unescaped;
}

export function loadCloudConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): CloudServerConfig {
  const nodeEnv = readOptionalTrimmed(env.NODE_ENV) ?? 'development';
  const isProd = nodeEnv === 'production';

  const configuredSigningKey = readOptionalTrimmed(env.CLOUD_JWT_SIGNING_KEY);
  const jwtSigningKey =
    configuredSigningKey ?? randomBytes(32).toString('base64url');

  const publicBaseUrlRaw = readOptionalTrimmed(env.CLOUD_PUBLIC_BASE_URL);
  const publicBaseUrl = publicBaseUrlRaw
    ? publicBaseUrlRaw.replace(/\/+$/, '')
    : undefined;

  const hasExternalEmailGateway = Boolean(
    readOptionalTrimmed(env.SMTP_HOST) ||
      readOptionalTrimmed(env.RESEND_API_KEY) ||
      readOptionalTrimmed(env.EMAIL_WEBHOOK_URL)
  );

  // Never allow dev OTP hints in production regardless of env flags.
  const allowDevCodeHint = isProd
    ? false
    : readBoolean(env.CLOUD_DEV_CODE_HINT, !hasExternalEmailGateway);

  const rawReviewDemoEmail = readOptionalTrimmed(
    env.FUGUE_CLOUD_REVIEW_DEMO_EMAIL
  )?.toLowerCase();
  const rawReviewDemoCode = readOptionalTrimmed(env.FUGUE_CLOUD_REVIEW_DEMO_CODE);
  const hasValidReviewDemo = Boolean(
    rawReviewDemoEmail &&
      rawReviewDemoCode &&
      REVIEW_DEMO_EMAIL_RE.test(rawReviewDemoEmail) &&
      REVIEW_DEMO_CODE_RE.test(rawReviewDemoCode)
  );

  const tlsCertPem = normalizePrivateKeyPem(env.CLOUD_TLS_CERT, env.CLOUD_TLS_CERT_PATH);
  const tlsKeyPem = normalizePrivateKeyPem(env.CLOUD_TLS_KEY, env.CLOUD_TLS_KEY_PATH);
  const tlsCaPem = normalizePrivateKeyPem(env.CLOUD_TLS_CA, env.CLOUD_TLS_CA_PATH);
  const hasNativeTls = Boolean(tlsCertPem && tlsKeyPem);
  const trustedIpHeader = readOptionalTrimmed(env.CLOUD_TRUSTED_IP_HEADER)?.toLowerCase();
  const wsHeartbeatIntervalMs = readPositiveInt(
    env.CLOUD_WS_HEARTBEAT_INTERVAL_MS,
    25_000
  );
  const wsHeartbeatTimeoutMs = readPositiveInt(
    env.CLOUD_WS_HEARTBEAT_TIMEOUT_MS,
    Math.max(wsHeartbeatIntervalMs * 3, 75_000)
  );
  const wsMaxPreHelloPerIp = readPositiveInt(
    env.CLOUD_WS_MAX_PRE_HELLO_PER_IP,
    8
  );
  const wsMaxPreHelloGlobal = readPositiveInt(
    env.CLOUD_WS_MAX_PRE_HELLO_GLOBAL,
    256
  );
  const wsPreHelloTimeoutMs = readPositiveInt(
    env.CLOUD_WS_PRE_HELLO_TIMEOUT_MS,
    10_000
  );
  const agentsManifestPath = readOptionalTrimmed(env.FUGUE_AGENTS_MANIFEST_PATH);

  return {
    host: readOptionalTrimmed(env.CLOUD_HOST) ?? '0.0.0.0',
    port: readPositiveInt(env.CLOUD_PORT ?? env.PORT, 8787),
    ...(publicBaseUrl !== undefined ? { publicBaseUrl } : {}),
    trustProxy: readBoolean(env.CLOUD_TRUST_PROXY, !hasNativeTls),
    trustedProxyHops: readPositiveInt(env.CLOUD_TRUSTED_PROXY_HOPS, 1),
    ...(trustedIpHeader !== undefined ? { trustedIpHeader } : {}),
    dbPath: readOptionalTrimmed(env.CLOUD_DB_PATH) ?? './data/fugue-cloud.sqlite',
    nodeEnv,
    corsOrigin: readOptionalTrimmed(env.CLOUD_CORS_ORIGIN) ?? '*',
    jwtSigningKey,
    accessTokenTtlSec: readPositiveInt(env.CLOUD_ACCESS_TOKEN_TTL_SEC, 900),
    refreshTokenTtlSec: readPositiveInt(
      env.CLOUD_REFRESH_TOKEN_TTL_SEC,
      60 * 60 * 24 * 30
    ),
    emailOtpTtlSec: readPositiveInt(env.CLOUD_EMAIL_OTP_TTL_SEC, 300),
    emailOtpWindowMs: readPositiveInt(env.CLOUD_EMAIL_OTP_WINDOW_SEC, 600) * 1000,
    emailOtpMaxSendsPerWindow: readPositiveInt(
      env.CLOUD_EMAIL_OTP_MAX_SENDS,
      5
    ),
    emailOtpMaxVerifyAttempts: readPositiveInt(
      env.CLOUD_EMAIL_OTP_MAX_ATTEMPTS,
      5
    ),
    allowDevCodeHint,
    ...(hasValidReviewDemo
      ? { reviewDemoEmail: rawReviewDemoEmail, reviewDemoCode: rawReviewDemoCode }
      : {}),
    maxJsonBodyBytes: readPositiveInt(
      env.CLOUD_MAX_JSON_BODY_BYTES,
      4 * 1024 * 1024
    ),
    maxWsPayloadBytes: readPositiveInt(
      env.CLOUD_MAX_WS_PAYLOAD_BYTES,
      8 * 1024 * 1024
    ),
    wsHeartbeatIntervalMs,
    wsHeartbeatTimeoutMs,
    wsMaxPreHelloPerIp,
    wsMaxPreHelloGlobal,
    wsPreHelloTimeoutMs,
    maxDevicesPerUser: readPositiveInt(
      readOptionalTrimmed(env.FUGUE_CLOUD_MAX_DEVICES) ?? env.CLOUD_MAX_DEVICES,
      32
    ),
    ...(agentsManifestPath !== undefined ? { agentsManifestPath } : {}),
    ...(tlsCertPem && tlsKeyPem
      ? {
          tls: {
            certPem: tlsCertPem,
            keyPem: tlsKeyPem,
            ...(tlsCaPem ? { caPem: tlsCaPem } : {})
          }
        }
      : {}),
    oauth: {
      github: {
        clientId: readOptionalTrimmed(env.GITHUB_CLIENT_ID),
        clientSecret: readOptionalTrimmed(env.GITHUB_CLIENT_SECRET),
        redirectUri: readOptionalTrimmed(env.GITHUB_REDIRECT_URI)
      },
      google: {
        clientId: readOptionalTrimmed(env.GOOGLE_CLIENT_ID),
        clientSecret: readOptionalTrimmed(env.GOOGLE_CLIENT_SECRET),
        redirectUri: readOptionalTrimmed(env.GOOGLE_REDIRECT_URI),
        iosClientId: readOptionalTrimmed(env.GOOGLE_IOS_CLIENT_ID),
        androidClientId: readOptionalTrimmed(env.GOOGLE_ANDROID_CLIENT_ID)
      },
      apple: {
        clientId: readOptionalTrimmed(env.APPLE_CLIENT_ID),
        teamId: readOptionalTrimmed(env.APPLE_TEAM_ID),
        keyId: readOptionalTrimmed(env.APPLE_KEY_ID),
        privateKeyPem: normalizePrivateKeyPem(
          env.APPLE_PRIVATE_KEY,
          env.APPLE_PRIVATE_KEY_PATH
        ),
        redirectUri: readOptionalTrimmed(env.APPLE_REDIRECT_URI),
        bundleId: readOptionalTrimmed(env.APPLE_BUNDLE_ID)
      }
    },
    email: (() => {
      const fromAddress =
        readOptionalTrimmed(env.EMAIL_FROM) ?? 'Fugue Cloud <noreply@fugue.local>';
      const smtpHost = readOptionalTrimmed(env.SMTP_HOST);
      const smtpUser = readOptionalTrimmed(env.SMTP_USER);
      const smtpPass = readOptionalTrimmed(env.SMTP_PASS);
      const smtpEhloDomain =
        readOptionalTrimmed(env.SMTP_EHLO_DOMAIN) ?? extractDomainFromEmail(fromAddress);
      return {
        fromAddress,
        ...(smtpHost ? { smtpHost } : {}),
        smtpPort: readPositiveInt(env.SMTP_PORT, 25),
        smtpSecure: readBoolean(env.SMTP_SECURE, false),
        ...(smtpUser ? { smtpUser } : {}),
        ...(smtpPass ? { smtpPass } : {}),
        smtpEhloDomain,
        resendApiKey: readOptionalTrimmed(env.RESEND_API_KEY),
        webhookUrl: readOptionalTrimmed(env.EMAIL_WEBHOOK_URL),
        webhookBearerToken: readOptionalTrimmed(env.EMAIL_WEBHOOK_BEARER_TOKEN)
      };
    })(),
    push: {
      apns: {
        teamId: readOptionalTrimmed(env.APNS_TEAM_ID ?? env.APPLE_TEAM_ID),
        keyId: readOptionalTrimmed(env.APNS_KEY_ID ?? env.APPLE_KEY_ID),
        privateKeyPem: normalizePrivateKeyPem(
          env.APNS_PRIVATE_KEY ?? env.APPLE_PRIVATE_KEY,
          env.APNS_PRIVATE_KEY_PATH ?? env.APPLE_PRIVATE_KEY_PATH
        ),
        bundleId: readOptionalTrimmed(env.APNS_BUNDLE_ID ?? env.APPLE_BUNDLE_ID),
        sandbox: readBoolean(env.APNS_SANDBOX, false)
      },
      fcm: {
        projectId: readOptionalTrimmed(env.FCM_PROJECT_ID),
        clientEmail: readOptionalTrimmed(env.FCM_CLIENT_EMAIL),
        privateKeyPem: normalizePrivateKeyPem(
          env.FCM_PRIVATE_KEY,
          env.FCM_PRIVATE_KEY_PATH
        ),
        accessToken: readOptionalTrimmed(env.FCM_ACCESS_TOKEN)
      },
      expo: {
        accessToken: readOptionalTrimmed(env.EXPO_ACCESS_TOKEN)
      }
    }
  };
}

export function getEnabledAuthProviders(
  config: Pick<CloudServerConfig, 'oauth'>
): CloudAuthProvider[] {
  const providers: CloudAuthProvider[] = ['email'];
  if (readOptionalTrimmed(config.oauth.github.clientId)) {
    providers.push('github');
  }
  if (readOptionalTrimmed(config.oauth.google.clientId)) {
    providers.push('google');
  }
  if (readOptionalTrimmed(config.oauth.apple.clientId)) {
    providers.push('apple');
  }
  return providers;
}
