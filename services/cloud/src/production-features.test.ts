import { createCipheriv, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { CloudAuthSession, E2eeEncryptedEnvelope } from '@fugue/protocol';
import {
  encodeWebSocketFrame,
  FugueCloudServer,
  loadCloudConfigFromEnv,
  sendSmtpMail,
  type SqliteCloudStore
} from './index.js';

interface CapturedSmtpSession {
  commands: string[];
  rawWireData: string;
  rawData: string;
}

function makeDummyEnvelope(key: Buffer, value: unknown, deviceId: string, ts: number): E2eeEncryptedEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value), 'utf8')), cipher.final()]);
  return {
    version: 1,
    kdfSaltBase64: randomBytes(16).toString('base64'),
    ivBase64: iv.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    authTagBase64: cipher.getAuthTag().toString('base64'),
    keyFingerprint: 'fp_prod_test',
    revision: 1,
    updatedAt: ts,
    updatedByDeviceId: deviceId
  };
}

function decodeRfc2047Value(rawHeaderValue: string): string {
  const unfolded = rawHeaderValue.replace(/\r\n[ \t]+/g, '');
  const parts: string[] = [];
  const tokenRe = /=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(unfolded)) !== null) {
    parts.push(Buffer.from(match[1] ?? '', 'base64').toString('utf8'));
  }
  return parts.length > 0 ? parts.join('') : unfolded;
}

function startMockSmtpServer(options: {
  ehloCapabilities?: string[];
  expectedAuthPlain?: string;
  expectedAuthLoginUser?: string;
  expectedAuthLoginPass?: string;
  silent?: boolean;
} = {}): Promise<{
  port: number;
  sessions: CapturedSmtpSession[];
  close: () => Promise<void>;
}> {
  const sessions: CapturedSmtpSession[] = [];
  const openSockets = new Set<net.Socket>();
  const caps = options.ehloCapabilities ?? ['250-mock-smtp.example.com', '250-8BITMIME', '250 AUTH PLAIN LOGIN'];

  const server = net.createServer((socket) => {
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
    if (options.silent) {
      return;
    }

    const session: CapturedSmtpSession = {
      commands: [],
      rawWireData: '',
      rawData: ''
    };
    sessions.push(session);

    let buffer = '';
    let inData = false;
    let authLoginStep: 'user' | 'pass' | null = null;
    let loginUser = '';
    const wireLines: string[] = [];
    const dataLines: string[] = [];

    socket.write('220 mock-smtp.example.com ESMTP Service Ready\r\n');

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      while (true) {
        const idx = buffer.indexOf('\n');
        if (idx < 0) break;
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);

        if (inData) {
          if (line === '.') {
            inData = false;
            session.rawWireData = `${wireLines.join('\r\n')}\r\n`;
            session.rawData = `${dataLines.join('\r\n')}\r\n`;
            socket.write('250 2.0.0 Ok: queued\r\n');
            continue;
          }
          wireLines.push(line);
          dataLines.push(line.startsWith('..') ? line.slice(1) : line);
          continue;
        }

        if (authLoginStep === 'user') {
          loginUser = Buffer.from(line.trim(), 'base64').toString('utf8');
          authLoginStep = 'pass';
          socket.write('334 UGFzc3dvcmQ6\r\n');
          continue;
        }
        if (authLoginStep === 'pass') {
          const pass = Buffer.from(line.trim(), 'base64').toString('utf8');
          authLoginStep = null;
          if (
            options.expectedAuthLoginUser !== undefined &&
            (loginUser !== options.expectedAuthLoginUser || pass !== options.expectedAuthLoginPass)
          ) {
            socket.write('535 5.7.8 Authentication failed\r\n');
          } else {
            socket.write('235 2.7.0 Authentication successful\r\n');
          }
          continue;
        }

        session.commands.push(line);
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO ') || upper.startsWith('HELO ')) {
          socket.write(`${caps.join('\r\n')}\r\n`);
        } else if (upper.startsWith('AUTH PLAIN ')) {
          const b64 = line.slice('AUTH PLAIN '.length).trim();
          const decoded = Buffer.from(b64, 'base64').toString('utf8');
          if (options.expectedAuthPlain !== undefined && decoded !== options.expectedAuthPlain) {
            socket.write('535 5.7.8 Authentication failed\r\n');
          } else {
            socket.write('235 2.7.0 Authentication successful\r\n');
          }
        } else if (upper === 'AUTH LOGIN') {
          authLoginStep = 'user';
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          socket.write('250 2.1.0 Ok\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          socket.write('250 2.1.5 Ok\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('502 5.5.2 Error: command not recognized\r\n');
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind mock SMTP server'));
        return;
      }
      resolve({
        port: addr.port,
        sessions,
        close: () =>
          new Promise<void>((resClose) => {
            for (const s of openSockets) {
              s.destroy();
            }
            server.close(() => resClose());
          })
      });
    });
  });
}

function openSseStream(urlStr: string, token: string): Promise<{
  closedPromise: Promise<void>;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = httpRequest({
      hostname: parsed.hostname,
      port: Number(parsed.port),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream'
      }
    });
    req.on('response', (res) => {
      let settled = false;
      let markClosed!: () => void;
      const closedPromise = new Promise<void>((r) => {
        markClosed = () => {
          if (!settled) {
            settled = true;
            r();
          }
        };
      });
      res.on('end', markClosed);
      res.on('close', markClosed);
      res.on('error', markClosed);
      res.once('data', () => {
        resolve({
          closedPromise,
          close: () => req.destroy()
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function connectRelaySocket(wsUrl: string, token: string, hello: Record<string, unknown>): Promise<{
  closedPromise: Promise<void>;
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
        Authorization: `Bearer ${token}`
      }
    });
    req.on('upgrade', (_res, socket) => {
      let settled = false;
      let markClosed!: () => void;
      const closedPromise = new Promise<void>((r) => {
        markClosed = () => {
          if (!settled) {
            settled = true;
            r();
          }
        };
      });
      socket.on('end', markClosed);
      socket.on('close', markClosed);
      socket.on('error', markClosed);
      socket.once('data', () => {
        resolve({
          closedPromise,
          close: () => socket.destroy()
        });
      });
      socket.write(
        encodeWebSocketFrame(0x1, Buffer.from(JSON.stringify(hello), 'utf8'), {
          mask: true,
          maskKey: randomBytes(4)
        })
      );
    });
    req.on('error', reject);
    req.end();
  });
}

describe('Fugue Cloud Production Features (SMTP Native Client & Guideline 5.1.1(v) Account Deletion)', () => {
  const servers: FugueCloudServer[] = [];
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
    while (servers.length > 0) {
      await servers.pop()?.stop();
    }
  });

  it('delivers OTP email via native SMTP over loopback TCP (RFC 5322 headers, UTF-8 Chinese Subject, multipart text+html, AUTH PLAIN/LOGIN, dot-stuffing)', async () => {
    const mockSmtp = await startMockSmtpServer({
      ehloCapabilities: ['250-localhost', '250-8BITMIME', '250 AUTH PLAIN']
    });
    cleanups.push(() => mockSmtp.close());

    const srv = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'production',
        jwtSigningKey: 'smtp-e2e-signing-secret-0123456789abcdef',
        email: {
          fromAddress: 'Fugue Cloud <noreply@example.com>',
          smtpHost: '127.0.0.1',
          smtpPort: mockSmtp.port,
          smtpSecure: false,
          smtpEhloDomain: 'mail.example.com',
          // Must prefer smtpHost over resendApiKey & webhookUrl
          resendApiKey: 're_unused_should_not_be_called',
          webhookUrl: 'http://127.0.0.1:9/unused'
        }
      }
    });
    servers.push(srv);
    const info = await srv.start();

    const reqCodeRes = await fetch(`${info.baseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' })
    });
    expect(reqCodeRes.status).toBe(200);
    const reqJson = (await reqCodeRes.json()) as { ok: boolean; devCodeHint?: string };
    expect(reqJson.ok).toBe(true);
    expect(reqJson.devCodeHint).toBeUndefined();

    expect(mockSmtp.sessions).toHaveLength(1);
    const smtpSess = mockSmtp.sessions[0]!;
    expect(smtpSess.commands).toEqual([
      'EHLO mail.example.com',
      'MAIL FROM:<noreply@example.com>',
      'RCPT TO:<alice@example.com>',
      'DATA',
      'QUIT'
    ]);

    const rawMsg = smtpSess.rawData;
    const headerEnd = rawMsg.indexOf('\r\n\r\n');
    expect(headerEnd).toBeGreaterThan(0);
    const headersBlock = rawMsg.slice(0, headerEnd);
    expect(headersBlock).toContain('From: Fugue Cloud <noreply@example.com>');
    expect(headersBlock).toContain('To: alice@example.com');
    expect(headersBlock).toContain('Date: ');
    expect(headersBlock).toMatch(/^Message-ID: <[^@>]+@mail\.example\.com>$/m);
    expect(headersBlock).toContain('MIME-Version: 1.0');
    expect(headersBlock).toMatch(/Content-Type: multipart\/alternative; boundary="----=_FuguePart_[a-f0-9]+"/);

    const subjectMatch = /^Subject: (.+(?:\r\n[ \t]+.+)*)/m.exec(headersBlock);
    expect(subjectMatch).not.toBeNull();
    expect(headersBlock).toContain('Subject: =?UTF-8?B?');
    const decodedSubject = decodeRfc2047Value(subjectMatch![1]!);
    const otpMatch = /Fugue 验证码 \/ Verification Code: (\d{6})/.exec(decodedSubject);
    expect(otpMatch?.[1]).toMatch(/^\d{6}$/);
    const otpCode = otpMatch![1]!;

    expect(rawMsg).toContain('Content-Type: text/plain; charset=UTF-8');
    expect(rawMsg).toContain('Content-Type: text/html; charset=UTF-8');
    expect(rawMsg).toContain(`verification code is ${otpCode}`);
    expect(rawMsg).toContain(`<strong>${otpCode}</strong>`);

    // End-to-end verification using OTP parsed directly from SMTP payload
    const verifyRes = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        code: otpCode,
        deviceId: 'mac-smtp-test'
      })
    });
    expect(verifyRes.status).toBe(200);
    const authSession = (await verifyRes.json()) as CloudAuthSession;
    expect(authSession.user.email).toBe('alice@example.com');

    // Direct SMTP unit checks: AUTH PLAIN, AUTH LOGIN, dot-stuffing, timeout & config defaults
    const plainSmtp = await startMockSmtpServer({
      ehloCapabilities: ['250-smtp.example.org', '250 AUTH PLAIN'],
      expectedAuthPlain: '\0postmaster@example.org\0s3cr3t-pass'
    });
    cleanups.push(() => plainSmtp.close());
    await sendSmtpMail(
      {
        host: '127.0.0.1',
        port: plainSmtp.port,
        secure: false,
        user: 'postmaster@example.org',
        pass: 's3cr3t-pass',
        ehloDomain: 'example.org'
      },
      {
        from: 'Fugue <noreply@example.org>',
        to: 'bob@example.com',
        subject: '中文测试主题 Dot-Stuffing',
        text: 'line1\n.leading-dot\n..\nline3',
        html: '<p>.html-dot</p>'
      }
    );
    expect(plainSmtp.sessions[0]?.commands.some((c) => c.startsWith('AUTH PLAIN '))).toBe(true);
    expect(plainSmtp.sessions[0]?.rawWireData).toContain('\r\n..leading-dot\r\n...\r\n');
    expect(plainSmtp.sessions[0]?.rawData).toContain('\r\n.leading-dot\r\n..\r\n');

    const loginSmtp = await startMockSmtpServer({
      ehloCapabilities: ['250-smtp.example.org', '250 AUTH LOGIN'],
      expectedAuthLoginUser: 'mailer',
      expectedAuthLoginPass: 'login-secret'
    });
    cleanups.push(() => loginSmtp.close());
    await sendSmtpMail(
      {
        host: '127.0.0.1',
        port: loginSmtp.port,
        secure: false,
        user: 'mailer',
        pass: 'login-secret'
      },
      {
        from: 'noreply@example.org',
        to: 'bob@example.com',
        subject: 'AUTH LOGIN check',
        text: 'hello',
        html: '<p>hello</p>'
      }
    );
    expect(loginSmtp.sessions[0]?.commands).toContain('AUTH LOGIN');

    const silentSmtp = await startMockSmtpServer({ silent: true });
    cleanups.push(() => silentSmtp.close());
    await expect(
      sendSmtpMail(
        { host: '127.0.0.1', port: silentSmtp.port, timeoutMs: 120 },
        { from: 'a@example.com', to: 'b@example.com', subject: 'x', text: 't', html: '<p>t</p>' }
      )
    ).rejects.toThrow(/timed out/i);

    const parsedCfg = loadCloudConfigFromEnv({
      EMAIL_FROM: 'Fugue <noreply@example.org>',
      SMTP_HOST: '127.0.0.1'
    });
    expect(parsedCfg.email.smtpHost).toBe('127.0.0.1');
    expect(parsedCfg.email.smtpPort).toBe(25);
    expect(parsedCfg.email.smtpSecure).toBe(false);
    expect(parsedCfg.email.smtpEhloDomain).toBe('example.org');
    expect(parsedCfg.allowDevCodeHint).toBe(false);
  });

  it('atomically deletes all user data across all SQLite tables, closes WS/SSE sessions, and invalidates old tokens (401) on DELETE /v1/account', async () => {
    const srv = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        allowDevCodeHint: true,
        jwtSigningKey: 'delete-account-secret-0123456789abcdef'
      }
    });
    servers.push(srv);
    const info = await srv.start();
    const store = srv.store as SqliteCloudStore;

    // Require auth for DELETE /v1/account
    const unauthDelete = await fetch(`${info.baseUrl}/v1/account`, { method: 'DELETE' });
    expect(unauthDelete.status).toBe(401);

    const loginEmail = async (email: string, deviceId: string): Promise<CloudAuthSession> => {
      const codeRes = await fetch(`${info.baseUrl}/v1/auth/email/request-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const code = ((await codeRes.json()) as { devCodeHint: string }).devCodeHint;
      const verifyRes = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code, deviceId })
      });
      return (await verifyRes.json()) as CloudAuthSession;
    };

    const target = await loginEmail('target@example.com', 'target-mac');
    const survivor = await loginEmail('survivor@example.com', 'survivor-mac');
    const targetHeaders = {
      Authorization: `Bearer ${target.accessToken}`,
      'Content-Type': 'application/json'
    };
    const survivorHeaders = {
      Authorization: `Bearer ${survivor.accessToken}`,
      'Content-Type': 'application/json'
    };

    // Seed all user-owned SQLite tables for target AND survivor
    const encKey = randomBytes(32);
    const ts = Date.now();

    // Re-request OTP without verifying so email_otp_codes has an active row for target@example.com
    await fetch(`${info.baseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'target@example.com' })
    });
    // Also insert an linked OAuth identity row (simulating Sign in with Apple private relay alias)
    store.findOrLinkOAuthUser({
      provider: 'apple',
      subject: 'apple-sub-target',
      email: 'target@example.com',
      emailVerified: true,
      now: ts
    });

    expect(
      (
        await fetch(`${info.baseUrl}/v1/auth/pair/create`, {
          method: 'POST',
          headers: targetHeaders,
          body: JSON.stringify({ targetDeviceId: 'target-ios' })
        })
      ).status
    ).toBe(200);

    expect(
      (
        await fetch(`${info.baseUrl}/v1/push/register`, {
          method: 'POST',
          headers: targetHeaders,
          body: JSON.stringify({
            deviceId: 'target-ios',
            platform: 'ios',
            pushProvider: 'apns',
            token: 'apns-device-token-target'
          })
        })
      ).status
    ).toBe(200);

    expect(
      (
        await fetch(`${info.baseUrl}/v1/sync/push`, {
          method: 'POST',
          headers: targetHeaders,
          body: JSON.stringify({
            domain: 'preferences',
            envelope: makeDummyEnvelope(encKey, { theme: 'dark' }, 'target-mac', ts)
          })
        })
      ).status
    ).toBe(200);

    expect(
      (
        await fetch(`${info.baseUrl}/v1/sync/push`, {
          method: 'POST',
          headers: survivorHeaders,
          body: JSON.stringify({
            domain: 'preferences',
            envelope: makeDummyEnvelope(encKey, { theme: 'light' }, 'survivor-mac', ts)
          })
        })
      ).status
    ).toBe(200);

    expect(
      (
        await fetch(`${info.baseUrl}/v1/delta/push`, {
          method: 'POST',
          headers: targetHeaders,
          body: JSON.stringify({
            deviceId: 'target-mac',
            clientSentAtMs: ts,
            items: [
              {
                itemKind: 'conversation_state',
                itemKey: 'card:conv-target-1',
                calibratedTsMs: ts,
                deviceId: 'target-mac',
                envelope: makeDummyEnvelope(encKey, { goal: 'erase me' }, 'target-mac', ts)
              }
            ],
            events: [
              {
                eventId: 'evt-target-1',
                conversationId: 'conv-target-1',
                eventType: 'message.user',
                calibratedTsMs: ts,
                deviceId: 'target-mac',
                envelope: makeDummyEnvelope(encKey, { text: 'hello' }, 'target-mac', ts)
              }
            ]
          })
        })
      ).status
    ).toBe(200);

    // Connect live WebSocket + SSE for target
    const wsUrl = info.baseUrl.replace(/^http:/, 'ws:') + '/v1/relay';
    const targetWs = await connectRelaySocket(wsUrl, target.accessToken, {
      type: 'relay.hello',
      deviceId: 'target-mac',
      name: 'Target Mac',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    cleanups.push(() => targetWs.close());

    const targetSse = await openSseStream(
      `${info.baseUrl}/v1/relay/events?deviceId=target-mac`,
      target.accessToken
    );
    cleanups.push(() => targetSse.close());

    expect(srv.relayHub.getStats().connectedDevices).toBe(1);
    expect(srv.relayHub.getStats().sseSubscribers).toBe(1);

    // Execute Guideline 5.1.1(v) DELETE /v1/account
    const deleteRes = await fetch(`${info.baseUrl}/v1/account`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${target.accessToken}` }
    });
    expect(deleteRes.status).toBe(200);
    const deleteJson = (await deleteRes.json()) as {
      ok: boolean;
      deletedUserId: string;
      deletedAt: number;
    };
    expect(deleteJson.ok).toBe(true);
    expect(deleteJson.deletedUserId).toBe(target.user.userId);
    expect(typeof deleteJson.deletedAt).toBe('number');

    // Both active WS and SSE streams close immediately
    await Promise.all([targetWs.closedPromise, targetSse.closedPromise]);
    expect(srv.relayHub.getStats().connectedDevices).toBe(0);
    expect(srv.relayHub.getStats().sseSubscribers).toBe(0);

    // Verify 0 leftover rows across all 11 SQLite tables for target user
    const countUserRows = (table: string): number =>
      Number(
        (store.db.prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE user_id = ?`).get(
          target.user.userId
        ) as { cnt: number }).cnt
      );
    for (const table of [
      'users',
      'oauth_identities',
      'refresh_tokens',
      'pairing_tokens',
      'devices',
      'sync_envelopes',
      'push_tokens',
      'user_sync_cursors',
      'sync_items',
      'sync_events'
    ]) {
      expect(countUserRows(table), `expected 0 rows in ${table}`).toBe(0);
    }
    const otpCount = Number(
      (store.db
        .prepare('SELECT COUNT(*) AS cnt FROM email_otp_codes WHERE email = ?')
        .get('target@example.com') as { cnt: number }).cnt
    );
    expect(otpCount).toBe(0);

    // Old Bearer Access Token & Refresh Token must fail immediately with 401
    expect(
      (await fetch(`${info.baseUrl}/v1/me`, { headers: { Authorization: `Bearer ${target.accessToken}` } }))
        .status
    ).toBe(401);
    expect(
      (await fetch(`${info.baseUrl}/v1/account`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${target.accessToken}` }
      })).status
    ).toBe(401);
    expect(
      (
        await fetch(`${info.baseUrl}/v1/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: target.refreshToken })
        })
      ).status
    ).toBe(401);

    // Survivor user remains completely unaffected
    const survivorMe = await fetch(`${info.baseUrl}/v1/me`, {
      headers: { Authorization: `Bearer ${survivor.accessToken}` }
    });
    expect(survivorMe.status).toBe(200);
    const survivorSync = await fetch(`${info.baseUrl}/v1/sync/pull`, {
      headers: { Authorization: `Bearer ${survivor.accessToken}` }
    });
    expect(survivorSync.status).toBe(200);
    expect(((await survivorSync.json()) as { items: Record<string, unknown> }).items.preferences).toBeDefined();
  });

  it('gates App Review Demo OTP strictly on valid env configuration and supports account-delete re-login recovery', async () => {
    // 1) Disabled by default and requires BOTH valid email and 6-digit numeric code
    const disabledCfg = loadCloudConfigFromEnv({});
    expect(disabledCfg.reviewDemoEmail).toBeUndefined();
    expect(disabledCfg.reviewDemoCode).toBeUndefined();

    for (const badEnv of [
      { FUGUE_CLOUD_REVIEW_DEMO_EMAIL: 'review@example.com' },
      { FUGUE_CLOUD_REVIEW_DEMO_CODE: '246810' },
      { FUGUE_CLOUD_REVIEW_DEMO_EMAIL: 'not-an-email', FUGUE_CLOUD_REVIEW_DEMO_CODE: '246810' },
      { FUGUE_CLOUD_REVIEW_DEMO_EMAIL: 'review@example.com', FUGUE_CLOUD_REVIEW_DEMO_CODE: '12345' },
      { FUGUE_CLOUD_REVIEW_DEMO_EMAIL: 'review@example.com', FUGUE_CLOUD_REVIEW_DEMO_CODE: 'abcdef' }
    ]) {
      const cfg = loadCloudConfigFromEnv(badEnv);
      expect(cfg.reviewDemoEmail).toBeUndefined();
      expect(cfg.reviewDemoCode).toBeUndefined();
    }

    const enabledCfg = loadCloudConfigFromEnv({
      FUGUE_CLOUD_REVIEW_DEMO_EMAIL: '  Review.Demo@Example.COM  ',
      FUGUE_CLOUD_REVIEW_DEMO_CODE: ' 246810 '
    });
    expect(enabledCfg.reviewDemoEmail).toBe('review.demo@example.com');
    expect(enabledCfg.reviewDemoCode).toBe('246810');

    // Server without review demo configured rejects unrequested verify cleanly with 401
    const unconfiguredSrv = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        allowDevCodeHint: false,
        jwtSigningKey: 'review-demo-disabled-secret-0123456789'
      }
    });
    servers.push(unconfiguredSrv);
    const unconfiguredInfo = await unconfiguredSrv.start();
    const rejectWhenUnconfigured = await fetch(`${unconfiguredInfo.baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'review.demo@example.com', code: '246810' })
    });
    expect(rejectWhenUnconfigured.status).toBe(401);
    expect(((await rejectWhenUnconfigured.json()) as { error: string }).error).toBe(
      'invalid_or_expired_code'
    );

    // 2) Configured review demo server: skips emailSender/rate-limits, rejects wrong codes, isolates normal emails
    const sentEmails: Array<{ email: string; code: string }> = [];
    const srv = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        allowDevCodeHint: true,
        jwtSigningKey: 'review-demo-enabled-secret-0123456789',
        reviewDemoEmail: enabledCfg.reviewDemoEmail,
        reviewDemoCode: enabledCfg.reviewDemoCode
      },
      emailSender: {
        async sendOtp(msg) {
          sentEmails.push({ email: msg.email, code: msg.code });
        }
      }
    });
    servers.push(srv);
    const info = await srv.start();

    // Repeated request-code calls skip emailSender & rate-limiting and never expose devCodeHint
    for (let i = 0; i < 8; i += 1) {
      const reqRes = await fetch(`${info.baseUrl}/v1/auth/email/request-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: '  REVIEW.DEMO@example.com ' })
      });
      expect(reqRes.status).toBe(200);
      const reqJson = (await reqRes.json()) as { ok: boolean; expiresInSec: number; devCodeHint?: string };
      expect(reqJson.ok).toBe(true);
      expect(typeof reqJson.expiresInSec).toBe('number');
      expect(reqJson.devCodeHint).toBeUndefined();
    }
    expect(sentEmails).toHaveLength(0);

    // Wrong 6-digit or malformed codes must fail with 401 invalid_or_expired_code
    for (const wrongCode of ['000000', '123', '246811']) {
      const badVerify = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'review.demo@example.com', code: wrongCode })
      });
      expect(badVerify.status).toBe(401);
      expect(((await badVerify.json()) as { error: string }).error).toBe('invalid_or_expired_code');
    }

    // Correct demo code signs in cleanly without needing prior request-code
    const demoVerify1 = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'review.demo@example.com',
        code: '246810',
        deviceId: 'apple-review-iphone'
      })
    });
    expect(demoVerify1.status).toBe(200);
    const session1 = (await demoVerify1.json()) as CloudAuthSession;
    expect(session1.user.email).toBe('review.demo@example.com');
    expect(session1.user.displayName).toBe('App Review Demo');
    expect(
      (await fetch(`${info.baseUrl}/v1/me`, { headers: { Authorization: `Bearer ${session1.accessToken}` } }))
        .status
    ).toBe(200);

    // Repeated sign-in returns same demo account cleanly
    const demoVerifyRepeat = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'review.demo@example.com', code: '246810' })
    });
    expect(demoVerifyRepeat.status).toBe(200);
    expect(((await demoVerifyRepeat.json()) as CloudAuthSession).user.userId).toBe(session1.user.userId);

    // Normal email cannot use review demo code and still goes through real emailSender
    const normalTryDemoCode = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'normal@example.com', code: '246810' })
    });
    expect(normalTryDemoCode.status).toBe(401);

    const normalReq = await fetch(`${info.baseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'normal@example.com' })
    });
    expect(normalReq.status).toBe(200);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.email).toBe('normal@example.com');
    const normalVerify = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'normal@example.com', code: sentEmails[0]!.code })
    });
    expect(normalVerify.status).toBe(200);

    // 3) Deleting the demo account invalidates old tokens (401) and re-login rebuilds a fresh isolated account
    const delRes = await fetch(`${info.baseUrl}/v1/account`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${session1.accessToken}` }
    });
    expect(delRes.status).toBe(200);
    expect(
      (await fetch(`${info.baseUrl}/v1/me`, { headers: { Authorization: `Bearer ${session1.accessToken}` } }))
        .status
    ).toBe(401);

    const rebuildVerify = await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'review.demo@example.com',
        code: '246810',
        deviceId: 'apple-review-ipad'
      })
    });
    expect(rebuildVerify.status).toBe(200);
    const rebuiltSession = (await rebuildVerify.json()) as CloudAuthSession;
    expect(rebuiltSession.user.userId).not.toBe(session1.user.userId);
    expect(rebuiltSession.user.displayName).toBe('App Review Demo');
    expect(
      (
        await fetch(`${info.baseUrl}/v1/me`, {
          headers: { Authorization: `Bearer ${rebuiltSession.accessToken}` }
        })
      ).status
    ).toBe(200);
  });
});
