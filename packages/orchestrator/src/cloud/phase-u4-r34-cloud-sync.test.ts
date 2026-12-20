import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AnchoredStateCard } from '@fugue/protocol';
import { ModelRegistry } from '@fugue/providers';
import {
  AgentSessionHost,
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalWorkspaceOrchestrator,
  OrchestratorStore
} from '../index.js';
import { LocalProviderVault } from '../provider-vault.js';
import { RuntimeSettingsStore } from '../runtime-config.js';
import { CloudConnector } from './cloud-connector.js';
import { applyIncomingLwwItem } from './delta-apply-items.js';
import { observeLocalStandaloneConversationEvent } from './delta-event-observer.js';
import { enqueueLocalStateDiffs, stageItemIfChanged, type DeltaOutboxBuffers } from './delta-local-diff.js';
import { scrubDeletedOutboxEntries } from './delta-outbox-scrub.js';
import { decryptAndApplyDeltaBatch } from './delta-transport.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './e2ee-helpers.js';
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
      createdAt: 1_390_000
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

describe('Phase U4 Blind Audit Round 34 Closure (3 P1 + P2-2)', () => {
  it('R34 P1-1: skipPostRenameMemoryApply & authEpoch/close guards protect Account B state, constructor self-heal & pre-auth metadata writes', async () => {
    const root = await makeTempDir('fugue-r34-p11-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      // Case A: Slow `metaWriteQueue` + `logout()` + immediate `verifyEmail(B)` + `unlockSync(B)` -> Account B cursor & LWW survive intact!
      const dirA = join(root, 'race-b-unlock');
      await mkdir(dirA, { recursive: true });
      const vaultA = new LocalProviderVault({ dataDir: dirA });
      const settingsA = new RuntimeSettingsStore({ dataDir: dirA, filePath: 'settings.json' });
      const keyB = await deriveE2eeKey('r34-pass-B');
      const envB = encryptE2eeEnvelope({
        payload: { generalPreferences: { customInstructions: 'ACCOUNT_B_SYNCED' } },
        key: keyB.key,
        kdfSaltBase64: keyB.kdfSaltBase64,
        keyFingerprint: keyB.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote-B',
        now: 1_390_100
      });
      const connA = new CloudConnector({
        dataDir: dirA,
        orchestrator: orch,
        providerVault: vaultA,
        runtimeSettings: settingsA,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_390_100,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
            const isB = parsed.email?.includes('userb');
            return { ok: true, status: 200, json: async () => makeSessionPayload(isB ? 'u-r34-B' : 'u-r34-A', parsed.email ?? 'a@example.test', isB ? 'B' : 'A'), text: async () => '{}' };
          }
          if (url.includes('/v1/delta/pull')) {
            const afterSeq = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
            if (afterSeq < 42) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  latestSeq: 42,
                  hasMore: false,
                  items: [{ seq: 42, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_390_100, deviceId: 'dev-remote-B', envelope: envB }],
                  events: []
                }),
                text: async () => '{}'
              };
            }
            return { ok: true, status: 200, json: async () => ({ latestSeq: 42, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_390_100, devices: [], latestSeq: 42, itemAcks: [], eventAcks: [] }), text: async () => '{}' };
        }
      });
      await connA.verifyEmail({ email: 'usera@example.test', code: '111111' });
      const stateA = (connA as unknown as { stateStore: CloudStateStore }).stateStore;
      const slowMetaP = stateA.persistMetadata((d) => { d.deviceName = 'SlowA'; });
      const logoutAP = connA.logout();
      await connA.verifyEmail({ email: 'userb@example.test', code: '222222' });
      const unlockBRes = await connA.unlockSync({ passphrase: 'r34-pass-B' });
      await Promise.all([slowMetaP, logoutAP]);
      expect(unlockBRes.status.syncCursorSeq).toBe(42);
      expect(stateA.current.syncCursorSeq).toBe(42);
      expect(stateA.current.lastAccountUserId).toBe('u-r34-B');
      expect(stateA.current.itemVersions['preference:general']?.calibratedTsMs).toBe(1_390_100);
      const diskA = JSON.parse(await readFile(join(dirA, 'cloud-state.json'), 'utf8'));
      expect(diskA.syncCursorSeq).toBe(42);
      expect(diskA.lastAccountUserId).toBe('u-r34-B');
      expect(diskA.itemVersions['preference:general']?.calibratedTsMs).toBe(1_390_100);
      connA.close();

      // Case B & C: Constructor split-brain self-heal respects `close()` (zero disk write) AND immediate `unlockSync()` (`skipPostRenameMemoryApply` keeps new cursor!)
      const dirHealClose = join(root, 'heal-close');
      await mkdir(dirHealClose, { recursive: true });
      const vHealClose = new LocalProviderVault({ dataDir: dirHealClose });
      await vHealClose.setCloudSession({ ...makeSessionPayload('u-hc-B', 'b@example.test', 'hcB'), serverUrl: 'https://cloud.example.test' });
      const seedSplit = {
        version: 2, deviceId: 'dev-hc', deviceName: 'HC', serverUrl: 'https://cloud.example.test',
        hostRelayEnabled: false, lastAccountUserId: 'u-hc-A', kdfSaltBase64: 'salt-hc-A',
        syncCursorSeq: 666, clockOffsetMs: 0, domainRevisions: {}, itemVersions: {}, itemDigests: {},
        syncedConversationIds: [], appliedEventIds: ['evt-hc']
      };
      await writeFile(join(dirHealClose, 'cloud-state.json'), JSON.stringify(seedSplit), 'utf8');
      const connHealClose = new CloudConnector({ dataDir: dirHealClose, orchestrator: orch, providerVault: vHealClose, defaultServerUrl: 'https://cloud.example.test', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }) });
      connHealClose.close();
      await new Promise((r) => setTimeout(r, 25));
      expect(JSON.parse(await readFile(join(dirHealClose, 'cloud-state.json'), 'utf8')).syncCursorSeq).toBe(666);

      // Case C: Constructor split-brain self-heal + immediate `unlockSync()` keeps `seq=25` in memory AND on disk!
      const dirHealUnlock = join(root, 'heal-unlock');
      await mkdir(dirHealUnlock, { recursive: true });
      const vHealUnlock = new LocalProviderVault({ dataDir: dirHealUnlock });
      await vHealUnlock.setCloudSession({ ...makeSessionPayload('u-hu-B', 'b@example.test', 'huB'), serverUrl: 'https://cloud.example.test' });
      await writeFile(join(dirHealUnlock, 'cloud-state.json'), JSON.stringify(seedSplit), 'utf8');
      const connHealUnlock = new CloudConnector({
        dataDir: dirHealUnlock,
        orchestrator: orch,
        providerVault: vHealUnlock,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_390_200,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes('/v1/delta/pull')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 25, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_390_200, devices: [], latestSeq: 25, itemAcks: [], eventAcks: [] }), text: async () => '{}' };
        }
      });
      const huRes = await connHealUnlock.unlockSync({ passphrase: 'hu-pass-B' });
      expect(huRes.status.syncCursorSeq).toBe(25);
      const huDisk = JSON.parse(await readFile(join(dirHealUnlock, 'cloud-state.json'), 'utf8'));
      expect(huDisk.syncCursorSeq).toBe(25);
      expect(huDisk.lastAccountUserId).toBe('u-hu-B');
      connHealUnlock.close();

      // Case D: `requestEmailCode` & `startOAuth` skip disk write after `close()`!
      const dirPreAuth = join(root, 'pre-auth-close');
      await mkdir(dirPreAuth, { recursive: true });
      await writeFile(join(dirPreAuth, 'cloud-state.json'), JSON.stringify({ ...seedSplit, lastAccountUserId: undefined, kdfSaltBase64: undefined, syncCursorSeq: 0, appliedEventIds: [], serverUrl: 'https://orig.example.test' }), 'utf8');
      const connPreAuth = new CloudConnector({
        dataDir: dirPreAuth,
        orchestrator: orch,
        providerVault: new LocalProviderVault({ dataDir: dirPreAuth }),
        defaultServerUrl: 'https://orig.example.test',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, authorizeUrl: 'https://oauth.test', state: 'st' }), text: async () => '{}' })
      });
      connPreAuth.close();
      await connPreAuth.requestEmailCode({ email: 'x@example.test', serverUrl: 'https://closed-req.example.test' }).catch(() => undefined);
      await connPreAuth.startOAuth({ provider: 'github', serverUrl: 'https://closed-oauth.example.test' }).catch(() => undefined);
      expect(JSON.parse(await readFile(join(dirPreAuth, 'cloud-state.json'), 'utf8')).serverUrl).toBe('https://orig.example.test');
    } finally {
      orch.close();
    }
  });

  it('R34 P1-2: rewindToMessage strips rewound messages from sync & realtime flush, realtime flush scrubs deleted offline conversations, observer re-checks agent post-await, and residual state sections are purged', async () => {
    const root = await makeTempDir('fugue-r34-p12-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    const host = new AgentSessionHost({ orchestrator: orch, modelRegistry: new ModelRegistry() });
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      let failPush = false;
      const uploadedItems: Array<{ itemKind: string; itemKey: string; deleted?: boolean }> = [];
      const uploadedEventIds: string[] = [];
      const conn = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_391_000,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-r34-p12', 'p12@example.test', 'p12'), text: async () => '{}' };
          }
          if (url.includes('/v1/delta/pull')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 1, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            if (failPush) return { ok: false, status: 500, json: async () => ({ error: 'offline' }), text: async () => 'offline' };
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              items?: Array<{ itemKind: string; itemKey: string; deleted?: boolean; calibratedTsMs: number; deviceId: string }>;
              events?: Array<{ eventId: string }>;
            };
            for (const it of body.items ?? []) uploadedItems.push({ itemKind: it.itemKind, itemKey: it.itemKey, ...(it.deleted ? { deleted: true } : {}) });
            for (const ev of body.events ?? []) uploadedEventIds.push(ev.eventId);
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
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_391_000, devices: [] }), text: async () => '{}' };
        }
      });
      await conn.verifyEmail({ email: 'p12@example.test', code: '111111' });
      await conn.unlockSync({ passphrase: 'r34-p12-pass' });

      // Case A: Active conversation with unpushed messages `m1` & `m2` -> `host.rewindToMessage(m2)` -> NEITHER realtime flush NOR `syncNow()` uploads `m2`!
      failPush = true;
      const convActive = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Rewind Chat', engineType: 'native', modelId: 'gpt-4.1' });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convActive.agentId,
        modelId: 'gpt-4.1',
        messages: [
          { id: 'msg-keep-1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'turn 1' }], createdAt: 1_391_100 },
          { id: 'msg-keep-1a', role: 'assistant', turnIndex: 1, blocks: [{ type: 'text', text: 'reply 1' }], createdAt: 1_391_101 },
          { id: 'msg-rewind-2', role: 'user', turnIndex: 2, blocks: [{ type: 'text', text: 'rewound prompt' }], createdAt: 1_391_102 }
        ]
      });
      await expect(conn.syncNow()).rejects.toThrow(/Cloud HTTP 500/);

      // Also create a second offline conversation, stage it into outbox during push failure, then DELETE it locally!
      const convOfflineDel = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Deleted Offline', engineType: 'native', modelId: 'gpt-4.1' });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convOfflineDel.agentId,
        modelId: 'gpt-4.1',
        messages: [{ id: 'msg-del-offline', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'gone' }], createdAt: 1_391_120 }]
      });
      await expect(conn.syncNow()).rejects.toThrow(/Cloud HTTP 500/);

      // Rewind `convActive` to `msg-rewind-2` (removes `msg-rewind-2` & emits `session.rewound`) AND delete `convOfflineDel`!
      await host.rewindToMessage({ projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: convActive.agentId, messageId: 'msg-rewind-2' });
      orch.deleteAgent(convOfflineDel.agentId);

      // Trigger realtime flush via a fresh message in a THIRD conversation (WITHOUT calling `syncNow()`!) -> `flushOutboxInternal` scrubs BOTH rewound `msg-rewind-2` AND deleted `convOfflineDel`!
      failPush = false;
      uploadedItems.length = 0;
      uploadedEventIds.length = 0;
      const convOther = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Trigger Realtime', engineType: 'native', modelId: 'gpt-4.1' });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convOther.agentId,
        modelId: 'gpt-4.1',
        messages: [{ id: 'msg-other-1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'trigger' }], createdAt: 1_391_200 }]
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convOther.agentId,
        runId: 'run-other-1',
        timestamp: 1_391_200,
        payload: { type: 'message.user', turn: 1, messageId: 'msg-other-1', text: 'trigger', source: 'user' }
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(uploadedEventIds).toContain('msg-keep-1');
      expect(uploadedEventIds).toContain('msg-other-1');
      expect(uploadedEventIds).not.toContain('msg-rewind-2');
      expect(uploadedEventIds).not.toContain('msg-del-offline');
      expect(uploadedItems.some((i) => i.itemKey.includes(convOfflineDel.agentId))).toBe(false);
      conn.close();

      // Case C: `delta-event-observer` deletes agent DURING `await loadCloudClearanceMaps` -> zero staging in `plan.updated` AND `run.finished`!
      const obsState = new CloudStateStore(join(root, 'obs-state.json'), 'https://cloud.example.test', () => 1_391_500);
      const obsOutbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      const obsAgent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Deleted Mid-Await', engineType: 'native', modelId: 'gpt-4.1' });
      let releaseObsGate!: () => void;
      const obsGateP = new Promise<void>((res) => { releaseObsGate = res; });
      observeLocalStandaloneConversationEvent(
        {
          isClosed: () => false,
          getSyncScope: () => ({ authEpoch: 1, userId: 'u-obs' }),
          orchestrator: orch,
          knowledge: { listCollections: async () => { await obsGateP; return []; } },
          stateStore: obsState,
          outbox: obsOutbox,
          activeStandaloneRunText: new Map([['run-obs-1', { agentId: obsAgent.agentId, text: 'streamed' }]]),
          flushRealtimeOutboxIfUnlocked: () => {}
        },
        {
          seq: 1,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: obsAgent.agentId,
          runId: 'run-obs-1',
          timestamp: 1_391_500,
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 }
          }
        }
      );
      await Promise.resolve();
      orch.deleteAgent(obsAgent.agentId); // Delete while `loadCloudClearanceMaps` is awaiting!
      releaseObsGate();
      await new Promise((r) => setTimeout(r, 20));
      expect(obsOutbox.pendingItemOutbox.size).toBe(0);
      expect(obsOutbox.pendingEventOutbox).toHaveLength(0);

      // Case D: Residual pending section key `card:<syncedDeletedId>:goal` is purged on delete even when conversation WAS synced!
      obsState.current.syncedConversationIds = ['conv-synced-deleted'];
      obsOutbox.pendingItemOutbox.set('conversation_state:card:conv-synced-deleted:goal', {
        itemKind: 'conversation_state',
        itemKey: 'card:conv-synced-deleted:goal',
        calibratedTsMs: 1_391_600,
        deviceId: obsState.getDeviceId(),
        payload: { conversationId: 'conv-synced-deleted', value: ['stale section'] },
        digest: 'dig-sec'
      });
      const scrubRes = scrubDeletedOutboxEntries({ orchestrator: orch, stateStore: obsState, outbox: obsOutbox });
      expect(obsOutbox.pendingItemOutbox.has('conversation_state:card:conv-synced-deleted:goal')).toBe(false);
      expect(scrubRes.ackedDeletedConvIds.has('conv-synced-deleted')).toBe(true);
    } finally {
      host.close();
      orch.close();
    }
  });

  it('R34 P1-3 & P2-2: partial remote whole card preserves offline section digest, local whole-card staging exceeds section timestamps, proactive-refresh 401 uses activeSession, and Pass 1 failure leaves memory salt clean', async () => {
    const root = await makeTempDir('fugue-r34-p13-p22-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const stateStore = new CloudStateStore(join(root, 'cloud-state.json'), 'https://cloud.example.test', () => 1_000);
      const agent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Partial Card', engineType: 'native', modelId: 'gpt-4.1' });
      const key1 = await deriveE2eeKey('r34-pass-1');
      const dummyEnv = encryptE2eeEnvelope({
        payload: {},
        key: key1.key,
        kdfSaltBase64: key1.kdfSaltBase64,
        keyFingerprint: key1.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote',
        now: 1_000
      });

      // P1-3 Case A: Remote PARTIAL whole card (only 2 sections) does NOT mask unpushed offline edit in `next_steps`!
      const ackedCard = makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N1'] });
      stateStore.current.itemDigests[`conversation_state:card:${agent.agentId}`] = computePayloadDigest({ conversationId: agent.agentId, card: ackedCard });
      let diskCard: AnchoredStateCard | undefined = makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N2_OFFLINE_EDIT'] });
      const anchors = {
        loadStateCard: async () => diskCard,
        saveStateCard: async (_p: string, _a: string, c: AnchoredStateCard) => { diskCard = c; },
        deleteStateCard: async () => { diskCard = undefined; }
      };
      const outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outbox.pendingItemOutbox },
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}`, calibratedTsMs: 1_500, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: agent.agentId, card: { compactionGeneration: 1, slot1_goalAndHardConstraintsRef: ['G2_PARTIAL'], slot2_architecturalConsensus: ['C2_PARTIAL'] } }
      );
      expect(diskCard?.slot1_goalAndHardConstraintsRef).toEqual(['G2_PARTIAL']);
      expect(diskCard?.slot7_pendingNextSteps).toEqual(['N2_OFFLINE_EDIT']);
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors, stateStore, outbox });
      const stagedWhole = outbox.pendingItemOutbox.get(`conversation_state:card:${agent.agentId}`);
      expect(stagedWhole).toBeDefined();
      expect(JSON.stringify(stagedWhole?.payload)).toContain('N2_OFFLINE_EDIT');

      // P1-3 Case B: Local whole-card staging (edit AND delete) exceeds remote section timestamp `T=5_000` AND pending section `T=6_000`!
      stateStore.current.itemVersions[`conversation_state:card:${agent.agentId}:focus`] = { calibratedTsMs: 5_000, deviceId: 'dev-remote' };
      outbox.pendingItemOutbox.clear();
      stageItemIfChanged(stateStore, outbox, 'conversation_state', `card:${agent.agentId}`, { conversationId: agent.agentId, card: makeCard({ slot6_currentActiveFocus: 'F2' }) });
      expect(outbox.pendingItemOutbox.get(`conversation_state:card:${agent.agentId}`)?.calibratedTsMs).toBeGreaterThan(5_000);

      outbox.pendingItemOutbox.set(`conversation_state:card:${agent.agentId}:goal`, {
        itemKind: 'conversation_state',
        itemKey: `card:${agent.agentId}:goal`,
        calibratedTsMs: 6_000,
        deviceId: stateStore.getDeviceId(),
        payload: { conversationId: agent.agentId, value: ['G6000'] },
        digest: 'dig-6000'
      });
      stageItemIfChanged(stateStore, outbox, 'conversation_state', `card:${agent.agentId}`, { conversationId: agent.agentId, deleted: true }, { deleted: true });
      expect(outbox.pendingItemOutbox.get(`conversation_state:card:${agent.agentId}`)?.calibratedTsMs).toBeGreaterThan(6_000);

      // P2-2 Case A: `CloudHttpClient.requestJson()` proactive refresh `R1 -> R2` followed by 401 passes `R2` (NOT stale `R1`!) to second refresh!
      const httpDir = join(root, 'p22-http');
      await mkdir(httpDir, { recursive: true });
      const httpVault = new LocalProviderVault({ dataDir: httpDir });
      const httpState = new CloudStateStore(join(httpDir, 'cloud-state.json'), 'https://cloud.example.test', () => 2_000);
      await httpVault.setCloudSession({ ...makeSessionPayload('u-p22', 'p22@example.test', '1', 2_000), serverUrl: 'https://cloud.example.test' });
      const seenRefreshTokens: string[] = [];
      let apiAttempts = 0;
      const httpClient = new CloudHttpClient({
        providerVault: httpVault,
        stateStore: httpState,
        nowFn: () => 2_000,
        isClosed: () => false,
        getAuthEpoch: () => 1,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/refresh')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as { refreshToken: string };
            seenRefreshTokens.push(body.refreshToken);
            const nextSuffix = body.refreshToken === 'ref-1' ? '2' : '3';
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-p22', 'p22@example.test', nextSuffix), text: async () => '{}' };
          }
          apiAttempts += 1;
          if (apiAttempts === 1) {
            return { ok: false, status: 401, json: async () => ({ error: 'expired_t2' }), text: async () => 'expired_t2' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' };
        }
      });
      const resOk = await httpClient.requestJson<{ ok: boolean }>({ path: '/v1/data', method: 'GET', authenticated: true });
      expect(resOk.ok).toBe(true);
      expect(seenRefreshTokens).toEqual(['ref-1', 'ref-2']);

      // P2-2 Case B: `decryptAndApplyDeltaBatch` Pass 1 item #1 adopts salt S2, item #2 fails -> `setUnlockedE2ee` NEVER called (memory salt stays S1)!
      const keyS2 = await deriveE2eeKey('r34-pass-1'); // Same passphrase, different random salt S2!
      const wrongKey = await deriveE2eeKey('wrong-pass-r34');
      let setUnlockedCalls = 0;
      await expect(
        decryptAndApplyDeltaBatch(
          {
            isClosed: () => false,
            getUnlockedE2ee: () => ({ passphrase: 'r34-pass-1', ...key1 }),
            setUnlockedE2ee: () => { setUnlockedCalls += 1; },
            applyItemsCtx: { orchestrator: orch, providerVault: vault, stateStore, pendingItemOutbox: new Map() },
            applyEventsCtx: { orchestrator: orch, stateStore }
          },
          [
            {
              seq: 10,
              itemKind: 'preference',
              itemKey: 'general',
              calibratedTsMs: 2_000,
              deviceId: 'dev-remote',
              envelope: encryptE2eeEnvelope({
                payload: { generalPreferences: { customInstructions: 'OK_S2' } },
                key: keyS2.key,
                kdfSaltBase64: keyS2.kdfSaltBase64,
                keyFingerprint: keyS2.keyFingerprint,
                revision: 1,
                deviceId: 'dev-remote',
                now: 2_000
              })
            },
            {
              seq: 11,
              itemKind: 'preference',
              itemKey: 'permissions',
              calibratedTsMs: 2_001,
              deviceId: 'dev-remote',
              envelope: encryptE2eeEnvelope({
                payload: { permissionPolicy: { mode: 'ask' } },
                key: wrongKey.key,
                kdfSaltBase64: wrongKey.kdfSaltBase64,
                keyFingerprint: wrongKey.keyFingerprint,
                revision: 1,
                deviceId: 'dev-remote',
                now: 2_001
              })
            }
          ],
          []
        )
      ).rejects.toThrow(/E2EE_PASSPHRASE_MISMATCH/);
      expect(setUnlockedCalls).toBe(0);
    } finally {
      orch.close();
    }
  });
});
