import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { NetworkInterfaceInfo } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentInstanceSummary,
  CanonicalMessage,
  CloudCompleteOAuthRpcResult,
  CloudCreatePairTokenRpcResult,
  CloudDeltaPullResponse,
  CloudDeltaPushEventAck,
  CloudDeltaPushItemAck,
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudGetStatusRpcResult,
  CloudRelayFrame,
  CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcResult,
  CloudSyncEventRecord,
  CloudSyncItemRecord,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcResult,
  EventEnvelope,
  InferenceRequest,
  JsonRpcResponse,
  ModelProviderAdapter,
  ProviderStreamChunk,
  SessionSendRpcResult,
  SyncedConversationMessagePayload
} from '@fugue/protocol';
import {
  AUTO_RESUME_PROMPT_PREFIX,
  LEGACY_PLACEHOLDER_CLOUD_SERVER_URL,
  REMOTE_SYNC_EVENT_RUN_PREFIX,
  compareLwwTimestamps,
  decryptE2eeEnvelope,
  deriveE2eeKey,
  detectPrimaryLanIpv4,
  encryptE2eeEnvelope,
  resolveDefaultCloudServerUrl,
  startLocalDaemonFromEnv,
  stripCanonicalMessagesForSync,
  type RelayWebSocketLike,
  type RunningLocalDaemon
} from './index.js';

const tempDirs: string[] = [];
const daemonsToShutdown: RunningLocalDaemon[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemonsToShutdown.length > 0) {
    const daemon = daemonsToShutdown.pop();
    if (daemon) {
      await daemon.shutdown().catch(() => undefined);
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createScriptedProvider(
  respond: (
    req: InferenceRequest,
    callIndex: number
  ) => ProviderStreamChunk[] | Promise<ProviderStreamChunk[]>
): ModelProviderAdapter {
  let callIndex = 0;
  return {
    family: 'openai-compat',
    async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
      const idx = callIndex;
      callIndex += 1;
      const chunks = await respond(request, idx);
      for (const chunk of chunks) {
        yield chunk;
      }
    }
  };
}

function makeRpcCaller(daemon: RunningLocalDaemon) {
  return async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${daemon.started.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${daemon.started.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        ...(params ? { params } : {})
      })
    });
    const frame = (await res.json()) as JsonRpcResponse<T>;
    if ('error' in frame) {
      throw new Error(`RPC ${method} failed: ${frame.error.message}`);
    }
    return frame.result;
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for v0.8.0 delta sync test condition.');
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

function createInMemoryV08DeltaCloudHub(options?: { serverTimeFn?: () => number }) {
  const serverNow = options?.serverTimeFn ?? (() => Date.now());
  let latestSeq = 0;
  const itemsByKey = new Map<string, CloudSyncItemRecord>();
  const eventsById = new Map<string, CloudSyncEventRecord>();
  const orderedEvents: CloudSyncEventRecord[] = [];
  const registeredDevices = new Map<string, CloudDeviceSummary>();
  const connectedSockets = new Map<
    string,
    {
      deviceId: string;
      deliver: (rawJson: string) => void;
      closeSocket: () => void;
    }
  >();

  const listAllDevices = (): CloudDeviceSummary[] =>
    Array.from(registeredDevices.values()).map((d) => ({
      ...d,
      online: connectedSockets.has(d.deviceId) ? true : d.online
    }));

  const broadcastPresence = (): void => {
    const frame = JSON.stringify({
      type: 'relay.presence',
      devices: listAllDevices()
    } satisfies CloudRelayFrame);
    for (const peer of connectedSockets.values()) {
      peer.deliver(frame);
    }
  };

  const broadcastDelta = (
    sourceDeviceId: string,
    items: CloudSyncItemRecord[],
    events: CloudSyncEventRecord[]
  ): void => {
    if (items.length === 0 && events.length === 0) {
      return;
    }
    const frameLatestSeq = Math.max(
      latestSeq,
      ...items.map((i) => i.seq),
      ...events.map((e) => e.seq)
    );
    const frame = JSON.stringify({
      type: 'sync.delta',
      serverTimeMs: serverNow(),
      latestSeq: frameLatestSeq,
      sourceDeviceId,
      ...(items.length > 0 ? { items } : {}),
      ...(events.length > 0 ? { events } : {})
    } satisfies CloudRelayFrame);
    for (const peer of connectedSockets.values()) {
      peer.deliver(frame);
    }
  };

  const fetchImpl = async (
    input: string | URL,
    init?: RequestInit
  ): Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
    text: () => Promise<string>;
  }> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body =
      typeof init?.body === 'string' && init.body.length > 0
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};

    const reply = (status: number, payload: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
      text: async () => JSON.stringify(payload)
    });

    if (method === 'GET' && url.pathname === '/v1/time') {
      return reply(200, { serverTimeMs: serverNow() });
    }

    if (
      method === 'POST' &&
      (url.pathname === '/v1/auth/email/verify' || url.pathname === '/v1/auth/oauth/complete')
    ) {
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId : `dev_${latestSeq + 1}`;
      const deviceName = typeof body.deviceName === 'string' ? body.deviceName : deviceId;
      const platform = (typeof body.platform === 'string'
        ? body.platform
        : 'macos') as CloudDevicePlatform;
      registeredDevices.set(deviceId, {
        deviceId,
        name: deviceName,
        platform,
        isHostNode: false,
        online: true,
        lastSeenAt: serverNow(),
        activeRunCount: 0,
        engines: []
      });
      return reply(200, {
        accessToken: `v08-access-token-${deviceId}`,
        refreshToken: `v08-refresh-token-${deviceId}`,
        expiresAt: Date.now() + 3600_000,
        user: {
          userId: 'usr_v08_multi_device',
          email: 'sync@example.test',
          displayName: 'Multi-Device Lead',
          providers: ['email', 'github'],
          createdAt: serverNow()
        }
      });
    }

    if (method === 'POST' && url.pathname === '/v1/auth/logout') {
      return reply(200, { ok: true });
    }

    if (method === 'POST' && url.pathname === '/v1/auth/pair/create') {
      const targetDeviceId =
        typeof body.targetDeviceId === 'string'
          ? body.targetDeviceId
          : typeof body.deviceId === 'string'
            ? body.deviceId
            : 'dev_pair';
      const pairingToken = `pair_tok_${targetDeviceId}_42`;
      return reply(200, {
        pairingToken,
        expiresAt: serverNow() + 300_000,
        expiresInSec: 300
      });
    }

    if (method === 'GET' && url.pathname === '/v1/devices') {
      return reply(200, { devices: listAllDevices() });
    }

    const deleteDeviceMatch = /^\/v1\/devices\/([^/]+)$/.exec(url.pathname);
    if (method === 'DELETE' && deleteDeviceMatch?.[1]) {
      const targetId = decodeURIComponent(deleteDeviceMatch[1]);
      if (!registeredDevices.has(targetId)) {
        return reply(404, { error: 'device_not_found', message: 'Device not found' });
      }
      registeredDevices.delete(targetId);
      connectedSockets.get(targetId)?.closeSocket();
      connectedSockets.delete(targetId);
      broadcastPresence();
      return reply(200, { ok: true, deviceId: targetId });
    }

    if (method === 'GET' && url.pathname === '/v1/delta/pull') {
      const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') ?? '0', 10) || 0;
      const items = Array.from(itemsByKey.values())
        .filter((i) => i.seq > afterSeq)
        .sort((a, b) => a.seq - b.seq);
      const events = orderedEvents.filter((e) => e.seq > afterSeq);
      const res: CloudDeltaPullResponse = {
        serverTimeMs: serverNow(),
        latestSeq,
        hasMore: false,
        items,
        events
      };
      return reply(200, res);
    }

    if (method === 'POST' && url.pathname === '/v1/delta/push') {
      const pushReq = body as unknown as CloudDeltaPushRequest;
      const itemAcks: CloudDeltaPushItemAck[] = [];
      const eventAcks: CloudDeltaPushEventAck[] = [];
      const appliedItems: CloudSyncItemRecord[] = [];
      const appliedEvents: CloudSyncEventRecord[] = [];

      for (const item of pushReq.items ?? []) {
        const key = `${item.itemKind}:${item.itemKey}`;
        const existing = itemsByKey.get(key);
        if (
          existing &&
          compareLwwTimestamps(
            { calibratedTsMs: item.calibratedTsMs, deviceId: item.deviceId },
            { calibratedTsMs: existing.calibratedTsMs, deviceId: existing.deviceId }
          ) <= 0
        ) {
          itemAcks.push({
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            applied: false,
            seq: existing.seq,
            winnerTsMs: existing.calibratedTsMs,
            winnerDeviceId: existing.deviceId
          });
          continue;
        }
        latestSeq += 1;
        const stored: CloudSyncItemRecord = {
          ...item,
          seq: latestSeq
        };
        itemsByKey.set(key, stored);
        appliedItems.push(stored);
        itemAcks.push({
          itemKind: item.itemKind,
          itemKey: item.itemKey,
          applied: true,
          seq: latestSeq,
          winnerTsMs: stored.calibratedTsMs,
          winnerDeviceId: stored.deviceId
        });
      }

      for (const evt of pushReq.events ?? []) {
        const existingEvt = eventsById.get(evt.eventId);
        if (existingEvt) {
          eventAcks.push({
            eventId: evt.eventId,
            accepted: true,
            deduplicated: true,
            seq: existingEvt.seq
          });
          continue;
        }
        latestSeq += 1;
        const storedEvt: CloudSyncEventRecord = {
          ...evt,
          seq: latestSeq
        };
        eventsById.set(evt.eventId, storedEvt);
        orderedEvents.push(storedEvt);
        appliedEvents.push(storedEvt);
        eventAcks.push({
          eventId: evt.eventId,
          accepted: true,
          deduplicated: false,
          seq: latestSeq
        });
      }

      broadcastDelta(pushReq.deviceId, appliedItems, appliedEvents);

      const res: CloudDeltaPushResponse = {
        ok: true,
        serverTimeMs: serverNow(),
        latestSeq,
        itemAcks,
        eventAcks
      };
      return reply(200, res);
    }

    return reply(404, { error: `Unhandled v0.8 mock route: ${method} ${url.pathname}` });
  };

  const webSocketFactory = (wsUrl: string): RelayWebSocketLike => {
    const parsed = new URL(wsUrl);
    let boundDeviceId = parsed.searchParams.get('deviceId') ?? 'unknown';
    const listeners = {
      open: [] as Array<(ev: { data?: unknown }) => void>,
      message: [] as Array<(ev: { data?: unknown }) => void>,
      close: [] as Array<(ev: { data?: unknown }) => void>,
      error: [] as Array<(ev: { data?: unknown }) => void>
    };
    let state = 0;

    const deliver = (rawJson: string): void => {
      if (state !== 1) return;
      for (const fn of listeners.message) {
        fn({ data: rawJson });
      }
      socket.onmessage?.({ data: rawJson });
    };

    const closeSocket = (): void => {
      if (state === 3) return;
      state = 3;
      connectedSockets.delete(boundDeviceId);
      for (const fn of listeners.close) {
        fn({});
      }
      socket.onclose?.({});
    };

    const socket: RelayWebSocketLike = {
      get readyState() {
        return state;
      },
      addEventListener(type, listener) {
        listeners[type].push(listener);
      },
      send(rawJson: string) {
        const frame = JSON.parse(rawJson) as CloudRelayFrame;
        if (frame.type === 'relay.hello') {
          boundDeviceId = frame.deviceId;
          registeredDevices.set(frame.deviceId, {
            deviceId: frame.deviceId,
            name: frame.name,
            platform: frame.platform,
            isHostNode: frame.isHostNode,
            online: true,
            lastSeenAt: serverNow(),
            activeRunCount: frame.activeRunCount,
            engines: frame.engines,
            ...(frame.appVersion ? { appVersion: frame.appVersion } : {})
          });
          connectedSockets.set(frame.deviceId, {
            deviceId: frame.deviceId,
            deliver,
            closeSocket
          });
          broadcastPresence();
        }
      },
      close() {
        closeSocket();
        broadcastPresence();
      }
    };

    queueMicrotask(() => {
      if (state === 0) {
        state = 1;
        connectedSockets.set(boundDeviceId, {
          deviceId: boundDeviceId,
          deliver,
          closeSocket
        });
        for (const fn of listeners.open) {
          fn({});
        }
        socket.onopen?.({});
      }
    });

    return socket;
  };

  return {
    itemsByKey,
    eventsById,
    orderedEvents,
    registeredDevices,
    connectedSockets,
    broadcastDelta,
    fetchImpl,
    webSocketFactory
  };
}

describe('Fugue v0.8.0 Lock-Free Calibrated-Millisecond Delta Sync & Zero-Account LAN Pairing', () => {
  it('strips thinking & tool logs from canonical transcripts and orders LWW / LAN IPv4 deterministically', () => {
    expect(
      compareLwwTimestamps(
        { calibratedTsMs: 1_700_000_500, deviceId: 'dev_a' },
        { calibratedTsMs: 1_700_000_499, deviceId: 'dev_z' }
      )
    ).toBeGreaterThan(0);
    expect(
      compareLwwTimestamps(
        { calibratedTsMs: 1_700_000_500, deviceId: 'dev_b' },
        { calibratedTsMs: 1_700_000_500, deviceId: 'dev_a' }
      )
    ).toBeGreaterThan(0);

    const messages: CanonicalMessage[] = [
      {
        id: 'msg_u1',
        role: 'user',
        turnIndex: 0,
        createdAt: 1000,
        blocks: [{ type: 'text', text: 'Summarize quarterly latency metrics' }]
      },
      {
        id: 'msg_a1_tool',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 1010,
        blocks: [
          { type: 'thinking', thinking: 'LONG_INTERNAL_THINKING_1' },
          { type: 'text', text: 'Checking metrics table...' },
          { type: 'tool_call', callId: 'c1', toolName: 'update_plan', args: {} }
        ]
      },
      {
        id: 'msg_tool_res',
        role: 'user',
        turnIndex: 2,
        createdAt: 1020,
        blocks: [
          {
            type: 'tool_result',
            callId: 'c1',
            toolName: 'update_plan',
            content: 'RAW_TOOL_STDOUT_DUMP',
            isError: false
          }
        ]
      },
      {
        id: 'msg_a1_final',
        role: 'assistant',
        turnIndex: 3,
        createdAt: 1030,
        blocks: [
          { type: 'thinking', thinking: 'LONG_INTERNAL_THINKING_2' },
          { type: 'text', text: 'P95 latency improved from 42ms to 18ms.' }
        ]
      },
      {
        id: 'msg_sys_resume',
        role: 'user',
        turnIndex: 4,
        createdAt: 1040,
        blocks: [{ type: 'text', text: `${AUTO_RESUME_PROMPT_PREFIX} resume` }]
      }
    ];

    const stripped = stripCanonicalMessagesForSync(messages);
    expect(stripped).toEqual([
      {
        messageId: 'msg_u1',
        role: 'user',
        text: 'Summarize quarterly latency metrics',
        createdAtMs: 1000
      },
      {
        messageId: 'msg_a1_final',
        role: 'assistant',
        text: 'P95 latency improved from 42ms to 18ms.',
        createdAtMs: 1030
      }
    ]);

    const fakeIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      lo0: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8'
        }
      ],
      utun2: [
        {
          address: '172.20.4.18',
          netmask: '255.255.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:01',
          internal: false,
          cidr: '172.20.4.18/16'
        }
      ],
      en0: [
        {
          address: '172.16.10.25',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:02',
          internal: false,
          cidr: '172.16.10.25/24'
        }
      ]
    };
    expect(detectPrimaryLanIpv4(fakeIfaces)).toBe('172.16.10.25');
  });

  it(
    'calibrates NTP clock offset and defends per-item LWW settings against delayed offline subway packets',
    async () => {
      const dataDirA = await makeTempDir('fugue-v08-lww-a-');
      const dataDirB = await makeTempDir('fugue-v08-lww-b-');

      let authoritativeServerClockMs = 1_780_000_000_000;
      const hub = createInMemoryV08DeltaCloudHub({
        serverTimeFn: () => authoritativeServerClockMs
      });

      // Device A local wall clock is skewed 60 seconds BEHIND the server!
      const skewedLocalClockA = () => authoritativeServerClockMs - 60_000;
      const normalLocalClockB = () => authoritativeServerClockMs;

      const noopProvider = createScriptedProvider(() => [
        { type: 'text_delta', delta: 'ok' },
        {
          type: 'usage',
          usage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 2 }
        },
        { type: 'done', stopReason: 'end_turn' }
      ]);

      const daemonA = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDirA,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          provider: noopProvider,
          now: skewedLocalClockA,
          cloudServerUrl: 'https://cloud.example.test',
          cloudFetchImpl: hub.fetchImpl,
          cloudWebSocketFactory: hub.webSocketFactory
        }
      );
      daemonsToShutdown.push(daemonA);

      const daemonB = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDirB,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          provider: noopProvider,
          now: normalLocalClockB,
          cloudServerUrl: 'https://cloud.example.test',
          cloudFetchImpl: hub.fetchImpl,
          cloudWebSocketFactory: hub.webSocketFactory
        }
      );
      daemonsToShutdown.push(daemonB);

      const rpcA = makeRpcCaller(daemonA);
      const rpcB = makeRpcCaller(daemonB);

      const loginA = await rpcA<CloudVerifyEmailRpcResult>('cloud.verifyEmail', {
        email: 'sync@example.test',
        code: '123456',
        serverUrl: 'https://cloud.example.test'
      });
      expect(loginA.status.clockOffsetMs).toBe(60_000);
      expect(daemonA.cloudConnector.calibratedNowMs()).toBe(authoritativeServerClockMs);

      await rpcB<CloudCompleteOAuthRpcResult>('cloud.completeOAuth', {
        provider: 'github',
        code: 'gh_oauth_1',
        serverUrl: 'https://cloud.example.test'
      });

      const passphrase = 'v08-delta-sync-passphrase';
      await rpcA<CloudUnlockSyncRpcResult>('cloud.unlockSync', { passphrase });
      await rpcB<CloudUnlockSyncRpcResult>('cloud.unlockSync', { passphrase });

      await waitUntil(() => hub.connectedSockets.size === 2);

      // Device A mutates preferences at T + 5,000ms (despite skewed local clock, calibratedTsMs is T + 5,000ms!)
      authoritativeServerClockMs += 5_000;
      await rpcA('preferences.update', {
        customInstructions: 'Newest calibrated preference at T+5s',
        swarmMaxWorkers: 7
      });

      await waitUntil(
        () =>
          daemonB.runtimeSettings.getGeneralPreferences().customInstructions ===
          'Newest calibrated preference at T+5s'
      );
      expect(daemonB.runtimeSettings.getGeneralPreferences().swarmMaxWorkers).toBe(7);

      const statusA = await rpcA<CloudGetStatusRpcResult>('cloud.getStatus');
      expect(statusA.status.syncCursorSeq).toBeGreaterThan(0);
      expect(statusA.status.pendingOutboxCount).toBe(0);

      // Simulate a delayed subway/high-speed-rail offline packet arriving now with an OLDER timestamp (T - 15s)
      const prefRecordOnHub = hub.itemsByKey.get('preference:general')!;
      expect(prefRecordOnHub).toBeDefined();
      const derivedStaleKey = await deriveE2eeKey(
        passphrase,
        prefRecordOnHub.envelope.kdfSaltBase64
      );
      const staleTs = authoritativeServerClockMs - 20_000;
      const nextSeqBase = Math.max(statusA.status.syncCursorSeq ?? 0, prefRecordOnHub.seq);
      const staleItem: CloudSyncItemRecord = {
        seq: nextSeqBase + 1,
        itemKind: 'preference',
        itemKey: 'general',
        calibratedTsMs: staleTs,
        deviceId: 'dev_subway_phone',
        envelope: encryptE2eeEnvelope({
          payload: {
            generalPreferences: {
              ...daemonA.runtimeSettings.getGeneralPreferences(),
              customInstructions: 'STALE_SUBWAY_OVERWRITE_ATTEMPT'
            }
          },
          key: derivedStaleKey.key,
          kdfSaltBase64: derivedStaleKey.kdfSaltBase64,
          keyFingerprint: derivedStaleKey.keyFingerprint,
          revision: 1,
          deviceId: 'dev_subway_phone',
          now: staleTs
        })
      };
      hub.broadcastDelta('dev_subway_phone', [staleItem], []);
      await new Promise((r) => setTimeout(r, 60));

      // Stale packet MUST NOT overwrite newer calibrated settings on either device!
      expect(daemonA.runtimeSettings.getGeneralPreferences().customInstructions).toBe(
        'Newest calibrated preference at T+5s'
      );
      expect(daemonB.runtimeSettings.getGeneralPreferences().customInstructions).toBe(
        'Newest calibrated preference at T+5s'
      );

      // A genuinely newer packet (T + 30s) DOES win LWW in real time!
      const newerTs = authoritativeServerClockMs + 30_000;
      const newerItem: CloudSyncItemRecord = {
        seq: nextSeqBase + 2,
        itemKind: 'preference',
        itemKey: 'general',
        calibratedTsMs: newerTs,
        deviceId: 'dev_harmony_tablet',
        envelope: encryptE2eeEnvelope({
          payload: {
            generalPreferences: {
              ...daemonA.runtimeSettings.getGeneralPreferences(),
              customInstructions: 'Fresh HarmonyOS tablet instruction at T+30s'
            }
          },
          key: derivedStaleKey.key,
          kdfSaltBase64: derivedStaleKey.kdfSaltBase64,
          keyFingerprint: derivedStaleKey.keyFingerprint,
          revision: 1,
          deviceId: 'dev_harmony_tablet',
          now: newerTs
        })
      };
      hub.broadcastDelta('dev_harmony_tablet', [newerItem], []);

      await waitUntil(
        () =>
          daemonA.runtimeSettings.getGeneralPreferences().customInstructions ===
          'Fresh HarmonyOS tablet instruction at T+30s'
      );
      await waitUntil(
        () =>
          daemonB.runtimeSettings.getGeneralPreferences().customInstructions ===
          'Fresh HarmonyOS tablet instruction at T+30s'
      );
    },
    20_000
  );

  it(
    'streams real-time standalone conversations across devices while stripping thinking & tool bloat and emitting live SSE events',
    async () => {
      const dataDirA = await makeTempDir('fugue-v08-conv-a-');
      const dataDirB = await makeTempDir('fugue-v08-conv-b-');

      const hub = createInMemoryV08DeltaCloudHub();
      const passphrase = 'v08-realtime-conv-passphrase';

      const providerWithThinkingAndTool = createScriptedProvider((_req, callIdx) => {
        if (callIdx === 0) {
          return [
            {
              type: 'thinking_delta',
              delta: 'INTERNAL_SECRET_THINKING_STEP_1_NEVER_SYNC'
            },
            {
              type: 'tool_call_start',
              index: 0,
              callId: 'call_plan_1',
              toolName: 'update_plan'
            },
            {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({
                title: 'VERBOSE_INTERNAL_TOOL_LOG_NEVER_SYNC',
                steps: [{ id: 's1', title: 'Compute architecture', status: 'completed' }]
              })
            },
            { type: 'tool_call_end', index: 0 },
            {
              type: 'usage',
              usage: { inputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 30 }
            },
            { type: 'done', stopReason: 'tool_calls' }
          ];
        }
        return [
          {
            type: 'thinking_delta',
            delta: 'INTERNAL_SECRET_THINKING_STEP_2_NEVER_SYNC'
          },
          {
            type: 'text_delta',
            delta: 'Clean final multi-device architecture answer.'
          },
          {
            type: 'usage',
            usage: { inputTokens: 110, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
          },
          { type: 'done', stopReason: 'end_turn' }
        ];
      });

      const daemonA = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDirA,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          provider: providerWithThinkingAndTool,
          cloudServerUrl: 'https://cloud.example.test',
          cloudFetchImpl: hub.fetchImpl,
          cloudWebSocketFactory: hub.webSocketFactory
        }
      );
      daemonsToShutdown.push(daemonA);

      const daemonB = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDirB,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          provider: providerWithThinkingAndTool,
          cloudServerUrl: 'https://cloud.example.test',
          cloudFetchImpl: hub.fetchImpl,
          cloudWebSocketFactory: hub.webSocketFactory
        }
      );
      daemonsToShutdown.push(daemonB);

      const liveEventsOnB: EventEnvelope[] = [];
      daemonB.orchestrator.onEvent((env) => {
        if (env.runId.startsWith(REMOTE_SYNC_EVENT_RUN_PREFIX)) {
          liveEventsOnB.push(env);
        }
      });

      const rpcA = makeRpcCaller(daemonA);
      const rpcB = makeRpcCaller(daemonB);

      await rpcA<CloudVerifyEmailRpcResult>('cloud.verifyEmail', {
        email: 'sync@example.test',
        code: '123456',
        serverUrl: 'https://cloud.example.test'
      });
      await rpcB<CloudVerifyEmailRpcResult>('cloud.verifyEmail', {
        email: 'sync@example.test',
        code: '123456',
        serverUrl: 'https://cloud.example.test'
      });

      await rpcA<CloudUnlockSyncRpcResult>('cloud.unlockSync', { passphrase });
      await rpcB<CloudUnlockSyncRpcResult>('cloud.unlockSync', { passphrase });
      await waitUntil(() => hub.connectedSockets.size === 2);

      // Create standalone session & send prompt on Device A; verify automatic real-time sync to Device B!
      const standalone = await rpcA<AgentInstanceSummary>('chat.createStandalone', {
        displayName: 'Lock-Free Sync Thread',
        modelId: 'gpt-4.1'
      });
      const sendRes = await rpcA<SessionSendRpcResult>('session.send', {
        projectId: standalone.projectId,
        agentId: standalone.agentId,
        prompt: 'Give me the final lock-free delta sync summary'
      });
      await daemonA.sessionHost.waitForRun(sendRes.runId);

      // Wait for real-time WebSocket `sync.delta` delivery to materialize on Device B without manual syncNow!
      await waitUntil(() => {
        const msgs = daemonB.sessionHost.getAgentMessages(standalone.agentId);
        return msgs.length === 2;
      });

      const syncedAgentOnB = daemonB.orchestrator.store.getAgent(standalone.agentId);
      expect(syncedAgentOnB?.displayName).toBe('Lock-Free Sync Thread');

      const msgsOnB = daemonB.sessionHost.getAgentMessages(standalone.agentId);
      expect(msgsOnB.map((m) => m.role)).toEqual(['user', 'assistant']);
      const flatTextOnB = msgsOnB
        .flatMap((m) => m.blocks.map((b) => (b.type === 'text' ? b.text : '')))
        .join('\n');
      expect(flatTextOnB).toContain('Give me the final lock-free delta sync summary');
      expect(flatTextOnB).toContain('Clean final multi-device architecture answer.');
      expect(flatTextOnB).not.toContain('NEVER_SYNC');
      expect(msgsOnB.every((m) => m.blocks.every((b) => b.type === 'text'))).toBe(true);

      // Verify decrypted server events also never received intermediate thinking or raw tool output
      const assistantEventsOnServer = hub.orderedEvents.filter(
        (e) =>
          e.conversationId === standalone.agentId &&
          e.eventType === 'message.assistant_result'
      );
      expect(assistantEventsOnServer).toHaveLength(1);
      const decryptedServerAssistant = await decryptE2eeEnvelope<SyncedConversationMessagePayload>({
        envelope: assistantEventsOnServer[0]!.envelope,
        passphrase
      });
      expect(decryptedServerAssistant.payload.text).toBe(
        'Clean final multi-device architecture answer.'
      );
      expect(JSON.stringify(decryptedServerAssistant.payload)).not.toContain('NEVER_SYNC');

      // Verify live SSE events fired on Device B so open Desktop windows update immediately
      expect(liveEventsOnB.some((e) => e.payload.type === 'message.user')).toBe(true);
      expect(
        liveEventsOnB.some(
          (e) =>
            e.payload.type === 'message.delta' &&
            e.payload.delta === 'Clean final multi-device architecture answer.'
        )
      ).toBe(true);
      expect(liveEventsOnB.some((e) => e.payload.type === 'run.finished')).toBe(true);
    },
    20_000
  );

  it(
    'supports multi-platform cloud.revokeDevice and zero-account LAN direct pairing with Bearer-authenticated LAN Host-header enforcement',
    async () => {
      const dataDir = await makeTempDir('fugue-v08-lan-revoke-');
      const hub = createInMemoryV08DeltaCloudHub();

      // Pre-seed multi-instance devices across HarmonyOS, HarmonyOS PC, iOS, Android, and Windows
      hub.registeredDevices.set('dev_harmony_phone_1', {
        deviceId: 'dev_harmony_phone_1',
        name: 'Mate 70 Pro',
        platform: 'harmonyos',
        isHostNode: false,
        online: true,
        lastSeenAt: Date.now(),
        activeRunCount: 0,
        engines: []
      });
      hub.registeredDevices.set('dev_harmony_pc_1', {
        deviceId: 'dev_harmony_pc_1',
        name: 'MateBook Fold HarmonyOS',
        platform: 'harmonyos-pc',
        isHostNode: false,
        online: false,
        lastSeenAt: Date.now() - 30_000,
        activeRunCount: 0,
        engines: []
      });

      const daemon = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDir,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          allowLanPairing: false,
          lanHostOverride: '172.16.10.25',
          cloudServerUrl: 'https://cloud.example.test',
          cloudFetchImpl: hub.fetchImpl,
          cloudWebSocketFactory: hub.webSocketFactory
        }
      );
      daemonsToShutdown.push(daemon);
      const rpc = makeRpcCaller(daemon);

      const sendRawHttpRpc = (headers: Record<string, string>): Promise<{ status: number; body: string }> =>
        new Promise((resolve, reject) => {
          const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'gateway.ping' });
          const req = httpRequest(
            {
              hostname: '127.0.0.1',
              port: daemon.started.port,
              path: '/rpc',
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload)),
                ...headers
              }
            },
            (res) => {
              let chunks = '';
              res.setEncoding('utf8');
              res.on('data', (chunk) => {
                chunks += chunk;
              });
              res.on('end', () => {
                resolve({ status: res.statusCode ?? 0, body: chunks });
              });
            }
          );
          req.on('error', reject);
          req.write(payload);
          req.end();
        });

      // 1. Before LAN pairing / Host Relay is enabled: LAN Host header is rejected (403 FORBIDDEN_HOST)
      const statusBeforeLan = await rpc<CloudGetStatusRpcResult>('cloud.getStatus');
      expect(statusBeforeLan.status.loggedIn).toBe(false);
      expect(statusBeforeLan.status.lanPairing).toBeUndefined();

      const blockedLanRes = await sendRawHttpRpc({
        Host: `172.16.10.25:${daemon.started.port}`,
        Authorization: `Bearer ${daemon.started.token}`
      });
      expect(blockedLanRes.status).toBe(403);

      // 2. Enable zero-account Host Relay / LAN Pairing WITHOUT logging into Cloud!
      const enabledLan = await rpc<CloudSetHostRelayRpcResult>('cloud.setHostRelay', {
        enabled: true,
        deviceName: 'Studio Mac Pro'
      });
      expect(enabledLan.status.loggedIn).toBe(false);
      expect(enabledLan.status.lanPairing).toEqual({
        lanUrl: `http://172.16.10.25:${daemon.started.port}`,
        qrPayload: `fugue://lan?host=172.16.10.25&port=${daemon.started.port}&token=${encodeURIComponent(daemon.started.token)}&name=${encodeURIComponent('Studio Mac Pro')}`,
        host: '172.16.10.25',
        port: daemon.started.port,
        deviceName: 'Studio Mac Pro'
      });

      // Missing Bearer token over LAN -> still 403 FORBIDDEN_TOKEN
      const noAuthLanRes = await sendRawHttpRpc({
        Host: `172.16.10.25:${daemon.started.port}`
      });
      expect(noAuthLanRes.status).toBe(403);

      // DNS rebinding domain Host header with valid Bearer token -> still 403 FORBIDDEN_HOST
      const rebindRes = await sendRawHttpRpc({
        Host: `attacker-rebind.example:${daemon.started.port}`,
        Authorization: `Bearer ${daemon.started.token}`
      });
      expect(rebindRes.status).toBe(403);

      // Authenticated LAN IPv4 Bearer request from mobile phone -> 200 OK!
      const okLanRes = await sendRawHttpRpc({
        Host: `172.16.10.25:${daemon.started.port}`,
        Authorization: `Bearer ${daemon.started.token}`
      });
      expect(okLanRes.status).toBe(200);
      expect(JSON.parse(okLanRes.body)).toMatchObject({
        result: { ok: true, status: 'ready' }
      });

      // 3. Sign in and verify multi-platform device list + cloud.revokeDevice
      const loggedIn = await rpc<CloudVerifyEmailRpcResult>('cloud.verifyEmail', {
        email: 'sync@example.test',
        code: '123456',
        serverUrl: 'https://cloud.example.test'
      });
      expect(
        loggedIn.status.devices.some(
          (d) => d.deviceId === 'dev_harmony_phone_1' && d.platform === 'harmonyos'
        )
      ).toBe(true);
      expect(
        loggedIn.status.devices.some(
          (d) => d.deviceId === 'dev_harmony_pc_1' && d.platform === 'harmonyos-pc'
        )
      ).toBe(true);

      // Cannot revoke self device via cloud.revokeDevice
      await expect(
        rpc<CloudRevokeDeviceRpcResult>('cloud.revokeDevice', {
          targetDeviceId: loggedIn.status.deviceId
        })
      ).rejects.toThrow(/Cannot revoke the current active device/);

      // Revoke remote HarmonyOS phone
      const revoked = await rpc<CloudRevokeDeviceRpcResult>('cloud.revokeDevice', {
        targetDeviceId: 'dev_harmony_phone_1'
      });
      expect(revoked.ok).toBe(true);
      expect(
        revoked.status.devices.some((d) => d.deviceId === 'dev_harmony_phone_1')
      ).toBe(false);
      expect(
        revoked.status.devices.some((d) => d.deviceId === 'dev_harmony_pc_1')
      ).toBe(true);
    },
    20_000
  );

  it(
    'auto-upgrades persisted legacy placeholder serverUrl to FUGUE_CLOUD_SERVER_URL and mints cloud.createPairToken QR payloads',
    async () => {
      const dataDir = await makeTempDir('fugue-v08-pair-url-');
      const hub = createInMemoryV08DeltaCloudHub();

      // Seed legacy placeholder `'https://cloud.fugue.app'` in persisted cloud-state.json
      await writeFile(
        join(dataDir, 'cloud-state.json'),
        JSON.stringify(
          {
            version: 2,
            deviceId: 'dev_mac_studio_pair',
            deviceName: 'Founder Mac Studio',
            serverUrl: LEGACY_PLACEHOLDER_CLOUD_SERVER_URL,
            hostRelayEnabled: false,
            domainRevisions: {},
            syncCursorSeq: 0,
            clockOffsetMs: 0,
            itemVersions: {},
            itemDigests: {},
            syncedConversationIds: [],
            appliedEventIds: []
          },
          null,
          2
        ),
        'utf8'
      );

      const prevEnvUrl = process.env.FUGUE_CLOUD_SERVER_URL;
      process.env.FUGUE_CLOUD_SERVER_URL = 'https://live-sync.example.test///';
      try {
        expect(resolveDefaultCloudServerUrl()).toBe('https://live-sync.example.test');
      } finally {
        if (prevEnvUrl === undefined) {
          delete process.env.FUGUE_CLOUD_SERVER_URL;
        } else {
          process.env.FUGUE_CLOUD_SERVER_URL = prevEnvUrl;
        }
      }

      const daemon = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDir,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex'),
          FUGUE_CLOUD_SERVER_URL: 'https://live-sync.example.test/'
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          cloudFetchImpl: hub.fetchImpl,
          cloudWebSocketFactory: hub.webSocketFactory
        }
      );
      daemonsToShutdown.push(daemon);
      const rpc = makeRpcCaller(daemon);

      const initialStatus = await rpc<CloudGetStatusRpcResult>('cloud.getStatus');
      expect(initialStatus.status.serverUrl).toBe('https://live-sync.example.test');
      expect(initialStatus.status.deviceId).toBe('dev_mac_studio_pair');

      // Must reject cloud.createPairToken when logged out
      await expect(rpc<CloudCreatePairTokenRpcResult>('cloud.createPairToken')).rejects.toThrow(
        /CLOUD_UNAUTHENTICATED/
      );

      // Sign in without specifying serverUrl — uses upgraded `https://live-sync.example.test` automatically!
      await rpc<CloudVerifyEmailRpcResult>('cloud.verifyEmail', {
        email: 'sync@example.test',
        code: '123456'
      });

      const pair = await rpc<CloudCreatePairTokenRpcResult>('cloud.createPairToken');
      expect(pair.token).toBe('pair_tok_dev_mac_studio_pair_42');
      expect(pair.qrPayload).toBe(
        `fugue://pair?server=${encodeURIComponent('https://live-sync.example.test')}&token=${encodeURIComponent('pair_tok_dev_mac_studio_pair_42')}&deviceId=${encodeURIComponent('dev_mac_studio_pair')}`
      );
      expect(Number.isNaN(Date.parse(pair.expiresAt))).toBe(false);
    },
    20_000
  );
});
