import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEventEnvelope, type CloudRelayFrame } from '@fugue/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { deriveE2eeKey, encryptE2eeEnvelope } from './e2ee-helpers.js';
import { normalizeRemoteDeviceSummary } from './http-client.js';
import { buildOutboundRelayEventFrame, handleIncomingRelayFrame } from './relay-frame-handler.js';
import { CloudRelayTunnel } from './relay-tunnel.js';
import { CloudStateStore } from './state-store.js';
import type { RelayWebSocketLike, UnlockedE2eeState } from './types.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-relay-e2ee-vis-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Host E2EE visibility over Cloud Relay (Bug #2)', () => {
  it('preserves optional non-secret e2eeEnabled in normalizeRemoteDeviceSummary while remaining backwards-compatible', () => {
    const enabled = normalizeRemoteDeviceSummary({
      deviceId: 'host-mac-1',
      name: 'Mac Studio',
      platform: 'macos',
      isHostNode: true,
      online: true,
      lastSeenAt: 1_700_000_000_000,
      activeRunCount: 1,
      engines: [],
      e2eeEnabled: true
    });
    expect(enabled?.e2eeEnabled).toBe(true);

    const disabled = normalizeRemoteDeviceSummary({
      deviceId: 'host-win-1',
      name: 'Win Desktop',
      platform: 'windows',
      isHostNode: true,
      online: true,
      lastSeenAt: 1_700_000_000_000,
      activeRunCount: 0,
      engines: [],
      e2eeEnabled: false
    });
    expect(disabled?.e2eeEnabled).toBe(false);

    const legacy = normalizeRemoteDeviceSummary({
      deviceId: 'legacy-host',
      name: 'Legacy Host',
      platform: 'linux',
      isHostNode: true,
      online: true,
      lastSeenAt: 1_700_000_000_000,
      activeRunCount: 0,
      engines: []
    });
    expect(legacy).toBeDefined();
    expect('e2eeEnabled' in (legacy ?? {})).toBe(false);
  });

  it('signals e2eeEnabled on relay.rpc_response (both locked and unlocked) and keeps outbound relay.event encrypted when unlocked', async () => {
    const dir = createTempDir();
    const stateStore = new CloudStateStore(
      path.join(dir, 'cloud-state.json'),
      'https://cloud.fugue.app',
      () => 1_700_000_000_000
    );
    await stateStore.persistMetadata((draft) => {
      draft.hostRelayEnabled = true;
    });

    const hostDeviceId = stateStore.getDeviceId();
    const sentFrames: CloudRelayFrame[] = [];
    let unlockedState: UnlockedE2eeState | undefined;

    const ctx = {
      stateStore,
      nowFn: () => 1_700_000_000_000,
      getUnlockedE2ee: () => unlockedState,
      sendRelayFrame: (frame: CloudRelayFrame) => sentFrames.push(frame),
      setRemoteDevices: () => undefined,
      handleSyncDeltaFrame: () => undefined,
      pendingRemoteRpcs: new Map(),
      getDispatchLocalRpc: () => async (method: string) => ({ method, ok: true })
    };

    // 1. Host E2EE locked -> plaintext RPC response explicitly reports e2eeEnabled: false
    await handleIncomingRelayFrame(
      ctx,
      JSON.stringify({
        type: 'relay.rpc_request',
        requestId: 'req-locked',
        sourceDeviceId: 'mobile-vivo',
        targetDeviceId: hostDeviceId,
        method: 'project.list',
        params: {}
      })
    );
    expect(sentFrames).toHaveLength(1);
    expect(sentFrames[0]).toMatchObject({
      type: 'relay.rpc_response',
      requestId: 'req-locked',
      ok: true,
      e2eeEnabled: false,
      result: { method: 'project.list', ok: true }
    });

    // 2. Host unlocks E2EE -> plaintext RPC response immediately signals e2eeEnabled: true
    //    so Mobile knows to prompt for E2EE passphrase before outbound relay.event frames drop!
    const derived = await deriveE2eeKey('Host-Passphrase-2026');
    unlockedState = {
      passphrase: 'Host-Passphrase-2026',
      key: derived.key,
      kdfSaltBase64: derived.kdfSaltBase64,
      keyFingerprint: derived.keyFingerprint
    };

    await handleIncomingRelayFrame(
      ctx,
      JSON.stringify({
        type: 'relay.rpc_request',
        requestId: 'req-unlocked-plain',
        sourceDeviceId: 'mobile-vivo',
        targetDeviceId: hostDeviceId,
        method: 'project.list',
        params: {}
      })
    );
    expect(sentFrames).toHaveLength(2);
    expect(sentFrames[1]).toMatchObject({
      type: 'relay.rpc_response',
      requestId: 'req-unlocked-plain',
      ok: true,
      e2eeEnabled: true,
      result: { method: 'project.list', ok: true }
    });

    // 3. Encrypted RPC request -> encrypted RPC response also preserves e2eeEnabled: true & zero plaintext leakage
    await handleIncomingRelayFrame(
      ctx,
      JSON.stringify({
        type: 'relay.rpc_request',
        requestId: 'req-unlocked-enc',
        sourceDeviceId: 'mobile-vivo',
        targetDeviceId: hostDeviceId,
        method: 'e2ee.encrypted',
        encryptedPayload: encryptE2eeEnvelope({
          payload: { method: 'agent.list', params: { projectId: 'p1' } },
          key: unlockedState.key,
          kdfSaltBase64: unlockedState.kdfSaltBase64,
          keyFingerprint: unlockedState.keyFingerprint,
          revision: 1,
          deviceId: 'mobile-vivo',
          now: 1_700_000_000_000
        })
      })
    );
    expect(sentFrames).toHaveLength(3);
    const encResp = sentFrames[2] as Extract<CloudRelayFrame, { type: 'relay.rpc_response' }>;
    expect(encResp.type).toBe('relay.rpc_response');
    expect(encResp.e2eeEnabled).toBe(true);
    expect(encResp.encryptedPayload).toBeDefined();
    expect(encResp.result).toBeUndefined();

    // 4. Outbound relay.event remains strictly zero-knowledge encrypted when Host is unlocked
    const evt = createEventEnvelope({
      projectId: 'p1',
      agentId: 'a1',
      runId: 'r1',
      seq: 1,
      timestamp: 1_700_000_000_000,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'secret-token' }
    });
    const outFrame = buildOutboundRelayEventFrame({
      envelope: evt,
      deviceId: hostDeviceId,
      unlocked: unlockedState,
      calibratedNowMs: 1_700_000_000_000
    });
    expect(outFrame.type).toBe('relay.event');
    if (outFrame.type === 'relay.event') {
      expect(outFrame.envelope).toBeUndefined();
      expect(outFrame.encryptedPayload?.keyFingerprint).toBe(unlockedState.keyFingerprint);
    }
  });

  it('advertises e2eeEnabled in relay.hello and re-broadcasts relay.hello on notifyCapabilitiesChanged', async () => {
    const dir = createTempDir();
    const stateStore = new CloudStateStore(
      path.join(dir, 'cloud-state.json'),
      'https://cloud.fugue.app',
      () => 1_700_000_000_000
    );
    await stateStore.persistMetadata((draft) => {
      draft.hostRelayEnabled = true;
    });

    const sentRaw: string[] = [];
    let openHandler: (() => void) | undefined;
    const fakeWs: RelayWebSocketLike = {
      readyState: 1,
      send: (data: string) => sentRaw.push(data),
      close: () => undefined,
      addEventListener: (type, listener) => {
        if (type === 'open') {
          openHandler = () => listener({});
        }
      }
    };

    let e2eeUnlocked = false;
    const tunnel = new CloudRelayTunnel({
      stateStore,
      httpClient: {
        safeGetCloudSession: () => ({
          accessToken: 'tok-test',
          refreshToken: 'ref-test',
          expiresAt: 1_800_000_000_000,
          serverUrl: 'https://cloud.fugue.app',
          user: {
            userId: 'u1',
            email: 'u1@example.com',
            displayName: 'U1',
            providers: ['email'],
            createdAt: 1_700_000_000_000
          }
        })
      } as never,
      webSocketFactory: () => {
        queueMicrotask(() => openHandler?.());
        return fakeWs;
      },
      nowFn: () => 1_700_000_000_000,
      isClosed: () => false,
      getUnlockedE2ee: () =>
        e2eeUnlocked
          ? {
              passphrase: 'pw',
              key: randomBytes(32),
              kdfSaltBase64: randomBytes(16).toString('base64'),
              keyFingerprint: '0123456789abcdef'
            }
          : undefined,
      setLastError: () => undefined,
      buildSelfDeviceSummary: async () => ({
        deviceId: stateStore.getDeviceId(),
        name: 'Host Mac',
        platform: 'macos',
        isHostNode: true,
        online: true,
        lastSeenAt: 1_700_000_000_000,
        activeRunCount: 0,
        engines: [],
        appVersion: '0.8.0',
        e2eeEnabled: e2eeUnlocked
      }),
      setRemoteDevices: () => undefined,
      handleSyncDeltaFrame: () => undefined,
      getDispatchLocalRpc: () => undefined
    });

    await tunnel.ensureRelayConnected();
    const hello1 = JSON.parse(sentRaw[0]!) as Extract<CloudRelayFrame, { type: 'relay.hello' }>;
    expect(hello1.type).toBe('relay.hello');
    expect(hello1.e2eeEnabled).toBe(false);

    // Simulate Host unlocking E2EE while relay is already connected
    e2eeUnlocked = true;
    await tunnel.notifyCapabilitiesChanged();
    const hello2 = JSON.parse(sentRaw[1]!) as Extract<CloudRelayFrame, { type: 'relay.hello' }>;
    expect(hello2.type).toBe('relay.hello');
    expect(hello2.e2eeEnabled).toBe(true);
    tunnel.disconnectRelay();
  });
});
