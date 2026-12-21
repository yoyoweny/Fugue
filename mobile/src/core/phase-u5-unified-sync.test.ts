import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  decryptE2eeEnvelope,
  encryptE2eeEnvelope,
  InMemoryMobileDocumentStore,
  InMemoryMobileStorage,
  installMobileE2eeCsprng,
  MobileStore,
  STORAGE_SECRETS_KEY,
  STORAGE_STATE_KEY,
  type CloudAuthSession,
  type CloudDeltaPullResponse,
  type CloudDeltaPushRequest,
  type CloudDeltaPushResponse,
  type CloudSyncEventRecord,
  type CloudSyncItemRecord,
  type MobileFetchLike,
  type MobileFetchResponseLike,
  type WebSocketLike
} from './index';

beforeAll(() => {
  installMobileE2eeCsprng({ getRandomBytes: (len: number) => new Uint8Array(randomBytes(len)) });
});

class MockRelayWs implements WebSocketLike {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  sentFrames: unknown[] = [];
  pushServerFrame(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  send(data: string): void {
    this.sentFrames.push(JSON.parse(data));
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: '' });
  }
}

function makeSseResponse(chunks: string[]): MobileFetchResponseLike {
  const enc = new TextEncoder();
  let i = 0;
  return {
    ok: true,
    status: 200,
    body: new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (i < chunks.length) {
          ctrl.enqueue(enc.encode(chunks[i]!));
          i += 1;
        } else {
          ctrl.close();
        }
      }
    }),
    async text() {
      return chunks.join('');
    },
    async json() {
      return {};
    }
  };
}

function makeJsonResponse(data: unknown, status = 200): MobileFetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return data;
    },
    async text() {
      return JSON.stringify(data);
    }
  };
}

function makeAuthSession(userId = 'usr_u5', email = 'u5@fugue.app'): CloudAuthSession {
  return {
    accessToken: `tok_${userId}`,
    refreshToken: `ref_${userId}`,
    expiresAt: Date.now() + 3_600_000,
    serverUrl: 'https://fugue-cloud.ravokitor.com',
    user: { userId, email, displayName: 'U5 Tester', providers: ['email'], createdAt: 1_765_000_000_000 }
  };
}

describe('Phase U5 — FS Storage Migration, S1/S2 Cloud Sync & Unified Thread Offline Fallback', () => {
  it('migrates legacy SecureStore blob to FileSystem, keeps SecureStore < 2 KiB, and lazy-loads inactive threads', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const longText = 'detailed-turn-output-'.repeat(160);
    storage.setItem(
      STORAGE_STATE_KEY,
      JSON.stringify({
        directCredentials: {
          deepseek: { slotId: 'deepseek', provider: 'deepseek', dialect: 'deepseek-reasoning', apiKey: 'sk-ds-test', updatedAt: 100 }
        },
        activeStandaloneSessionId: 'conv_active',
        standaloneSessions: [
          {
            sessionId: 'conv_active',
            title: 'Active Thread',
            modelId: 'deepseek-reasoner',
            reasoningEffort: 'medium',
            messages: [{ id: 'm1', projectId: 'proj-general', agentId: 'conv_active', runId: 'r1', role: 'user', turn: 1, text: longText, createdAt: 1000 }],
            artifacts: [],
            createdAt: 1000,
            updatedAt: 2000
          },
          {
            sessionId: 'conv_lazy',
            title: 'Lazy Thread',
            modelId: 'deepseek-reasoner',
            reasoningEffort: 'medium',
            messages: [{ id: 'm2', projectId: 'proj-general', agentId: 'conv_lazy', runId: 'r2', role: 'assistant', turn: 1, text: longText, createdAt: 1500 }],
            artifacts: [],
            createdAt: 1500,
            updatedAt: 1600
          }
        ]
      })
    );

    const store1 = new MobileStore({ storage, documentStore: docStore, autoReconnectRelay: false });
    await store1.hydrateFromStorage();

    expect(storage.getItem(STORAGE_STATE_KEY)).toBeNull();
    const secretsRaw = storage.getItem(STORAGE_SECRETS_KEY);
    expect(secretsRaw).toBeTruthy();
    expect(Buffer.byteLength(secretsRaw!, 'utf8')).toBeLessThan(2048);

    const store2 = new MobileStore({ storage, documentStore: docStore, autoReconnectRelay: false });
    await store2.hydrateFromStorage();
    const snap2 = store2.getSnapshot();
    const active = snap2.standaloneSessions.find((s) => s.sessionId === 'conv_active');
    const lazy = snap2.standaloneSessions.find((s) => s.sessionId === 'conv_lazy');
    expect(active?.transcriptLoaded).toBe(true);
    expect(active?.messages.length).toBe(1);
    expect(lazy?.transcriptLoaded).toBe(false);
    expect(lazy?.messages.length).toBe(0);

    store2.selectStandaloneSession('conv_lazy');
    await store2.ensureConversationLoaded('conv_lazy');
    const lazyLoaded = store2.getSnapshot().standaloneSessions.find((s) => s.sessionId === 'conv_lazy');
    expect(lazyLoaded?.transcriptLoaded).toBe(true);
    expect(lazyLoaded?.messages[0]?.text).toBe(longText);
  });

  it('enforces S1 whole-card sync (skipping legacy sectioned card:<id>:<section> cleanly) & S2 permanent deletion across restart + logout reset', async () => {
    const pass = 'u5-passphrase-1234';
    const itemsStore: CloudSyncItemRecord[] = [];
    const eventsStore: CloudSyncEventRecord[] = [];
    let serverSeq = 0;

    const validCard = {
      compactionGeneration: 2,
      slot1_goalAndHardConstraintsRef: ['Ship Phase U5'],
      slot2_architecturalConsensus: ['Whole card only'],
      slot3_modifiedFilesLedger: [],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: [],
      slot6_currentActiveFocus: 'Syncing whole state card',
      slot7_pendingNextSteps: [],
      coveredThroughTurn: 4,
      topicCue: 'Phase U5'
    };

    const envWholeCard = await encryptE2eeEnvelope({ conversationId: 'conv_s1', card: validCard }, { passphrase: pass, deviceId: 'mac_host' });
    const envLegacySection = await encryptE2eeEnvelope({ goal: 'stale-sectioned' }, { passphrase: pass, deviceId: 'mac_host' });
    const envMeta = await encryptE2eeEnvelope(
      { conversationId: 'conv_s1', title: 'S1 Thread', modelId: 'deepseek-reasoner', createdAtMs: 1000, updatedAtMs: 2000 },
      { passphrase: pass, deviceId: 'mac_host' }
    );
    serverSeq = 3;
    itemsStore.push(
      { itemKind: 'conversation_meta', itemKey: 'conv_s1', calibratedTsMs: 2000, deviceId: 'mac_host', envelope: envMeta, seq: 1 },
      { itemKind: 'conversation_state', itemKey: 'card:conv_s1:goal', calibratedTsMs: 2100, deviceId: 'mac_host', envelope: envLegacySection, seq: 2 },
      { itemKind: 'conversation_state', itemKey: 'card:conv_s1', calibratedTsMs: 2200, deviceId: 'mac_host', envelope: envWholeCard, seq: 3 }
    );

    const fetchImpl: MobileFetchLike = async (url, init) => {
      if (url.includes('/v1/time') || url.includes('/time')) return makeJsonResponse({ serverTimeMs: 10_000 });
      if (url.includes('/v1/delta/pull')) {
        const u = new URL(url);
        const since = Number(u.searchParams.get('afterSeq') ?? '0');
        return makeJsonResponse({
          serverTimeMs: 10_000,
          latestSeq: serverSeq,
          hasMore: false,
          items: itemsStore.filter((i) => i.seq > since),
          events: eventsStore.filter((e) => e.seq > since)
        } satisfies CloudDeltaPullResponse);
      }
      if (url.includes('/v1/delta/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as CloudDeltaPushRequest;
        expect(body.deviceId).toBeTruthy();
        serverSeq += 1;
        return makeJsonResponse({ ok: true, serverTimeMs: 10_000, latestSeq: serverSeq, itemAcks: [], eventAcks: [] } satisfies CloudDeltaPushResponse);
      }
      if (url.includes('/logout')) return makeJsonResponse({ ok: true });
      return makeJsonResponse({});
    };

    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const store = new MobileStore({ storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false, webSocketFactory: () => new MockRelayWs() });
    store.setAuthSession(makeAuthSession('usr_s1'));
    await store.unlockE2eeAndSync(pass);

    const snap = store.getSnapshot();
    expect(snap.syncCursorSeq).toBe(3);
    expect(snap.itemTimestamps['conversation_state:card:conv_s1:goal']).toBeUndefined();
    const s1 = snap.standaloneSessions.find((s) => s.sessionId === 'conv_s1');
    expect(s1?.stateCard?.compactionGeneration).toBe(2);

    // S2 Permanent delete persists across restart & rejects late resurrection
    store.deleteStandaloneSession('conv_s1');
    await store.persistToStorage();
    expect(store.getSnapshot().deletedConversationIds).toContain('conv_s1');

    const storeRebooted = new MobileStore({ storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false, webSocketFactory: () => new MockRelayWs() });
    await storeRebooted.hydrateFromStorage();
    expect(storeRebooted.getSnapshot().deletedConversationIds).toContain('conv_s1');
    expect(storeRebooted.getSnapshot().standaloneSessions.some((s) => s.sessionId === 'conv_s1')).toBe(false);

    serverSeq = 5;
    const lateMsgEnv = await encryptE2eeEnvelope(
      { messageId: 'late_m1', conversationId: 'conv_s1', role: 'user', text: 'zombie turn', calibratedTsMs: 9999, sourceDeviceId: 'other' },
      { passphrase: pass, deviceId: 'other' }
    );
    eventsStore.push({ eventId: 'late_m1', conversationId: 'conv_s1', eventType: 'message.user', calibratedTsMs: 9999, deviceId: 'other', envelope: lateMsgEnv, seq: 5 });
    await storeRebooted.pullRemoteDeltas();
    expect(storeRebooted.getSnapshot().standaloneSessions.some((s) => s.sessionId === 'conv_s1')).toBe(false);

    await storeRebooted.logout();
    expect(storeRebooted.getSnapshot().deletedConversationIds).toEqual([]);
  });

  it('syncs shareCrossEngineMemory via preference:general without clobbering Desktop fields and never fast-forwards cursor on push', async () => {
    const pass = 'pref-pass-123';
    const itemsStore: CloudSyncItemRecord[] = [];
    const eventsStore: CloudSyncEventRecord[] = [];
    const pushedItems: CloudSyncItemRecord[] = [];
    let serverSeq = 1;

    const deskPrefEnv = await encryptE2eeEnvelope(
      { generalPreferences: { customInstructions: 'Use TypeScript strict mode', defaultExpandThinking: true, desktopNotifications: true, shareCrossEngineMemory: false } },
      { passphrase: pass, deviceId: 'mac_host' }
    );
    itemsStore.push({ itemKind: 'preference', itemKey: 'general', calibratedTsMs: 5000, deviceId: 'mac_host', envelope: deskPrefEnv, seq: 1 });

    const fetchImpl: MobileFetchLike = async (url, init) => {
      if (url.includes('/time')) return makeJsonResponse({ serverTimeMs: 20_000 });
      if (url.includes('/v1/delta/pull')) {
        const since = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
        return makeJsonResponse({
          serverTimeMs: 20_000,
          latestSeq: serverSeq,
          hasMore: false,
          items: itemsStore.filter((i) => i.seq > since),
          events: eventsStore.filter((e) => e.seq > since)
        } satisfies CloudDeltaPullResponse);
      }
      if (url.includes('/v1/delta/push')) {
        const req = JSON.parse(String(init?.body ?? '{}')) as CloudDeltaPushRequest;
        serverSeq = 50; // Simulate concurrent remote server seq higher than pulled seq
        for (const item of req.items ?? []) {
          pushedItems.push({ ...item, seq: serverSeq });
        }
        return makeJsonResponse({ ok: true, serverTimeMs: 20_000, latestSeq: serverSeq, itemAcks: [], eventAcks: [] } satisfies CloudDeltaPushResponse);
      }
      return makeJsonResponse({});
    };

    const store = new MobileStore({ fetchImpl, autoReconnectRelay: false, webSocketFactory: () => new MockRelayWs(), now: () => 25_000 });
    store.setAuthSession(makeAuthSession('usr_pref'));
    await store.unlockE2eeAndSync(pass);

    expect(store.getSnapshot().shareCrossEngineMemory).toBe(false);
    expect(store.getSnapshot().syncedGeneralPreferences.customInstructions).toBe('Use TypeScript strict mode');

    // Concurrent remote event at seq 49 on server MUST NOT be skipped after mobile push returns latestSeq = 50
    const concurrentEnv = await encryptE2eeEnvelope(
      { messageId: 'm_concurrent_49', conversationId: 'conv_concurrent', role: 'user', text: 'From desktop concurrently', calibratedTsMs: 24_000, sourceDeviceId: 'mac_host' },
      { passphrase: pass, deviceId: 'mac_host' }
    );
    eventsStore.push({ eventId: 'm_concurrent_49', conversationId: 'conv_concurrent', eventType: 'message.user', calibratedTsMs: 24_000, deviceId: 'mac_host', envelope: concurrentEnv, seq: 49 });

    store.setPreferences({ shareCrossEngineMemory: true });
    await store.pushOutboxDeltas();

    expect(store.getSnapshot().syncCursorSeq).toBe(1);
    const generalPush = pushedItems.find((i) => i.itemKind === 'preference' && i.itemKey === 'general');
    expect(generalPush).toBeDefined();
    const decryptedPref = await decryptE2eeEnvelope<{ generalPreferences: Record<string, unknown> }>(generalPush!.envelope, pass);
    expect(decryptedPref.generalPreferences.shareCrossEngineMemory).toBe(true);
    expect(decryptedPref.generalPreferences.customInstructions).toBe('Use TypeScript strict mode');

    await store.pullRemoteDeltas();
    expect(store.getSnapshot().syncCursorSeq).toBe(50);
    expect(store.getSnapshot().standaloneSessions.some((s) => s.sessionId === 'conv_concurrent')).toBe(true);
  });

  it('continues T1-10 -> offline Pocket Direct T11-13 with handoff projection -> decrypts >24 events -> converges to T14 on reopen', async () => {
    const pass = 'loop-pass-999';
    const ws = new MockRelayWs();
    const capturedLlmInstructions: string[] = [];
    const cloudEvents: CloudSyncEventRecord[] = [];
    const cloudItems: CloudSyncItemRecord[] = [];
    let seq = 0;

    // Seed 24 historic events for chunked yielded decryption test + 2 turns on unified host thread `conv_u5_main`
    for (let i = 1; i <= 24; i += 1) {
      const env = await encryptE2eeEnvelope(
        { messageId: `hist_${i}`, conversationId: 'conv_bulk_history', role: i % 2 === 1 ? 'user' : 'assistant', text: `History line ${i}`, calibratedTsMs: 1000 + i, sourceDeviceId: 'mac_host' },
        { passphrase: pass, deviceId: 'mac_host' }
      );
      seq += 1;
      cloudEvents.push({ eventId: `hist_${i}`, conversationId: 'conv_bulk_history', eventType: i % 2 === 1 ? 'message.user' : 'message.assistant_result', calibratedTsMs: 1000 + i, deviceId: 'mac_host', envelope: env, seq });
    }

    const fetchImpl: MobileFetchLike = async (url, init) => {
      if (url.includes('/time')) return makeJsonResponse({ serverTimeMs: 30_000 });
      if (url.includes('/v1/delta/pull')) {
        const since = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
        return makeJsonResponse({
          serverTimeMs: 30_000,
          latestSeq: seq,
          hasMore: false,
          items: cloudItems.filter((i) => i.seq > since),
          events: cloudEvents.filter((e) => e.seq > since)
        } satisfies CloudDeltaPullResponse);
      }
      if (url.includes('/v1/delta/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as CloudDeltaPushRequest;
        for (const item of body.items ?? []) {
          seq += 1;
          cloudItems.push({ ...item, seq });
        }
        for (const ev of body.events ?? []) {
          seq += 1;
          cloudEvents.push({ ...ev, seq });
        }
        return makeJsonResponse({ ok: true, serverTimeMs: 30_000, latestSeq: seq, itemAcks: [], eventAcks: [] } satisfies CloudDeltaPushResponse);
      }
      if (url.includes('deepseek.com')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
        capturedLlmInstructions.push(parsed.messages?.[0]?.content ?? '');
        return makeSseResponse(['data: {"choices":[{"delta":{"content":"Pocket T11 reply."}}]}\n\n', 'data: [DONE]\n\n']);
      }
      return makeJsonResponse({});
    };

    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const store = new MobileStore({ storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false, webSocketFactory: () => ws, now: () => 30_000 });
    store.setAuthSession(makeAuthSession('usr_loop'));
    store.setDirectCredential('deepseek', 'sk-ds-live');
    await store.unlockE2eeAndSync(pass);

    expect(store.getSnapshot().standaloneSessions.find((s) => s.sessionId === 'conv_bulk_history')?.messages.length).toBe(24);

    // Seed online host `mac_host` with active ACP Codex agent `conv_u5_main` & T1-10 messages
    ws.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'mac_host', name: 'MacBook Pro', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 30_000, activeRunCount: 0, engines: [{ engineType: 'acp:codex', displayName: 'Codex', modelId: 'gpt-5.3-codex', available: true }] }]
    });
    store.updateSnapshot({
      selectedNodeId: 'mac_host',
      hostWorkspaces: {
        mac_host: {
          deviceId: 'mac_host',
          selectedProjectId: 'proj-general',
          selectedAgentId: 'conv_u5_main',
          projects: [{ projectId: 'proj-general', name: 'General', workspaceRoot: '', createdAt: 1000 }],
          agentsByProject: {
            'proj-general': [{ agentId: 'conv_u5_main', projectId: 'proj-general', displayName: 'Unified Auth Fix', engineType: 'acp:codex', modelId: 'gpt-5.3-codex', isolationMode: 'shared_tree', lifecycleState: 'WAITING', createdAt: 1000 }]
          },
          messagesByAgent: {
            conv_u5_main: [
              { id: 't1', projectId: 'proj-general', agentId: 'conv_u5_main', runId: 'r1', role: 'user', turn: 1, text: 'Inspect auth token bug', originEngineType: 'acp:codex', createdAt: 2000 },
              { id: 't2', projectId: 'proj-general', agentId: 'conv_u5_main', runId: 'r1', role: 'assistant', turn: 2, text: 'Root cause in refresh handler', originEngineType: 'acp:codex', modelId: 'gpt-5.3-codex', createdAt: 2500 }
            ]
          },
          pendingApprovalsByAgent: {},
          pendingChoicesByAgent: {},
          activePlanByAgent: {},
          activeSwarmByAgent: {},
          diffsByAgent: {},
          artifactsByAgent: {}
        }
      }
    });

    // Mac goes offline -> send T11 on mobile WITHOUT switching conversationId
    ws.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'mac_host', name: 'MacBook Pro', platform: 'macos', isHostNode: true, online: false, lastSeenAt: 31_000, activeRunCount: 0, engines: [] }]
    });
    const sendRes = await store.sendPrompt('Continue fixing refresh edge case on mobile');
    expect(sendRes.mode).toBe('pocket-direct');
    expect(capturedLlmInstructions[0]).toContain('conversation_handoff_context');

    await store.pushOutboxDeltas();
    const convAfterPocket = store.getSnapshot().standaloneSessions.find((s) => s.sessionId === 'conv_u5_main');
    expect(convAfterPocket?.messages.some((m) => m.text === 'Pocket T11 reply.' && m.originEngineType === 'direct')).toBe(true);
    expect(convAfterPocket?.stateCard).toBeDefined();
    expect(cloudItems.some((i) => i.itemKind === 'conversation_state' && i.itemKey === 'card:conv_u5_main')).toBe(true);

    // Desktop comes back online, merges, and appends Turn 14
    const t14Env = await encryptE2eeEnvelope(
      { messageId: 't14_desktop', conversationId: 'conv_u5_main', role: 'assistant', text: 'Verified fix on Mac Turn 14', originEngineType: 'acp:codex', originModelId: 'gpt-5.3-codex', calibratedTsMs: 40_000, sourceDeviceId: 'mac_host' },
      { passphrase: pass, deviceId: 'mac_host' }
    );
    seq += 1;
    cloudEvents.push({ eventId: 't14_desktop', conversationId: 'conv_u5_main', eventType: 'message.assistant_result', calibratedTsMs: 40_000, deviceId: 'mac_host', envelope: t14Env, seq });

    await store.persistToStorage();

    // Force-stop kill & cold restart -> restores unlocked E2EE & converges to Turn 14 cleanly without regressing T11!
    const coldRestartStore = new MobileStore({ storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false, webSocketFactory: () => new MockRelayWs(), now: () => 41_000 });
    await coldRestartStore.hydrateFromStorage();
    await new Promise<void>((resolve, reject) => {
      const check = () =>
        coldRestartStore
          .getSnapshot()
          .standaloneSessions.find((s) => s.sessionId === 'conv_u5_main')
          ?.messages.some((m) => m.text === 'Verified fix on Mac Turn 14');
      if (check()) {
        resolve();
        return;
      }
      let unsub = () => {};
      const timer = setTimeout(() => {
        unsub();
        reject(new Error('Timed out waiting for cold-restart convergence to Turn 14'));
      }, 3000);
      unsub = coldRestartStore.subscribe(() => {
        if (check()) {
          clearTimeout(timer);
          unsub();
          resolve();
        }
      });
    });

    const converged = coldRestartStore.getSnapshot().standaloneSessions.find((s) => s.sessionId === 'conv_u5_main');
    expect(converged?.messages.some((m) => m.text === 'Pocket T11 reply.')).toBe(true);
    expect(converged?.messages.some((m) => m.text === 'Verified fix on Mac Turn 14')).toBe(true);
  });

  it('defaults to encrypted relay.rpc_request (method: e2ee.encrypted) using cached KDF salt once E2EE is unlocked', async () => {
    const pass = 'relay-rpc-e2ee-pass';
    const sockets: MockRelayWs[] = [];
    const store = new MobileStore({
      deviceId: 'mob_relay_enc',
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws = new MockRelayWs();
        sockets.push(ws);
        return ws;
      },
      fetchImpl: async (url) => {
        if (url.includes('/v1/sync')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ domain: 'providers', revision: 0, updatedAt: 1000, envelope: null }); }, async json() { return { domain: 'providers', revision: 0, updatedAt: 1000, envelope: null }; } } as MobileFetchResponseLike;
        }
        return { ok: true, status: 200, async text() { return JSON.stringify({ serverTimeMs: 50_000, latestSeq: 0, items: [], events: [], hasMore: false, nextAfterSeq: 0 }); }, async json() { return { serverTimeMs: 50_000, latestSeq: 0, items: [], events: [], hasMore: false, nextAfterSeq: 0 }; } } as MobileFetchResponseLike;
      }
    });
    store.setAuthSession({
      accessToken: 'tok_rel',
      refreshToken: 'ref_rel',
      expiresAt: Date.now() + 3_600_000,
      serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'u_rel', email: 'rel@fugue.test', displayName: 'Rel', providers: ['email'], createdAt: 1 }
    });
    await store.unlockE2eeAndSync(pass);
    const ws = sockets[sockets.length - 1]!;
    const rpcPromise = store.listHostAcpAgents('host_1');
    await new Promise((r) => setTimeout(r, 25));
    const req = ws.sentFrames.find((f) => typeof f === 'object' && f !== null && (f as { type?: string }).type === 'relay.rpc_request') as {
      requestId: string;
      method: string;
      encryptedPayload?: { kdfSaltBase64: string };
    };
    expect(req.method).toBe('e2ee.encrypted');
    expect(req.encryptedPayload?.kdfSaltBase64).toBe(store.getSnapshot().kdfSaltBase64);
    const decReq = await decryptE2eeEnvelope<{ method: string }>(req.encryptedPayload as never, pass);
    expect(decReq.method).toBe('acp.listAgents');
    const encResp = await encryptE2eeEnvelope({ ok: true, result: { agents: [] } }, { passphrase: pass, deviceId: 'host_1' });
    ws.pushServerFrame({ type: 'relay.rpc_response', requestId: req.requestId, sourceDeviceId: 'host_1', targetDeviceId: 'mob_relay_enc', ok: true, e2eeEnabled: true, encryptedPayload: encResp });
    await expect(rpcPromise).resolves.toEqual([]);
  });

  it('uses single-flight token refresh on concurrent 401s, rotates tokens, updates relay, and flushes outbox', async () => {
    const pass = 'refresh-pass-1';
    const wsUrls: string[] = [];
    let refreshCount = 0;
    const pushedEventIds: string[] = [];

    const makeJsonRes = (status: number, body: unknown): MobileFetchResponseLike => ({
      ok: status >= 200 && status < 300,
      status,
      async text() { return JSON.stringify(body); },
      async json() { return body; }
    });

    const store = new MobileStore({
      deviceId: 'mob_refresh',
      autoReconnectRelay: false,
      webSocketFactory: (url) => {
        wsUrls.push(url);
        return new MockRelayWs();
      },
      fetchImpl: async (url, init) => {
        if (url.endsWith('/v1/time')) return makeJsonRes(200, { serverTimeMs: 100_000 });
        if (url.endsWith('/v1/auth/refresh')) {
          refreshCount += 1;
          const body = JSON.parse(init?.body ?? '{}') as { refreshToken?: string };
          if (body.refreshToken !== 'ref_1' || refreshCount > 1) {
            return makeJsonRes(401, { error: 'refresh_token_reused' });
          }
          await new Promise((r) => setTimeout(r, 15));
          return makeJsonRes(200, {
            accessToken: 'tok_fresh',
            refreshToken: 'ref_2',
            expiresAt: Date.now() + 900_000,
            serverUrl: 'https://cloud.fugue.test',
            user: { userId: 'u_ref', email: 'ref@fugue.test', displayName: 'Ref', providers: ['email'], createdAt: 1 }
          });
        }
        const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
        if (authHeader === 'Bearer tok_expired') {
          return makeJsonRes(401, { error: 'invalid_token' });
        }
        if (url.includes('/v1/delta/pull')) {
          return makeJsonRes(200, { serverTimeMs: 100_000, latestSeq: 5, items: [], events: [], hasMore: false } satisfies CloudDeltaPullResponse);
        }
        if (url.endsWith('/v1/delta/push')) {
          const req = JSON.parse(init?.body ?? '{}') as CloudDeltaPushRequest;
          for (const ev of req.events ?? []) pushedEventIds.push(ev.eventId);
          return makeJsonRes(200, {
            ok: true,
            serverTimeMs: 100_001,
            latestSeq: 6,
            itemAcks: [],
            eventAcks: (req.events ?? []).map((e) => ({ eventId: e.eventId, accepted: true, deduplicated: false, seq: 6 }))
          } satisfies CloudDeltaPushResponse);
        }
        if (url.endsWith('/v1/devices')) {
          return makeJsonRes(200, { devices: [] });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }
    });

    store.setAuthSession({
      accessToken: 'tok_init',
      refreshToken: 'ref_init',
      expiresAt: Date.now() + 900_000,
      serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'u_ref', email: 'ref@fugue.test', displayName: 'Ref', providers: ['email'], createdAt: 1 }
    });
    await store.unlockE2eeAndSync(pass);

    store.setAuthSession({
      accessToken: 'tok_expired',
      refreshToken: 'ref_1',
      expiresAt: Date.now() + 900_000,
      serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'u_ref', email: 'ref@fugue.test', displayName: 'Ref', providers: ['email'], createdAt: 1 }
    });

    store.enqueueConversationEvent({
      eventId: 'ev_sync_1',
      conversationId: 'conv_1',
      eventType: 'message.user',
      payload: { messageId: 'ev_sync_1', conversationId: 'conv_1', role: 'user', text: 'Offline turn', calibratedTsMs: 100_000 }
    });

    await Promise.all([
      store.pullRemoteDeltas(),
      store.pushOutboxDeltas(),
      store.refreshAccountDevices()
    ]);

    expect(refreshCount).toBe(1);
    expect(pushedEventIds).toEqual(['ev_sync_1']);
    expect(store.getSnapshot().pendingOutboxCount).toBe(0);
    expect(store.getSnapshot().authSession?.accessToken).toBe('tok_fresh');
    expect(store.getSnapshot().authSession?.refreshToken).toBe('ref_2');

    // Reconnecting relay should now use the rotated accessToken
    store.getRelayClient().connect('https://cloud.fugue.test', store.getSnapshot().authSession?.accessToken);
    expect(wsUrls[wsUrls.length - 1]).toContain('tok_fresh');
  });
});
