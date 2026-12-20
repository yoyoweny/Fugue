import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AnchoredStateCard } from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalWorkspaceOrchestrator,
  OrchestratorStore
} from '../index.js';
import { LocalProviderVault } from '../provider-vault.js';
import { RuntimeSettingsStore } from '../runtime-config.js';
import { CloudConnector } from './cloud-connector.js';
import { applyIncomingLwwItem } from './delta-apply-items.js';
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './delta-local-diff.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './e2ee-helpers.js';
import { CloudE2eeSyncEngine } from './e2ee-sync-engine.js';
import { CloudHttpClient } from './http-client.js';
import { CloudStateStore } from './state-store.js';
import { computePayloadDigest, type CloudFetchLike } from './types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSessionPayload(userId: string, email: string, tokenSuffix: string, expiresAt = 9_999_999_999_000) {
  return {
    accessToken: `tok-${tokenSuffix}`,
    refreshToken: `ref-${tokenSuffix}`,
    expiresAt,
    user: {
      userId,
      email,
      displayName: `User ${userId}`,
      providers: ['email' as const],
      createdAt: 1_380_000
    }
  };
}

function makeCard(overrides: Partial<AnchoredStateCard> = {}): AnchoredStateCard {
  return {
    compactionGeneration: 1,
    coveredThroughTurn: 1,
    slot1_goalAndHardConstraintsRef: ['G1'],
    slot2_architecturalConsensus: ['C1'],
    slot3_modifiedFilesLedger: [],
    slot4_ruledOutHypothesesAndFixes: [],
    slot5_keyUserDirectivesVerbatim: [],
    slot6_currentActiveFocus: 'F1',
    slot7_pendingNextSteps: ['N1'],
    ...overrides
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Phase U4 Blind Audit Round 33 Closure (4 P1 + 3 P2)', () => {
  it('R33 P1-1: single-flight tryRefreshSession deduplicates concurrent refreshes and expired-token requests to exactly 1 POST /v1/auth/refresh', async () => {
    const root = await makeTempDir('fugue-r33-p11-');
    const vault = new LocalProviderVault({ dataDir: root });
    const stateStore = new CloudStateStore(join(root, 'cloud-state.json'), 'https://cloud.example.test', () => 1_380_000);
    const expiredSession = {
      ...makeSessionPayload('u-r33-sf', 'sf@example.test', 'old', 1_380_000),
      serverUrl: 'https://cloud.example.test'
    };
    await vault.setCloudSession(expiredSession);

    let refreshCalls = 0;
    let resolveRefresh!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
    const refreshDeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => {
      resolveRefresh = res;
    });
    const seenAuthHeaders: string[] = [];

    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => 1_380_000,
      isClosed: () => false,
      getAuthEpoch: () => 1,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (url.endsWith('/v1/auth/refresh')) {
          refreshCalls += 1;
          return refreshDeferred;
        }
        if (headers.Authorization) seenAuthHeaders.push(headers.Authorization);
        return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' };
      }
    });

    // Fire 2 concurrent direct `tryRefreshSession` AND 2 concurrent expired-token `requestJson` calls!
    const p1 = httpClient.tryRefreshSession(expiredSession);
    const p2 = httpClient.tryRefreshSession(expiredSession);
    const r1 = httpClient.requestJson<{ ok: boolean }>({ path: '/v1/a', method: 'GET', authenticated: true });
    const r2 = httpClient.requestJson<{ ok: boolean }>({ path: '/v1/b', method: 'GET', authenticated: true });

    await Promise.resolve();
    expect(refreshCalls).toBe(1);
    resolveRefresh({
      ok: true,
      status: 200,
      json: async () => makeSessionPayload('u-r33-sf', 'sf@example.test', 'fresh-1'),
      text: async () => '{}'
    });
    const [s1, s2, res1, res2] = await Promise.all([p1, p2, r1, r2]);
    expect(refreshCalls).toBe(1);
    expect(s1.accessToken).toBe('tok-fresh-1');
    expect(s2.accessToken).toBe('tok-fresh-1');
    expect(res1.ok).toBe(true);
    expect(res2.ok).toBe(true);
    expect(seenAuthHeaders).toEqual(['Bearer tok-fresh-1', 'Bearer tok-fresh-1']);
  });

  it('R33 P1-2: logout sends refreshToken, rejects locked/corrupt vault without wiping state, skips disk writes on close(), and preserves immediate Account B login', async () => {
    const root = await makeTempDir('fugue-r33-p12-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      // Case 1: `/v1/auth/logout` body includes `refreshToken`
      const d1 = join(root, 'c1');
      await mkdir(d1, { recursive: true });
      const v1 = new LocalProviderVault({ dataDir: d1 });
      let logoutBody: Record<string, unknown> | undefined;
      const c1 = new CloudConnector({
        dataDir: d1,
        orchestrator: orch,
        providerVault: v1,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_381_000,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-r33-lo1', 'lo1@example.test', 'lo1'), text: async () => '{}' };
          }
          if (url.endsWith('/v1/auth/logout')) {
            logoutBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_381_000, devices: [] }), text: async () => '{}' };
        }
      });
      await c1.verifyEmail({ email: 'lo1@example.test', code: '111111' });
      await c1.logout();
      expect(logoutBody?.refreshToken).toBe('ref-lo1');
      expect(logoutBody?.deviceId).toBe(c1.getDeviceId());
      c1.close();

      // Case 2: `locked` and `corrupt` vault fast-fail on `logout()` WITHOUT touching `cloud-state.json`
      const seedState = {
        version: 2, deviceId: 'dev-lock', deviceName: 'Lock', serverUrl: 'https://cloud.example.test',
        hostRelayEnabled: false, lastAccountUserId: 'u-keep', kdfSaltBase64: 'salt-keep',
        syncCursorSeq: 555, clockOffsetMs: 0, domainRevisions: {}, itemVersions: {}, itemDigests: {},
        syncedConversationIds: [], appliedEventIds: ['evt-keep']
      };
      const dLocked = join(root, 'c-locked');
      await mkdir(dLocked, { recursive: true });
      const initV = new LocalProviderVault({ dataDir: dLocked, encryptionKeyHex: Buffer.alloc(32, 7).toString('hex') });
      await initV.setCloudSession({ ...makeSessionPayload('u-keep', 'k@example.test', 'k'), serverUrl: 'https://cloud.example.test' });
      const lockedV = new LocalProviderVault({ dataDir: dLocked });
      expect(lockedV.getVaultState()).toBe('locked');
      await writeFile(join(dLocked, 'cloud-state.json'), JSON.stringify(seedState), 'utf8');
      const cLocked = new CloudConnector({ dataDir: dLocked, orchestrator: orch, providerVault: lockedV, defaultServerUrl: 'https://cloud.example.test', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }) });
      await expect(cLocked.logout()).rejects.toThrow(/VAULT_LOCKED/);
      expect(JSON.parse(await readFile(join(dLocked, 'cloud-state.json'), 'utf8')).syncCursorSeq).toBe(555);
      cLocked.close();

      const dCorrupt = join(root, 'c-corrupt');
      await mkdir(dCorrupt, { recursive: true });
      await writeFile(join(dCorrupt, 'provider-credentials.json'), '{bad-json', 'utf8');
      const corruptV = new LocalProviderVault({ dataDir: dCorrupt });
      expect(corruptV.getVaultState()).toBe('corrupt');
      await writeFile(join(dCorrupt, 'cloud-state.json'), JSON.stringify(seedState), 'utf8');
      const cCorrupt = new CloudConnector({ dataDir: dCorrupt, orchestrator: orch, providerVault: corruptV, defaultServerUrl: 'https://cloud.example.test', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }) });
      await expect(cCorrupt.logout()).rejects.toThrow(/VAULT_CORRUPT/);
      expect(JSON.parse(await readFile(join(dCorrupt, 'cloud-state.json'), 'utf8')).syncCursorSeq).toBe(555);
      cCorrupt.close();

      // Case 3: `logout()` queued behind slow vault write encounters `close()` -> neither vault nor stateStore writes after `close()`!
      const dClose = join(root, 'c-close');
      await mkdir(dClose, { recursive: true });
      const vClose = new LocalProviderVault({ dataDir: dClose });
      await vClose.setCloudSession({ ...makeSessionPayload('u-close', 'cl@example.test', 'cl'), serverUrl: 'https://cloud.example.test' });
      await writeFile(join(dClose, 'cloud-state.json'), JSON.stringify({ ...seedState, lastAccountUserId: 'u-close', syncCursorSeq: 77 }), 'utf8');
      const cClose = new CloudConnector({ dataDir: dClose, orchestrator: orch, providerVault: vClose, defaultServerUrl: 'https://cloud.example.test', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }) });
      const slowVaultBlockerP = vClose.setCredential({ provider: 'openai-compat', apiKey: 'sk-blocker' });
      const slowMetaBlockerP = (cClose as unknown as { stateStore: CloudStateStore }).stateStore.persistMetadata((d) => { d.deviceName = 'Hold'; });
      await Promise.resolve(); // Let both in-flight disk writes enter I/O before `logout()` + `close()` race them!
      const logoutRaceP = cClose.logout();
      cClose.close();
      await Promise.all([slowVaultBlockerP, slowMetaBlockerP, logoutRaceP]);
      expect(new LocalProviderVault({ dataDir: dClose }).getCloudSession()?.user.userId).toBe('u-close');
      expect(JSON.parse(await readFile(join(dClose, 'cloud-state.json'), 'utf8')).syncCursorSeq).toBe(77);

      // Case 4: `logout()` queued behind slow vault write followed IMMEDIATELY by Account B `verifyEmail(B)` -> Account B survives in vault AND stateStore!
      const dRaceB = join(root, 'c-race-b');
      await mkdir(dRaceB, { recursive: true });
      const vRaceB = new LocalProviderVault({ dataDir: dRaceB });
      const cRaceB = new CloudConnector({
        dataDir: dRaceB,
        orchestrator: orch,
        providerVault: vRaceB,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_381_500,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
            const isB = body.email?.includes('userb');
            return { ok: true, status: 200, json: async () => makeSessionPayload(isB ? 'u-race-B' : 'u-race-A', body.email ?? 'a@example.test', isB ? 'B' : 'A'), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_381_500, devices: [] }), text: async () => '{}' };
        }
      });
      await cRaceB.verifyEmail({ email: 'usera@example.test', code: '111111' });
      const slowVaultP = vRaceB.setCredential({ provider: 'anthropic', apiKey: 'sk-ant-slow' });
      const logoutAP = cRaceB.logout();
      const loginBP = cRaceB.verifyEmail({ email: 'userb@example.test', code: '222222' });
      await Promise.all([slowVaultP, logoutAP, loginBP]);
      expect(vRaceB.getCloudSession()?.user.userId).toBe('u-race-B');
      expect(new LocalProviderVault({ dataDir: dRaceB }).getCloudSession()?.user.userId).toBe('u-race-B');
      expect(JSON.parse(await readFile(join(dRaceB, 'cloud-state.json'), 'utf8')).lastAccountUserId).toBe('u-race-B');
      cRaceB.close();
    } finally {
      orch.close();
    }
  });

  it('R33 P1-3 & P2-3: cross-granularity conversation_state LWW guards pending outbox, remote section patch preserves offline edits to other sections, and self-echo conversation_meta updates syncedConversationIds', async () => {
    const root = await makeTempDir('fugue-r33-p13-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const stateStore = new CloudStateStore(join(root, 'cloud-state.json'), 'https://cloud.example.test', () => 1_382_000);
      const agent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'StateCard Cross-Granularity',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const key = await deriveE2eeKey('r33-card-pass');
      const dummyEnv = encryptE2eeEnvelope({
        payload: {},
        key: key.key,
        kdfSaltBase64: key.kdfSaltBase64,
        keyFingerprint: key.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote',
        now: 1_382_000
      });

      let storedCard: AnchoredStateCard | undefined = makeCard({ slot1_goalAndHardConstraintsRef: ['LOCAL_WHOLE_2000'] });
      const anchors = {
        loadStateCard: async () => storedCard,
        saveStateCard: async (_p: string, _a: string, c: AnchoredStateCard) => { storedCard = c; },
        deleteStateCard: async () => { storedCard = undefined; }
      };

      // Case A: Pending local whole card (`T=2000`) rejects remote older section patch (`T=1500`)!
      const outboxA: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      outboxA.pendingItemOutbox.set(`conversation_state:card:${agent.agentId}`, {
        itemKind: 'conversation_state',
        itemKey: `card:${agent.agentId}`,
        calibratedTsMs: 2_000,
        deviceId: stateStore.getDeviceId(),
        payload: { conversationId: agent.agentId, card: storedCard },
        digest: 'dig-whole-2000'
      });
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outboxA.pendingItemOutbox },
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}:goal`, calibratedTsMs: 1_500, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: agent.agentId, value: ['STALE_REMOTE_GOAL_1500'] }
      );
      expect(storedCard?.slot1_goalAndHardConstraintsRef).toEqual(['LOCAL_WHOLE_2000']);
      expect(stateStore.current.itemVersions[`conversation_state:card:${agent.agentId}:goal`]).toBeUndefined();

      // Case B: Pending local section (`goal`, `T=2000`) is preserved when remote older whole card (`T=1500`) merges!
      const outboxB: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      storedCard = makeCard({ slot1_goalAndHardConstraintsRef: ['LOCAL_SEC_2000'], slot2_architecturalConsensus: ['C1'] });
      outboxB.pendingItemOutbox.set(`conversation_state:card:${agent.agentId}:goal`, {
        itemKind: 'conversation_state',
        itemKey: `card:${agent.agentId}:goal`,
        calibratedTsMs: 2_000,
        deviceId: stateStore.getDeviceId(),
        payload: { conversationId: agent.agentId, value: ['LOCAL_SEC_2000'] },
        digest: 'dig-sec-2000'
      });
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outboxB.pendingItemOutbox },
        { seq: 2, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}`, calibratedTsMs: 1_500, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: agent.agentId, card: makeCard({ slot1_goalAndHardConstraintsRef: ['REMOTE_WHOLE_GOAL_1500'], slot2_architecturalConsensus: ['REMOTE_CONSENSUS_1500'] }) }
      );
      expect(storedCard?.slot1_goalAndHardConstraintsRef).toEqual(['LOCAL_SEC_2000']);
      expect(storedCard?.slot2_architecturalConsensus).toEqual(['REMOTE_CONSENSUS_1500']);

      // Case C (P2-3): Remote section patch on `goal` does NOT mask an unpushed offline edit to `next_steps`!
      const stateC = new CloudStateStore(join(root, 'cloud-state-c.json'), 'https://cloud.example.test', () => 1_382_500);
      const ackedCard = makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N1'] });
      stateC.current.itemDigests[`conversation_state:card:${agent.agentId}`] = computePayloadDigest({ conversationId: agent.agentId, card: ackedCard });
      // User offline-edits `next_steps` on disk before remote `goal` patch arrives
      storedCard = makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N2_OFFLINE_UNPUSHED'] });
      const outboxC: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors, stateStore: stateC, pendingItemOutbox: outboxC.pendingItemOutbox },
        { seq: 3, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}:goal`, calibratedTsMs: 1_600, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: agent.agentId, value: ['G2_REMOTE'] }
      );
      expect(storedCard?.slot1_goalAndHardConstraintsRef).toEqual(['G2_REMOTE']);
      expect(storedCard?.slot7_pendingNextSteps).toEqual(['N2_OFFLINE_UNPUSHED']);
      // Because pre-merge local card had offline edit, `enqueueLocalStateDiffs()` MUST still stage the whole card!
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors, stateStore: stateC, outbox: outboxC });
      const stagedCard = outboxC.pendingItemOutbox.get(`conversation_state:card:${agent.agentId}`);
      expect(stagedCard).toBeDefined();
      expect(JSON.stringify(stagedCard?.payload)).toContain('N2_OFFLINE_UNPUSHED');

      // Case D (P2-3): Self-echo `conversation_meta` updates `syncedConversationIds` on create & delete!
      const selfDevId = stateC.getDeviceId();
      stateC.current.syncedConversationIds = [];
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, stateStore: stateC, pendingItemOutbox: new Map() },
        { seq: 4, itemKind: 'conversation_meta', itemKey: agent.agentId, calibratedTsMs: 2_100, deviceId: selfDevId, envelope: dummyEnv },
        { conversationId: agent.agentId, title: 'Echoed', modelId: 'gpt-4.1', engineType: 'native', createdAtMs: 1_000, updatedAtMs: 2_100 }
      );
      expect(stateC.current.syncedConversationIds).toContain(agent.agentId);
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, stateStore: stateC, pendingItemOutbox: new Map() },
        { seq: 5, itemKind: 'conversation_meta', itemKey: agent.agentId, calibratedTsMs: 2_200, deviceId: selfDevId, deleted: true, envelope: dummyEnv },
        { conversationId: agent.agentId, deleted: true }
      );
      expect(stateC.current.syncedConversationIds).not.toContain(agent.agentId);
    } finally {
      orch.close();
    }
  });

  it('R33 P1-4: locally deleted offline conversations and pending messages are scrubbed from outbox and NEVER uploaded on network recovery', async () => {
    const root = await makeTempDir('fugue-r33-p14-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const cards = new Map<string, AnchoredStateCard>();
      const anchors = {
        loadStateCard: async (_p: string, a: string) => cards.get(a),
        saveStateCard: async (_p: string, a: string, c: AnchoredStateCard) => { cards.set(a, c); },
        deleteStateCard: async (_p: string, a: string) => { cards.delete(a); }
      };

      let failPush = false;
      const uploadedItems: Array<{ itemKind: string; itemKey: string; deleted?: boolean }> = [];
      const uploadedEvents: Array<{ eventType: string; conversationId: string; eventId: string }> = [];
      const fetchImpl: CloudFetchLike = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/email/verify')) {
          return { ok: true, status: 200, json: async () => makeSessionPayload('u-r33-p14', 'p14@example.test', 'p14'), text: async () => '{}' };
        }
        if (url.includes('/v1/delta/pull')) {
          return { ok: true, status: 200, json: async () => ({ latestSeq: 1, hasMore: false, items: [], events: [] }), text: async () => '{}' };
        }
        if (url.endsWith('/v1/delta/push')) {
          if (failPush) return { ok: false, status: 500, json: async () => ({ error: 'offline' }), text: async () => 'offline' };
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            items?: Array<{ itemKind: string; itemKey: string; deleted?: boolean; calibratedTsMs: number; deviceId: string }>;
            events?: Array<{ eventId: string; eventType: string; conversationId: string }>;
          };
          for (const it of body.items ?? []) uploadedItems.push({ itemKind: it.itemKind, itemKey: it.itemKey, ...(it.deleted ? { deleted: true } : {}) });
          for (const ev of body.events ?? []) uploadedEvents.push({ eventType: ev.eventType, conversationId: ev.conversationId, eventId: ev.eventId });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              latestSeq: 2,
              itemAcks: (body.items ?? []).map((it) => ({ itemKind: it.itemKind, itemKey: it.itemKey, applied: true, winnerTsMs: it.calibratedTsMs, winnerDeviceId: it.deviceId })),
              eventAcks: (body.events ?? []).map((ev) => ({ eventId: ev.eventId, applied: true }))
            }),
            text: async () => '{}'
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_383_000, devices: [] }), text: async () => '{}' };
      };

      const conn = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        anchors,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_383_000,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl
      });
      await conn.verifyEmail({ email: 'p14@example.test', code: '111111' });
      await conn.unlockSync({ passphrase: 'r33-p14-pass' });

      // Seed one ALREADY-SYNCED conversation first (`syncedAgent`)
      const syncedAgent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Already Synced', engineType: 'native', modelId: 'gpt-4.1' });
      await conn.syncNow();
      uploadedItems.length = 0;
      uploadedEvents.length = 0;

      // Now go offline (`failPush = true`):
      // 1) Create a brand-new offline conversation + message + card + plan, try pushing (500), then delete locally!
      // 2) Add a new offline message to `syncedAgent`, try pushing (500), then delete `syncedAgent` locally!
      failPush = true;
      const offlineAgent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Never Push Me', engineType: 'native', modelId: 'gpt-4.1' });
      cards.set(offlineAgent.agentId, makeCard({ slot1_goalAndHardConstraintsRef: ['PRIVATE_DELETED_CARD'] }));
      orch.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: offlineAgent.agentId, title: 'Deleted Plan', awaitingApproval: false, updatedAt: 1_383_100,
        steps: [{ id: 's1', title: 'secret step', status: 'pending' }]
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: offlineAgent.agentId, modelId: 'gpt-4.1',
        messages: [{ id: 'msg-never-upload', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'never upload' }], createdAt: 1_383_100 }]
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: syncedAgent.agentId, modelId: 'gpt-4.1',
        messages: [{ id: 'msg-deleted-synced-conv', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'deleted before upload' }], createdAt: 1_383_110 }]
      });
      await expect(conn.syncNow()).rejects.toThrow(/Cloud HTTP 500/);

      // Delete BOTH conversations locally BEFORE network recovers!
      orch.deleteAgent(offlineAgent.agentId);
      cards.delete(offlineAgent.agentId);
      orch.deleteAgent(syncedAgent.agentId);

      // Network recovers -> `syncNow()` MUST upload ZERO items/events for `offlineAgent`,
      // and ZERO `message.*` events for `syncedAgent` (ONLY `conversation.deleted` + tombstones for `syncedAgent`)!
      failPush = false;
      await conn.syncNow();
      expect(uploadedItems.some((i) => i.itemKey.includes(offlineAgent.agentId))).toBe(false);
      expect(uploadedEvents.some((e) => e.conversationId === offlineAgent.agentId)).toBe(false);
      expect(uploadedEvents.some((e) => e.eventId === 'msg-deleted-synced-conv')).toBe(false);
      expect(uploadedEvents).toContainEqual(expect.objectContaining({ eventType: 'conversation.deleted', conversationId: syncedAgent.agentId }));
      expect(uploadedItems).toContainEqual({ itemKind: 'conversation_meta', itemKey: syncedAgent.agentId, deleted: true });
      conn.close();
    } finally {
      orch.close();
    }
  });

  it('R33 P2-1 & P2-2: new device persists adopted remote kdfSaltBase64 before push 500 failure, and stale background E2EE_PASSPHRASE_MISMATCH after epoch bump never pollutes lastError', async () => {
    const root = await makeTempDir('fugue-r33-p2-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      // P2-1: New device (`kdfSaltBase64 === undefined`) pulls remote item encrypted with cloud salt -> push returns 500 -> disk ALREADY persists adopted salt & cursor -> retry uses exact same salt!
      const dSalt = join(root, 'p21-salt');
      await mkdir(dSalt, { recursive: true });
      const vaultSalt = new LocalProviderVault({ dataDir: dSalt });
      const settingsSalt = new RuntimeSettingsStore({ dataDir: dSalt, filePath: 'settings.json' });
      const cloudKey = await deriveE2eeKey('shared-r33-pass');
      const remotePrefEnv = encryptE2eeEnvelope({
        payload: { generalPreferences: { customInstructions: 'CLOUD_SALT_ITEM' } },
        key: cloudKey.key,
        kdfSaltBase64: cloudKey.kdfSaltBase64,
        keyFingerprint: cloudKey.keyFingerprint,
        revision: 1,
        deviceId: 'dev-cloud-origin',
        now: 1_384_000
      });
      await settingsSalt.updatePermissionPolicy({ mode: 'ask' }); // Ensures a local diff triggers `/v1/delta/push`!
      let failPushOnce = true;
      const connSalt = new CloudConnector({
        dataDir: dSalt,
        orchestrator: orch,
        providerVault: vaultSalt,
        runtimeSettings: settingsSalt,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_384_000,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-r33-salt', 'salt@example.test', 'salt'), text: async () => '{}' };
          }
          if (url.includes('/v1/delta/pull')) {
            const afterSeq = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
            if (afterSeq < 15) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  latestSeq: 15,
                  hasMore: false,
                  items: [{ seq: 15, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_384_000, deviceId: 'dev-cloud-origin', envelope: remotePrefEnv }],
                  events: []
                }),
                text: async () => '{}'
              };
            }
            return { ok: true, status: 200, json: async () => ({ latestSeq: 15, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            if (failPushOnce) {
              failPushOnce = false;
              return { ok: false, status: 500, json: async () => ({ error: 'transient_push_500' }), text: async () => 'transient_push_500' };
            }
            return { ok: true, status: 200, json: async () => ({ latestSeq: 16, itemAcks: [], eventAcks: [] }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_384_000, devices: [] }), text: async () => '{}' };
        }
      });
      await connSalt.verifyEmail({ email: 'salt@example.test', code: '111111' });
      await expect(connSalt.unlockSync({ passphrase: 'shared-r33-pass' })).rejects.toThrow(/Cloud HTTP 500/);
      const diskAfterFailedPush = JSON.parse(await readFile(join(dSalt, 'cloud-state.json'), 'utf8'));
      expect(diskAfterFailedPush.syncCursorSeq).toBe(15);
      expect(diskAfterFailedPush.kdfSaltBase64).toBe(cloudKey.kdfSaltBase64);
      expect(diskAfterFailedPush.keyFingerprint).toBe(cloudKey.keyFingerprint);

      // Retry `unlockSync`: MUST derive the exact same `keyFingerprint` with zero salt fork!
      const retryUnlock = await connSalt.unlockSync({ passphrase: 'shared-r33-pass' });
      expect(retryUnlock.status.keyFingerprint).toBe(cloudKey.keyFingerprint);
      expect(retryUnlock.status.e2eeUnlocked).toBe(true);
      connSalt.close();

      // P2-2: Stale background `E2EE_PASSPHRASE_MISMATCH` after `authEpoch` increments does NOT pollute `lastError`!
      const dBg = join(root, 'p22-bg');
      await mkdir(dBg, { recursive: true });
      const stateBg = new CloudStateStore(join(dBg, 'cloud-state.json'), 'https://cloud.example.test', () => 1_384_500);
      let bgEpoch = 1;
      let bgLastError: string | undefined;
      let releasePullHold!: () => void;
      const pullHoldP = new Promise<void>((res) => { releasePullHold = res; });
      const wrongKey = await deriveE2eeKey('totally-different-passphrase');
      const badEnv = encryptE2eeEnvelope({
        payload: { generalPreferences: { customInstructions: 'BAD_PASS' } },
        key: wrongKey.key,
        kdfSaltBase64: wrongKey.kdfSaltBase64,
        keyFingerprint: wrongKey.keyFingerprint,
        revision: 1,
        deviceId: 'dev-other',
        now: 1_384_500
      });
      let pullNum = 0;
      const engineBg = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: new LocalProviderVault({ dataDir: dBg }),
        stateStore: stateBg,
        httpClient: {
          safeGetCloudSession: () => ({ user: { userId: 'u-bg' } }),
          calibrateClock: async () => 0,
          requestJson: async <T,>(req: { path: string }): Promise<T> => {
            if (req.path.startsWith('/v1/delta/pull')) {
              pullNum += 1;
              if (pullNum >= 3) {
                await pullHoldP;
                return {
                  latestSeq: 99,
                  hasMore: false,
                  items: [{ seq: 99, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_384_500, deviceId: 'dev-other', envelope: badEnv }],
                  events: []
                } as unknown as T;
              }
              return { latestSeq: 1, hasMore: false, items: [], events: [] } as unknown as T;
            }
            return { latestSeq: 1, itemAcks: [], eventAcks: [] } as unknown as T;
          }
        } as unknown as CloudHttpClient,
        isClosed: () => false,
        getAuthEpoch: () => bgEpoch,
        setLastError: (err) => { bgLastError = err; },
        ensureRelayConnected: async () => {},
        buildStatusSnapshot: async () => ({
          loggedIn: true, serverUrl: 'https://cloud.example.test', deviceId: stateBg.getDeviceId(),
          deviceName: 'BG', hostRelayEnabled: false, relayConnected: false, e2eeUnlocked: true,
          availableOAuthProviders: ['email'], devices: [], syncCursorSeq: 1, clockOffsetMs: 0, pendingOutboxCount: 0
        })
      });
      await engineBg.unlockSync({ passphrase: 'correct-bg-pass' });
      // Trigger gap pull via incoming delta frame (paused on `pullHoldP`), then bump `bgEpoch` (logout/switch) BEFORE releasing!
      engineBg.handleIncomingSyncDeltaFrame({
        type: 'sync.delta',
        serverTimeMs: 1_384_500,
        sourceDeviceId: 'dev-other',
        latestSeq: 99,
        items: [],
        events: []
      });
      await Promise.resolve();
      bgEpoch += 1;
      releasePullHold();
      await new Promise((r) => setTimeout(r, 20));
      expect(bgLastError).toBeUndefined();
    } finally {
      orch.close();
    }
  });
});
