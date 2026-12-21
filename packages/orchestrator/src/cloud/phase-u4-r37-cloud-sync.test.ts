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
import { SkillsManager } from '../skills-manager.js';
import { CloudConnector } from './cloud-connector.js';
import { applyIncomingConversationEvent } from './delta-apply-events.js';
import { applyIncomingLwwItem } from './delta-apply-items.js';
import { observeLocalStandaloneConversationEvent } from './delta-event-observer.js';
import {
  enqueueLocalStateDiffs,
  stageConversationEvent,
  stageItemIfChanged,
  type DeltaOutboxBuffers
} from './delta-local-diff.js';
import { scrubDeletedOutboxEntries, stageDeletedConversationTombstones } from './delta-outbox-scrub.js';
import { decryptAndApplyDeltaBatch } from './delta-transport.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './e2ee-helpers.js';
import { CloudStateStore } from './state-store.js';
import { MAX_DELETED_CONVERSATION_IDS } from './types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

describe('Phase U4 S1 + S2 Simplification (Whole-Card StateCard LWW + Permanent deletedConversationIds)', () => {
  it('S1(a): rejects inbound sectioned keys (card:<id>:<sec>) without blocking sync cursor and prunes legacy section keys on cloud-state.json load', async () => {
    const root = await makeTempDir('fugue-s1-reject-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const stateFile = join(root, 'cloud-state.json');
      await writeFile(
        stateFile,
        JSON.stringify({
          version: 2,
          deviceId: 'dev_legacy_cleanup',
          deviceName: 'Test',
          serverUrl: 'https://cloud.example.test',
          hostRelayEnabled: false,
          domainRevisions: {},
          syncCursorSeq: 10,
          clockOffsetMs: 0,
          itemVersions: {
            'conversation_state:card:conv-1': { calibratedTsMs: 1_000, deviceId: 'dev_a' },
            'conversation_state:card:conv-1:goal': { calibratedTsMs: 1_100, deviceId: 'dev_a' },
            'conversation_state:card:conv-1:focus': { calibratedTsMs: 1_200, deviceId: 'dev_a' }
          },
          itemDigests: {
            'conversation_state:card:conv-1': 'keep-whole-digest',
            'conversation_state:card:conv-1:goal': 'drop-sec-digest'
          },
          syncedConversationIds: ['conv-1'],
          appliedEventIds: []
        }),
        'utf8'
      );
      const stateStore = new CloudStateStore(stateFile, 'https://cloud.example.test', () => 2_000);
      expect(stateStore.current.itemVersions['conversation_state:card:conv-1']?.calibratedTsMs).toBe(1_000);
      expect(stateStore.current.itemVersions['conversation_state:card:conv-1:goal']).toBeUndefined();
      expect(stateStore.current.itemVersions['conversation_state:card:conv-1:focus']).toBeUndefined();
      expect(stateStore.current.itemDigests['conversation_state:card:conv-1']).toBe('keep-whole-digest');
      expect(stateStore.current.itemDigests['conversation_state:card:conv-1:goal']).toBeUndefined();

      const agent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Section Skip', engineType: 'native', modelId: 'gpt-4.1' });
      const key = await deriveE2eeKey('s1-pass');
      const enc = (payload: unknown, now: number) =>
        encryptE2eeEnvelope({ payload, key: key.key, kdfSaltBase64: key.kdfSaltBase64, keyFingerprint: key.keyFingerprint, revision: 1, deviceId: 'dev-remote', now });
      let saveCalls = 0;
      const diskCards = new Map<string, AnchoredStateCard>();
      const res = await decryptAndApplyDeltaBatch(
        {
          getUnlockedE2ee: () => ({ passphrase: 's1-pass', ...key }),
          setUnlockedE2ee: () => {},
          applyItemsCtx: {
            orchestrator: orch,
            providerVault: vault,
            stateStore,
            pendingItemOutbox: new Map(),
            anchors: {
              loadStateCard: async (_p, id) => diskCards.get(id),
              saveStateCard: async (_p, id, c) => { saveCalls += 1; diskCards.set(id, c); },
              deleteStateCard: async (_p, id) => { diskCards.delete(id); }
            }
          },
          applyEventsCtx: { orchestrator: orch, stateStore }
        },
        [
          { seq: 11, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}:goal`, calibratedTsMs: 2_500, deviceId: 'dev-remote', envelope: enc({ conversationId: agent.agentId, value: ['Legacy Sec'] }, 2_500) },
          { seq: 12, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}:focus`, calibratedTsMs: 2_600, deviceId: 'dev-remote', deleted: true, envelope: enc({ conversationId: agent.agentId, deleted: true }, 2_600) }
        ],
        []
      );
      expect(res.hasRetryableFailure).toBe(false);
      expect(saveCalls).toBe(0);
      expect(diskCards.size).toBe(0);
      expect(stateStore.current.itemVersions[`conversation_state:card:${agent.agentId}:goal`]).toBeUndefined();
      expect(stateStore.current.itemVersions[`conversation_state:card:${agent.agentId}:focus`]).toBeUndefined();
    } finally {
      orch.close();
    }
  });

  it('S1(b): whole-card LWW overwrites when newer, ignores when older, deletes cleanly on newer tombstone, and produces zero echo-push', async () => {
    const root = await makeTempDir('fugue-s1-lww-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const stateStore = new CloudStateStore(join(root, 'state.json'), 'https://cloud.example.test', () => 3_000);
      const agent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Whole Card LWW', engineType: 'native', modelId: 'gpt-4.1' });
      const key = await deriveE2eeKey('s1-lww-pass');
      const dummyEnv = encryptE2eeEnvelope({ payload: {}, key: key.key, kdfSaltBase64: key.kdfSaltBase64, keyFingerprint: key.keyFingerprint, revision: 1, deviceId: 'dev-remote', now: 2_000 });

      let diskCard: AnchoredStateCard | undefined = makeCard({ slot1_goalAndHardConstraintsRef: ['Local v1'], slot6_currentActiveFocus: 'Focus v1' });
      const anchors = {
        loadStateCard: async () => diskCard,
        saveStateCard: async (_p: string, _a: string, c: AnchoredStateCard) => { diskCard = c; },
        deleteStateCard: async () => { diskCard = undefined; }
      };
      const outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      const ctx = { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outbox.pendingItemOutbox };

      // Newer remote whole card (T=2000) cleanly overwrites local card.
      await applyIncomingLwwItem(
        ctx,
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}`, calibratedTsMs: 2_000, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: agent.agentId, card: makeCard({ slot1_goalAndHardConstraintsRef: ['Remote v2'], slot6_currentActiveFocus: 'Focus v2' }) }
      );
      expect(diskCard?.slot1_goalAndHardConstraintsRef).toEqual(['Remote v2']);
      expect(diskCard?.slot6_currentActiveFocus).toBe('Focus v2');

      // Zero echo-push immediately after remote apply.
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors, stateStore, outbox });
      expect(outbox.pendingItemOutbox.has(`conversation_state:card:${agent.agentId}`)).toBe(false);

      // Older remote whole card (T=1500) is rejected by LWW.
      await applyIncomingLwwItem(
        ctx,
        { seq: 2, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}`, calibratedTsMs: 1_500, deviceId: 'dev-stale', envelope: dummyEnv },
        { conversationId: agent.agentId, card: makeCard({ slot1_goalAndHardConstraintsRef: ['Stale v0'], slot6_currentActiveFocus: 'Stale' }) }
      );
      expect(diskCard?.slot1_goalAndHardConstraintsRef).toEqual(['Remote v2']);

      // Newer remote whole-card tombstone (T=2500) deletes local disk card cleanly with zero echo-push.
      await applyIncomingLwwItem(
        ctx,
        { seq: 3, itemKind: 'conversation_state', itemKey: `card:${agent.agentId}`, calibratedTsMs: 2_500, deviceId: 'dev-remote', deleted: true, envelope: dummyEnv },
        { conversationId: agent.agentId, deleted: true }
      );
      expect(diskCard).toBeUndefined();
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors, stateStore, outbox });
      expect(outbox.pendingItemOutbox.has(`conversation_state:card:${agent.agentId}`)).toBe(false);
    } finally {
      orch.close();
    }
  });

  it('S2(c,d,e): permanently blocks resurrection for online-ACKed / offline-pending / remote-deleted conversations, blocks all outbound live data, clears on resetAccountSyncState, and enforces FIFO cap', async () => {
    const root = await makeTempDir('fugue-s2-tombstone-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const stateFile = join(root, 'cloud-state.json');
      const stateStore = new CloudStateStore(stateFile, 'https://cloud.example.test', () => 5_000);
      const key = await deriveE2eeKey('s2-pass');
      const dummyEnv = encryptE2eeEnvelope({ payload: {}, key: key.key, kdfSaltBase64: key.kdfSaltBase64, keyFingerprint: key.keyFingerprint, revision: 1, deviceId: 'dev-remote', now: 9_000 });

      const diskCards = new Map<string, AnchoredStateCard>();
      let saveCalls = 0;
      const anchors = {
        loadStateCard: async (_p: string, id: string) => diskCards.get(id),
        saveStateCard: async (_p: string, id: string, c: AnchoredStateCard) => { saveCalls += 1; diskCards.set(id, c); },
        deleteStateCard: async (_p: string, id: string) => { diskCards.delete(id); }
      };

      // 1. Online-deleted & ACKed conversation (`conv-online-del`)
      const convOnline = 'conv-online-del';
      stateStore.markConversationDeletedInMemory(convOnline);

      // 2. Offline pending-delete conversation (`conv-offline-del`): stage tombstone via `stageDeletedConversationTombstones`
      const convOffline = 'conv-offline-del';
      stateStore.current.syncedConversationIds.push(convOffline);
      stateStore.current.itemVersions[`conversation_meta:${convOffline}`] = { calibratedTsMs: 1_000, deviceId: stateStore.getDeviceId() };
      const outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      outbox.pendingItemOutbox.set(`conversation_state:card:${convOffline}`, {
        itemKind: 'conversation_state',
        itemKey: `card:${convOffline}`,
        calibratedTsMs: 4_500,
        deviceId: stateStore.getDeviceId(),
        payload: { conversationId: convOffline, card: makeCard() },
        digest: 'dig-offline-live'
      });
      const { ackedDeletedConvIds } = scrubDeletedOutboxEntries({ orchestrator: orch, stateStore, outbox });
      stageDeletedConversationTombstones(stateStore, outbox, ackedDeletedConvIds);
      expect(stateStore.hasDeletedConversationId(convOffline)).toBe(true);
      // Outbound: ZERO live items in outbox for `convOffline`, and staging new live items/events is blocked!
      expect(outbox.pendingItemOutbox.get(`conversation_state:card:${convOffline}`)?.deleted).not.toBe(false);
      stageItemIfChanged(stateStore, outbox, 'conversation_meta', convOffline, { conversationId: convOffline, title: 'Live Attempt' });
      expect(outbox.pendingItemOutbox.get(`conversation_meta:${convOffline}`)?.deleted).toBe(true);
      stageConversationEvent(stateStore, outbox, {
        eventId: 'evt-blocked-live',
        conversationId: convOffline,
        eventType: 'message.user',
        calibratedTsMs: 5_100,
        deviceId: stateStore.getDeviceId(),
        payload: { messageId: 'evt-blocked-live', conversationId: convOffline, role: 'user', text: 'must not enqueue' }
      });
      expect(outbox.pendingEventOutbox.some((e) => e.eventId === 'evt-blocked-live')).toBe(false);

      // 3. Remotely-deleted conversation (`conv-remote-del`)
      const remoteAgent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Remote Del', engineType: 'native', modelId: 'gpt-4.1' });
      const convRemote = remoteAgent.agentId;
      diskCards.set(convRemote, makeCard());
      await applyIncomingConversationEvent(
        { orchestrator: orch, anchors, stateStore },
        { seq: 1, eventId: 'evt-rem-del', conversationId: convRemote, eventType: 'conversation.deleted', calibratedTsMs: 5_200, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: convRemote, calibratedTsMs: 5_200 }
      );
      expect(orch.store.getAgent(convRemote)).toBeUndefined();
      expect(diskCards.has(convRemote)).toBe(false);
      expect(stateStore.hasDeletedConversationId(convRemote)).toBe(true);

      // Now bombard ALL THREE deleted conversations with delayed inbound meta / state / plan / message.user / conversation.created!
      saveCalls = 0;
      for (const [idx, deletedId] of [convOnline, convOffline, convRemote].entries()) {
        const baseSeq = 10 + idx * 10;
        await applyIncomingLwwItem(
          { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outbox.pendingItemOutbox },
          { seq: baseSeq, itemKind: 'conversation_meta', itemKey: deletedId, calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: dummyEnv },
          { conversationId: deletedId, title: 'Zombie Meta', modelId: 'gpt-4.1', engineType: 'native', createdAtMs: 1_000, updatedAtMs: 9_000 }
        );
        await applyIncomingLwwItem(
          { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outbox.pendingItemOutbox },
          { seq: baseSeq + 1, itemKind: 'conversation_state', itemKey: `card:${deletedId}`, calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: dummyEnv },
          { conversationId: deletedId, card: makeCard({ slot1_goalAndHardConstraintsRef: ['Zombie Card'] }) }
        );
        await applyIncomingLwwItem(
          { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outbox.pendingItemOutbox },
          { seq: baseSeq + 2, itemKind: 'conversation_plan', itemKey: `plan:${deletedId}`, calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: dummyEnv },
          { conversationId: deletedId, plan: { agentId: deletedId, steps: [{ id: 'z', title: 'Zombie Plan', status: 'pending' }], updatedAt: 9_000 } }
        );
        await applyIncomingConversationEvent(
          { orchestrator: orch, anchors, stateStore },
          { seq: baseSeq + 3, eventId: `evt-zombie-msg-${deletedId}`, conversationId: deletedId, eventType: 'message.user', calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: dummyEnv },
          { conversationId: deletedId, messageId: `evt-zombie-msg-${deletedId}`, role: 'user', text: 'Zombie Message' }
        );
        await applyIncomingConversationEvent(
          { orchestrator: orch, anchors, stateStore },
          { seq: baseSeq + 4, eventId: `evt-zombie-asst-${deletedId}`, conversationId: deletedId, eventType: 'message.assistant_result', calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: dummyEnv },
          { conversationId: deletedId, messageId: `evt-zombie-asst-${deletedId}`, role: 'assistant', text: 'Zombie Assistant' }
        );
        await applyIncomingConversationEvent(
          { orchestrator: orch, anchors, stateStore },
          { seq: baseSeq + 5, eventId: `evt-zombie-created-${deletedId}`, conversationId: deletedId, eventType: 'conversation.created' as 'message.user', calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: dummyEnv },
          { conversationId: deletedId }
        );
        expect(orch.store.getAgent(deletedId)).toBeUndefined();
        expect(diskCards.has(deletedId)).toBe(false);
        expect(stateStore.hasAppliedEventId(`evt-zombie-msg-${deletedId}`)).toBe(false);
        // Observer also drops any local event for tombstoned UUID.
        observeLocalStandaloneConversationEvent(
          { isClosed: () => false, orchestrator: orch, stateStore, outbox, activeStandaloneRunText: new Map(), flushRealtimeOutboxIfUnlocked: () => {} },
          { seq: 1, projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: deletedId, runId: 'run-z', timestamp: 9_100, payload: { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot: generalWs } }
        );
      }
      expect(saveCalls).toBe(0);

      // Persist & reload verifies `deletedConversationIds` survives restart, and FIFO cap evicts oldest past 5,000!
      await stateStore.persistMetadata(() => {});
      const reloaded = new CloudStateStore(stateFile, 'https://cloud.example.test', () => 6_000);
      expect(reloaded.hasDeletedConversationId(convOnline)).toBe(true);
      expect(reloaded.hasDeletedConversationId(convOffline)).toBe(true);
      expect(reloaded.hasDeletedConversationId(convRemote)).toBe(true);

      for (let i = 0; i < MAX_DELETED_CONVERSATION_IDS + 5; i += 1) {
        reloaded.markConversationDeletedInMemory(`fifo-${i}`);
      }
      expect(reloaded.current.deletedConversationIds.length).toBe(MAX_DELETED_CONVERSATION_IDS);
      expect(reloaded.hasDeletedConversationId(convOnline)).toBe(false);
      expect(reloaded.hasDeletedConversationId(`fifo-${MAX_DELETED_CONVERSATION_IDS + 4}`)).toBe(true);

      // Account switch / `resetAccountSyncState()` clears tombstone table in memory AND on disk!
      await reloaded.resetAccountSyncState();
      expect(reloaded.current.deletedConversationIds).toEqual([]);
      expect(reloaded.hasDeletedConversationId(`fifo-${MAX_DELETED_CONVERSATION_IDS + 4}`)).toBe(false);
      const diskAfterReset = JSON.parse(await readFile(stateFile, 'utf8')) as { deletedConversationIds: string[] };
      expect(diskAfterReset.deletedConversationIds).toEqual([]);
    } finally {
      orch.close();
    }
  });

  it('S1+S2 Audit P1-1 & P2-1: out-of-order Page-1 conversation_state never pollutes syncedConversationIds to delete live peer threads, and transient loadStateCard throws skip tombstones', async () => {
    const root = await makeTempDir('fugue-s12-p11-p21-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const key = await deriveE2eeKey('s12-p11-pass');
      const enc = (payload: unknown, now: number) =>
        encryptE2eeEnvelope({ payload, key: key.key, kdfSaltBase64: key.kdfSaltBase64, keyFingerprint: key.keyFingerprint, revision: 1, deviceId: 'dev-remote', now });

      const convX = 'conv-paginated-x';
      const diskCards = new Map<string, AnchoredStateCard>();
      const anchors = {
        loadStateCard: async (_p: string, id: string) => diskCards.get(id),
        saveStateCard: async (_p: string, id: string, c: AnchoredStateCard) => { diskCards.set(id, c); },
        deleteStateCard: async (_p: string, id: string) => { diskCards.delete(id); }
      };
      let page = 1;
      const pushedEvents: Array<{ conversationId: string; eventType: string }> = [];
      let resolveMutationPush: (() => void) | undefined;
      const conn = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        anchors,
        defaultServerUrl: 'https://cloud.example.test',
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                accessToken: 'tok-p11',
                refreshToken: 'ref-p11',
                expiresAt: 9_999_999_999_000,
                user: { userId: 'u-p11', email: 'p11@example.test', displayName: 'P11', providers: ['email'], createdAt: 1_000 }
              }),
              text: async () => '{}'
            };
          }
          if (url.includes('/v1/delta/pull')) {
            if (page === 1) {
              page = 2;
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  latestSeq: 1,
                  hasMore: true,
                  items: [
                    { seq: 1, itemKind: 'conversation_state', itemKey: `card:${convX}`, calibratedTsMs: 2_000, deviceId: 'dev-remote', envelope: enc({ conversationId: convX, card: makeCard({ slot1_goalAndHardConstraintsRef: ['Live Peer Goal'] }) }, 2_000) }
                  ],
                  events: []
                }),
                text: async () => '{}'
              };
            }
            if (page === 2) {
              // Simulate network hiccup interrupting Page 2 before `conversation_meta:conv-X` arrives!
              page = 3;
              return { ok: false, status: 503, json: async () => ({ error: 'page2_hiccup' }), text: async () => 'page2_hiccup' };
            }
            if (page === 3) {
              page = 4;
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  latestSeq: 2,
                  hasMore: false,
                  items: [
                    { seq: 2, itemKind: 'conversation_meta', itemKey: convX, calibratedTsMs: 2_001, deviceId: 'dev-remote', envelope: enc({ conversationId: convX, title: 'Live Peer Chat', modelId: 'gpt-4.1', engineType: 'native', createdAtMs: 1_900, updatedAtMs: 2_001 }, 2_001) }
                  ],
                  events: []
                }),
                text: async () => '{}'
              };
            }
            return { ok: true, status: 200, json: async () => ({ latestSeq: 2, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              items?: Array<{ itemKind: string; itemKey: string; calibratedTsMs: number; deviceId: string }>;
              events?: Array<{ eventId: string; conversationId: string; eventType: string }>;
            };
            for (const ev of body.events ?? []) pushedEvents.push({ conversationId: ev.conversationId, eventType: ev.eventType });
            resolveMutationPush?.();
            return {
              ok: true,
              status: 200,
              json: async () => ({
                latestSeq: 3,
                itemAcks: (body.items ?? []).map((it) => ({ itemKind: it.itemKind, itemKey: it.itemKey, applied: true, winnerTsMs: it.calibratedTsMs, winnerDeviceId: it.deviceId })),
                eventAcks: (body.events ?? []).map((ev) => ({ eventId: ev.eventId, applied: true }))
              }),
              text: async () => '{}'
            };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 2_500, devices: [] }), text: async () => '{}' };
        }
      });

      await conn.verifyEmail({ email: 'p11@example.test', code: '111111' });
      // Initial unlock pulls Page 1 (`card:conv-X` only, SQLite lacks `conv-X`), then hits Page-2 503 hiccup!
      await expect(conn.unlockSync({ passphrase: 's12-p11-pass' })).rejects.toThrow(/503/);
      const persistedAfterPage1 = JSON.parse(await readFile(join(root, 'cloud-state.json'), 'utf8')) as {
        syncedConversationIds: string[];
        deletedConversationIds: string[];
      };
      expect(persistedAfterPage1.syncedConversationIds).not.toContain(convX);
      expect(persistedAfterPage1.deletedConversationIds).not.toContain(convX);

      // Trigger `notifyLocalMutation()` before Page 2 arrives -> MUST NOT emit `conversation.deleted` or tombstone `convX`!
      conn.notifyLocalMutation();
      await new Promise((r) => setTimeout(r, 40));
      expect(pushedEvents.some((e) => e.conversationId === convX && e.eventType === 'conversation.deleted')).toBe(false);

      // Now Page 2 recovers (`unlockSync` succeeds) -> `convX` is created intact with its StateCard!
      const pushedP = new Promise<void>((res) => { resolveMutationPush = res; });
      await conn.unlockSync({ passphrase: 's12-p11-pass' });
      void pushedP;
      expect(orch.store.getAgent(convX)?.displayName).toBe('Live Peer Chat');
      expect(diskCards.get(convX)?.slot1_goalAndHardConstraintsRef).toEqual(['Live Peer Goal']);
      expect(pushedEvents.some((e) => e.conversationId === convX && e.eventType === 'conversation.deleted')).toBe(false);
      conn.close();

      // P2-1: Transient non-ENOENT `loadStateCard` error skips `conversation_state` diff instead of pushing a deletion tombstone!
      const p21State = new CloudStateStore(join(root, 'p21-state.json'), 'https://cloud.example.test', () => 4_000);
      const p21Agent = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Transient Read Error', engineType: 'native', modelId: 'gpt-4.1' });
      const cardComp = `conversation_state:card:${p21Agent.agentId}`;
      p21State.current.itemDigests[cardComp] = 'acked-card-digest';
      const p21Outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await enqueueLocalStateDiffs({
        orchestrator: orch,
        providerVault: vault,
        anchors: {
          loadStateCard: async () => { throw new Error('EIO: transient read error'); }
        },
        stateStore: p21State,
        outbox: p21Outbox
      });
      expect(p21Outbox.pendingItemOutbox.has(cardComp)).toBe(false);
    } finally {
      orch.close();
    }
  });

  it('S1+S2 Audit P1-2: persists deletedConversationIds on locked-E2EE delete (Path A) and unlocked offline delete before push failure (Path B), blocking resurrection on restart/unlock while still pushing tombstones', async () => {
    const root = await makeTempDir('fugue-s12-p12-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const key = await deriveE2eeKey('s12-p12-pass');
      const enc = (payload: unknown, now: number) =>
        encryptE2eeEnvelope({ payload, key: key.key, kdfSaltBase64: key.kdfSaltBase64, keyFingerprint: key.keyFingerprint, revision: 1, deviceId: 'dev-remote', now });

      // Seed both conversations & sync them cleanly first.
      const convLocked = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Locked Del Chat', engineType: 'native', modelId: 'gpt-4.1' });
      const convOffline = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Offline Del Chat', engineType: 'native', modelId: 'gpt-4.1' });
      const diskCards = new Map<string, AnchoredStateCard>([
        [convLocked.agentId, makeCard({ slot1_goalAndHardConstraintsRef: ['Locked Card'] })],
        [convOffline.agentId, makeCard({ slot1_goalAndHardConstraintsRef: ['Offline Card'] })]
      ]);
      const anchors = {
        loadStateCard: async (_p: string, id: string) => diskCards.get(id),
        saveStateCard: async (_p: string, id: string, c: AnchoredStateCard) => { diskCards.set(id, c); },
        deleteStateCard: async (_p: string, id: string) => { diskCards.delete(id); }
      };

      let failPush = false;
      let remoteStalePullItems: Array<Record<string, unknown>> = [];
      let remoteStalePullEvents: Array<Record<string, unknown>> = [];
      const pushedItems: Array<{ itemKind: string; itemKey: string; deleted?: boolean }> = [];
      const pushedEvents: Array<{ conversationId: string; eventType: string }> = [];

      const makeFetch = () => async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/email/verify')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              accessToken: 'tok-p12',
              refreshToken: 'ref-p12',
              expiresAt: 9_999_999_999_000,
              user: { userId: 'u-p12', email: 'p12@example.test', displayName: 'P12', providers: ['email'], createdAt: 1_000 }
            }),
            text: async () => '{}'
          };
        }
        if (url.includes('/v1/delta/pull')) {
          const items = remoteStalePullItems;
          const events = remoteStalePullEvents;
          remoteStalePullItems = [];
          remoteStalePullEvents = [];
          return {
            ok: true,
            status: 200,
            json: async () => ({ latestSeq: items.length > 0 || events.length > 0 ? 50 : 10, hasMore: false, items, events }),
            text: async () => '{}'
          };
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
          for (const ev of body.events ?? []) pushedEvents.push({ conversationId: ev.conversationId, eventType: ev.eventType });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              latestSeq: 60,
              itemAcks: (body.items ?? []).map((it) => ({ itemKind: it.itemKind, itemKey: it.itemKey, applied: true, winnerTsMs: it.calibratedTsMs, winnerDeviceId: it.deviceId })),
              eventAcks: (body.events ?? []).map((ev) => ({ eventId: ev.eventId, applied: true }))
            }),
            text: async () => '{}'
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 5_000, devices: [] }), text: async () => '{}' };
      };

      const makeConnector = () =>
        new CloudConnector({
          dataDir: root,
          orchestrator: orch,
          providerVault: vault,
          anchors,
          defaultServerUrl: 'https://cloud.example.test',
          webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
          fetchImpl: makeFetch()
        });

      const conn1 = makeConnector();
      await conn1.verifyEmail({ email: 'p12@example.test', code: '111111' });
      await conn1.unlockSync({ passphrase: 's12-p12-pass' });
      conn1.close();

      // Path A (E2EE locked cold start): Restart connector WITHOUT unlocking E2EE, delete `convLocked`, call `notifyLocalMutation()`.
      const connLocked = makeConnector();
      orch.deleteAgent(convLocked.agentId);
      diskCards.delete(convLocked.agentId);
      connLocked.notifyLocalMutation();
      await new Promise((r) => setTimeout(r, 40));
      const stateAfterLockedDel = JSON.parse(await readFile(join(root, 'cloud-state.json'), 'utf8')) as {
        deletedConversationIds: string[];
      };
      expect(stateAfterLockedDel.deletedConversationIds).toContain(convLocked.agentId);

      // Unlocking pulls stale remote meta/state/message for `convLocked` -> 0 resurrection AND pushes deletion tombstones + `conversation.deleted`!
      pushedItems.length = 0;
      pushedEvents.length = 0;
      remoteStalePullItems = [
        { seq: 41, itemKind: 'conversation_meta', itemKey: convLocked.agentId, calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: enc({ conversationId: convLocked.agentId, title: 'Zombie Locked', modelId: 'gpt-4.1', engineType: 'native', createdAtMs: 1_000, updatedAtMs: 9_000 }, 9_000) },
        { seq: 42, itemKind: 'conversation_state', itemKey: `card:${convLocked.agentId}`, calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: enc({ conversationId: convLocked.agentId, card: makeCard({ slot1_goalAndHardConstraintsRef: ['Zombie Card'] }) }, 9_000) }
      ];
      remoteStalePullEvents = [
        { seq: 43, eventId: 'evt-zombie-locked', conversationId: convLocked.agentId, eventType: 'message.user', calibratedTsMs: 9_000, deviceId: 'dev-remote', envelope: enc({ conversationId: convLocked.agentId, messageId: 'evt-zombie-locked', role: 'user', text: 'Zombie msg' }, 9_000) }
      ];
      await connLocked.unlockSync({ passphrase: 's12-p12-pass' });
      expect(orch.store.getAgent(convLocked.agentId)).toBeUndefined();
      expect(diskCards.has(convLocked.agentId)).toBe(false);
      expect(pushedItems.some((i) => i.itemKind === 'conversation_meta' && i.itemKey === convLocked.agentId && i.deleted === true)).toBe(true);
      expect(pushedItems.some((i) => i.itemKind === 'conversation_state' && i.itemKey === `card:${convLocked.agentId}` && i.deleted === true)).toBe(true);
      expect(pushedEvents.some((e) => e.conversationId === convLocked.agentId && e.eventType === 'conversation.deleted')).toBe(true);

      // Path B (Unlocked + offline delete + restart): Delete `convOffline` while offline (push 500) -> `cloud-state.json` persists `deletedConversationIds` BEFORE push throws!
      failPush = true;
      orch.deleteAgent(convOffline.agentId);
      diskCards.delete(convOffline.agentId);
      await expect(connLocked.syncNow()).rejects.toThrow(/Cloud HTTP 500/);
      connLocked.close();

      const stateAfterOfflineDel = JSON.parse(await readFile(join(root, 'cloud-state.json'), 'utf8')) as {
        deletedConversationIds: string[];
      };
      expect(stateAfterOfflineDel.deletedConversationIds).toContain(convOffline.agentId);

      // Restart connector, reconnect, unlock while cloud replays stale `convOffline` delta -> 0 resurrection AND pushes tombstones!
      failPush = false;
      pushedItems.length = 0;
      pushedEvents.length = 0;
      remoteStalePullItems = [
        { seq: 48, itemKind: 'conversation_meta', itemKey: convOffline.agentId, calibratedTsMs: 9_500, deviceId: 'dev-remote', envelope: enc({ conversationId: convOffline.agentId, title: 'Zombie Offline', modelId: 'gpt-4.1', engineType: 'native', createdAtMs: 1_000, updatedAtMs: 9_500 }, 9_500) },
        { seq: 49, itemKind: 'conversation_state', itemKey: `card:${convOffline.agentId}`, calibratedTsMs: 9_500, deviceId: 'dev-remote', envelope: enc({ conversationId: convOffline.agentId, card: makeCard({ slot1_goalAndHardConstraintsRef: ['Zombie Offline Card'] }) }, 9_500) }
      ];
      remoteStalePullEvents = [
        { seq: 50, eventId: 'evt-zombie-offline', conversationId: convOffline.agentId, eventType: 'message.user', calibratedTsMs: 9_500, deviceId: 'dev-remote', envelope: enc({ conversationId: convOffline.agentId, messageId: 'evt-zombie-offline', role: 'user', text: 'Zombie offline msg' }, 9_500) }
      ];
      const connRestarted = makeConnector();
      await connRestarted.unlockSync({ passphrase: 's12-p12-pass' });
      expect(orch.store.getAgent(convOffline.agentId)).toBeUndefined();
      expect(diskCards.has(convOffline.agentId)).toBe(false);
      expect(pushedItems.some((i) => i.itemKind === 'conversation_meta' && i.itemKey === convOffline.agentId && i.deleted === true)).toBe(true);
      expect(pushedItems.some((i) => i.itemKind === 'conversation_state' && i.itemKey === `card:${convOffline.agentId}` && i.deleted === true)).toBe(true);
      expect(pushedEvents.some((e) => e.conversationId === convOffline.agentId && e.eventType === 'conversation.deleted')).toBe(true);
      connRestarted.close();
    } finally {
      orch.close();
    }
  });

  it('S1+S2 Final Audit Trace A (Account A -> B -> A same deviceId), Trace B (same-device Page-1 state), and P2-1 (5,000 FIFO full mutation counter)', async () => {
    const root = await makeTempDir('fugue-s12-final-r2-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      // Trace A: Account A -> Account B -> Account A on the SAME machine (`deviceId`) restores Account A 100% losslessly with 0 Account B overwrite & 0 false `conversation.deleted`!
      const dataDir = join(root, 'trace-a');
      await mkdir(dataDir, { recursive: true });
      const vault = new LocalProviderVault({ dataDir });
      const skills = new SkillsManager({ dataDir, resolveProjectWorkspaceRoot: () => generalWs });

      interface StoredCloudItem { seq: number; itemKind: string; itemKey: string; calibratedTsMs: number; deviceId: string; deleted?: boolean; envelope: unknown; }
      interface StoredCloudEvent { seq: number; eventId: string; conversationId: string; eventType: string; calibratedTsMs: number; deviceId: string; envelope: unknown; }
      const cloudStoreByAccount: Record<'A' | 'B', { seq: number; items: StoredCloudItem[]; events: StoredCloudEvent[] }> = {
        A: { seq: 0, items: [], events: [] },
        B: { seq: 0, items: [], events: [] }
      };
      const accountARePushSnapshots: Array<{ items: StoredCloudItem[]; events: StoredCloudEvent[] }> = [];
      let trackingAccountAReLogin = false;
      let activeEmail = 'a@example.test';
      let clockMs = 10_000;

      const connA = new CloudConnector({
        dataDir,
        orchestrator: orch,
        providerVault: vault,
        skillsManager: skills,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => (clockMs += 100),
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input, init) => {
          const url = String(input);
          const headers = (init?.headers ?? {}) as Record<string, string>;
          const authHeader = headers.Authorization ?? headers.authorization ?? '';
          const acct: 'A' | 'B' = authHeader.includes('tok-B') ? 'B' : 'A';
          if (url.endsWith('/v1/auth/email/verify')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as { email: string };
            activeEmail = body.email;
            const isB = activeEmail.startsWith('b@');
            return {
              ok: true,
              status: 200,
              json: async () => ({
                accessToken: isB ? 'tok-B' : 'tok-A',
                refreshToken: isB ? 'ref-B' : 'ref-A',
                expiresAt: 9_999_999_999_000,
                user: { userId: isB ? 'user-B' : 'user-A', email: activeEmail, displayName: isB ? 'User B' : 'User A', providers: ['email'], createdAt: 1_000 }
              }),
              text: async () => '{}'
            };
          }
          if (url.includes('/v1/delta/pull')) {
            const afterSeq = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
            const bucket = cloudStoreByAccount[acct];
            return {
              ok: true,
              status: 200,
              json: async () => ({
                latestSeq: bucket.seq,
                hasMore: false,
                items: bucket.items.filter((i) => i.seq > afterSeq),
                events: bucket.events.filter((e) => e.seq > afterSeq)
              }),
              text: async () => '{}'
            };
          }
          if (url.endsWith('/v1/delta/push')) {
            const bucket = cloudStoreByAccount[acct];
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              items?: Array<{ itemKind: string; itemKey: string; calibratedTsMs: number; deviceId: string; deleted?: boolean; envelope: unknown }>;
              events?: Array<{ eventId: string; conversationId: string; eventType: string; calibratedTsMs: number; deviceId: string; envelope: unknown }>;
            };
            const pushedI: StoredCloudItem[] = [];
            const pushedE: StoredCloudEvent[] = [];
            for (const it of body.items ?? []) {
              const rec: StoredCloudItem = { seq: ++bucket.seq, ...it };
              const idx = bucket.items.findIndex((x) => x.itemKind === it.itemKind && x.itemKey === it.itemKey);
              if (idx >= 0) bucket.items[idx] = rec;
              else bucket.items.push(rec);
              pushedI.push(rec);
            }
            for (const ev of body.events ?? []) {
              const rec: StoredCloudEvent = { seq: ++bucket.seq, ...ev };
              bucket.events.push(rec);
              pushedE.push(rec);
            }
            if (acct === 'A' && trackingAccountAReLogin) {
              accountARePushSnapshots.push({ items: pushedI, events: pushedE });
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                latestSeq: bucket.seq,
                itemAcks: pushedI.map((it) => ({ itemKind: it.itemKind, itemKey: it.itemKey, applied: true, winnerTsMs: it.calibratedTsMs, winnerDeviceId: it.deviceId })),
                eventAcks: pushedE.map((ev) => ({ eventId: ev.eventId, applied: true }))
              }),
              text: async () => '{}'
            };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: clockMs, devices: [] }), text: async () => '{}' };
        }
      });

      // Step 1: Account A creates `convA` + message + `openai-personal` credential + `MEMORY.md` and syncs to cloud.
      await connA.verifyEmail({ email: 'a@example.test', code: '111111' });
      await connA.unlockSync({ passphrase: 'pass-account-A' });
      await vault.setCredential({ provider: 'openai-compat', providerId: 'openai-personal', apiKey: 'sk-account-a-secret' });
      await skills.updateMemory({ scope: 'global', content: 'Account A Memory Ledger' });
      const convA = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Account A Thread', engineType: 'native', modelId: 'gpt-4.1' });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convA.agentId,
        modelId: 'gpt-4.1',
        messages: [{ id: 'msg-a-1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'Hello from Account A' }], createdAt: 10_500 }]
      });
      await connA.syncNow();
      expect(cloudStoreByAccount.A.items.some((i) => i.itemKind === 'provider' && i.itemKey === 'openai-personal')).toBe(true);
      expect(cloudStoreByAccount.A.items.some((i) => i.itemKind === 'memory' && i.itemKey === 'global')).toBe(true);
      expect(cloudStoreByAccount.A.events.some((e) => e.eventId === 'msg-a-1')).toBe(true);

      // Step 2: Switch to Account B on the SAME machine (`deviceId`), wipe local Account A data & overwrite `MEMORY.md` with Account B data.
      await connA.verifyEmail({ email: 'b@example.test', code: '222222' });
      await connA.unlockSync({ passphrase: 'pass-account-B' });
      orch.deleteAgent(convA.agentId);
      await vault.clearCredential('openai-compat', 'openai-personal');
      await skills.updateMemory({ scope: 'global', content: 'Account B Private Notes' });
      await connA.syncNow();
      expect(orch.store.getAgent(convA.agentId)).toBeUndefined();
      expect(vault.exportSyncCredentials().accounts['openai-personal']).toBeUndefined();
      expect((await skills.readMemory('global')).trim()).toBe('Account B Private Notes');

      // Step 3: Switch BACK to Account A on the SAME machine (`deviceId`) -> Account A's thread, message, credential & MEMORY.md MUST restore 100% with 0 Account B overwrite & 0 `conversation.deleted`!
      trackingAccountAReLogin = true;
      await connA.verifyEmail({ email: 'a@example.test', code: '111111' });
      await connA.unlockSync({ passphrase: 'pass-account-A' });

      expect(orch.store.getAgent(convA.agentId)?.displayName).toBe('Account A Thread');
      expect(orch.store.listAgentMessages(convA.agentId).map((m) => m.id)).toContain('msg-a-1');
      expect(vault.exportSyncCredentials().accounts['openai-personal']?.apiKey).toBe('sk-account-a-secret');
      expect((await skills.readMemory('global')).trim()).toBe('Account A Memory Ledger');
      expect(accountARePushSnapshots.flatMap((s) => s.items).some((i) => i.itemKind === 'memory' && i.itemKey === 'global')).toBe(false);
      expect(accountARePushSnapshots.flatMap((s) => s.events).some((e) => e.conversationId === convA.agentId && e.eventType === 'conversation.deleted')).toBe(false);
      connA.close();

      // Trace B: Same-device Page-1 `card:<convX>` + Page-2 503 hiccup does NOT pollute `syncedConversationIds` or `deletedConversationIds`!
      const dirB = join(root, 'trace-b');
      await mkdir(dirB, { recursive: true });
      const vaultB = new LocalProviderVault({ dataDir: dirB });
      const stateFileB = join(dirB, 'cloud-state.json');
      const keyB = await deriveE2eeKey('trace-b-pass');
      const seedDevId = 'dev_same_page1_test';
      await writeFile(
        stateFileB,
        JSON.stringify({
          version: 2, deviceId: seedDevId, deviceName: 'SameDev', serverUrl: 'https://cloud.example.test',
          hostRelayEnabled: false, domainRevisions: {}, syncCursorSeq: 0, clockOffsetMs: 0,
          itemVersions: {}, itemDigests: {}, syncedConversationIds: [], deletedConversationIds: [], appliedEventIds: []
        }),
        'utf8'
      );
      const convSameDev = 'conv-same-dev-page1';
      let pageB = 1;
      const connB = new CloudConnector({
        dataDir: dirB,
        orchestrator: orch,
        providerVault: vaultB,
        anchors: { saveStateCard: async () => {}, loadStateCard: async () => undefined },
        defaultServerUrl: 'https://cloud.example.test',
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return {
              ok: true, status: 200,
              json: async () => ({
                accessToken: 'tok-tb', refreshToken: 'ref-tb', expiresAt: 9_999_999_999_000,
                user: { userId: 'u-tb', email: 'tb@example.test', displayName: 'TB', providers: ['email'], createdAt: 1_000 }
              }),
              text: async () => '{}'
            };
          }
          if (url.includes('/v1/delta/pull')) {
            if (pageB === 1) {
              pageB = 2;
              return {
                ok: true, status: 200,
                json: async () => ({
                  latestSeq: 1, hasMore: true,
                  items: [{
                    seq: 1, itemKind: 'conversation_state', itemKey: `card:${convSameDev}`, calibratedTsMs: 2_000, deviceId: seedDevId,
                    envelope: encryptE2eeEnvelope({ payload: { conversationId: convSameDev, card: makeCard() }, key: keyB.key, kdfSaltBase64: keyB.kdfSaltBase64, keyFingerprint: keyB.keyFingerprint, revision: 1, deviceId: seedDevId, now: 2_000 })
                  }],
                  events: []
                }),
                text: async () => '{}'
              };
            }
            return { ok: false, status: 503, json: async () => ({ error: 'page2_hiccup' }), text: async () => 'page2_hiccup' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 2_500, devices: [] }), text: async () => '{}' };
        }
      });
      await connB.verifyEmail({ email: 'tb@example.test', code: '111111' });
      await expect(connB.unlockSync({ passphrase: 'trace-b-pass' })).rejects.toThrow(/503/);
      const persistedB = JSON.parse(await readFile(stateFileB, 'utf8')) as { syncedConversationIds: string[]; deletedConversationIds: string[] };
      expect(persistedB.syncedConversationIds).not.toContain(convSameDev);
      expect(persistedB.deletedConversationIds).not.toContain(convSameDev);
      connB.close();

      // P2-1: When `deletedConversationIds` is ALREADY at the 5,000 FIFO cap, deleting another conversation STILL increments `getDeletedMutationCount()` and persists to disk before offline push fails!
      const dirFifo = join(root, 'fifo-full');
      await mkdir(dirFifo, { recursive: true });
      const stateFileFifo = join(dirFifo, 'cloud-state.json');
      const fullDeletedIds = Array.from({ length: MAX_DELETED_CONVERSATION_IDS }, (_, i) => `old-del-${i}`);
      const convOverCap = 'conv-over-5000-cap';
      await writeFile(
        stateFileFifo,
        JSON.stringify({
          version: 2, deviceId: 'dev_fifo_cap', deviceName: 'FifoCap', serverUrl: 'https://cloud.example.test',
          hostRelayEnabled: false, domainRevisions: {}, syncCursorSeq: 5, clockOffsetMs: 0,
          itemVersions: { [`conversation_meta:${convOverCap}`]: { calibratedTsMs: 1_000, deviceId: 'dev_fifo_cap' } },
          itemDigests: { [`conversation_meta:${convOverCap}`]: 'dig-over' },
          syncedConversationIds: [convOverCap],
          deletedConversationIds: fullDeletedIds,
          appliedEventIds: []
        }),
        'utf8'
      );
      const fifoStore = new CloudStateStore(stateFileFifo, 'https://cloud.example.test', () => 3_000);
      expect(fifoStore.current.deletedConversationIds.length).toBe(MAX_DELETED_CONVERSATION_IDS);
      const mutBefore = fifoStore.getDeletedMutationCount();
      expect(fifoStore.markConversationDeletedInMemory('probe-over-cap')).toBe(true);
      expect(fifoStore.current.deletedConversationIds.length).toBe(MAX_DELETED_CONVERSATION_IDS);
      expect(fifoStore.getDeletedMutationCount()).toBe(mutBefore + 1);

      // End-to-end via `CloudConnector` with full 5,000 cap & failing offline push: `convOverCap` MUST persist to disk!
      const vaultFifo = new LocalProviderVault({ dataDir: dirFifo });
      await vaultFifo.setCloudSession({
        serverUrl: 'https://cloud.example.test', accessToken: 'tok-f', refreshToken: 'ref-f', expiresAt: 9_999_999_999_000,
        user: { userId: 'u-fifo', email: 'fifo@example.test', displayName: 'Fifo', providers: ['email'], createdAt: 1_000 }
      });
      const connFifo = new CloudConnector({
        dataDir: dirFifo,
        orchestrator: orch,
        providerVault: vaultFifo,
        defaultServerUrl: 'https://cloud.example.test',
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes('/v1/delta/pull')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 5, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            return { ok: false, status: 500, json: async () => ({ error: 'offline' }), text: async () => 'offline' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 3_000, devices: [] }), text: async () => '{}' };
        }
      });
      await expect(connFifo.unlockSync({ passphrase: 'fifo-pass' })).rejects.toThrow(/Cloud HTTP 500/);
      connFifo.close();
      const persistedFifo = JSON.parse(await readFile(stateFileFifo, 'utf8')) as { deletedConversationIds: string[] };
      expect(persistedFifo.deletedConversationIds.length).toBe(MAX_DELETED_CONVERSATION_IDS);
      expect(persistedFifo.deletedConversationIds).toContain(convOverCap);
    } finally {
      orch.close();
    }
  });
});
