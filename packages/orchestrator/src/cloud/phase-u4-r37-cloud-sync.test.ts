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
});
