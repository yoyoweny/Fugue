import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  encryptE2eeEnvelope,
  InMemoryMobileDocumentStore,
  InMemoryMobileStorage,
  installMobileE2eeCsprng,
  LEGACY_STORAGE_AUTH_KEY,
  MobileStore,
  POCKET_DIRECT_NODE_ID,
  STORAGE_AUTH_KEY,
  STORAGE_SECRETS_KEY,
  STORAGE_STATE_KEY,
  type CloudAuthSession,
  type CloudRelayFrame,
  type EventEnvelope,
  type MobileFetchLike,
  type MobileFetchResponseLike,
  type WebSocketLike
} from './index';

beforeAll(() => {
  installMobileE2eeCsprng({ getRandomBytes: (len: number) => new Uint8Array(randomBytes(len)) });
});

function makeJson(body: unknown, status = 200): MobileFetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
    async json() { return body; }
  };
}

class MockRelayWs implements WebSocketLike {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  sentFrames: CloudRelayFrame[] = [];
  constructor() { queueMicrotask(() => this.onopen?.({})); }
  send(data: string): void { this.sentFrames.push(JSON.parse(data) as CloudRelayFrame); }
  pushServerFrame(frame: unknown): void { this.onmessage?.({ data: JSON.stringify(frame) }); }
  close(): void { this.readyState = 3; }
}

describe('Phase U5 Round 2 — Security P0s & Data-Flow P1s', () => {
  it('P0-1: never writes LAN host tokens or provider outbox credentials into index/sync-meta.json', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const fetchImpl: MobileFetchLike = async (url) => {
      if (url.endsWith('/rpc')) return makeJson({ ok: true, result: [] });
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const store = new MobileStore({ storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false });
    await store.connectLanHost({ host: '127.0.0.1', port: 4488, token: 'lan-secret-xyz', name: 'Office Mac', deviceId: 'lan_host_1', selectImmediately: false });
    store.setDirectCredential('deepseek', 'sk-deepseek-secret-999');
    await store.persistToStorage();

    const metaObj = await docStore.readJson<{ lanHosts: Array<Record<string, unknown>>; outboxItems: unknown[] }>('index/sync-meta.json');
    const metaRaw = JSON.stringify(metaObj);
    expect(metaRaw).not.toContain('lan-secret-xyz');
    expect(metaRaw).not.toContain('sk-deepseek-secret-999');
    expect(metaObj?.lanHosts[0]?.token).toBeUndefined();
    expect(metaObj?.outboxItems).toEqual([]);

    const secretsRaw = storage.getItem(STORAGE_SECRETS_KEY) as string;
    expect(secretsRaw).toContain('lan-secret-xyz');
    expect(secretsRaw).toContain('pendingProviderOutboxItems');

    // Verify rehydration restores LAN token and pending provider outbox cleanly
    const rebooted = new MobileStore({ storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false });
    await rebooted.hydrateFromStorage();
    expect(rebooted.getSnapshot().lanHosts[0]?.token).toBe('lan-secret-xyz');
    expect(rebooted.getSnapshot().pendingOutboxCount).toBeGreaterThan(0);

    // Verify legacy state blob migration strips LAN token & provider outbox from sync-meta.json
    const migStorage = new InMemoryMobileStorage();
    const migDocs = new InMemoryMobileDocumentStore();
    migStorage.setItem(STORAGE_STATE_KEY, JSON.stringify({
      lanHosts: [{ deviceId: 'lan_mig', name: 'Mig Host', host: '127.0.0.1', port: 4555, protocol: 'http', token: 'mig-tok', online: false, lastSeenAt: 100, activeRunCount: 0, engines: [] }],
      directCredentials: { deepseek: { slotId: 'deepseek', provider: 'openai-compat', dialect: 'deepseek-reasoning', apiKey: 'sk-mig', updatedAt: 100 } },
      outboxItems: [{ itemKind: 'provider', itemKey: 'deepseek', calibratedTsMs: 100, deviceId: 'm1', payload: { apiKey: 'sk-mig' } }]
    }));
    const migStore = new MobileStore({ storage: migStorage, documentStore: migDocs, autoReconnectRelay: false });
    await migStore.hydrateFromStorage();
    const migMeta = JSON.stringify(await migDocs.readJson('index/sync-meta.json'));
    expect(migMeta).not.toContain('mig-tok');
    expect(migMeta).not.toContain('sk-mig');
    expect(migStore.getSnapshot().lanHosts[0]?.token).toBe('mig-tok');
  });

  it('P0-2: revokes refreshToken on logout, wipes auth/legacy keys & docs atomically via persistChain, and clears on A->B switch', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const logoutBodies: unknown[] = [];
    const fetchImpl: MobileFetchLike = async (url, init) => {
      if (url.endsWith('/v1/auth/logout')) {
        logoutBodies.push(JSON.parse(init?.body ?? '{}'));
        return makeJson({ ok: true });
      }
      if (url.endsWith('/v1/time')) return makeJson({ serverTimeMs: 50_000 });
      return makeJson({ ok: true, serverTimeMs: 50_000, latestSeq: 0, items: [], events: [], itemAcks: [], eventAcks: [], hasMore: false });
    };

    const sessA: CloudAuthSession = {
      accessToken: 'tok_A', refreshToken: 'ref_A', expiresAt: Date.now() + 900_000, serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'usr_A', email: 'a@fugue.test', displayName: 'User A', providers: ['email'], createdAt: 1 }
    };
    const sessB: CloudAuthSession = {
      accessToken: 'tok_B', refreshToken: 'ref_B', expiresAt: Date.now() + 900_000, serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'usr_B', email: 'b@fugue.test', displayName: 'User B', providers: ['email'], createdAt: 2 }
    };

    const store = new MobileStore({ deviceId: 'mob_p02', storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false, webSocketFactory: () => new MockRelayWs() });
    storage.setItem(LEGACY_STORAGE_AUTH_KEY, JSON.stringify(sessA));
    store.setAuthSession(sessA);
    store.setDirectCredential('deepseek', 'sk-user-a-secret');
    store.updateGlobalMemory('Account A private secret');
    store.updateStandaloneSession(store.getSnapshot().activeStandaloneSessionId, (s) => ({ ...s, title: 'Secret A Thread' }));
    await store.persistToStorage();

    await store.logout();
    expect(logoutBodies[0]).toEqual({ deviceId: 'mob_p02', refreshToken: 'ref_A' });
    expect(storage.getItem(STORAGE_AUTH_KEY)).toBeNull();
    expect(storage.getItem(LEGACY_STORAGE_AUTH_KEY)).toBeNull();
    expect(storage.getItem(STORAGE_SECRETS_KEY) as string).not.toContain('sk-user-a-secret');
    expect(store.getSnapshot().globalMemory).toBe('');
    expect(store.getSnapshot().directCredentials).toEqual({});
    expect(store.getSnapshot().standaloneSessions[0]?.title).not.toBe('Secret A Thread');

    // Logging in as Account B AFTER Account A logged out still detects A -> B switch and guarantees zero A data
    store.setAuthSession(sessB);
    await store.persistToStorage();
    expect(store.getSnapshot().standaloneSessions).toHaveLength(1);
    expect(store.getSnapshot().directCredentials).toEqual({});

    // Direct A -> B switch without logout also clears Account B data atomically
    store.updateGlobalMemory('Account B temp memory');
    store.setAuthSession(sessA);
    await store.persistToStorage();
    expect(store.getSnapshot().globalMemory).toBe('');
    expect(store.getSnapshot().standaloneSessions[0]?.title).not.toBe('Secret A Thread');
  });

  it('P0-3 + P2-4: blocks E2EE downgrade & hybrid frame injection, and re-sends relay.hello upon unlock', async () => {
    const pass = 'relay-strict-pass';
    const sockets: MockRelayWs[] = [];
    const encryptedErrors: string[] = [];
    const store = new MobileStore({
      deviceId: 'mob_sec_relay',
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws = new MockRelayWs();
        sockets.push(ws);
        return ws;
      },
      fetchImpl: async () => makeJson({ serverTimeMs: 50_000, latestSeq: 0, items: [], events: [], hasMore: false, domain: 'providers', revision: 0, envelope: null })
    });
    store.setAuthSession({
      accessToken: 'tok_r', refreshToken: 'ref_r', expiresAt: Date.now() + 900_000, serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'u_r', email: 'r@fugue.test', displayName: 'R', providers: ['email'], createdAt: 1 }
    });
    await new Promise((r) => setTimeout(r, 5));
    const ws = sockets[sockets.length - 1]!;
    ws.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'host_e2ee', name: 'E2EE Host', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 50_000, activeRunCount: 0, engines: [], e2eeEnabled: true }]
    });

    // Rejects non-project.list RPC before E2EE unlock
    await expect(store.getRelayClient().sendPrompt('host_e2ee', { projectId: 'p', agentId: 'a', prompt: 'hi' })).rejects.toThrow('E2EE_REQUIRED');

    // Unlock E2EE -> P2-4 re-sends relay.hello with e2eeEnabled: true
    const helloCountBefore = ws.sentFrames.filter((f) => f.type === 'relay.hello').length;
    await store.unlockE2eeAndSync(pass);
    const hellos = ws.sentFrames.filter((f) => f.type === 'relay.hello') as Array<Extract<CloudRelayFrame, { type: 'relay.hello' }>>;
    expect(hellos.length).toBeGreaterThan(helloCountBefore);
    expect(hellos[hellos.length - 1]?.e2eeEnabled).toBe(true);

    // Hybrid frame injection: plaintext result ignored when encryptedPayload is present
    const rpcP = store.getRelayClient().listProjects('host_e2ee');
    await new Promise((r) => setTimeout(r, 10));
    const req1 = ws.sentFrames.filter((f) => f.type === 'relay.rpc_request').pop() as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>;
    const realEnc = await encryptE2eeEnvelope({ ok: true, result: [{ projectId: 'real_proj', name: 'Real', workspaceRoot: '/', createdAt: 1 }] }, { passphrase: pass, deviceId: 'host_e2ee' });
    ws.pushServerFrame({ type: 'relay.rpc_response', requestId: req1.requestId, sourceDeviceId: 'host_e2ee', targetDeviceId: 'mob_sec_relay', ok: true, result: [{ projectId: 'forged' }], encryptedPayload: realEnc });
    await expect(rpcP).resolves.toEqual([{ projectId: 'real_proj', name: 'Real', workspaceRoot: '/', createdAt: 1 }]);

    // Plaintext ok:true response to encrypted RPC rejects with E2EE_REQUIRED
    const rpcP2 = store.getRelayClient().listProjects('host_e2ee');
    await new Promise((r) => setTimeout(r, 10));
    const req2 = ws.sentFrames.filter((f) => f.type === 'relay.rpc_request').pop() as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>;
    ws.pushServerFrame({ type: 'relay.rpc_response', requestId: req2.requestId, sourceDeviceId: 'host_e2ee', targetDeviceId: 'mob_sec_relay', ok: true, result: [] });
    await expect(rpcP2).rejects.toThrow('E2EE_REQUIRED');

    // Drops plaintext relay.event once unlocked
    ws.pushServerFrame({
      type: 'relay.event',
      sourceDeviceId: 'host_e2ee',
      envelope: { projectId: 'p', agentId: 'a', runId: 'r', seq: 1, timestamp: 100, payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'FORGED' } } satisfies EventEnvelope
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(store.getSnapshot().hostWorkspaces.host_e2ee?.messagesByAgent.a).toBeUndefined();
    expect(encryptedErrors.length).toBe(0);
  });

  it('P1-1 + P1-2 + P1-3: preserves lazy transcripts, aborts/blocks deleted sessions, restricts legacy fallback to 404/405/501, and handles offline stop & host return', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    let deltaPullStatus = 500;
    let legacyPulledCount = 0;
    let abortRpcCount = 0;

    const fetchImpl: MobileFetchLike = async (url, init) => {
      if (url.includes('/v1/time')) return makeJson({ serverTimeMs: 90_000 });
      if (url.includes('/v1/delta/pull')) {
        if (deltaPullStatus !== 200) return makeJson({ error: 'err' }, deltaPullStatus);
        return makeJson({ serverTimeMs: 90_000, latestSeq: 0, items: [], events: [], hasMore: false });
      }
      if (url.includes('/v1/delta/push')) return makeJson({ ok: true, serverTimeMs: 90_000, latestSeq: 1, itemAcks: [], eventAcks: [] });
      if (url.includes('/v1/sync')) {
        if ((init?.method ?? 'GET') === 'GET') legacyPulledCount += 1;
        return makeJson({ domain: 'providers_and_models', revision: 1, updatedAt: 90_000, ok: true, items: {} });
      }
      if (url.includes('/chat/completions')) {
        const signal = init?.signal;
        const stream = new ReadableStream({
          start(ctrl) {
            signal?.addEventListener('abort', () => {
              ctrl.error(new DOMException('Aborted', 'AbortError'));
            });
          }
        });
        return { ok: true, status: 200, body: stream as never, async text() { return ''; }, async json() { return {}; } };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const sockets: MockRelayWs[] = [];
    const store = new MobileStore({
      storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false,
      webSocketFactory: () => { const ws = new MockRelayWs(); sockets.push(ws); return ws; }
    });
    store.setDirectCredential('deepseek', 'sk-test');
    const s1 = store.createStandaloneSession({ title: 'Lazy Thread', modelId: 'deepseek-reasoner' });
    store.updateStandaloneSession(s1.sessionId, (s) => ({
      ...s,
      messages: [{ id: 'm1', projectId: '__general__', agentId: s1.sessionId, runId: 'r1', role: 'user', turn: 1, text: 'Keep me on disk', createdAt: 100 }]
    }));
    const s2 = store.createStandaloneSession({ title: 'Active Thread', modelId: 'deepseek-reasoner' });
    await store.persistToStorage();

    // Cold reboot with s2 active -> s1 is lazy (transcriptLoaded: false)
    const rebooted = new MobileStore({
      storage, documentStore: docStore, fetchImpl, autoReconnectRelay: false,
      webSocketFactory: () => { const ws = new MockRelayWs(); sockets.push(ws); return ws; }
    });
    await rebooted.hydrateFromStorage();
    const lazyS1 = rebooted.getSnapshot().standaloneSessions.find((s) => s.sessionId === s1.sessionId);
    expect(lazyS1?.transcriptLoaded).toBe(false);
    expect(lazyS1?.messageCount).toBe(1);

    // P1-1: rename unloaded session must NOT wipe disk transcript
    rebooted.renameStandaloneSession(s1.sessionId, 'Renamed Lazy');
    await rebooted.persistToStorage();
    await rebooted.ensureConversationLoaded(s1.sessionId);
    const loadedS1 = rebooted.getSnapshot().standaloneSessions.find((s) => s.sessionId === s1.sessionId);
    expect(loadedS1?.title).toBe('Renamed Lazy');
    expect(loadedS1?.messages.map((m) => m.text)).toEqual(['Keep me on disk']);

    // P1-1: transient 500 must NOT fallback to legacy syncAllDomains; 404 DOES
    rebooted.setAuthSession({ accessToken: 't', refreshToken: 'r', expiresAt: Date.now() + 900_000, serverUrl: 'https://cloud.fugue.test', user: { userId: 'u', email: 'u@f.t', displayName: 'U', providers: ['email'], createdAt: 1 } });
    (rebooted as unknown as { e2eePassphrase: string }).e2eePassphrase = 'p';
    deltaPullStatus = 500;
    await rebooted.flushAndPullDeltasBestEffort();
    expect(legacyPulledCount).toBe(0);
    deltaPullStatus = 404;
    await rebooted.flushAndPullDeltasBestEffort();
    expect(legacyPulledCount).toBe(1);

    // P1-2: deleting active streaming Pocket Direct session aborts it cleanly
    const activeStreamPromise = rebooted.sendPrompt('Long streaming task').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 15));
    expect(rebooted.getSnapshot().activeDirectStreaming).toBe(true);
    rebooted.deleteStandaloneSession(s2.sessionId);
    await activeStreamPromise;
    expect(rebooted.getSnapshot().activeDirectStreaming).toBe(false);
    expect(rebooted.getSnapshot().standaloneSessions.some((s) => s.sessionId === s2.sessionId)).toBe(false);

    // P1-3: offline bound host stopActiveRun aborts Pocket Direct without sending session.abort RPC,
    // and host presence online clears executionMode: 'pocket-direct' -> 'host-relay'
    const sBind = rebooted.createStandaloneSession({ title: 'Bound Host Thread', modelId: 'deepseek-reasoner' });
    rebooted.updateStandaloneSession(sBind.sessionId, (s) => ({
      ...s, boundHostId: 'host_mac', boundProjectId: '__general__', boundAgentId: sBind.sessionId, executionMode: 'pocket-direct'
    }));
    rebooted.updateSnapshot({
      selectedNodeId: 'host_mac',
      hostDevices: [{ deviceId: 'host_mac', name: 'Mac', platform: 'macos', isHostNode: true, online: false, lastSeenAt: 100, activeRunCount: 0, engines: [] }],
      hostWorkspaces: {
        host_mac: {
          deviceId: 'host_mac', selectedProjectId: '__general__', selectedAgentId: sBind.sessionId,
          projects: [{ projectId: '__general__', name: 'General', workspaceRoot: '', createdAt: 1 }],
          agentsByProject: { __general__: [{ agentId: sBind.sessionId, projectId: '__general__', displayName: 'Bound Host Thread', engineType: 'native', modelId: 'deepseek-reasoner', isolationMode: 'shared_tree', lifecycleState: 'WAITING', createdAt: 1 }] },
          messagesByAgent: {}, pendingApprovalsByAgent: {}, pendingChoicesByAgent: {}, activePlanByAgent: {}, activeSwarmByAgent: {}, diffsByAgent: {}, artifactsByAgent: {}
        }
      }
    });
    const stream2 = rebooted.sendPrompt('Offline fallback turn').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 15));
    rebooted.stopActiveRun();
    await stream2;
    const latestWs = sockets[sockets.length - 1]!;
    abortRpcCount = latestWs.sentFrames.filter((f) => f.type === 'relay.rpc_request' && f.method === 'session.abort').length;
    expect(abortRpcCount).toBe(0);

    // Host comes back online via presence -> clears stale pocket-direct executionMode
    latestWs.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'host_mac', name: 'Mac', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 200, activeRunCount: 0, engines: [] }]
    });
    const recovered = rebooted.getSnapshot().standaloneSessions.find((s) => s.sessionId === sBind.sessionId);
    expect(recovered?.executionMode).toBe('host-relay');
    // Selecting a bound session while host is online reconnects back to host node instead of Pocket Direct
    rebooted.updateSnapshot({ selectedNodeId: POCKET_DIRECT_NODE_ID });
    rebooted.selectStandaloneSession(sBind.sessionId);
    expect(rebooted.getSnapshot().selectedNodeId).toBe('host_mac');
  });
});
