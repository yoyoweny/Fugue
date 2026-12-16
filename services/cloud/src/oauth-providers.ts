import type { JsonWebKey } from 'node:crypto';
import {
  decodeJwtHeader,
  signEs256Jwt,
  verifyJwtWithJwk
} from './jwt-tokens.js';
import {
  CloudHttpError,
  type CloudFetchLike,
  type CloudServerConfig,
  type OAuthIdentityProfile,
  type OAuthProvider,
  type OAuthVerifier,
  type OAuthVerifyInput
} from './types.js';

const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';
const APPLE_ISSUER = 'https://appleid.apple.com';
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'] as const;

interface CachedJwks {
  keys: JsonWebKey[];
  fetchedAt: number;
}

export function resolveDefaultOAuthRedirectUri(
  provider: OAuthProvider,
  config: Pick<CloudServerConfig, 'publicBaseUrl' | 'oauth'>,
  requestBaseUrl?: string
): string {
  const configured = config.oauth[provider].redirectUri;
  if (configured) {
    return configured;
  }
  const base = (config.publicBaseUrl ?? requestBaseUrl ?? 'http://127.0.0.1:8787').replace(
    /\/+$/,
    ''
  );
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

function parseEmailVerifiedClaim(value: unknown): boolean {
  return value === true || value === 'true';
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

function parseAppleDisplayName(rawUserPayload?: string): string | undefined {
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

export class DefaultOAuthVerifier implements OAuthVerifier {
  private readonly config: CloudServerConfig;
  private readonly fetchImpl: CloudFetchLike;
  private readonly jwksCache = new Map<string, CachedJwks>();

  constructor(
    config: CloudServerConfig,
    options: { fetchImpl?: CloudFetchLike } = {}
  ) {
    this.config = config;
    this.fetchImpl =
      options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  }

  private async fetchJwks(url: string, forceRefresh = false): Promise<JsonWebKey[]> {
    const now = Date.now();
    const cached = this.jwksCache.get(url);
    if (!forceRefresh && cached && now - cached.fetchedAt < 3_600_000) {
      return cached.keys;
    }
    const res = await this.fetchImpl(url, { method: 'GET' });
    if (!res.ok) {
      throw new CloudHttpError(
        502,
        'jwks_fetch_failed',
        `Failed to fetch JWKS from ${url}: HTTP ${res.status}`
      );
    }
    const data = (await res.json()) as { keys?: unknown };
    if (!Array.isArray(data.keys)) {
      throw new CloudHttpError(502, 'jwks_invalid', `Invalid JWKS payload from ${url}`);
    }
    const keys = data.keys as JsonWebKey[];
    this.jwksCache.set(url, { keys, fetchedAt: now });
    return keys;
  }

  async verifyOAuth(input: OAuthVerifyInput): Promise<OAuthIdentityProfile> {
    if (input.provider === 'github') {
      return this.verifyGitHub(input);
    }
    if (input.provider === 'google') {
      return this.verifyGoogle(input);
    }
    return this.verifyApple(input);
  }

  private async verifyGitHub(input: OAuthVerifyInput): Promise<OAuthIdentityProfile> {
    const gh = this.config.oauth.github;
    if (!gh.clientId || !gh.clientSecret) {
      throw new CloudHttpError(
        400,
        'provider_not_configured',
        'GitHub OAuth credentials are not configured'
      );
    }
    if (!input.code) {
      throw new CloudHttpError(400, 'missing_oauth_code', 'Missing GitHub authorization code');
    }

    const tokenRes = await this.fetchImpl(
      'https://github.com/login/oauth/access_token',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          client_id: gh.clientId,
          client_secret: gh.clientSecret,
          code: input.code,
          ...(input.redirectUri ? { redirect_uri: input.redirectUri } : {})
        })
      }
    );
    if (!tokenRes.ok) {
      throw new CloudHttpError(
        502,
        'oauth_exchange_failed',
        `GitHub token exchange failed with HTTP ${tokenRes.status}`
      );
    }
    const tokenJson = (await tokenRes.json()) as {
      access_token?: unknown;
      error?: unknown;
      error_description?: unknown;
    };
    if (typeof tokenJson.access_token !== 'string' || !tokenJson.access_token) {
      throw new CloudHttpError(
        401,
        'oauth_exchange_failed',
        typeof tokenJson.error_description === 'string'
          ? tokenJson.error_description
          : 'GitHub did not return an access_token'
      );
    }

    const authHeaders = {
      Authorization: `Bearer ${tokenJson.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Fugue-Cloud/0.7.0'
    };

    const userRes = await this.fetchImpl('https://api.github.com/user', {
      method: 'GET',
      headers: authHeaders
    });
    if (!userRes.ok) {
      throw new CloudHttpError(
        502,
        'oauth_profile_failed',
        `GitHub user profile request failed with HTTP ${userRes.status}`
      );
    }
    const userJson = (await userRes.json()) as {
      id?: unknown;
      login?: unknown;
      name?: unknown;
      email?: unknown;
      avatar_url?: unknown;
    };
    if (userJson.id === undefined || userJson.id === null) {
      throw new CloudHttpError(502, 'oauth_profile_failed', 'GitHub user profile missing id');
    }

    let email =
      typeof userJson.email === 'string' && userJson.email.trim().length > 0
        ? userJson.email.trim().toLowerCase()
        : undefined;
    let emailVerified = false;

    const emailsRes = await this.fetchImpl('https://api.github.com/user/emails', {
      method: 'GET',
      headers: authHeaders
    });
    if (emailsRes.ok) {
      const emailsJson = (await emailsRes.json()) as Array<{
        email?: unknown;
        primary?: unknown;
        verified?: unknown;
      }>;
      if (Array.isArray(emailsJson)) {
        const primaryVerified = emailsJson.find(
          (item) =>
            typeof item.email === 'string' &&
            item.primary === true &&
            item.verified === true
        );
        const anyVerified =
          primaryVerified ??
          emailsJson.find(
            (item) => typeof item.email === 'string' && item.verified === true
          );
        if (anyVerified && typeof anyVerified.email === 'string') {
          email = anyVerified.email.trim().toLowerCase();
          emailVerified = true;
        }
      }
    }

    const displayName =
      (typeof userJson.name === 'string' && userJson.name.trim()) ||
      (typeof userJson.login === 'string' && userJson.login.trim()) ||
      undefined;
    const avatarUrl =
      typeof userJson.avatar_url === 'string' && userJson.avatar_url.trim().length > 0
        ? userJson.avatar_url.trim()
        : undefined;

    return {
      provider: 'github',
      subject: String(userJson.id),
      ...(email !== undefined ? { email } : {}),
      emailVerified,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(avatarUrl !== undefined ? { avatarUrl } : {})
    };
  }

  private async verifyGoogle(input: OAuthVerifyInput): Promise<OAuthIdentityProfile> {
    const google = this.config.oauth.google;
    const allowedAudiences = [
      google.clientId,
      google.iosClientId,
      google.androidClientId
    ].filter((v): v is string => Boolean(v));

    if (allowedAudiences.length === 0) {
      throw new CloudHttpError(
        400,
        'provider_not_configured',
        'Google OAuth is not configured on this server'
      );
    }

    let idToken = input.idToken;
    let accessToken: string | undefined;

    if (!idToken) {
      if (!google.clientId || !google.clientSecret) {
        throw new CloudHttpError(
          400,
          'provider_not_configured',
          'Google OAuth web credentials are not configured'
        );
      }
      if (!input.code) {
        throw new CloudHttpError(400, 'missing_oauth_code', 'Missing Google authorization code');
      }
      const redirectUri =
        input.redirectUri ?? resolveDefaultOAuthRedirectUri('google', this.config);
      const body = new URLSearchParams({
        code: input.code,
        client_id: google.clientId,
        client_secret: google.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      });
      const tokenRes = await this.fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      if (!tokenRes.ok) {
        throw new CloudHttpError(
          502,
          'oauth_exchange_failed',
          `Google token exchange failed with HTTP ${tokenRes.status}`
        );
      }
      const tokenJson = (await tokenRes.json()) as {
        id_token?: unknown;
        access_token?: unknown;
      };
      if (typeof tokenJson.id_token === 'string') {
        idToken = tokenJson.id_token;
      }
      if (typeof tokenJson.access_token === 'string') {
        accessToken = tokenJson.access_token;
      }
    }

    if (idToken) {
      const resolvedIdToken = idToken;
      const verifyWithCache = async (forceRefresh: boolean) => {
        const jwks = await this.fetchJwks(GOOGLE_JWKS_URL, forceRefresh);
        return verifyGoogleIdTokenWithJwks(resolvedIdToken, jwks, { allowedAudiences });
      };
      const toProfile = (
        verified: ReturnType<typeof verifyGoogleIdTokenWithJwks>
      ): OAuthIdentityProfile => ({
        provider: 'google',
        subject: verified.sub,
        ...(verified.email !== undefined ? { email: verified.email } : {}),
        emailVerified: verified.emailVerified,
        ...(verified.displayName !== undefined ? { displayName: verified.displayName } : {}),
        ...(verified.avatarUrl !== undefined ? { avatarUrl: verified.avatarUrl } : {})
      });
      try {
        return toProfile(await verifyWithCache(false));
      } catch (err) {
        if (err instanceof CloudHttpError && err.message.includes('No matching')) {
          return toProfile(await verifyWithCache(true));
        }
        throw err instanceof CloudHttpError
          ? err
          : new CloudHttpError(401, 'invalid_id_token', (err as Error).message);
      }
    }

    if (!accessToken) {
      throw new CloudHttpError(
        401,
        'oauth_exchange_failed',
        'Google did not return an id_token or access_token'
      );
    }

    const userinfoRes = await this.fetchImpl(
      'https://openidconnect.googleapis.com/v1/userinfo',
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
    if (!userinfoRes.ok) {
      throw new CloudHttpError(
        502,
        'oauth_profile_failed',
        `Google userinfo request failed with HTTP ${userinfoRes.status}`
      );
    }
    const info = (await userinfoRes.json()) as {
      sub?: unknown;
      email?: unknown;
      email_verified?: unknown;
      name?: unknown;
      picture?: unknown;
    };
    if (typeof info.sub !== 'string' || !info.sub) {
      throw new CloudHttpError(502, 'oauth_profile_failed', 'Google userinfo missing sub');
    }
    return {
      provider: 'google',
      subject: info.sub,
      ...(typeof info.email === 'string'
        ? { email: info.email.trim().toLowerCase() }
        : {}),
      emailVerified: parseEmailVerifiedClaim(info.email_verified),
      ...(typeof info.name === 'string' ? { displayName: info.name.trim() } : {}),
      ...(typeof info.picture === 'string' ? { avatarUrl: info.picture.trim() } : {})
    };
  }

  private async verifyApple(input: OAuthVerifyInput): Promise<OAuthIdentityProfile> {
    const apple = this.config.oauth.apple;
    const allowedAudiences = [apple.clientId, apple.bundleId].filter(
      (v): v is string => Boolean(v)
    );
    if (allowedAudiences.length === 0) {
      throw new CloudHttpError(
        400,
        'provider_not_configured',
        'Sign in with Apple is not configured on this server'
      );
    }

    let idToken = input.idToken;
    const displayNameFromForm = parseAppleDisplayName(input.rawUserPayload);

    if (!idToken) {
      if (!apple.clientId || !apple.teamId || !apple.keyId || !apple.privateKeyPem) {
        throw new CloudHttpError(
          400,
          'provider_not_configured',
          'Apple Sign-In server credentials (.p8, Team ID, Key ID, Client ID) are incomplete'
        );
      }
      if (!input.code) {
        throw new CloudHttpError(400, 'missing_oauth_code', 'Missing Apple authorization code');
      }

      const clientAssertion = buildAppleClientAssertion({
        clientId: apple.clientId,
        teamId: apple.teamId,
        keyId: apple.keyId,
        privateKeyPem: apple.privateKeyPem
      });
      const redirectUri =
        input.redirectUri ?? resolveDefaultOAuthRedirectUri('apple', this.config);
      const body = new URLSearchParams({
        client_id: apple.clientId,
        client_secret: clientAssertion,
        code: input.code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri
      });
      const tokenRes = await this.fetchImpl('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      if (!tokenRes.ok) {
        const detail = await tokenRes.text().catch(() => '');
        throw new CloudHttpError(
          502,
          'oauth_exchange_failed',
          `Apple token exchange failed with HTTP ${tokenRes.status}`,
          { detail: detail.slice(0, 200) }
        );
      }
      const tokenJson = (await tokenRes.json()) as { id_token?: unknown };
      if (typeof tokenJson.id_token !== 'string' || !tokenJson.id_token) {
        throw new CloudHttpError(
          401,
          'oauth_exchange_failed',
          'Apple token response missing id_token'
        );
      }
      idToken = tokenJson.id_token;
    }

    const resolvedIdToken = idToken;
    const verifyWithCache = async (forceRefresh: boolean) => {
      const jwks = await this.fetchJwks(APPLE_JWKS_URL, forceRefresh);
      return verifyAppleIdTokenWithJwks(resolvedIdToken, jwks, { allowedAudiences });
    };
    const toProfile = (
      verified: ReturnType<typeof verifyAppleIdTokenWithJwks>
    ): OAuthIdentityProfile => ({
      provider: 'apple',
      subject: verified.sub,
      ...(verified.email !== undefined ? { email: verified.email } : {}),
      emailVerified: verified.emailVerified,
      ...(displayNameFromForm !== undefined ? { displayName: displayNameFromForm } : {})
    });

    try {
      return toProfile(await verifyWithCache(false));
    } catch (err) {
      if (err instanceof CloudHttpError && err.message.includes('No matching')) {
        return toProfile(await verifyWithCache(true));
      }
      throw err instanceof CloudHttpError
        ? err
        : new CloudHttpError(401, 'invalid_id_token', (err as Error).message);
    }
  }
}
