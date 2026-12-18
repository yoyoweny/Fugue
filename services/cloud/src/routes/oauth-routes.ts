import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudDevicePlatform } from '@fugue/protocol';
import { generateOpaqueToken } from '../jwt-tokens.js';
import { buildOAuthAuthorizeUrl } from '../oauth-providers.js';
import { CloudHttpError } from '../types.js';
import { renderOAuthCallbackHtml, type CloudRouteContext } from './context.js';
import { assertOAuthProvider, DEVICE_PLATFORM_SET } from './validators.js';

function startOAuthFlow(
  ctx: CloudRouteContext,
  rawProvider: string,
  redirectUriParam: string | undefined,
  req: IncomingMessage
): { authorizeUrl: string; state: string } {
  const provider = assertOAuthProvider(rawProvider);
  if (redirectUriParam) {
    try {
      new URL(redirectUriParam);
    } catch {
      throw new CloudHttpError(400, 'invalid_redirect_uri', 'Invalid redirectUri parameter');
    }
  }

  const state = generateOpaqueToken(24);
  const requestBaseUrl = ctx.resolveRequestBaseUrl(req);
  const authorizeUrl = buildOAuthAuthorizeUrl(provider, state, ctx.config, {
    ...(redirectUriParam ? { redirectUri: redirectUriParam } : {}),
    requestBaseUrl
  });

  const now = Date.now();
  ctx.store.createOAuthState({
    state,
    provider,
    ...(redirectUriParam ? { redirectUri: redirectUriParam } : {}),
    expiresAt: now + 10 * 60 * 1000,
    createdAt: now
  });

  return { authorizeUrl, state };
}

export function handleOAuthStart(
  ctx: CloudRouteContext,
  rawProvider: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse
): void {
  const redirectUriParam = url.searchParams.get('redirectUri')?.trim() || undefined;
  ctx.sendJson(req, res, 200, startOAuthFlow(ctx, rawProvider, redirectUriParam, req));
}

export async function handleOAuthStartPost(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await ctx.readJsonBody<{ provider?: unknown; redirectUri?: unknown }>(req);
  const rawProvider = typeof body.provider === 'string' ? body.provider.trim() : '';
  const redirectUriParam =
    typeof body.redirectUri === 'string' && body.redirectUri.trim().length > 0
      ? body.redirectUri.trim()
      : undefined;
  ctx.sendJson(req, res, 200, startOAuthFlow(ctx, rawProvider, redirectUriParam, req));
}

export async function handleOAuthCompletePost(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const body = await ctx.readJsonBody<{
    provider?: unknown;
    code?: unknown;
    state?: unknown;
    idToken?: unknown;
    id_token?: unknown;
    redirectUri?: unknown;
    user?: unknown;
    displayName?: unknown;
    deviceId?: unknown;
    deviceName?: unknown;
    platform?: unknown;
  }>(req);

  const provider = assertOAuthProvider(
    typeof body.provider === 'string' ? body.provider.trim() : ''
  );
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const state =
    typeof body.state === 'string' && body.state.trim().length > 0
      ? body.state.trim()
      : undefined;
  const idToken =
    typeof body.idToken === 'string' && body.idToken.trim().length > 0
      ? body.idToken.trim()
      : typeof body.id_token === 'string' && body.id_token.trim().length > 0
        ? body.id_token.trim()
        : undefined;
  const redirectUri =
    typeof body.redirectUri === 'string' && body.redirectUri.trim().length > 0
      ? body.redirectUri.trim()
      : undefined;
  const rawUserPayload =
    typeof body.user === 'string'
      ? body.user
      : body.user && typeof body.user === 'object'
        ? JSON.stringify(body.user)
        : undefined;
  const displayNameOverride =
    typeof body.displayName === 'string' && body.displayName.trim().length > 0
      ? body.displayName.trim()
      : undefined;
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

  const now = Date.now();
  let effectiveRedirectUri = redirectUri;
  if (state) {
    const consumed = ctx.store.consumeOAuthState(state, provider, now);
    if (!consumed) {
      throw new CloudHttpError(
        400,
        'invalid_oauth_state',
        'OAuth state is invalid, expired, or already used'
      );
    }
    effectiveRedirectUri = effectiveRedirectUri ?? consumed.redirectUri;
  } else if (!idToken) {
    throw new CloudHttpError(
      400,
      'missing_oauth_state',
      'OAuth state is required when completing authorization code flow'
    );
  }

  const identity = await ctx.oauthVerifier.verifyOAuth({
    provider,
    code,
    ...(idToken ? { idToken } : {}),
    ...(effectiveRedirectUri ? { redirectUri: effectiveRedirectUri } : {}),
    ...(rawUserPayload ? { rawUserPayload } : {})
  });
  const user = ctx.store.findOrLinkOAuthUser({
    ...identity,
    ...(!identity.displayName && displayNameOverride
      ? { displayName: displayNameOverride }
      : {}),
    now
  });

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

interface ParsedCallbackParams {
  code: string;
  state?: string;
  idToken?: string;
  redirectUri?: string;
  rawUserPayload?: string;
  deviceId?: string;
  oauthError?: string;
  oauthErrorDescription?: string;
}

async function parseCallbackRequest(
  ctx: CloudRouteContext,
  method: string,
  url: URL,
  contentType: string,
  req: IncomingMessage
): Promise<ParsedCallbackParams> {
  if (method === 'GET') {
    const idToken =
      url.searchParams.get('idToken')?.trim() ||
      url.searchParams.get('id_token')?.trim() ||
      undefined;
    const state = url.searchParams.get('state')?.trim() || undefined;
    const redirectUri = url.searchParams.get('redirectUri')?.trim() || undefined;
    const oauthError = url.searchParams.get('error')?.trim() || undefined;
    const oauthErrorDescription =
      url.searchParams.get('error_description')?.trim() || undefined;
    return {
      code: url.searchParams.get('code')?.trim() ?? '',
      ...(state ? { state } : {}),
      ...(idToken ? { idToken } : {}),
      ...(redirectUri ? { redirectUri } : {}),
      ...(oauthError ? { oauthError } : {}),
      ...(oauthErrorDescription ? { oauthErrorDescription } : {})
    };
  }

  if (contentType.includes('application/x-www-form-urlencoded')) {
    const raw = await ctx.readRawBody(req);
    const form = new URLSearchParams(raw);
    const state = form.get('state')?.trim() || undefined;
    const idToken =
      form.get('idToken')?.trim() || form.get('id_token')?.trim() || undefined;
    const redirectUri = form.get('redirectUri')?.trim() || undefined;
    const rawUserPayload = form.get('user')?.trim() || undefined;
    const deviceId = form.get('deviceId')?.trim() || undefined;
    const oauthError = form.get('error')?.trim() || undefined;
    const oauthErrorDescription =
      form.get('error_description')?.trim() || undefined;
    return {
      code: form.get('code')?.trim() ?? '',
      ...(state ? { state } : {}),
      ...(idToken ? { idToken } : {}),
      ...(redirectUri ? { redirectUri } : {}),
      ...(rawUserPayload ? { rawUserPayload } : {}),
      ...(deviceId ? { deviceId } : {}),
      ...(oauthError ? { oauthError } : {}),
      ...(oauthErrorDescription ? { oauthErrorDescription } : {})
    };
  }

  const body = await ctx.readJsonBody<Record<string, unknown>>(req);
  const str = (key: string) =>
    typeof body[key] === 'string' && body[key].trim().length > 0
      ? body[key].trim()
      : undefined;
  const idToken = str('idToken') ?? str('id_token');
  const rawUserPayload =
    typeof body.user === 'string'
      ? body.user
      : body.user && typeof body.user === 'object'
        ? JSON.stringify(body.user)
        : undefined;
  const state = str('state');
  const redirectUri = str('redirectUri');
  const deviceId = str('deviceId');
  const oauthError = str('error');
  const oauthErrorDescription = str('error_description');
  return {
    code: typeof body.code === 'string' ? body.code.trim() : '',
    ...(state ? { state } : {}),
    ...(idToken ? { idToken } : {}),
    ...(redirectUri ? { redirectUri } : {}),
    ...(rawUserPayload ? { rawUserPayload } : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(oauthError ? { oauthError } : {}),
    ...(oauthErrorDescription ? { oauthErrorDescription } : {})
  };
}

export async function handleOAuthCallback(
  ctx: CloudRouteContext,
  rawProvider: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const provider = assertOAuthProvider(rawProvider);
  const method = (req.method ?? 'GET').toUpperCase();
  const acceptHeader = (req.headers.accept ?? '').toLowerCase();
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  const wantsHtml =
    method === 'GET'
      ? !acceptHeader.includes('application/json')
      : contentType.includes('application/x-www-form-urlencoded') &&
        acceptHeader.includes('text/html');

  const params = await parseCallbackRequest(ctx, method, url, contentType, req);

  if (params.oauthError) {
    const desc = params.oauthErrorDescription || params.oauthError;
    if (wantsHtml) {
      ctx.sendHtml(
        req,
        res,
        400,
        renderOAuthCallbackHtml({
          ok: false,
          title: 'Sign-In Cancelled or Denied',
          message: desc
        })
      );
      return;
    }
    throw new CloudHttpError(400, 'oauth_provider_error', desc);
  }

  const now = Date.now();
  let effectiveRedirectUri = params.redirectUri;

  if (params.state) {
    const consumed = ctx.store.consumeOAuthState(params.state, provider, now);
    if (!consumed) {
      if (wantsHtml) {
        ctx.sendHtml(
          req,
          res,
          400,
          renderOAuthCallbackHtml({
            ok: false,
            title: 'Invalid or Expired Sign-In Session',
            message: 'Please restart sign-in from the Fugue app.'
          })
        );
        return;
      }
      throw new CloudHttpError(
        400,
        'invalid_oauth_state',
        'OAuth state is invalid, expired, or already used'
      );
    }
    effectiveRedirectUri = effectiveRedirectUri ?? consumed.redirectUri;
  } else if (!params.idToken) {
    throw new CloudHttpError(
      400,
      'missing_oauth_state',
      'OAuth state is required when completing authorization code flow'
    );
  }

  const identity = await ctx.oauthVerifier.verifyOAuth({
    provider,
    code: params.code,
    ...(params.idToken ? { idToken: params.idToken } : {}),
    ...(effectiveRedirectUri ? { redirectUri: effectiveRedirectUri } : {}),
    ...(params.rawUserPayload ? { rawUserPayload: params.rawUserPayload } : {})
  });

  const user = ctx.store.findOrLinkOAuthUser({ ...identity, now });
  const { session } = ctx.issueSession(user, req, params.deviceId);

  if (wantsHtml) {
    ctx.sendHtml(
      req,
      res,
      200,
      renderOAuthCallbackHtml({
        ok: true,
        title: 'Sign-In Successful',
        message: 'You can close this browser window and return to Fugue.',
        provider,
        email: user.email
      })
    );
    return;
  }

  ctx.sendJson(req, res, 200, session);
}
