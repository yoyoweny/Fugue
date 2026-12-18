import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createEventEnvelope,
  type CloudAuthSession,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import {
  encodeWebSocketFrame,
  FugueCloudServer,
  SqliteCloudStore,
  type CloudPushNotification,
  type CloudWireFrame,
  type PushDeliveryResult,
  type PushSender,
  type StoredPushToken
} from './index.js';

interface HttpJsonRes<T = unknown> {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: T;
}

function httpJson<T = unknown>(params: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rejectUnauthorized?: boolean;
}): Promise<HttpJsonRes<T>> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(params.url);
    const isHttps = parsed.protocol === 'https:';
    const payload = params.body !== undefined ? JSON.stringify(params.body) : undefined;
    const headers: Record<string, string> = {
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
      ...(params.headers ?? {})
    };
    const reqFn = isHttps ? httpsRequest : httpRequest;
    const req = reqFn(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: params.method ?? 'GET',
        headers,
        ...(isHttps ? { rejectUnauthorized: params.rejectUnauthorized ?? false } : {})
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: text ? (JSON.parse(text) as T) : ({} as T)
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function connectRawWs(params: {
  url: string;
  token: string;
  rejectUnauthorized?: boolean;
}): Promise<{
  socket: Duplex;
  frames: CloudWireFrame[];
  waitForFrame: (pred: (f: CloudWireFrame) => boolean, timeoutMs?: number) => Promise<CloudWireFrame>;
  waitForClose: (timeoutMs?: number) => Promise<number>;
  sendJson: (value: unknown) => void;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(params.url);
    const isWss = parsed.protocol === 'wss:';
    const reqFn = isWss ? httpsRequest : httpRequest;
    const req = reqFn({
      hostname: parsed.hostname,
      port: Number(parsed.port),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        Authorization: `Bearer ${params.token}`
      },
      ...(isWss ? { rejectUnauthorized: params.rejectUnauthorized ?? false } : {})
    });

    req.on('upgrade', (_res, socket, head) => {
      let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const frames: CloudWireFrame[] = [];
      const waiters: Array<{
        pred: (f: CloudWireFrame) => boolean;
        resolve: (f: CloudWireFrame) => void;
      }> = [];
      let closeCode = 0;
      const closeResolvers: Array<(code: number) => void> = [];

      const drain = () => {
        while (buffer.length >= 2) {
          const b0 = buffer[0] ?? 0;
          const b1 = buffer[1] ?? 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buffer.length < 4) return;
            len = buffer.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buffer.length < 10) return;
            len = Number(buffer.readBigUInt64BE(2));
            offset = 10;
          }
          const total = offset + (masked ? 4 : 0) + len;
          if (buffer.length < total) return;
          const payload = Buffer.from(buffer.subarray(offset + (masked ? 4 : 0), total));
          buffer = buffer.subarray(total);
          if (opcode === 0x8) {
            closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
            socket.end();
            while (closeResolvers.length > 0) closeResolvers.shift()?.(closeCode);
            return;
          }
          if (opcode === 0x1) {
            const frame = JSON.parse(payload.toString('utf8')) as CloudWireFrame;
            const idx = waiters.findIndex((w) => w.pred(frame));
            if (idx >= 0) {
              const [w] = waiters.splice(idx, 1);
              w?.resolve(frame);
            } else {
              frames.push(frame);
            }
          }
        }
      };

      socket.on('data', (chunk: Buffer) => {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
        drain();
      });
      socket.on('close', () => {
        while (closeResolvers.length > 0) closeResolvers.shift()?.(closeCode || 1006);
      });
      if (buffer.length > 0) queueMicrotask(drain);

      resolve({
        socket,
        frames,
        waitForFrame: (pred, timeoutMs = 4000) => {
          const hitIdx = frames.findIndex(pred);
          if (hitIdx >= 0) {
            return Promise.resolve(frames.splice(hitIdx, 1)[0]!);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS frame timeout')), timeoutMs);
            waiters.push({
              pred,
              resolve: (f) => {
                clearTimeout(timer);
                res(f);
              }
            });
          });
        },
        waitForClose: (timeoutMs = 4000) => {
          if (closeCode !== 0 || socket.destroyed) return Promise.resolve(closeCode || 1006);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS close timeout')), timeoutMs);
            closeResolvers.push((code) => {
              clearTimeout(timer);
              res(code);
            });
          });
        },
        sendJson: (value: unknown) => {
          const buf = Buffer.from(JSON.stringify(value), 'utf8');
          socket.write(encodeWebSocketFrame(0x1, buf, { mask: true, maskKey: randomBytes(4) }));
        },
        close: () => {
          if (!socket.destroyed) socket.end();
        }
      });
    });

    req.on('response', (res) => {
      res.resume();
      reject(new Error(`WS upgrade failed: HTTP ${res.statusCode ?? 0}`));
    });
    req.on('error', reject);
    req.end();
  });
}

function makeDummyEnvelope(deviceId: string, rev = 1): E2eeEncryptedEnvelope {
  return {
    version: 1,
    kdfSaltBase64: randomBytes(16).toString('base64'),
    ivBase64: randomBytes(12).toString('base64'),
    ciphertextBase64: randomBytes(24).toString('base64'),
    authTagBase64: randomBytes(16).toString('base64'),
    keyFingerprint: 'fp_test_v1',
    revision: rev,
    updatedAt: Date.now(),
    updatedByDeviceId: deviceId
  };
}

describe('FugueCloudServer Phase 5A runtime hardening', () => {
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

  it('honors reverse-proxy headers (Forwarded / X-Forwarded-*), HSTS, multi-origin CORS, and /readyz', async () => {
    let lastOtp = '';
    const server = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        corsOrigin: 'https://desktop.fugue.example, https://mobile.fugue.example',
        jwtSigningKey: 'hardening-test-key-01'
      },
      onEmailDevCode: (m) => {
        lastOtp = m.code;
      }
    });
    servers.push(server);
    const info = await server.start();

    const codeRes = await httpJson({
      url: `${info.baseUrl}/v1/auth/email/request-code`,
      method: 'POST',
      body: { email: 'proxy@example.com' }
    });
    expect(codeRes.status).toBe(200);

    const verifyRes = await httpJson<CloudAuthSession>({
      url: `${info.baseUrl}/v1/auth/email/verify`,
      method: 'POST',
      headers: {
        Origin: 'https://desktop.fugue.example',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'edge.fugue.example',
        'X-Forwarded-Port': '443',
        'X-Request-Id': 'req-trace-123'
      },
      body: { email: 'proxy@example.com', code: lastOtp, deviceId: 'dev_proxy_1' }
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.serverUrl).toBe('https://edge.fugue.example');
    expect(verifyRes.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(verifyRes.headers['access-control-allow-origin']).toBe('https://desktop.fugue.example');
    expect(verifyRes.headers.vary).toBe('Origin');
    expect(verifyRes.headers['x-request-id']).toBe('req-trace-123');

    const forwardedRefresh = await httpJson<CloudAuthSession>({
      url: `${info.baseUrl}/v1/auth/refresh`,
      method: 'POST',
      headers: { Forwarded: 'proto=https;host=rfc7239.fugue.example' },
      body: { refreshToken: verifyRes.body.refreshToken }
    });
    expect(forwardedRefresh.status).toBe(200);
    expect(forwardedRefresh.body.serverUrl).toBe('https://rfc7239.fugue.example');

    const readyRes = await httpJson<{ ok: boolean; db: string; relay: { activeUsers: number } }>({
      url: `${info.baseUrl}/readyz`
    });
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.ok).toBe(true);
    expect(readyRes.body.db).toBe('ok');
  });

  it('boots native TLS (https + wss) end-to-end when certPem and keyPem are provided', async () => {
    const certDir = mkdtempSync(join(tmpdir(), 'fugue-cloud-tls-'));
    tempDirs.push(certDir);
    const keyPath = join(certDir, 'tls.key');
    const certPath = join(certDir, 'tls.crt');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-keyout', keyPath, '-out', certPath, '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'
    ], { stdio: 'ignore' });

    let lastOtp = '';
    const server = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        jwtSigningKey: 'hardening-tls-key-02',
        tls: {
          certPem: readFileSync(certPath, 'utf8'),
          keyPem: readFileSync(keyPath, 'utf8')
        }
      },
      onEmailDevCode: (m) => {
        lastOtp = m.code;
      }
    });
    servers.push(server);
    const info = await server.start();
    expect(info.baseUrl.startsWith('https://')).toBe(true);

    const health = await httpJson<{ ok: boolean }>({
      url: `${info.baseUrl}/healthz`,
      rejectUnauthorized: false
    });
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
    expect(health.headers['strict-transport-security']).toContain('max-age=31536000');

    await httpJson({
      url: `${info.baseUrl}/v1/auth/email/request-code`,
      method: 'POST',
      body: { email: 'tls@example.com' }
    });
    const login = await httpJson<CloudAuthSession>({
      url: `${info.baseUrl}/v1/auth/email/verify`,
      method: 'POST',
      body: { email: 'tls@example.com', code: lastOtp, deviceId: 'dev_tls_1' }
    });
    expect(login.status).toBe(200);
    expect(login.body.serverUrl.startsWith('https://')).toBe(true);

    const wsUrl = info.baseUrl.replace(/^https:/, 'wss:') + '/v1/relay';
    const ws = await connectRawWs({ url: wsUrl, token: login.body.accessToken });
    ws.sendJson({
      type: 'relay.hello',
      deviceId: 'dev_tls_1',
      name: 'TLS Host',
      platform: 'linux',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    const presence = await ws.waitForFrame((f) => f.type === 'relay.presence');
    expect(presence.type).toBe('relay.presence');
    ws.close();
  });

  it('sanitizes unexpected 500 internal errors in production mode', async () => {
    const store = new SqliteCloudStore(':memory:');
    const faultyStore = new Proxy(store, {
      get(target, prop) {
        if (prop === 'pullSyncEnvelopes') {
          return () => {
            throw new Error('SQLITE_INTERNAL secret table details');
          };
        }
        const val = Reflect.get(target, prop);
        return typeof val === 'function' ? val.bind(target) : val;
      }
    });

    const server = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'production',
        jwtSigningKey: 'hardening-prod-key-03'
      },
      store: faultyStore
    });
    servers.push(server);
    const info = await server.start();

    const user = store.createUserWithEmail({
      email: 'prod@example.com',
      displayName: 'Prod',
      now: Date.now()
    });
    store.upsertEmailOtp({
      email: 'prod@example.com',
      codeHash: 'deadbeef',
      expiresAt: Date.now() - 1000,
      attempts: 0,
      windowStartedAt: Date.now() - 25 * 60 * 60 * 1000,
      sendCountInWindow: 1,
      updatedAt: Date.now() - 25 * 60 * 60 * 1000
    });
    expect(store.pruneExpired(Date.now())).toBeGreaterThanOrEqual(1);

    const { signAccessToken } = await import('./jwt-tokens.js');
    const access = signAccessToken(
      { sub: user.userId, email: user.email },
      'hardening-prod-key-03',
      60
    );

    const errRes = await httpJson<{ error: string; message: string }>({
      url: `${info.baseUrl}/v1/sync/pull`,
      headers: { Authorization: `Bearer ${access.token}` }
    });
    expect(errRes.status).toBe(500);
    expect(errRes.body.error).toBe('internal_error');
    expect(errRes.body.message).toBe('Internal server error');
    expect(errRes.body.message).not.toContain('SQLITE_INTERNAL');
    store.close();
  });

  it('evicts stale silent WS sockets on heartbeat timeout and falls back to offline push + WS/SSE catchup', async () => {
    const pushDeliveries: Array<{ target: StoredPushToken; notification: CloudPushNotification }> = [];
    const mockPush: PushSender = {
      async send(target, notification): Promise<PushDeliveryResult> {
        pushDeliveries.push({ target, notification });
        return { ok: true, provider: target.pushProvider, deviceId: target.deviceId, statusCode: 200 };
      }
    };

    let lastOtp = '';
    const server = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        jwtSigningKey: 'hardening-relay-key-04',
        wsHeartbeatIntervalMs: 40
      },
      heartbeatTimeoutMs: 110,
      pushSender: mockPush,
      onEmailDevCode: (m) => {
        lastOtp = m.code;
      }
    });
    servers.push(server);
    const info = await server.start();

    await httpJson({
      url: `${info.baseUrl}/v1/auth/email/request-code`,
      method: 'POST',
      body: { email: 'relay@example.com' }
    });
    const session = (
      await httpJson<CloudAuthSession>({
        url: `${info.baseUrl}/v1/auth/email/verify`,
        method: 'POST',
        body: { email: 'relay@example.com', code: lastOtp, deviceId: 'host_1' }
      })
    ).body;

    const regRes = await httpJson({
      url: `${info.baseUrl}/v1/push/register`,
      method: 'POST',
      headers: { Authorization: `Bearer ${session.accessToken}` },
      body: {
        deviceId: 'mobile_silent',
        platform: 'ios',
        pushProvider: 'apns',
        token: 'apns_tok_1'
      }
    });
    expect(regRes.status).toBe(200);

    const wsBase = info.baseUrl.replace(/^http:/, 'ws:') + '/v1/relay';
    const hostWs = await connectRawWs({ url: wsBase, token: session.accessToken });
    const mobileWs = await connectRawWs({ url: wsBase, token: session.accessToken });

    hostWs.sendJson({
      type: 'relay.hello',
      deviceId: 'host_1',
      name: 'Desktop Host',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    mobileWs.sendJson({
      type: 'relay.hello',
      deviceId: 'mobile_silent',
      name: 'Silent Phone',
      platform: 'ios',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });
    await hostWs.waitForFrame((f) => f.type === 'relay.presence');

    // Keep host alive with relay.ping while mobile stays completely silent past heartbeatTimeoutMs.
    const keepAlive = setInterval(() => {
      hostWs.sendJson({ type: 'relay.ping', ts: Date.now() });
    }, 30);
    const closedCode = await mobileWs.waitForClose(3000);
    clearInterval(keepAlive);
    expect(closedCode).toBe(4009);

    // Host emits run.finished -> mobile was evicted as offline so push triggers immediately!
    const ev = createEventEnvelope({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      seq: 1,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: {
          inputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 5
        }
      }
    });
    hostWs.sendJson({ type: 'relay.event', sourceDeviceId: 'host_1', envelope: ev });
    await new Promise((r) => setTimeout(r, 80));
    expect(pushDeliveries.length).toBe(1);
    expect(pushDeliveries[0]?.target.deviceId).toBe('mobile_silent');

    // Push 2 delta items -> verify SSE catchup (Last-Event-ID: 1) AND live seq 3 -> AND WS ?afterSeq=1 catchup.
    await httpJson({
      url: `${info.baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: { Authorization: `Bearer ${session.accessToken}` },
      body: {
        deviceId: 'host_1',
        clientSentAtMs: Date.now(),
        items: [
          {
            itemKind: 'preference',
            itemKey: 'theme',
            calibratedTsMs: 1000,
            deviceId: 'host_1',
            envelope: makeDummyEnvelope('host_1')
          },
          {
            itemKind: 'preference',
            itemKey: 'locale',
            calibratedTsMs: 2000,
            deviceId: 'host_1',
            envelope: makeDummyEnvelope('host_1')
          }
        ]
      }
    });

    const sseOutput = await new Promise<string>((resolve, reject) => {
      const parsed = new URL(`${info.baseUrl}/v1/relay/events`);
      const req = httpRequest(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port),
          path: parsed.pathname,
          method: 'GET',
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            'Last-Event-ID': '1'
          }
        },
        (res) => {
          let buf = '';
          let triggeredLivePush = false;
          const timer = setTimeout(() => {
            res.destroy();
            reject(new Error('SSE stream timeout'));
          }, 4000);
          res.on('error', () => {
            clearTimeout(timer);
          });
          res.on('data', async (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            if (!triggeredLivePush && buf.includes('"itemKey":"locale"')) {
              triggeredLivePush = true;
              await httpJson({
                url: `${info.baseUrl}/v1/delta/push`,
                method: 'POST',
                headers: { Authorization: `Bearer ${session.accessToken}` },
                body: {
                  deviceId: 'host_1',
                  clientSentAtMs: Date.now(),
                  items: [
                    {
                      itemKind: 'preference',
                      itemKey: 'live_k',
                      calibratedTsMs: 3000,
                      deviceId: 'host_1',
                      envelope: makeDummyEnvelope('host_1')
                    }
                  ]
                }
              });
            }
            if (buf.includes('"itemKey":"live_k"') && buf.includes(': heartbeat')) {
              clearTimeout(timer);
              res.destroy();
              resolve(buf);
            }
          });
        }
      );
      req.on('error', reject);
      req.end();
    });

    expect(sseOutput).toContain(': connected');
    expect(sseOutput).toContain('event: sync.delta');
    expect(sseOutput).toContain('"itemKey":"locale"');
    expect(sseOutput).toContain('"itemKey":"live_k"');
    expect(sseOutput).not.toContain('"itemKey":"theme"');

    // Reconnecting WS with ?afterSeq=1 should replay seq 2 & 3 on hello
    const catchupWs = await connectRawWs({
      url: `${wsBase}?afterSeq=1`,
      token: session.accessToken
    });
    catchupWs.sendJson({
      type: 'relay.hello',
      deviceId: 'tablet_2',
      name: 'Tablet Catchup',
      platform: 'android',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });
    const deltaFrame = await catchupWs.waitForFrame((f) => f.type === 'sync.delta');
    if (deltaFrame.type !== 'sync.delta') throw new Error('Expected sync.delta');
    expect(deltaFrame.items?.map((i) => i.itemKey)).toEqual(['locale', 'live_k']);

    catchupWs.close();
    hostWs.close();
    await new Promise((r) => setTimeout(r, 50));
    const finalReady = await httpJson<{ relay: { sseSubscribers: number } }>({
      url: `${info.baseUrl}/readyz`
    });
    expect(finalReady.body.relay.sseSubscribers).toBe(0);
  });
});
