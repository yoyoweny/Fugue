import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CloudAuthSession,
  CloudDeltaPullResponse,
  CloudDeltaPushResponse,
  E2eeEncryptedEnvelope
} from '@fugue/protocol';
import {
  deflateWsPayload,
  encodeWebSocketFrame,
  FugueCloudServer,
  inflateWsPayload,
  type SqliteCloudStore
} from './index.js';
import { tryDecodeWebSocketFrame } from './ws/frame-codec.js';

function makeEnvelope(payloadText: string, deviceId: string, ts: number): E2eeEncryptedEnvelope {
  return {
    version: 1,
    kdfSaltBase64: 'c2FsdC1waGFzZTQtYmVuY2htYXJr',
    ivBase64: 'aXYtcGhhc2U0LWJlbmNobWFyaw==',
    ciphertextBase64: Buffer.from(payloadText, 'utf8').toString('base64'),
    authTagBase64: 'dGFnLXBoYXNlNC1iZW5jaG1hcms=',
    keyFingerprint: 'fp_phase4_v090',
    revision: 1,
    updatedAt: ts,
    updatedByDeviceId: deviceId
  };
}

function rawHttpRequest(params: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer;
}): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(params.url);
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: params.method ?? 'GET',
        headers: {
          ...(params.body ? { 'Content-Length': String(params.body.length) } : {}),
          ...(params.headers ?? {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks)
          });
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    if (params.body) {
      req.write(params.body);
    }
    req.end();
  });
}

interface RawWsFrameEvent {
  opcode: number;
  rsv1: boolean;
  wirePayloadLength: number;
  data: Buffer;
}

function connectRawWs(
  wsUrl: string,
  token: string,
  options: { offerDeflate?: boolean } = {}
): Promise<{
  responseHeaders: IncomingHttpHeaders;
  frames: RawWsFrameEvent[];
  waitForFrame: (pred: (f: RawWsFrameEvent) => boolean, ms?: number) => Promise<RawWsFrameEvent>;
  waitForClose: (ms?: number) => Promise<{ code: number; reason: string }>;
  sendRawFrame: (frame: Buffer) => void;
  sendJson: (value: unknown, compress?: boolean) => void;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const req = httpRequest({
      hostname: parsed.hostname,
      port: Number(parsed.port),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        Authorization: `Bearer ${token}`,
        ...(options.offerDeflate
          ? { 'Sec-WebSocket-Extensions': 'permessage-deflate; client_max_window_bits' }
          : {})
      }
    });

    req.on('upgrade', (res, socket: Duplex, head: Buffer) => {
      let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const frames: RawWsFrameEvent[] = [];
      const frameWaiters: Array<{
        pred: (f: RawWsFrameEvent) => boolean;
        resolve: (f: RawWsFrameEvent) => void;
      }> = [];
      let closeInfo: { code: number; reason: string } | null = null;
      const closeWaiters: Array<(c: { code: number; reason: string }) => void> = [];

      const notifyClose = (code: number, reason: string) => {
        if (closeInfo) return;
        closeInfo = { code, reason };
        while (closeWaiters.length > 0) {
          closeWaiters.shift()?.(closeInfo);
        }
      };

      const drain = () => {
        while (buffer.length >= 2) {
          const decoded = tryDecodeWebSocketFrame(buffer, {
            maxPayloadBytes: 16 * 1024 * 1024,
            requireClientMask: false,
            allowRsv1: true
          });
          if (decoded.status === 'incomplete') return;
          if (decoded.status === 'error') {
            socket.destroy();
            return;
          }
          buffer = buffer.subarray(decoded.frame.consumedBytes);
          const { opcode, rsv1, payload } = decoded.frame;
          if (opcode === 0x8) {
            const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
            const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
            notifyClose(code, reason);
            socket.end();
            return;
          }
          if (opcode === 0x1 || opcode === 0x2) {
            const data = rsv1 ? inflateWsPayload(payload, 16 * 1024 * 1024) : payload;
            const evt: RawWsFrameEvent = {
              opcode,
              rsv1,
              wirePayloadLength: payload.length,
              data
            };
            const idx = frameWaiters.findIndex((w) => w.pred(evt));
            if (idx >= 0) {
              frameWaiters.splice(idx, 1)[0]?.resolve(evt);
            } else {
              frames.push(evt);
            }
          }
        }
      };

      socket.on('data', (chunk: Buffer) => {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
        drain();
      });
      socket.on('close', () => notifyClose(1006, 'closed'));
      if (buffer.length > 0) queueMicrotask(drain);

      resolve({
        responseHeaders: res.headers,
        frames,
        waitForFrame: (pred, ms = 3000) => {
          const idx = frames.findIndex(pred);
          if (idx >= 0) return Promise.resolve(frames.splice(idx, 1)[0]!);
          return new Promise((resFrame, rejFrame) => {
            const timer = setTimeout(() => rejFrame(new Error('WS frame timeout')), ms);
            frameWaiters.push({
              pred,
              resolve: (f) => {
                clearTimeout(timer);
                resFrame(f);
              }
            });
          });
        },
        waitForClose: (ms = 3000) => {
          if (closeInfo) return Promise.resolve(closeInfo);
          return new Promise((resClose, rejClose) => {
            const timer = setTimeout(() => rejClose(new Error('WS close timeout')), ms);
            closeWaiters.push((info) => {
              clearTimeout(timer);
              resClose(info);
            });
          });
        },
        sendRawFrame: (frame: Buffer) => socket.write(frame),
        sendJson: (value: unknown, compress = false) => {
          const raw = Buffer.from(JSON.stringify(value), 'utf8');
          const deflated = compress ? deflateWsPayload(raw) : null;
          const payload = deflated ?? raw;
          socket.write(
            encodeWebSocketFrame(0x1, payload, {
              rsv1: Boolean(deflated),
              mask: true,
              maskKey: randomBytes(4)
            })
          );
        },
        close: () => {
          if (!socket.destroyed) socket.destroy();
        }
      });
    });

    req.on('error', reject);
    req.end();
  });
}

describe('Phase 4 Network & Storage Chassis Optimization', () => {
  const servers: FugueCloudServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.stop();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function bootServer(overrides: FugueCloudServer['config'] extends never ? never : Record<string, unknown> = {}) {
    let devOtp = '';
    const srv = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        allowDevCodeHint: true,
        jwtSigningKey: 'phase4-bench-secret-0123456789abcdef',
        ...overrides
      },
      onEmailDevCode: (m) => {
        devOtp = m.code;
      }
    });
    servers.push(srv);
    const info = await srv.start();

    await rawHttpRequest({
      url: `${info.baseUrl}/v1/auth/email/request-code`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(JSON.stringify({ email: 'bench@example.com' }), 'utf8')
    });
    const loginRes = await rawHttpRequest({
      url: `${info.baseUrl}/v1/auth/email/verify`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: Buffer.from(
        JSON.stringify({ email: 'bench@example.com', code: devOtp, deviceId: 'mac-bench' }),
        'utf8'
      )
    });
    const session = JSON.parse(loginRes.body.toString('utf8')) as CloudAuthSession;
    return { srv, baseUrl: info.baseUrl, session };
  }

  it('compresses >1KB HTTP sync responses by >=65% on 64KB+ payloads, decompresses gzip requests, exempts SSE & small JSON, and blocks gzip bombs with 413', async () => {
    const { baseUrl, session } = await bootServer({ maxJsonBodyBytes: 256 * 1024 });
    const authHeaders = {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json'
    };

    // Push simulated 64KB+ diff/conversation sync payload via compressed HTTP gzip request body
    const repeatedDiffChunk = [
      'diff --git a/src/sync/engine.ts b/src/sync/engine.ts',
      '+export function applyDeltaBatch(items: SyncItem[], cursor: number): number {',
      '+  return items.reduce((maxSeq, item) => Math.max(maxSeq, item.seq), cursor);',
      '+}'
    ]
      .join('\n')
      .repeat(18);
    const ts = Date.now();
    const events = Array.from({ length: 24 }, (_, idx) => ({
      eventId: `evt_bench_${idx}`,
      conversationId: 'conv_phase4_diff',
      eventType: 'message.assistant_result',
      calibratedTsMs: ts + idx,
      deviceId: 'mac-bench',
      envelope: makeEnvelope(`${repeatedDiffChunk}\n// segment-${idx}`, 'mac-bench', ts + idx)
    }));
    const rawPushBody = Buffer.from(
      JSON.stringify({ deviceId: 'mac-bench', clientSentAtMs: ts, events }),
      'utf8'
    );
    const gzipPushBody = gzipSync(rawPushBody);
    expect(gzipPushBody.length).toBeLessThan(rawPushBody.length * 0.4);

    const pushRes = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Encoding': 'gzip'
      },
      body: gzipPushBody
    });
    expect(pushRes.status).toBe(200);
    expect((JSON.parse(pushRes.body.toString('utf8')) as CloudDeltaPushResponse).ok).toBe(true);

    // Measure uncompressed vs gzipped GET /v1/delta/pull on >=64KB response
    const plainPull = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/pull?afterSeq=0&limit=200`,
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(plainPull.status).toBe(200);
    expect(plainPull.headers['content-encoding']).toBeUndefined();
    expect(String(plainPull.headers.vary ?? '').toLowerCase()).toContain('accept-encoding');
    expect(plainPull.body.length).toBeGreaterThanOrEqual(64 * 1024);

    const gzipPull = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/pull?afterSeq=0&limit=200`,
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        'Accept-Encoding': 'gzip, deflate'
      }
    });
    expect(gzipPull.status).toBe(200);
    expect(gzipPull.headers['content-encoding']).toBe('gzip');
    expect(String(gzipPull.headers.vary ?? '').toLowerCase()).toContain('accept-encoding');
    const decompressedPull = gunzipSync(gzipPull.body);
    const plainJson = JSON.parse(plainPull.body.toString('utf8')) as CloudDeltaPullResponse;
    const gzipJson = JSON.parse(decompressedPull.toString('utf8')) as CloudDeltaPullResponse;
    expect(gzipJson.latestSeq).toBe(plainJson.latestSeq);
    expect(gzipJson.hasMore).toBe(plainJson.hasMore);
    expect(gzipJson.items).toEqual(plainJson.items);
    expect(gzipJson.events).toEqual(plainJson.events);

    const pushReductionPct = (1 - gzipPushBody.length / rawPushBody.length) * 100;
    const reductionPct = (1 - gzipPull.body.length / plainPull.body.length) * 100;
    console.log(
      `[phase4-bench][http-gzip] reqRaw=${rawPushBody.length} reqGzip=${gzipPushBody.length} reqReduction=${pushReductionPct.toFixed(2)}% resRaw=${plainPull.body.length} resGzip=${gzipPull.body.length} resReduction=${reductionPct.toFixed(2)}%`
    );
    expect(reductionPct).toBeGreaterThanOrEqual(65);

    // Small JSON responses (<= 1KB) must NOT be gzipped
    const smallRes = await rawHttpRequest({
      url: `${baseUrl}/v1/time`,
      headers: { 'Accept-Encoding': 'gzip' }
    });
    expect(smallRes.status).toBe(200);
    expect(smallRes.headers['content-encoding']).toBeUndefined();

    // SSE real-time stream must remain unbuffered & non-gzipped even when Accept-Encoding: gzip is sent
    const sseCheck = await new Promise<{ status: number; headers: IncomingHttpHeaders; firstChunk: string }>(
      (resolve, reject) => {
        const parsed = new URL(`${baseUrl}/v1/relay/events`);
        const req = httpRequest(
          {
            hostname: parsed.hostname,
            port: Number(parsed.port),
            path: parsed.pathname,
            method: 'GET',
            headers: {
              Authorization: `Bearer ${session.accessToken}`,
              Accept: 'text/event-stream',
              'Accept-Encoding': 'gzip'
            }
          },
          (res) => {
            res.once('data', (chunk: Buffer) => {
              const firstChunk = chunk.toString('utf8');
              req.destroy();
              resolve({ status: res.statusCode ?? 0, headers: res.headers, firstChunk });
            });
          }
        );
        req.on('error', reject);
        req.end();
      }
    );
    expect(sseCheck.status).toBe(200);
    expect(sseCheck.headers['content-encoding']).toBeUndefined();
    expect(sseCheck.firstChunk).toContain(': connected');

    // Malformed gzip -> 400 invalid_gzip; unsupported encoding -> 415 unsupported_encoding
    const badGzip = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: { ...authHeaders, 'Content-Encoding': 'gzip' },
      body: Buffer.from('not-a-valid-gzip-stream', 'utf8')
    });
    expect(badGzip.status).toBe(400);
    expect((JSON.parse(badGzip.body.toString('utf8')) as { error: string }).error).toBe('invalid_gzip');

    const unsupportedEnc = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: { ...authHeaders, 'Content-Encoding': 'br' },
      body: Buffer.from('{}', 'utf8')
    });
    expect(unsupportedEnc.status).toBe(415);

    // Gzip bomb (~2KB compressed -> 1MB uncompressed > 256KB maxJsonBodyBytes) -> 413 payload_too_large
    const bombPlain = Buffer.alloc(1024 * 1024, 0x41);
    const bombCompressed = gzipSync(bombPlain);
    expect(bombCompressed.length).toBeLessThan(8192);
    const bombRes = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: { ...authHeaders, 'Content-Encoding': 'gzip' },
      body: bombCompressed
    });
    expect(bombRes.status).toBe(413);
    expect((JSON.parse(bombRes.body.toString('utf8')) as { error: string }).error).toBe('payload_too_large');
  });

  it('negotiates WS permessage-deflate with 1KB threshold, compresses large frames >=65%, preserves plain clients, and drops deflate bombs (1009)', async () => {
    const { baseUrl, session } = await bootServer({ maxWsPayloadBytes: 128 * 1024 });
    const wsUrl = baseUrl.replace(/^http:/, 'ws:') + '/v1/relay';

    const hostWs = await connectRawWs(wsUrl, session.accessToken, { offerDeflate: true });
    const phoneWs = await connectRawWs(wsUrl, session.accessToken, { offerDeflate: true });
    const plainWs = await connectRawWs(wsUrl, session.accessToken, { offerDeflate: false });

    expect(String(hostWs.responseHeaders['sec-websocket-extensions'] ?? '')).toContain('permessage-deflate');
    expect(plainWs.responseHeaders['sec-websocket-extensions']).toBeUndefined();

    hostWs.sendJson({
      type: 'relay.hello',
      deviceId: 'mac-ws',
      name: 'Mac WS',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    phoneWs.sendJson({
      type: 'relay.hello',
      deviceId: 'ios-ws',
      name: 'iOS WS',
      platform: 'ios',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });
    plainWs.sendJson({
      type: 'relay.hello',
      deviceId: 'win-plain',
      name: 'Plain Win',
      platform: 'windows',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });

    // Small presence frame (<= 1KB) must stay uncompressed (RSV1 = 0) even on permessage-deflate sockets
    const smallPresence = await phoneWs.waitForFrame((f) =>
      f.data.toString('utf8').includes('"type":"relay.presence"')
    );
    expect(smallPresence.rsv1).toBe(false);
    await plainWs.waitForFrame((f) => f.data.toString('utf8').includes('"type":"relay.presence"'));

    // Relay 64KB+ Diff frame from compressed client hostWs -> compressed phoneWs & plain plainWs
    const largeDiffPayload = '@@ -1,20 +1,20 @@\n+const synced = true;\n'.repeat(1650);
    const largeRpc = {
      type: 'relay.rpc_request',
      requestId: 'req-ws-deflate-1',
      sourceDeviceId: 'mac-ws',
      targetDeviceId: 'ios-ws',
      method: 'sync.diff.preview',
      encryptedPayload: makeEnvelope(largeDiffPayload, 'mac-ws', Date.now())
    };
    hostWs.sendJson(largeRpc, true);

    const relayedCompressed = await phoneWs.waitForFrame((f) =>
      f.data.toString('utf8').includes('"req-ws-deflate-1"')
    );
    expect(relayedCompressed.rsv1).toBe(true);
    expect(JSON.parse(relayedCompressed.data.toString('utf8'))).toEqual(largeRpc);
    const wsReductionPct = (1 - relayedCompressed.wirePayloadLength / relayedCompressed.data.length) * 100;
    console.log(
      `[phase4-bench][ws-deflate] rawBytes=${relayedCompressed.data.length} deflatedWireBytes=${relayedCompressed.wirePayloadLength} reduction=${wsReductionPct.toFixed(2)}%`
    );
    expect(wsReductionPct).toBeGreaterThanOrEqual(65);

    // Uncompressed client must receive RSV1=0 frames even for >1KB broadcasts
    hostWs.sendJson({ ...largeRpc, requestId: 'req-ws-plain-target', targetDeviceId: 'win-plain' }, true);
    const relayedPlain = await plainWs.waitForFrame((f) =>
      f.data.toString('utf8').includes('"req-ws-plain-target"')
    );
    expect(relayedPlain.rsv1).toBe(false);

    // Deflate bomb expanding past maxWsPayloadBytes (128KB) must close with 1009
    const bombSocket = await connectRawWs(wsUrl, session.accessToken, { offerDeflate: true });
    const bombRaw = Buffer.from(
      JSON.stringify({ type: 'relay.ping', ts: 1, pad: 'A'.repeat(512 * 1024) }),
      'utf8'
    );
    const deflatedBomb = deflateWsPayload(bombRaw)!;
    expect(deflatedBomb.length).toBeLessThan(8192);
    bombSocket.sendRawFrame(
      encodeWebSocketFrame(0x1, deflatedBomb, {
        rsv1: true,
        mask: true,
        maskKey: randomBytes(4)
      })
    );
    const closeEvt = await bombSocket.waitForClose();
    expect(closeEvt.code).toBe(1009);

    hostWs.close();
    phoneWs.close();
    plainWs.close();
  });

  it('compacts old delta events safely while preserving monotonic seq, deleted tombstones, pagination, and incremental auto_vacuum storage metrics', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fugue-cloud-phase4-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'cloud-phase4.sqlite');
    const { srv, baseUrl, session } = await bootServer({ dbPath });
    const store = srv.store as SqliteCloudStore;
    const headers = {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json'
    };

    const initialStats = store.getStorageStats();
    expect(initialStats.autoVacuumMode).toBe(2);
    expect(initialStats.storageBytes).toBeGreaterThan(0);

    // /healthz & /readyz expose numeric storageBytes with zero filesystem path leaks
    const healthRes = await rawHttpRequest({ url: `${baseUrl}/healthz` });
    const readyRes = await rawHttpRequest({ url: `${baseUrl}/readyz` });
    expect(healthRes.status).toBe(200);
    expect(readyRes.status).toBe(200);
    const healthBody = JSON.parse(healthRes.body.toString('utf8')) as { storageBytes?: number };
    const readyBody = JSON.parse(readyRes.body.toString('utf8')) as { storageBytes?: number };
    expect(typeof healthBody.storageBytes).toBe('number');
    expect(healthBody.storageBytes!).toBeGreaterThan(0);
    expect(typeof readyBody.storageBytes).toBe('number');
    expect(healthRes.body.toString('utf8')).not.toContain(dir);
    expect(readyRes.body.toString('utf8')).not.toContain(dir);

    const now = Date.now();
    const oldTs = now - 40 * 24 * 60 * 60 * 1000;
    const recentTs = now - 60 * 60 * 1000;
    const bodyPad = 'redundant historical delta payload '.repeat(40);

    // 1) Push 120 old events for conv_live, then newer LWW snapshots, then 10 recent events
    const oldLiveEvents = Array.from({ length: 120 }, (_, i) => ({
      eventId: `evt_old_${i}`,
      conversationId: 'conv_live',
      eventType: i % 2 === 0 ? ('message.user' as const) : ('message.assistant_result' as const),
      calibratedTsMs: oldTs + i,
      deviceId: 'mac-bench',
      envelope: makeEnvelope(`${bodyPad}-${i}`, 'mac-bench', oldTs + i)
    }));
    await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers,
      body: Buffer.from(JSON.stringify({ deviceId: 'mac-bench', clientSentAtMs: oldTs, events: oldLiveEvents }), 'utf8')
    });

    await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers,
      body: Buffer.from(
        JSON.stringify({
          deviceId: 'mac-bench',
          clientSentAtMs: recentTs,
          items: [
            {
              itemKind: 'conversation_meta',
              itemKey: 'conv_live',
              calibratedTsMs: recentTs,
              deviceId: 'mac-bench',
              envelope: makeEnvelope('live meta snapshot', 'mac-bench', recentTs)
            },
            {
              itemKind: 'conversation_state',
              itemKey: 'card:conv_live',
              calibratedTsMs: recentTs + 1,
              deviceId: 'mac-bench',
              envelope: makeEnvelope('live card snapshot', 'mac-bench', recentTs + 1)
            }
          ],
          events: Array.from({ length: 10 }, (_, i) => ({
            eventId: `evt_recent_${i}`,
            conversationId: 'conv_live',
            eventType: 'message.user',
            calibratedTsMs: recentTs + 10 + i,
            deviceId: 'mac-bench',
            envelope: makeEnvelope(`recent message ${i}`, 'mac-bench', recentTs + 10 + i)
          }))
        }),
        'utf8'
      )
    });

    // 2) Push 80 events for conv_deleted + conversation.deleted tombstone event & deleted meta tombstone
    const deletedEvents = Array.from({ length: 80 }, (_, i) => ({
      eventId: `evt_del_${i}`,
      conversationId: 'conv_deleted',
      eventType: 'message.user' as const,
      calibratedTsMs: recentTs + 100 + i,
      deviceId: 'mac-bench',
      envelope: makeEnvelope(`${bodyPad}-del-${i}`, 'mac-bench', recentTs + 100 + i)
    }));
    await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers,
      body: Buffer.from(JSON.stringify({ deviceId: 'mac-bench', clientSentAtMs: recentTs, events: deletedEvents }), 'utf8')
    });
    await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers,
      body: Buffer.from(
        JSON.stringify({
          deviceId: 'mac-bench',
          clientSentAtMs: now,
          items: [
            {
              itemKind: 'conversation_meta',
              itemKey: 'conv_deleted',
              calibratedTsMs: now,
              deviceId: 'mac-bench',
              deleted: true,
              envelope: makeEnvelope('tombstone', 'mac-bench', now)
            }
          ],
          events: [
            {
              eventId: 'evt_tombstone_conv_deleted',
              conversationId: 'conv_deleted',
              eventType: 'conversation.deleted',
              calibratedTsMs: now,
              deviceId: 'mac-bench',
              envelope: makeEnvelope('deleted tombstone', 'mac-bench', now)
            }
          ]
        }),
        'utf8'
      )
    });

    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const preStats = store.getStorageStats();
    const preFull = store.pullDelta(session.user.userId, { afterSeq: 0, limit: 500 });
    expect(preFull.events).toHaveLength(211);
    const preLatestSeq = preFull.latestSeq;

    // 3) Run compaction keeping recent 20 per conversation beyond 30d window
    const c1 = store.compactUserSyncEvents(session.user.userId, {
      now,
      retentionWindowMs: 30 * 24 * 60 * 60 * 1000,
      retainRecentPerConversation: 20,
      minEventsThreshold: 10,
      incrementalVacuumPages: 500
    });
    expect(c1.deletedByTombstone).toBe(80);
    expect(c1.deletedByRetention).toBe(110);
    expect(c1.deletedEvents).toBe(190);
    expect(c1.preservedTombstoneEvents).toBe(1);
    expect(c1.remainingEvents).toBe(21);
    expect(c1.latestSeq).toBe(preLatestSeq);
    expect(c1.vacuumed).toBe(true);

    // 2nd compaction run must be completely idempotent
    const c2 = store.compactUserSyncEvents(session.user.userId, {
      now,
      retentionWindowMs: 30 * 24 * 60 * 60 * 1000,
      retainRecentPerConversation: 20,
      minEventsThreshold: 10
    });
    expect(c2.deletedEvents).toBe(0);
    expect(c2.remainingEvents).toBe(21);
    expect(c2.latestSeq).toBe(preLatestSeq);

    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const postStats = store.getStorageStats();
    console.log(
      `[phase4-bench][compaction] preEvents=211 postEvents=${c1.remainingEvents} preStorageBytes=${preStats.storageBytes} postStorageBytes=${postStats.storageBytes} prePages=${preStats.pageCount} postPages=${postStats.pageCount}`
    );
    expect(postStats.pageCount).toBeLessThan(preStats.pageCount);
    expect(postStats.dbBytes).toBeLessThan(preStats.dbBytes);
    expect(postStats.storageBytes).toBeLessThan(preStats.storageBytes);

    // 4) Cold-sync pagination (limit=5) stays ordered, zero conv_deleted message resurrection, tombstones preserved
    let cursor = 0;
    const pulledEvents: CloudDeltaPullResponse['events'] = [];
    const pulledItems: CloudDeltaPullResponse['items'] = [];
    for (let page = 0; page < 20; page += 1) {
      const pageRes = await rawHttpRequest({
        url: `${baseUrl}/v1/delta/pull?afterSeq=${cursor}&limit=5`,
        headers: { Authorization: `Bearer ${session.accessToken}` }
      });
      expect(pageRes.status).toBe(200);
      const parsed = JSON.parse(pageRes.body.toString('utf8')) as CloudDeltaPullResponse;
      pulledItems.push(...parsed.items);
      pulledEvents.push(...parsed.events);
      if (!parsed.hasMore) {
        expect(parsed.latestSeq).toBe(preLatestSeq);
        break;
      }
      expect(parsed.latestSeq).toBeGreaterThan(cursor);
      cursor = parsed.latestSeq;
    }

    expect(pulledEvents).toHaveLength(21);
    expect(pulledEvents.some((e) => e.conversationId === 'conv_deleted' && e.eventType !== 'conversation.deleted')).toBe(false);
    expect(pulledEvents.some((e) => e.eventId === 'evt_tombstone_conv_deleted')).toBe(true);
    expect(pulledItems.find((i) => i.itemKey === 'conv_deleted')?.deleted).toBe(true);
    expect(pulledItems.find((i) => i.itemKey === 'card:conv_live')).toBeTruthy();

    // Monotonic cursor never regresses on new writes after compaction
    const afterCompactPush = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers,
      body: Buffer.from(
        JSON.stringify({
          deviceId: 'mac-bench',
          clientSentAtMs: now + 100,
          events: [
            {
              eventId: 'evt_post_compact',
              conversationId: 'conv_live',
              eventType: 'message.user',
              calibratedTsMs: now + 100,
              deviceId: 'mac-bench',
              envelope: makeEnvelope('post compact msg', 'mac-bench', now + 100)
            }
          ]
        }),
        'utf8'
      )
    });
    const ack = JSON.parse(afterCompactPush.body.toString('utf8')) as CloudDeltaPushResponse;
    expect(ack.latestSeq).toBe(preLatestSeq + 1);
  });
});
