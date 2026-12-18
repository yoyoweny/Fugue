import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudSyncDomain, CloudSyncPushRequest } from '@fugue/protocol';
import { CloudHttpError } from '../types.js';
import type { CloudRouteContext } from './context.js';
import {
  parseDeltaPushRequest,
  parseQueryInt,
  SYNC_DOMAIN_SET,
  validateEnvelope
} from './validators.js';

export function handleSyncPull(
  ctx: CloudRouteContext,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse
): void {
  const user = ctx.authenticateRequest(req);
  const domainsRaw = url.searchParams.get('domains');
  let domains: CloudSyncDomain[] | undefined;
  if (domainsRaw && domainsRaw.trim().length > 0) {
    domains = [];
    for (const part of domainsRaw.split(',')) {
      const trimmed = part.trim();
      if (!SYNC_DOMAIN_SET.has(trimmed)) {
        throw new CloudHttpError(
          400,
          'invalid_sync_domain',
          `Invalid sync domain: ${trimmed}`
        );
      }
      domains.push(trimmed as CloudSyncDomain);
    }
  }
  ctx.sendJson(req, res, 200, ctx.store.pullSyncEnvelopes(user.userId, domains));
}

export async function handleSyncPush(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  conflictStatusCode: number
): Promise<void> {
  const user = ctx.authenticateRequest(req);
  const body = await ctx.readJsonBody<Partial<CloudSyncPushRequest>>(req);
  if (typeof body.domain !== 'string' || !SYNC_DOMAIN_SET.has(body.domain)) {
    throw new CloudHttpError(400, 'invalid_sync_domain', 'Invalid or missing sync domain');
  }
  if (
    body.expectedRevision !== undefined &&
    (typeof body.expectedRevision !== 'number' ||
      !Number.isInteger(body.expectedRevision) ||
      body.expectedRevision < 0)
  ) {
    throw new CloudHttpError(
      400,
      'invalid_expected_revision',
      'expectedRevision must be a non-negative integer'
    );
  }
  const envelope = validateEnvelope(body.envelope);
  const result = ctx.store.pushSyncEnvelope(
    user.userId,
    {
      domain: body.domain as CloudSyncDomain,
      ...(body.expectedRevision !== undefined
        ? { expectedRevision: body.expectedRevision }
        : {}),
      envelope
    },
    Date.now()
  );

  if (!result.ok) {
    ctx.sendJson(req, res, conflictStatusCode, {
      ok: false,
      domain: result.domain,
      revision: result.revision,
      ...(result.conflictEnvelope ? { conflictEnvelope: result.conflictEnvelope } : {})
    });
    return;
  }

  if (result.storedEnvelope) {
    ctx.relayHub.broadcastSyncUpdated(user.userId, {
      type: 'sync.updated',
      domain: result.domain,
      revision: result.revision,
      updatedAt: result.storedEnvelope.updatedAt,
      updatedByDeviceId: result.storedEnvelope.updatedByDeviceId
    });
  }

  ctx.sendJson(req, res, 200, {
    ok: true,
    domain: result.domain,
    revision: result.revision
  });
}

export async function handleDeltaPush(
  ctx: CloudRouteContext,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const user = ctx.authenticateRequest(req);
  const body = await ctx.readJsonBody<Record<string, unknown>>(req);
  const request = parseDeltaPushRequest(body);

  const serverTimeMs = Date.now();
  const { response, appliedItems, newEvents } = ctx.store.pushDelta(
    user.userId,
    request,
    serverTimeMs
  );

  if (appliedItems.length > 0 || newEvents.length > 0) {
    ctx.relayHub.broadcastSyncDelta(user.userId, {
      type: 'sync.delta',
      serverTimeMs: response.serverTimeMs,
      latestSeq: response.latestSeq,
      sourceDeviceId: request.deviceId,
      ...(appliedItems.length > 0 ? { items: appliedItems } : {}),
      ...(newEvents.length > 0 ? { events: newEvents } : {})
    });
  }

  ctx.sendJson(req, res, 200, response);
}

export function handleDeltaPull(
  ctx: CloudRouteContext,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse
): void {
  const user = ctx.authenticateRequest(req);
  const afterSeq = parseQueryInt(url.searchParams.get('afterSeq'), 0, {
    min: 0,
    code: 'invalid_after_seq',
    message: 'afterSeq must be a non-negative integer'
  });
  const limit = Math.min(
    1000,
    parseQueryInt(url.searchParams.get('limit'), 200, {
      min: 1,
      code: 'invalid_limit',
      message: 'limit must be a positive integer'
    })
  );

  const result = ctx.store.pullDelta(user.userId, {
    afterSeq,
    limit,
    serverTimeMs: Date.now()
  });
  ctx.sendJson(req, res, 200, result);
}
