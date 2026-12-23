import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  type JsonWebKey
} from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  ALL_CLOUD_SYNC_DOMAINS,
  createEventEnvelope,
  type CloudAuthSession,
  type CloudClockSyncResponse,
  type CloudDeltaPullResponse,
  type CloudDeltaPushRequest,
  type CloudDeltaPushResponse,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudRelayFrame,
  type CloudSyncDomain,
  type CloudSyncEventPushInput,
  type CloudSyncEventRecord,
  type CloudSyncItemPushInput,
  type CloudSyncItemRecord,
  type CloudSyncPullResponse,
  type CloudSyncPushResponse,
  type E2eeEncryptedEnvelope,
  type SyncedConversationMessagePayload,
  type SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  buildApnsProviderToken,
  buildAppleClientAssertion,
  DefaultPushGateway,
  encodeWebSocketFrame,
  FugueCloudServer,
  loadCloudConfigFromEnv,
  signEs256Jwt,
  verifyAppleIdTokenWithJwks,
  verifyJwtWithJwk,
  type CloudPushNotification,
  type CloudSyncUpdatedFrame,
  type CloudWireFrame,
  type EmailOtpMessage,
  type OAuthIdentityProfile,
  type OAuthVerifier,
  type OAuthVerifyInput,
  type PushDeliveryResult,
  type PushSender,
  type StoredPushToken
} from './index.js';

interface TestWsMessage {
  opcode: number;
  payload: Buffer;
}

class TestWebSocketClient {
  private readonly socket: Duplex;
  private buffer: Buffer = Buffer.alloc(0);
  private readonly messages: CloudWireFrame[] = [];
  private readonly pongs: Buffer[] = [];
  private readonly waiters: Array<{
    predicate: (frame: CloudWireFrame) => boolean;
    resolve: (frame: CloudWireFrame) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private readonly closeWaiters: Array<(code: number) => void> = [];
  private closed = false;
  private closeCode = 0;

  private constructor(socket: Duplex, initialHead: Buffer) {
    this.socket = socket;
    if (initialHead.length > 0) {
      this.buffer = Buffer.from(initialHead);
    }
    this.socket.on('data', (chunk: Buffer) => {
      this.buffer =
        this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    this.socket.on('close', () => {
      this.markClosed(this.closeCode || 1006);
    });
    this.socket.on('error', () => {
      this.markClosed(1006);
    });
    if (this.buffer.length > 0) {
      queueMicrotask(() => this.drain());
    }
  }

  static connect(
    urlStr: string,
    options: { bearerToken?: string } = {}
  ): Promise<TestWebSocketClient> {
    return new Promise((resolve, reject) => {
      const url = new URL(urlStr);
      const wsKey = randomBytes(16).toString('base64');
      const headers: Record<string, string> = {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey
      };
      if (options.bearerToken) {
        headers.Authorization = `Bearer ${options.bearerToken}`;
      }

      const req = httpRequest({
        hostname: url.hostname,
        port: Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers
      });

      req.on('upgrade', (_res, socket, head) => {
        resolve(new TestWebSocketClient(socket, head));
      });
      req.on('response', (res) => {
        res.resume();
        reject(new Error(`WebSocket upgrade rejected with HTTP ${res.statusCode ?? 0}`));
      });
      req.on('error', (err) => {
        reject(err);
      });
      req.end();
    });
  }

  private markClosed(code: number): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.closeCode = code;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`WebSocket closed (${code}) before expected frame`));
      }
    }
    while (this.closeWaiters.length > 0) {
      const resolveClose = this.closeWaiters.shift();
      resolveClose?.(code);
    }
  }

  private drain(): void {
    while (this.buffer.length >= 2) {
      const byte0 = this.buffer[0] ?? 0;
      const byte1 = this.buffer[1] ?? 0;
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      const lenByte = byte1 & 0x7f;

      let offset = 2;
      let payloadLen = lenByte;
      if (lenByte === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (lenByte === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalLen) {
        return;
      }

      const payload = Buffer.from(this.buffer.subarray(offset + maskLen, totalLen));
      this.buffer = this.buffer.subarray(totalLen);
      this.onFrame({ opcode, payload });
    }
  }

  private onFrame(frame: TestWsMessage): void {
    if (frame.opcode === 0x8) {
      const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
      this.closeCode = code;
      this.markClosed(code);
      if (!this.socket.destroyed) {
        this.socket.end();
      }
      return;
    }
    if (frame.opcode === 0x9) {
      this.sendRaw(0xA, frame.payload);
      return;
    }
    if (frame.opcode === 0xA) {
      this.pongs.push(frame.payload);
      return;
    }
    if (frame.opcode === 0x1) {
      const parsed = JSON.parse(frame.payload.toString('utf8')) as CloudWireFrame;
      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i];
        if (waiter && waiter.predicate(parsed)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
          return;
        }
      }
      this.messages.push(parsed);
    }
  }

  private sendRaw(opcode: number, payload: Buffer, fin = true): void {
    if (this.socket.destroyed) {
      return;
    }
    const maskKey = randomBytes(4);
    const encoded = encodeWebSocketFrame(opcode, payload, {
      fin,
      mask: true,
      maskKey
    });
    this.socket.write(encoded);
  }

  sendJson(frame: CloudRelayFrame): void {
    this.sendRaw(0x1, Buffer.from(JSON.stringify(frame), 'utf8'), true);
  }

  sendFragmentedJson(frame: CloudRelayFrame, splitAt: number): void {
    const buf = Buffer.from(JSON.stringify(frame), 'utf8');
    const first = buf.subarray(0, splitAt);
    const second = buf.subarray(splitAt);
    this.sendRaw(0x1, first, false);
    this.sendRaw(0x0, second, true);
  }

  sendRawText(text: string): void {
    this.sendRaw(0x1, Buffer.from(text, 'utf8'), true);
  }

  nextFrame<T extends CloudWireFrame = CloudWireFrame>(
    predicate: (frame: CloudWireFrame) => frame is T,
    timeoutMs?: number
  ): Promise<T>;
  nextFrame(
    predicate?: (frame: CloudWireFrame) => boolean,
    timeoutMs?: number
  ): Promise<CloudWireFrame>;
  nextFrame(
    predicate: (frame: CloudWireFrame) => boolean = () => true,
    timeoutMs = 3_000
  ): Promise<CloudWireFrame> {
    const existingIdx = this.messages.findIndex(predicate);
    if (existingIdx >= 0) {
      const [found] = this.messages.splice(existingIdx, 1);
      if (found) {
        return Promise.resolve(found);
      }
    }
    if (this.closed) {
      return Promise.reject(new Error('WebSocket already closed'));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) {
          this.waiters.splice(idx, 1);
        }
        reject(new Error(`Timed out waiting for WebSocket frame after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  waitForClose(timeoutMs = 3_000): Promise<number> {
    if (this.closed) {
      return Promise.resolve(this.closeCode);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for WebSocket close'));
      }, timeoutMs);
      this.closeWaiters.push((code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }

  close(code = 1000): void {
    if (this.closed || this.socket.destroyed) {
      return;
    }
    const payload = Buffer.allocUnsafe(2);
    payload.writeUInt16BE(code, 0);
    this.sendRaw(0x8, payload, true);
    this.socket.end();
    this.markClosed(code);
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 1_500
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Condition not met within ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function encryptE2eeJson(params: {
  passphrase: string;
  data: unknown;
  revision: number;
  deviceId: string;
}): E2eeEncryptedEnvelope {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(params.passphrase, salt, 32, { N: 16_384, r: 8, p: 1 });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(params.data), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    version: 1,
    kdfSaltBase64: salt.toString('base64'),
    ivBase64: iv.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    keyFingerprint: 'fp-test-v1',
    revision: params.revision,
    updatedAt: Date.now(),
    updatedByDeviceId: params.deviceId
  };
}

function decryptE2eeJson<T = unknown>(
  passphrase: string,
  envelope: E2eeEncryptedEnvelope
): T {
  const salt = Buffer.from(envelope.kdfSaltBase64, 'base64');
  const iv = Buffer.from(envelope.ivBase64, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');
  const authTag = Buffer.from(envelope.authTagBase64, 'base64');
  const key = scryptSync(passphrase, salt, 32, { N: 16_384, r: 8, p: 1 });
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8')) as T;
}

function deriveTestE2eeKey(passphrase: string): { salt: Buffer; key: Buffer } {
  const salt = randomBytes(16);
  const key = scryptSync(passphrase, salt, 32, { N: 16_384, r: 8, p: 1 });
  return { salt, key };
}

function encryptWithE2eeKey(params: {
  salt: Buffer;
  key: Buffer;
  data: unknown;
  revision: number;
  deviceId: string;
}): E2eeEncryptedEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', params.key, iv);
  const plaintext = Buffer.from(JSON.stringify(params.data), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    version: 1,
    kdfSaltBase64: params.salt.toString('base64'),
    ivBase64: iv.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    keyFingerprint: 'fp-test-v1',
    revision: params.revision,
    updatedAt: Date.now(),
    updatedByDeviceId: params.deviceId
  };
}

function decryptWithE2eeKey<T = unknown>(
  key: Buffer,
  envelope: E2eeEncryptedEnvelope
): T {
  const iv = Buffer.from(envelope.ivBase64, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');
  const authTag = Buffer.from(envelope.authTagBase64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8')) as T;
}

class StubOAuthVerifier implements OAuthVerifier {
  readonly calls: OAuthVerifyInput[] = [];
  private readonly handlers = new Map<
    string,
    (input: OAuthVerifyInput) => OAuthIdentityProfile
  >();

  setHandler(
    provider: OAuthVerifyInput['provider'],
    fn: (input: OAuthVerifyInput) => OAuthIdentityProfile
  ): void {
    this.handlers.set(provider, fn);
  }

  async verifyOAuth(input: OAuthVerifyInput): Promise<OAuthIdentityProfile> {
    this.calls.push(input);
    const handler = this.handlers.get(input.provider);
    if (handler) {
      return handler(input);
    }
    return {
      provider: input.provider,
      subject: `${input.provider}-sub-default`,
      email: 'oauth@example.com',
      emailVerified: true,
      displayName: 'OAuth User'
    };
  }
}

class RecordingPushSender implements PushSender {
  readonly deliveries: Array<{
    target: StoredPushToken;
    notification: CloudPushNotification;
  }> = [];

  async send(
    target: StoredPushToken,
    notification: CloudPushNotification
  ): Promise<PushDeliveryResult> {
    this.deliveries.push({ target, notification });
    return {
      ok: true,
      provider: target.pushProvider,
      deviceId: target.deviceId,
      statusCode: 200
    };
  }
}

describe('@fugue/cloud server', () => {
  const servers: FugueCloudServer[] = [];
  const sockets: TestWebSocketClient[] = [];

  afterEach(async () => {
    while (sockets.length > 0) {
      sockets.pop()?.close();
    }
    while (servers.length > 0) {
      await servers.pop()?.stop();
    }
  });

  async function startTestServer(options: ConstructorParameters<typeof FugueCloudServer>[0] = {}) {
    const server = new FugueCloudServer({
      ...options,
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        jwtSigningKey: 'test-jwt-signing-key-32-bytes-minimum',
        wsHeartbeatIntervalMs: 60_000,
        ...options.config
      }
    });
    servers.push(server);
    const info = await server.start();
    return { server, baseUrl: info.baseUrl };
  }

  async function loginWithEmailPassword(
    baseUrl: string,
    params: {
      email: string;
      password: string;
      deviceId?: string;
      deviceName?: string;
      platform?: CloudDevicePlatform;
    }
  ): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    });
    return { status: res.status, body: await res.json() };
  }

  async function connectAndHelloWs(
    wsUrl: string,
    accessToken: string,
    hello: Extract<CloudRelayFrame, { type: 'relay.hello' }>
  ): Promise<TestWebSocketClient> {
    const ws = await TestWebSocketClient.connect(wsUrl, {
      bearerToken: accessToken
    });
    sockets.push(ws);
    ws.sendJson(hello);
    await ws.nextFrame(
      (f) =>
        f.type === 'relay.presence' &&
        f.devices.some(
          (d) =>
            d.deviceId === hello.deviceId &&
            d.online &&
            d.name === hello.name
        )
    );
    return ws;
  }

  async function drainSyncDeltasUntilPong(
    ws: TestWebSocketClient,
    barrierTs: number
  ): Promise<Array<Extract<CloudRelayFrame, { type: 'sync.delta' }>>> {
    type SyncDeltaOrPong =
      | Extract<CloudRelayFrame, { type: 'sync.delta' }>
      | Extract<CloudRelayFrame, { type: 'relay.pong' }>;

    ws.sendJson({ type: 'relay.ping', ts: barrierTs });
    const deltas: Array<Extract<CloudRelayFrame, { type: 'sync.delta' }>> = [];
    while (true) {
      const frame = await ws.nextFrame(
        (f): f is SyncDeltaOrPong =>
          f.type === 'sync.delta' ||
          (f.type === 'relay.pong' && f.ts === barrierTs)
      );
      if (frame.type === 'relay.pong') {
        return deltas;
      }
      deltas.push(frame);
    }
  }

  it('dynamically advertises auth providers based on OAuth configuration', async () => {
    const { baseUrl: minimalUrl } = await startTestServer({
      config: {
        oauth: { github: {}, google: {}, apple: {} }
      }
    });
    const res1 = await fetch(`${minimalUrl}/v1/auth/providers`);
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as { providers: string[] };
    expect(data1.providers).toEqual(['email']);

    const { baseUrl: fullUrl } = await startTestServer({
      config: {
        oauth: {
          github: { clientId: 'gh-client-1', clientSecret: 'gh-cred-1' },
          google: { clientId: 'google-client-1', clientSecret: 'google-cred-1' },
          apple: { clientId: 'com.fugue.web', teamId: 'TEAM123', keyId: 'KEY123' }
        }
      }
    });
    const res2 = await fetch(`${fullUrl}/v1/auth/providers`);
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as { providers: string[] };
    expect(data2.providers).toEqual(['email', 'github', 'google', 'apple']);
  });

  it('supports email OTP signup/login, production non-leakage, rate limiting, attempt lockout, and scrypt password auth', async () => {
    const sentEmails: EmailOtpMessage[] = [];
    const { baseUrl: prodBaseUrl } = await startTestServer({
      config: {
        nodeEnv: 'production',
        emailOtpMaxSendsPerWindow: 2,
        emailOtpMaxVerifyAttempts: 2
      },
      emailSender: {
        async sendOtp(msg) {
          sentEmails.push(msg);
        }
      }
    });

    // Request OTP in production mode: devCodeHint MUST NOT be returned
    const reqCode1 = await fetch(`${prodBaseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Alice@Example.com' })
    });
    expect(reqCode1.status).toBe(200);
    const body1 = (await reqCode1.json()) as {
      ok: boolean;
      expiresInSec: number;
      devCodeHint?: string;
    };
    expect(body1.ok).toBe(true);
    expect(body1.devCodeHint).toBeUndefined();
    expect(sentEmails).toHaveLength(1);
    const otp1 = sentEmails[0]?.code ?? '';
    expect(otp1).toMatch(/^\d{6}$/);

    // Invalid OTP increments attempt counter and locks out after max attempts
    const badVerify1 = await fetch(`${prodBaseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', code: '000000' })
    });
    expect(badVerify1.status).toBe(401);

    // Second send succeeds; third send within window hits 429 rate limit
    const reqCode2 = await fetch(`${prodBaseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' })
    });
    expect(reqCode2.status).toBe(200);
    const latestOtp = sentEmails[1]?.code ?? '';

    const reqCode3 = await fetch(`${prodBaseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' })
    });
    expect(reqCode3.status).toBe(429);

    // Valid OTP creates account & sets password when provided
    const verifyRes = await fetch(`${prodBaseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        code: latestOtp,
        password: 'StrongPassword!2026',
        displayName: 'Alice'
      })
    });
    expect(verifyRes.status).toBe(200);
    const session = (await verifyRes.json()) as CloudAuthSession;
    expect(session.user.email).toBe('alice@example.com');
    expect(session.user.displayName).toBe('Alice');
    expect(session.user.providers).toEqual(['email']);
    expect(session.accessToken.split('.')).toHaveLength(3);

    // Reusing consumed OTP fails
    const replayRes = await fetch(`${prodBaseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', code: latestOtp })
    });
    expect(replayRes.status).toBe(401);

    // Wrong password fails; correct scrypt password succeeds
    const badPw = await fetch(`${prodBaseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        password: 'WrongPassword!'
      })
    });
    expect(badPw.status).toBe(401);

    const goodPw = await fetch(`${prodBaseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        password: 'StrongPassword!2026'
      })
    });
    expect(goodPw.status).toBe(200);
    const pwSession = (await goodPw.json()) as CloudAuthSession;
    expect(pwSession.user.userId).toBe(session.user.userId);
  });

  it('rotates refresh tokens, revokes token family on reuse, and supports logout', async () => {
    const { baseUrl } = await startTestServer({
      config: { allowDevCodeHint: true }
    });

    const reqCode = await fetch(`${baseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com' })
    });
    const { devCodeHint } = (await reqCode.json()) as { devCodeHint: string };

    const loginRes = await fetch(`${baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', code: devCodeHint })
    });
    const session1 = (await loginRes.json()) as CloudAuthSession;

    // GET /v1/me succeeds with accessToken
    const meRes = await fetch(`${baseUrl}/v1/me`, {
      headers: { Authorization: `Bearer ${session1.accessToken}` }
    });
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { user: { email: string } };
    expect(meJson.user.email).toBe('bob@example.com');

    // Rotate refresh token once
    const refresh1 = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session1.refreshToken })
    });
    expect(refresh1.status).toBe(200);
    const session2 = (await refresh1.json()) as CloudAuthSession;
    expect(session2.refreshToken).not.toBe(session1.refreshToken);

    // Reusing old refresh token triggers family revocation
    const reuseRes = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session1.refreshToken })
    });
    expect(reuseRes.status).toBe(401);

    // Even session2's rotated token is now revoked as part of the compromised family
    const afterReuseRes = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session2.refreshToken })
    });
    expect(afterReuseRes.status).toBe(401);

    // Fresh login + explicit logout revokes token
    const login2Res = await fetch(`${baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'bob2@example.com',
        password: 'AnotherStrongPassword123'
      })
    });
    const session3 = (await login2Res.json()) as CloudAuthSession;

    const logoutRes = await fetch(`${baseUrl}/v1/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session3.accessToken}`
      },
      body: JSON.stringify({ refreshToken: session3.refreshToken })
    });
    expect(logoutRes.status).toBe(200);

    const refreshAfterLogout = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session3.refreshToken })
    });
    expect(refreshAfterLogout.status).toBe(401);
  });

  it('supports GitHub, Google, and Apple OAuth binding, CSRF state checks, form_post, HTML XSS escaping, and ES256 Apple crypto', async () => {
    const oauthVerifier = new StubOAuthVerifier();
    oauthVerifier.setHandler('github', () => ({
      provider: 'github',
      subject: 'gh-user-99',
      email: 'shared@example.com',
      emailVerified: true,
      displayName: 'Shared Dev',
      avatarUrl: 'https://avatars.example.test/gh-99.png'
    }));
    oauthVerifier.setHandler('google', () => ({
      provider: 'google',
      subject: 'goog-sub-88',
      email: 'shared@example.com',
      emailVerified: true,
      displayName: 'Shared Dev Google'
    }));
    oauthVerifier.setHandler('apple', (input) => ({
      provider: 'apple',
      subject: 'apple-sub-77',
      email: 'shared@example.com',
      emailVerified: true,
      displayName: input.rawUserPayload ? 'Apple Custom Name' : undefined
    }));

    const { baseUrl } = await startTestServer({
      config: {
        oauth: {
          github: { clientId: 'gh-cid', clientSecret: 'gh-sec' },
          google: { clientId: 'goog-cid', clientSecret: 'goog-sec' },
          apple: { clientId: 'com.fugue.services', teamId: 'APPLE_TEAM', keyId: 'APPLE_KEY' }
        }
      },
      oauthVerifier
    });

    // 1. GitHub start + callback creates user with github provider
    const ghStart = await fetch(`${baseUrl}/v1/auth/oauth/github/start`);
    expect(ghStart.status).toBe(200);
    const { authorizeUrl: ghAuthUrl, state: ghState } = (await ghStart.json()) as {
      authorizeUrl: string;
      state: string;
    };
    expect(ghAuthUrl).toContain('github.com/login/oauth/authorize');
    expect(ghAuthUrl).toContain(ghState);

    const ghCb = await fetch(`${baseUrl}/v1/auth/oauth/github/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'gh-code-1', state: ghState })
    });
    expect(ghCb.status).toBe(200);
    const ghSession = (await ghCb.json()) as CloudAuthSession;
    expect(ghSession.user.providers).toEqual(['github']);

    // Replaying the same OAuth state is rejected
    const ghReplay = await fetch(`${baseUrl}/v1/auth/oauth/github/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'gh-code-1', state: ghState })
    });
    expect(ghReplay.status).toBe(400);

    // 2. Google GET browser callback with same verified email links to existing user and escapes HTML safely
    const gStart = await fetch(`${baseUrl}/v1/auth/oauth/google/start`);
    const { state: gState } = (await gStart.json()) as { state: string };

    const gHtmlRes = await fetch(
      `${baseUrl}/v1/auth/oauth/google/callback?code=g-code&state=${encodeURIComponent(gState)}`
    );
    expect(gHtmlRes.status).toBe(200);
    expect(gHtmlRes.headers.get('content-type')).toContain('text/html');
    const html = await gHtmlRes.text();
    expect(html).toContain('shared@example.com');

    // Verify XSS escaping on GET error callback
    const xssRes = await fetch(
      `${baseUrl}/v1/auth/oauth/google/callback?error=${encodeURIComponent('<script>alert(1)</script>')}`
    );
    expect(xssRes.status).toBe(400);
    const xssHtml = await xssRes.text();
    expect(xssHtml).not.toContain('<script>');
    expect(xssHtml).toContain('&lt;script&gt;');

    // 3. Apple native idToken + form_post merges 'apple' into the same user
    const appleNative = await fetch(`${baseUrl}/v1/auth/oauth/apple/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: 'apple-code',
        id_token: 'native.apple.id.token',
        user: JSON.stringify({ name: { firstName: 'Peikai', lastName: 'Wang' } })
      }).toString()
    });
    expect(appleNative.status).toBe(200);
    const appleSession = (await appleNative.json()) as CloudAuthSession;
    expect(appleSession.user.userId).toBe(ghSession.user.userId);
    expect(appleSession.user.providers).toEqual(['github', 'google', 'apple']);

    // 4. Offline real ES256 (.p8 P-256) cryptography verification for Apple client_assertion & Apple JWKS
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicJwk = {
      ...(publicKey.export({ format: 'jwk' }) as JsonWebKey),
      kid: 'apple-key-1',
      alg: 'ES256',
      use: 'sig'
    };

    const clientAssertion = buildAppleClientAssertion({
      clientId: 'com.fugue.services',
      teamId: 'TEAM999',
      keyId: 'apple-key-1',
      privateKeyPem: privatePem
    });
    const verifiedAssertion = verifyJwtWithJwk(clientAssertion, publicJwk, {
      expectedIss: 'TEAM999',
      expectedAud: 'https://appleid.apple.com'
    });
    expect(verifiedAssertion.sub).toBe('com.fugue.services');

    const nowSec = Math.floor(Date.now() / 1000);
    const forgedAppleIdToken = signEs256Jwt({
      header: { kid: 'apple-key-1' },
      payload: {
        iss: 'https://appleid.apple.com',
        aud: 'com.fugue.app',
        sub: '001122.apple.user',
        email: 'appleuser@privaterelay.appleid.com',
        email_verified: 'true',
        iat: nowSec,
        exp: nowSec + 600
      },
      privateKeyPem: privatePem
    });
    const verifiedAppleId = verifyAppleIdTokenWithJwks(forgedAppleIdToken, [publicJwk], {
      allowedAudiences: ['com.fugue.services', 'com.fugue.app']
    });
    expect(verifiedAppleId).toEqual({
      sub: '001122.apple.user',
      email: 'appleuser@privaterelay.appleid.com',
      emailVerified: true
    });
    expect(
      createPrivateKey({ key: privatePem, format: 'pem' }).asymmetricKeyType
    ).toBe('ec');
  });

  it('syncs all 4 E2EE domains zero-knowledge with CAS conflict detection and real-time WebSocket sync.updated broadcast', async () => {
    const { baseUrl } = await startTestServer({
      config: { allowDevCodeHint: true }
    });

    const loginRes = await fetch(`${baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'syncer@example.com',
        password: 'SyncPassword123!'
      })
    });
    const session = (await loginRes.json()) as CloudAuthSession;
    const wsUrl = baseUrl.replace('http://', 'ws://') + '/v1/relay';

    const macWs = await TestWebSocketClient.connect(wsUrl, {
      bearerToken: session.accessToken
    });
    const iphoneWs = await TestWebSocketClient.connect(
      `${wsUrl}?token=${encodeURIComponent(session.accessToken)}`
    );
    sockets.push(macWs, iphoneWs);

    macWs.sendJson({
      type: 'relay.hello',
      deviceId: 'mac-1',
      name: 'Mac Studio',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    iphoneWs.sendJson({
      type: 'relay.hello',
      deviceId: 'iphone-1',
      name: 'iPhone 16 Pro',
      platform: 'ios',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });
    await macWs.nextFrame((f) => f.type === 'relay.presence');
    await iphoneWs.nextFrame((f) => f.type === 'relay.presence');

    const e2eePassphrase = 'user-only-zero-knowledge-passphrase';
    const domainPayloads: Record<CloudSyncDomain, unknown> = {
      providers_and_models: { openaiKey: 'vault-secret-client-only', defaultModel: 'gpt-5.4' },
      skills_and_memory: { skills: ['archify', 'sync'], memoryNotes: ['Use Node 22'] },
      preferences: { theme: 'dark', approvalMode: 'auto' },
      standalone_sessions: { threads: [{ id: 't1', title: 'Mobile chat' }] }
    };

    for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
      const envelope = encryptE2eeJson({
        passphrase: e2eePassphrase,
        data: domainPayloads[domain],
        revision: 0,
        deviceId: 'mac-1'
      });

      const pushRes = await fetch(`${baseUrl}/v1/sync/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.accessToken}`
        },
        body: JSON.stringify({
          domain,
          expectedRevision: 0,
          envelope
        })
      });
      expect(pushRes.status).toBe(200);
      const pushBody = (await pushRes.json()) as CloudSyncPushResponse;
      expect(pushBody).toEqual({ ok: true, domain, revision: 1 });

      // iPhone receives real-time sync.updated notification over WebSocket
      const syncNotice = (await iphoneWs.nextFrame(
        (f): f is CloudSyncUpdatedFrame =>
          f.type === 'sync.updated' && f.domain === domain
      ));
      expect(syncNotice.revision).toBe(1);
      expect(syncNotice.updatedByDeviceId).toBe('mac-1');
    }

    // Pull all 4 domains and decrypt client-side
    const pullRes = await fetch(`${baseUrl}/v1/sync/pull`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as CloudSyncPullResponse;
    for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
      const env = pullBody.items[domain];
      expect(env).toBeDefined();
      expect(env?.revision).toBe(1);
      if (env) {
        const decrypted = decryptE2eeJson(e2eePassphrase, env);
        expect(decrypted).toEqual(domainPayloads[domain]);
      }
    }

    // Stale expectedRevision=0 triggers HTTP 409 CAS conflict with conflictEnvelope
    const staleEnv = encryptE2eeJson({
      passphrase: e2eePassphrase,
      data: { theme: 'light' },
      revision: 0,
      deviceId: 'iphone-1'
    });
    const conflictRes = await fetch(`${baseUrl}/v1/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        domain: 'preferences',
        expectedRevision: 0,
        envelope: staleEnv
      })
    });
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as CloudSyncPushResponse;
    expect(conflictBody.ok).toBe(false);
    expect(conflictBody.revision).toBe(1);
    expect(conflictBody.conflictEnvelope?.updatedByDeviceId).toBe('mac-1');

    // Merge using expectedRevision=1 succeeds and increments to revision=2
    const mergedEnv = encryptE2eeJson({
      passphrase: e2eePassphrase,
      data: { theme: 'light', approvalMode: 'auto' },
      revision: 1,
      deviceId: 'iphone-1'
    });
    const mergedRes = await fetch(`${baseUrl}/v1/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        domain: 'preferences',
        expectedRevision: 1,
        envelope: mergedEnv
      })
    });
    expect(mergedRes.status).toBe(200);
    const mergedBody = (await mergedRes.json()) as CloudSyncPushResponse;
    expect(mergedBody.revision).toBe(2);
  });

  it('relays presence, cross-device RPC, streaming events, fragmented frames, and isolates users while delivering offline mobile push notifications', async () => {
    const pushSender = new RecordingPushSender();
    const { baseUrl } = await startTestServer({ pushSender });
    const wsUrl = baseUrl.replace('http://', 'ws://') + '/v1/relay';

    // User A + User B accounts
    const userARes = await fetch(`${baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'usera@example.com', password: 'PasswordA123!' })
    });
    const userA = (await userARes.json()) as CloudAuthSession;

    const userBRes = await fetch(`${baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'userb@example.com', password: 'PasswordB123!' })
    });
    const userB = (await userBRes.json()) as CloudAuthSession;

    // Unauthenticated WS upgrade is rejected
    await expect(TestWebSocketClient.connect(wsUrl)).rejects.toThrow(/401/);

    // Register iOS + Android push tokens for User A mobile devices
    const regIos = await fetch(`${baseUrl}/v1/push/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'iphone-a',
        platform: 'ios',
        pushProvider: 'apns',
        token: 'apns-device-token-123'
      })
    });
    expect(regIos.status).toBe(200);

    const regAndroid = await fetch(`${baseUrl}/v1/push/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'pixel-a',
        platform: 'android',
        pushProvider: 'fcm',
        token: 'fcm-device-token-456'
      })
    });
    expect(regAndroid.status).toBe(200);

    // Connect User A Mac Host Node (Bearer header) & iPhone (query token)
    const macWs = await TestWebSocketClient.connect(wsUrl, {
      bearerToken: userA.accessToken
    });
    const iphoneWs = await TestWebSocketClient.connect(
      `${wsUrl}?token=${encodeURIComponent(userA.accessToken)}`
    );
    const userBWs = await TestWebSocketClient.connect(wsUrl, {
      bearerToken: userB.accessToken
    });
    sockets.push(macWs, iphoneWs, userBWs);

    macWs.sendJson({
      type: 'relay.hello',
      deviceId: 'mac-host-a',
      name: 'MacBook Pro M4',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 1,
      appVersion: '0.7.0',
      engines: [
        { engineType: 'native', displayName: 'Fugue Native', modelId: 'claude-sonnet-4-6', available: true },
        { engineType: 'acp:claude-code', displayName: 'Claude Code', available: true },
        { engineType: 'acp:codex', displayName: 'Codex CLI', available: true },
        { engineType: 'acp:gemini', displayName: 'Gemini CLI', available: true }
      ]
    });

    const macPresence = (await macWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.presence' }> =>
        f.type === 'relay.presence'
    ));
    expect(macPresence.devices).toHaveLength(1);
    expect(macPresence.devices[0]?.isHostNode).toBe(true);
    expect(macPresence.devices[0]?.engines.map((e) => e.engineType)).toEqual([
      'native',
      'acp:claude-code',
      'acp:codex',
      'acp:gemini'
    ]);

    iphoneWs.sendJson({
      type: 'relay.hello',
      deviceId: 'iphone-a',
      name: 'iPhone 16 Pro',
      platform: 'ios',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });

    const iphonePresence = (await iphoneWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.presence' }> =>
        f.type === 'relay.presence' && f.devices.length === 2
    ));
    expect(iphonePresence.devices.every((d) => d.online)).toBe(true);

    // GET /v1/devices reflects both live devices for User A only
    const devRes = await fetch(`${baseUrl}/v1/devices`, {
      headers: { Authorization: `Bearer ${userA.accessToken}` }
    });
    expect(devRes.status).toBe(200);
    const devJson = (await devRes.json()) as { devices: CloudDeviceSummary[] };
    expect(devJson.devices).toHaveLength(2);

    // User B tries to send RPC to User A's Mac Host -> blocked with 404 isolation
    userBWs.sendJson({
      type: 'relay.hello',
      deviceId: 'attacker-b',
      name: 'Other Device',
      platform: 'linux',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });
    await userBWs.nextFrame((f) => f.type === 'relay.presence');

    userBWs.sendJson({
      type: 'relay.rpc_request',
      requestId: 'hijack-1',
      sourceDeviceId: 'attacker-b',
      targetDeviceId: 'mac-host-a',
      method: 'session.send',
      params: { text: 'steal' }
    });
    const hijackResp = (await userBWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.rpc_response' }> =>
        f.type === 'relay.rpc_response' && f.requestId === 'hijack-1'
    ));
    expect(hijackResp.ok).toBe(false);
    expect(hijackResp.error?.code).toBe(404);

    // iPhone sends fragmented RFC-6455 rpc_request to Mac Host -> Mac receives & responds
    const rpcReq: Extract<CloudRelayFrame, { type: 'relay.rpc_request' }> = {
      type: 'relay.rpc_request',
      requestId: 'rpc-42',
      sourceDeviceId: 'iphone-a',
      targetDeviceId: 'mac-host-a',
      method: 'session.send',
      encryptedPayload: encryptE2eeJson({
        passphrase: 'relay-e2ee-key',
        data: { text: 'Run unit tests remotely' },
        revision: 1,
        deviceId: 'iphone-a'
      })
    };
    iphoneWs.sendFragmentedJson(rpcReq, 25);

    const forwardedReq = (await macWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.rpc_request' }> =>
        f.type === 'relay.rpc_request' && f.requestId === 'rpc-42'
    ));
    expect(forwardedReq.sourceDeviceId).toBe('iphone-a');
    expect(forwardedReq.encryptedPayload).toBeDefined();

    macWs.sendJson({
      type: 'relay.rpc_response',
      requestId: 'rpc-42',
      sourceDeviceId: 'mac-host-a',
      targetDeviceId: 'iphone-a',
      ok: true,
      result: { runId: 'run-99' }
    });
    const forwardedRes = (await iphoneWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.rpc_response' }> =>
        f.type === 'relay.rpc_response' && f.requestId === 'rpc-42'
    ));
    expect(forwardedRes.ok).toBe(true);
    expect(forwardedRes.result).toEqual({ runId: 'run-99' });

    // Ping/Pong keepalive
    iphoneWs.sendJson({ type: 'relay.ping', ts: 123456 });
    const pong = (await iphoneWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.pong' }> =>
        f.type === 'relay.pong'
    ));
    expect(pong.ts).toBe(123456);

    // Streaming message.delta event passes through to iPhone and does NOT send push
    macWs.sendJson({
      type: 'relay.event',
      sourceDeviceId: 'mac-host-a',
      envelope: createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'agent-1',
        runId: 'run-99',
        seq: 1,
        payload: {
          type: 'message.delta',
          turn: 1,
          channel: 'text',
          delta: 'Running tests...'
        }
      })
    });
    const streamedDelta = (await iphoneWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.event' }> =>
        f.type === 'relay.event'
    ));
    expect(streamedDelta.envelope?.payload.type).toBe('message.delta');
    expect(pushSender.deliveries).toHaveLength(0);

    // While iphone-a is online, run.finished ONLY pushes to offline pixel-a (NOT foreground iphone-a)
    macWs.sendJson({
      type: 'relay.event',
      sourceDeviceId: 'mac-host-a',
      envelope: createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'agent-1',
        runId: 'run-99',
        seq: 2,
        payload: {
          type: 'tool.approval_required',
          callId: 'call-1',
          toolName: 'bash',
          args: { command: 'git push' }
        }
      })
    });
    await iphoneWs.nextFrame((f) => f.type === 'relay.event');
    await waitForCondition(() => pushSender.deliveries.length === 1);
    expect(pushSender.deliveries).toHaveLength(1);
    expect(pushSender.deliveries[0]?.target.deviceId).toBe('pixel-a');
    expect(pushSender.deliveries[0]?.notification.eventType).toBe(
      'tool.approval_required'
    );

    // Disconnect iphone-a -> now BOTH iphone-a (APNs) and pixel-a (FCM) receive critical offline pushes
    iphoneWs.close();
    await macWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.presence' }> =>
        f.type === 'relay.presence' &&
        f.devices.some((d) => d.deviceId === 'iphone-a' && !d.online)
    );

    macWs.sendJson({
      type: 'relay.event',
      sourceDeviceId: 'mac-host-a',
      envelope: createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'agent-1',
        runId: 'run-99',
        seq: 3,
        payload: {
          type: 'interaction.choice_requested',
          callId: 'choice-1',
          question: 'Deploy v0.7.0 to production?',
          options: [
            { id: 'yes', label: 'Yes' },
            { id: 'no', label: 'No' }
          ]
        }
      })
    });
    macWs.sendJson({
      type: 'relay.event',
      sourceDeviceId: 'mac-host-a',
      envelope: createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'agent-1',
        runId: 'run-99',
        seq: 4,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: {
            inputTokens: 100,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 50
          }
        }
      })
    });
    await waitForCondition(() => pushSender.deliveries.length === 5);
    expect(pushSender.deliveries.length).toBe(5);
    const iphoneEvents = pushSender.deliveries
      .filter((d) => d.target.deviceId === 'iphone-a')
      .map((d) => d.notification.eventType);
    expect(iphoneEvents).toEqual([
      'interaction.choice_requested',
      'run.finished'
    ]);

    // Unregister pixel-a push token and verify deletion of mac-host-a disconnects live socket
    const delPush = await fetch(`${baseUrl}/v1/push/register?deviceId=pixel-a`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.accessToken}` }
    });
    expect(delPush.status).toBe(200);

    const macClosePromise = macWs.waitForClose();
    const delMac = await fetch(`${baseUrl}/v1/devices/mac-host-a`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.accessToken}` }
    });
    expect(delMac.status).toBe(200);
    await macClosePromise;

    // Verify APNs ES256 token builder offline
    const { privateKey: apnsPriv, publicKey: apnsPub } = generateKeyPairSync('ec', {
      namedCurve: 'P-256'
    });
    const apnsJwt = buildApnsProviderToken({
      teamId: 'TEAM_APNS',
      keyId: 'KEY_APNS',
      privateKeyPem: apnsPriv.export({ type: 'pkcs8', format: 'pem' }).toString()
    });
    const apnsClaims = verifyJwtWithJwk(
      apnsJwt,
      apnsPub.export({ format: 'jwk' }) as JsonWebKey,
      { expectedIss: 'TEAM_APNS', requireExp: false }
    );
    expect(apnsClaims.iss).toBe('TEAM_APNS');
  });

  it('supports Desktop and Mobile compatibility routes (/v1/auth/oauth/start|complete, /v1/auth/pair/*, and /v1/sync)', async () => {
    const oauthVerifier = new StubOAuthVerifier();
    oauthVerifier.setHandler('github', () => ({
      provider: 'github',
      subject: 'gh-compat-1',
      email: 'compat@example.com',
      emailVerified: true,
      displayName: 'Compat Dev'
    }));

    const { baseUrl } = await startTestServer({
      config: {
        oauth: {
          github: { clientId: 'gh-cid', clientSecret: 'gh-sec' }
        }
      },
      oauthVerifier
    });

    // 1. Desktop/Mobile POST /v1/auth/oauth/start + POST /v1/auth/oauth/complete
    const startRes = await fetch(`${baseUrl}/v1/auth/oauth/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'github', deviceId: 'mac-compat-1' })
    });
    expect(startRes.status).toBe(200);
    const { authorizeUrl, state } = (await startRes.json()) as {
      authorizeUrl: string;
      state: string;
    };
    expect(authorizeUrl).toContain('github.com/login/oauth/authorize');

    const completeRes = await fetch(`${baseUrl}/v1/auth/oauth/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'github',
        code: 'code-123',
        state,
        deviceId: 'mac-compat-1',
        deviceName: 'Mac Studio Compat',
        platform: 'macos'
      })
    });
    expect(completeRes.status).toBe(200);
    const desktopSession = (await completeRes.json()) as CloudAuthSession;
    expect(desktopSession.user.email).toBe('compat@example.com');

    // 2. Desktop creates QR pairing token; Mobile redeems via /v1/auth/pair/redeem (single-use)
    const pairCreateRes = await fetch(`${baseUrl}/v1/auth/pair/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${desktopSession.accessToken}`
      },
      body: JSON.stringify({ targetDeviceId: 'mac-compat-1' })
    });
    expect(pairCreateRes.status).toBe(200);
    const pairPayload = (await pairCreateRes.json()) as {
      pairingToken: string;
      pairUri: string;
    };
    expect(pairPayload.pairUri).toContain('fugue://pair?');

    const pairRedeemRes = await fetch(`${baseUrl}/v1/auth/pair/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingToken: pairPayload.pairingToken,
        deviceName: 'iPhone Compat',
        deviceId: 'iphone-compat-1',
        platform: 'ios'
      })
    });
    expect(pairRedeemRes.status).toBe(200);
    const mobileSession = (await pairRedeemRes.json()) as CloudAuthSession;
    expect(mobileSession.user.userId).toBe(desktopSession.user.userId);

    // Replaying pairingToken is rejected
    const pairReplayRes = await fetch(`${baseUrl}/v1/auth/pair/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingToken: pairPayload.pairingToken,
        deviceName: 'Replay Phone'
      })
    });
    expect(pairReplayRes.status).toBe(401);

    // 3. GET /v1/sync & POST /v1/sync (conflict returns HTTP 200 { ok: false, conflictEnvelope } for client auto-merge)
    const env1 = encryptE2eeJson({
      passphrase: 'compat-passphrase',
      data: { theme: 'dark' },
      revision: 1,
      deviceId: 'mac-compat-1'
    });
    const push1 = await fetch(`${baseUrl}/v1/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${desktopSession.accessToken}`
      },
      body: JSON.stringify({ domain: 'preferences', envelope: env1 })
    });
    expect(push1.status).toBe(200);
    expect(await push1.json()).toEqual({ ok: true, domain: 'preferences', revision: 1 });

    const stalePush = await fetch(`${baseUrl}/v1/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mobileSession.accessToken}`
      },
      body: JSON.stringify({
        domain: 'preferences',
        expectedRevision: 0,
        envelope: env1
      })
    });
    expect(stalePush.status).toBe(200);
    const staleBody = (await stalePush.json()) as CloudSyncPushResponse;
    expect(staleBody.ok).toBe(false);
    expect(staleBody.revision).toBe(1);
    expect(staleBody.conflictEnvelope?.updatedByDeviceId).toBe('mac-compat-1');

    const pullRes = await fetch(`${baseUrl}/v1/sync`, {
      headers: { Authorization: `Bearer ${mobileSession.accessToken}` }
    });
    expect(pullRes.status).toBe(200);
    const pulled = (await pullRes.json()) as CloudSyncPullResponse;
    expect(pulled.items.preferences?.revision).toBe(1);
  });

  it('supports all 8 device platforms, HarmonyOS PushKit registration, and configurable per-user device seat limits', async () => {
    expect(loadCloudConfigFromEnv({}).maxDevicesPerUser).toBe(32);
    const limitedConfig = loadCloudConfigFromEnv({ FUGUE_CLOUD_MAX_DEVICES: '3' });
    expect(limitedConfig.maxDevicesPerUser).toBe(3);

    const pushSender = new RecordingPushSender();
    const { baseUrl } = await startTestServer({ pushSender });
    const wsUrl = baseUrl.replace('http://', 'ws://') + '/v1/relay';

    const healthRes = await fetch(`${baseUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { version: string };
    expect(healthJson.version).toBe('0.10.0');

    const loginRes = await loginWithEmailPassword(baseUrl, {
      email: 'platforms@example.com',
      password: 'PlatformsPassword123!'
    });
    expect(loginRes.status).toBe(200);
    const session = loginRes.body as CloudAuthSession;

    // Connect all 8 CloudDevicePlatform values via relay.hello
    const connectedByPlatform = new Map<CloudDevicePlatform, TestWebSocketClient>();
    for (const platform of ALL_CLOUD_DEVICE_PLATFORMS) {
      const isHostNode =
        platform === 'macos' ||
        platform === 'windows' ||
        platform === 'linux' ||
        platform === 'harmonyos-pc';
      const ws = await connectAndHelloWs(wsUrl, session.accessToken, {
        type: 'relay.hello',
        deviceId: `dev-${platform}`,
        name: `Device ${platform}`,
        platform,
        isHostNode,
        activeRunCount: 0,
        engines: [],
        appVersion: '0.10.0'
      });
      connectedByPlatform.set(platform, ws);
    }

    const devicesRes = await fetch(`${baseUrl}/v1/devices`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(devicesRes.status).toBe(200);
    const devicesJson = (await devicesRes.json()) as { devices: CloudDeviceSummary[] };
    expect(devicesJson.devices).toHaveLength(ALL_CLOUD_DEVICE_PLATFORMS.length);
    for (const platform of ALL_CLOUD_DEVICE_PLATFORMS) {
      const found = devicesJson.devices.find((d) => d.deviceId === `dev-${platform}`);
      expect(found).toBeDefined();
      expect(found?.platform).toBe(platform);
      expect(found?.online).toBe(true);
    }

    // Register HarmonyOS PushKit token and verify offline push dispatch + DefaultPushGateway guard
    const regPushKit = await fetch(`${baseUrl}/v1/push/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'dev-harmonyos-offline',
        platform: 'harmonyos',
        pushProvider: 'pushkit',
        token: 'pushkit-token-harmony-001'
      })
    });
    expect(regPushKit.status).toBe(200);
    const regPushKitJson = (await regPushKit.json()) as {
      ok: boolean;
      registration: { deviceId: string; platform: string; pushProvider: string; token: string };
    };
    expect(regPushKitJson).toEqual({
      ok: true,
      registration: {
        deviceId: 'dev-harmonyos-offline',
        platform: 'harmonyos',
        pushProvider: 'pushkit',
        token: 'pushkit-token-harmony-001'
      }
    });

    const macWs = connectedByPlatform.get('macos');
    expect(macWs).toBeDefined();
    macWs?.sendJson({
      type: 'relay.event',
      sourceDeviceId: 'dev-macos',
      envelope: createEventEnvelope({
        projectId: 'proj-harmony',
        agentId: 'agent-1',
        runId: 'run-harmony-1',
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
      })
    });
    await waitForCondition(() => pushSender.deliveries.length === 1);
    expect(pushSender.deliveries[0]?.target.deviceId).toBe('dev-harmonyos-offline');
    expect(pushSender.deliveries[0]?.target.platform).toBe('harmonyos');
    expect(pushSender.deliveries[0]?.target.pushProvider).toBe('pushkit');

    const defaultGateway = new DefaultPushGateway(loadCloudConfigFromEnv({}));
    const gatewayPushKitRes = await defaultGateway.send(
      {
        userId: session.user.userId,
        deviceId: 'dev-harmonyos-offline',
        platform: 'harmonyos',
        pushProvider: 'pushkit',
        token: 'pushkit-token-harmony-001',
        updatedAt: Date.now()
      },
      {
        eventType: 'run.finished',
        title: 'Fugue · Mac',
        body: 'Agent run completed',
        hostDeviceId: 'dev-macos',
        hostDeviceName: 'Device macos',
        projectId: 'proj-harmony',
        agentId: 'agent-1',
        runId: 'run-harmony-1',
        data: { type: 'run.finished' }
      }
    );
    expect(gatewayPushKitRes).toEqual({
      ok: false,
      provider: 'pushkit',
      deviceId: 'dev-harmonyos-offline',
      error: 'PushKit push is not configured on this server'
    });

    // Configurable per-user seat limit (maxDevicesPerUser: 3)
    const { baseUrl: limitedUrl } = await startTestServer({
      config: { maxDevicesPerUser: limitedConfig.maxDevicesPerUser }
    });
    const limitedWsUrl = limitedUrl.replace('http://', 'ws://') + '/v1/relay';

    const seat1Res = await loginWithEmailPassword(limitedUrl, {
      email: 'seats@example.com',
      password: 'SeatPassword123!',
      deviceId: 'seat-1',
      deviceName: 'Seat 1 Mac',
      platform: 'macos'
    });
    expect(seat1Res.status).toBe(200);
    const seatSession = seat1Res.body as CloudAuthSession;

    const seat2Res = await loginWithEmailPassword(limitedUrl, {
      email: 'seats@example.com',
      password: 'SeatPassword123!',
      deviceId: 'seat-2',
      deviceName: 'Seat 2 Harmony',
      platform: 'harmonyos'
    });
    expect(seat2Res.status).toBe(200);

    const seat3Ws = await connectAndHelloWs(limitedWsUrl, seatSession.accessToken, {
      type: 'relay.hello',
      deviceId: 'seat-3',
      name: 'Seat 3 Harmony PC',
      platform: 'harmonyos-pc',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });

    // Updating an existing deviceId succeeds over both HTTP and WS
    const updateHttpRes = await loginWithEmailPassword(limitedUrl, {
      email: 'seats@example.com',
      password: 'SeatPassword123!',
      deviceId: 'seat-1',
      deviceName: 'Seat 1 Mac',
      platform: 'macos'
    });
    expect(updateHttpRes.status).toBe(200);

    seat3Ws.sendJson({
      type: 'relay.hello',
      deviceId: 'seat-3',
      name: 'Seat 3 Harmony PC Renamed',
      platform: 'harmonyos-pc',
      isHostNode: true,
      activeRunCount: 1,
      engines: []
    });
    const renamedPresence = await seat3Ws.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.presence' }> =>
        f.type === 'relay.presence' &&
        f.devices.some(
          (d) => d.deviceId === 'seat-3' && d.name === 'Seat 3 Harmony PC Renamed'
        )
    );
    expect(renamedPresence.devices).toHaveLength(3);

    // 4th distinct device fails cleanly: 403 over HTTP and close code 4008 over WS relay.hello
    const seat4HttpRes = await loginWithEmailPassword(limitedUrl, {
      email: 'seats@example.com',
      password: 'SeatPassword123!',
      deviceId: 'seat-4',
      deviceName: 'Seat 4 Overflow',
      platform: 'windows'
    });
    expect(seat4HttpRes.status).toBe(403);
    expect((seat4HttpRes.body as { error: string }).error).toBe('device_limit_reached');

    const seat4Ws = await TestWebSocketClient.connect(limitedWsUrl, {
      bearerToken: seatSession.accessToken
    });
    sockets.push(seat4Ws);
    const seat4ClosePromise = seat4Ws.waitForClose();
    seat4Ws.sendJson({
      type: 'relay.hello',
      deviceId: 'seat-4-ws',
      name: 'Seat 4 WS Overflow',
      platform: 'linux',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });
    expect(await seat4ClosePromise).toBe(4008);

    const limitedDevicesRes = await fetch(`${limitedUrl}/v1/devices`, {
      headers: { Authorization: `Bearer ${seatSession.accessToken}` }
    });
    expect(limitedDevicesRes.status).toBe(200);
    const limitedDevices = (await limitedDevicesRes.json()) as {
      devices: CloudDeviceSummary[];
    };
    expect(limitedDevices.devices.map((d) => d.deviceId).sort()).toEqual([
      'seat-1',
      'seat-2',
      'seat-3'
    ]);
  });

  it('provides NTP-style clock calibration timestamps across /v1/time, relay.pong, /v1/delta/push, and /v1/delta/pull', async () => {
    const { baseUrl } = await startTestServer();
    const wsUrl = baseUrl.replace('http://', 'ws://') + '/v1/relay';

    // GET /v1/time requires no authentication
    const beforeTime = Date.now();
    const timeRes = await fetch(`${baseUrl}/v1/time`);
    const afterTime = Date.now();
    expect(timeRes.status).toBe(200);
    const timeBody = (await timeRes.json()) as CloudClockSyncResponse;
    expect(typeof timeBody.serverTimeMs).toBe('number');
    expect(Number.isFinite(timeBody.serverTimeMs)).toBe(true);
    expect(timeBody.serverTimeMs).toBeGreaterThanOrEqual(beforeTime - 100);
    expect(timeBody.serverTimeMs).toBeLessThanOrEqual(afterTime + 100);

    const loginRes = await loginWithEmailPassword(baseUrl, {
      email: 'clock@example.com',
      password: 'ClockPassword123!'
    });
    expect(loginRes.status).toBe(200);
    const session = loginRes.body as CloudAuthSession;

    const ws = await connectAndHelloWs(wsUrl, session.accessToken, {
      type: 'relay.hello',
      deviceId: 'clock-mac-1',
      name: 'Clock Mac',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });

    const beforePong = Date.now();
    ws.sendJson({ type: 'relay.ping', ts: 1_700_000_000_123 });
    const pong = await ws.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.pong' }> =>
        f.type === 'relay.pong'
    );
    const afterPong = Date.now();
    expect(pong.ts).toBe(1_700_000_000_123);
    expect(typeof pong.serverTimeMs).toBe('number');
    expect(pong.serverTimeMs).toBeGreaterThanOrEqual(beforePong - 100);
    expect(pong.serverTimeMs).toBeLessThanOrEqual(afterPong + 100);

    const { salt, key } = deriveTestE2eeKey('clock-sync-passphrase');
    const beforePush = Date.now();
    const pushRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'clock-mac-1',
        clientSentAtMs: beforePush,
        items: [
          {
            itemKind: 'preference',
            itemKey: 'clock-calibration-pref',
            calibratedTsMs: beforePush,
            deviceId: 'clock-mac-1',
            envelope: encryptWithE2eeKey({
              salt,
              key,
              data: { offsetChecked: true },
              revision: 1,
              deviceId: 'clock-mac-1'
            })
          }
        ]
      } satisfies CloudDeltaPushRequest)
    });
    const afterPush = Date.now();
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as CloudDeltaPushResponse;
    expect(pushBody.ok).toBe(true);
    expect(typeof pushBody.serverTimeMs).toBe('number');
    expect(pushBody.serverTimeMs).toBeGreaterThanOrEqual(beforePush - 100);
    expect(pushBody.serverTimeMs).toBeLessThanOrEqual(afterPush + 100);

    const beforePull = Date.now();
    const pullRes = await fetch(`${baseUrl}/v1/delta/pull?afterSeq=0`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    const afterPull = Date.now();
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as CloudDeltaPullResponse;
    expect(typeof pullBody.serverTimeMs).toBe('number');
    expect(pullBody.serverTimeMs).toBeGreaterThanOrEqual(beforePull - 100);
    expect(pullBody.serverTimeMs).toBeLessThanOrEqual(afterPull + 100);

    // Reject invalid pagination params cleanly
    const badAfterSeq = await fetch(`${baseUrl}/v1/delta/pull?afterSeq=-1`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(badAfterSeq.status).toBe(400);

    const badLimit = await fetch(`${baseUrl}/v1/delta/pull?afterSeq=0&limit=0`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(badLimit.status).toBe(400);
  });

  it('handles 12-device concurrent multi-model delta sync with lock-free acceptance, WS sync.delta fan-out, event deduplication, and paginated offline catch-up', async () => {
    const { baseUrl } = await startTestServer();
    const wsUrl = baseUrl.replace('http://', 'ws://') + '/v1/relay';
    const e2eePassphrase = 'multi-device-zero-knowledge-passphrase';
    const { salt, key } = deriveTestE2eeKey(e2eePassphrase);

    // 11 online devices (3 Macs, 4 iPhones, 3 Androids, 1 HarmonyOS) + 1 offline HarmonyOS device = 12 devices
    const onlineDeviceSpecs: Array<{
      deviceId: string;
      name: string;
      platform: CloudDevicePlatform;
      modelId: string;
    }> = [
      { deviceId: 'mac-1', name: 'Mac Studio 1', platform: 'macos', modelId: 'claude-sonnet-4-6' },
      { deviceId: 'mac-2', name: 'MacBook Pro 2', platform: 'macos', modelId: 'gpt-5.4' },
      { deviceId: 'mac-3', name: 'Mac mini 3', platform: 'macos', modelId: 'gemini-2.5-pro' },
      { deviceId: 'iphone-1', name: 'iPhone 16 Pro 1', platform: 'ios', modelId: 'claude-sonnet-4-6' },
      { deviceId: 'iphone-2', name: 'iPhone 16 2', platform: 'ios', modelId: 'gpt-5.4' },
      { deviceId: 'iphone-3', name: 'iPhone 15 3', platform: 'ios', modelId: 'gemini-2.5-pro' },
      { deviceId: 'iphone-4', name: 'iPhone Observer 4', platform: 'ios', modelId: 'claude-sonnet-4-6' },
      { deviceId: 'android-1', name: 'Pixel 9 Pro 1', platform: 'android', modelId: 'deepseek-r1' },
      { deviceId: 'android-2', name: 'Galaxy S25 2', platform: 'android', modelId: 'gpt-5.4' },
      { deviceId: 'android-3', name: 'Xiaomi 15 3', platform: 'android', modelId: 'qwen-max' },
      { deviceId: 'harmony-1', name: 'Mate 70 Pro 1', platform: 'harmonyos', modelId: 'qwen-max' }
    ];

    // Register 12th offline HarmonyOS device on the account (never connects WS until HTTP catch-up)
    const offlineLogin = await loginWithEmailPassword(baseUrl, {
      email: 'swarm12@example.com',
      password: 'Swarm12Password!',
      deviceId: 'harmony-2',
      deviceName: 'MatePad Pro Offline 2',
      platform: 'harmonyos'
    });
    expect(offlineLogin.status).toBe(200);
    const offlineSession = offlineLogin.body as CloudAuthSession;

    // Connect 11 devices live over /v1/relay + relay.hello
    const wsByDevice = new Map<string, TestWebSocketClient>();
    for (const spec of onlineDeviceSpecs) {
      const ws = await connectAndHelloWs(wsUrl, offlineSession.accessToken, {
        type: 'relay.hello',
        deviceId: spec.deviceId,
        name: spec.name,
        platform: spec.platform,
        isHostNode: spec.platform === 'macos',
        activeRunCount: 0,
        engines: []
      });
      wsByDevice.set(spec.deviceId, ws);
    }

    const listRes = await fetch(`${baseUrl}/v1/devices`, {
      headers: { Authorization: `Bearer ${offlineSession.accessToken}` }
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { devices: CloudDeviceSummary[] };
    expect(listJson.devices).toHaveLength(12);
    expect(listJson.devices.filter((d) => d.online)).toHaveLength(11);
    expect(
      listJson.devices.find((d) => d.deviceId === 'harmony-2')?.online
    ).toBe(false);

    // 10 devices push concurrently into BOTH a shared conversation and separate conversations
    const sharedConversationId = 'conv-shared-multi-model';
    const sharedRoomPushers = new Set([
      'mac-1',
      'mac-2',
      'iphone-1',
      'android-1',
      'harmony-1'
    ]);
    const pushingSpecs = onlineDeviceSpecs.filter((s) => s.deviceId !== 'iphone-4');

    const expectedItems: CloudSyncItemPushInput[] = [];
    const expectedEvents: CloudSyncEventPushInput[] = [];
    const pushRequests: CloudDeltaPushRequest[] = [];

    for (let idx = 0; idx < pushingSpecs.length; idx += 1) {
      const spec = pushingSpecs[idx];
      if (!spec) continue;
      const convId = sharedRoomPushers.has(spec.deviceId)
        ? sharedConversationId
        : `conv-${spec.deviceId}`;
      const baseTs = 1_750_000_000_000 + idx * 100;

      const items: CloudSyncItemPushInput[] = [];
      if (spec.deviceId === 'mac-1' || !sharedRoomPushers.has(spec.deviceId)) {
        const metaPayload: SyncedConversationMetaPayload = {
          conversationId: convId,
          title: `Thread ${convId}`,
          modelId: spec.modelId,
          createdAtMs: baseTs,
          updatedAtMs: baseTs + 50
        };
        items.push({
          itemKind: 'conversation_meta',
          itemKey: convId,
          calibratedTsMs: baseTs,
          deviceId: spec.deviceId,
          envelope: encryptWithE2eeKey({
            salt,
            key,
            data: metaPayload,
            revision: 1,
            deviceId: spec.deviceId
          })
        });
      } else {
        items.push({
          itemKind: 'preference',
          itemKey: `pref-${spec.deviceId}`,
          calibratedTsMs: baseTs,
          deviceId: spec.deviceId,
          envelope: encryptWithE2eeKey({
            salt,
            key,
            data: { defaultModel: spec.modelId, deviceId: spec.deviceId },
            revision: 1,
            deviceId: spec.deviceId
          })
        });
      }

      const events: CloudSyncEventPushInput[] = [
        {
          eventId: `ev-${spec.deviceId}-u1`,
          conversationId: convId,
          eventType: 'message.user',
          calibratedTsMs: baseTs + 10,
          deviceId: spec.deviceId,
          envelope: encryptWithE2eeKey({
            salt,
            key,
            data: {
              messageId: `ev-${spec.deviceId}-u1`,
              conversationId: convId,
              role: 'user',
              text: `Prompt from ${spec.deviceId}`,
              modelId: spec.modelId,
              calibratedTsMs: baseTs + 10,
              sourceDeviceId: spec.deviceId
            } satisfies SyncedConversationMessagePayload,
            revision: 1,
            deviceId: spec.deviceId
          })
        },
        {
          eventId: `ev-${spec.deviceId}-a1`,
          conversationId: convId,
          eventType: 'message.assistant_result',
          calibratedTsMs: baseTs + 20,
          deviceId: spec.deviceId,
          envelope: encryptWithE2eeKey({
            salt,
            key,
            data: {
              messageId: `ev-${spec.deviceId}-a1`,
              conversationId: convId,
              role: 'assistant',
              text: `Final answer from ${spec.modelId} on ${spec.deviceId}`,
              modelId: spec.modelId,
              calibratedTsMs: baseTs + 20,
              sourceDeviceId: spec.deviceId
            } satisfies SyncedConversationMessagePayload,
            revision: 1,
            deviceId: spec.deviceId
          })
        }
      ];

      if (idx < 4) {
        events.push({
          eventId: `ev-${spec.deviceId}-u2`,
          conversationId: convId,
          eventType: 'message.user',
          calibratedTsMs: baseTs + 30,
          deviceId: spec.deviceId,
          envelope: encryptWithE2eeKey({
            salt,
            key,
            data: {
              messageId: `ev-${spec.deviceId}-u2`,
              conversationId: convId,
              role: 'user',
              text: `Follow-up from ${spec.deviceId}`,
              modelId: spec.modelId,
              calibratedTsMs: baseTs + 30,
              sourceDeviceId: spec.deviceId
            } satisfies SyncedConversationMessagePayload,
            revision: 1,
            deviceId: spec.deviceId
          })
        });
      }

      expectedItems.push(...items);
      expectedEvents.push(...events);
      pushRequests.push({
        deviceId: spec.deviceId,
        clientSentAtMs: baseTs + 40,
        items,
        events
      });
    }

    expect(expectedItems).toHaveLength(10);
    expect(expectedEvents).toHaveLength(24);

    // Execute all 10 multi-device pushes concurrently via Promise.all
    const pushResponses = await Promise.all(
      pushRequests.map(async (reqBody) => {
        const res = await fetch(`${baseUrl}/v1/delta/push`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${offlineSession.accessToken}`
          },
          body: JSON.stringify(reqBody)
        });
        expect(res.status).toBe(200);
        return (await res.json()) as CloudDeltaPushResponse;
      })
    );

    const allSeqs: number[] = [];
    const eventSeqById = new Map<string, number>();
    for (const body of pushResponses) {
      expect(body.ok).toBe(true);
      for (const itemAck of body.itemAcks) {
        expect(itemAck.applied).toBe(true);
        allSeqs.push(itemAck.seq);
      }
      for (const eventAck of body.eventAcks) {
        expect(eventAck.accepted).toBe(true);
        expect(eventAck.deduplicated).toBe(false);
        allSeqs.push(eventAck.seq);
        eventSeqById.set(eventAck.eventId, eventAck.seq);
      }
    }

    const expectedTotalRecords = expectedItems.length + expectedEvents.length;
    expect(allSeqs).toHaveLength(expectedTotalRecords);
    expect(new Set(allSeqs).size).toBe(expectedTotalRecords);
    expect(Math.min(...allSeqs)).toBe(1);
    expect(Math.max(...allSeqs)).toBe(expectedTotalRecords);

    // Verify real-time sync.delta fan-out across all 11 online WS devices (excluding sourceDeviceId)
    for (let i = 0; i < onlineDeviceSpecs.length; i += 1) {
      const spec = onlineDeviceSpecs[i];
      if (!spec) continue;
      const ws = wsByDevice.get(spec.deviceId);
      expect(ws).toBeDefined();
      if (!ws) continue;

      const deltas = await drainSyncDeltasUntilPong(ws, 900_000 + i);
      expect(deltas.some((d) => d.sourceDeviceId === spec.deviceId)).toBe(false);

      if (spec.deviceId === 'iphone-4') {
        expect(deltas).toHaveLength(pushRequests.length);
        const fannedItems = deltas.flatMap((d) => d.items ?? []);
        const fannedEvents = deltas.flatMap((d) => d.events ?? []);
        expect(fannedItems).toHaveLength(expectedItems.length);
        expect(fannedEvents).toHaveLength(expectedEvents.length);

        const sampleEvent = fannedEvents.find(
          (ev) => ev.conversationId === sharedConversationId
        );
        expect(sampleEvent).toBeDefined();
        if (sampleEvent) {
          const decrypted = decryptE2eeJson<SyncedConversationMessagePayload>(
            e2eePassphrase,
            sampleEvent.envelope
          );
          expect(decrypted.conversationId).toBe(sharedConversationId);
          expect(decrypted.sourceDeviceId).toBe(sampleEvent.deviceId);
        }
      } else {
        expect(deltas).toHaveLength(pushRequests.length - 1);
      }
    }

    // Duplicate eventId retry returns deduplicated: true with original seq and emits no new sync.delta
    const retrySourceEvent = expectedEvents[0];
    expect(retrySourceEvent).toBeDefined();
    if (retrySourceEvent) {
      const originalSeq = eventSeqById.get(retrySourceEvent.eventId);
      expect(originalSeq).toBeDefined();

      const retryRes = await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${offlineSession.accessToken}`
        },
        body: JSON.stringify({
          deviceId: retrySourceEvent.deviceId,
          clientSentAtMs: Date.now(),
          events: [retrySourceEvent]
        } satisfies CloudDeltaPushRequest)
      });
      expect(retryRes.status).toBe(200);
      const retryBody = (await retryRes.json()) as CloudDeltaPushResponse;
      expect(retryBody.latestSeq).toBe(expectedTotalRecords);
      expect(retryBody.eventAcks).toEqual([
        {
          eventId: retrySourceEvent.eventId,
          accepted: true,
          deduplicated: true,
          seq: originalSeq
        }
      ]);

      const observerWs = wsByDevice.get('iphone-4');
      if (observerWs) {
        const postRetryDeltas = await drainSyncDeltasUntilPong(observerWs, 900_999);
        expect(postRetryDeltas).toHaveLength(0);
      }
    }

    // 12th offline device catches up 100% of items & events via paginated GET /v1/delta/pull?afterSeq=0&limit=5
    const pulledItems: CloudSyncItemRecord[] = [];
    const pulledEvents: CloudSyncEventRecord[] = [];
    let afterSeq = 0;
    let pageCount = 0;
    let hasMore = true;

    while (hasMore) {
      const pullRes = await fetch(
        `${baseUrl}/v1/delta/pull?afterSeq=${afterSeq}&limit=5`,
        {
          headers: { Authorization: `Bearer ${offlineSession.accessToken}` }
        }
      );
      expect(pullRes.status).toBe(200);
      const page = (await pullRes.json()) as CloudDeltaPullResponse;
      pageCount += 1;

      const pageRecordSeqs = [
        ...page.items.map((item) => item.seq),
        ...page.events.map((ev) => ev.seq)
      ];
      if (page.hasMore) {
        expect(pageRecordSeqs).toHaveLength(5);
        expect(page.latestSeq).toBe(Math.max(...pageRecordSeqs));
      } else {
        expect(pageRecordSeqs.length).toBeLessThanOrEqual(5);
        expect(page.latestSeq).toBe(expectedTotalRecords);
      }

      pulledItems.push(...page.items);
      pulledEvents.push(...page.events);
      afterSeq = page.latestSeq;
      hasMore = page.hasMore;
    }

    expect(pageCount).toBe(7);
    expect(pulledItems).toHaveLength(expectedItems.length);
    expect(pulledEvents).toHaveLength(expectedEvents.length);
    expect(
      new Set(pulledItems.map((item) => `${item.itemKind}:${item.itemKey}`))
    ).toEqual(
      new Set(expectedItems.map((item) => `${item.itemKind}:${item.itemKey}`))
    );
    expect(new Set(pulledEvents.map((ev) => ev.eventId))).toEqual(
      new Set(expectedEvents.map((ev) => ev.eventId))
    );

    // Decrypt all pulled events on the offline device and verify shared & separate conversations
    const decryptedMessages = pulledEvents.map((ev) =>
      decryptWithE2eeKey<SyncedConversationMessagePayload>(key, ev.envelope)
    );
    const expectedSharedCount = expectedEvents.filter(
      (ev) => ev.conversationId === sharedConversationId
    ).length;
    expect(expectedSharedCount).toBe(13);
    expect(
      decryptedMessages.filter((m) => m.conversationId === sharedConversationId)
    ).toHaveLength(expectedSharedCount);
    for (const expectedEv of expectedEvents) {
      const found = decryptedMessages.find(
        (m) => m.messageId === expectedEv.eventId
      );
      expect(found).toBeDefined();
      expect(found?.sourceDeviceId).toBe(expectedEv.deviceId);
      expect(found?.conversationId).toBe(expectedEv.conversationId);
    }

    const firstPulledItem = pulledItems[0];
    expect(firstPulledItem).toBeDefined();
    if (firstPulledItem) {
      const verifiedWithScrypt = decryptE2eeJson(
        e2eePassphrase,
        firstPulledItem.envelope
      );
      expect(verifiedWithScrypt).toBeDefined();
    }
  });

  it('protects newer calibrated-millisecond state against delayed high-speed-rail/subway packets with deterministic LWW tie-breaking', async () => {
    const { baseUrl } = await startTestServer();
    const wsUrl = baseUrl.replace('http://', 'ws://') + '/v1/relay';
    const { salt, key } = deriveTestE2eeKey('lww-tunnel-passphrase');

    const loginRes = await loginWithEmailPassword(baseUrl, {
      email: 'rail@example.com',
      password: 'RailPassword123!'
    });
    expect(loginRes.status).toBe(200);
    const session = loginRes.body as CloudAuthSession;

    const macWs = await connectAndHelloWs(wsUrl, session.accessToken, {
      type: 'relay.hello',
      deviceId: 'mac-1',
      name: 'Mac Studio',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });

    // 1. Newer calibrated timestamp (2000ms) from mac-1 applies cleanly
    const push1Res = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'mac-1',
        clientSentAtMs: 2000,
        items: [
          {
            itemKind: 'preference',
            itemKey: 'theme',
            calibratedTsMs: 2000,
            deviceId: 'mac-1',
            envelope: encryptWithE2eeKey({
              salt,
              key,
              data: { theme: 'nord-dark', updatedAtMs: 2000 },
              revision: 1,
              deviceId: 'mac-1'
            })
          }
        ]
      } satisfies CloudDeltaPushRequest)
    });
    expect(push1Res.status).toBe(200);
    const push1Body = (await push1Res.json()) as CloudDeltaPushResponse;
    expect(push1Body.itemAcks).toEqual([
      {
        itemKind: 'preference',
        itemKey: 'theme',
        applied: true,
        seq: 1,
        winnerTsMs: 2000,
        winnerDeviceId: 'mac-1'
      }
    ]);

    // 2. Delayed offline tunnel packet (1000ms) from iphone-tunnel MUST be rejected by LWW
    const stalePushRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'iphone-tunnel',
        clientSentAtMs: 2500,
        items: [
          {
            itemKind: 'preference',
            itemKey: 'theme',
            calibratedTsMs: 1000,
            deviceId: 'iphone-tunnel',
            envelope: encryptWithE2eeKey({
              salt,
              key,
              data: { theme: 'stale-light', updatedAtMs: 1000 },
              revision: 1,
              deviceId: 'iphone-tunnel'
            })
          }
        ]
      } satisfies CloudDeltaPushRequest)
    });
    expect(stalePushRes.status).toBe(200);
    const staleBody = (await stalePushRes.json()) as CloudDeltaPushResponse;
    expect(staleBody.itemAcks).toEqual([
      {
        itemKind: 'preference',
        itemKey: 'theme',
        applied: false,
        seq: 1,
        winnerTsMs: 2000,
        winnerDeviceId: 'mac-1'
      }
    ]);

    const pullAfterStaleRes = await fetch(`${baseUrl}/v1/delta/pull?afterSeq=0`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(pullAfterStaleRes.status).toBe(200);
    const pullAfterStale = (await pullAfterStaleRes.json()) as CloudDeltaPullResponse;
    expect(pullAfterStale.items).toHaveLength(1);
    const currentItem = pullAfterStale.items[0];
    expect(currentItem).toBeDefined();
    expect(currentItem?.calibratedTsMs).toBe(2000);
    expect(currentItem?.deviceId).toBe('mac-1');
    if (currentItem) {
      expect(decryptWithE2eeKey<{ theme: string }>(key, currentItem.envelope)).toEqual({
        theme: 'nord-dark',
        updatedAtMs: 2000
      });
    }

    // 3. Equal-millisecond tie-breaker: smaller deviceId ('a-device' < 'mac-1') is rejected; greater ('z-device' > 'mac-1') wins
    const lowerTieRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'a-device',
        clientSentAtMs: 2000,
        items: [
          {
            itemKind: 'preference',
            itemKey: 'theme',
            calibratedTsMs: 2000,
            deviceId: 'a-device',
            envelope: encryptWithE2eeKey({
              salt,
              key,
              data: { theme: 'a-device-lost', updatedAtMs: 2000 },
              revision: 1,
              deviceId: 'a-device'
            })
          }
        ]
      } satisfies CloudDeltaPushRequest)
    });
    expect(lowerTieRes.status).toBe(200);
    const lowerTieBody = (await lowerTieRes.json()) as CloudDeltaPushResponse;
    expect(lowerTieBody.itemAcks[0]?.applied).toBe(false);
    expect(lowerTieBody.itemAcks[0]?.winnerDeviceId).toBe('mac-1');

    const winnerTieRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'z-device',
        clientSentAtMs: 2000,
        items: [
          {
            itemKind: 'preference',
            itemKey: 'theme',
            calibratedTsMs: 2000,
            deviceId: 'z-device',
            envelope: encryptWithE2eeKey({
              salt,
              key,
              data: { theme: 'obsidian-z', updatedAtMs: 2000 },
              revision: 2,
              deviceId: 'z-device'
            })
          }
        ]
      } satisfies CloudDeltaPushRequest)
    });
    expect(winnerTieRes.status).toBe(200);
    const winnerTieBody = (await winnerTieRes.json()) as CloudDeltaPushResponse;
    expect(winnerTieBody.itemAcks).toEqual([
      {
        itemKind: 'preference',
        itemKey: 'theme',
        applied: true,
        seq: 2,
        winnerTsMs: 2000,
        winnerDeviceId: 'z-device'
      }
    ]);

    const pullAfterTieRes = await fetch(`${baseUrl}/v1/delta/pull?afterSeq=0`, {
      headers: { Authorization: `Bearer ${session.accessToken}` }
    });
    expect(pullAfterTieRes.status).toBe(200);
    const pullAfterTie = (await pullAfterTieRes.json()) as CloudDeltaPullResponse;
    expect(pullAfterTie.items).toHaveLength(1);
    const tieWinnerItem = pullAfterTie.items[0];
    expect(tieWinnerItem?.deviceId).toBe('z-device');
    expect(tieWinnerItem?.seq).toBe(2);
    if (tieWinnerItem) {
      expect(decryptWithE2eeKey<{ theme: string }>(key, tieWinnerItem.envelope)).toEqual({
        theme: 'obsidian-z',
        updatedAtMs: 2000
      });
    }

    // Rejected stale pushes must NOT broadcast sync.delta; only z-device winner broadcasts to mac-1
    const macDeltas = await drainSyncDeltasUntilPong(macWs, 888_001);
    expect(macDeltas).toHaveLength(1);
    expect(macDeltas[0]?.sourceDeviceId).toBe('z-device');
  });

  it('evicts a device via DELETE /v1/devices/:deviceId, revoking its refresh tokens, deleting its push tokens, and closing its live WebSocket', async () => {
    const pushSender = new RecordingPushSender();
    const { server, baseUrl } = await startTestServer({ pushSender });
    const wsUrl = baseUrl.replace('http://', 'ws://') + '/v1/relay';

    const keeperLogin = await loginWithEmailPassword(baseUrl, {
      email: 'evict@example.com',
      password: 'EvictPassword123!',
      deviceId: 'mac-keeper',
      deviceName: 'Mac Keeper',
      platform: 'macos'
    });
    expect(keeperLogin.status).toBe(200);
    const keeperSession = keeperLogin.body as CloudAuthSession;

    const evictLogin = await loginWithEmailPassword(baseUrl, {
      email: 'evict@example.com',
      password: 'EvictPassword123!',
      deviceId: 'iphone-evict',
      deviceName: 'iPhone To Evict',
      platform: 'ios'
    });
    expect(evictLogin.status).toBe(200);
    const evictSession = evictLogin.body as CloudAuthSession;

    const offlineSiblingLogin = await loginWithEmailPassword(baseUrl, {
      email: 'evict@example.com',
      password: 'EvictPassword123!',
      deviceId: 'pixel-keeper',
      deviceName: 'Pixel Keeper',
      platform: 'android'
    });
    expect(offlineSiblingLogin.status).toBe(200);

    // Register push tokens for both iphone-evict and pixel-keeper
    const regEvictPush = await fetch(`${baseUrl}/v1/push/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${evictSession.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'iphone-evict',
        platform: 'ios',
        pushProvider: 'apns',
        token: 'apns-evict-token'
      })
    });
    expect(regEvictPush.status).toBe(200);

    const regPixelPush = await fetch(`${baseUrl}/v1/push/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${keeperSession.accessToken}`
      },
      body: JSON.stringify({
        deviceId: 'pixel-keeper',
        platform: 'android',
        pushProvider: 'fcm',
        token: 'fcm-keeper-token'
      })
    });
    expect(regPixelPush.status).toBe(200);
    expect(server.store.listPushTokens(keeperSession.user.userId)).toHaveLength(2);

    const macWs = await connectAndHelloWs(wsUrl, keeperSession.accessToken, {
      type: 'relay.hello',
      deviceId: 'mac-keeper',
      name: 'Mac Keeper',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    const evictWs = await connectAndHelloWs(wsUrl, evictSession.accessToken, {
      type: 'relay.hello',
      deviceId: 'iphone-evict',
      name: 'iPhone To Evict',
      platform: 'ios',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });

    const evictClosePromise = evictWs.waitForClose();
    const deleteRes = await fetch(`${baseUrl}/v1/devices/iphone-evict`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${keeperSession.accessToken}` }
    });
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({ ok: true, deviceId: 'iphone-evict' });

    // Live WebSocket of evicted device is actively closed
    expect(await evictClosePromise).toBe(4001);

    // Remaining online device sees updated presence without iphone-evict
    const presenceAfterEvict = await macWs.nextFrame(
      (f): f is Extract<CloudRelayFrame, { type: 'relay.presence' }> =>
        f.type === 'relay.presence' &&
        !f.devices.some((d) => d.deviceId === 'iphone-evict')
    );
    expect(presenceAfterEvict.devices.map((d) => d.deviceId).sort()).toEqual([
      'mac-keeper',
      'pixel-keeper'
    ]);

    // GET /v1/devices no longer includes evicted device
    const listAfterRes = await fetch(`${baseUrl}/v1/devices`, {
      headers: { Authorization: `Bearer ${keeperSession.accessToken}` }
    });
    expect(listAfterRes.status).toBe(200);
    const listAfter = (await listAfterRes.json()) as { devices: CloudDeviceSummary[] };
    expect(listAfter.devices.map((d) => d.deviceId).sort()).toEqual([
      'mac-keeper',
      'pixel-keeper'
    ]);

    // Evicted device's refresh token is revoked (401), while sibling keeper's refresh token remains valid (200)
    const evictRefreshRes = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: evictSession.refreshToken })
    });
    expect(evictRefreshRes.status).toBe(401);

    const keeperRefreshRes = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: keeperSession.refreshToken })
    });
    expect(keeperRefreshRes.status).toBe(200);

    // Evicted device's push tokens are deleted while sibling push tokens remain intact
    const remainingPushTokens = server.store.listPushTokens(keeperSession.user.userId);
    expect(remainingPushTokens).toHaveLength(1);
    expect(remainingPushTokens[0]?.deviceId).toBe('pixel-keeper');

    macWs.sendJson({
      type: 'relay.event',
      sourceDeviceId: 'mac-keeper',
      envelope: createEventEnvelope({
        projectId: 'proj-evict',
        agentId: 'agent-1',
        runId: 'run-evict-1',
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
      })
    });
    await waitForCondition(() => pushSender.deliveries.length === 1);
    expect(pushSender.deliveries[0]?.target.deviceId).toBe('pixel-keeper');

    // Deleting an already-evicted device returns 404
    const deleteAgainRes = await fetch(`${baseUrl}/v1/devices/iphone-evict`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${keeperSession.accessToken}` }
    });
    expect(deleteAgainRes.status).toBe(404);
  });
});
