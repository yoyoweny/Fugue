import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect as tcpConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import type { CloudAuthSession, E2eeEncryptedEnvelope } from '@fugue/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChunkedByteBuffer,
  CLOUD_SCHEMA_MIGRATIONS,
  CloudSchemaVersionError,
  DEFAULT_SSE_MAX_CHUNK_BYTES,
  DEFAULT_SSE_MAX_PENDING_BYTES,
  DEFAULT_WS_CLOSE_FORCE_DESTROY_MS,
  encodeWebSocketFrame,
  FugueCloudServer,
  getPendingWriteBytes,
  LATEST_CLOUD_SCHEMA_VERSION,
  loadCloudConfigFromEnv,
  MAX_WS_FRAGMENT_CHUNKS,
  NativeWebSocket,
  RelaySseManager,
  runCloudSchemaMigrations,
  SqliteCloudStore
} from './index.js';
import { readHttpBodyWithCompression } from './http-compression.js';
import { tryDecodeWebSocketFrame } from './ws/frame-codec.js';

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
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    if (params.body) req.write(params.body);
    req.end();
  });
}

function attemptWsUpgrade(params: {
  wsUrl: string;
  bearerToken?: string;
  queryToken?: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; closeCode?: number; sendJson: (obj: unknown) => void; waitForClose: (ms?: number) => Promise<number>; close: () => void }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(params.wsUrl);
    if (params.queryToken) {
      parsed.searchParams.set('token', params.queryToken);
    }
    const req = httpRequest({
      hostname: parsed.hostname,
      port: Number(parsed.port),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'),
        'Sec-WebSocket-Version': '13',
        ...(params.bearerToken ? { Authorization: `Bearer ${params.bearerToken}` } : {}),
        ...(params.headers ?? {})
      }
    });

    req.on('upgrade', (_res, socket, head) => {
      let rxBuf = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      let closedCode: number | undefined;
      const waiters: Array<(code: number) => void> = [];
      const resolveClose = (code: number) => {
        if (closedCode !== undefined) return;
        closedCode = code;
        while (waiters.length > 0) waiters.shift()?.(code);
      };
      const drain = () => {
        while (rxBuf.length >= 2) {
          const decoded = tryDecodeWebSocketFrame(rxBuf, { maxPayloadBytes: 1024 * 1024, requireClientMask: false });
          if (decoded.status !== 'frame') break;
          rxBuf = rxBuf.subarray(decoded.frame.consumedBytes);
          if (decoded.frame.opcode === 0x8) {
            const p = decoded.frame.payload;
            resolveClose(p.length >= 2 ? p.readUInt16BE(0) : 1005);
            return;
          }
        }
      };
      socket.on('data', (chunk: Buffer) => {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        drain();
      });
      drain();
      socket.on('close', () => resolveClose(closedCode ?? 1006));
      socket.on('error', () => resolveClose(1006));
      resolve({
        status: 101,
        sendJson: (obj: unknown) => {
          const payload = Buffer.from(JSON.stringify(obj), 'utf8');
          socket.write(encodeWebSocketFrame(0x1, payload, { mask: true }));
        },
        waitForClose: (ms = 2000) => {
          if (closedCode !== undefined) return Promise.resolve(closedCode);
          return new Promise((resClose, rejClose) => {
            const t = setTimeout(() => rejClose(new Error('WS close timeout')), ms);
            waiters.push((code) => { clearTimeout(t); resClose(code); });
          });
        },
        close: () => { if (!socket.destroyed) socket.destroy(); }
      });
    });

    req.on('response', (res) => {
      res.resume();
      resolve({
        status: res.statusCode ?? 0,
        sendJson: () => {},
        waitForClose: () => Promise.resolve(1006),
        close: () => {}
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function makeEnvelope(payloadText: string, deviceId: string, ts: number): E2eeEncryptedEnvelope {
  return {
    version: 1,
    kdfSaltBase64: 'c2FsdC1waGFzZTE=',
    ivBase64: 'aXYtcGhhc2Ux',
    ciphertextBase64: Buffer.from(payloadText, 'utf8').toString('base64'),
    authTagBase64: 'dGFnLXBoYXNlMQ==',
    keyFingerprint: 'fp_phase1',
    revision: 1,
    updatedAt: ts,
    updatedByDeviceId: deviceId
  };
}

describe('Phase 1 stability fixes (QA-P0-03, QA-P1-02, QA-P2-04)', () => {
  const servers: FugueCloudServer[] = [];
  const tempDirs: string[] = [];
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (cleanups.length > 0) cleanups.pop()?.();
    while (servers.length > 0) await servers.pop()?.stop();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function bootAuthServer(overrides: Record<string, unknown> = {}, email = 'p1@example.com') {
    let devOtp = '';
    const srv = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        allowDevCodeHint: true,
        jwtSigningKey: 'phase1-stability-secret-0123456789',
        ...overrides
      },
      onEmailDevCode: (m) => { devOtp = m.code; }
    });
    servers.push(srv);
    const { baseUrl } = await srv.start();

    const loginEmail = async (targetEmail: string, deviceId = 'dev_seed'): Promise<CloudAuthSession> => {
      await rawHttpRequest({
        url: `${baseUrl}/v1/auth/email/request-code`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from(JSON.stringify({ email: targetEmail }), 'utf8')
      });
      const verify = await rawHttpRequest({
        url: `${baseUrl}/v1/auth/email/verify`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: Buffer.from(JSON.stringify({ email: targetEmail, code: devOtp, deviceId }), 'utf8')
      });
      return JSON.parse(verify.body.toString('utf8')) as CloudAuthSession;
    };
    const session = await loginEmail(email);
    return { srv, baseUrl, wsUrl: `${baseUrl.replace('http://', 'ws://')}/v1/relay`, session, loginEmail };
  }

  it('QA-P0-03: preserves 4 MiB default and returns structured 413 PAYLOAD_TOO_LARGE + maxBytes on /v1/delta/push', async () => {
    expect(loadCloudConfigFromEnv({}).maxJsonBodyBytes).toBe(4 * 1024 * 1024);

    const maxBytes = 8 * 1024;
    const { baseUrl, session } = await bootAuthServer({ maxJsonBodyBytes: maxBytes });
    const now = Date.now();
    const oversizedPayload = Buffer.from(
      JSON.stringify({
        deviceId: 'dev_seed',
        clientSentAtMs: now,
        items: [{ itemKind: 'preference', itemKey: 'big', calibratedTsMs: now, deviceId: 'dev_seed', envelope: makeEnvelope('a'.repeat(10 * 1024), 'dev_seed', now) }]
      }),
      'utf8'
    );

    const plain413 = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: { Authorization: `Bearer ${session.accessToken}`, 'Content-Type': 'application/json' },
      body: oversizedPayload
    });
    expect(plain413.status).toBe(413);
    expect(plain413.headers.connection).toBe('close');
    expect(JSON.parse(plain413.body.toString('utf8'))).toMatchObject({
      error: 'payload_too_large',
      code: 'PAYLOAD_TOO_LARGE',
      maxBytes
    });

    const gzOversized = gzipSync(oversizedPayload);
    const gz413 = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip'
      },
      body: gzOversized
    });
    expect(gz413.status).toBe(413);
    expect(JSON.parse(gz413.body.toString('utf8'))).toMatchObject({
      error: 'payload_too_large',
      code: 'PAYLOAD_TOO_LARGE',
      maxBytes
    });

    const okBatch = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/push`,
      method: 'POST',
      headers: { Authorization: `Bearer ${session.accessToken}`, 'Content-Type': 'application/json' },
      body: Buffer.from(
        JSON.stringify({
          deviceId: 'dev_seed',
          clientSentAtMs: now,
          items: [{ itemKind: 'preference', itemKey: 'small', calibratedTsMs: now, deviceId: 'dev_seed', envelope: makeEnvelope('ok', 'dev_seed', now) }]
        }),
        'utf8'
      )
    });
    expect(okBatch.status).toBe(200);
  });

  it('QA-P1-02 (WS auth + Pre-Hello caps): enforces per-IP, per-user, global limits, timeout, and supports Bearer + ?token=', async () => {
    const { srv, wsUrl, session } = await bootAuthServer({
      trustProxy: true,
      maxDevicesPerUser: 4,
      wsMaxPreHelloPerIp: 4,
      wsMaxPreHelloGlobal: 6,
      wsPreHelloTimeoutMs: 120
    });

    // Supports Authorization: Bearer header AND legacy ?token= query param
    const wsBearer = await attemptWsUpgrade({ wsUrl, bearerToken: session.accessToken });
    const wsQuery = await attemptWsUpgrade({ wsUrl, queryToken: session.accessToken });
    expect(wsBearer.status).toBe(101);
    expect(wsQuery.status).toBe(101);
    wsBearer.sendJson({ type: 'relay.hello', deviceId: 'd_bearer', name: 'Bearer', platform: 'macos', isHostNode: true, activeRunCount: 0, engines: [] });
    wsQuery.sendJson({ type: 'relay.hello', deviceId: 'd_query', name: 'Query', platform: 'ios', isHostNode: false, activeRunCount: 0, engines: [] });
    await new Promise((r) => setTimeout(r, 40));

    // Pre-Hello timeout closes silent AND relay.ping sockets with 4008 while keeping hello'd sockets alive
    const silentWs = await attemptWsUpgrade({ wsUrl, bearerToken: session.accessToken });
    const pingOnlyWs = await attemptWsUpgrade({ wsUrl, bearerToken: session.accessToken });
    expect(silentWs.status).toBe(101);
    expect(pingOnlyWs.status).toBe(101);
    const pingTimer = setInterval(() => pingOnlyWs.sendJson({ type: 'relay.ping', ts: Date.now() }), 35);
    cleanups.push(() => clearInterval(pingTimer));
    const [silentClose, pingClose] = await Promise.all([silentWs.waitForClose(1000), pingOnlyWs.waitForClose(1000)]);
    clearInterval(pingTimer);
    expect(silentClose).toBe(4008);
    expect(pingClose).toBe(4008);
    await new Promise((r) => setTimeout(r, 30));
    expect(srv.relayHub.getStats().connectedDevices).toBe(2);
    expect(srv.relayHub.getStats().pendingPreHello).toBe(0);
    wsBearer.close();
    wsQuery.close();

    // Create a second user on same server for multi-user shared per-IP / global limit verification
    const srv2Boot = await bootAuthServer({
      trustProxy: true,
      maxDevicesPerUser: 4,
      wsMaxPreHelloPerIp: 3,
      wsMaxPreHelloGlobal: 5,
      wsPreHelloTimeoutMs: 5000
    }, 'u1@example.com');
    const session2 = await srv2Boot.loginEmail('u2@example.com', 'd2');

    // 20 concurrent Pre-Hello flood against maxDevicesPerUser=4 / wsMaxPreHelloPerIp=4
    const { srv: floodSrv, wsUrl: floodWsUrl, session: floodSession } = await bootAuthServer({
      trustProxy: true,
      maxDevicesPerUser: 4,
      wsMaxPreHelloPerIp: 4,
      wsMaxPreHelloGlobal: 10,
      wsPreHelloTimeoutMs: 5000
    }, 'flood@example.com');
    const floodAttempt = await Promise.all(
      Array.from({ length: 20 }, () => attemptWsUpgrade({ wsUrl: floodWsUrl, bearerToken: floodSession.accessToken }))
    );
    for (const c of floodAttempt) cleanups.push(c.close);
    expect(floodAttempt.filter((r) => r.status === 101)).toHaveLength(4);
    expect(floodAttempt.filter((r) => r.status === 429)).toHaveLength(16);
    expect(floodSrv.relayHub.getStats().pendingPreHello).toBe(4);

    // Multi-user per-IP limit (3 across u1 + u2) & global limit (5) via X-Forwarded-For
    const ipAttemptsUser1 = await Promise.all(
      Array.from({ length: 2 }, () => attemptWsUpgrade({ wsUrl: srv2Boot.wsUrl, bearerToken: srv2Boot.session.accessToken, headers: { 'X-Forwarded-For': '198.51.100.10' } }))
    );
    for (const c of ipAttemptsUser1) cleanups.push(c.close);
    expect(ipAttemptsUser1.filter((r) => r.status === 101)).toHaveLength(2);

    const ipAttemptsUser2 = [
      await attemptWsUpgrade({ wsUrl: srv2Boot.wsUrl, bearerToken: session2.accessToken, headers: { 'X-Forwarded-For': '198.51.100.10' } }),
      await attemptWsUpgrade({ wsUrl: srv2Boot.wsUrl, bearerToken: session2.accessToken, headers: { 'X-Forwarded-For': '198.51.100.10' } })
    ];
    for (const c of ipAttemptsUser2) cleanups.push(c.close);
    expect(ipAttemptsUser2.map((r) => r.status)).toEqual([101, 429]);

    // Different X-Forwarded-For IP allowed up to global cap 5 (2 more succeed, 3rd blocked with 429)
    const ip2Results = await Promise.all(
      Array.from({ length: 3 }, () => attemptWsUpgrade({ wsUrl: srv2Boot.wsUrl, bearerToken: session2.accessToken, headers: { 'X-Forwarded-For': '203.0.113.77' } }))
    );
    for (const c of ip2Results) cleanups.push(c.close);
    expect(ip2Results.filter((r) => r.status === 101)).toHaveLength(2);
    expect(ip2Results.filter((r) => r.status === 429)).toHaveLength(1);
    expect(srv2Boot.srv.relayHub.getStats().pendingPreHello).toBe(5);
  });

  it('QA-P1-02 (WS O(N) chunked buffer): parses 512 KiB 500+ chunk frame and rejects oversized headers immediately', async () => {
    const buf = new ChunkedByteBuffer();
    for (let i = 0; i < 80; i += 1) buf.push(Buffer.from([i & 0xff]));
    expect(buf.peek(5)).toEqual(Buffer.from([0, 1, 2, 3, 4]));
    for (let i = 0; i < 70; i += 1) expect(buf.consume(1)).toEqual(Buffer.from([i & 0xff]));
    expect(buf.consume(10)).toEqual(Buffer.from([70, 71, 72, 73, 74, 75, 76, 77, 78, 79]));
    expect(buf.length).toBe(0);

    const stream = new PassThrough();
    const ws = new NativeWebSocket(stream, { maxPayloadBytes: 1024 * 1024, requireClientMask: true });
    const received: string[] = [];
    ws.onMessage((data) => { if (typeof data === 'string') received.push(data); });

    const largeText = 'Z'.repeat(512 * 1024);
    const frame = encodeWebSocketFrame(0x1, Buffer.from(largeText, 'utf8'), { mask: true });
    // Feed header 1 byte at a time, then ~1 KiB chunks without concatenating on the socket side
    const chunkSizes = [1, 1, 2, 4, 6];
    let offset = 0;
    for (const sz of chunkSizes) {
      stream.write(frame.subarray(offset, offset + sz));
      offset += sz;
    }
    while (offset < frame.length) {
      const next = Math.min(offset + 1024, frame.length);
      stream.write(frame.subarray(offset, next));
      offset = next;
    }

    // Coalesce 2 frames inside one push
    const f1 = encodeWebSocketFrame(0x1, Buffer.from('one', 'utf8'), { mask: true });
    const f2 = encodeWebSocketFrame(0x1, Buffer.from('two', 'utf8'), { mask: true });
    stream.write(Buffer.concat([f1, f2]));

    await new Promise((r) => setTimeout(r, 25));
    expect(received).toEqual([largeText, 'one', 'two']);
    ws.close();

    // Oversized frame header closes immediately with 1009 before body arrives
    const limitStream = new PassThrough();
    const limitWs = new NativeWebSocket(limitStream, { maxPayloadBytes: 1024, requireClientMask: true });
    const closedCodes: number[] = [];
    limitWs.onClose((code) => closedCodes.push(code));
    const headerOnly = Buffer.allocUnsafe(10);
    headerOnly[0] = 0x81;
    headerOnly[1] = 0x80 | 127;
    headerOnly.writeBigUInt64BE(BigInt(2048), 2);
    limitStream.write(headerOnly);
    await new Promise((r) => setTimeout(r, 20));
    expect(closedCodes).toContain(1009);
  });

  it('QA-P1-02 (SSE backpressure): pauses replayCatchup on write()=false, resumes on drain, and aborts cleanly on close', async () => {
    const store = new SqliteCloudStore(':memory:');
    cleanups.push(() => store.close());
    const user = store.createUserWithEmail({ email: 'sse@example.com', displayName: 'SSE', now: 1000 });
    const items = Array.from({ length: 650 }, (_, idx) => ({
      itemKind: 'preference' as const,
      itemKey: `k_${idx}`,
      calibratedTsMs: 1000 + idx,
      deviceId: 'd1',
      envelope: makeEnvelope(`v_${idx}`, 'd1', 1000 + idx)
    }));
    store.pushDelta(user.userId, { deviceId: 'd1', clientSentAtMs: 2000, items: items.slice(0, 350) }, 2000);
    store.pushDelta(user.userId, { deviceId: 'd1', clientSentAtMs: 3000, items: items.slice(350) }, 3000);

    const makeMockReqRes = (triggerBackpressureOnDelta: boolean) => {
      const req = new EventEmitter() as EventEmitter & IncomingMessage;
      (req as unknown as { setTimeout: (ms: number) => unknown }).setTimeout = () => req;

      const written: string[] = [];
      const res = new EventEmitter() as EventEmitter & ServerResponse;
      Object.assign(res, {
        statusCode: 0,
        destroyed: false,
        writableEnded: false,
        writableNeedDrain: false,
        setTimeout: () => res,
        setHeader: () => res,
        end: () => { (res as { writableEnded: boolean }).writableEnded = true; return res; },
        write: (chunk: string) => {
          written.push(chunk);
          if (triggerBackpressureOnDelta && chunk.includes('event: sync.delta') && written.filter((c) => c.includes('event: sync.delta')).length === 1) {
            (res as { writableNeedDrain: boolean }).writableNeedDrain = true;
            return false;
          }
          return true;
        }
      });
      return { req, res, written };
    };

    const manager = new RelaySseManager();
    const pullSpy = vi.spyOn(store, 'pullDelta');
    const first = makeMockReqRes(true);
    manager.subscribe({ userId: user.userId, afterSeq: 0, req: first.req, res: first.res, store });
    await new Promise((r) => setTimeout(r, 25));

    // Paused after page 1 due to backpressure; page 2 has NOT been pulled yet
    expect(pullSpy).toHaveBeenCalledTimes(1);
    expect(first.written.filter((c) => c.includes('event: sync.delta'))).toHaveLength(1);

    (first.res as { writableNeedDrain: boolean }).writableNeedDrain = false;
    first.res.emit('drain');
    await new Promise((r) => setTimeout(r, 25));
    expect(pullSpy).toHaveBeenCalledTimes(2);
    expect(first.written.filter((c) => c.includes('event: sync.delta'))).toHaveLength(2);
    first.req.emit('close');

    // Close cancellation test: close mid-backpressure stops page 2 from ever executing
    pullSpy.mockClear();
    const second = makeMockReqRes(true);
    manager.subscribe({ userId: user.userId, afterSeq: 0, req: second.req, res: second.res, store });
    await new Promise((r) => setTimeout(r, 25));
    expect(pullSpy).toHaveBeenCalledTimes(1);
    (second.res as { destroyed: boolean }).destroyed = true;
    second.req.emit('close');
    await new Promise((r) => setTimeout(r, 25));
    expect(pullSpy).toHaveBeenCalledTimes(1);
    expect(manager.totalSubscribers).toBe(0);
    expect(second.res.listenerCount('drain')).toBe(0);
  });

  it('QA-P2-04: enforces SQLite PRAGMA user_version gate and atomic rollback on failed migrations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fugue-sqlite-mig-'));
    tempDirs.push(dir);

    const memStore = new SqliteCloudStore(':memory:');
    expect(memStore.getSchemaVersion()).toBe(LATEST_CLOUD_SCHEMA_VERSION);
    memStore.close();

    // Legacy user_version=0 DB preserves pre-existing rows while migrating to v1
    const legacyDbPath = join(dir, 'legacy.sqlite');
    const legacyRaw = new DatabaseSync(legacyDbPath);
    legacyRaw.exec(`
      CREATE TABLE users (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        avatar_url TEXT,
        password_hash TEXT,
        providers_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO users VALUES ('usr_legacy', 'legacy@example.com', 'Legacy', NULL, NULL, '["email"]', 1000);
      PRAGMA user_version = 0;
    `);
    legacyRaw.close();
    const migratedStore = new SqliteCloudStore(legacyDbPath);
    expect(migratedStore.getSchemaVersion()).toBe(1);
    expect(migratedStore.getUserById('usr_legacy')?.email).toBe('legacy@example.com');
    migratedStore.close();

    // Future user_version > supported fails fast cleanly
    const futureDbPath = join(dir, 'future.sqlite');
    const futureRaw = new DatabaseSync(futureDbPath);
    futureRaw.exec('PRAGMA user_version = 99;');
    futureRaw.close();
    expect(() => new SqliteCloudStore(futureDbPath)).toThrow(CloudSchemaVersionError);

    // Transactional rollback on failed v3 migration leaves v2 intact and rolls back partial DDL
    const atomicDb = new DatabaseSync(':memory:');
    cleanups.push(() => atomicDb.close());
    const v2Res = runCloudSchemaMigrations(atomicDb, [
      ...CLOUD_SCHEMA_MIGRATIONS,
      { version: 2, name: 'v2_test_table', up: (db) => { db.exec('CREATE TABLE test_v2 (id TEXT PRIMARY KEY);'); } }
    ]);
    expect(v2Res).toEqual({ previousVersion: 0, currentVersion: 2, appliedVersions: [1, 2] });

    expect(() =>
      runCloudSchemaMigrations(atomicDb, [
        ...CLOUD_SCHEMA_MIGRATIONS,
        { version: 2, name: 'v2_test_table', up: () => {} },
        {
          version: 3,
          name: 'v3_failing_partial',
          up: (db) => {
            db.exec('CREATE TABLE test_v3_partial (id TEXT PRIMARY KEY);');
            throw new Error('simulated migration failure');
          }
        }
      ])
    ).toThrow('simulated migration failure');

    const uvRow = atomicDb.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(uvRow.user_version).toBe(2);
    const v3Table = atomicDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='test_v3_partial'").get();
    expect(v3Table).toBeUndefined();

    // P2-2: Constructor closes opened SQLite handle when rejecting incompatible user_version
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');
    expect(() => new SqliteCloudStore(futureDbPath)).toThrow(CloudSchemaVersionError);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    closeSpy.mockRestore();
  });

  it('Audit P1-2: evicts slow SSE consumers above maxPendingBytes and prevents broadcast/catchup out-of-order writes', async () => {
    expect(DEFAULT_SSE_MAX_PENDING_BYTES).toBe(2 * 1024 * 1024);

    // 1. Slow subscriber hard pending-byte eviction
    const slowStore = new SqliteCloudStore(':memory:');
    cleanups.push(() => slowStore.close());
    const slowUser = slowStore.createUserWithEmail({ email: 'slow-sse@example.com', displayName: 'Slow', now: 1000 });
    const slowMgr = new RelaySseManager({ maxPendingBytes: 1024 });
    const slowReq = new EventEmitter() as EventEmitter & IncomingMessage;
    (slowReq as unknown as { setTimeout: (ms: number) => unknown }).setTimeout = () => slowReq;
    const slowRes = new EventEmitter() as EventEmitter & ServerResponse;
    const destroyMock = vi.fn(() => { (slowRes as { destroyed: boolean }).destroyed = true; });
    Object.assign(slowRes, {
      statusCode: 0,
      destroyed: false,
      writableEnded: false,
      writableNeedDrain: false,
      writableLength: 0,
      setTimeout: () => slowRes,
      setHeader: () => slowRes,
      end: () => { (slowRes as { writableEnded: boolean }).writableEnded = true; return slowRes; },
      destroy: destroyMock,
      write: (chunk: string) => {
        (slowRes as { writableLength: number }).writableLength += Buffer.byteLength(chunk, 'utf8');
        (slowRes as { writableNeedDrain: boolean }).writableNeedDrain = true;
        return false;
      }
    });
    slowMgr.subscribe({ userId: slowUser.userId, req: slowReq, res: slowRes, store: slowStore });
    expect(slowMgr.totalSubscribers).toBe(1);
    slowMgr.broadcast(slowUser.userId, 'relay.event', { data: 'X'.repeat(1100) });
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(slowMgr.totalSubscribers).toBe(0);
    expect(slowRes.writableLength).toBeLessThan(1024);

    // 2. Strict catchup vs broadcast ordering while paused on drain
    const ordStore = new SqliteCloudStore(':memory:');
    cleanups.push(() => ordStore.close());
    const ordUser = ordStore.createUserWithEmail({ email: 'order-sse@example.com', displayName: 'Order', now: 1000 });
    const items = Array.from({ length: 650 }, (_, idx) => ({
      itemKind: 'preference' as const,
      itemKey: `ord_${idx}`,
      calibratedTsMs: 1000 + idx,
      deviceId: 'd1',
      envelope: makeEnvelope(`v_${idx}`, 'd1', 1000 + idx)
    }));
    ordStore.pushDelta(ordUser.userId, { deviceId: 'd1', clientSentAtMs: 2000, items: items.slice(0, 350) }, 2000);
    ordStore.pushDelta(ordUser.userId, { deviceId: 'd1', clientSentAtMs: 3000, items: items.slice(350) }, 3000);

    const ordReq = new EventEmitter() as EventEmitter & IncomingMessage;
    (ordReq as unknown as { setTimeout: (ms: number) => unknown }).setTimeout = () => ordReq;
    const ordWritten: string[] = [];
    const ordRes = new EventEmitter() as EventEmitter & ServerResponse;
    Object.assign(ordRes, {
      statusCode: 0,
      destroyed: false,
      writableEnded: false,
      writableNeedDrain: false,
      writableLength: 0,
      setTimeout: () => ordRes,
      setHeader: () => ordRes,
      end: () => { (ordRes as { writableEnded: boolean }).writableEnded = true; return ordRes; },
      write: (chunk: string) => {
        ordWritten.push(chunk);
        if (chunk.includes('event: sync.delta') && ordWritten.filter((c) => c.includes('event: sync.delta')).length === 1) {
          (ordRes as { writableNeedDrain: boolean }).writableNeedDrain = true;
          return false;
        }
        return true;
      }
    });

    const ordMgr = new RelaySseManager();
    ordMgr.subscribe({ userId: ordUser.userId, afterSeq: 0, req: ordReq, res: ordRes, store: ordStore });
    await new Promise((r) => setTimeout(r, 25));

    // Push seq 651 while replayCatchup is paused on backpressure; broadcast must NOT jump ahead of page 2
    const pushedMid = ordStore.pushDelta(ordUser.userId, {
      deviceId: 'd1',
      clientSentAtMs: 4000,
      items: [{ itemKind: 'preference', itemKey: 'live_during_pause', calibratedTsMs: 4000, deviceId: 'd1', envelope: makeEnvelope('mid', 'd1', 4000) }]
    }, 4000);
    ordMgr.broadcast(ordUser.userId, 'sync.delta', {
      type: 'sync.delta',
      latestSeq: pushedMid.response.latestSeq,
      items: pushedMid.appliedItems
    }, { eventId: pushedMid.response.latestSeq });

    expect(ordWritten.some((c) => c.includes('live_during_pause'))).toBe(false);

    (ordRes as { writableNeedDrain: boolean }).writableNeedDrain = false;
    ordRes.emit('drain');
    await new Promise((r) => setTimeout(r, 30));

    const deltaChunks = ordWritten.filter((c) => c.includes('event: sync.delta'));
    expect(deltaChunks).toHaveLength(2);
    expect(deltaChunks[0]).toContain('ord_0');
    expect(deltaChunks[0]).not.toContain('live_during_pause');
    expect(deltaChunks[1]).toContain('ord_500');
    expect(deltaChunks[1]).toContain('live_during_pause');
    expect(deltaChunks[1]!.indexOf('ord_649')).toBeLessThan(deltaChunks[1]!.indexOf('live_during_pause'));

    // Now caught up, subsequent live broadcast delivers immediately
    ordMgr.broadcast(ordUser.userId, 'sync.delta', { marker: 'live_after_catchup' }, { eventId: 999 });
    expect(ordWritten[ordWritten.length - 1]).toContain('live_after_catchup');
    ordReq.emit('close');
  });

  it('Audit P1-3: ignores spoofed X-Real-IP unless opted in, reads right-to-left XFF hops, and disables trustProxy on native TLS', async () => {
    expect(loadCloudConfigFromEnv({}).trustedProxyHops).toBe(1);
    expect(loadCloudConfigFromEnv({}).trustProxy).toBe(true);
    expect(loadCloudConfigFromEnv({ CLOUD_TRUSTED_PROXY_HOPS: '2', CLOUD_TRUSTED_IP_HEADER: 'X-Real-IP' })).toMatchObject({
      trustedProxyHops: 2,
      trustedIpHeader: 'x-real-ip'
    });
    expect(loadCloudConfigFromEnv({ CLOUD_TLS_CERT: 'c', CLOUD_TLS_KEY: 'k' }).trustProxy).toBe(false);
    expect(loadCloudConfigFromEnv({ CLOUD_TLS_CERT: 'c', CLOUD_TLS_KEY: 'k', CLOUD_TRUST_PROXY: 'true' }).trustProxy).toBe(true);

    // Native TLS FugueCloudServer defaults trustProxy = false unless explicitly overridden
    const certDir = mkdtempSync(join(tmpdir(), 'fugue-r2-tls-'));
    tempDirs.push(certDir);
    const tlsKey = join(certDir, 'tls.key');
    const tlsCert = join(certDir, 'tls.crt');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-keyout', tlsKey, '-out', tlsCert, '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'
    ], { stdio: 'ignore' });
    const tlsSrv = new FugueCloudServer({
      config: { dbPath: ':memory:', tls: { certPem: readFileSync(tlsCert, 'utf8'), keyPem: readFileSync(tlsKey, 'utf8') } }
    });
    servers.push(tlsSrv);
    expect(tlsSrv.config.trustProxy).toBe(false);

    // 1. Default Caddy-safe config ignores spoofed leftmost XFF AND spoofed X-Real-IP
    const { wsUrl: hop1Ws, session: hop1Session } = await bootAuthServer({
      trustProxy: true,
      trustedProxyHops: 1,
      wsMaxPreHelloPerIp: 3,
      maxDevicesPerUser: 20,
      wsPreHelloTimeoutMs: 5000
    }, 'xff1@example.com');

    const spoofLeftAttempts = [];
    for (let i = 0; i < 5; i += 1) {
      const attempt = await attemptWsUpgrade({
        wsUrl: hop1Ws,
        bearerToken: hop1Session.accessToken,
        headers: {
          'X-Real-IP': `10.9.0.${i + 1}`,
          'X-Forwarded-For': `10.0.0.${i + 1}, 198.51.100.42`
        }
      });
      cleanups.push(attempt.close);
      spoofLeftAttempts.push(attempt.status);
    }
    expect(spoofLeftAttempts).toEqual([101, 101, 101, 429, 429]);

    // 2. Explicit opt-in trustedIpHeader honors overwritten proxy header
    const { wsUrl: explicitHdrWs, session: explicitHdrSession } = await bootAuthServer({
      trustProxy: true,
      trustedIpHeader: 'x-real-ip',
      wsMaxPreHelloPerIp: 3,
      maxDevicesPerUser: 20,
      wsPreHelloTimeoutMs: 5000
    }, 'xffhdr@example.com');
    const explicitHdrAttempts = [];
    for (let i = 0; i < 4; i += 1) {
      const attempt = await attemptWsUpgrade({
        wsUrl: explicitHdrWs,
        bearerToken: explicitHdrSession.accessToken,
        headers: {
          'X-Real-IP': '203.0.113.9',
          'X-Forwarded-For': `10.1.0.${i + 1}, 192.0.2.${i + 10}`
        }
      });
      cleanups.push(attempt.close);
      explicitHdrAttempts.push(attempt.status);
    }
    expect(explicitHdrAttempts).toEqual([101, 101, 101, 429]);

    // 3. Multi-hop proxy (trustedProxyHops = 2) reads 2nd-from-right real client IP
    const { wsUrl: hop2Ws, session: hop2Session } = await bootAuthServer({
      trustProxy: true,
      trustedProxyHops: 2,
      wsMaxPreHelloPerIp: 3,
      maxDevicesPerUser: 10,
      wsPreHelloTimeoutMs: 5000
    }, 'xff2@example.com');
    const hop2Attempts = [];
    for (let i = 0; i < 4; i += 1) {
      const attempt = await attemptWsUpgrade({
        wsUrl: hop2Ws,
        bearerToken: hop2Session.accessToken,
        headers: { 'X-Forwarded-For': `10.2.0.${i + 1}, 198.51.100.88, 172.16.0.5` }
      });
      cleanups.push(attempt.close);
      hop2Attempts.push(attempt.status);
    }
    expect(hop2Attempts).toEqual([101, 101, 101, 429]);
  });

  it('Audit P2-1: closes WebSocket with 1009 when empty continuation fragments exceed MAX_WS_FRAGMENT_CHUNKS', async () => {
    expect(MAX_WS_FRAGMENT_CHUNKS).toBe(4096);

    const stream = new PassThrough();
    const ws = new NativeWebSocket(stream, { maxPayloadBytes: 1024 * 1024, requireClientMask: true });
    const closedCodes: number[] = [];
    ws.onClose((code) => closedCodes.push(code));

    stream.write(encodeWebSocketFrame(0x1, Buffer.alloc(0), { fin: false, mask: true }));
    const emptyCont = encodeWebSocketFrame(0x0, Buffer.alloc(0), { fin: false, mask: true });
    const batch = Buffer.concat(Array.from({ length: 128 }, () => emptyCont));
    for (let sent = 0; sent < MAX_WS_FRAGMENT_CHUNKS; sent += 128) {
      stream.write(batch);
    }

    await new Promise((r) => setTimeout(r, 30));
    expect(closedCodes).toContain(1009);
  });

  it('Audit R2 P1-2: chunks >2 MiB 500-item catchup into <=512 KiB seq frames and downgrades 3 MiB live sync.delta to seq-only', async () => {
    expect(DEFAULT_SSE_MAX_CHUNK_BYTES).toBe(512 * 1024);

    const store = new SqliteCloudStore(':memory:');
    cleanups.push(() => store.close());
    const user = store.createUserWithEmail({ email: 'r2-sse@example.com', displayName: 'HealthySSE', now: 1000 });

    // Seed 500 items averaging ~5.2 KB (~2.6 MiB total > 2 MiB maxPendingBytes)
    const cipher5k = 'K'.repeat(5_100);
    const items500 = Array.from({ length: 500 }, (_, i) => ({
      itemKind: 'preference' as const,
      itemKey: `bulk_${i}`,
      calibratedTsMs: 1000 + i,
      deviceId: 'd1',
      envelope: makeEnvelope(cipher5k, 'd1', 1000 + i)
    }));
    store.pushDelta(user.userId, { deviceId: 'd1', clientSentAtMs: 2000, items: items500.slice(0, 250) }, 2000);
    store.pushDelta(user.userId, { deviceId: 'd1', clientSentAtMs: 3000, items: items500.slice(250) }, 3000);

    const makeHealthyReqRes = () => {
      const req = new EventEmitter() as EventEmitter & IncomingMessage;
      (req as unknown as { setTimeout: (ms: number) => unknown }).setTimeout = () => req;
      const written: string[] = [];
      const destroyMock = vi.fn(() => { (res as { destroyed: boolean }).destroyed = true; });
      const res = new EventEmitter() as EventEmitter & ServerResponse;
      Object.assign(res, {
        statusCode: 0,
        destroyed: false,
        writableEnded: false,
        writableNeedDrain: false,
        writableLength: 0,
        setTimeout: () => res,
        setHeader: () => res,
        destroy: destroyMock,
        end: () => { (res as { writableEnded: boolean }).writableEnded = true; return res; },
        write: (chunk: string) => { written.push(chunk); return true; }
      });
      return { req, res, written, destroyMock };
    };

    const mgr = new RelaySseManager();
    const healthy1 = makeHealthyReqRes();
    mgr.subscribe({ userId: user.userId, afterSeq: 0, req: healthy1.req, res: healthy1.res, store });
    await new Promise((r) => setTimeout(r, 60));

    expect(healthy1.destroyMock).not.toHaveBeenCalled();
    expect(mgr.totalSubscribers).toBe(1);

    const catchupChunks = healthy1.written.filter((c) => c.includes('event: sync.delta'));
    expect(catchupChunks.length).toBeGreaterThanOrEqual(5);

    let totalItemsReceived = 0;
    let prevId = 0;
    for (const chunk of catchupChunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(DEFAULT_SSE_MAX_CHUNK_BYTES);
      const idMatch = /^id: (\d+)$/m.exec(chunk);
      const dataMatch = /^data: (.+)$/m.exec(chunk);
      expect(idMatch).not.toBeNull();
      expect(dataMatch).not.toBeNull();
      const idNum = Number(idMatch![1]);
      expect(idNum).toBeGreaterThan(prevId);
      prevId = idNum;
      const parsed = JSON.parse(dataMatch![1]!) as { latestSeq: number; items?: unknown[] };
      expect(parsed.latestSeq).toBe(idNum);
      totalItemsReceived += parsed.items?.length ?? 0;
    }
    expect(prevId).toBe(500);
    expect(totalItemsReceived).toBe(500);

    // Broadcast a 3 MiB live sync.delta: must downgrade to seq-only notification instead of destroying healthy client
    const hugeItems3M = Array.from({ length: 600 }, (_, i) => ({
      itemKind: 'preference',
      itemKey: `live_${i}`,
      seq: 600 + i,
      calibratedTsMs: 4000,
      deviceId: 'd2',
      envelope: makeEnvelope('M'.repeat(5_200), 'd2', 4000)
    }));
    mgr.broadcast(user.userId, 'sync.delta', {
      type: 'sync.delta',
      serverTimeMs: 9000,
      latestSeq: 1200,
      sourceDeviceId: 'd2',
      items: hugeItems3M
    }, { eventId: 1200 });

    expect(healthy1.destroyMock).not.toHaveBeenCalled();
    expect(mgr.totalSubscribers).toBe(1);
    const liveNotify = healthy1.written[healthy1.written.length - 1]!;
    expect(Buffer.byteLength(liveNotify, 'utf8')).toBeLessThan(512);
    expect(liveNotify).toContain('id: 1200');
    expect(JSON.parse(/^data: (.+)$/m.exec(liveNotify)![1]!)).toEqual({
      type: 'sync.delta',
      serverTimeMs: 9000,
      latestSeq: 1200,
      sourceDeviceId: 'd2'
    });
    healthy1.req.emit('close');

    // Single >512 KiB record in catchup falls back to seq-only without livelock
    store.pushDelta(user.userId, {
      deviceId: 'd1',
      clientSentAtMs: 5000,
      items: [{ itemKind: 'preference', itemKey: 'giant_single', calibratedTsMs: 5000, deviceId: 'd1', envelope: makeEnvelope('G'.repeat(600_000), 'd1', 5000) }]
    }, 5000);
    const healthy2 = makeHealthyReqRes();
    mgr.subscribe({ userId: user.userId, afterSeq: 500, req: healthy2.req, res: healthy2.res, store });
    await new Promise((r) => setTimeout(r, 40));
    expect(healthy2.destroyMock).not.toHaveBeenCalled();
    const giantNotify = healthy2.written.find((c) => c.includes('event: sync.delta'))!;
    expect(giantNotify).toContain('id: 501');
    expect(JSON.parse(/^data: (.+)$/m.exec(giantNotify)![1]!)).toMatchObject({
      type: 'sync.delta',
      latestSeq: 501,
      sourceDeviceId: 'cloud-catchup'
    });
    expect(giantNotify).not.toContain('giant_single');
    healthy2.req.emit('close');
  });

  it('Audit R2 P2: rejects oversized continuation header with 1009 before body and force-destroys half-open closed sockets', async () => {
    const stream = new PassThrough();
    const ws = new NativeWebSocket(stream, { maxPayloadBytes: 1024, requireClientMask: true });
    const closedCodes: number[] = [];
    ws.onClose((code) => closedCodes.push(code));

    stream.write(encodeWebSocketFrame(0x1, Buffer.alloc(600, 0x41), { fin: false, mask: true }));
    await new Promise((r) => setTimeout(r, 15));

    // Only write 6-byte masked header declaring payloadLen=600 (600 + 600 > 1024), zero body bytes
    const headerOnly = Buffer.from([0x00, 0x80 | 126, 0x02, 0x58, 0x12, 0x34, 0x56, 0x78]);
    stream.write(headerOnly);
    await new Promise((r) => setTimeout(r, 20));
    expect(closedCodes).toContain(1009);

    // Half-open close grace period force-destroys stuck socket when FIN never arrives
    const stuckSocket = new PassThrough();
    stuckSocket.end = (() => stuckSocket) as unknown as typeof stuckSocket.end;
    const origDestroy = stuckSocket.destroy.bind(stuckSocket);
    const destroySpy = vi.fn(() => origDestroy());
    stuckSocket.destroy = destroySpy as unknown as typeof stuckSocket.destroy;
    const halfOpenWs = new NativeWebSocket(stuckSocket, { maxPayloadBytes: 1024, requireClientMask: true });
    halfOpenWs.close(4008, 'Relay hello timeout', { forceDestroyGraceMs: 40 });
    expect(destroySpy).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 80));
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  it('Audit R3 P0-1, P1-1, P2: returns 400 without crashing on GET //a:b, avoids double-counting real ServerResponse pending bytes, and defaults WS close grace to 1s', async () => {
    // R3 P0-1: Malformed URL (//a:b) over raw TCP HTTP and WS Upgrade returns 400 without crashing process
    const { baseUrl } = await bootAuthServer();
    const parsed = new URL(baseUrl);
    const sendRawTcp = (payload: string): Promise<string> =>
      new Promise((resolve, reject) => {
        const sock = tcpConnect(Number(parsed.port), parsed.hostname, () => sock.write(payload));
        let rawResp = '';
        sock.on('data', (chunk: Buffer) => { rawResp += chunk.toString('utf8'); });
        sock.on('end', () => resolve(rawResp));
        sock.on('close', () => resolve(rawResp));
        sock.on('error', reject);
      });

    const malformedHttp = await sendRawTcp(
      'GET //a:b HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'
    );
    expect(malformedHttp.startsWith('HTTP/1.1 400')).toBe(true);
    expect(malformedHttp).toContain('"error":"bad_request"');

    const malformedWs = await sendRawTcp(
      'GET //a:b HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==\r\nSec-WebSocket-Version: 13\r\n\r\n'
    );
    expect(malformedWs.startsWith('HTTP/1.1 400 Bad Request')).toBe(true);

    const aliveHealth = await rawHttpRequest({ url: `${baseUrl}/healthz` });
    expect(aliveHealth.status).toBe(200);

    // R3 P1-1: Real Node ServerResponse + socket backpressure does NOT double-count writableLength
    let observedResPending = 0;
    let observedSockPending = 0;
    let observedComputed = 0;
    let resolveBackpressure!: () => void;
    const backpressureMeasured = new Promise<void>((resolve) => { resolveBackpressure = resolve; });
    const rawServer = createHttpServer((_req, res) => {
      res.statusCode = 200;
      const chunk = Buffer.alloc(65_536, 0x41);
      while (res.write(chunk)) {
        // Fill socket send buffer until backpressure activates
      }
      observedResPending = res.writableLength;
      observedSockPending = res.socket?.writableLength ?? 0;
      observedComputed = getPendingWriteBytes(res);
      res.destroy();
      resolveBackpressure();
    });
    cleanups.push(() => { rawServer.close(); });
    await new Promise<void>((resolve) => rawServer.listen(0, '127.0.0.1', resolve));
    const rawAddr = rawServer.address() as { port: number };
    const pausedClient = tcpConnect(rawAddr.port, '127.0.0.1', () => {
      pausedClient.pause();
      pausedClient.write('GET /stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    });
    cleanups.push(() => { if (!pausedClient.destroyed) pausedClient.destroy(); });
    await backpressureMeasured;
    expect(observedResPending).toBeGreaterThan(0);
    expect(observedSockPending).toBeGreaterThan(0);
    expect(observedComputed).toBe(Math.max(observedResPending, observedSockPending));
    expect(observedComputed).toBeLessThan(observedResPending + observedSockPending);

    // R3 P2: NativeWebSocket.close() enforces default 1000ms forceDestroyGraceMs on protocol closes
    expect(DEFAULT_WS_CLOSE_FORCE_DESTROY_MS).toBe(1_000);
    vi.useFakeTimers();
    try {
      const stuck = new PassThrough();
      stuck.end = (() => stuck) as unknown as typeof stuck.end;
      const origDestroy = stuck.destroy.bind(stuck);
      const destroySpy = vi.fn(() => origDestroy());
      stuck.destroy = destroySpy as unknown as typeof stuck.destroy;
      const ws = new NativeWebSocket(stuck, { maxPayloadBytes: 1024, requireClientMask: true });
      ws.close(1002, 'Protocol violation');
      vi.advanceTimersByTime(DEFAULT_WS_CLOSE_FORCE_DESTROY_MS - 1);
      expect(destroySpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(destroySpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Audit R4 P1-1 & P2: force-destroys half-open client 0x8 closes, rejects afterSeq=1e25 with 400, and cleans up aborted chunked uploads', async () => {
    // R4 P1-1: Client-initiated WS close frame (opcode 0x8) without TCP FIN force-destroys after 1s
    vi.useFakeTimers();
    try {
      const stuck = new PassThrough();
      stuck.end = (() => stuck) as unknown as typeof stuck.end;
      const origDestroy = stuck.destroy.bind(stuck);
      const destroySpy = vi.fn(() => origDestroy());
      stuck.destroy = destroySpy as unknown as typeof stuck.destroy;
      const closeCodes: number[] = [];
      const ws = new NativeWebSocket(stuck, { maxPayloadBytes: 1024, requireClientMask: true });
      ws.onClose((c) => closeCodes.push(c));
      stuck.write(encodeWebSocketFrame(0x8, Buffer.from([0x03, 0xe8]), { mask: true }));
      await vi.advanceTimersByTimeAsync(0);
      expect(closeCodes).toEqual([1000]);
      vi.advanceTimersByTime(DEFAULT_WS_CLOSE_FORCE_DESTROY_MS - 1);
      expect(destroySpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(destroySpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    // R4 P2 (afterSeq=1e25): HTTP delta/SSE and WS upgrade all return 400 cleanly
    const { baseUrl, wsUrl, session } = await bootAuthServer();
    const deltaOverflow = await rawHttpRequest({
      url: `${baseUrl}/v1/delta/pull?afterSeq=1e25`,
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(deltaOverflow.status).toBe(400);
    expect(JSON.parse(deltaOverflow.body.toString('utf8'))).toMatchObject({ error: 'invalid_limit' in deltaOverflow ? 'invalid_limit' : 'invalid_after_seq' });

    const sseOverflow = await rawHttpRequest({
      url: `${baseUrl}/v1/relay/events?afterSeq=1e25`,
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(sseOverflow.status).toBe(400);
    expect(JSON.parse(sseOverflow.body.toString('utf8'))).toMatchObject({ error: 'invalid_after_seq' });

    const wsOverflow = await attemptWsUpgrade({ wsUrl: `${wsUrl}?afterSeq=1e25`, bearerToken: session.accessToken });
    expect(wsOverflow.status).toBe(400);

    // R4 P2 (Aborted plain & gzip chunked uploads): reject cleanly and detach all listeners
    for (const isGzip of [false, true]) {
      const req = new EventEmitter() as EventEmitter & IncomingMessage;
      Object.assign(req, {
        headers: isGzip ? { 'content-encoding': 'gzip' } : {},
        complete: false,
        pause: vi.fn(),
        resume: vi.fn()
      });
      const reading = readHttpBodyWithCompression(req, 64 * 1024);
      const partial = isGzip ? gzipSync(Buffer.from('{"hello":', 'utf8')).subarray(0, 12) : Buffer.from('{"hello":', 'utf8');
      req.emit('data', partial);
      req.emit('close');
      await expect(reading).rejects.toMatchObject({ statusCode: 400, code: 'request_aborted' });
      expect(req.listenerCount('data')).toBe(0);
      expect(req.listenerCount('close')).toBe(0);
      expect(req.listenerCount('aborted')).toBe(0);
    }
  });
});
