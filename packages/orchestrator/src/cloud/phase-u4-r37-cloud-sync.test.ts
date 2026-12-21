import { mkdir, mkdtemp, rm } from 'node:fs/promises';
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
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './delta-local-diff.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './e2ee-helpers.js';
import { CloudStateStore } from './state-store.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('Phase U4 Blind Audit Round 37 Closure (2 P1 + 2 P2)', () => {
  it('R37 P1-1: online-deleted & ACKed conversation receiving delayed peer section creates 0 zombie disk StateCard and emits T > remote tombstone', async () => {
    const root = await makeTempDir('fugue-r37-p11-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const key = await deriveE2eeKey('r37-p11-pass');
      const dummyEnv = encryptE2eeEnvelope({
        payload: {},
        key: key.key,
        kdfSaltBase64: key.kdfSaltBase64,
        keyFingerprint: key.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote',
        now: 6_000
      });

      const stateStore = new CloudStateStore(join(root, 'state.json'), 'https://cloud.example.test', () => 5_500);
      const convId = 'conv-online-deleted-acked';
      // Simulate online deletion ALREADY ACKed: `syncedConversationIds` cleared, `pendingItemOutbox` empty,
      // and `itemVersions` holds the ACKed deletion tombstones while `itemDigests` has no live digest!
      stateStore.current.syncedConversationIds = [];
      stateStore.current.itemVersions[`conversation_meta:${convId}`] = { calibratedTsMs: 5_000, deviceId: stateStore.getDeviceId() };
      stateStore.current.itemVersions[`conversation_state:card:${convId}`] = { calibratedTsMs: 5_000, deviceId: stateStore.getDeviceId() };
      const outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      const diskCards = new Map<string, AnchoredStateCard>();
      let saveCalls = 0;
      const anchors = {
        loadStateCard: async (_p: string, id: string) => diskCards.get(id),
        saveStateCard: async (_p: string, id: string, c: AnchoredStateCard) => { saveCalls += 1; diskCards.set(id, c); },
        deleteStateCard: async (_p: string, id: string) => { diskCards.delete(id); }
      };

      // Delayed peer section `card:convId:goal @ T=6000` arrives after online delete was ACKed.
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors, stateStore, pendingItemOutbox: outbox.pendingItemOutbox },
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${convId}:goal`, calibratedTsMs: 6_000, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: convId, value: ['Delayed Peer Goal'] }
      );
      expect(saveCalls).toBe(0);
      expect(diskCards.has(convId)).toBe(false);
      expect(stateStore.current.itemVersions[`conversation_state:card:${convId}:goal`]?.calibratedTsMs).toBe(6_000);
      expect(stateStore.current.syncedConversationIds).toContain(convId);

      // Next `enqueueLocalStateDiffs()` emits whole-card deletion tombstone strictly > T=6000 to wipe the remote fragment!
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors, stateStore, outbox });
      const tombstone = outbox.pendingItemOutbox.get(`conversation_state:card:${convId}`);
      expect(tombstone?.deleted).toBe(true);
      expect(tombstone!.calibratedTsMs).toBeGreaterThan(6_000);
    } finally {
      orch.close();
    }
  });

  it('R37 P1-2: deleted && section with no disk card creates 0 empty StateCard with 0 echo-push, and clean initial desktop merges concurrent Mobile A + Mobile B sections losslessly with 0 whole-card echo', async () => {
    const root = await makeTempDir('fugue-r37-p12-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const key = await deriveE2eeKey('r37-p12-pass');
      const dummyEnv = encryptE2eeEnvelope({
        payload: {},
        key: key.key,
        kdfSaltBase64: key.kdfSaltBase64,
        keyFingerprint: key.keyFingerprint,
        revision: 1,
        deviceId: 'dev-mobile-a',
        now: 2_000
      });

      // Case A: `deleted && section` with no local disk card -> 0 disk writes and 0 echo-push!
      const stateA = new CloudStateStore(join(root, 'state-a.json'), 'https://cloud.example.test', () => 2_100);
      const agentA = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'No Disk Card', engineType: 'native', modelId: 'gpt-4.1' });
      const diskCardsA = new Map<string, AnchoredStateCard>();
      let saveCallsA = 0;
      const anchorsA = {
        loadStateCard: async (_p: string, id: string) => diskCardsA.get(id),
        saveStateCard: async (_p: string, id: string, c: AnchoredStateCard) => { saveCallsA += 1; diskCardsA.set(id, c); },
        deleteStateCard: async (_p: string, id: string) => { diskCardsA.delete(id); }
      };
      const outboxA: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors: anchorsA, stateStore: stateA, pendingItemOutbox: outboxA.pendingItemOutbox },
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${agentA.agentId}:goal`, calibratedTsMs: 2_000, deviceId: 'dev-mobile-a', deleted: true, envelope: dummyEnv },
        { conversationId: agentA.agentId, deleted: true }
      );
      expect(saveCallsA).toBe(0);
      expect(diskCardsA.has(agentA.agentId)).toBe(false);
      expect(stateA.current.itemVersions[`conversation_state:card:${agentA.agentId}:goal`]?.calibratedTsMs).toBe(2_000);
      expect(stateA.current.itemDigests[`conversation_state:card:${agentA.agentId}`]).toBeUndefined();
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors: anchorsA, stateStore: stateA, outbox: outboxA });
      expect(outboxA.pendingItemOutbox.has(`conversation_state:card:${agentA.agentId}`)).toBe(false);

      // Case B: Clean desktop receives Mobile A `goal @ T=2000` -> 0 whole-card echo-push -> later receives concurrent offline Mobile B `next_steps @ T=1950` -> lossless merge!
      const stateB = new CloudStateStore(join(root, 'state-b.json'), 'https://cloud.example.test', () => 2_200);
      const agentB = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Clean Multi-Mobile', engineType: 'native', modelId: 'gpt-4.1' });
      const diskCardsB = new Map<string, AnchoredStateCard>();
      const anchorsB = {
        loadStateCard: async (_p: string, id: string) => diskCardsB.get(id),
        saveStateCard: async (_p: string, id: string, c: AnchoredStateCard) => { diskCardsB.set(id, c); },
        deleteStateCard: async (_p: string, id: string) => { diskCardsB.delete(id); }
      };
      const outboxB: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };

      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors: anchorsB, stateStore: stateB, pendingItemOutbox: outboxB.pendingItemOutbox },
        { seq: 2, itemKind: 'conversation_state', itemKey: `card:${agentB.agentId}:goal`, calibratedTsMs: 2_000, deviceId: 'dev-mobile-a', envelope: dummyEnv },
        { conversationId: agentB.agentId, value: ['Goal From Mobile A'] }
      );
      expect(diskCardsB.get(agentB.agentId)?.slot1_goalAndHardConstraintsRef).toEqual(['Goal From Mobile A']);
      // Zero spurious `T=2001` whole-card echo-push!
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors: anchorsB, stateStore: stateB, outbox: outboxB });
      expect(outboxB.pendingItemOutbox.has(`conversation_state:card:${agentB.agentId}`)).toBe(false);
      expect(stateB.current.itemVersions[`conversation_state:card:${agentB.agentId}`]).toBeUndefined();

      // Delayed concurrent offline Mobile B section `next_steps @ T=1950` merges losslessly alongside Mobile A's `goal`!
      await applyIncomingLwwItem(
        { orchestrator: orch, providerVault: vault, anchors: anchorsB, stateStore: stateB, pendingItemOutbox: outboxB.pendingItemOutbox },
        { seq: 3, itemKind: 'conversation_state', itemKey: `card:${agentB.agentId}:next_steps`, calibratedTsMs: 1_950, deviceId: 'dev-mobile-b', envelope: dummyEnv },
        { conversationId: agentB.agentId, value: ['Next Step From Mobile B'] }
      );
      expect(diskCardsB.get(agentB.agentId)?.slot1_goalAndHardConstraintsRef).toEqual(['Goal From Mobile A']);
      expect(diskCardsB.get(agentB.agentId)?.slot7_pendingNextSteps).toEqual(['Next Step From Mobile B']);
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, anchors: anchorsB, stateStore: stateB, outbox: outboxB });
      expect(outboxB.pendingItemOutbox.has(`conversation_state:card:${agentB.agentId}`)).toBe(false);
    } finally {
      orch.close();
    }
  });

  it('R37 P2-1 & P2-2: same-device echo whole-card tombstone cleans section digests/versions, and same-device echo events maintain syncedConversationIds', async () => {
    const root = await makeTempDir('fugue-r37-p2-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const stateStore = new CloudStateStore(join(root, 'echo-state.json'), 'https://cloud.example.test', () => 3_000);
      const localDevId = stateStore.getDeviceId();
      const key = await deriveE2eeKey('r37-p2-pass');
      const dummyEnv = encryptE2eeEnvelope({
        payload: {},
        key: key.key,
        kdfSaltBase64: key.kdfSaltBase64,
        keyFingerprint: key.keyFingerprint,
        revision: 1,
        deviceId: localDevId,
        now: 3_000
      });

      // P2-1: Same-device echo of whole-card `conversation_state` deletion tombstone cleans section `itemDigests` & advances `itemVersions`.
      const convCard = 'conv-echo-card';
      stateStore.current.itemVersions[`conversation_state:card:${convCard}:goal`] = { calibratedTsMs: 2_000, deviceId: 'dev-other' };
      stateStore.current.itemDigests[`conversation_state:card:${convCard}:goal`] = 'stale-goal-digest';
      stateStore.current.itemVersions[`conversation_state:card:${convCard}:focus`] = { calibratedTsMs: 4_000, deviceId: 'dev-other' };
      stateStore.current.itemDigests[`conversation_state:card:${convCard}:focus`] = 'newer-focus-digest';
      const outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      await applyIncomingLwwItem(
        {
          orchestrator: orch,
          providerVault: vault,
          anchors: { saveStateCard: async () => {}, deleteStateCard: async () => {} },
          stateStore,
          pendingItemOutbox: outbox.pendingItemOutbox
        },
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${convCard}`, calibratedTsMs: 3_000, deviceId: localDevId, deleted: true, envelope: dummyEnv },
        { conversationId: convCard, deleted: true }
      );
      expect(stateStore.current.itemVersions[`conversation_state:card:${convCard}:goal`]?.calibratedTsMs).toBe(3_000);
      expect(stateStore.current.itemDigests[`conversation_state:card:${convCard}:goal`]).toBeUndefined();
      // Newer section (`T=4000 > 3000`) stays intact!
      expect(stateStore.current.itemVersions[`conversation_state:card:${convCard}:focus`]?.calibratedTsMs).toBe(4_000);
      expect(stateStore.current.itemDigests[`conversation_state:card:${convCard}:focus`]).toBe('newer-focus-digest');

      // P2-2: Same-device echo `message.user` adds `conversationId` to `syncedConversationIds`; same-device echo `conversation.deleted` removes it!
      const convEvt = 'conv-echo-evt';
      await applyIncomingConversationEvent(
        { orchestrator: orch, stateStore },
        { seq: 2, eventId: 'evt-echo-u1', conversationId: convEvt, eventType: 'message.user', calibratedTsMs: 3_100, deviceId: localDevId, envelope: dummyEnv },
        { conversationId: convEvt, messageId: 'evt-echo-u1', role: 'user', text: 'hello' }
      );
      expect(stateStore.current.syncedConversationIds).toContain(convEvt);

      await applyIncomingConversationEvent(
        { orchestrator: orch, stateStore },
        { seq: 3, eventId: 'evt-echo-del1', conversationId: convEvt, eventType: 'conversation.deleted', calibratedTsMs: 3_200, deviceId: localDevId, envelope: dummyEnv },
        { conversationId: convEvt, calibratedTsMs: 3_200 }
      );
      expect(stateStore.current.syncedConversationIds).not.toContain(convEvt);
    } finally {
      orch.close();
    }
  });
});
