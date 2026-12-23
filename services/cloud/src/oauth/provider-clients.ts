import {
  CloudHttpError,
  type CloudFetchLike,
  type CloudServerConfig,
  type OAuthIdentityProfile,
  type OAuthVerifyInput
} from '../types.js';
import type { JwksCache } from './jwks-cache.js';
import {
  APPLE_JWKS_URL,
  buildAppleClientAssertion,
  GOOGLE_JWKS_URL,
  parseAppleDisplayName,
  parseEmailVerifiedClaim,
  resolveDefaultOAuthRedirectUri,
  verifyAppleIdTokenWithJwks,
  verifyGoogleIdTokenWithJwks
} from './providers-helpers.js';

export interface OAuthClientDeps {
  config: CloudServerConfig;
  fetchImpl: CloudFetchLike;
  jwksCache: JwksCache;
}

export async function verifyGitHubOAuth(
  deps: OAuthClientDeps,
  input: OAuthVerifyInput
): Promise<OAuthIdentityProfile> {
  const gh = deps.config.oauth.github;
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

  const tokenRes = await deps.fetchImpl('https://github.com/login/oauth/access_token', {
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
    }),
    signal: AbortSignal.timeout(10_000)
  });
  if (!tokenRes.ok) {
    throw new CloudHttpError(
      502,
      'oauth_exchange_failed',
      `GitHub token exchange failed with HTTP ${tokenRes.status}`
    );
  }
  const tokenJson = (await tokenRes.json()) as {
    access_token?: unknown;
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
    'User-Agent': 'Fugue-Cloud/0.10.0'
  };

  const userRes = await deps.fetchImpl('https://api.github.com/user', {
    method: 'GET',
    headers: authHeaders,
    signal: AbortSignal.timeout(10_000)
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

  const emailsRes = await deps.fetchImpl('https://api.github.com/user/emails', {
    method: 'GET',
    headers: authHeaders,
    signal: AbortSignal.timeout(10_000)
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
        emailsJson.find((item) => typeof item.email === 'string' && item.verified === true);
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

async function verifyIdTokenWithJwksRetry<T>(
  jwksCache: JwksCache,
  jwksUrl: string,
  verifyFn: (jwks: Awaited<ReturnType<JwksCache['getKeys']>>) => T
): Promise<T> {
  try {
    return verifyFn(await jwksCache.getKeys(jwksUrl, false));
  } catch (err) {
    if (err instanceof CloudHttpError && err.message.includes('No matching')) {
      return verifyFn(await jwksCache.getKeys(jwksUrl, true));
    }
    throw err instanceof CloudHttpError
      ? err
      : new CloudHttpError(401, 'invalid_id_token', (err as Error).message);
  }
}

export async function verifyGoogleOAuth(
  deps: OAuthClientDeps,
  input: OAuthVerifyInput
): Promise<OAuthIdentityProfile> {
  const google = deps.config.oauth.google;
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
      input.redirectUri ?? resolveDefaultOAuthRedirectUri('google', deps.config);
    const body = new URLSearchParams({
      code: input.code,
      client_id: google.clientId,
      client_secret: google.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code'
    });
    const tokenRes = await deps.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000)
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
    const verified = await verifyIdTokenWithJwksRetry(
      deps.jwksCache,
      GOOGLE_JWKS_URL,
      (jwks) => verifyGoogleIdTokenWithJwks(resolvedIdToken, jwks, { allowedAudiences })
    );
    return {
      provider: 'google',
      subject: verified.sub,
      ...(verified.email !== undefined ? { email: verified.email } : {}),
      emailVerified: verified.emailVerified,
      ...(verified.displayName !== undefined ? { displayName: verified.displayName } : {}),
      ...(verified.avatarUrl !== undefined ? { avatarUrl: verified.avatarUrl } : {})
    };
  }

  if (!accessToken) {
    throw new CloudHttpError(
      401,
      'oauth_exchange_failed',
      'Google did not return an id_token or access_token'
    );
  }

  const userinfoRes = await deps.fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000)
  });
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
    ...(typeof info.email === 'string' ? { email: info.email.trim().toLowerCase() } : {}),
    emailVerified: parseEmailVerifiedClaim(info.email_verified),
    ...(typeof info.name === 'string' ? { displayName: info.name.trim() } : {}),
    ...(typeof info.picture === 'string' ? { avatarUrl: info.picture.trim() } : {})
  };
}

export async function verifyAppleOAuth(
  deps: OAuthClientDeps,
  input: OAuthVerifyInput
): Promise<OAuthIdentityProfile> {
  const apple = deps.config.oauth.apple;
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
      input.redirectUri ?? resolveDefaultOAuthRedirectUri('apple', deps.config);
    const body = new URLSearchParams({
      client_id: apple.clientId,
      client_secret: clientAssertion,
      code: input.code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    });
    const tokenRes = await deps.fetchImpl('https://appleid.apple.com/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000)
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
  const verified = await verifyIdTokenWithJwksRetry(
    deps.jwksCache,
    APPLE_JWKS_URL,
    (jwks) => verifyAppleIdTokenWithJwks(resolvedIdToken, jwks, { allowedAudiences })
  );
  return {
    provider: 'apple',
    subject: verified.sub,
    ...(verified.email !== undefined ? { email: verified.email } : {}),
    emailVerified: verified.emailVerified,
    ...(displayNameFromForm !== undefined ? { displayName: displayNameFromForm } : {})
  };
}
