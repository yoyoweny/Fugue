import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { mirrorHostAgentToUnifiedThread } from '../store/host-thread-bridge';
import { BUILTIN_DIRECT_MODELS } from './direct';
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

    const waitNextRpcRequest = async (prevCount: number) => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const frames = ws.sentFrames.filter((f) => f.type === 'relay.rpc_request');
        if (frames.length > prevCount) {
          return frames[frames.length - 1] as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>;
        }
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error('Timed out waiting for relay.rpc_request frame');
    };

    // Hybrid frame injection: plaintext result ignored when encryptedPayload is present
    const countBeforeReq1 = ws.sentFrames.filter((f) => f.type === 'relay.rpc_request').length;
    const rpcP = store.getRelayClient().listProjects('host_e2ee');
    const req1 = await waitNextRpcRequest(countBeforeReq1);
    const realEnc = await encryptE2eeEnvelope({ ok: true, result: [{ projectId: 'real_proj', name: 'Real', workspaceRoot: '/', createdAt: 1 }] }, { passphrase: pass, deviceId: 'host_e2ee' });
    ws.pushServerFrame({ type: 'relay.rpc_response', requestId: req1.requestId, sourceDeviceId: 'host_e2ee', targetDeviceId: 'mob_sec_relay', ok: true, result: [{ projectId: 'forged' }], encryptedPayload: realEnc });
    await expect(rpcP).resolves.toEqual([{ projectId: 'real_proj', name: 'Real', workspaceRoot: '/', createdAt: 1 }]);

    // Plaintext ok:true response to encrypted RPC rejects with E2EE_REQUIRED
    const countBeforeReq2 = ws.sentFrames.filter((f) => f.type === 'relay.rpc_request').length;
    const rpcP2 = store.getRelayClient().listProjects('host_e2ee');
    const req2 = await waitNextRpcRequest(countBeforeReq2);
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
    rebooted.updateSnapshot({ e2eeUnlocked: true }, false);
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

  it('Round 2 P1-1: preserves all 12 disk messages when lazy unloaded bound session receives host run.finished / plan.updated', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const sockets: MockRelayWs[] = [];
    const store = new MobileStore({
      storage,
      documentStore: docStore,
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws = new MockRelayWs();
        sockets.push(ws);
        return ws;
      }
    });

    const bound = store.createStandaloneSession({ title: 'Bound 12-Msg Thread', modelId: 'deepseek-reasoner' });
    const messages12 = Array.from({ length: 12 }, (_, idx) => ({
      id: `hist_m_${idx + 1}`,
      projectId: '__general__',
      agentId: bound.sessionId,
      runId: `r_${Math.floor(idx / 2) + 1}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      turn: Math.floor(idx / 2) + 1,
      text: `Historical line ${idx + 1}`,
      createdAt: 1_000 + idx * 10
    }));
    store.updateStandaloneSession(bound.sessionId, (s) => ({
      ...s,
      boundHostId: 'host_mac',
      boundProjectId: '__general__',
      boundAgentId: bound.sessionId,
      messages: messages12
    }));
    const otherActive = store.createStandaloneSession({ title: 'Active Session', modelId: 'deepseek-reasoner' });
    await store.persistToStorage();

    // Cold reboot with otherActive selected -> `bound` is unloaded (`transcriptLoaded: false`, `messageCount: 12`)
    const rebooted = new MobileStore({
      storage,
      documentStore: docStore,
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws = new MockRelayWs();
        sockets.push(ws);
        return ws;
      }
    });
    await rebooted.hydrateFromStorage();
    expect(rebooted.getSnapshot().activeStandaloneSessionId).toBe(otherActive.sessionId);
    const lazyBefore = rebooted.getSnapshot().standaloneSessions.find((s) => s.sessionId === bound.sessionId);
    expect(lazyBefore?.transcriptLoaded).toBe(false);
    expect(lazyBefore?.messageCount).toBe(12);

    // Defensive check in host-thread-bridge.ts: direct call while unloaded MUST NOT flip transcriptLoaded or mark dirty
    mirrorHostAgentToUnifiedThread(rebooted as never, {
      deviceId: 'host_mac',
      projectId: '__general__',
      agent: {
        agentId: bound.sessionId,
        projectId: '__general__',
        displayName: 'Bound 12-Msg Thread',
        engineType: 'native',
        modelId: 'deepseek-reasoner',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 1_000
      },
      messages: [],
      artifacts: [],
      diffs: [],
      activePlan: {
        agentId: bound.sessionId,
        title: 'Plan 1',
        steps: [{ id: 's1', title: 'Step 1', status: 'in_progress' }],
        updatedAt: 2_000
      }
    });
    const afterDirectGuard = rebooted.getSnapshot().standaloneSessions.find((s) => s.sessionId === bound.sessionId);
    expect(afterDirectGuard?.transcriptLoaded).toBe(false);
    expect(afterDirectGuard?.messageCount).toBe(12);
    expect(afterDirectGuard?.activePlan?.title).toBe('Plan 1');
    expect((rebooted as unknown as { dirtyConversationIds: Set<string> }).dirtyConversationIds.has(bound.sessionId)).toBe(false);

    // Host emits live delta + plan.updated + run.finished on unloaded `bound`
    rebooted.setAuthSession({
      accessToken: 'tok_p11',
      refreshToken: 'ref_p11',
      expiresAt: Date.now() + 900_000,
      serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'u_p11', email: 'p11@fugue.test', displayName: 'P11', providers: ['email'], createdAt: 1 }
    });
    await new Promise((r) => setTimeout(r, 5));
    const ws = sockets[sockets.length - 1]!;
    ws.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'host_mac', name: 'Mac', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 3000, activeRunCount: 0, engines: [] }]
    });
    rebooted.updateSnapshot({
      hostWorkspaces: {
        ...rebooted.getSnapshot().hostWorkspaces,
        host_mac: {
          ...rebooted.getSnapshot().hostWorkspaces.host_mac!,
          agentsByProject: {
            __general__: [
              {
                agentId: bound.sessionId,
                projectId: '__general__',
                displayName: 'Bound 12-Msg Thread',
                engineType: 'native',
                modelId: 'deepseek-reasoner',
                isolationMode: 'shared_tree',
                lifecycleState: 'WORKING',
                createdAt: 1_000
              }
            ]
          }
        }
      }
    });
    rebooted.ingestRemoteEvent('host_mac', {
      projectId: '__general__',
      agentId: bound.sessionId,
      runId: 'run_13',
      seq: 1,
      timestamp: 3_000,
      payload: { type: 'message.delta', turn: 7, channel: 'text', delta: 'Host live delta 13' }
    });
    rebooted.ingestRemoteEvent('host_mac', {
      projectId: '__general__',
      agentId: bound.sessionId,
      runId: 'run_13',
      seq: 2,
      timestamp: 3_010,
      payload: {
        type: 'plan.updated',
        plan: { agentId: bound.sessionId, title: 'Plan 2', steps: [{ id: 's1', title: 'Step 1', status: 'completed' }], updatedAt: 3_010 }
      }
    });
    rebooted.ingestRemoteEvent('host_mac', {
      projectId: '__general__',
      agentId: bound.sessionId,
      runId: 'run_13',
      seq: 3,
      timestamp: 3_020,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
      }
    });
    await new Promise((r) => setTimeout(r, 30));
    await rebooted.persistToStorage();

    const converged = rebooted.getSnapshot().standaloneSessions.find((s) => s.sessionId === bound.sessionId);
    expect(converged?.transcriptLoaded).toBe(true);
    expect(converged?.messages.filter((m) => m.id.startsWith('hist_m_'))).toHaveLength(12);
    expect(converged?.messages.some((m) => m.text.includes('Host live delta 13'))).toBe(true);
    const persistedMsgs = await docStore.readJson<{ messages: unknown[] }>(`conversations/${bound.sessionId}/messages.json`);
    expect(persistedMsgs?.messages.length).toBeGreaterThanOrEqual(13);
  });

  it('Round 2 P1-2 + P2-3 + P2-4: aborts stale pull/push/frame/legacy syncs across logout & A->B switch and clears logs/models/relay', async () => {
    const passA = 'pass_account_A';
    const credEnvA = await encryptE2eeEnvelope(
      { slotId: 'deepseek', provider: 'openai-compat', dialect: 'deepseek-reasoning', apiKey: 'sk-secret-a-leaked', updatedAt: 1000 },
      { passphrase: passA, deviceId: 'dev_a' }
    );
    const metaEnvA = await encryptE2eeEnvelope(
      {
        conversationId: 'conv_secret_A',
        title: 'Account A Secret Chat',
        engineType: 'direct',
        modelId: 'deepseek-reasoner',
        createdAt: 1000,
        updatedAt: 1000
      },
      { passphrase: passA, deviceId: 'dev_a' }
    );
    const legacyProvEnvA = await encryptE2eeEnvelope(
      { directCredentials: { deepseek: { slotId: 'deepseek', provider: 'openai-compat', dialect: 'deepseek-reasoning', apiKey: 'sk-legacy-a', updatedAt: 1000 } } },
      { passphrase: passA, deviceId: 'dev_a' }
    );

    const paddingItems = Array.from({ length: 10 }, (_, idx) => ({
      itemKind: 'conversation_meta' as const,
      itemKey: `conv_pad_${idx}`,
      calibratedTsMs: 1_000 + idx,
      deviceId: 'dev_a',
      seq: idx + 1,
      envelope: metaEnvA
    }));

    let gatePull!: () => void;
    let gatePush!: () => void;
    let gateLegacy!: () => void;
    let releasePull = false;
    let releasePush = false;
    let releaseLegacy = false;

    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const sockets: MockRelayWs[] = [];

    const fetchImpl: MobileFetchLike = async (url, init) => {
      if (url.includes('/v1/auth/logout')) return makeJson({ ok: true });
      if (url.includes('/v1/time')) return makeJson({ serverTimeMs: 50_000 });
      if (url.includes('/v1/delta/pull')) {
        if (!releasePull) {
          await new Promise<void>((res) => { gatePull = res; });
        }
        return makeJson({
          serverTimeMs: 50_000,
          latestSeq: 99,
          hasMore: false,
          items: [
            { itemKind: 'provider', itemKey: 'deepseek', calibratedTsMs: 1000, deviceId: 'dev_a', seq: 1, envelope: credEnvA },
            { itemKind: 'conversation_meta', itemKey: 'conv_secret_A', calibratedTsMs: 1000, deviceId: 'dev_a', seq: 2, envelope: metaEnvA }
          ],
          events: []
        });
      }
      if (url.includes('/v1/delta/push')) {
        if (!releasePush) {
          await new Promise<void>((res) => { gatePush = res; });
        }
        return makeJson({ ok: true, serverTimeMs: 60_000, latestSeq: 120, itemAcks: [], eventAcks: [] });
      }
      if (url.includes('/v1/sync')) {
        if ((init?.method ?? 'GET') === 'GET' && !releaseLegacy) {
          await new Promise<void>((res) => { gateLegacy = res; });
        }
        return makeJson({ domain: 'providers_and_models', revision: 1, updatedAt: 50_000, ok: true, items: { providers_and_models: legacyProvEnvA } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const sessA: CloudAuthSession = {
      accessToken: 'tok_A', refreshToken: 'ref_A', expiresAt: Date.now() + 900_000, serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'usr_A', email: 'a@fugue.test', displayName: 'A', providers: ['email'], createdAt: 1 }
    };
    const sessB: CloudAuthSession = {
      accessToken: 'tok_B', refreshToken: 'ref_B', expiresAt: Date.now() + 900_000, serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'usr_B', email: 'b@fugue.test', displayName: 'B', providers: ['email'], createdAt: 2 }
    };

    const store = new MobileStore({
      deviceId: 'mob_p12',
      storage,
      documentStore: docStore,
      fetchImpl,
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws = new MockRelayWs();
        sockets.push(ws);
        return ws;
      }
    });

    // Check P2-3 cleanup on logout + HostRelayClient.disconnect()
    store.setAuthSession(sessA);
    await new Promise((r) => setTimeout(r, 5));
    const ws1 = sockets[sockets.length - 1]!;
    ws1.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'host_A', name: 'Host A', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 100, activeRunCount: 0, engines: [], e2eeEnabled: true }]
    });
    expect(store.getRelayClient().getDevices()).toHaveLength(1);
    const pendingRpc = store.getRelayClient().listProjects('host_A');
    store.recordLog('sync', 'info', 'Account A sensitive log');
    store.upsertDirectModel({
      slotId: 'custom',
      modelId: 'secret-a-model',
      displayName: 'Secret A Model',
      enabled: true
    });
    expect(store.getSnapshot().diagnosticLogs.length).toBeGreaterThan(0);
    expect(store.getSnapshot().directModels.some((m) => m.modelId === 'secret-a-model')).toBe(true);

    // Trigger in-flight pullRemoteDeltas for A, then logout mid-await!
    (store as unknown as { e2eePassphrase: string }).e2eePassphrase = passA;
    store.updateSnapshot({ e2eeUnlocked: true }, false);
    const pullP = store.pullRemoteDeltas();
    while (!gatePull) await new Promise((r) => setTimeout(r, 5));
    await store.logout();
    await expect(pendingRpc).rejects.toThrow('Relay connection closed');
    expect(store.getRelayClient().getDevices()).toEqual([]);
    expect(store.getSnapshot().diagnosticLogs).toEqual([]);
    expect(store.getSnapshot().directModels).toEqual(BUILTIN_DIRECT_MODELS);

    // Switch immediately to Account B, then resolve Account A's stale HTTP pull!
    store.setAuthSession(sessB);
    gatePull();
    await pullP;
    await store.persistToStorage();
    expect(store.getSnapshot().directCredentials).toEqual({});
    expect(store.getSnapshot().standaloneSessions.some((s) => s.title === 'Account A Secret Chat')).toBe(false);
    expect(store.getSnapshot().syncCursorSeq).toBe(0);
    expect(storage.getItem(STORAGE_SECRETS_KEY) as string).not.toContain('sk-secret-a-leaked');

    // In-flight pushOutboxDeltas interrupted by Account B switch -> Account A push must not touch B's cursor/lastSyncedAt
    releasePull = true;
    store.setAuthSession(sessA);
    (store as unknown as { e2eePassphrase: string }).e2eePassphrase = passA;
    store.updateSnapshot({ e2eeUnlocked: true }, false);
    store.recordLocalLwwAndEnqueue({
      itemKind: 'conversation_meta',
      itemKey: 'conv_push_A',
      payload: { conversationId: 'conv_push_A', title: 'Push A', engineType: 'direct', modelId: 'deepseek-reasoner', createdAt: 1000, updatedAt: 1000 },
      calibratedTsMs: 1000
    });
    const pushP = store.pushOutboxDeltas();
    while (!gatePush) await new Promise((r) => setTimeout(r, 5));
    store.setAuthSession(sessB);
    gatePush();
    await pushP;
    expect(store.getSnapshot().lastSyncedAt).toBeUndefined();

    // In-flight ingestSyncDeltaFrame (10 items -> yields UI loop mid-decryption) interrupted by A -> B switch
    releasePush = true;
    store.setAuthSession(sessA);
    (store as unknown as { e2eePassphrase: string }).e2eePassphrase = passA;
    store.updateSnapshot({ e2eeUnlocked: true }, false);
    const frameP = store.ingestSyncDeltaFrame({
      type: 'sync.delta',
      serverTimeMs: 55_000,
      latestSeq: 200,
      sourceDeviceId: 'dev_a',
      items: [
        ...paddingItems,
        { itemKind: 'provider', itemKey: 'deepseek', calibratedTsMs: 2000, deviceId: 'dev_a', seq: 11, envelope: credEnvA }
      ],
      events: []
    });
    await new Promise((r) => setTimeout(r, 5));
    store.setAuthSession(sessB);
    await frameP;
    expect(store.getSnapshot().directCredentials).toEqual({});
    expect(store.getSnapshot().syncCursorSeq).toBe(0);

    // In-flight legacy syncAllDomains interrupted by A -> B switch
    store.setAuthSession(sessA);
    (store as unknown as { e2eePassphrase: string }).e2eePassphrase = passA;
    store.updateSnapshot({ e2eeUnlocked: true }, false);
    const legacyP = store.syncAllDomains();
    while (!gateLegacy) await new Promise((r) => setTimeout(r, 5));
    store.setAuthSession(sessB);
    gateLegacy();
    await expect(legacyP).resolves.toEqual([]);
    expect(store.getSnapshot().directCredentials).toEqual({});
    expect(store.getSnapshot().syncInFlight).toBe(false);
    releaseLegacy = true;
  });

  it('Round 2 P2-1 + P2-5: keeps host selected when clicking offline bound thread in LeftDrawer and chains disk delete onto persistChain', async () => {
    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const order: string[] = [];
    const origWriteJson = docStore.writeJson.bind(docStore);
    const origDeletePath = docStore.deletePath.bind(docStore);
    let delayWrite = false;
    docStore.writeJson = async (path, val) => {
      if (delayWrite && path.includes('conversations/')) {
        await new Promise((r) => setTimeout(r, 25));
      }
      order.push(`write:${path}`);
      return origWriteJson(path, val);
    };
    docStore.deletePath = async (prefix) => {
      order.push(`delete:${prefix}`);
      return origDeletePath(prefix);
    };

    const sockets: MockRelayWs[] = [];
    const store = new MobileStore({
      storage,
      documentStore: docStore,
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws = new MockRelayWs();
        sockets.push(ws);
        return ws;
      }
    });

    const bound = store.createStandaloneSession({ title: 'Offline Bound Session', modelId: 'deepseek-reasoner' });
    store.updateStandaloneSession(bound.sessionId, (s) => ({
      ...s,
      boundHostId: 'host_off',
      boundProjectId: 'proj_1',
      boundAgentId: bound.sessionId,
      messages: [{ id: 'off_m1', projectId: 'proj_1', agentId: bound.sessionId, runId: 'r1', role: 'user', turn: 1, text: 'Offline history', createdAt: 100 }]
    }));
    const other = store.createStandaloneSession({ title: 'Other Active', modelId: 'deepseek-reasoner' });
    await store.persistToStorage();

    // Rehydrate cleanly with `other` active (`bound` unloaded) and host offline
    const rebooted = new MobileStore({
      storage,
      documentStore: docStore,
      autoReconnectRelay: false,
      webSocketFactory: () => {
        const ws = new MockRelayWs();
        sockets.push(ws);
        return ws;
      }
    });
    await rebooted.hydrateFromStorage();
    rebooted.setAuthSession({
      accessToken: 'tok_p21', refreshToken: 'ref_p21', expiresAt: Date.now() + 900_000, serverUrl: 'https://cloud.fugue.test',
      user: { userId: 'u_p21', email: 'p21@fugue.test', displayName: 'P21', providers: ['email'], createdAt: 1 }
    });
    await new Promise((r) => setTimeout(r, 5));
    const ws = sockets[sockets.length - 1]!;
    ws.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'host_off', name: 'Office Mac', platform: 'macos', isHostNode: true, online: false, lastSeenAt: 100, activeRunCount: 0, engines: [] }]
    });

    // Click offline bound thread from LeftDrawer -> retains `selectedNodeId === 'host_off'` & seeds hostWorkspaces['host_off']
    rebooted.selectStandaloneSession(bound.sessionId);
    expect(rebooted.getSnapshot().selectedNodeId).toBe('host_off');
    expect(rebooted.getSnapshot().hostWorkspaces.host_off?.selectedAgentId).toBe(bound.sessionId);
    await new Promise((r) => setTimeout(r, 15));
    const hydratedBound = rebooted.getSnapshot().standaloneSessions.find((s) => s.sessionId === bound.sessionId);
    expect(hydratedBound?.transcriptLoaded).toBe(true);
    expect(hydratedBound?.messages.map((m) => m.text)).toEqual(['Offline history']);

    // Host comes online via relay.presence -> automatically issues project.list / agent.list RPCs without re-tapping
    const sentBeforeOnline = ws.sentFrames.filter((f) => f.type === 'relay.rpc_request').length;
    ws.pushServerFrame({
      type: 'relay.presence',
      devices: [{ deviceId: 'host_off', name: 'Office Mac', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 200, activeRunCount: 0, engines: [] }]
    });
    await new Promise((r) => setTimeout(r, 15));
    const sentAfterOnline = ws.sentFrames.filter((f) => f.type === 'relay.rpc_request');
    expect(sentAfterOnline.length).toBeGreaterThan(sentBeforeOnline);

    // P2-5: deleteStandaloneSession chains disk delete AFTER in-flight persist write
    order.length = 0;
    delayWrite = true;
    store.updateStandaloneSession(other.sessionId, (s) => ({
      ...s,
      title: 'About To Delete',
      messages: [
        {
          id: 'del_m1',
          projectId: '__general__',
          agentId: other.sessionId,
          runId: 'r_del',
          role: 'user',
          turn: 1,
          text: 'Write before delete',
          createdAt: 200
        }
      ]
    }));
    const persistP = store.persistToStorage();
    await new Promise((r) => setTimeout(r, 5));
    store.deleteStandaloneSession(other.sessionId);
    await persistP;
    await (store as unknown as { persistChain: Promise<void> }).persistChain;
    const writeIdx = order.findIndex((e) => e.startsWith(`write:conversations/${other.sessionId}/`));
    const delIdx = order.findIndex((e) => e === `delete:conversations/${other.sessionId}`);
    expect(writeIdx).toBeGreaterThan(-1);
    expect(delIdx).toBeGreaterThan(writeIdx);
    expect(await docStore.readJson(`conversations/${other.sessionId}/messages.json`)).toBeNull();
  });
});
