import type { JsonWebKey } from 'node:crypto';
import {
  decodeJwtHeader,
  signEs256Jwt,
  verifyJwtWithJwk
} from '../jwt-tokens.js';
import {
  CloudHttpError,
  type CloudServerConfig,
  type OAuthProvider
} from '../types.js';

export const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';
export const APPLE_ISSUER = 'https://appleid.apple.com';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_ISSUERS = [
  'https://accounts.google.com',
  'accounts.google.com'
] as const;

export function resolveDefaultOAuthRedirectUri(
  provider: OAuthProvider,
  config: Pick<CloudServerConfig, 'publicBaseUrl' | 'oauth'>,
  requestBaseUrl?: string
): string {
  const configured = config.oauth[provider].redirectUri;
  if (configured) {
    return configured;
  }
  const base = (
    config.publicBaseUrl ??
    requestBaseUrl ??
    'http://127.0.0.1:8787'
  ).replace(/\/+$/, '');
  return `${base}/v1/auth/oauth/${provider}/callback`;
}

export function buildOAuthAuthorizeUrl(
  provider: OAuthProvider,
  state: string,
  config: Pick<CloudServerConfig, 'publicBaseUrl' | 'oauth'>,
  options: { redirectUri?: string; requestBaseUrl?: string } = {}
): string {
  const redirectUri =
    options.redirectUri ??
    resolveDefaultOAuthRedirectUri(provider, config, options.requestBaseUrl);

  if (provider === 'github') {
    const clientId = config.oauth.github.clientId;
    if (!clientId) {
      throw new CloudHttpError(
        400,
        'provider_not_configured',
        'GitHub OAuth is not configured on this server'
      );
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'read:user user:email',
      state
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  if (provider === 'google') {
    const clientId = config.oauth.google.clientId;
    if (!clientId) {
      throw new CloudHttpError(
        400,
        'provider_not_configured',
        'Google OAuth is not configured on this server'
      );
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'offline',
      prompt: 'consent',
      state
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  const appleClientId = config.oauth.apple.clientId;
  if (!appleClientId) {
    throw new CloudHttpError(
      400,
      'provider_not_configured',
      'Sign in with Apple is not configured on this server'
    );
  }
  const params = new URLSearchParams({
    client_id: appleClientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    response_mode: 'form_post',
    scope: 'name email',
    state
  });
  return `https://appleid.apple.com/auth/authorize?${params.toString()}`;
}

export function buildAppleClientAssertion(params: {
  clientId: string;
  teamId: string;
  keyId: string;
  privateKeyPem: string;
  nowMs?: number;
}): string {
  const iat = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const exp = iat + 300;
  return signEs256Jwt({
    header: { kid: params.keyId },
    payload: {
      iss: params.teamId,
      iat,
      exp,
      aud: APPLE_ISSUER,
      sub: params.clientId
    },
    privateKeyPem: params.privateKeyPem
  });
}

export function parseEmailVerifiedClaim(value: unknown): boolean {
  return value === true || value === 'true';
}

export function parseAppleDisplayName(rawUserPayload?: string): string | undefined {
  if (!rawUserPayload) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(rawUserPayload) as {
      name?: { firstName?: unknown; lastName?: unknown };
    };
    const parts = [parsed.name?.firstName, parsed.name?.lastName]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim());
    return parts.length > 0 ? parts.join(' ') : undefined;
  } catch {
    return undefined;
  }
}

export function verifyAppleIdTokenWithJwks(
  idToken: string,
  jwks: readonly JsonWebKey[],
  options: { allowedAudiences: readonly string[]; nowMs?: number }
): { sub: string; email?: string; emailVerified: boolean } {
  const header = decodeJwtHeader(idToken);
  if (!header?.kid) {
    throw new CloudHttpError(401, 'invalid_id_token', 'Apple id_token missing kid header');
  }
  const jwk = jwks.find((entry) => entry.kid === header.kid);
  if (!jwk) {
    throw new CloudHttpError(401, 'invalid_id_token', 'No matching Apple JWKS public key');
  }
  const payload = verifyJwtWithJwk<{
    sub?: unknown;
    email?: unknown;
    email_verified?: unknown;
  }>(idToken, jwk, {
    expectedIss: APPLE_ISSUER,
    ...(options.allowedAudiences.length > 0
      ? { expectedAud: options.allowedAudiences }
      : {}),
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {})
  });
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new CloudHttpError(401, 'invalid_id_token', 'Apple id_token missing sub claim');
  }
  const email =
    typeof payload.email === 'string' && payload.email.trim().length > 0
      ? payload.email.trim().toLowerCase()
      : undefined;
  return {
    sub: payload.sub,
    ...(email !== undefined ? { email } : {}),
    emailVerified: parseEmailVerifiedClaim(payload.email_verified)
  };
}

export function verifyGoogleIdTokenWithJwks(
  idToken: string,
  jwks: readonly JsonWebKey[],
  options: { allowedAudiences: readonly string[]; nowMs?: number }
): {
  sub: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
  avatarUrl?: string;
} {
  const header = decodeJwtHeader(idToken);
  if (!header?.kid) {
    throw new CloudHttpError(401, 'invalid_id_token', 'Google id_token missing kid header');
  }
  const jwk = jwks.find((entry) => entry.kid === header.kid);
  if (!jwk) {
    throw new CloudHttpError(401, 'invalid_id_token', 'No matching Google JWKS public key');
  }
  const payload = verifyJwtWithJwk<{
    sub?: unknown;
    email?: unknown;
    email_verified?: unknown;
    name?: unknown;
    picture?: unknown;
  }>(idToken, jwk, {
    expectedIss: GOOGLE_ISSUERS,
    ...(options.allowedAudiences.length > 0
      ? { expectedAud: options.allowedAudiences }
      : {}),
    ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {})
  });
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new CloudHttpError(401, 'invalid_id_token', 'Google id_token missing sub claim');
  }
  const email =
    typeof payload.email === 'string' && payload.email.trim().length > 0
      ? payload.email.trim().toLowerCase()
      : undefined;
  const displayName =
    typeof payload.name === 'string' && payload.name.trim().length > 0
      ? payload.name.trim()
      : undefined;
  const avatarUrl =
    typeof payload.picture === 'string' && payload.picture.trim().length > 0
      ? payload.picture.trim()
      : undefined;
  return {
    sub: payload.sub,
    ...(email !== undefined ? { email } : {}),
    emailVerified: parseEmailVerifiedClaim(payload.email_verified),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(avatarUrl !== undefined ? { avatarUrl } : {})
  };
}
