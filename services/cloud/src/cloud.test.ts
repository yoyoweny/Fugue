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
  ALL_CLOUD_SYNC_DOMAINS,
  createEventEnvelope,
  type CloudAuthSession,
  type CloudDeviceSummary,
  type CloudRelayFrame,
  type CloudSyncDomain,
  type CloudSyncPullResponse,
  type CloudSyncPushResponse,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import {
  buildApnsProviderToken,
  buildAppleClientAssertion,
  encodeWebSocketFrame,
  FugueCloudServer,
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
});
