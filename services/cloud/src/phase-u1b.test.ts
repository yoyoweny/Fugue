import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_CLOUD_SYNC_EVENT_TYPES,
  ALL_CLOUD_SYNC_ITEM_KINDS,
  compareCloudLwwTimestamps,
  type CloudAuthSession,
  type CloudDeltaPullResponse,
  type CloudDeltaPushResponse,
  type CloudSyncDomain,
  type CloudSyncItemKind,
  type E2eeEncryptedEnvelope,
  type SyncedConversationMessagePayload,
  type SyncedConversationMetaPayload
} from '@fugue/protocol';
import {
  CloudHttpError,
  encodeWebSocketFrame,
  FugueCloudServer,
  type CloudWireFrame
} from './index.js';

function encryptJson(key: Buffer, value: unknown, deviceId: string, ts: number): E2eeEncryptedEnvelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    version: 1,
    kdfSaltBase64: randomBytes(16).toString('base64'),
    ivBase64: iv.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    authTagBase64: cipher.getAuthTag().toString('base64'),
    keyFingerprint: 'fp_u1b_v1',
    revision: 1,
    updatedAt: ts,
    updatedByDeviceId: deviceId
  };
}

function decryptJson<T>(key: Buffer, env: E2eeEncryptedEnvelope): T {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(env.ivBase64, 'base64'));
  decipher.setAuthTag(Buffer.from(env.authTagBase64, 'base64'));
  const pt = Buffer.concat([
    decipher.update(Buffer.from(env.ciphertextBase64, 'base64')),
    decipher.final()
  ]);
  return JSON.parse(pt.toString('utf8')) as T;
}

function connectWsClient(wsUrl: string, token: string): Promise<{
  frames: CloudWireFrame[];
  waitForFrame: (pred: (f: CloudWireFrame) => boolean, ms?: number) => Promise<CloudWireFrame>;
  sendJson: (val: unknown) => void;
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
    req.on('upgrade', (_res, socket: Duplex, head: Buffer) => {
      let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const frames: CloudWireFrame[] = [];
      const waiters: Array<{ pred: (f: CloudWireFrame) => boolean; resolve: (f: CloudWireFrame) => void }> = [];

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
          if (opcode === 0x1) {
            const frame = JSON.parse(payload.toString('utf8')) as CloudWireFrame;
            const idx = waiters.findIndex((w) => w.pred(frame));
            if (idx >= 0) {
              waiters.splice(idx, 1)[0]?.resolve(frame);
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
      if (buffer.length > 0) queueMicrotask(drain);

      resolve({
        frames,
        waitForFrame: (pred, ms = 3000) => {
          const idx = frames.findIndex(pred);
          if (idx >= 0) return Promise.resolve(frames.splice(idx, 1)[0]!);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS frame timeout')), ms);
            waiters.push({
              pred,
              resolve: (f) => {
                clearTimeout(timer);
                res(f);
              }
            });
          });
        },
        sendJson: (val: unknown) => {
          socket.write(
            encodeWebSocketFrame(0x1, Buffer.from(JSON.stringify(val), 'utf8'), {
              mask: true,
              maskKey: randomBytes(4)
            })
          );
        },
        close: () => {
          if (!socket.destroyed) socket.end();
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('Phase U1B: Unified Cross-Agent Protocol Parity & Sectioned Sync', () => {
  const servers: FugueCloudServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.stop();
    }
  });

  async function bootAuthedServer() {
    let otp = '';
    const srv = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        jwtSigningKey: 'phase-u1b-test-signing-key'
      },
      onEmailDevCode: (m) => {
        otp = m.code;
      }
    });
    servers.push(srv);
    const info = await srv.start();
    await fetch(`${info.baseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'u1b@example.com' })
    });
    const login = (await (
      await fetch(`${info.baseUrl}/v1/auth/email/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'u1b@example.com', code: otp, deviceId: 'mac-acp' })
      })
    ).json()) as CloudAuthSession;
    return { srv, baseUrl: info.baseUrl, session: login };
  }

  it('rejects disallowed itemKinds (session_engine_handles -> 400) & unknown eventTypes while matching @fugue/protocol enums', async () => {
    expect(ALL_CLOUD_SYNC_ITEM_KINDS).toContain('conversation_state');
    expect(ALL_CLOUD_SYNC_ITEM_KINDS).toContain('conversation_plan');
    expect(ALL_CLOUD_SYNC_EVENT_TYPES).toEqual([
      'message.user',
      'message.assistant_result',
      'conversation.deleted'
    ]);

    const { srv, baseUrl, session } = await bootAuthedServer();
    const key = randomBytes(32);
    const headers = {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json'
    };

    const badItemRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        deviceId: 'mac-acp',
        clientSentAtMs: Date.now(),
        items: [
          {
            itemKind: 'session_engine_handles',
            itemKey: 'local:conv_1',
            calibratedTsMs: 1000,
            deviceId: 'mac-acp',
            envelope: encryptJson(key, { pid: 999 }, 'mac-acp', 1000)
          }
        ]
      })
    });
    expect(badItemRes.status).toBe(400);
    expect(((await badItemRes.json()) as { error: string }).error).toBe('invalid_delta_item');

    const badEventRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        deviceId: 'mac-acp',
        clientSentAtMs: Date.now(),
        events: [
          {
            eventId: 'evt_bad_1',
            conversationId: 'conv_1',
            eventType: 'acp.raw_handle',
            calibratedTsMs: 1000,
            deviceId: 'mac-acp',
            envelope: encryptJson(key, { sid: 'local' }, 'mac-acp', 1000)
          }
        ]
      })
    });
    expect(badEventRes.status).toBe(400);
    expect(((await badEventRes.json()) as { error: string }).error).toBe('invalid_delta_event');

    // Direct store-layer defense-in-depth check
    expect(() =>
      srv.store.pushDelta(
        session.user.userId,
        {
          deviceId: 'mac-acp',
          clientSentAtMs: 1000,
          items: [
            {
              itemKind: 'session_engine_handles' as CloudSyncItemKind,
              itemKey: 'local:conv_1',
              calibratedTsMs: 1000,
              deviceId: 'mac-acp',
              envelope: encryptJson(key, { pid: 999 }, 'mac-acp', 1000)
            }
          ]
        },
        1000
      )
    ).toThrow(/session_engine_handles/);
  });

  it('converges whole-card conversation_state/conversation_plan LWW cleanly & performs passive Mac -> Phone -> Mac sync', async () => {
    const { baseUrl, session } = await bootAuthedServer();
    const key = randomBytes(32);
    const headers = {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json'
    };

    const wsBase = baseUrl.replace(/^http:/, 'ws:') + '/v1/relay';
    const macWs = await connectWsClient(wsBase, session.accessToken);
    const winWs = await connectWsClient(wsBase, session.accessToken);
    macWs.sendJson({
      type: 'relay.hello',
      deviceId: 'mac-acp',
      name: 'Mac Studio ACP',
      platform: 'macos',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    winWs.sendJson({
      type: 'relay.hello',
      deviceId: 'win-codex',
      name: 'Windows Codex',
      platform: 'windows',
      isHostNode: true,
      activeRunCount: 0,
      engines: []
    });
    await macWs.waitForFrame((f) => f.type === 'relay.presence');
    await winWs.waitForFrame((f) => f.type === 'relay.presence');

    const metaPayload: SyncedConversationMetaPayload = {
      conversationId: 'conv_u1b',
      title: 'Cross-Agent Session',
      modelId: 'claude-sonnet-4-5',
      createdAtMs: 1000,
      updatedAtMs: 1000,
      boundHostId: 'mac-acp',
      boundProjectId: 'proj_repo',
      boundAgentId: 'agent_acp_1'
    };
    const msgFromMac: SyncedConversationMessagePayload = {
      messageId: 'msg_mac_1',
      conversationId: 'conv_u1b',
      role: 'assistant',
      text: 'Analyzed auth routes cleanly.',
      originEngineType: 'acp:claude-code',
      calibratedTsMs: 1000,
      sourceDeviceId: 'mac-acp'
    };

    // Mac pushes conversation_meta, whole-card state, plan, and ACP message event
    const macPush = (await (
      await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: 'mac-acp',
          clientSentAtMs: 1000,
          items: [
            {
              itemKind: 'conversation_meta',
              itemKey: 'conv_u1b',
              calibratedTsMs: 1000,
              deviceId: 'mac-acp',
              envelope: encryptJson(key, metaPayload, 'mac-acp', 1000)
            },
            {
              itemKind: 'conversation_state',
              itemKey: 'card:conv_u1b',
              calibratedTsMs: 1000,
              deviceId: 'mac-acp',
              envelope: encryptJson(
                key,
                { conversationId: 'conv_u1b', card: { goal: 'Harden OAuth' } },
                'mac-acp',
                1000
              )
            },
            {
              itemKind: 'conversation_plan',
              itemKey: 'plan:conv_u1b',
              calibratedTsMs: 1050,
              deviceId: 'mac-acp',
              envelope: encryptJson(key, { steps: ['S1', 'S2'] }, 'mac-acp', 1050)
            }
          ],
          events: [
            {
              eventId: 'evt_mac_1',
              conversationId: 'conv_u1b',
              eventType: 'message.assistant_result',
              calibratedTsMs: 1000,
              deviceId: 'mac-acp',
              envelope: encryptJson(key, msgFromMac, 'mac-acp', 1000)
            }
          ]
        })
      })
    ).json()) as CloudDeltaPushResponse;
    expect(macPush.ok).toBe(true);
    expect(macPush.latestSeq).toBe(4);

    // Dual-host verification: Windows receives passive sync.delta ONLY (no relay.rpc_request wake)
    const winDelta = await winWs.waitForFrame((f) => f.type === 'sync.delta');
    expect(winDelta.type).toBe('sync.delta');
    expect(winWs.frames.some((f) => f.type === 'relay.rpc_request')).toBe(false);

    // Offline iPhone pushes whole-card state for another conversation cleanly (1020),
    // sends delayed stale `card:conv_u1b` (900 < 1000 -> rejected),
    // and appends mobile reply event (`evt_phone_2`).
    const msgFromPhone: SyncedConversationMessagePayload = {
      messageId: 'msg_phone_2',
      conversationId: 'conv_u1b',
      role: 'user',
      text: 'Continue offline via Pocket Direct',
      originEngineType: 'native',
      calibratedTsMs: 1100,
      sourceDeviceId: 'iphone-pocket'
    };
    const phonePush = (await (
      await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: 'iphone-pocket',
          clientSentAtMs: 1100,
          items: [
            {
              itemKind: 'conversation_state',
              itemKey: 'card:conv_u1b_other',
              calibratedTsMs: 1020,
              deviceId: 'iphone-pocket',
              envelope: encryptJson(
                key,
                { conversationId: 'conv_u1b_other', card: { files: ['src/oauth.ts'] } },
                'iphone-pocket',
                1020
              )
            },
            {
              itemKind: 'conversation_state',
              itemKey: 'card:conv_u1b',
              calibratedTsMs: 900,
              deviceId: 'iphone-pocket',
              envelope: encryptJson(
                key,
                { conversationId: 'conv_u1b', card: { goal: 'Stale Goal' } },
                'iphone-pocket',
                900
              )
            }
          ],
          events: [
            {
              eventId: 'evt_phone_2',
              conversationId: 'conv_u1b',
              eventType: 'message.user',
              calibratedTsMs: 1100,
              deviceId: 'iphone-pocket',
              envelope: encryptJson(key, msgFromPhone, 'iphone-pocket', 1100)
            }
          ]
        })
      })
    ).json()) as CloudDeltaPushResponse;
    expect(phonePush.itemAcks[0]?.applied).toBe(true);
    expect(phonePush.itemAcks[1]?.applied).toBe(false);
    expect(phonePush.itemAcks[1]?.winnerDeviceId).toBe('mac-acp');
    expect(phonePush.itemAcks[1]?.winnerTsMs).toBe(1000);
    expect(phonePush.latestSeq).toBe(6);

    // Retry same mobile eventId -> idempotent dedup (seq stays 6, no duplicate)
    const retryRes = (await (
      await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: 'iphone-pocket',
          clientSentAtMs: 1101,
          events: [
            {
              eventId: 'evt_phone_2',
              conversationId: 'conv_u1b',
              eventType: 'message.user',
              calibratedTsMs: 1100,
              deviceId: 'iphone-pocket',
              envelope: encryptJson(key, msgFromPhone, 'iphone-pocket', 1100)
            }
          ]
        })
      })
    ).json()) as CloudDeltaPushResponse;
    expect(retryRes.eventAcks[0]).toEqual({
      eventId: 'evt_phone_2',
      accepted: true,
      deduplicated: true,
      seq: 6
    });
    expect(retryRes.latestSeq).toBe(6);

    // Mac reconnect catchup afterSeq=4 gets mobile's whole-card update + phone turn in monotonic seq order,
    // while Mac's original `card:conv_u1b` and `plan:conv_u1b` remain intact when pulling all (afterSeq=0).
    const catchup = (await (
      await fetch(`${baseUrl}/v1/delta/pull?afterSeq=4`, { headers })
    ).json()) as CloudDeltaPullResponse;
    expect(catchup.items.map((i) => i.itemKey)).toEqual(['card:conv_u1b_other']);
    expect(catchup.events.map((e) => e.eventId)).toEqual(['evt_phone_2']);
    expect(decryptJson<SyncedConversationMessagePayload>(key, catchup.events[0]!.envelope).originEngineType).toBe('native');

    const fullPull = (await (
      await fetch(`${baseUrl}/v1/delta/pull?afterSeq=0`, { headers })
    ).json()) as CloudDeltaPullResponse;
    const cardItem = fullPull.items.find((i) => i.itemKey === 'card:conv_u1b');
    expect(
      decryptJson<{ conversationId: string; card: { goal: string } }>(key, cardItem!.envelope)
        .card.goal
    ).toBe('Harden OAuth');
    expect(fullPull.items.find((i) => i.itemKey === 'plan:conv_u1b')).toBeTruthy();

    macWs.close();
    winWs.close();
  });

  it('uses compareCloudLwwTimestamps for mixed-case ties, makes equal-version item retries idempotent, and rejects invalid store domains', async () => {
    const { srv, baseUrl, session } = await bootAuthedServer();
    const key = randomBytes(32);
    const headers = {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json'
    };

    const wsBase = baseUrl.replace(/^http:/, 'ws:') + '/v1/relay';
    const observerWs = await connectWsClient(wsBase, session.accessToken);
    observerWs.sendJson({
      type: 'relay.hello',
      deviceId: 'observer-ipad',
      name: 'Observer iPad',
      platform: 'ios',
      isHostNode: false,
      activeRunCount: 0,
      engines: []
    });
    await observerWs.waitForFrame((f) => f.type === 'relay.presence');

    // Initial write from 'Z-win' at ts=5000 (seq = 1)
    const firstPush = (await (
      await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: 'Z-win',
          clientSentAtMs: 5000,
          items: [
            {
              itemKind: 'conversation_state',
              itemKey: 'card:tie',
              calibratedTsMs: 5000,
              deviceId: 'Z-win',
              envelope: encryptJson(key, { winner: 'Z-win' }, 'Z-win', 5000)
            }
          ]
        })
      })
    ).json()) as CloudDeltaPushResponse;
    expect(firstPush.latestSeq).toBe(1);
    await observerWs.waitForFrame((f) => f.type === 'sync.delta' && f.latestSeq === 1);

    // Mixed-case tie at ts=5000 from 'a-mac': UTF-16 code unit 'a' (97) > 'Z' (90),
    // matching compareCloudLwwTimestamps directly.
    expect(
      compareCloudLwwTimestamps(
        { calibratedTsMs: 5000, deviceId: 'a-mac' },
        { calibratedTsMs: 5000, deviceId: 'Z-win' }
      )
    ).toBeGreaterThan(0);

    const tiePush = (await (
      await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: 'a-mac',
          clientSentAtMs: 5000,
          items: [
            {
              itemKind: 'conversation_state',
              itemKey: 'card:tie',
              calibratedTsMs: 5000,
              deviceId: 'a-mac',
              envelope: encryptJson(key, { winner: 'a-mac' }, 'a-mac', 5000)
            }
          ]
        })
      })
    ).json()) as CloudDeltaPushResponse;
    expect(tiePush.latestSeq).toBe(2);
    expect(tiePush.itemAcks[0]).toEqual({
      itemKind: 'conversation_state',
      itemKey: 'card:tie',
      applied: true,
      seq: 2,
      winnerTsMs: 5000,
      winnerDeviceId: 'a-mac'
    });
    await observerWs.waitForFrame((f) => f.type === 'sync.delta' && f.latestSeq === 2);

    // Exact same (calibratedTsMs=5000, deviceId='a-mac') retry after dropped ack:
    // must ack applied:true with existing seq=2, allocate 0 new seq, and broadcast 0 redundant WS frames.
    const countBeforeRetry = observerWs.frames.filter((f) => f.type === 'sync.delta').length;
    const retryPush = (await (
      await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: 'a-mac',
          clientSentAtMs: 5001,
          items: [
            {
              itemKind: 'conversation_state',
              itemKey: 'card:tie',
              calibratedTsMs: 5000,
              deviceId: 'a-mac',
              envelope: encryptJson(key, { winner: 'a-mac' }, 'a-mac', 5000)
            }
          ]
        })
      })
    ).json()) as CloudDeltaPushResponse;
    expect(retryPush.latestSeq).toBe(2);
    expect(retryPush.itemAcks[0]).toEqual({
      itemKind: 'conversation_state',
      itemKey: 'card:tie',
      applied: true,
      seq: 2,
      winnerTsMs: 5000,
      winnerDeviceId: 'a-mac'
    });
    await new Promise((r) => setTimeout(r, 60));
    const countAfterRetry = observerWs.frames.filter((f) => f.type === 'sync.delta').length;
    expect(countAfterRetry).toBe(countBeforeRetry);

    // Direct store-layer domain validation check (P2-3)
    expect(() =>
      srv.store.pushSyncEnvelope(
        session.user.userId,
        {
          domain: 'invalid_domain' as CloudSyncDomain,
          envelope: encryptJson(key, { bad: true }, 'a-mac', 5000)
        },
        5000
      )
    ).toThrow(/invalid_domain|sync domain/i);

    observerWs.close();
  });

  it('revokes entire refresh token family when logout supplies stale pre-rotation R1 (with or without Bearer)', async () => {
    const { baseUrl, session: session1 } = await bootAuthedServer();

    // Rotate R1 -> R2 while client logout still holds R1
    const r1 = session1.refreshToken;
    const rotatedRes = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: r1 })
    });
    expect(rotatedRes.status).toBe(200);
    const session2 = (await rotatedRes.json()) as CloudAuthSession;
    const r2 = session2.refreshToken;
    expect(r2).not.toBe(r1);

    // 1) Logout with stale R1 + Bearer + deviceId revokes newly rotated R2 immediately
    const logoutWithBearer = await fetch(`${baseUrl}/v1/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session1.accessToken}`
      },
      body: JSON.stringify({ deviceId: 'mac-acp', refreshToken: r1 })
    });
    expect(logoutWithBearer.status).toBe(200);

    const refreshR2AfterLogout = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: r2 })
    });
    expect(refreshR2AfterLogout.status).toBe(401);

    // 2) Re-login cleanly, rotate R3 -> R4, then logout WITHOUT Bearer using only stale R3
    let otp = '';
    const codeReq = await fetch(`${baseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'u1b-family@example.com' })
    });
    expect(codeReq.status).toBe(200);
    // Extract OTP via devCodeHint returned in development mode
    const codeJson = (await codeReq.json()) as { devCodeHint?: string };
    otp = codeJson.devCodeHint ?? '';
    expect(otp.length).toBe(6);

    const s3 = (await (
      await fetch(`${baseUrl}/v1/auth/email/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'u1b-family@example.com', code: otp, deviceId: 'ios-1' })
      })
    ).json()) as CloudAuthSession;
    const r3 = s3.refreshToken;

    const s4 = (await (
      await fetch(`${baseUrl}/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: r3 })
      })
    ).json()) as CloudAuthSession;
    const r4 = s4.refreshToken;
    expect(r4).not.toBe(r3);

    const logoutNoBearer = await fetch(`${baseUrl}/v1/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: r3 })
    });
    expect(logoutNoBearer.status).toBe(200);

    const refreshR4AfterLogout = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: r4 })
    });
    expect(refreshR4AfterLogout.status).toBe(401);

    // 3) Device-bound logout with Bearer + deviceId (omitting refreshToken) revokes device tokens too
    const codeReq2 = await fetch(`${baseUrl}/v1/auth/email/request-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'u1b-device@example.com' })
    });
    const otp2 = ((await codeReq2.json()) as { devCodeHint?: string }).devCodeHint ?? '';
    const s5 = (await (
      await fetch(`${baseUrl}/v1/auth/email/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'u1b-device@example.com', code: otp2, deviceId: 'win-dev' })
      })
    ).json()) as CloudAuthSession;
    const logoutDeviceOnly = await fetch(`${baseUrl}/v1/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${s5.accessToken}`
      },
      body: JSON.stringify({ deviceId: 'win-dev' })
    });
    expect(logoutDeviceOnly.status).toBe(200);

    const refreshS5AfterDeviceLogout = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: s5.refreshToken })
    });
    expect(refreshS5AfterDeviceLogout.status).toBe(401);
  });

  it('enforces strict whole-card card:<convId> itemKey for conversation_state and rejects sectioned/malformed keys', async () => {
    const { srv, baseUrl, session } = await bootAuthedServer();
    const key = randomBytes(32);
    const headers = {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json'
    };

    // 1) Valid whole-card key and tombstone push succeed
    const validPush = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        deviceId: 'mac-acp',
        clientSentAtMs: 1000,
        items: [
          {
            itemKind: 'conversation_state',
            itemKey: 'card:conv_s1-ok.v1',
            calibratedTsMs: 1000,
            deviceId: 'mac-acp',
            envelope: encryptJson(key, { conversationId: 'conv_s1-ok.v1', card: { goal: 'ok' } }, 'mac-acp', 1000)
          }
        ]
      })
    });
    expect(validPush.status).toBe(200);
    const validBody = (await validPush.json()) as CloudDeltaPushResponse;
    expect(validBody.ok).toBe(true);
    expect(validBody.itemAcks[0]?.applied).toBe(true);

    const tombstonePush = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        deviceId: 'mac-acp',
        clientSentAtMs: 1010,
        items: [
          {
            itemKind: 'conversation_state',
            itemKey: 'card:conv_s1-ok.v1',
            calibratedTsMs: 1010,
            deviceId: 'mac-acp',
            deleted: true,
            envelope: encryptJson(key, { conversationId: 'conv_s1-ok.v1', deleted: true }, 'mac-acp', 1010)
          }
        ]
      })
    });
    expect(tombstonePush.status).toBe(200);
    expect(((await tombstonePush.json()) as CloudDeltaPushResponse).itemAcks[0]?.applied).toBe(true);

    // 2) All 7 legacy sectioned keys + malformed keys are rejected with 400 invalid_delta_item
    const rejectedKeys = [
      'card:conv_s1:goal',
      'card:conv_s1:consensus',
      'card:conv_s1:files',
      'card:conv_s1:ruled_out',
      'card:conv_s1:directives',
      'card:conv_s1:focus',
      'card:conv_s1:next_steps',
      'card:conv_s1:extra',
      'card:conv_s1:',
      'conv_s1',
      'card:',
      'card:.',
      'card:..',
      'card:../escape',
      'card:conv/1',
      'card:conv 1',
      `card:${'a'.repeat(161)}`
    ];
    for (const badKey of rejectedKeys) {
      const badRes = await fetch(`${baseUrl}/v1/delta/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: 'mac-acp',
          clientSentAtMs: 1020,
          items: [
            {
              itemKind: 'conversation_state',
              itemKey: badKey,
              calibratedTsMs: 1020,
              deviceId: 'mac-acp',
              envelope: encryptJson(key, { stub: true }, 'mac-acp', 1020)
            }
          ]
        })
      });
      expect(badRes.status).toBe(400);
      expect(((await badRes.json()) as { error: string }).error).toBe('invalid_delta_item');
    }

    // 3) Mixed batch fails atomically before persisting any sibling items
    const mixedBatchRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        deviceId: 'mac-acp',
        clientSentAtMs: 1030,
        items: [
          {
            itemKind: 'conversation_meta',
            itemKey: 'conv_atomic_check',
            calibratedTsMs: 1030,
            deviceId: 'mac-acp',
            envelope: encryptJson(key, { conversationId: 'conv_atomic_check' }, 'mac-acp', 1030)
          },
          {
            itemKind: 'conversation_state',
            itemKey: 'card:conv_atomic_check:goal',
            calibratedTsMs: 1030,
            deviceId: 'mac-acp',
            envelope: encryptJson(key, { goal: 'bad' }, 'mac-acp', 1030)
          }
        ]
      })
    });
    expect(mixedBatchRes.status).toBe(400);
    expect(((await mixedBatchRes.json()) as { error: string }).error).toBe('invalid_delta_item');

    const pullAfterMixed = (await (
      await fetch(`${baseUrl}/v1/delta/pull?afterSeq=0`, { headers })
    ).json()) as CloudDeltaPullResponse;
    expect(pullAfterMixed.items.some((i) => i.itemKey === 'conv_atomic_check')).toBe(false);
    expect(pullAfterMixed.items.some((i) => i.itemKey === 'card:conv_atomic_check:goal')).toBe(false);

    // 4) Direct store-layer defense-in-depth rejects sectioned & bare conversation_state keys
    for (const storeBadKey of ['card:conv_s1:goal', 'conv_s1']) {
      let caught: unknown;
      try {
        srv.store.pushDelta(
          session.user.userId,
          {
            deviceId: 'mac-acp',
            clientSentAtMs: 1040,
            items: [
              {
                itemKind: 'conversation_state',
                itemKey: storeBadKey,
                calibratedTsMs: 1040,
                deviceId: 'mac-acp',
                envelope: encryptJson(key, { bad: true }, 'mac-acp', 1040)
              }
            ]
          },
          1040
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CloudHttpError);
      expect((caught as CloudHttpError).statusCode).toBe(400);
      expect((caught as CloudHttpError).code).toBe('invalid_delta_item');
    }

    // 5) Other itemKinds containing colons (e.g. conversation_plan, model) remain accepted
    const otherKindsRes = await fetch(`${baseUrl}/v1/delta/push`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        deviceId: 'mac-acp',
        clientSentAtMs: 1050,
        items: [
          {
            itemKind: 'conversation_plan',
            itemKey: 'plan:conv_s1',
            calibratedTsMs: 1050,
            deviceId: 'mac-acp',
            envelope: encryptJson(key, { steps: [] }, 'mac-acp', 1050)
          },
          {
            itemKind: 'model',
            itemKey: 'openai::gpt-4o',
            calibratedTsMs: 1050,
            deviceId: 'mac-acp',
            envelope: encryptJson(key, { modelId: 'gpt-4o' }, 'mac-acp', 1050)
          }
        ]
      })
    });
    expect(otherKindsRes.status).toBe(200);
    const otherBody = (await otherKindsRes.json()) as CloudDeltaPushResponse;
    expect(otherBody.ok).toBe(true);
    expect(otherBody.itemAcks.every((a) => a.applied)).toBe(true);
  });
});
