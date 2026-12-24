import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveE2eeKeyMaterial, encryptE2eeEnvelope } from '@fugue/client-core';
import type {
  CloudAuthSession,
  CloudDeltaPullResponse,
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudRelayFrame,
  CloudSyncItemRecord
} from '@fugue/protocol';

const nativeMockState = vi.hoisted(() => {
  const secureMap = new Map<string, string>();
  const fsFiles = new Map<string, string>();
  const openedUrls: string[] = [];
  const startedIntents: Array<{ action: string; params: Record<string, unknown> }> = [];
  let nextDownloadBytes: Buffer = Buffer.alloc(0);
  let onPauseCallback: (() => void) | null = null;
  let holdDownloadResolve: (() => void) | null = null;
  let holdNextDownload = false;
  let mockCacheDirectory: string | null = 'file:///mock-cache/';

  return {
    secureMap,
    fsFiles,
    openedUrls,
    startedIntents,
    getCacheDirectory: () => mockCacheDirectory,
    setCacheDirectory: (dir: string | null) => {
      mockCacheDirectory = dir;
    },
    getNextDownloadBytes: () => nextDownloadBytes,
    setNextDownloadBytes: (buf: Buffer) => {
      nextDownloadBytes = buf;
    },
    setHoldNextDownload: (val: boolean) => {
      holdNextDownload = val;
    },
    shouldHoldDownload: () => holdNextDownload,
    setHoldResolve: (fn: (() => void) | null) => {
      holdDownloadResolve = fn;
    },
    releaseHeldDownload: () => {
      holdNextDownload = false;
      const fn = holdDownloadResolve;
      holdDownloadResolve = null;
      fn?.();
    },
    setPauseCallback: (fn: (() => void) | null) => {
      onPauseCallback = fn;
    },
    triggerPause: () => {
      onPauseCallback?.();
    },
    resetAll: () => {
      secureMap.clear();
      fsFiles.clear();
      openedUrls.length = 0;
      startedIntents.length = 0;
      nextDownloadBytes = Buffer.alloc(0);
      holdNextDownload = false;
      holdDownloadResolve = null;
      onPauseCallback = null;
      mockCacheDirectory = 'file:///mock-cache/';
    }
  };
});

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  Linking: {
    openURL: vi.fn(async (url: string) => {
      nativeMockState.openedUrls.push(url);
    })
  }
}));

vi.mock('expo-intent-launcher', () => ({
  startActivityAsync: vi.fn(async (action: string, params: Record<string, unknown>) => {
    nativeMockState.startedIntents.push({ action, params });
  })
}));

vi.mock('expo-clipboard', () => ({
  setStringAsync: vi.fn(async () => undefined),
  getStringAsync: vi.fn(async () => '')
}));

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async (k: string) => nativeMockState.secureMap.get(k) ?? null),
  setItemAsync: vi.fn(async (k: string, v: string) => {
    nativeMockState.secureMap.set(k, v);
  }),
  deleteItemAsync: vi.fn(async (k: string) => {
    nativeMockState.secureMap.delete(k);
  })
}));

vi.mock('expo-file-system', () => ({
  documentDirectory: 'file:///mock-docs/',
  get cacheDirectory() {
    return nativeMockState.getCacheDirectory();
  },
  EncodingType: { UTF8: 'utf8', Base64: 'base64' },
  getInfoAsync: vi.fn(async (uri: string) => {
    const rawB64 = nativeMockState.fsFiles.get(uri);
    if (rawB64 === undefined) return { exists: false, isDirectory: false };
    const byteLen = uri.endsWith('.apk')
      ? Buffer.from(rawB64, 'base64').length
      : Buffer.byteLength(rawB64, 'utf8');
    return { exists: true, isDirectory: false, size: byteLen, uri };
  }),
  readAsStringAsync: vi.fn(
    async (uri: string, opts?: { encoding?: string; position?: number; length?: number }) => {
      const stored = nativeMockState.fsFiles.get(uri);
      if (stored === undefined) throw new Error(`ENOENT: ${uri}`);
      if (opts?.encoding === 'base64') {
        const buf = Buffer.from(stored, 'base64');
        const pos = opts.position ?? 0;
        const len = opts.length ?? buf.length - pos;
        return buf.subarray(pos, pos + len).toString('base64');
      }
      return stored;
    }
  ),
  writeAsStringAsync: vi.fn(async (uri: string, content: string) => {
    nativeMockState.fsFiles.set(uri, content);
  }),
  moveAsync: vi.fn(async ({ from, to }: { from: string; to: string }) => {
    const content = nativeMockState.fsFiles.get(from);
    if (content === undefined) throw new Error(`ENOENT move: ${from}`);
    nativeMockState.fsFiles.set(to, content);
    nativeMockState.fsFiles.delete(from);
  }),
  deleteAsync: vi.fn(async (uri: string) => {
    nativeMockState.fsFiles.delete(uri);
    if (uri.endsWith('/')) {
      for (const k of Array.from(nativeMockState.fsFiles.keys())) {
        if (k.startsWith(uri)) nativeMockState.fsFiles.delete(k);
      }
    }
  }),
  makeDirectoryAsync: vi.fn(async () => undefined),
  readDirectoryAsync: vi.fn(async () => []),
  getContentUriAsync: vi.fn(async (uri: string) => `content://fugue.provider/${uri.split('/').pop()}`),
  createDownloadResumable: vi.fn((_url: string, targetUri: string) => ({
    pauseAsync: async () => {
      nativeMockState.triggerPause();
    },
    downloadAsync: async () => {
      if (nativeMockState.shouldHoldDownload()) {
        await new Promise<void>((resolve) => nativeMockState.setHoldResolve(resolve));
      }
      nativeMockState.fsFiles.set(targetUri, nativeMockState.getNextDownloadBytes().toString('base64'));
      return { status: 200, uri: targetUri };
    }
  }))
}));

import * as FileSystem from 'expo-file-system';
import {
  InMemoryMobileDocumentStore,
  InMemoryMobileStorage,
  MobileStore,
  type MobileDocumentStore
} from '../store';
import { selectLruEvictedConversationIds, evictStaleConversationDocs } from '../store/document-lru';
import { getHostRetryBinding, registerHostRetryBinding } from '../store/host-retry-registry';
import { createEmptyHostCache } from '../store/selectors';
import { runWithFreshCloudToken } from '../store/auth-slice';
import type { MobileStoreInternals } from '../store/types';
import {
  DOC_INDEX_META_PATH,
  LEGACY_STORAGE_AUTH_KEY,
  LEGACY_STORAGE_STATE_KEY,
  STORAGE_AUTH_KEY,
  STORAGE_SECRETS_KEY,
  STORAGE_STATE_KEY,
  conversationMessagesPath,
  migrateLegacyStateBlob
} from '../store/storage-migration';
import { POCKET_DIRECT_NODE_ID } from './mobile-types';
import { HostRelayClient } from './relay/host-relay-client';
import { LanDirectClient } from './relay/lan-direct-client';
import { createLanProjectEventSubscription } from './relay/lan-event-stream';
import { openProgressiveXhrSse, type ProgressiveXhrLike } from './direct/sse-parser';
import { checkGitHubAndroidRelease, compareSemverVersions } from './relay/cloud-api-client';
import type { MobileFetchLike, WebSocketLike } from './relay/types';
import { createSecureMobileStorageAdapter } from '../utils/native-bridge/storage';
import { createFileSystemDocumentStore } from '../utils/native-bridge/document-store';
import { downloadAndInstallAndroidApk, createApkDownloadCancelHandle } from '../utils/native-bridge/apk-updater';
import { computeFileSha256Hex } from '../utils/native-bridge/apk-sha256';

function makeAuth(userId: string, email: string): CloudAuthSession {
  return {
    accessToken: `tok_${userId}`,
    refreshToken: `ref_${userId}`,
    expiresAt: Date.now() + 900_000,
    serverUrl: 'https://cloud.fugue.test',
    user: { userId, email, displayName: userId, providers: ['email'], createdAt: 1 }
  };
}

describe('Phase 1 Commercialization Stability Clean-Up — 4 P0s + 4 P1s', () => {
  beforeEach(() => {
    nativeMockState.resetAll();
  });

  it('QA-P0-01: evicts RAM over 50 chats & clears non-active cache WITHOUT deleting disk files, losslessly reloading #1', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const store = new MobileStore({ deviceId: 'mob-p0-01', storage, documentStore: docStore });

    const firstId = store.getSnapshot().activeStandaloneSessionId;
    store.updateStandaloneSession(firstId, (s) => ({
      ...s,
      title: 'Offline Treasure #1',
      messages: [
        { id: 'u-1', projectId: 'proj-general', agentId: firstId, runId: 'r1', role: 'user', turn: 1, text: 'Keep forever', createdAt: 10 },
        { id: 'a-1', projectId: 'proj-general', agentId: firstId, runId: 'r1', role: 'assistant', turn: 1, text: 'Saved on disk', createdAt: 11 }
      ],
      diffs: [{ id: 'd-1', projectId: 'proj-general', agentId: firstId, filePath: 'a.ts', toolName: 'edit', additions: 1, deletions: 0, diffPreview: '+x', updatedAt: 11 }],
      activePlan: { agentId: firstId, title: 'P', steps: [{ id: 's1', title: 'Step 1', status: 'completed' }], updatedAt: 11 }
    }));

    for (let i = 0; i < 55; i += 1) {
      const created = store.createStandaloneSession({ title: `Conv ${i + 2}` });
      store.updateStandaloneSession(created.sessionId, (s) => ({
        ...s,
        messages: [{ id: `m_${i}`, projectId: 'proj-general', agentId: created.sessionId, runId: `r_${i}`, role: 'user', turn: 1, text: `msg ${i}`, createdAt: 100 + i }]
      }));
    }
    await store.persistToStorage();

    // First session should be unloaded from RAM after >50 docs, yet MUST remain on disk!
    const unloaded = store.getSnapshot().standaloneSessions.find((s) => s.sessionId === firstId);
    expect(unloaded?.transcriptLoaded).toBe(false);
    expect(unloaded?.messages).toHaveLength(0);
    const rawOnDisk = await docStore.readJson<{ messages: unknown[] }>(conversationMessagesPath(firstId));
    expect(rawOnDisk?.messages).toHaveLength(2);

    // Clear non-active cache also keeps disk files untouched
    const clearRes = await store.clearLocalDocumentCache();
    expect(clearRes.evictedCount).toBeGreaterThanOrEqual(40);
    expect(await docStore.readJson<{ messages: unknown[] }>(conversationMessagesPath(firstId))).not.toBeNull();

    // Clicking session #1 losslessly restores messages + diffs + plan from disk!
    store.selectStandaloneSession(firstId);
    await store.ensureConversationLoaded(firstId);
    const reloaded = store.getSnapshot().standaloneSessions.find((s) => s.sessionId === firstId);
    expect(reloaded?.transcriptLoaded).toBe(true);
    expect(reloaded?.messages.map((m) => m.text)).toEqual(['Keep forever', 'Saved on disk']);
    expect(reloaded?.diffs).toHaveLength(1);
    expect(reloaded?.activePlan?.steps[0]?.title).toBe('Step 1');
  });

  it('QA-P0-02: serializes concurrent sync.delta frames, backfills gaps without jumping syncCursorSeq, and resolves LWW applied:false via remote pull before clearing outbox', async () => {
    const pass = 'SyncPass#02';
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    let serverSeq = 1;
    let pullShouldFail = true;
    const serverItems = new Map<string, CloudSyncItemRecord>();

    const winnerEnv = await encryptE2eeEnvelope(
      { key: 'themeTint', value: 'oled', updatedAt: 5_000 },
      { passphrase: pass, deviceId: 'desk_z', kdfSaltBase64: salt, now: 5_000 }
    );
    serverItems.set('preference:themeTint', {
      seq: 3,
      itemKind: 'preference',
      itemKey: 'themeTint',
      calibratedTsMs: 5_000,
      deviceId: 'desk_z',
      envelope: winnerEnv
    });

    const gapItemEnv = await encryptE2eeEnvelope(
      { key: 'compactMode', value: true, updatedAt: 4_000 },
      { passphrase: pass, deviceId: 'desk_z', kdfSaltBase64: salt, now: 4_000 }
    );
    serverItems.set('preference:compactMode', {
      seq: 2,
      itemKind: 'preference',
      itemKey: 'compactMode',
      calibratedTsMs: 4_000,
      deviceId: 'desk_z',
      envelope: gapItemEnv
    });
    serverSeq = 3;

    const pullCursorsSeen: number[] = [];
    const store = new MobileStore({
      deviceId: 'mob_p0_02',
      now: () => 1_000,
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 1_000 }), json: async () => ({ serverTimeMs: 1_000 }) };
        }
        if (url.includes('/v1/delta/pull')) {
          const afterSeq = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
          pullCursorsSeen.push(afterSeq);
          if (pullShouldFail) {
            return { ok: false, status: 503, text: async () => 'unavailable', json: async () => ({}) };
          }
          const items = Array.from(serverItems.values()).filter((it) => it.seq > afterSeq);
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ serverTimeMs: 5_000, latestSeq: serverSeq, hasMore: false, items, events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({ serverTimeMs: 5_000, latestSeq: serverSeq, hasMore: false, items, events: [] })
          };
        }
        if (url.endsWith('/v1/delta/push') && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                ok: true,
                serverTimeMs: 5_000,
                latestSeq: serverSeq,
                itemAcks: [{ itemKind: 'preference', itemKey: 'themeTint', applied: false, seq: 3, winnerTsMs: 5_000, winnerDeviceId: 'desk_z' }],
                eventAcks: []
              } satisfies CloudDeltaPushResponse),
            json: async () => ({})
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      }
    });

    store.setAuthSession(makeAuth('u_p02', 'p02@fugue.test'));
    store.e2eePassphrase = pass;
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt, syncCursorSeq: 1 }, false);

    // 1) Gap frame seq=3 arrives while syncCursorSeq=1 and backfill pull fails -> MUST NOT jump syncCursorSeq to 3!
    const frameItem3 = serverItems.get('preference:themeTint')!;
    const p1 = store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 5_000,
      latestSeq: 3,
      sourceDeviceId: 'desk_z',
      items: [frameItem3]
    });
    const p2 = store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 5_001,
      latestSeq: 3,
      sourceDeviceId: 'desk_z',
      items: []
    });
    await Promise.all([p1, p2]);
    expect(store.getSnapshot().syncCursorSeq).toBe(1);

    // 2) Now allow backfill pull and trigger gap frame again -> recovers seq=2 compactMode and updates cursor to 3!
    pullShouldFail = false;
    await store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 5_002,
      latestSeq: 3,
      sourceDeviceId: 'desk_z',
      items: [frameItem3]
    });
    expect(store.getSnapshot().compactMode).toBe(true);
    expect(store.getSnapshot().syncCursorSeq).toBe(3);

    // 3) Stale offline mutation (themeTint='paper' at ts=1000 < winner 5000) -> server responds applied:false ->
    //    client pulls from <=2, overwrites local 'paper' back to server winner 'oled', and clears outbox!
    store.setPreferences({ themeTint: 'paper' });
    expect(store.getSnapshot().themeTint).toBe('paper');
    await store.pushOutboxDeltas();
    expect(store.getSnapshot().themeTint).toBe('oled');
    expect(store.getSnapshot().itemTimestamps['preference:themeTint']?.ts).toBe(5_000);
    expect(store.getSnapshot().pendingOutboxCount).toBe(0);
    expect(pullCursorsSeen.some((c) => c <= 2)).toBe(true);
  });

  it('QA-P0-03: enforces <=50 items and <=512 KiB batch caps, auto-splits on HTTP 413, and isolates single-entry 413 without deadlocking remaining batches', async () => {
    const pushedBatchSizes: number[] = [];
    const pushedItemKeys: string[] = [];

    const store = new MobileStore({
      deviceId: 'mob_p0_03',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.endsWith('/v1/delta/push')) {
          const rawBody = init?.body ?? '{}';
          expect(Buffer.byteLength(rawBody, 'utf8')).toBeLessThanOrEqual(512 * 1024);
          const req = JSON.parse(rawBody) as CloudDeltaPushRequest;
          const total = (req.items?.length ?? 0) + (req.events?.length ?? 0);
          pushedBatchSizes.push(total);
          const keys = (req.items ?? []).map((i) => i.itemKey);

          // Simulate HTTP 413 whenever >1 entry OR when poisoned single entry is sent!
          if (total > 1 || keys.includes('poison_too_large')) {
            return {
              ok: false,
              status: 413,
              text: async () => 'payload too large',
              json: async () => ({ error: 'payload_too_large' })
            };
          }
          pushedItemKeys.push(...keys);
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, serverTimeMs: 10_000, latestSeq: 1, itemAcks: [], eventAcks: [] } satisfies CloudDeltaPushResponse),
            json: async () => ({})
          };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    store.setAuthSession(makeAuth('u_p03', 'p03@fugue.test'));
    store.e2eePassphrase = 'SyncPass#03';
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: Buffer.from('0123456789abcdef').toString('base64') }, false);

    for (let i = 0; i < 65; i += 1) {
      store.outboxItems.set(`skill:k_${i}`, {
        itemKind: 'skill',
        itemKey: i === 5 ? 'poison_too_large' : `k_${i}`,
        calibratedTsMs: 100 + i,
        deviceId: 'mob_p0_03',
        payload: { id: `${i}`, slug: `k_${i}`, name: `Skill ${i}`, description: 'd', enabled: true, content: 'c', updatedAt: 100 }
      });
    }

    await expect(store.pushOutboxDeltas()).rejects.toThrow(/Isolated 1 oversized delta entry/);
    // All batches strictly <= 50
    expect(pushedBatchSizes.every((len) => len <= 50)).toBe(true);
    // All 64 healthy entries pushed cleanly despite poisoned entry hitting 413!
    expect(pushedItemKeys).toHaveLength(64);
    expect(pushedItemKeys).toContain('k_64');
    expect(store.outboxItems.size).toBe(0);
    expect(store.getSnapshot().pendingOutboxCount).toBe(0);
  });

  it('QA-P1-07: isolates corrupted JSON keys, prevents persistToStorage from clobbering mid-hydration migration, and atomizes chunked SecureStore/FS writes', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    // Corrupt AUTH + SECRETS JSON alongside a valid legacy blob + valid messages!
    storage.setItem(STORAGE_SECRETS_KEY, '{corrupt-secrets-json');
    storage.setItem(STORAGE_AUTH_KEY, '{corrupt-auth-json');
    storage.setItem(
      LEGACY_STORAGE_STATE_KEY,
      JSON.stringify({
        onboardingDismissed: true,
        standaloneSessions: [
          {
            sessionId: 'legacy_keep_1',
            title: 'Legacy Migrated Chat',
            modelId: 'deepseek-reasoner',
            reasoningEffort: 'medium',
            messages: [{ id: 'm1', projectId: 'proj-general', agentId: 'legacy_keep_1', runId: 'r', role: 'user', turn: 1, text: 'Survives corruption', createdAt: 1 }],
            artifacts: [],
            createdAt: 1,
            updatedAt: 2
          }
        ],
        activeStandaloneSessionId: 'legacy_keep_1'
      })
    );

    const store = new MobileStore({ deviceId: 'mob-hyd', storage, documentStore: docStore });
    // Launch hydration + concurrent persistToStorage mid-flight!
    const hydrateP = store.hydrateFromStorage();
    store.dismissOnboarding(false);
    await Promise.all([hydrateP, store.persistToStorage()]);

    // Legacy chat MUST have migrated intact without getting overwritten or dropped by corrupted secrets/auth!
    const s = store.getSnapshot().standaloneSessions.find((x) => x.sessionId === 'legacy_keep_1');
    expect(s?.messages[0]?.text).toBe('Survives corruption');
    expect(storage.getItem(LEGACY_STORAGE_STATE_KEY)).toBeNull();

    // Verify SecureStore adapter per-key serialization + shrinking cleans stale chunks without corruption
    const secureAdapter = createSecureMobileStorageAdapter();
    const largeA = JSON.stringify({ data: 'A'.repeat(5_500) });
    const smallB = JSON.stringify({ data: 'small' });
    await Promise.all([secureAdapter.setItem('k.test', largeA), secureAdapter.setItem('k.test', smallB)]);
    expect(await secureAdapter.getItem('k.test')).toBe(smallB);

    // Verify FileSystem DocumentStore serializes concurrent writes & leaves 0 .tmp files
    const fsDoc = createFileSystemDocumentStore();
    await Promise.all([fsDoc.writeJson('conversations/c1/messages.json', { n: 1 }), fsDoc.writeJson('conversations/c1/messages.json', { n: 2 })]);
    expect(await fsDoc.readJson<{ n: number }>('conversations/c1/messages.json')).toEqual({ n: 2 });
    expect(Array.from(nativeMockState.fsFiles.keys()).some((k) => k.includes('.tmp.'))).toBe(false);
  });

  it('QA-P1-08: cancels pending 32ms remote streaming delta timers on account switch and logout', async () => {
    const store = new MobileStore({ deviceId: 'mob_p1_08', autoReconnectRelay: false });
    store.setAuthSession(makeAuth('usr_a', 'a@fugue.test'));

    // Enqueue 32ms buffered delta for Account A
    store.ingestRemoteEvent('mac_host_a', {
      projectId: 'proj_a',
      agentId: 'agent_a',
      runId: 'run_a',
      seq: 1,
      timestamp: Date.now(),
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'ACCOUNT_A_SECRET_DELTA' }
    });

    // Switch immediately to Account B (<32ms) and wait past buffer window
    store.setAuthSession(makeAuth('usr_b', 'b@fugue.test'));
    await new Promise((r) => setTimeout(r, 60));
    expect(store.getSnapshot().hostWorkspaces.mac_host_a).toBeUndefined();

    // Also test logout path
    store.ingestRemoteEvent('mac_host_b', {
      projectId: 'proj_b',
      agentId: 'agent_b',
      runId: 'run_b',
      seq: 1,
      timestamp: Date.now(),
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'ACCOUNT_B_SECRET_DELTA' }
    });
    await store.logout();
    await new Promise((r) => setTimeout(r, 60));
    expect(store.getSnapshot().hostWorkspaces.mac_host_b).toBeUndefined();
  });

  it('QA-P1-09: backs off scope=all LAN SSE, recovers project stream after single RPC error, rejects old HostRelayClient RPCs on switch, and keeps silent device refresh quiet', async () => {
    // 1) HostRelayClient switch immediately rejects pending RPC from old socket
    let wsIdx = 0;
    const sockets: WebSocketLike[] = [];
    const relay = new HostRelayClient({
      deviceId: 'mob_r1',
      deviceName: 'Mobile',
      platform: 'ios',
      autoReconnect: false,
      encryptOutboundRpc: false,
      webSocketFactory: () => {
        wsIdx += 1;
        const ws: WebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: vi.fn(),
          close: vi.fn()
        };
        sockets.push(ws);
        return ws;
      }
    });
    relay.connect('https://cloud1.example', 'tok1');
    const pendingRpc = relay.sendPrompt('host_1', { projectId: 'p', agentId: 'a', prompt: 'hi' });
    relay.connect('https://cloud2.example', 'tok2');
    await expect(pendingRpc).rejects.toThrow(/Relay connection switched/);
    expect(wsIdx).toBe(2);

    // 2) LAN project stream recovers after a single RPC error instead of dying permanently
    let rpcCalls = 0;
    let sseCalls = 0;
    const deliveredTexts: string[] = [];
    const lan = new LanDirectClient({
      fetchImpl: async (url) => {
        if (url.includes('/events')) {
          sseCalls += 1;
          return { ok: false, status: 503, text: async () => 'err', json: async () => ({}) };
        }
        rpcCalls += 1;
        if (rpcCalls === 1) throw new Error('transient wifi hiccup');
        return {
          ok: true,
          status: 200,
          text: async () => '{}',
          json: async () => ({
            jsonrpc: '2.0',
            id: '1',
            result: {
              events: [{ projectId: 'p1', agentId: 'a1', runId: 'r1', seq: 9, timestamp: 1, payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'recovered' } }],
              latestSeq: 9
            }
          })
        };
      }
    });
    const sub = lan.subscribeProjectEvents(
      { host: '127.0.0.1', port: 5000, token: 'tok' },
      { projectId: 'p1', lastSeenSeq: 0 },
      (ev) => {
        if (ev.payload.type === 'message.delta') deliveredTexts.push(ev.payload.delta);
      }
    );
    await new Promise((r) => setTimeout(r, 1_850));
    sub.close();
    expect(sseCalls).toBeGreaterThanOrEqual(2);
    expect(rpcCalls).toBeGreaterThanOrEqual(2);
    expect(deliveredTexts).toEqual(['recovered']);

    // 3) Silent account device refresh must not raise UI error banner on failure
    const quietStore = new MobileStore({
      deviceId: 'mob_q',
      autoReconnectRelay: false,
      fetchImpl: async () => ({ ok: false, status: 504, text: async () => 'timeout', json: async () => ({}) })
    });
    quietStore.setAuthSession(makeAuth('usr_q', 'q@fugue.test'));
    await quietStore.refreshAccountDevices({ silent: true });
    expect(quietStore.getSnapshot().lastUiError).toBeUndefined();

    // 4) scope=all LAN SSE reconnect uses exponential backoff and stops via onGiveUp after max failures
    vi.useFakeTimers();
    try {
      let scopeAllAttempts = 0;
      let gaveUp = false;
      const backoffLan = new LanDirectClient({
        fetchImpl: async () => {
          scopeAllAttempts += 1;
          return { ok: false, status: 503, text: async () => 'down', json: async () => ({}) };
        }
      });
      const subAll = backoffLan.subscribeProjectEvents(
        { host: '127.0.0.1', port: 5000, token: 'tok' },
        {
          projectId: 'proj-general',
          scope: 'all',
          onGiveUp: () => {
            gaveUp = true;
          }
        },
        () => undefined
      );
      await vi.advanceTimersByTimeAsync(1_400);
      expect(scopeAllAttempts).toBe(1); // Not hammering at <1.5s
      await vi.advanceTimersByTimeAsync(200);
      expect(scopeAllAttempts).toBe(2); // First backoff at 1.5s
      await vi.advanceTimersByTimeAsync(2_000);
      expect(scopeAllAttempts).toBe(2); // Second backoff is 3.0s (not 2s fixed!)
      await vi.advanceTimersByTimeAsync(300_000);
      expect(gaveUp).toBe(true);
      expect(scopeAllAttempts).toBe(11); // Initial attempt + 10 backoff retries
      subAll.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('QA-P1-10: enforces SemVer prerelease upgrade, HTTPS-only APK URL, exact byte size & SHA-256 verification, and unique temp filenames', async () => {
    // 1) SemVer 2.0 prerelease comparison
    expect(compareSemverVersions('0.10.0', '0.10.0-beta.1')).toBe(1);
    expect(compareSemverVersions('0.10.0-beta.1', '0.10.0')).toBe(-1);
    expect(compareSemverVersions('0.10.0-beta.2', '0.10.0-beta.1')).toBe(1);
    expect(compareSemverVersions('0.10.0-rc.1', '0.10.0-beta.9')).toBe(1);

    // 2) Rejects insecure http:// APK URL without opening browser fallback
    const httpRes = await downloadAndInstallAndroidApk('http://evil.example/app.apk');
    expect(httpRes.ok).toBe(false);
    expect(httpRes.error).toContain('https://');
    expect(nativeMockState.openedUrls).toHaveLength(0);

    // 3) Rejects http:// asset from GitHub release API & extracts apkSha256 cleanly
    const mockFetch: MobileFetchLike = async () => ({
      ok: true,
      status: 200,
      text: async () => '{}',
      json: async () => ({
        tag_name: 'v0.10.0',
        html_url: 'https://github.com/yoyoweny/Fugue/releases/tag/v0.10.0',
        assets: [
          {
            name: 'Fugue-Go-v0.10.0-android.apk',
            browser_download_url: 'https://github.com/yoyoweny/Fugue/releases/download/v0.10.0/Fugue-Go-v0.10.0-android.apk',
            size: 120_000,
            digest: `sha256:${'a'.repeat(64)}`
          }
        ]
      })
    });
    const relInfo = await checkGitHubAndroidRelease('0.10.0-beta.1', mockFetch);
    expect(relInfo.hasUpdate).toBe(true);
    expect(relInfo.apkSha256).toBe('a'.repeat(64));

    // 4) Build valid >64 KiB ZIP/APK payload and verify incremental SHA-256 matches Node crypto byte-for-byte
    const apkPayload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(70_000, 0x41)]);
    const expectedSha = createHash('sha256').update(apkPayload).digest('hex');
    nativeMockState.setNextDownloadBytes(apkPayload);

    const hashUri = 'file:///mock-cache/hash-check.apk';
    nativeMockState.fsFiles.set(hashUri, apkPayload.toString('base64'));
    expect(await computeFileSha256Hex(hashUri, apkPayload.length)).toBe(expectedSha);

    // Mismatched SHA-256 fails cleanly without calling browser fallback or installer
    const badShaRes = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
      expectedSizeBytes: apkPayload.length,
      expectedSha256: 'f'.repeat(64)
    });
    expect(badShaRes.ok).toBe(false);
    expect(badShaRes.error).toContain('SHA-256 mismatch');
    expect(nativeMockState.startedIntents).toHaveLength(0);

    // Matching size + SHA-256 installs cleanly!
    const okRes = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
      expectedSizeBytes: apkPayload.length,
      expectedSha256: expectedSha
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.launchedInstaller).toBe(true);
    expect(nativeMockState.startedIntents).toHaveLength(1);

    // 5) Cancel & immediate retry uses distinct temp filenames so first cleanup never deletes retry APK
    nativeMockState.setHoldNextDownload(true);
    const cancel1 = createApkDownloadCancelHandle();
    const dl1 = downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, cancel1, {
      expectedSizeBytes: apkPayload.length,
      expectedSha256: expectedSha
    });
    await new Promise((r) => setTimeout(r, 10));
    await cancel1.cancel();
    nativeMockState.releaseHeldDownload();

    const dl2 = downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
      expectedSizeBytes: apkPayload.length,
      expectedSha256: expectedSha
    });
    const [r1, r2] = await Promise.all([dl1, dl2]);
    expect(r1.cancelled).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r2.localUri).toBeTruthy();
    expect(nativeMockState.fsFiles.has(r2.localUri!)).toBe(true);
  });

  it('QA-R1-01: detects internal seq gap ([2, 5]) and trailing gap (maxSeq < latestSeq) without advancing cursor past missing seqs', async () => {
    const pass = 'R1GapPass#01';
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const makeItem = async (seq: number, key: string, value: unknown): Promise<CloudSyncItemRecord> => ({
      seq,
      itemKind: 'preference',
      itemKey: key,
      calibratedTsMs: 1_000 + seq,
      deviceId: 'desk_gap',
      envelope: await encryptE2eeEnvelope(
        { key, value, updatedAt: 1_000 + seq },
        { passphrase: pass, deviceId: 'desk_gap', kdfSaltBase64: salt, now: 1_000 + seq }
      )
    });

    const item2 = await makeItem(2, 'compactMode', true);
    const item3 = await makeItem(3, 'hapticsEnabled', false);
    const item5 = await makeItem(5, 'themeTint', 'mist');
    const item6 = await makeItem(6, 'localePreference', 'en');
    const item8 = await makeItem(8, 'voiceEngine', 'cloud');

    let serverLatest = 5;
    let pullShouldFail = true;
    const pullCalls: number[] = [];
    const serverRecords = [item2, item3, item5];

    const store = new MobileStore({
      deviceId: 'mob_r1_01',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.includes('/v1/delta/pull')) {
          const afterSeq = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
          pullCalls.push(afterSeq);
          if (pullShouldFail) {
            return { ok: false, status: 503, text: async () => 'err', json: async () => ({}) };
          }
          const items = serverRecords.filter((it) => it.seq > afterSeq && it.seq <= serverLatest);
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({ serverTimeMs: 5_000, latestSeq: serverLatest, hasMore: false, items, events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    store.setAuthSession(makeAuth('u_r101', 'r101@fugue.test'));
    store.e2eePassphrase = pass;
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt, syncCursorSeq: 1 }, false);

    // 1) Internal gap: [seq=2, seq=5], latestSeq=5 while syncCursorSeq=1 -> triggers pull and refuses cursor jump on failure!
    await store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 5_000,
      latestSeq: 5,
      sourceDeviceId: 'desk_gap',
      items: [item2, item5]
    });
    expect(pullCalls).toEqual([1]);
    expect(store.getSnapshot().syncCursorSeq).toBe(1);

    // Recover internal gap via pull -> gets seq=3 hapticsEnabled=false and advances cursor to 5
    pullShouldFail = false;
    await store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 5_001,
      latestSeq: 5,
      sourceDeviceId: 'desk_gap',
      items: [item2, item5]
    });
    expect(store.getSnapshot().hapticsEnabled).toBe(false);
    expect(store.getSnapshot().syncCursorSeq).toBe(5);

    // 2) Trailing gap: maxSeq=6 < latestSeq=8 while syncCursorSeq=5 -> triggers pull and refuses cursor jump on failure!
    serverRecords.push(item6, item8);
    serverLatest = 8;
    pullShouldFail = true;
    await store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 5_002,
      latestSeq: 8,
      sourceDeviceId: 'desk_gap',
      items: [item6]
    });
    expect(pullCalls).toEqual([1, 1, 5]);
    expect(store.getSnapshot().syncCursorSeq).toBe(5);

    pullShouldFail = false;
    await store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 5_003,
      latestSeq: 8,
      sourceDeviceId: 'desk_gap',
      items: [item6]
    });
    expect(store.getSnapshot().voiceEngine).toBe('cloud');
    expect(store.getSnapshot().syncCursorSeq).toBe(8);
  });

  it('QA-R1-02: pushes single >512 KiB encrypted assistant delta (~600 KiB) directly as 1-item batch when server accepts', async () => {
    const pushedBodies: Array<{ bytes: number; itemCount: number; eventCount: number }> = [];
    const store = new MobileStore({
      deviceId: 'mob_r1_02',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.endsWith('/v1/delta/push')) {
          const raw = init?.body ?? '{}';
          const req = JSON.parse(raw) as CloudDeltaPushRequest;
          pushedBodies.push({
            bytes: Buffer.byteLength(raw, 'utf8'),
            itemCount: req.items?.length ?? 0,
            eventCount: req.events?.length ?? 0
          });
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({ ok: true, serverTimeMs: 9_000, latestSeq: 1, itemAcks: [], eventAcks: [] } satisfies CloudDeltaPushResponse),
            json: async () => ({})
          };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    store.setAuthSession(makeAuth('u_r102', 'r102@fugue.test'));
    store.e2eePassphrase = 'LargeDelta#R102';
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: Buffer.from('0123456789abcdef').toString('base64') }, false);

    store.outboxItems.set('preference:compactMode', {
      itemKind: 'preference',
      itemKey: 'compactMode',
      calibratedTsMs: 100,
      deviceId: 'mob_r1_02',
      payload: { key: 'compactMode', value: true, updatedAt: 100 }
    });
    store.outboxEvents.push({
      eventId: 'evt_large_450k',
      conversationId: 'conv_large',
      eventType: 'message.assistant_result',
      calibratedTsMs: 200,
      deviceId: 'mob_r1_02',
      payload: {
        messageId: 'evt_large_450k',
        conversationId: 'conv_large',
        role: 'assistant',
        text: 'X'.repeat(450_000),
        calibratedTsMs: 200,
        sourceDeviceId: 'mob_r1_02'
      }
    });

    await store.pushOutboxDeltas();
    expect(pushedBodies).toHaveLength(2);
    expect(pushedBodies[0]).toMatchObject({ itemCount: 1, eventCount: 0 });
    expect(pushedBodies[1]).toMatchObject({ itemCount: 0, eventCount: 1 });
    expect(pushedBodies[1]!.bytes).toBeGreaterThan(550_000);
    expect(store.outboxItems.size).toBe(0);
    expect(store.outboxEvents).toHaveLength(0);
    expect(store.getSnapshot().pendingOutboxCount).toBe(0);
  });

  it('P1-1: guards LRU async eviction against streaming sessions, mid-flush mutations, failed writes, and logout races', async () => {
    // 1) Pure LRU selector skips both active session and any streaming session
    const makeSess = (sessionId: string, updatedAt: number, streaming = false) => ({
      sessionId,
      title: sessionId,
      modelId: 'gpt-4.1',
      reasoningEffort: 'default' as const,
      executionMode: 'pocket-direct' as const,
      messages: [
        {
          id: `m_${sessionId}`,
          projectId: 'proj-general',
          agentId: sessionId,
          runId: `r_${sessionId}`,
          role: 'assistant' as const,
          turn: 1,
          text: 'hi',
          streaming,
          createdAt: updatedAt
        }
      ],
      artifacts: [],
      createdAt: updatedAt,
      updatedAt,
      transcriptLoaded: true,
      messageCount: 1
    });
    const lruVictims = selectLruEvictedConversationIds(
      [makeSess('active', 400), makeSess('recent', 300), makeSess('streaming_old', 100, true), makeSess('idle_old', 200)],
      'active',
      2
    );
    expect(lruVictims).toEqual(['idle_old']);

    // 2) Mid-flush mutation TOCTOU + failed write: dirty flag and RAM transcript must remain intact
    const innerDocs = new InMemoryMobileDocumentStore();
    let heldPrefix: string | null = null;
    const heldResolves: Array<() => void> = [];
    let failWritesPrefix: string | null = null;
    const controlledDocStore: MobileDocumentStore = {
      readJson: (p) => innerDocs.readJson(p),
      deletePath: (p) => innerDocs.deletePath(p),
      clearAll: () => innerDocs.clearAll(),
      getStorageStats: () => innerDocs.getStorageStats(),
      clearConversationCaches: (keep) => innerDocs.clearConversationCaches(keep),
      async writeJson(relativePath: string, value: unknown): Promise<void> {
        if (heldPrefix && relativePath === heldPrefix) {
          await new Promise<void>((resolve) => {
            heldResolves.push(resolve);
          });
        }
        if (failWritesPrefix && relativePath === failWritesPrefix) {
          throw new Error('EIO disk write failed');
        }
        return innerDocs.writeJson(relativePath, value);
      }
    };

    const store = new MobileStore({
      deviceId: 'mob_p1_1',
      storage: new InMemoryMobileStorage(),
      documentStore: controlledDocStore,
      autoReconnectRelay: false
    });
    const victim = store.getActiveStandaloneSession()!;
    const victimId = victim.sessionId;
    store.updateStandaloneSession(victimId, (s) => ({
      ...s,
      updatedAt: 100,
      messages: [
        { id: 'u1', projectId: 'proj-general', agentId: victimId, runId: 'r1', role: 'user', turn: 1, text: 'initial', createdAt: 100 }
      ]
    }));
    const activeChat = store.createStandaloneSession({ title: 'Active Newer' });
    store.updateStandaloneSession(activeChat.sessionId, (s) => ({
      ...s,
      updatedAt: 500,
      messages: [
        { id: 'u2', projectId: 'proj-general', agentId: activeChat.sessionId, runId: 'r2', role: 'user', turn: 1, text: 'active', createdAt: 500 }
      ]
    }));
    await store.persistToStorage();

    // Mark dirty without starting persistToStorage, then run evictStaleConversationDocs and mutate mid-flush
    store.markConversationDirty(victimId);
    const victimMsgPath = conversationMessagesPath(victimId);
    heldPrefix = victimMsgPath;
    const evictPromise = evictStaleConversationDocs(store, 1);
    while (heldResolves.length < 1) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // Mutate victim while evictStaleConversationDocs's disk write is paused in-flight
    store.updateStandaloneSession(victimId, (s) => ({
      ...s,
      updatedAt: 600,
      messages: [
        ...s.messages,
        { id: 'u_late', projectId: 'proj-general', agentId: victimId, runId: 'r_late', role: 'user', turn: 2, text: 'must-not-lose', createdAt: 600 }
      ]
    }));
    // Release ONLY the first write (from evictStaleConversationDocs); keep the second auto-persist write paused
    heldResolves.shift()?.();
    const evictedMidFlush = await evictPromise;
    expect(evictedMidFlush).toEqual([]);
    expect(store.dirtyConversationIds.has(victimId)).toBe(true);
    const keptVictim = store.getSnapshot().standaloneSessions.find((s) => s.sessionId === victimId);
    expect(keptVictim?.transcriptLoaded).toBe(true);
    expect(keptVictim?.messages.some((m) => m.text === 'must-not-lose')).toBe(true);

    // Unblock and drain remaining auto-persist writes cleanly
    heldPrefix = null;
    while (heldResolves.length > 0) {
      heldResolves.shift()?.();
    }
    await store.persistToStorage();

    // Failed write during evictStaleConversationDocs must retain dirtyConversationIds and keep transcript resident
    store.markConversationDirty(victimId);
    failWritesPrefix = victimMsgPath;
    await evictStaleConversationDocs(store, 1);
    expect(store.dirtyConversationIds.has(victimId)).toBe(true);
    expect(store.getSnapshot().standaloneSessions.find((s) => s.sessionId === victimId)?.transcriptLoaded).toBe(true);
    failWritesPrefix = null;
    await store.persistToStorage();

    // 3) clearLocalDocumentCache() racing with logout() must abort without leaking old account data back
    store.setAuthSession(makeAuth('u_p1_a', 'a@fugue.test'));
    const acctASession = store.createStandaloneSession({ title: 'Secret Account A Chat' });
    store.updateStandaloneSession(acctASession.sessionId, (s) => ({
      ...s,
      updatedAt: 200,
      messages: [
        { id: 'm_secret', projectId: 'proj-general', agentId: acctASession.sessionId, runId: 'rs', role: 'user', turn: 1, text: 'top-secret-a', createdAt: 200 }
      ]
    }));
    const stayActiveA = store.createStandaloneSession({ title: 'Stay Active A' });
    store.selectStandaloneSession(stayActiveA.sessionId);
    await store.persistToStorage();

    // Now simulate dirty inactive Account A session while clearLocalDocumentCache runs and races with logout()
    store.markConversationDirty(acctASession.sessionId);
    heldPrefix = conversationMessagesPath(acctASession.sessionId);
    const clearPromise = store.clearLocalDocumentCache();
    while (heldResolves.length < 1) {
      await new Promise((r) => setTimeout(r, 2));
    }
    const logoutPromise = store.logout();
    await new Promise((r) => setTimeout(r, 5));
    heldPrefix = null;
    while (heldResolves.length > 0) {
      heldResolves.shift()?.();
    }
    const [clearResult] = await Promise.all([clearPromise, logoutPromise]);
    expect(clearResult).toEqual({ evictedCount: 0, freedBytes: 0 });
    expect(store.getSnapshot().authSession).toBeNull();
    expect(store.getSnapshot().standaloneSessions).toHaveLength(1);
    expect(store.getSnapshot().standaloneSessions[0]!.sessionId).not.toBe(acctASession.sessionId);
    expect(await innerDocs.readJson(conversationMessagesPath(acctASession.sessionId))).toBeNull();
  });

  it('P1-5: drops stale in-flight refreshAccountDevices, listHostAcpAgents, and Pocket Direct sendPrompt across account switch / logout', async () => {
    const createDeferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    const devicesGate = createDeferred();
    const acpGate = createDeferred();
    const directSseGate = createDeferred();

    const store = new MobileStore({
      deviceId: 'mob_p1_5',
      storage: new InMemoryMobileStorage(),
      documentStore: new InMemoryMobileDocumentStore(),
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/devices')) {
          await devicesGate.promise;
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ devices: [] }),
            json: async () => ({
              devices: [
                {
                  deviceId: 'dev_from_a',
                  name: 'Account A Desktop',
                  platform: 'macos',
                  online: true,
                  lastSeenAt: 100
                }
              ]
            })
          };
        }
        if (url.includes(':19999/rpc')) {
          await acpGate.promise;
          return {
            ok: true,
            status: 200,
            text: async () => '{}',
            json: async () => ({
              jsonrpc: '2.0',
              id: 'lan-rpc-1',
              result: {
                agents: [
                  {
                    id: 'codex-a',
                    engineType: 'codex',
                    displayName: 'Codex From A',
                    installState: 'installed_managed'
                  }
                ]
              }
            })
          };
        }
        if (url.includes('/chat/completions')) {
          return {
            ok: true,
            status: 200,
            text: async () => {
              await directSseGate.promise;
              const sse =
                `data: ${JSON.stringify({ choices: [{ delta: { content: 'leaked reply from A' } }] })}\n\n` +
                'data: [DONE]\n\n';
              return sse;
            },
            json: async () => ({})
          };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    // 1) refreshAccountDevices across account switch
    store.setAuthSession(makeAuth('u_a', 'a@fugue.test'));
    const devicesPromise = store.refreshAccountDevices();
    await new Promise((r) => setTimeout(r, 10));
    store.setAuthSession(makeAuth('u_b', 'b@fugue.test'));
    devicesGate.resolve();
    await devicesPromise;
    expect(store.getSnapshot().hostDevices.some((d) => d.deviceId === 'dev_from_a')).toBe(false);
    expect(store.getSnapshot().accountDevices.some((d) => d.deviceId === 'dev_from_a')).toBe(false);

    // 2) listHostAcpAgents across logout
    store.setAuthSession(makeAuth('u_a2', 'a2@fugue.test'));
    store.updateSnapshot(
      {
        lanHosts: [
          {
            deviceId: 'lan_host_a',
            name: 'LAN Host A',
            host: '127.0.0.1',
            port: 19999,
            token: 'tok-lan',
            online: true,
            lastSeenAt: 100,
            platform: 'macos',
            activeRunCount: 0,
            engines: []
          }
        ]
      },
      false
    );
    const acpPromise = store.listHostAcpAgents('lan_host_a');
    await new Promise((r) => setTimeout(r, 10));
    const logoutDone = store.logout();
    await new Promise((r) => setTimeout(r, 5));
    acpGate.resolve();
    await Promise.all([acpPromise, logoutDone]);
    expect(store.getSnapshot().hostWorkspaces.lan_host_a?.acpAgents).toBeUndefined();

    // 3) Pocket Direct sendPrompt across account switch
    store.setAuthSession(makeAuth('u_a3', 'a3@fugue.test'));
    store.setDirectCredential('openai', 'sk-a3-secret');
    store.setActiveDirectModel('gpt-4.1');
    const promptPromise = store.sendPrompt('hello from A3');
    await new Promise((r) => setTimeout(r, 15));
    store.setAuthSession(makeAuth('u_b3', 'b3@fugue.test'));
    directSseGate.resolve();
    await promptPromise.catch(() => undefined);

    const bSnapshot = store.getSnapshot();
    const allTexts = bSnapshot.standaloneSessions.flatMap((s) => s.messages.map((m) => m.text));
    expect(allTexts.join('\n')).not.toContain('leaked reply from A');
    expect(allTexts.join('\n')).not.toContain('hello from A3');
    expect(bSnapshot.activeDirectStreaming).toBe(false);
  });

  it('P2-1: ignores unanchored SHA-256 in release body, fails closed on 404 companion .sha256, and rejects malformed expectedSha256', async () => {
    const bodyOnlyHex = 'b'.repeat(64);
    const bodyOnlyFetch: MobileFetchLike = async () => ({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        tag_name: 'v0.11.0',
        html_url: 'https://github.com/yoyoweny/Fugue/releases/tag/v0.11.0',
        body: `macOS DMG sha256: ${bodyOnlyHex}`,
        assets: [
          {
            name: 'Fugue-Go-v0.11.0-android.apk',
            browser_download_url: 'https://github.com/yoyoweny/Fugue/releases/download/v0.11.0/app.apk',
            size: 120_000
          }
        ]
      })
    });
    const bodyOnlyInfo = await checkGitHubAndroidRelease('0.10.0', bodyOnlyFetch);
    expect(bodyOnlyInfo.hasUpdate).toBe(true);
    expect(bodyOnlyInfo.apkSha256).toBeUndefined();
    expect(bodyOnlyInfo.apkDownloadUrl).toBeUndefined();

    // Companion .apk.sha256 exists in release assets, but fetch returns 404 -> fail closed!
    const brokenCompanionFetch: MobileFetchLike = async (url) => {
      if (url.endsWith('.sha256')) {
        return { ok: false, status: 404, text: async () => 'Not Found', json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          tag_name: 'v0.11.0',
          html_url: 'https://github.com/yoyoweny/Fugue/releases/tag/v0.11.0',
          assets: [
            {
              name: 'Fugue-Go-v0.11.0-android.apk',
              browser_download_url: 'https://github.com/yoyoweny/Fugue/releases/download/v0.11.0/app.apk',
              size: 120_000
            },
            {
              name: 'Fugue-Go-v0.11.0-android.apk.sha256',
              browser_download_url: 'https://github.com/yoyoweny/Fugue/releases/download/v0.11.0/app.apk.sha256'
            }
          ]
        })
      };
    };
    const failClosedInfo = await checkGitHubAndroidRelease('0.10.0', brokenCompanionFetch);
    expect(failClosedInfo.hasUpdate).toBe(true);
    expect(failClosedInfo.releaseUrl).toBe('https://github.com/yoyoweny/Fugue/releases/tag/v0.11.0');
    expect(failClosedInfo.apkDownloadUrl).toBeUndefined();
    expect(failClosedInfo.apkSizeBytes).toBeUndefined();
    expect(failClosedInfo.apkSha256).toBeUndefined();

    // Malformed expectedSha256 must fail closed rather than skipping digest verification
    const apkPayload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(70_000, 0x42)]);
    nativeMockState.setNextDownloadBytes(apkPayload);
    const badMetaRes = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
      expectedSizeBytes: apkPayload.length,
      expectedSha256: 'not-a-valid-hex-digest'
    });
    expect(badMetaRes.ok).toBe(false);
    expect(badMetaRes.launchedInstaller).toBe(false);
    expect(badMetaRes.error).toMatch(/Invalid APK SHA-256/i);
    expect(nativeMockState.startedIntents).toHaveLength(0);
  });

  it('P2-4: chunks SecureStore values by UTF-8 byte budget without exceeding 1800 bytes or splitting surrogate pairs', async () => {
    const adapter = createSecureMobileStorageAdapter();
    const zhValue = '中'.repeat(1000); // 1000 chars = 3000 UTF-8 bytes
    const emojiValue = '🚀'.repeat(500); // 1000 UTF-16 code units = 2000 UTF-8 bytes

    await adapter.setItem('utf8.zh', zhValue);
    await adapter.setItem('utf8.emoji', emojiValue);

    const storedEntries = Array.from(nativeMockState.secureMap.entries()).filter(
      ([k]) => k.includes('utf8.zh') || k.includes('utf8.emoji')
    );
    expect(storedEntries.length).toBeGreaterThan(2);
    for (const [, chunkVal] of storedEntries) {
      expect(Buffer.byteLength(chunkVal, 'utf8')).toBeLessThanOrEqual(1800);
      // Verify valid UTF-8 round-trip (no lone surrogates corrupted into U+FFFD replacement char)
      expect(Buffer.from(chunkVal, 'utf8').toString('utf8')).toBe(chunkVal);
    }

    expect(await adapter.getItem('utf8.zh')).toBe(zhValue);
    expect(await adapter.getItem('utf8.emoji')).toBe(emojiValue);
  });

  it('P2-5: throws CLOUD_SYNC_CURSOR_STALLED when pullRemoteDeltas sees hasMore=true without advancing cursor', async () => {
    const pass = 'StallPass#05';
    const salt = Buffer.from('abcdef0123456789').toString('base64');
    const recordAt5: CloudSyncItemRecord = {
      seq: 5,
      itemKind: 'preference',
      itemKey: 'compactMode',
      calibratedTsMs: 1_005,
      deviceId: 'desk_stall',
      envelope: await encryptE2eeEnvelope(
        { key: 'compactMode', value: true, updatedAt: 1_005 },
        { passphrase: pass, deviceId: 'desk_stall', kdfSaltBase64: salt, now: 1_005 }
      )
    };

    const store = new MobileStore({
      deviceId: 'mob_p2_5',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.includes('/v1/delta/pull')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                serverTimeMs: 2_000,
                latestSeq: 5,
                hasMore: true,
                items: [recordAt5],
                events: []
              } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    store.setAuthSession(makeAuth('u_p2_5', 'p25@fugue.test'));
    store.e2eePassphrase = pass;
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt, syncCursorSeq: 5 }, false);

    await expect(store.pullRemoteDeltas()).rejects.toThrow(/CLOUD_SYNC_CURSOR_STALLED/);
  });

  it('P1-3: wipes session synchronously on logout, removes bypass STORAGE_AUTH_KEY write, and drops stale refresh/relay reconnect', async () => {
    const createGate = () => {
      let resolve!: () => void;
      let waiting = false;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return {
        wait: () => {
          waiting = true;
          return promise;
        },
        isWaiting: () => waiting,
        resolve
      };
    };

    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const refreshGate = createGate();
    const logoutGate = createGate();
    const connectedUrls: string[] = [];

    const store = new MobileStore({
      deviceId: 'mob_p1_3',
      storage,
      documentStore: docStore,
      autoReconnectRelay: false,
      webSocketFactory: (url) => {
        connectedUrls.push(url);
        return {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: () => undefined,
          close: () => undefined
        };
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/auth/refresh')) {
          await refreshGate.wait();
          return {
            ok: true,
            status: 200,
            text: async () => '{}',
            json: async () => ({
              accessToken: 'tok_resurrected_A',
              refreshToken: 'ref_resurrected_A',
              expiresAt: Date.now() + 900_000,
              serverUrl: 'https://cloud.fugue.test',
              user: { userId: 'u_p1_3', email: 'p13@fugue.test', displayName: 'u_p1_3', providers: ['email'], createdAt: 1 }
            })
          };
        }
        if (url.endsWith('/v1/auth/logout')) {
          await logoutGate.wait();
          return { ok: true, status: 200, text: async () => '{}', json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    const expiringAuth = {
      ...makeAuth('u_p1_3', 'p13@fugue.test'),
      expiresAt: Date.now() - 5_000
    };
    store.setAuthSession(expiringAuth);
    connectedUrls.length = 0;

    const connectP = store.connectRelayWithFreshToken();
    while (!refreshGate.isWaiting()) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // logout() wipes memory & relay synchronously BEFORE slow /v1/auth/logout returns
    const logoutP = store.logout();
    expect(store.getSnapshot().authSession).toBeNull();
    expect(store.getSnapshot().relayState).toBe('disconnected');

    // Stale refresh resolves late with a brand-new token -> MUST NOT resurrect authSession, STORAGE_AUTH_KEY, or WS
    refreshGate.resolve();
    await connectP;
    logoutGate.resolve();
    await logoutP;

    expect(store.getSnapshot().authSession).toBeNull();
    expect(storage.getItem(STORAGE_AUTH_KEY)).toBeNull();
    expect(connectedUrls.join('\n')).not.toContain('tok_resurrected_A');
  });

  it('P1-4: fails closed on header read or SHA-256 computation IO errors without opening browser fallback', async () => {
    const apkPayload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(70_000, 0x43)]);
    const expectedSha = createHash('sha256').update(apkPayload).digest('hex');
    nativeMockState.setNextDownloadBytes(apkPayload);

    const readMock = vi.mocked(FileSystem.readAsStringAsync);
    const prevImpl = readMock.getMockImplementation()!;
    const apkCountBefore = Array.from(nativeMockState.fsFiles.keys()).filter((k) => k.endsWith('.apk')).length;

    try {
      // Sub-case A: ZIP magic header read throws IO error -> must fail closed (never openURL)
      readMock.mockImplementationOnce(async () => {
        throw new Error('EIO header read failure');
      });
      const hdrErrRes = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
        expectedSizeBytes: apkPayload.length,
        expectedSha256: expectedSha
      });
      expect(hdrErrRes.ok).toBe(false);
      expect(hdrErrRes.launchedInstaller).toBe(false);
      expect(hdrErrRes.openedBrowserFallback).toBeUndefined();
      expect(hdrErrRes.error).toMatch(/integrity verification failed/i);
      expect(nativeMockState.openedUrls).toHaveLength(0);
      expect(nativeMockState.startedIntents).toHaveLength(0);

      // Sub-case B: ZIP header read succeeds (length === 4), but SHA chunk read throws -> must fail closed
      readMock.mockImplementation(async (uri, opts) => {
        if (opts?.length === 4) {
          return prevImpl(uri, opts);
        }
        throw new Error('EIO sha chunk read failure');
      });
      const shaErrRes = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
        expectedSizeBytes: apkPayload.length,
        expectedSha256: expectedSha
      });
      expect(shaErrRes.ok).toBe(false);
      expect(shaErrRes.launchedInstaller).toBe(false);
      expect(shaErrRes.openedBrowserFallback).toBeUndefined();
      expect(shaErrRes.error).toMatch(/integrity verification failed/i);
      expect(nativeMockState.openedUrls).toHaveLength(0);
      expect(nativeMockState.startedIntents).toHaveLength(0);
      const apkCountAfter = Array.from(nativeMockState.fsFiles.keys()).filter((k) => k.endsWith('.apk')).length;
      expect(apkCountAfter).toBe(apkCountBefore);
    } finally {
      readMock.mockImplementation(prevImpl);
    }
  });

  it('P2-1: fires openProgressiveXhrSse onOpen once on 2xx stream start and resets scope=all reconnectAttempt across idle closes', async () => {
    // 1) Direct unit check on openProgressiveXhrSse onOpen
    let openCount = 0;
    let errMsg = '';
    const okHandle = openProgressiveXhrSse('http://127.0.0.1:5000/events', {
      xhrFactory: () => {
        const fake: ProgressiveXhrLike = {
          readyState: 0,
          status: 0,
          responseText: '',
          onreadystatechange: null,
          onprogress: null,
          onerror: null,
          open: () => undefined,
          setRequestHeader: () => undefined,
          abort: () => undefined,
          send: () => {
            fake.readyState = 3;
            fake.status = 200;
            fake.onreadystatechange?.();
            fake.responseText = 'data: {"hello":1}\n\n';
            fake.onprogress?.();
          }
        };
        return fake;
      },
      onOpen: () => {
        openCount += 1;
      },
      onEvent: () => undefined
    });
    expect(openCount).toBe(1);
    okHandle.close();

    let badOpenCount = 0;
    openProgressiveXhrSse('http://127.0.0.1:5000/events', {
      xhrFactory: () => {
        const fake: ProgressiveXhrLike = {
          readyState: 0,
          status: 0,
          responseText: '',
          onreadystatechange: null,
          onprogress: null,
          onerror: null,
          open: () => undefined,
          setRequestHeader: () => undefined,
          abort: () => undefined,
          send: () => {
            fake.readyState = 4;
            fake.status = 503;
            fake.onreadystatechange?.();
          }
        };
        return fake;
      },
      onOpen: () => {
        badOpenCount += 1;
      },
      onEvent: () => undefined,
      onError: (err) => {
        errMsg = err.message;
      }
    });
    expect(badOpenCount).toBe(0);
    expect(errMsg).toContain('503');

    // 2) Full createLanProjectEventSubscription (scope=all, XHR path) across 12 idle 200 close cycles
    vi.useFakeTimers();
    const g = globalThis as unknown as { XMLHttpRequest?: unknown };
    const prevXhr = g.XMLHttpRequest;
    let totalXhrOpens = 0;
    let gaveUp = false;
    try {
      g.XMLHttpRequest = class FakeXhr implements ProgressiveXhrLike {
        readyState = 0;
        status = 0;
        responseText = '';
        onreadystatechange: ((ev?: unknown) => void) | null = null;
        onprogress: ((ev?: unknown) => void) | null = null;
        onerror: ((ev?: unknown) => void) | null = null;
        open(): void {
          totalXhrOpens += 1;
        }
        setRequestHeader(): void {}
        abort(): void {}
        send(): void {
          setTimeout(() => {
            this.readyState = 3;
            this.status = 200;
            this.onreadystatechange?.();
            this.readyState = 4;
            this.onreadystatechange?.();
          }, 5);
        }
      };

      const sub = createLanProjectEventSubscription({
        endpoint: { host: '127.0.0.1', port: 5000, token: 'tok' },
        baseUrl: 'http://127.0.0.1:5000',
        params: {
          projectId: 'proj-general',
          scope: 'all',
          onGiveUp: () => {
            gaveUp = true;
          }
        },
        hasCustomFetch: false,
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => '', json: async () => ({}) }),
        callRpc: async <T>() => ({} as T),
        onEvent: () => undefined
      });

      for (let i = 0; i < 12; i += 1) {
        await vi.advanceTimersByTimeAsync(2_000);
      }
      expect(totalXhrOpens).toBeGreaterThanOrEqual(12);
      expect(gaveUp).toBe(false);
      sub.close();
    } finally {
      if (prevXhr === undefined) delete g.XMLHttpRequest;
      else g.XMLHttpRequest = prevXhr;
      vi.useRealTimers();
    }
  });

  it('P2-3: clears deltaPushInFlight on account switch and preserves newer flight in stale finally', async () => {
    const pushGates: Array<{ resolve: () => void; body: string }> = [];
    const store = new MobileStore({
      deviceId: 'mob_p2_3',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.endsWith('/v1/delta/push')) {
          await new Promise<void>((resolve) => {
            pushGates.push({ resolve, body: init?.body ?? '{}' });
          });
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({ ok: true, serverTimeMs: 5_000, latestSeq: 1, itemAcks: [], eventAcks: [] } satisfies CloudDeltaPushResponse),
            json: async () => ({})
          };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    const salt = Buffer.from('0123456789abcdef').toString('base64');
    store.setAuthSession(makeAuth('u_push_a', 'pa@fugue.test'));
    store.e2eePassphrase = 'PushPassA#1';
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt }, false);
    store.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'compactMode',
      payload: { key: 'compactMode', value: true, updatedAt: 100 },
      calibratedTsMs: 100
    });

    const pushA = store.pushOutboxDeltas();
    while (pushGates.length < 1) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // Account switch clears stale deltaPushInFlight immediately
    store.setAuthSession(makeAuth('u_push_b', 'pb@fugue.test'));
    expect(store.deltaPushInFlight).toBeNull();

    store.e2eePassphrase = 'PushPassB#2';
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt }, false);
    store.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'hapticsEnabled',
      payload: { key: 'hapticsEnabled', value: false, updatedAt: 200 },
      calibratedTsMs: 200
    });

    const pushB = store.pushOutboxDeltas();
    const bFlightRef = store.deltaPushInFlight;
    expect(bFlightRef).not.toBeNull();
    while (pushGates.length < 2) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // Resolve Account A's push first -> Account A's finally must NOT clear Account B's flight!
    pushGates[0]!.resolve();
    await pushA;
    expect(store.deltaPushInFlight).toBe(bFlightRef);

    // Resolve Account B's push -> completes cleanly and resets deltaPushInFlight to null
    pushGates[1]!.resolve();
    await pushB;
    expect(store.deltaPushInFlight).toBeNull();
  });

  it('P2-4b: drops stale LAN RPC errors in refreshHostWorkspace and selectRemoteAgent after logout', async () => {
    let rejectProjects!: (err: Error) => void;
    let rejectHistory!: (err: Error) => void;
    let projWaiting = false;
    let histWaiting = false;

    const store = new MobileStore({
      deviceId: 'mob_p2_4b',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.includes(':19999/rpc')) {
          const parsed = JSON.parse(init?.body ?? '{}') as { method?: string };
          if (parsed.method === 'project.list') {
            await new Promise<void>((_, reject) => {
              projWaiting = true;
              rejectProjects = reject;
            });
          }
          if (parsed.method === 'session.getHistory') {
            await new Promise<void>((_, reject) => {
              histWaiting = true;
              rejectHistory = reject;
            });
          }
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    store.setAuthSession(makeAuth('u_hosts', 'hosts@fugue.test'));
    store.updateSnapshot(
      {
        lanHosts: [
          {
            deviceId: 'lan_p24',
            name: 'LAN Host 24',
            host: '127.0.0.1',
            port: 19999,
            token: 'tok24',
            online: true,
            lastSeenAt: 100,
            platform: 'macos',
            activeRunCount: 0,
            engines: []
          }
        ]
      },
      false
    );

    const refreshP = store.refreshHostWorkspace('lan_p24');
    const selectP = store.selectRemoteAgent('lan_p24', 'proj-1', 'agent-1');
    while (!projWaiting || !histWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }

    const logoutP = store.logout();
    rejectProjects(new Error('LAN disconnect from old session'));
    rejectHistory(new Error('LAN history closed from old session'));
    await Promise.all([refreshP, selectP, logoutP]);

    expect(store.getSnapshot().lastUiError).toBeUndefined();
    expect(store.getSnapshot().hostWorkspaces.lan_p24).toBeUndefined();
  });

  it('Final P1-2 + P1-3: clears error banners on logout and aborts stale deleteAccount if user switches accounts mid-flight', async () => {
    let releaseDelete!: () => void;
    let deleteWaiting = false;
    const store = new MobileStore({
      deviceId: 'mob_del_guard',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.endsWith('/v1/account') && init?.method === 'DELETE') {
          await new Promise<void>((resolve) => {
            deleteWaiting = true;
            releaseDelete = resolve;
          });
          return { ok: true, status: 204, text: async () => '', json: async () => ({}) };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({ ok: true }) };
      }
    });

    // P1-3: logout clears lastUiError / lastBannerError / relayError
    store.setAuthSession(makeAuth('u_err', 'err@fugue.test'));
    store.raiseUiError('ERR_MISSING_API_KEY');
    store.updateSnapshot({ relayError: 'stale relay err', lastBannerError: 'stale banner err' }, false);
    await store.logout();
    expect(store.getSnapshot().lastUiError).toBeUndefined();
    expect(store.getSnapshot().lastBannerError).toBeUndefined();
    expect(store.getSnapshot().relayError).toBeUndefined();

    // P1-2: switching account while DELETE /v1/account is in-flight must NOT wipe new account
    store.setAuthSession(makeAuth('u_del_a', 'da@fugue.test'));
    const delPromise = store.deleteAccount();
    while (!deleteWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    store.setAuthSession(makeAuth('u_del_b', 'db@fugue.test'));
    store.setDirectCredential('openai', 'sk-keep-b');
    releaseDelete();
    await delPromise;
    expect(store.getSnapshot().authSession?.user.userId).toBe('u_del_b');
    expect(store.getSnapshot().directCredentials.openai?.apiKey).toBe('sk-keep-b');
  });

  it('Final P1-4: hydrateMobileStoreFromStorage aborts cleanly when authEpoch advances mid-hydration', async () => {
    const innerStorage = new InMemoryMobileStorage();
    innerStorage.setItem(STORAGE_AUTH_KEY, JSON.stringify(makeAuth('u_old_disk', 'old@fugue.test')));
    const docStore = new InMemoryMobileDocumentStore();
    await docStore.writeJson(DOC_INDEX_META_PATH, { globalMemory: 'STALE_DISK_MEM' });

    let releaseHydrateRead!: () => void;
    let waitingAuthRead = false;
    const gateStorage = {
      async getItem(key: string): Promise<string | null> {
        if (key === STORAGE_AUTH_KEY) {
          await new Promise<void>((resolve) => {
            waitingAuthRead = true;
            releaseHydrateRead = resolve;
          });
        }
        return innerStorage.getItem(key);
      },
      setItem: (k: string, v: string) => innerStorage.setItem(k, v),
      removeItem: (k: string) => innerStorage.removeItem(k)
    };

    const store = new MobileStore({
      deviceId: 'mob_hyd_guard',
      storage: gateStorage,
      documentStore: docStore,
      autoReconnectRelay: false
    });

    const hydrateP = store.hydrateFromStorage();
    while (!waitingAuthRead) {
      await new Promise((r) => setTimeout(r, 2));
    }
    store.setAuthSession(makeAuth('u_new_live', 'new@fugue.test'));
    store.updateGlobalMemory('NEW_LIVE_MEM');
    releaseHydrateRead();
    await hydrateP;

    expect(store.getSnapshot().authSession?.user.userId).toBe('u_new_live');
    expect(store.getSnapshot().globalMemory).toBe('NEW_LIVE_MEM');
  });

  it('Final P1-5: isolates derivedKeyCache per passphrase and skips caching when authEpoch changes mid-PBKDF2', async () => {
    const store = new MobileStore({ deviceId: 'mob_kdf_guard', autoReconnectRelay: false });
    const salt = Buffer.from('0123456789abcdef').toString('base64');

    const k1 = await store.getOrDeriveKeyMaterial('FirstPass#1', salt);
    const k2 = await store.getOrDeriveKeyMaterial('SecondPass#2', salt);
    expect(k2.keyFingerprint).not.toBe(k1.keyFingerprint);

    store.derivedKeyCache.clear();
    store.setAuthSession(makeAuth('u_kdf', 'kdf@fugue.test'));
    const pendingDerive = store.getOrDeriveKeyMaterial('RacePass#99', salt);
    await store.logout();
    await pendingDerive;
    expect(store.derivedKeyCache.size).toBe(0);
  });

  it('Final P2-1 + P2-2 + P2-3: post-SHA cancel skips APK install, Relay rejects E2EE RPC across socket switch, malformed latestSeq avoids NaN', async () => {
    // P2-1: cancel after verification start / during computeFileSha256Hex returns cancelled & never launches IntentLauncher
    const apkPayload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(70_000, 0x44)]);
    const expectedSha = createHash('sha256').update(apkPayload).digest('hex');
    nativeMockState.setNextDownloadBytes(apkPayload);
    const readMock = vi.mocked(FileSystem.readAsStringAsync);
    const prevRead = readMock.getMockImplementation()!;
    const cancelHandle = createApkDownloadCancelHandle();
    const apkBefore = Array.from(nativeMockState.fsFiles.keys()).filter((k) => k.endsWith('.apk')).length;
    try {
      readMock.mockImplementation(async (uri, opts) => {
        if (opts?.length !== 4) {
          await cancelHandle.cancel();
        }
        return prevRead(uri, opts);
      });
      const cancelAfterShaRes = await downloadAndInstallAndroidApk(
        'https://github.com/r/app.apk',
        undefined,
        cancelHandle,
        { expectedSizeBytes: apkPayload.length, expectedSha256: expectedSha }
      );
      expect(cancelAfterShaRes).toMatchObject({ ok: false, launchedInstaller: false, cancelled: true });
      expect(nativeMockState.startedIntents).toHaveLength(0);
      expect(Array.from(nativeMockState.fsFiles.keys()).filter((k) => k.endsWith('.apk')).length).toBe(apkBefore);
    } finally {
      readMock.mockImplementation(prevRead);
    }

    // P2-2: HostRelayClient.callRpc aborts if socket switches during resolveE2eeKey await
    const sentOnSocket: Array<string[]> = [];
    const sockets: WebSocketLike[] = [];
    let releaseKeyResolve!: () => void;
    let keyWaiting = false;
    const relay = new HostRelayClient({
      deviceId: 'mob_rpc_sock',
      deviceName: 'Mobile',
      platform: 'ios',
      autoReconnect: false,
      encryptOutboundRpc: true,
      getE2eePassphrase: () => 'RelayPass#1',
      getE2eeKdfSalt: () => Buffer.from('0123456789abcdef').toString('base64'),
      resolveE2eeKey: async (pass, salt) => {
        await new Promise<void>((resolve) => {
          keyWaiting = true;
          releaseKeyResolve = resolve;
        });
        return deriveE2eeKeyMaterial(pass, salt);
      },
      webSocketFactory: () => {
        const logs: string[] = [];
        sentOnSocket.push(logs);
        const ws: WebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: (data) => logs.push(data),
          close: () => undefined
        };
        sockets.push(ws);
        return ws;
      }
    });
    relay.connect('https://c1.example', 'tok1');
    const rpcPromise = relay.callRpc('host_1', 'session.send', { text: 'hello' });
    while (!keyWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    relay.connect('https://c2.example', 'tok2');
    releaseKeyResolve();
    await expect(rpcPromise).rejects.toThrow(/Relay connection switched before RPC dispatch/);
    expect(sentOnSocket[1] ?? []).toHaveLength(0);

    // P2-3: malformed sync.delta frame latestSeq: NaN never turns syncCursorSeq into NaN
    const store = new MobileStore({ deviceId: 'mob_nan_guard', autoReconnectRelay: false });
    const pass = 'NanPass#01';
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    store.setAuthSession(makeAuth('u_nan', 'nan@fugue.test'));
    store.e2eePassphrase = pass;
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt, syncCursorSeq: 3 }, false);
    const seq4Item: CloudSyncItemRecord = {
      seq: 4,
      itemKind: 'preference',
      itemKey: 'compactMode',
      calibratedTsMs: 9_000,
      deviceId: 'desk_nan',
      envelope: await encryptE2eeEnvelope(
        { key: 'compactMode', value: true, updatedAt: 9_000 },
        { passphrase: pass, deviceId: 'desk_nan', kdfSaltBase64: salt, now: 9_000 }
      )
    };
    await store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 9_000,
      latestSeq: Number.NaN as unknown as number,
      sourceDeviceId: 'desk_nan',
      items: [seq4Item]
    });
    expect(Number.isFinite(store.getSnapshot().syncCursorSeq)).toBe(true);
    expect(store.getSnapshot().syncCursorSeq).toBe(3);
    expect(store.getSnapshot().compactMode).toBe(true);
  });

  it('R3 P1-2: wipes legacy STORAGE_STATE keys on logout, aborts stale legacy migration, and drops stale document writes after clearAll', async () => {
    // 1) logout removes STORAGE_STATE_KEY & LEGACY_STORAGE_STATE_KEY alongside auth keys
    const storage = new InMemoryMobileStorage();
    storage.setItem(STORAGE_STATE_KEY, JSON.stringify({ globalMemory: 'old-v08' }));
    storage.setItem(LEGACY_STORAGE_STATE_KEY, JSON.stringify({ globalMemory: 'old-v07' }));
    storage.setItem(LEGACY_STORAGE_AUTH_KEY, JSON.stringify(makeAuth('u_leg', 'leg@fugue.test')));
    const store = new MobileStore({
      deviceId: 'mob_r3_p12',
      storage,
      autoReconnectRelay: false
    });
    store.setAuthSession(makeAuth('u_leg', 'leg@fugue.test'));
    await store.logout();
    expect(storage.getItem(STORAGE_AUTH_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_STORAGE_AUTH_KEY)).toBeNull();
    expect(storage.getItem(STORAGE_STATE_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_STORAGE_STATE_KEY)).toBeNull();

    // 2) migrateLegacyStateBlob stops immediately when isStale returns true
    const staleDocs = new InMemoryMobileDocumentStore();
    await expect(
      migrateLegacyStateBlob(staleDocs, JSON.stringify({ globalMemory: 'leaked' }), () => true)
    ).rejects.toThrow(/Aborted stale legacy state migration/);
    expect(await staleDocs.readJson(DOC_INDEX_META_PATH)).toBeNull();

    // 3) FileSystemDocumentStore clearAll increments clearEpoch and cancels queued pre-wipe writes
    const fsDocs = createFileSystemDocumentStore();
    const targetPath = 'conversations/stale_conv/messages.json';
    const writeMock = vi.mocked(FileSystem.writeAsStringAsync);
    const prevWrite = writeMock.getMockImplementation()!;
    let releaseFirstWrite!: () => void;
    let firstWriteEntered = false;
    try {
      writeMock.mockImplementationOnce(async (uri, content, opts) => {
        await new Promise<void>((resolve) => {
          firstWriteEntered = true;
          releaseFirstWrite = resolve;
        });
        return prevWrite(uri, content, opts);
      });
      const firstWrite = fsDocs.writeJson(targetPath, { seq: 1 });
      while (!firstWriteEntered) {
        await new Promise((r) => setTimeout(r, 2));
      }
      const queuedStaleWrite = fsDocs.writeJson(targetPath, { seq: 2 });
      const clearDone = fsDocs.clearAll();
      releaseFirstWrite();
      await Promise.all([firstWrite, queuedStaleWrite, clearDone]);
      expect(await fsDocs.readJson(targetPath)).toBeNull();
      expect(Array.from(nativeMockState.fsFiles.keys()).filter((k) => k.includes('stale_conv'))).toHaveLength(0);
    } finally {
      writeMock.mockImplementation(prevWrite);
    }
  });

  it('R3 P1-3: drops stale async E2EE relay.event / rejects relay.rpc_response via connectionEpoch & requires authSession in MobileStore callbacks', async () => {
    const pass = 'RelayEpoch#1';
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const encEvent = await encryptE2eeEnvelope(
      { projectId: 'proj_1', agentId: 'ag_1', runId: 'run_1', seq: 1, timestamp: 1, payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'secret' } },
      { passphrase: pass, deviceId: 'host_src', kdfSaltBase64: salt, now: 1 }
    );
    const encRpc = await encryptE2eeEnvelope(
      { ok: true, result: { pong: true } },
      { passphrase: pass, deviceId: 'host_src', kdfSaltBase64: salt, now: 2 }
    );

    const sockets: Array<WebSocketLike & { emitMessage: (data: string) => void }> = [];
    const deliveredEvents: unknown[] = [];
    const decryptedErrors: unknown[] = [];
    let holdDecryptKey = false;
    let decryptWaiting = false;
    let releaseDecrypt!: () => void;

    const relay = new HostRelayClient({
      deviceId: 'mob_r3_p13',
      deviceName: 'Mobile',
      platform: 'ios',
      autoReconnect: false,
      encryptOutboundRpc: true,
      getE2eePassphrase: () => pass,
      getE2eeKdfSalt: () => salt,
      resolveE2eeKey: async (p, s) => {
        if (holdDecryptKey) {
          await new Promise<void>((resolve) => {
            decryptWaiting = true;
            releaseDecrypt = resolve;
          });
        }
        return deriveE2eeKeyMaterial(p, s);
      },
      onRemoteEvent: (src, env) => deliveredEvents.push({ src, env }),
      onEncryptedEventError: (src, reason) => decryptedErrors.push({ src, reason }),
      webSocketFactory: () => {
        const ws: WebSocketLike & { emitMessage: (data: string) => void } = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: () => undefined,
          close: () => undefined,
          emitMessage: (data: string) => ws.onmessage?.({ data })
        };
        sockets.push(ws);
        return ws;
      }
    });

    // A) Inbound relay.event paused mid-E2EE decrypt across disconnect() -> dropped silently!
    relay.connect('https://c1.example', 'tok1');
    holdDecryptKey = true;
    sockets[0]!.emitMessage(JSON.stringify({ type: 'relay.event', sourceDeviceId: 'host_src', encryptedPayload: encEvent }));
    while (!decryptWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    relay.disconnect();
    releaseDecrypt();
    await new Promise((r) => setTimeout(r, 20));
    expect(deliveredEvents).toHaveLength(0);
    expect(decryptedErrors).toHaveLength(0);

    // B) Inbound relay.rpc_response paused mid-decrypt across disconnect() -> rejects cleanly!
    holdDecryptKey = false;
    decryptWaiting = false;
    relay.connect('https://c2.example', 'tok2');
    const sentFrames: string[] = [];
    sockets[1]!.send = (data) => sentFrames.push(data);
    const rpcPromise = relay.callRpc('host_src', 'project.list', {});
    while (sentFrames.length < 1) {
      await new Promise((r) => setTimeout(r, 2));
    }
    const sentReq = JSON.parse(sentFrames[0]!) as { requestId: string };
    holdDecryptKey = true;
    sockets[1]!.emitMessage(
      JSON.stringify({
        type: 'relay.rpc_response',
        requestId: sentReq.requestId,
        sourceDeviceId: 'host_src',
        ok: true,
        encryptedPayload: encRpc
      })
    );
    while (!decryptWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    relay.disconnect();
    releaseDecrypt();
    await expect(rpcPromise).rejects.toThrow(/Relay connection/i);

    // C) MobileStore guards relay callbacks when authSession is null
    const storeSockets: Array<WebSocketLike & { emitMessage: (data: string) => void }> = [];
    const guardedStore = new MobileStore({
      deviceId: 'mob_unauthed',
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws: WebSocketLike & { emitMessage: (data: string) => void } = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: () => undefined,
          close: () => undefined,
          emitMessage: (data: string) => ws.onmessage?.({ data })
        };
        storeSockets.push(ws);
        return ws;
      }
    });
    guardedStore.e2eePassphrase = pass;
    guardedStore.getRelayClient().connect('https://c3.example', 'tok3');
    storeSockets[0]!.emitMessage(JSON.stringify({ type: 'relay.event', sourceDeviceId: 'host_src', encryptedPayload: encEvent }));
    await new Promise((r) => setTimeout(r, 20));
    expect(guardedStore.getSnapshot().hostWorkspaces.host_src).toBeUndefined();
  });

  it('R3 P1-4 + P2-1 + P2-2: enforces mandatory APK SHA-256, cancels chunked SHA mid-loop, and clears deduped host refreshes on account switch', async () => {
    // P1-4: checkGitHubAndroidRelease rejects http:// releaseUrl fallback & downloadAndInstallAndroidApk rejects missing expectedSha256
    const badReleaseInfo = await checkGitHubAndroidRelease('0.10.0', async () => ({
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        tag_name: 'v0.11.0',
        html_url: 'http://insecure.example/rel',
        assets: [
          {
            name: 'Fugue-Go-v0.11.0-android.apk',
            browser_download_url: 'https://github.com/yoyoweny/Fugue/releases/download/v0.11.0/app.apk',
            size: 120_000
          }
        ]
      })
    }));
    expect(badReleaseInfo.apkDownloadUrl).toBeUndefined();
    expect(badReleaseInfo.releaseUrl).toBe('https://github.com/yoyoweny/Fugue/releases');

    const apkPayload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(70_000, 0x45)]);
    nativeMockState.setNextDownloadBytes(apkPayload);
    const missingShaRes = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
      expectedSizeBytes: apkPayload.length
    });
    expect(missingShaRes.ok).toBe(false);
    expect(missingShaRes.error).toMatch(/Missing or invalid APK SHA-256/i);
    expect(nativeMockState.openedUrls).toHaveLength(0);
    expect(nativeMockState.startedIntents).toHaveLength(0);

    // P2-1: computeFileSha256Hex aborts immediately between chunks when cancelled
    let cancelled = false;
    let chunkCalls = 0;
    await expect(
      computeFileSha256Hex(
        'file:///huge.apk',
        400_000,
        async (_uri, _pos, len) => {
          chunkCalls += 1;
          cancelled = true;
          return Buffer.alloc(len, 0x41).toString('base64');
        },
        () => cancelled
      )
    ).rejects.toThrow(/cancelled/i);
    expect(chunkCalls).toBe(1);

    // P2-2: direct A -> B account switch resets inFlightRefreshes so B does not reuse A's promise
    let rpcCallIdx = 0;
    const projectListGates: Array<(projects: Array<{ projectId: string; name: string }>) => void> = [];
    const switchStore = new MobileStore({
      deviceId: 'mob_r3_p22',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.includes(':19999/rpc')) {
          const parsed = JSON.parse(init?.body ?? '{}') as { method?: string };
          if (parsed.method === 'project.list') {
            rpcCallIdx += 1;
            const projects = await new Promise<Array<{ projectId: string; name: string }>>((resolve) => {
              projectListGates.push(resolve);
            });
            return {
              ok: true,
              status: 200,
              text: async () => '{}',
              json: async () => ({ jsonrpc: '2.0', id: '1', result: { projects } })
            };
          }
          if (parsed.method === 'agent.list') {
            return {
              ok: true,
              status: 200,
              text: async () => '{}',
              json: async () => ({ jsonrpc: '2.0', id: '2', result: { agents: [] } })
            };
          }
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    const lanHost = {
      deviceId: 'lan_r3_p22',
      name: 'LAN Host P22',
      host: '127.0.0.1',
      port: 19999,
      token: 'tok22',
      online: true,
      lastSeenAt: 100,
      platform: 'macos' as const,
      activeRunCount: 0,
      engines: []
    };
    switchStore.setAuthSession(makeAuth('u_sw_a', 'a@fugue.test'));
    switchStore.updateSnapshot({ lanHosts: [lanHost] }, false);
    const refreshA = switchStore.refreshHostWorkspace('lan_r3_p22');
    while (projectListGates.length < 1) {
      await new Promise((r) => setTimeout(r, 2));
    }

    switchStore.setAuthSession(makeAuth('u_sw_b', 'b@fugue.test'));
    switchStore.updateSnapshot({ lanHosts: [lanHost] }, false);
    const refreshB = switchStore.refreshHostWorkspace('lan_r3_p22');
    while (projectListGates.length < 2) {
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(rpcCallIdx).toBe(2);

    projectListGates[0]!([{ projectId: 'proj_A', name: 'A Proj' }]);
    projectListGates[1]!([{ projectId: 'proj_B', name: 'B Proj' }]);
    await Promise.all([refreshA, refreshB]);
    expect(switchStore.getSnapshot().hostWorkspaces.lan_r3_p22?.projects.map((p) => p.projectId)).toEqual(['proj_B']);
  });

  it('R4 P0-1 + P2-1: drops stale host RPCs, stop/approval/choice errors, direct/host retries, and provider fetches across logout / switch, and uses resolvedDeviceId on targetOverride rollback', async () => {
    const rpcRejects: Array<(err: Error) => void> = [];
    let rpcWaitCount = 0;
    let releaseDirectStream!: () => void;
    let directStreamWaiting = false;
    let rejectModels!: (err: Error) => void;
    let resolveModels!: (models: unknown) => void;
    let modelsWaiting = false;

    const store = new MobileStore({
      deviceId: 'mob_r4_p01',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.includes(':19991/rpc') || url.includes(':19992/rpc')) {
          const parsed = JSON.parse(init?.body ?? '{}') as { method?: string };
          if (url.includes(':19992/rpc') && parsed.method === 'session.send') {
            return { ok: false, status: 500, text: async () => 'host B down', json: async () => ({}) };
          }
          await new Promise<void>((_, reject) => {
            rpcWaitCount += 1;
            rpcRejects.push(reject);
          });
        }
        if (url.includes('/chat/completions')) {
          return {
            ok: true,
            status: 200,
            text: async () => {
              await new Promise<void>((resolve) => {
                directStreamWaiting = true;
                releaseDirectStream = resolve;
              });
              return (
                `data: ${JSON.stringify({ choices: [{ delta: { content: 'LEAKED_RETRY_TEXT' } }] })}\n\n` +
                'data: [DONE]\n\n'
              );
            },
            json: async () => ({})
          };
        }
        if (url.includes('/models')) {
          const res = await new Promise<{ data: Array<{ id: string }> }>((resolve, reject) => {
            modelsWaiting = true;
            resolveModels = resolve as (m: unknown) => void;
            rejectModels = reject;
          });
          return { ok: true, status: 200, text: async () => JSON.stringify(res), json: async () => res };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({ ok: true }) };
      }
    });

    const hostA = {
      deviceId: 'lan_A',
      name: 'Host A',
      host: '127.0.0.1',
      port: 19991,
      token: 'tokA',
      online: true,
      lastSeenAt: 100,
      platform: 'macos' as const,
      activeRunCount: 0,
      engines: []
    };
    const hostB = {
      deviceId: 'lan_B',
      name: 'Host B',
      host: '127.0.0.1',
      port: 19992,
      token: 'tokB',
      online: true,
      lastSeenAt: 100,
      platform: 'macos' as const,
      activeRunCount: 0,
      engines: []
    };

    const seedWorkspaces = () => {
      store.updateSnapshot(
        {
          lanHosts: [hostA, hostB],
          selectedNodeId: 'lan_A',
          hostWorkspaces: {
            lan_A: {
              deviceId: 'lan_A',
              projects: [{ projectId: 'pA', name: 'PA', workspaceRoot: '', createdAt: 1 }],
              agentsByProject: { pA: [] },
              selectedProjectId: 'pA',
              selectedAgentId: 'aA',
              messagesByAgent: { aA: [] },
              pendingApprovalsByAgent: {
                aA: [
                  {
                    scopedKey: 'sk_1',
                    projectId: 'pA',
                    agentId: 'aA',
                    runId: 'r1',
                    callId: 'c1',
                    toolName: 'bash',
                    args: {},
                    status: 'pending' as const,
                    requestedAt: 1
                  }
                ]
              },
              pendingChoicesByAgent: {
                aA: [
                  {
                    projectId: 'pA',
                    agentId: 'aA',
                    runId: 'r1',
                    callId: 'ch1',
                    question: 'Pick?',
                    options: [{ id: 'o1', label: 'Yes' }]
                  }
                ]
              },
              activePlanByAgent: {},
              activeSwarmByAgent: {},
              diffsByAgent: {},
              artifactsByAgent: {}
            },
            lan_B: {
              deviceId: 'lan_B',
              projects: [{ projectId: 'pB', name: 'PB', workspaceRoot: '', createdAt: 1 }],
              agentsByProject: { pB: [] },
              selectedProjectId: 'pB',
              selectedAgentId: 'aB',
              messagesByAgent: { aB: [] },
              pendingApprovalsByAgent: {},
              pendingChoicesByAgent: {},
              activePlanByAgent: {},
              activeSwarmByAgent: {},
              diffsByAgent: {},
              artifactsByAgent: {}
            }
          }
        },
        false
      );
    };

    // P2-1: targetOverride rollback operates on resolvedDeviceId ('lan_B') even when selectedNodeId is 'lan_A'
    store.setAuthSession(makeAuth('u_p21', 'p21@fugue.test'));
    seedWorkspaces();
    await expect(
      store.sendPrompt('override prompt', {
        targetOverride: { deviceId: 'lan_B', projectId: 'pB', agentId: 'aB' }
      })
    ).rejects.toThrow();
    expect(store.getSnapshot().hostWorkspaces.lan_B?.messagesByAgent.aB).toEqual([]);
    expect(store.getSnapshot().lastUiError?.params?.deviceId).toBe('lan_B');
    store.clearUiError();
    store.updateSnapshot({ draftsByTargetKey: {} }, false);

    // P0-1a: in-flight host sendPrompt, /compact, stopActiveRun, respondToToolApproval, respondToUserChoice across logout()
    seedWorkspaces();
    const approval = store.getSnapshot().hostWorkspaces.lan_A!.pendingApprovalsByAgent.aA![0]!;
    const choice = store.getSnapshot().hostWorkspaces.lan_A!.pendingChoicesByAgent.aA![0]!;
    const sendP = store.sendPrompt('stale host msg');
    const compactP = store.sendPrompt('/compact keep');
    const approvalP = store.respondToToolApproval({ approval, approved: true });
    const choiceP = store.respondToUserChoice({ choice, selectedOptionIds: ['o1'] });
    store.stopActiveRun(); // triggers abortSession RPC in background
    while (rpcWaitCount < 5) {
      await new Promise((r) => setTimeout(r, 2));
    }

    const logout1 = store.logout();
    for (const reject of rpcRejects.splice(0)) {
      reject(new Error('old socket aborted'));
    }
    await Promise.all([sendP, compactP, approvalP, choiceP, logout1]);
    expect(store.getSnapshot().draftsByTargetKey).toEqual({});
    expect(store.getSnapshot().lastUiError).toBeUndefined();
    expect(store.getSnapshot().lastBannerError).toBeUndefined();
    expect(store.getSnapshot().hostWorkspaces).toEqual({});

    // P0-1b: runInPlaceDirectRetry interrupted by logout() -> no leaked messages/outbox/error
    store.updateSnapshot({ lanHosts: [], selectedNodeId: POCKET_DIRECT_NODE_ID }, false);
    store.setAuthSession(makeAuth('u_retry', 'retry@fugue.test'));
    store.setDirectCredential('openai', 'sk-retry-a');
    const sess = store.getActiveStandaloneSession()!;
    store.updateStandaloneSession(sess.sessionId, (s) => ({
      ...s,
      modelId: 'gpt-4.1',
      messages: [
        { id: 'u_r', projectId: 'proj-general', agentId: sess.sessionId, runId: 'r1', role: 'user', turn: 1, text: 'hi', createdAt: 1 },
        { id: 'a_r', projectId: 'proj-general', agentId: sess.sessionId, runId: 'r1', role: 'assistant', turn: 2, text: 'old answer', originEngineType: 'direct', originModelId: 'gpt-4.1', modelId: 'gpt-4.1', createdAt: 2 }
      ]
    }));
    store.outboxItems.clear();
    const retryP = store.retryAssistantTurnWithEngine({ messageId: 'a_r', targetType: 'direct', modelId: 'gpt-4.1' });
    while (!directStreamWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    const logout2 = store.logout();
    releaseDirectStream();
    await Promise.all([retryP, logout2]);
    const postLogoutTexts = store.getSnapshot().standaloneSessions.flatMap((s) => s.messages.map((m) => m.text));
    expect(postLogoutTexts.join('\n')).not.toContain('LEAKED_RETRY_TEXT');
    expect(store.getSnapshot().activeDirectStreaming).toBe(false);
    expect(store.getSnapshot().lastUiError).toBeUndefined();
    expect(store.outboxItems.size).toBe(0);

    // P0-1c: fetchModelsForProvider & testProviderConnection across A -> B switch
    store.setAuthSession(makeAuth('u_prov_a', 'pa@fugue.test'));
    store.setDirectCredential('openai', 'sk-prov-a');
    modelsWaiting = false;
    const fetchModelsP = store.fetchModelsForProvider('openai');
    while (!modelsWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    store.setAuthSession(makeAuth('u_prov_b', 'pb@fugue.test'));
    resolveModels({ data: [{ id: 'gpt-leaked-from-a' }] });
    await fetchModelsP;
    expect(store.getSnapshot().directModels.some((m) => m.modelId === 'gpt-leaked-from-a')).toBe(false);
    expect(store.outboxItems.size).toBe(0);

    store.setAuthSession(makeAuth('u_prov_a2', 'pa2@fugue.test'));
    store.setDirectCredential('openai', 'sk-prov-a2');
    modelsWaiting = false;
    const connTestP = store.testProviderConnection('openai');
    while (!modelsWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    store.setAuthSession(makeAuth('u_prov_b2', 'pb2@fugue.test'));
    rejectModels(new Error('401 bad key from A2'));
    await connTestP;
    expect(store.getSnapshot().lastUiError).toBeUndefined();
  });

  it('R4 P1-1: never hydrates orphan e2eePassphrase or KDF salt when authSession is missing or corrupted', async () => {
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const makeSecretsBlob = () =>
      JSON.stringify({
        e2eePassphrase: 'ORPHAN_SECRET_PASSPHRASE',
        kdfSaltBase64: salt,
        keyFingerprint: 'fp-orphan-1',
        lastAccountUserId: 'u_orphan'
      });

    // Case A: STORAGE_AUTH_KEY missing completely
    const storageMissing = new InMemoryMobileStorage();
    storageMissing.setItem(STORAGE_SECRETS_KEY, makeSecretsBlob());
    const storeA = new MobileStore({ deviceId: 'mob_orphan_a', storage: storageMissing, autoReconnectRelay: false });
    await storeA.hydrateFromStorage();
    expect(storeA.e2eePassphrase).toBeUndefined();
    expect(storeA.getSnapshot().e2eeUnlocked).toBe(false);
    expect(storeA.getSnapshot().kdfSaltBase64).toBeUndefined();
    expect(storeA.getSnapshot().keyFingerprint).toBeUndefined();
    expect(storeA.getSnapshot().authSession).toBeNull();

    // Case B: STORAGE_AUTH_KEY corrupted JSON
    const storageCorrupt = new InMemoryMobileStorage();
    storageCorrupt.setItem(STORAGE_AUTH_KEY, '{corrupt-auth-json');
    storageCorrupt.setItem(STORAGE_SECRETS_KEY, makeSecretsBlob());
    const storeB = new MobileStore({ deviceId: 'mob_orphan_b', storage: storageCorrupt, autoReconnectRelay: false });
    await storeB.hydrateFromStorage();
    expect(storeB.e2eePassphrase).toBeUndefined();
    expect(storeB.getSnapshot().e2eeUnlocked).toBe(false);
    expect(storeB.getSnapshot().kdfSaltBase64).toBeUndefined();
    expect(storeB.getSnapshot().keyFingerprint).toBeUndefined();
    expect(storeB.getSnapshot().authSession).toBeNull();
  });

  it('R4 P1-2 + P2: enforces cold-boot ownership wipe on concurrent loginWithEmail / direct setAuthSession and blocks writeJson during clearAll', async () => {
    // A) Concurrent loginWithEmail while hydrateFromStorage is reading Account A from disk
    const storageA = new InMemoryMobileStorage();
    const docStoreA = new InMemoryMobileDocumentStore();
    storageA.setItem(STORAGE_AUTH_KEY, JSON.stringify(makeAuth('u_disk_a', 'da@fugue.test')));
    storageA.setItem(LEGACY_STORAGE_AUTH_KEY, JSON.stringify(makeAuth('u_disk_a', 'da@fugue.test')));
    storageA.setItem(STORAGE_STATE_KEY, JSON.stringify({ globalMemory: 'OLD_V08_MEM' }));
    storageA.setItem(LEGACY_STORAGE_STATE_KEY, JSON.stringify({ globalMemory: 'OLD_V07_MEM' }));
    storageA.setItem(STORAGE_SECRETS_KEY, JSON.stringify({ lastAccountUserId: 'u_disk_a', e2eePassphrase: 'PassA' }));
    await docStoreA.writeJson(DOC_INDEX_META_PATH, { globalMemory: 'OLD_DISK_A_MEM' });

    let releaseHydrateAuthRead!: () => void;
    let hydrateAuthWaiting = false;
    let holdHydrateOnce = true;
    const gatedStorageA = {
      async getItem(key: string): Promise<string | null> {
        if (holdHydrateOnce && key === STORAGE_AUTH_KEY) {
          holdHydrateOnce = false;
          await new Promise<void>((resolve) => {
            hydrateAuthWaiting = true;
            releaseHydrateAuthRead = resolve;
          });
        }
        return storageA.getItem(key);
      },
      setItem: (k: string, v: string) => storageA.setItem(k, v),
      removeItem: (k: string) => storageA.removeItem(k)
    };

    const storeBoot = new MobileStore({
      deviceId: 'mob_boot_race',
      storage: gatedStorageA,
      documentStore: docStoreA,
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/auth/email/verify')) {
          const bSess = makeAuth('u_login_b', 'b@fugue.test');
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ session: bSess }),
            json: async () => ({ session: bSess })
          };
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    const hydP = storeBoot.hydrateFromStorage();
    while (!hydrateAuthWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    const loginP = storeBoot.loginWithEmail({ email: 'b@fugue.test', code: '123456' });
    await new Promise((r) => setTimeout(r, 10));
    releaseHydrateAuthRead();
    await Promise.all([hydP, loginP]);
    await storeBoot.persistToStorage();

    expect(storeBoot.getSnapshot().authSession?.user.userId).toBe('u_login_b');
    expect(storeBoot.getSnapshot().globalMemory).toBe('');
    expect(storeBoot.e2eePassphrase).toBeUndefined();
    expect(storageA.getItem(LEGACY_STORAGE_AUTH_KEY)).toBeNull();
    expect(storageA.getItem(STORAGE_STATE_KEY)).toBeNull();
    expect(storageA.getItem(LEGACY_STORAGE_STATE_KEY)).toBeNull();

    // B) Direct setAuthSession before hydration when disk belongs to older Account A -> ownership guard wipes old disk docs
    const storageB = new InMemoryMobileStorage();
    const docStoreB = new InMemoryMobileDocumentStore();
    storageB.setItem(STORAGE_SECRETS_KEY, JSON.stringify({ lastAccountUserId: 'u_prev_disk_owner' }));
    storageB.setItem(LEGACY_STORAGE_STATE_KEY, JSON.stringify({ globalMemory: 'STALE_V07' }));
    await docStoreB.writeJson(conversationMessagesPath('old_chat_a'), {
      messages: [{ id: 'm1', role: 'user', text: 'secret from previous account' }]
    });
    const storeDirect = new MobileStore({
      deviceId: 'mob_direct_guard',
      storage: storageB,
      documentStore: docStoreB,
      autoReconnectRelay: false
    });
    storeDirect.setAuthSession(makeAuth('u_fresh_b', 'fresh@fugue.test'));
    await storeDirect.persistToStorage();
    expect(await docStoreB.readJson(conversationMessagesPath('old_chat_a'))).toBeNull();
    expect(storageB.getItem(LEGACY_STORAGE_STATE_KEY)).toBeNull();
    expect(JSON.parse(storageB.getItem(STORAGE_AUTH_KEY)!).user.userId).toBe('u_fresh_b');

    // C) FileSystemDocumentStore clearInFlight + pre-moveAsync epoch guard
    const fsDocs = createFileSystemDocumentStore();
    const writeMock = vi.mocked(FileSystem.writeAsStringAsync);
    const moveSpy = vi.mocked(FileSystem.moveAsync);
    const prevWrite = writeMock.getMockImplementation()!;
    moveSpy.mockClear();

    let releasePreWrite!: () => void;
    let preWriteWaiting = false;
    try {
      writeMock.mockImplementationOnce(async (uri, content, opts) => {
        await new Promise<void>((resolve) => {
          preWriteWaiting = true;
          releasePreWrite = resolve;
        });
        return prevWrite(uri, content, opts);
      });

      const preWrite = fsDocs.writeJson('conversations/pre_clear/messages.json', { seq: 1 });
      while (!preWriteWaiting) {
        await new Promise((r) => setTimeout(r, 2));
      }
      const clearDone = fsDocs.clearAll();
      const postWrite = fsDocs.writeJson('conversations/post_clear/messages.json', { seq: 2 });
      releasePreWrite();
      await Promise.all([preWrite, clearDone, postWrite]);

      // Pre-clear write aborted BEFORE moveAsync; post-clear write waited for clearInFlight and succeeded!
      const movedTargets = moveSpy.mock.calls.map((c) => c[0].to);
      expect(movedTargets.some((t) => t.includes('pre_clear'))).toBe(false);
      expect(movedTargets.some((t) => t.includes('post_clear'))).toBe(true);
      expect(await fsDocs.readJson('conversations/pre_clear/messages.json')).toBeNull();
      expect(await fsDocs.readJson<{ seq: number }>('conversations/post_clear/messages.json')).toEqual({ seq: 2 });
    } finally {
      writeMock.mockImplementation(prevWrite);
    }
  });

  it('R5 P1-1 + P2-1 + P2-2: clears WeakMap retry bindings & retracted assets on wipe, rejects bad APK SHA before download, and guards resetLocalCache', async () => {
    // P1-1: wipeStoreAccountStateInMemory (logout) & resetMobileLocalCache clear WeakMap caches
    const innerDocs = new InMemoryMobileDocumentStore();
    let releaseClear!: () => void;
    let holdClear = false;
    let clearEntered = false;
    const gatedDocs: MobileDocumentStore = {
      readJson: (p) => innerDocs.readJson(p),
      writeJson: (p, v) => innerDocs.writeJson(p, v),
      deletePath: (p) => innerDocs.deletePath(p),
      async clearAll() {
        if (holdClear) {
          holdClear = false;
          await new Promise<void>((resolve) => {
            releaseClear = resolve;
            clearEntered = true;
          });
        }
        return innerDocs.clearAll();
      }
    };
    const store = new MobileStore({
      deviceId: 'mob_r5_p11',
      documentStore: gatedDocs,
      autoReconnectRelay: false
    });
    store.setAuthSession(makeAuth('u_wm_a', 'a@fugue.test'));
    registerHostRetryBinding(store, {
      sourceDeviceId: 'host_wm',
      agentId: 'ag_wm',
      targetMsgId: 'm_wm',
      clientMessageId: 'cm_wm',
      baseVersions: [],
      engineType: 'native'
    });
    const activeTargetKey = store.getActiveTargetKey();
    const qItem = store.enqueuePrompt('queued with img', {
      attachments: [{ id: 'img1', fileName: 'img1.png', mimeType: 'image/png', dataBase64: 'AAAA' }]
    });
    store.retractQueuedPrompt(qItem.id);
    await store.logout();
    expect(getHostRetryBinding(store, 'host_wm', 'ag_wm')).toBeUndefined();
    expect(store.consumeRetractedQueueAssets(activeTargetKey)).toBeNull();

    // Verify resetLocalCache ALSO clears WeakMaps and skips stale snapshot overwrite if authEpoch changes
    registerHostRetryBinding(store, {
      sourceDeviceId: 'host_wm2',
      agentId: 'ag_wm2',
      targetMsgId: 'm_wm2',
      clientMessageId: 'cm_wm2',
      baseVersions: [],
      engineType: 'native'
    });
    const qItem2 = store.enqueuePrompt('queued2', {
      attachments: [{ id: 'img2', fileName: 'img2.png', mimeType: 'image/png', dataBase64: 'BBBB' }]
    });
    const target2 = store.getActiveTargetKey();
    store.retractQueuedPrompt(qItem2.id);

    holdClear = true;
    clearEntered = false;
    const resetP = store.resetLocalCache();
    expect(getHostRetryBinding(store, 'host_wm2', 'ag_wm2')).toBeUndefined();
    expect(store.consumeRetractedQueueAssets(target2)).toBeNull();
    while (!clearEntered) {
      await new Promise((r) => setTimeout(r, 2));
    }
    store.setAuthSession(makeAuth('u_after_reset', 'ar@fugue.test'));
    const keepChat = store.createStandaloneSession({ title: 'Must Survive Stale Reset' });
    releaseClear();
    await resetP;
    expect(store.getSnapshot().authSession?.user.userId).toBe('u_after_reset');
    expect(store.getSnapshot().standaloneSessions.some((s) => s.sessionId === keepChat.sessionId)).toBe(true);

    // P2-1: downloadAndInstallAndroidApk validates SHA-256 BEFORE FileSystem.createDownloadResumable
    const dlSpy = vi.mocked(FileSystem.createDownloadResumable);
    dlSpy.mockClear();
    nativeMockState.openedUrls.length = 0;
    const preflightMissing = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
      expectedSizeBytes: 80_000
    });
    const preflightBad = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, undefined, {
      expectedSizeBytes: 80_000,
      expectedSha256: 'bad'
    });
    expect(preflightMissing).toEqual({
      ok: false,
      launchedInstaller: false,
      error: 'Missing or invalid APK SHA-256 checksum metadata'
    });
    expect(preflightBad).toEqual({
      ok: false,
      launchedInstaller: false,
      error: 'Missing or invalid APK SHA-256 checksum metadata'
    });
    expect(dlSpy).toHaveBeenCalledTimes(0);
    expect(nativeMockState.openedUrls).toHaveLength(0);
  });

  it('R5 P1-2 + P1-3: guards createRemoteAgent/stopAllSwarm/switchEngine/offline-fallback on authEpoch & wipes old disk owner on double same-user login', async () => {
    // P1-2a: createRemoteAgentOnHost, stopAllSwarmOnHost, switchThreadToHostEngine across account switch
    const releases: Array<() => void> = [];
    const seenMethods: string[] = [];
    const store = new MobileStore({
      deviceId: 'mob_r5_p12',
      autoReconnectRelay: false,
      fetchImpl: async (url, init) => {
        if (url.includes(':19995/rpc')) {
          const parsed = JSON.parse(init?.body ?? '{}') as { method?: string };
          const method = parsed.method ?? '';
          seenMethods.push(method);
          await new Promise<void>((resolve) => {
            releases.push(resolve);
          });
          if (method === 'agent.create') {
            return {
              ok: true,
              status: 200,
              text: async () => '{}',
              json: async () => ({
                jsonrpc: '2.0',
                id: '1',
                result: {
                  agentId: 'ag_from_A',
                  projectId: 'pA',
                  displayName: 'Agent A',
                  engineType: 'native',
                  modelId: 'm1',
                  isolationMode: 'shared_tree',
                  reasoningEffort: 'medium',
                  lifecycleState: 'WAITING',
                  createdAt: 1
                }
              })
            };
          }
          if (method === 'swarm.stopAll') {
            return {
              ok: true,
              status: 200,
              text: async () => '{}',
              json: async () => ({
                jsonrpc: '2.0',
                id: '2',
                result: { ok: true, swarm: { swarmId: 'sw_from_A', goal: 'old', agents: [], tasks: [], updatedAt: 1 } }
              })
            };
          }
          if (method === 'agent.updateConfig') {
            return { ok: true, status: 200, text: async () => '{}', json: async () => ({ jsonrpc: '2.0', id: '3', result: {} }) };
          }
        }
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      }
    });

    store.setAuthSession(makeAuth('u_host_a', 'ha@fugue.test'));
    store.updateSnapshot(
      {
        lanHosts: [
          {
            deviceId: 'lan_5',
            name: 'Host 5',
            host: '127.0.0.1',
            port: 19995,
            token: 'tok5',
            online: true,
            lastSeenAt: 100,
            platform: 'macos',
            activeRunCount: 0,
            engines: []
          }
        ],
        hostWorkspaces: {
          lan_5: {
            deviceId: 'lan_5',
            projects: [{ projectId: 'pA', name: 'PA', workspaceRoot: '', createdAt: 1 }],
            agentsByProject: { pA: [] },
            selectedProjectId: 'pA',
            selectedAgentId: 'ag_1',
            messagesByAgent: {},
            pendingApprovalsByAgent: {},
            pendingChoicesByAgent: {},
            activePlanByAgent: {},
            activeSwarmByAgent: {},
            diffsByAgent: {},
            artifactsByAgent: {}
          }
        }
      },
      false
    );

    const createP = store.createRemoteAgentOnHost('lan_5', {
      projectId: 'pA',
      displayName: 'New A',
      engineType: 'native',
      modelId: 'm1',
      isolationMode: 'shared_tree'
    });
    const swarmP = store.stopAllSwarmOnHost('lan_5', { projectId: 'pA', coordinatorAgentId: 'ag_1' });
    const switchP = store.switchThreadToHostEngine({
      deviceId: 'lan_5',
      engineType: 'acp:codex',
      mode: 'continue'
    });
    while (releases.length < 3) {
      await new Promise((r) => setTimeout(r, 2));
    }

    store.setAuthSession(makeAuth('u_host_b', 'hb@fugue.test'));
    for (const r of releases.splice(0)) r();
    await Promise.all([createP, swarmP, switchP]);
    expect(store.getSnapshot().hostWorkspaces.lan_5).toBeUndefined();
    expect(store.getSnapshot().selectedNodeId).toBe(POCKET_DIRECT_NODE_ID);
    expect(seenMethods).not.toContain('session.getHistory');

    // P1-2b: sendPrompt offline host fallback across logout during ensureConversationLoaded
    const innerOffDocs = new InMemoryMobileDocumentStore();
    let releaseRead!: () => void;
    let readWaiting = false;
    const offDocs: MobileDocumentStore = {
      readJson: async (p) => {
        if (p === conversationMessagesPath('ag_off')) {
          await new Promise<void>((resolve) => {
            readWaiting = true;
            releaseRead = resolve;
          });
        }
        return innerOffDocs.readJson(p);
      },
      writeJson: (p, v) => innerOffDocs.writeJson(p, v),
      deletePath: (p) => innerOffDocs.deletePath(p),
      clearAll: () => innerOffDocs.clearAll()
    };
    const offStore = new MobileStore({
      deviceId: 'mob_off_fb',
      documentStore: offDocs,
      autoReconnectRelay: false
    });
    offStore.setAuthSession(makeAuth('u_off_a', 'off@fugue.test'));
    offStore.setDirectCredential('openai', 'sk-off-a');
    offStore.updateSnapshot(
      {
        selectedNodeId: 'off_host',
        standaloneSessions: [
          {
            sessionId: 'ag_off',
            title: 'Lazy Off',
            modelId: 'gpt-4.1',
            reasoningEffort: 'medium',
            messages: [],
            artifacts: [],
            transcriptLoaded: false,
            messageCount: 1,
            createdAt: 1,
            updatedAt: 1
          }
        ],
        hostWorkspaces: {
          off_host: {
            deviceId: 'off_host',
            projects: [{ projectId: 'p1', name: 'P1', workspaceRoot: '', createdAt: 1 }],
            agentsByProject: {
              p1: [
                {
                  agentId: 'ag_off',
                  projectId: 'p1',
                  displayName: 'Offline Agent',
                  engineType: 'native',
                  modelId: 'gpt-4.1',
                  isolationMode: 'shared_tree',
                  reasoningEffort: 'medium',
                  lifecycleState: 'WAITING',
                  createdAt: 1
                }
              ]
            },
            selectedProjectId: 'p1',
            selectedAgentId: 'ag_off',
            messagesByAgent: {},
            pendingApprovalsByAgent: {},
            pendingChoicesByAgent: {},
            activePlanByAgent: {},
            activeSwarmByAgent: {},
            diffsByAgent: {},
            artifactsByAgent: {}
          }
        }
      },
      false
    );
    const offSendP = offStore.sendPrompt('fallback while offline');
    while (!readWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    const offLogoutP = offStore.logout();
    releaseRead();
    await Promise.all([offSendP, offLogoutP]);
    expect(offStore.getSnapshot().standaloneSessions.some((s) => s.sessionId === 'ag_off')).toBe(false);

    // P1-3: duplicate same-user applyAuthSession during cold boot STILL wipes user-A disk files
    const dupStorage = new InMemoryMobileStorage();
    const dupDocs = new InMemoryMobileDocumentStore();
    dupStorage.setItem(STORAGE_SECRETS_KEY, JSON.stringify({ lastAccountUserId: 'user-A' }));
    await dupDocs.writeJson(conversationMessagesPath('user_a_chat'), { messages: [{ id: '1', role: 'user', text: 'A secret' }] });

    let releaseHyd!: () => void;
    let hydWaiting = false;
    let holdHyd = true;
    const gatedDupStorage = {
      async getItem(key: string): Promise<string | null> {
        if (holdHyd && key === STORAGE_AUTH_KEY) {
          holdHyd = false;
          await new Promise<void>((resolve) => {
            hydWaiting = true;
            releaseHyd = resolve;
          });
        }
        return dupStorage.getItem(key);
      },
      setItem: (k: string, v: string) => dupStorage.setItem(k, v),
      removeItem: (k: string) => dupStorage.removeItem(k)
    };
    const dupStore = new MobileStore({
      deviceId: 'mob_dup_same',
      storage: gatedDupStorage,
      documentStore: dupDocs,
      autoReconnectRelay: false
    });
    const hydBootP = dupStore.hydrateFromStorage();
    while (!hydWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    // Deep link / OAuth dual trigger for the SAME user-B (bumps authEpoch twice!)
    dupStore.setAuthSession(makeAuth('user-B', 'b@fugue.test'));
    dupStore.setAuthSession(makeAuth('user-B', 'b@fugue.test'));
    releaseHyd();
    await hydBootP;
    await dupStore.persistToStorage();

    expect(await dupDocs.readJson(conversationMessagesPath('user_a_chat'))).toBeNull();
    expect(dupStore.getSnapshot().authSession?.user.userId).toBe('user-B');
  });

  it('R6 P0-1: drops queued deltaIngestQueueByStore frame after A -> B switch without mutating clockOffsetMs or B state', async () => {
    const sharedPass = 'SharedPass#R6';
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const paperEnv = await encryptE2eeEnvelope(
      { key: 'themeTint', value: 'paper', updatedAt: 15_000 },
      { passphrase: sharedPass, deviceId: 'desk_a', kdfSaltBase64: salt, now: 15_000 }
    );
    const frame1Env = await encryptE2eeEnvelope(
      { key: 'compactMode', value: true, updatedAt: 12_000 },
      { passphrase: sharedPass, deviceId: 'desk_a', kdfSaltBase64: salt, now: 12_000 }
    );

    let releasePull!: () => void;
    let pullWaiting = false;
    const store = new MobileStore({
      deviceId: 'mob_r6_p01',
      now: () => 10_000,
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.includes('/v1/delta/pull')) {
          await new Promise<void>((resolve) => {
            pullWaiting = true;
            releasePull = resolve;
          });
          return { ok: false, status: 503, text: async () => 'unavailable', json: async () => ({}) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      }
    });

    store.setAuthSession(makeAuth('u_r6_a', 'a@fugue.test'));
    store.e2eePassphrase = sharedPass;
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt, syncCursorSeq: 0, clockOffsetMs: 0 }, false);

    // Frame 1 triggers a gap pull and holds deltaIngestQueueByStore open
    const p1 = store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 10_000,
      latestSeq: 2,
      sourceDeviceId: 'desk_a',
      items: [{
        seq: 2,
        itemKind: 'preference',
        itemKey: 'compactMode',
        calibratedTsMs: 12_000,
        deviceId: 'desk_a',
        envelope: frame1Env
      }]
    });
    while (!pullWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // Frame 2 queues behind Frame 1 under Account A with skewed clock & themeTint='paper'
    const p2 = store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 610_000,
      latestSeq: 3,
      sourceDeviceId: 'desk_a',
      items: [{
        seq: 3,
        itemKind: 'preference',
        itemKey: 'themeTint',
        calibratedTsMs: 15_000,
        deviceId: 'desk_a',
        envelope: paperEnv
      }]
    });

    // Account switches A -> B (even with same passphrase!) before Frame 1 finishes
    store.setAuthSession(makeAuth('u_r6_b', 'b@fugue.test'));
    store.e2eePassphrase = sharedPass;
    store.updateSnapshot({ e2eeUnlocked: true, kdfSaltBase64: salt, syncCursorSeq: 0, clockOffsetMs: 0 }, false);
    expect(store.getSnapshot().clockOffsetMs).toBe(0);

    releasePull();
    await Promise.all([p1, p2]);

    expect(store.getSnapshot().authSession?.user.userId).toBe('u_r6_b');
    expect(store.getSnapshot().clockOffsetMs).toBe(0);
    expect(store.getSnapshot().themeTint).not.toBe('paper');
    expect(store.getSnapshot().syncCursorSeq).toBe(0);
  });

  it('R6 P1-2 + P2: aborts 404 legacy fallback after switch, strips orphan legacy E2EE secrets, prefers exact sha256 asset, & handles pre-cancel', async () => {
    // 1) P1-2: flushAndPullStoreDeltasBestEffort 404 after account switch MUST NOT call syncAllDomains
    let release404!: () => void;
    let pull404Waiting = false;
    const flushStore = new MobileStore({
      deviceId: 'mob_r6_flush',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.includes('/v1/delta/pull')) {
          await new Promise<void>((resolve) => {
            pull404Waiting = true;
            release404 = resolve;
          });
          return {
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ error: 'Not Found' }),
            json: async () => ({ error: 'Not Found' })
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      }
    });
    const syncSpy = vi.spyOn(flushStore, 'syncAllDomains');
    flushStore.setAuthSession(makeAuth('u_flush_a', 'fa@fugue.test'));
    flushStore.e2eePassphrase = 'FlushPass#1';
    flushStore.updateSnapshot({ e2eeUnlocked: true }, false);
    const flushP = flushStore.flushAndPullDeltasBestEffort();
    while (!pull404Waiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    flushStore.setAuthSession(makeAuth('u_flush_b', 'fb@fugue.test'));
    release404();
    await flushP;
    expect(syncSpy).not.toHaveBeenCalled();

    // 1b) P1-1: enqueuePreLoginStateIntoOutbox & unlockStoreE2eeAndSync abort BEFORE pushStoreOutboxDeltas if account switches mid-load
    const innerUnlockDocs = new InMemoryMobileDocumentStore();
    const unlChatId = 'pre_unloaded_conv';
    await innerUnlockDocs.writeJson(conversationMessagesPath(unlChatId), {
      messages: [{ id: 'm1', projectId: 'proj-general', agentId: unlChatId, runId: 'r1', role: 'user', turn: 1, text: 'Offline msg', createdAt: 10 }]
    });
    let releaseConvLoad!: () => void;
    let convLoadWaiting = false;
    let holdConvLoad = true;
    const gatedUnlockDocs: MobileDocumentStore = {
      readJson: async <T>(p: string): Promise<T | null> => {
        if (holdConvLoad && p === conversationMessagesPath(unlChatId)) {
          holdConvLoad = false;
          await new Promise<void>((resolve) => {
            convLoadWaiting = true;
            releaseConvLoad = resolve;
          });
        }
        return innerUnlockDocs.readJson<T>(p);
      },
      writeJson: (p, v) => innerUnlockDocs.writeJson(p, v),
      deletePath: (p) => innerUnlockDocs.deletePath(p),
      clearAll: () => innerUnlockDocs.clearAll()
    };
    let unlockPushCalls = 0;
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const unlStore = new MobileStore({
      deviceId: 'mob_r6_unlock',
      documentStore: gatedUnlockDocs,
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: Date.now() }), json: async () => ({ serverTimeMs: Date.now() }) };
        }
        if (url.includes('/v1/delta/pull')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ serverTimeMs: Date.now(), latestSeq: 0, hasMore: false, items: [], events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        if (url.endsWith('/v1/delta/push')) {
          unlockPushCalls += 1;
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, serverTimeMs: Date.now(), latestSeq: 0, itemAcks: [], eventAcks: [] }), json: async () => ({}) };
        }
        throw new Error(`Unexpected unlock URL: ${url}`);
      }
    });
    unlStore.setAuthSession(makeAuth('u_unl_a', 'ua@fugue.test'));
    unlStore.updateSnapshot({
      kdfSaltBase64: salt,
      standaloneSessions: [
        ...unlStore.getSnapshot().standaloneSessions,
        {
          sessionId: unlChatId,
          title: 'Unloaded Pre-login',
          modelId: 'gpt-5',
          reasoningEffort: 'medium',
          messages: [],
          artifacts: [],
          createdAt: 10,
          updatedAt: 10,
          transcriptLoaded: false,
          messageCount: 1
        }
      ]
    }, false);
    const unlockP = unlStore.unlockE2eeAndSync('UnlockPass#R6');
    while (!convLoadWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    unlStore.setAuthSession(makeAuth('u_unl_b', 'ub@fugue.test'));
    releaseConvLoad();
    const unlockRes = await unlockP;
    expect(unlockRes).toEqual({ keyFingerprint: '', syncedDomains: [] });
    expect(unlockPushCalls).toBe(0);
    expect(unlStore.getSnapshot().pendingOutboxCount).toBe(0);

    // 2) P2-1: !rawAuth legacy migration strips orphaned E2EE fields from migrated secrets
    const migStorage = new InMemoryMobileStorage();
    migStorage.setItem(STORAGE_STATE_KEY, JSON.stringify({
      e2eePassphrase: 'orphan-pass',
      kdfSaltBase64: 'b3JwaGFu',
      keyFingerprint: 'fp-orphan',
      directCredentials: { openai: { slotId: 'openai', apiKey: 'sk-keep', enabled: true, updatedAt: 1 } }
    }));
    const migStore = new MobileStore({
      deviceId: 'mob_r6_mig',
      storage: migStorage,
      documentStore: new InMemoryMobileDocumentStore(),
      autoReconnectRelay: false
    });
    await migStore.hydrateFromStorage();
    const persistedSecrets = JSON.parse(migStorage.getItem(STORAGE_SECRETS_KEY) ?? '{}') as Record<string, unknown>;
    expect(persistedSecrets.e2eePassphrase).toBeUndefined();
    expect(persistedSecrets.kdfSaltBase64).toBeUndefined();
    expect(persistedSecrets.keyFingerprint).toBeUndefined();
    expect((persistedSecrets.directCredentials as { openai?: { apiKey?: string } })?.openai?.apiKey).toBe('sk-keep');

    // 3) P2-2: checkGitHubAndroidRelease prefers exact `${apkAsset.name}.sha256` before fallback `.apk.sha256`
    const exactSha = 'a'.repeat(64);
    const wrongSha = 'b'.repeat(64);
    const rel = await checkGitHubAndroidRelease('0.10.0', async (url) => {
      if (url.includes('releases/latest')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            tag_name: 'v0.11.0',
            html_url: 'https://github.com/yoyoweny/Fugue/releases/tag/v0.11.0',
            assets: [
              { name: 'variant-arm64.apk.sha256', browser_download_url: 'https://github.com/r/variant.sha256' },
              { name: 'fugue-go-v0.11.0.apk', browser_download_url: 'https://github.com/r/fugue-go-v0.11.0.apk', size: 70_000 },
              { name: 'fugue-go-v0.11.0.apk.sha256', browser_download_url: 'https://github.com/r/exact.sha256' }
            ]
          })
        };
      }
      if (url === 'https://github.com/r/exact.sha256') {
        return { ok: true, status: 200, text: async () => `${exactSha}  fugue-go-v0.11.0.apk\n`, json: async () => ({}) };
      }
      if (url === 'https://github.com/r/variant.sha256') {
        return { ok: true, status: 200, text: async () => `${wrongSha}\n`, json: async () => ({}) };
      }
      throw new Error(`Unexpected release URL: ${url}`);
    });
    expect(rel.apkSha256).toBe(exactSha);

    // 4) P2-3: pre-cancelled cancelHandle skips createDownloadResumable and __bindPause calls pauseFn immediately
    const createResumableCallsBefore = vi.mocked(FileSystem.createDownloadResumable).mock.calls.length;
    const preCancel = createApkDownloadCancelHandle();
    await preCancel.cancel();
    let pauseCalledOnBind = false;
    (preCancel as unknown as { __bindPause: (fn: () => Promise<void>) => void }).__bindPause(async () => {
      pauseCalledOnBind = true;
    });
    expect(pauseCalledOnBind).toBe(true);
    const preCancelRes = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, preCancel, {
      expectedSha256: exactSha
    });
    expect(preCancelRes).toEqual({ ok: false, launchedInstaller: false, cancelled: true });
    expect(vi.mocked(FileSystem.createDownloadResumable).mock.calls.length).toBe(createResumableCallsBefore);
  });

  it('R7 P0-1 + P0-2: never persists/pushes unverified passphrase, resets syncInFlight on same-user re-login, & aborts legacy fallback mid-KDF', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    let releasePull!: () => void;
    let pullWaiting = false;
    let pushCalls = 0;

    const store = new MobileStore({
      deviceId: 'mob_r7_p02',
      storage,
      documentStore: docStore,
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: Date.now() }), json: async () => ({ serverTimeMs: Date.now() }) };
        }
        if (url.includes('/v1/delta/pull')) {
          await new Promise<void>((resolve) => {
            pullWaiting = true;
            releasePull = resolve;
          });
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ serverTimeMs: Date.now(), latestSeq: 0, hasMore: false, items: [], events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        if (url.endsWith('/v1/delta/push')) {
          pushCalls += 1;
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, serverTimeMs: Date.now(), latestSeq: 0, itemAcks: [], eventAcks: [] }), json: async () => ({}) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      }
    });

    const sameUser = makeAuth('u_r7_same', 'same@fugue.test');
    store.setAuthSession(sameUser);
    const unlockP = store.unlockE2eeAndSync('UnverifiedPass#R7');
    while (!pullWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // While E2EE is still unverified (e2eeUnlocked=false), passphrase MUST NOT be persisted or trigger background push
    expect(store.getSnapshot().e2eeUnlocked).toBe(false);
    expect(store.getSnapshot().syncInFlight).toBe(true);
    await store.persistToStorage();
    const midSecrets = JSON.parse(storage.getItem(STORAGE_SECRETS_KEY) ?? '{}') as Record<string, unknown>;
    expect(midSecrets.e2eePassphrase).toBeUndefined();

    store.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'compactMode',
      payload: { key: 'compactMode', value: true, updatedAt: 100 }
    });
    expect(pushCalls).toBe(0);

    // Same-user re-login while unlock is in-flight clears unverified passphrase, resets syncInFlight & deltaPushInFlight
    store.setAuthSession(sameUser);
    expect(store.getSnapshot().syncInFlight).toBe(false);
    expect(store.e2eePassphrase).toBeUndefined();
    expect(store.derivedKeyCache.size).toBe(0);
    expect(store.deltaPushInFlight).toBeNull();

    releasePull();
    const unlockRes = await unlockP;
    expect(unlockRes).toEqual({ keyFingerprint: '', syncedDomains: [] });
    expect(store.getSnapshot().syncInFlight).toBe(false);

    // P0-1: legacy 404 fallback aborts after getOrDeriveStoreKeyMaterial before calling syncAllDomains if authEpoch changes
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const preDerivedMat = await deriveE2eeKeyMaterial('LegacyPass#R7', salt);
    const fallbackStore = new MobileStore({
      deviceId: 'mob_r7_p01_legacy',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: Date.now() }), json: async () => ({ serverTimeMs: Date.now() }) };
        }
        if (url.includes('/v1/delta/pull')) {
          return {
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ error: 'Not Found' }),
            json: async () => ({ error: 'Not Found' })
          };
        }
        throw new Error(`Unexpected legacy fallback URL: ${url}`);
      }
    });
    const syncAllSpy = vi.spyOn(fallbackStore, 'syncAllDomains');
    fallbackStore.setAuthSession(sameUser);
    fallbackStore.updateSnapshot({ kdfSaltBase64: salt }, false);
    const origCacheGet = fallbackStore.derivedKeyCache.get.bind(fallbackStore.derivedKeyCache);
    let injectedReauth = false;
    fallbackStore.derivedKeyCache.get = (k: string) => {
      if (!injectedReauth && k === `LegacyPass#R7\0${salt}`) {
        injectedReauth = true;
        fallbackStore.setAuthSession(sameUser);
        return preDerivedMat;
      }
      return origCacheGet(k);
    };
    const legacyRes = await fallbackStore.unlockE2eeAndSync('LegacyPass#R7');
    expect(injectedReauth).toBe(true);
    expect(legacyRes).toEqual({ keyFingerprint: '', syncedDomains: [] });
    expect(syncAllSpy).not.toHaveBeenCalled();
  });

  it('R7 P1-1 + P2: ws.onclose bumps connectionEpoch for in-flight encrypted RPC, strips orphan E2EE on corrupt auth JSON, avoids transient relay persist, & backfills lazy host cache', async () => {
    // 1) P1-1: HostRelayClient ws.onclose bumps connectionEpoch so in-flight encrypted relay.rpc_response rejects cleanly
    const pass = 'RelayOnClose#R7';
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const encRpc = await encryptE2eeEnvelope(
      { ok: true, result: { pong: true } },
      { passphrase: pass, deviceId: 'host_src', kdfSaltBase64: salt, now: 2 }
    );
    const sockets: Array<WebSocketLike & { emitMessage: (data: string) => void }> = [];
    const sentFrames: string[] = [];
    let holdDecrypt = false;
    let decryptWaiting = false;
    let releaseDecrypt!: () => void;

    const relay = new HostRelayClient({
      deviceId: 'mob_r7_p11',
      deviceName: 'Mobile',
      platform: 'ios',
      autoReconnect: false,
      encryptOutboundRpc: true,
      getE2eePassphrase: () => pass,
      getE2eeKdfSalt: () => salt,
      resolveE2eeKey: async (p, s) => {
        if (holdDecrypt) {
          await new Promise<void>((resolve) => {
            decryptWaiting = true;
            releaseDecrypt = resolve;
          });
        }
        return deriveE2eeKeyMaterial(p, s);
      },
      webSocketFactory: () => {
        const ws: WebSocketLike & { emitMessage: (data: string) => void } = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: (data) => sentFrames.push(data),
          close: () => undefined,
          emitMessage: (data: string) => ws.onmessage?.({ data })
        };
        sockets.push(ws);
        return ws;
      }
    });
    relay.connect('https://r7.example', 'tok_r7');
    const rpcPromise = relay.callRpc('host_src', 'project.list', {});
    while (sentFrames.length < 1) {
      await new Promise((r) => setTimeout(r, 2));
    }
    const sentReq = JSON.parse(sentFrames[0]!) as { requestId: string };
    holdDecrypt = true;
    sockets[0]!.emitMessage(
      JSON.stringify({
        type: 'relay.rpc_response',
        requestId: sentReq.requestId,
        sourceDeviceId: 'host_src',
        ok: true,
        encryptedPayload: encRpc
      })
    );
    while (!decryptWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    sockets[0]!.onclose?.({ code: 1006, reason: 'unexpected ws drop' });
    releaseDecrypt();
    await expect(rpcPromise).rejects.toThrow(/Relay connection/i);

    // 2) P2-1: corrupted STORAGE_AUTH_KEY JSON still counts as !validAuthSession and strips orphan E2EE secrets on migration
    const migStorage = new InMemoryMobileStorage();
    migStorage.setItem(STORAGE_AUTH_KEY, '{corrupt-auth-json');
    migStorage.setItem(STORAGE_STATE_KEY, JSON.stringify({
      e2eePassphrase: 'orphan-corrupt-pass',
      kdfSaltBase64: 'b3JwaGFu',
      keyFingerprint: 'fp-corrupt',
      directCredentials: { openai: { slotId: 'openai', apiKey: 'sk-keep-2', enabled: true, updatedAt: 1 } }
    }));
    const migStore = new MobileStore({
      deviceId: 'mob_r7_p21',
      storage: migStorage,
      documentStore: new InMemoryMobileDocumentStore(),
      autoReconnectRelay: false
    });
    await migStore.hydrateFromStorage();
    const migratedSecrets = JSON.parse(migStorage.getItem(STORAGE_SECRETS_KEY) ?? '{}') as Record<string, unknown>;
    expect(migratedSecrets.e2eePassphrase).toBeUndefined();
    expect(migratedSecrets.kdfSaltBase64).toBeUndefined();
    expect(migratedSecrets.keyFingerprint).toBeUndefined();
    expect((migratedSecrets.directCredentials as { openai?: { apiKey?: string } })?.openai?.apiKey).toBe('sk-keep-2');

    // 3) P2-2: transient relay onStateChange ('connecting'/'connected') updates relayState without triggering disk persistence
    const p22Storage = new InMemoryMobileStorage();
    const p22Docs = new InMemoryMobileDocumentStore();
    const setItemSpy = vi.spyOn(p22Storage, 'setItem');
    const writeJsonSpy = vi.spyOn(p22Docs, 'writeJson');
    const p22Sockets: WebSocketLike[] = [];
    const p22Store = new MobileStore({
      deviceId: 'mob_r7_p22',
      storage: p22Storage,
      documentStore: p22Docs,
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws: WebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: () => undefined,
          close: () => undefined
        };
        p22Sockets.push(ws);
        return ws;
      }
    });
    p22Store.getRelayClient().connect('https://p22.example', 'tok_p22');
    p22Sockets[0]!.onopen?.({});
    await new Promise((r) => setTimeout(r, 10));
    expect(p22Store.getSnapshot().relayState).toBe('connected');
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(writeJsonSpy).not.toHaveBeenCalled();

    // 4) P2-3: ensureConversationLoaded backfills bound hostWorkspaces[hostId].messagesByAgent[agId] when empty []
    const lazyDocs = new InMemoryMobileDocumentStore();
    const lazyConvId = 'conv_bound_lazy';
    const lazyHostId = 'host_lazy';
    const lazyAgId = 'ag_lazy';
    await lazyDocs.writeJson(conversationMessagesPath(lazyConvId), {
      messages: [
        { id: 'lm1', projectId: 'proj-general', agentId: lazyAgId, runId: 'r1', role: 'user', turn: 1, text: 'Disk host msg', createdAt: 100 }
      ]
    });
    const lazyStore = new MobileStore({
      deviceId: 'mob_r7_p23',
      documentStore: lazyDocs,
      autoReconnectRelay: false
    });
    const seededHostCache = createEmptyHostCache(lazyHostId);
    seededHostCache.messagesByAgent = { [lazyAgId]: [] };
    lazyStore.updateSnapshot({
      hostWorkspaces: { [lazyHostId]: seededHostCache },
      standaloneSessions: [
        ...lazyStore.getSnapshot().standaloneSessions,
        {
          sessionId: lazyConvId,
          title: 'Bound Lazy Host Thread',
          modelId: 'gpt-5',
          reasoningEffort: 'medium',
          boundHostId: lazyHostId,
          boundAgentId: lazyAgId,
          executionMode: 'host-relay',
          messages: [],
          artifacts: [],
          transcriptLoaded: false,
          messageCount: 1,
          createdAt: 100,
          updatedAt: 100
        }
      ]
    }, false);
    await lazyStore.ensureConversationLoaded(lazyConvId);
    expect(lazyStore.getSnapshot().hostWorkspaces[lazyHostId]?.messagesByAgent[lazyAgId]?.map((m) => m.text)).toEqual(['Disk host msg']);
  });

  it('R8 P1-1: hides unverified passphrase from relay/sync/host-lock consumers while unlock is in-flight', async () => {
    const pass = 'VerifiedPass#R8';
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const encItem = await encryptE2eeEnvelope(
      { key: 'themeTint', value: 'paper', updatedAt: 9_000 },
      { passphrase: pass, deviceId: 'desk_r8', kdfSaltBase64: salt, now: 9_000 }
    );
    let pullCount = 0;
    let pullWaiting = false;
    let releasePull!: () => void;
    const sockets: Array<WebSocketLike & { sentFrames: string[]; openServer: () => void; emitMsg: (d: string) => void }> = [];

    const store = new MobileStore({
      deviceId: 'mob_r8_p11',
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const sentFrames: string[] = [];
        const ws: WebSocketLike & { sentFrames: string[]; openServer: () => void; emitMsg: (d: string) => void } = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          sentFrames,
          send: (d) => sentFrames.push(d),
          close: () => undefined,
          openServer: () => ws.onopen?.({}),
          emitMsg: (d) => ws.onmessage?.({ data: d })
        };
        sockets.push(ws);
        return ws;
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 10_000 }), json: async () => ({ serverTimeMs: 10_000 }) };
        }
        if (url.includes('/v1/delta/pull')) {
          pullCount += 1;
          if (pullCount === 1) {
            await new Promise<void>((resolve) => {
              pullWaiting = true;
              releasePull = resolve;
            });
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ serverTimeMs: 10_000, latestSeq: 0, hasMore: false, items: [], events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        throw new Error(`Unexpected R8 P1-1 URL: ${url}`);
      }
    });

    store.setAuthSession(makeAuth('u_r8_p11', 'r8@fugue.test'));
    const unlockP = store.unlockE2eeAndSync(pass);
    while (!pullWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // Mid-unlock (e2eeUnlocked=false): Relay hello MUST report e2eeEnabled:false, flushAndPull & ingestSyncDeltaFrame MUST skip
    sockets[0]!.openServer();
    expect(JSON.parse(sockets[0]!.sentFrames[0]!)).toMatchObject({ type: 'relay.hello', e2eeEnabled: false });
    await store.flushAndPullDeltasBestEffort();
    expect(pullCount).toBe(1);

    await store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 10_000,
      latestSeq: 1,
      sourceDeviceId: 'desk_r8',
      items: [{ seq: 1, itemKind: 'preference', itemKey: 'themeTint', calibratedTsMs: 9_000, deviceId: 'desk_r8', envelope: encItem }]
    });
    expect(store.getSnapshot().themeTint).not.toBe('paper');

    // Host presence with e2eeEnabled:true MUST mark host as 'locked' while unverified
    sockets[0]!.emitMsg(JSON.stringify({
      type: 'relay.presence',
      devices: [{
        deviceId: 'host_r8',
        name: 'Mac R8',
        platform: 'macos',
        isHostNode: true,
        online: true,
        lastSeenAt: 10_000,
        activeRunCount: 0,
        engines: [],
        e2eeEnabled: true
      }]
    }));
    expect(store.getSnapshot().hostE2eeLockedByDeviceId.host_r8).toBe('locked');

    releasePull();
    await unlockP;
    expect(store.getSnapshot().e2eeUnlocked).toBe(true);
    expect(store.getSnapshot().hostE2eeLockedByDeviceId).toEqual({});
    expect(JSON.parse(sockets[0]!.sentFrames[sockets[0]!.sentFrames.length - 1]!)).toMatchObject({
      type: 'relay.hello',
      e2eeEnabled: true
    });
  });

  it('R8 P1-2 + P2: isolates concurrent unlock attempts, keeps outbox on 404 fail, validates Android SHA before cache fallback, & guards calibrateClock', async () => {
    const salt = Buffer.from('0123456789abcdef').toString('base64');
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    let releaseWrongPull!: () => void;
    let wrongPullWaiting = false;
    let pullStep = 0;

    const store = new MobileStore({
      deviceId: 'mob_r8_p12',
      now: () => 50_000,
      storage,
      documentStore: docStore,
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 55_000 }), json: async () => ({ serverTimeMs: 55_000 }) };
        }
        if (url.includes('/v1/delta/pull')) {
          pullStep += 1;
          if (pullStep === 1) {
            await new Promise<void>((resolve) => {
              wrongPullWaiting = true;
              releaseWrongPull = resolve;
            });
            return { ok: false, status: 500, text: async () => 'slow fail', json: async () => ({}) };
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ serverTimeMs: 55_000, latestSeq: 0, hasMore: false, items: [], events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        throw new Error(`Unexpected R8 P1-2 URL: ${url}`);
      }
    });

    store.setAuthSession(makeAuth('u_r8_conc', 'conc@fugue.test'));
    const wrongP = store.unlockE2eeAndSync('WRONG');
    while (!wrongPullWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }

    // Newer unlock('RIGHT') completes while slow unlock('WRONG') is still paused in pull
    const rightRes = await store.unlockE2eeAndSync('RIGHT');
    expect(rightRes.keyFingerprint).toBeTruthy();
    expect(store.getSnapshot().e2eeUnlocked).toBe(true);
    expect(store.e2eePassphrase).toBe('RIGHT');

    // Releasing slow unlock('WRONG') MUST NOT overwrite 'RIGHT', reset e2eeUnlocked, pollute derivedKeyCache, or raise error
    releaseWrongPull();
    const wrongRes = await wrongP;
    expect(wrongRes).toEqual({ keyFingerprint: '', syncedDomains: [] });
    expect(store.getSnapshot().e2eeUnlocked).toBe(true);
    expect(store.e2eePassphrase).toBe('RIGHT');
    expect(store.getSnapshot().lastUiError).toBeUndefined();
    expect(Array.from(store.derivedKeyCache.keys()).every((k) => k.startsWith('RIGHT\0'))).toBe(true);

    // Legacy 404 fallback failure MUST preserve outboxItems & roll back unverified salt/fingerprint
    const legacyFailStore = new MobileStore({
      deviceId: 'mob_r8_404',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 50_000 }), json: async () => ({ serverTimeMs: 50_000 }) };
        }
        if (url.includes('/v1/delta/pull')) {
          return { ok: false, status: 404, text: async () => JSON.stringify({ error: 'Not Found' }), json: async () => ({}) };
        }
        throw new Error(`Unexpected legacy 404 URL: ${url}`);
      }
    });
    legacyFailStore.setAuthSession(makeAuth('u_r8_404', 'l404@fugue.test'));
    legacyFailStore.updateSnapshot({ kdfSaltBase64: salt }, false);
    legacyFailStore.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'compactMode',
      payload: { key: 'compactMode', value: true, updatedAt: 100 }
    });
    vi.spyOn(legacyFailStore, 'syncAllDomains').mockRejectedValue(new Error('Legacy decrypt failed'));
    await expect(legacyFailStore.unlockE2eeAndSync('WRONG_LEGACY')).rejects.toThrow(/Legacy decrypt failed/);
    expect(legacyFailStore.outboxItems.has('preference:compactMode')).toBe(true);
    expect(legacyFailStore.getSnapshot().kdfSaltBase64).toBe(salt);
    expect(legacyFailStore.getSnapshot().keyFingerprint).toBeUndefined();

    // P2-1: Android rejects missing/invalid expectedSha256 even when cacheDirectory is null (never opens browser fallback)
    nativeMockState.setCacheDirectory(null);
    const noCacheBadSha = await downloadAndInstallAndroidApk('https://github.com/r/app.apk');
    expect(noCacheBadSha).toEqual({
      ok: false,
      launchedInstaller: false,
      error: 'Missing or invalid APK SHA-256 checksum metadata'
    });
    expect(nativeMockState.openedUrls).toHaveLength(0);
    const canceledHandle = createApkDownloadCancelHandle();
    await canceledHandle.cancel();
    const canceledBeforeFallback = await downloadAndInstallAndroidApk('https://github.com/r/app.apk', undefined, canceledHandle, {
      expectedSha256: 'a'.repeat(64)
    });
    expect(canceledBeforeFallback).toEqual({ ok: false, launchedInstaller: false, cancelled: true });
    expect(nativeMockState.openedUrls).toHaveLength(0);

    // P2-2: calibrateClockWithServer avoids disk persist and aborts if authEpoch switches mid-/v1/time
    let releaseTime!: () => void;
    let timeWaiting = false;
    const calStorage = new InMemoryMobileStorage();
    const calDocs = new InMemoryMobileDocumentStore();
    const calSetItemSpy = vi.spyOn(calStorage, 'setItem');
    const calStore = new MobileStore({
      deviceId: 'mob_r8_cal',
      now: () => 1_000,
      storage: calStorage,
      documentStore: calDocs,
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          await new Promise<void>((resolve) => {
            timeWaiting = true;
            releaseTime = resolve;
          });
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 21_000 }), json: async () => ({ serverTimeMs: 21_000 }) };
        }
        throw new Error(`Unexpected cal URL: ${url}`);
      }
    });
    const calP = calStore.calibrateClockWithServer();
    while (!timeWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    await calStore.logout();
    const writesBeforeCalResolve = calSetItemSpy.mock.calls.length;
    releaseTime();
    await calP;
    expect(calStore.getSnapshot().clockOffsetMs).toBe(0);
    expect(calSetItemSpy.mock.calls.length).toBe(writesBeforeCalResolve);
  });

  it('R9 P0-1: enforces cryptographic passphrase verification when syncCursorSeq > 0 returns 0 deltas (with local salt/fingerprint and missing-salt 0,1 probe)', async () => {
    const rightPass = 'RIGHT_R9_PASS';
    const wrongPass = 'WRONG_R9_PASS';
    const rightEnv = await encryptE2eeEnvelope(
      { key: 'themeTint', value: 'warm', updatedAt: 1000 },
      { passphrase: rightPass, deviceId: 'desk_r9', now: 1000 }
    );
    const itemSeq1: CloudSyncItemRecord = {
      seq: 1,
      itemKind: 'preference',
      itemKey: 'themeTint',
      calibratedTsMs: 1000,
      deviceId: 'desk_r9',
      envelope: rightEnv
    };

    // Part A: pull decrypts seq=1 and persists syncCursorSeq=1 + verified salt/fingerprint, then push fails transiently ->
    // retrying unlock('WRONG_R9_PASS') sees 0 new deltas & syncCursorSeq=1 -> MUST throw PASSPHRASE_MISMATCH with 0 pushes!
    let pushShouldFail = true;
    let pushCallsA = 0;
    const storeA = new MobileStore({
      deviceId: 'mob_r9_p01_a',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 5_000 }), json: async () => ({ serverTimeMs: 5_000 }) };
        }
        if (url.includes('/v1/delta/pull')) {
          const afterSeq = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
          const items = afterSeq === 0 ? [itemSeq1] : [];
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ serverTimeMs: 5_000, latestSeq: 1, hasMore: false, items, events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        if (url.endsWith('/v1/delta/push')) {
          pushCallsA += 1;
          if (pushShouldFail) {
            return { ok: false, status: 500, text: async () => 'transient push outage', json: async () => ({}) };
          }
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, serverTimeMs: 5_000, latestSeq: 2, itemAcks: [], eventAcks: [] }), json: async () => ({}) };
        }
        throw new Error(`Unexpected R9 P0-1 A URL: ${url}`);
      }
    });

    storeA.setAuthSession(makeAuth('u_r9_p01_a', 'p01a@fugue.test'));
    storeA.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'compactMode',
      payload: { key: 'compactMode', value: true, updatedAt: 2000 }
    });
    await expect(storeA.unlockE2eeAndSync(rightPass)).rejects.toThrow();
    expect(storeA.getSnapshot().syncCursorSeq).toBe(1);
    expect(storeA.getSnapshot().kdfSaltBase64).toBe(rightEnv.kdfSaltBase64);
    expect(storeA.getSnapshot().keyFingerprint).toBe(rightEnv.keyFingerprint);
    expect(storeA.getSnapshot().e2eeUnlocked).toBe(false);
    expect(pushCallsA).toBe(1);

    pushShouldFail = false;
    await expect(storeA.unlockE2eeAndSync(wrongPass)).rejects.toThrow(/PASSPHRASE_MISMATCH/);
    expect(pushCallsA).toBe(1);

    // Part B: dirty state with syncCursorSeq=5 and MISSING local salt/fingerprint -> must pull(0, 1) probe & reject WRONG_R9_PASS with 0 pushes!
    let pushCallsB = 0;
    const probeAfterSeqs: number[] = [];
    const storeB = new MobileStore({
      deviceId: 'mob_r9_p01_b',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 5_000 }), json: async () => ({ serverTimeMs: 5_000 }) };
        }
        if (url.includes('/v1/delta/pull')) {
          const parsedUrl = new URL(url);
          const afterSeq = Number(parsedUrl.searchParams.get('afterSeq') ?? '0');
          probeAfterSeqs.push(afterSeq);
          const items = afterSeq === 0 ? [itemSeq1] : [];
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ serverTimeMs: 5_000, latestSeq: 5, hasMore: false, items, events: [] } satisfies CloudDeltaPullResponse),
            json: async () => ({})
          };
        }
        if (url.endsWith('/v1/delta/push')) {
          pushCallsB += 1;
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, serverTimeMs: 5_000, latestSeq: 6, itemAcks: [], eventAcks: [] }), json: async () => ({}) };
        }
        throw new Error(`Unexpected R9 P0-1 B URL: ${url}`);
      }
    });
    storeB.setAuthSession(makeAuth('u_r9_p01_b', 'p01b@fugue.test'));
    storeB.updateSnapshot({ syncCursorSeq: 5, kdfSaltBase64: undefined, keyFingerprint: undefined }, false);
    storeB.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'compactMode',
      payload: { key: 'compactMode', value: true, updatedAt: 3000 }
    });
    await expect(storeB.unlockE2eeAndSync(wrongPass)).rejects.toThrow(/PASSPHRASE_MISMATCH/);
    expect(probeAfterSeqs).toEqual([5, 0]);
    expect(pushCallsB).toBe(0);
    await storeB.unlockE2eeAndSync(rightPass);
    expect(storeB.getSnapshot().e2eeUnlocked).toBe(true);
    expect(pushCallsB).toBe(1);
  });

  it('R9 P1-1 + P2: keeps store.e2eePassphrase unpolluted from concurrent push/syncDomain during unlock, resets e2eeUnlocked on re-unlock, skips persist in raiseUiError, & aborts stale token task', async () => {
    // Part A & B: candidate passphrase MUST NOT be exposed via store.e2eePassphrase during unlock or re-unlock
    let holdPull1 = true;
    let releasePull1!: () => void;
    let pull1Waiting = false;
    let holdPull2 = false;
    let releasePull2!: () => void;
    let pull2Waiting = false;
    let deltaPushCount = 0;
    let legacyDomainPushCount = 0;

    const store = new MobileStore({
      deviceId: 'mob_r9_p11',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/time')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 10_000 }), json: async () => ({ serverTimeMs: 10_000 }) };
        }
        if (url.includes('/v1/delta/pull')) {
          if (holdPull1) {
            holdPull1 = false;
            await new Promise<void>((resolve) => {
              pull1Waiting = true;
              releasePull1 = resolve;
            });
            return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 10_000, latestSeq: 0, hasMore: false, items: [], events: [] } satisfies CloudDeltaPullResponse), json: async () => ({}) };
          }
          if (holdPull2) {
            holdPull2 = false;
            await new Promise<void>((resolve) => {
              pull2Waiting = true;
              releasePull2 = resolve;
            });
            return { ok: false, status: 500, text: async () => 're-unlock fail', json: async () => ({}) };
          }
          return { ok: true, status: 200, text: async () => JSON.stringify({ serverTimeMs: 10_000, latestSeq: 0, hasMore: false, items: [], events: [] } satisfies CloudDeltaPullResponse), json: async () => ({}) };
        }
        if (url.endsWith('/v1/delta/push')) {
          deltaPushCount += 1;
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, serverTimeMs: 10_000, latestSeq: deltaPushCount, itemAcks: [], eventAcks: [] }), json: async () => ({}) };
        }
        if (url.includes('/v1/sync/')) {
          legacyDomainPushCount += 1;
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, revision: 1 }), json: async () => ({}) };
        }
        throw new Error(`Unexpected R9 P1-1 URL: ${url}`);
      }
    });

    store.setAuthSession(makeAuth('u_r9_p11', 'p11@fugue.test'));
    store.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'compactMode',
      payload: { key: 'compactMode', value: true, updatedAt: 100 }
    });
    const unlockP1 = store.unlockE2eeAndSync('CandidateOnly#R9');
    while (!pull1Waiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(store.e2eePassphrase).toBeUndefined();
    expect(store.getSnapshot().e2eeUnlocked).toBe(false);
    await store.pushOutboxDeltas();
    await store.syncDomain('preferences');
    await expect(store.pullRemoteDeltas()).rejects.toThrow();
    expect(deltaPushCount).toBe(0);
    expect(legacyDomainPushCount).toBe(0);

    releasePull1();
    await unlockP1;
    expect(store.e2eePassphrase).toBe('CandidateOnly#R9');
    expect(store.getSnapshot().e2eeUnlocked).toBe(true);
    expect(deltaPushCount).toBe(1);

    // Let background post-unlock flush complete while holdPull2 is false, then gate re-unlock pull
    await new Promise((r) => setTimeout(r, 10));
    holdPull2 = true;

    // Re-unlock on already-unlocked store immediately flips e2eeUnlocked=false without mutating store.e2eePassphrase to candidate
    const reUnlockP = store.unlockE2eeAndSync('SecondCandidate#R9');
    expect(store.getSnapshot().e2eeUnlocked).toBe(false);
    expect(store.e2eePassphrase).toBe('CandidateOnly#R9');
    while (!pull2Waiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    releasePull2();
    await expect(reUnlockP).rejects.toThrow();
    expect(store.e2eePassphrase).toBeUndefined();
    expect(store.getSnapshot().e2eeUnlocked).toBe(false);

    // Part C (P2-1): raiseUiError sets lastUiError with persist=false
    const uiStorage = new InMemoryMobileStorage();
    const uiDocs = new InMemoryMobileDocumentStore();
    const uiSetSpy = vi.spyOn(uiStorage, 'setItem');
    const uiWriteSpy = vi.spyOn(uiDocs, 'writeJson');
    const uiStore = new MobileStore({ deviceId: 'mob_r9_ui', storage: uiStorage, documentStore: uiDocs, autoReconnectRelay: false });
    uiStore.raiseUiError('ERR_NETWORK');
    expect(uiStore.getSnapshot().lastUiError?.code).toBe('ERR_NETWORK');
    expect(uiSetSpy).not.toHaveBeenCalled();
    expect(uiWriteSpy).not.toHaveBeenCalled();

    // Part D (P2-2): runWithFreshCloudToken throws if authEpoch changes during token refresh before calling task
    let releaseRefresh!: () => void;
    let refreshWaiting = false;
    const tokStore = new MobileStore({
      deviceId: 'mob_r9_tok',
      autoReconnectRelay: false,
      fetchImpl: async (url) => {
        if (url.endsWith('/v1/auth/refresh')) {
          await new Promise<void>((resolve) => {
            refreshWaiting = true;
            releaseRefresh = resolve;
          });
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ...makeAuth('u_r9_tok', 'tok@fugue.test'), accessToken: 'new_tok' }),
            json: async () => ({})
          };
        }
        throw new Error(`Unexpected tok URL: ${url}`);
      }
    });
    tokStore.setAuthSession({ ...makeAuth('u_r9_tok', 'tok@fugue.test'), expiresAt: Date.now() - 10_000 });
    let taskInvoked = false;
    const freshTaskP = runWithFreshCloudToken(tokStore as unknown as MobileStoreInternals, async () => {
      taskInvoked = true;
      return 'done';
    });
    while (!refreshWaiting) {
      await new Promise((r) => setTimeout(r, 2));
    }
    await tokStore.logout();
    releaseRefresh();
    await expect(freshTaskP).rejects.toThrow(/changed/i);
    expect(taskInvoked).toBe(false);
  });
});
