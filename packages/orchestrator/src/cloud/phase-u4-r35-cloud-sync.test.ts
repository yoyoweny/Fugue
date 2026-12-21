import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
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
import { SYNC_MUTATION_RPC_METHODS } from '../gateway/types.js';
import { LocalProviderVault } from '../provider-vault.js';
import { RuntimeSettingsStore } from '../runtime-config.js';
import { CloudConnector } from './cloud-connector.js';
import { applyIncomingLwwItem } from './delta-apply-items.js';
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './delta-local-diff.js';
import { sanitizeStateCardForCloudSync } from './delta-state-plan.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './e2ee-helpers.js';
import { CloudHttpClient } from './http-client.js';
import { runLegacyDomainSync } from './legacy-domain-sync.js';
import { CloudStateStore } from './state-store.js';
import { computePayloadDigest, type CloudFetchLike, type UnlockedE2eeState } from './types.js';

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
      createdAt: 1_400_000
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
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('Phase U4 Blind Audit Round 35 Closure (3 P1 + 2 P2)', () => {
  it('R35 P1-1: flushRealtimeOutboxIfUnlocked scrubs live meta/state/plan of deleted synced conversation and pushes deletion tombstones + conversation.deleted', async () => {
    const root = await makeTempDir('fugue-r35-p11-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    const cards = new Map<string, AnchoredStateCard>();
    const anchors = {
      loadStateCard: async (_p: string, agentId: string) => cards.get(agentId),
      saveStateCard: async (_p: string, agentId: string, card: AnchoredStateCard) => { cards.set(agentId, card); },
      deleteStateCard: async (_p: string, agentId: string) => { cards.delete(agentId); }
    };
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const runtimeSettings = new RuntimeSettingsStore({ dataDir: root });
      let failPush = false;
      const pushedItems: Array<{ itemKind: string; itemKey: string; deleted?: boolean }> = [];
      const pushedEvents: Array<{ eventId: string; conversationId: string; eventType: string }> = [];
      let resolveRealtimePush: (() => void) | undefined;

      const conn = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        runtimeSettings,
        anchors,
        defaultServerUrl: 'https://cloud.example.test',
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-p11', 'p11@example.test', 'p11'), text: async () => '{}' };
          }
          if (url.includes('/v1/delta/pull')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 1, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            if (failPush) {
              return { ok: false, status: 500, json: async () => ({ error: 'offline' }), text: async () => 'offline' };
            }
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              items?: Array<{ itemKind: string; itemKey: string; deleted?: boolean; calibratedTsMs: number; deviceId: string }>;
              events?: Array<{ eventId: string; conversationId: string; eventType: string }>;
            };
            for (const it of body.items ?? []) pushedItems.push({ itemKind: it.itemKind, itemKey: it.itemKey, deleted: it.deleted });
            for (const ev of body.events ?? []) pushedEvents.push({ eventId: ev.eventId, conversationId: ev.conversationId, eventType: ev.eventType });
            resolveRealtimePush?.();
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
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_401_000, devices: [] }), text: async () => '{}' };
        }
      });

      await conn.verifyEmail({ email: 'p11@example.test', code: '111111' });
      await conn.unlockSync({ passphrase: 'r35-p11-pass' });

      // 1. Create and sync `convSynced` (meta + state + plan all ACKed -> `wasAcked === true`).
      const convSynced = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Synced Chat v1',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      cards.set(convSynced.agentId, makeCard({ slot1_goalAndHardConstraintsRef: ['G1'] }));
      orch.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: convSynced.agentId,
        title: 'Plan v1',
        awaitingApproval: false,
        updatedAt: 1_401_050,
        steps: [{ id: 's1', title: 'Step 1', status: 'pending' }]
      });
      await conn.syncNow();

      // 2. Go offline, modify meta/state/plan of `convSynced` and enqueue LIVE items into `pendingItemOutbox`.
      failPush = true;
      orch.updateAgentConfig({ agentId: convSynced.agentId, displayName: 'Offline Secret Title' });
      cards.set(convSynced.agentId, makeCard({ slot1_goalAndHardConstraintsRef: ['OFFLINE_SECRET_CARD'] }));
      orch.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: convSynced.agentId,
        title: 'Offline Secret Plan',
        awaitingApproval: false,
        updatedAt: 1_401_100,
        steps: [{ id: 's1', title: 'Secret Step', status: 'in_progress' }]
      });
      await expect(conn.syncNow()).rejects.toThrow(/Cloud HTTP 500/);

      // 3. Delete `convSynced` locally (no `syncNow()`!).
      orch.deleteAgent(convSynced.agentId);
      cards.delete(convSynced.agentId);

      // 4. Reconnect and trigger ONLY `flushRealtimeOutboxIfUnlocked()` via an unrelated conversation message.
      failPush = false;
      pushedItems.length = 0;
      pushedEvents.length = 0;
      const realtimePushedP = new Promise<void>((res) => { resolveRealtimePush = res; });
      const convTrigger = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Trigger Chat',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convTrigger.agentId,
        modelId: 'gpt-4.1',
        messages: [{ id: 'msg-trigger-1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'hi' }], createdAt: 1_401_200 }]
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convTrigger.agentId,
        runId: 'run-trigger-1',
        timestamp: 1_401_200,
        payload: { type: 'message.user', turn: 1, messageId: 'msg-trigger-1', text: 'hi', source: 'user' }
      });
      await realtimePushedP;
      await new Promise((r) => setTimeout(r, 20));

      // ZERO live items uploaded for deleted `convSynced`.
      const convItems = pushedItems.filter(
        (i) => i.itemKey === convSynced.agentId || i.itemKey.includes(convSynced.agentId)
      );
      expect(convItems.some((i) => i.deleted !== true)).toBe(false);

      // Deletion tombstones ARE uploaded for meta, state, plan + `conversation.deleted` event.
      expect(convItems.some((i) => i.itemKind === 'conversation_meta' && i.itemKey === convSynced.agentId && i.deleted === true)).toBe(true);
      expect(convItems.some((i) => i.itemKind === 'conversation_state' && i.itemKey === `card:${convSynced.agentId}` && i.deleted === true)).toBe(true);
      expect(convItems.some((i) => i.itemKind === 'conversation_plan' && i.itemKey === `plan:${convSynced.agentId}` && i.deleted === true)).toBe(true);
      expect(pushedEvents.some((e) => e.conversationId === convSynced.agentId && e.eventType === 'conversation.deleted')).toBe(true);
      conn.close();
    } finally {
      orch.close();
    }
  });

  it('R35 P1-2: session.rewindToMessage scrubs pre-rewind conversation_state from outbox on realtime flush and is registered in SYNC_MUTATION_RPC_METHODS', async () => {
    expect(SYNC_MUTATION_RPC_METHODS.has('session.rewindToMessage')).toBe(true);

    const root = await makeTempDir('fugue-r35-p12-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    const host = new AgentSessionHost({ orchestrator: orch, modelRegistry: new ModelRegistry() });
    const cards = new Map<string, AnchoredStateCard>();
    const anchors = {
      loadStateCard: async (_p: string, agentId: string) => cards.get(agentId),
      saveStateCard: async (_p: string, agentId: string, card: AnchoredStateCard) => { cards.set(agentId, card); },
      deleteStateCard: async (_p: string, agentId: string) => { cards.delete(agentId); }
    };
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const runtimeSettings = new RuntimeSettingsStore({ dataDir: root });
      let failPush = false;
      const pushedItems: Array<{ itemKind: string; itemKey: string; deleted?: boolean }> = [];
      const pushedEventIds: string[] = [];
      let resolveRealtimePush: (() => void) | undefined;

      const conn = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        runtimeSettings,
        anchors,
        defaultServerUrl: 'https://cloud.example.test',
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-p12', 'p12@example.test', 'p12'), text: async () => '{}' };
          }
          if (url.includes('/v1/delta/pull')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 1, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            if (failPush) {
              return { ok: false, status: 500, json: async () => ({ error: 'offline' }), text: async () => 'offline' };
            }
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              items?: Array<{ itemKind: string; itemKey: string; deleted?: boolean; calibratedTsMs: number; deviceId: string }>;
              events?: Array<{ eventId: string }>;
            };
            for (const it of body.items ?? []) pushedItems.push({ itemKind: it.itemKind, itemKey: it.itemKey, deleted: it.deleted });
            for (const ev of body.events ?? []) pushedEventIds.push(ev.eventId);
            resolveRealtimePush?.();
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
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_402_000, devices: [] }), text: async () => '{}' };
        }
      });

      await conn.verifyEmail({ email: 'p12@example.test', code: '111111' });
      await conn.unlockSync({ passphrase: 'r35-p12-pass' });

      // Offline Turn 2 completes -> `conversation_state:card:<id>` & Turn 2 messages sit in `pendingItemOutbox` / `pendingEventOutbox`.
      failPush = true;
      const convRw = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Rewind Card Chat',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convRw.agentId,
        modelId: 'gpt-4.1',
        messages: [
          { id: 'msg-rw-t1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 't1' }], createdAt: 1_402_100 },
          { id: 'msg-rw-t1a', role: 'assistant', turnIndex: 1, blocks: [{ type: 'text', text: 'a1' }], createdAt: 1_402_101 },
          { id: 'msg-rw-t2', role: 'user', turnIndex: 2, blocks: [{ type: 'text', text: 't2 secret' }], createdAt: 1_402_102 },
          { id: 'msg-rw-t2a', role: 'assistant', turnIndex: 2, blocks: [{ type: 'text', text: 'a2 secret' }], createdAt: 1_402_103 }
        ]
      });
      cards.set(convRw.agentId, makeCard({ coveredThroughTurn: 2, slot1_goalAndHardConstraintsRef: ['PRE_REWIND_SECRET'] }));
      await expect(conn.syncNow()).rejects.toThrow(/Cloud HTTP 500/);

      // Rewind to Turn 2 (emits `session.rewound` & deletes disk StateCard).
      await host.rewindToMessage({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convRw.agentId,
        messageId: 'msg-rw-t2'
      });
      cards.delete(convRw.agentId);

      // Reconnect and trigger ONLY realtime flush via another conversation (NO `syncNow()`).
      failPush = false;
      pushedItems.length = 0;
      pushedEventIds.length = 0;
      const realtimePushedP = new Promise<void>((res) => { resolveRealtimePush = res; });
      const convOther = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Other Chat',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convOther.agentId,
        modelId: 'gpt-4.1',
        messages: [{ id: 'msg-other-rw', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'ping' }], createdAt: 1_402_200 }]
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convOther.agentId,
        runId: 'run-other-rw',
        timestamp: 1_402_200,
        payload: { type: 'message.user', turn: 1, messageId: 'msg-other-rw', text: 'ping', source: 'user' }
      });
      await realtimePushedP;
      await new Promise((r) => setTimeout(r, 20));

      // ZERO pre-rewind `conversation_state` items or rewound Turn 2 messages uploaded!
      expect(pushedItems.some((i) => i.itemKind === 'conversation_state' && i.itemKey.includes(convRw.agentId))).toBe(false);
      expect(pushedEventIds).not.toContain('msg-rw-t2');
      expect(pushedEventIds).not.toContain('msg-rw-t2a');
      expect(pushedEventIds).toContain('msg-other-rw');
      conn.close();
    } finally {
      host.close();
      orch.close();
    }
  });

  it('R35 P1-3: remote whole-card tombstone (deleted && !section) and section tombstone (deleted && section) never mask unpushed offline StateCard edits', async () => {
    const root = await makeTempDir('fugue-r35-p13-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const key = await deriveE2eeKey('r35-p13-pass');
      const dummyEnv = encryptE2eeEnvelope({
        payload: {},
        key: key.key,
        kdfSaltBase64: key.kdfSaltBase64,
        keyFingerprint: key.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote',
        now: 1_500
      });

      // Case A (`deleted && !section`): Remote whole-card tombstone at T=1500 hits local newer section `goal` (T=2000) containing unpushed offline edit.
      const stateA = new CloudStateStore(join(root, 'state-a.json'), 'https://cloud.example.test', () => 2_100);
      const agentA = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Card A', engineType: 'native', modelId: 'gpt-4.1' });
      const wholeCompA = `conversation_state:card:${agentA.agentId}`;
      const ackedCardA = sanitizeStateCardForCloudSync(makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N1'] }), generalWs);
      stateA.current.itemVersions[wholeCompA] = { calibratedTsMs: 1_000, deviceId: 'dev-local' };
      stateA.current.itemVersions[`${wholeCompA}:goal`] = { calibratedTsMs: 2_000, deviceId: 'dev-local' };
      stateA.current.itemDigests[wholeCompA] = computePayloadDigest({ conversationId: agentA.agentId, card: ackedCardA });
      let diskCardA: AnchoredStateCard | undefined = makeCard({
        slot1_goalAndHardConstraintsRef: ['G1_OFFLINE_EDIT'],
        slot7_pendingNextSteps: ['N1']
      });
      const anchorsA = {
        loadStateCard: async () => diskCardA,
        saveStateCard: async (_p: string, _a: string, c: AnchoredStateCard) => { diskCardA = c; },
        deleteStateCard: async () => { diskCardA = undefined; }
      };
      const outboxA: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors: anchorsA, stateStore: stateA, pendingItemOutbox: outboxA.pendingItemOutbox },
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${agentA.agentId}`, calibratedTsMs: 1_500, deviceId: 'dev-remote', deleted: true, envelope: dummyEnv },
        { conversationId: agentA.agentId, deleted: true }
      );
      expect(diskCardA?.slot1_goalAndHardConstraintsRef).toEqual(['G1_OFFLINE_EDIT']);
      expect(diskCardA?.slot7_pendingNextSteps).toEqual([]);
      expect(stateA.current.itemDigests[wholeCompA]).toBe('__dirty__');
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors: anchorsA, stateStore: stateA, outbox: outboxA });
      const stagedA = outboxA.pendingItemOutbox.get(wholeCompA);
      expect(stagedA).toBeDefined();
      expect(stagedA!.deleted).toBeUndefined();
      expect(stagedA!.calibratedTsMs).toBeGreaterThan(2_000);
      expect((stagedA!.payload as { card: AnchoredStateCard }).card.slot1_goalAndHardConstraintsRef).toEqual(['G1_OFFLINE_EDIT']);

      // Case B (`deleted && section`): Remote section delete (`goal` at T=2500) hits disk card with unpushed offline edit on `next_steps`.
      const stateB = new CloudStateStore(join(root, 'state-b.json'), 'https://cloud.example.test', () => 2_600);
      const agentB = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Card B', engineType: 'native', modelId: 'gpt-4.1' });
      const wholeCompB = `conversation_state:card:${agentB.agentId}`;
      const ackedCardB = sanitizeStateCardForCloudSync(makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N1'] }), generalWs);
      stateB.current.itemVersions[wholeCompB] = { calibratedTsMs: 1_000, deviceId: 'dev-local' };
      stateB.current.itemDigests[wholeCompB] = computePayloadDigest({ conversationId: agentB.agentId, card: ackedCardB });
      let diskCardB: AnchoredStateCard | undefined = makeCard({
        slot1_goalAndHardConstraintsRef: ['G1'],
        slot7_pendingNextSteps: ['N2_OFFLINE_EDIT']
      });
      const anchorsB = {
        loadStateCard: async () => diskCardB,
        saveStateCard: async (_p: string, _a: string, c: AnchoredStateCard) => { diskCardB = c; },
        deleteStateCard: async () => { diskCardB = undefined; }
      };
      const outboxB: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors: anchorsB, stateStore: stateB, pendingItemOutbox: outboxB.pendingItemOutbox },
        { seq: 2, itemKind: 'conversation_state', itemKey: `card:${agentB.agentId}:goal`, calibratedTsMs: 2_500, deviceId: 'dev-remote', deleted: true, envelope: dummyEnv },
        { conversationId: agentB.agentId, deleted: true }
      );
      expect(diskCardB?.slot1_goalAndHardConstraintsRef).toEqual([]);
      expect(diskCardB?.slot7_pendingNextSteps).toEqual(['N2_OFFLINE_EDIT']);
      expect(stateB.current.itemDigests[`${wholeCompB}:goal`]).toBeUndefined();
      expect(stateB.current.itemDigests[wholeCompB]).toBe('__dirty__');
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors: anchorsB, stateStore: stateB, outbox: outboxB });
      const stagedB = outboxB.pendingItemOutbox.get(wholeCompB);
      expect(stagedB).toBeDefined();
      expect((stagedB!.payload as { card: AnchoredStateCard }).card.slot7_pendingNextSteps).toEqual(['N2_OFFLINE_EDIT']);

      // Case C (Clean `deleted && section`): When disk matches ACK and outbox has no pending whole card, digest advances cleanly with 0 echo-push.
      const stateC = new CloudStateStore(join(root, 'state-c.json'), 'https://cloud.example.test', () => 2_700);
      const agentC = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Card C', engineType: 'native', modelId: 'gpt-4.1' });
      const wholeCompC = `conversation_state:card:${agentC.agentId}`;
      const ackedCardC = sanitizeStateCardForCloudSync(makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N1'] }), generalWs);
      stateC.current.itemVersions[wholeCompC] = { calibratedTsMs: 1_000, deviceId: 'dev-local' };
      stateC.current.itemDigests[wholeCompC] = computePayloadDigest({ conversationId: agentC.agentId, card: ackedCardC });
      let diskCardC: AnchoredStateCard | undefined = ackedCardC;
      const anchorsC = {
        loadStateCard: async () => diskCardC,
        saveStateCard: async (_p: string, _a: string, c: AnchoredStateCard) => { diskCardC = c; },
        deleteStateCard: async () => { diskCardC = undefined; }
      };
      const outboxC: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors: anchorsC, stateStore: stateC, pendingItemOutbox: outboxC.pendingItemOutbox },
        { seq: 3, itemKind: 'conversation_state', itemKey: `card:${agentC.agentId}:goal`, calibratedTsMs: 2_500, deviceId: 'dev-remote', deleted: true, envelope: dummyEnv },
        { conversationId: agentC.agentId, deleted: true }
      );
      expect(stateC.current.itemDigests[wholeCompC]).toBe(computePayloadDigest({ conversationId: agentC.agentId, card: diskCardC! }));
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors: anchorsC, stateStore: stateC, outbox: outboxC });
      expect(outboxC.pendingItemOutbox.has(wholeCompC)).toBe(false);

      // Case D (Clean `deleted && !section` with newer ACKed section): Digest advances cleanly with 0 echo-push.
      const stateD = new CloudStateStore(join(root, 'state-d.json'), 'https://cloud.example.test', () => 2_800);
      const agentD = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Card D', engineType: 'native', modelId: 'gpt-4.1' });
      const wholeCompD = `conversation_state:card:${agentD.agentId}`;
      const ackedCardD = sanitizeStateCardForCloudSync(makeCard({ slot1_goalAndHardConstraintsRef: ['G1'], slot7_pendingNextSteps: ['N1'] }), generalWs);
      stateD.current.itemVersions[wholeCompD] = { calibratedTsMs: 1_000, deviceId: 'dev-local' };
      stateD.current.itemVersions[`${wholeCompD}:goal`] = { calibratedTsMs: 2_000, deviceId: 'dev-local' };
      stateD.current.itemDigests[wholeCompD] = computePayloadDigest({ conversationId: agentD.agentId, card: ackedCardD });
      let diskCardD: AnchoredStateCard | undefined = ackedCardD;
      const anchorsD = {
        loadStateCard: async () => diskCardD,
        saveStateCard: async (_p: string, _a: string, c: AnchoredStateCard) => { diskCardD = c; },
        deleteStateCard: async () => { diskCardD = undefined; }
      };
      const outboxD: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors: anchorsD, stateStore: stateD, pendingItemOutbox: outboxD.pendingItemOutbox },
        { seq: 4, itemKind: 'conversation_state', itemKey: `card:${agentD.agentId}`, calibratedTsMs: 1_500, deviceId: 'dev-remote', deleted: true, envelope: dummyEnv },
        { conversationId: agentD.agentId, deleted: true }
      );
      expect(stateD.current.itemDigests[wholeCompD]).toBe(computePayloadDigest({ conversationId: agentD.agentId, card: diskCardD! }));
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors: anchorsD, stateStore: stateD, outbox: outboxD });
      expect(outboxD.pendingItemOutbox.has(wholeCompD)).toBe(false);
    } finally {
      orch.close();
    }
  });

  it('R35 P2-1 & P2-2: runLegacyDomainSync commits unlocked E2EE atomically after Pass 1, and requestEmailCode/startOAuth fail fast with CLOUD_CLOSED and 0 HTTP calls after close()', async () => {
    const root = await makeTempDir('fugue-r35-p2-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      await vault.setCloudSession({ serverUrl: 'https://cloud.example.test', ...makeSessionPayload('u-p2', 'p2@example.test', 'p2') });

      // P2-1: Legacy Pass 1 Domain #1 decrypts under new salt, Domain #2 fails -> memory salt/keyFingerprint stays untouched!
      const key1 = await deriveE2eeKey('r35-legacy-pass');
      const key2 = await deriveE2eeKey('r35-legacy-pass'); // fresh random salt
      const wrongKey = await deriveE2eeKey('wrong-passphrase');
      expect(key2.kdfSaltBase64).not.toBe(key1.kdfSaltBase64);

      const envDomain1 = encryptE2eeEnvelope({
        payload: { accounts: {}, models: {} },
        key: key2.key,
        kdfSaltBase64: key2.kdfSaltBase64,
        keyFingerprint: key2.keyFingerprint,
        revision: 2,
        deviceId: 'dev-remote',
        now: 1_403_000
      });
      const envDomain2Corrupt = encryptE2eeEnvelope({
        payload: { theme: 'dark' },
        key: wrongKey.key,
        kdfSaltBase64: wrongKey.kdfSaltBase64,
        keyFingerprint: wrongKey.keyFingerprint,
        revision: 2,
        deviceId: 'dev-remote',
        now: 1_403_001
      });

      const legacyState = new CloudStateStore(join(root, 'legacy-state.json'), 'https://cloud.example.test', () => 1_403_100);
      const legacyHttp = new CloudHttpClient({
        providerVault: vault,
        stateStore: legacyState,
        nowFn: () => 1_403_100,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/sync')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                items: {
                  providers_and_models: envDomain1,
                  preferences: envDomain2Corrupt
                }
              }),
              text: async () => '{}'
            };
          }
          return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
        }
      });
      let memUnlocked: UnlockedE2eeState = {
        passphrase: 'r35-legacy-pass',
        key: key1.key,
        kdfSaltBase64: key1.kdfSaltBase64,
        keyFingerprint: key1.keyFingerprint
      };
      let setCalls = 0;
      await expect(
        runLegacyDomainSync({
          stateStore: legacyState,
          httpClient: legacyHttp,
          snapshotCtx: { orchestrator: orch, providerVault: vault },
          outbox: { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() },
          getUnlockedE2ee: () => memUnlocked,
          setUnlockedE2ee: (next) => { setCalls += 1; memUnlocked = next; },
          setLastError: () => {},
          buildStatusSnapshot: async () => { throw new Error('unused'); }
        })
      ).rejects.toThrow();
      expect(setCalls).toBe(0);
      expect(memUnlocked.kdfSaltBase64).toBe(key1.kdfSaltBase64);
      expect(memUnlocked.keyFingerprint).toBe(key1.keyFingerprint);

      // P2-2: `requestEmailCode()` & `startOAuth()` after `close()` throw `CLOUD_CLOSED` with 0 HTTP calls and no disk mutation!
      const closedDir = join(root, 'closed-auth');
      await mkdir(closedDir, { recursive: true });
      const closedVault = new LocalProviderVault({ dataDir: closedDir });
      let httpCalls = 0;
      const countingFetch: CloudFetchLike = async () => {
        httpCalls += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true, authorizeUrl: 'https://auth.example.test' }), text: async () => '{}' };
      };
      const conn = new CloudConnector({
        dataDir: closedDir,
        orchestrator: orch,
        providerVault: closedVault,
        defaultServerUrl: 'https://initial.example.test',
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: countingFetch
      });
      conn.close();
      await expect(
        conn.requestEmailCode({ email: 'closed@example.test', serverUrl: 'https://mutated.example.test' })
      ).rejects.toThrow(/CLOUD_CLOSED/);
      await expect(
        conn.startOAuth({ provider: 'github', serverUrl: 'https://mutated.example.test' })
      ).rejects.toThrow(/CLOUD_CLOSED/);
      expect(httpCalls).toBe(0);
      const persistedRaw = await readFile(join(closedDir, 'cloud-state.json'), 'utf8').catch(() => undefined);
      if (persistedRaw) {
        expect(JSON.parse(persistedRaw).serverUrl).not.toBe('https://mutated.example.test');
      }
    } finally {
      orch.close();
    }
  });
});
