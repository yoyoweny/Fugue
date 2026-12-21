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
import { observeLocalStandaloneConversationEvent, type ActiveStandaloneRunEntry } from './delta-event-observer.js';
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './delta-local-diff.js';
import { flushDeltaOutboxBatch } from './delta-transport.js';
import { deriveE2eeKey } from './e2ee-helpers.js';
import { CloudHttpClient } from './http-client.js';
import { CloudStateStore } from './state-store.js';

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

describe('Phase U4 Blind Audit Round 36 Closure (Async Rewind & Plan/State Sync Tracking)', () => {
  it('R36 P1-2: async rewind mid-withStateCardLock drops pre-rewind StateCard, and Edit & Resend mid-loadCloudClearanceMaps drops pre-rewind messages', async () => {
    const root = await makeTempDir('fugue-r36-p12-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const stateStore = new CloudStateStore(join(root, 'obs-state.json'), 'https://cloud.example.test', () => 1_410_000);
      const rewindEpochs = new Map<string, number>();

      // Case A: `run.finished` crosses `await withStateCardLock(...)` while `session.rewound` fires -> 0 pre-rewind `conversation_state` staged!
      const agentA = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Rewind Lock Race', engineType: 'native', modelId: 'gpt-4.1' });
      const outboxA: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      const runsA = new Map<string, ActiveStandaloneRunEntry>([['run-lock-1', { agentId: agentA.agentId, text: 'reply 1' }]]);
      let releaseCardLoad!: () => void;
      const cardLoadEnteredP = new Promise<void>((resEntered) => {
        const cardGateP = new Promise<void>((resGate) => { releaseCardLoad = resGate; });
        const obsCtxA = {
          isClosed: () => false,
          getSyncScope: () => ({ authEpoch: 1, userId: 'u-r36' }),
          orchestrator: orch,
          anchors: {
            loadStateCard: async () => {
              resEntered();
              await cardGateP;
              return makeCard({ slot1_goalAndHardConstraintsRef: ['PRE_REWIND_CARD'] });
            }
          },
          stateStore,
          outbox: outboxA,
          activeStandaloneRunText: runsA,
          rewindEpochs,
          flushRealtimeOutboxIfUnlocked: () => {}
        };
        observeLocalStandaloneConversationEvent(obsCtxA, {
          seq: 1,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: agentA.agentId,
          runId: 'run-lock-1',
          timestamp: 1_410_010,
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 }
          }
        });
      });
      await cardLoadEnteredP;
      // Fire `session.rewound` WHILE `loadStateCard` is inside `withStateCardLock`!
      observeLocalStandaloneConversationEvent(
        {
          isClosed: () => false,
          orchestrator: orch,
          stateStore,
          outbox: outboxA,
          activeStandaloneRunText: runsA,
          rewindEpochs,
          flushRealtimeOutboxIfUnlocked: () => {}
        },
        {
          seq: 2,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: agentA.agentId,
          runId: 'run-rewind-1',
          timestamp: 1_410_020,
          payload: { type: 'session.rewound', targetMessageId: 'm1', removedCount: 2, remainingCount: 0 }
        }
      );
      releaseCardLoad();
      await new Promise((r) => setTimeout(r, 30));
      expect(outboxA.pendingItemOutbox.has(`conversation_state:card:${agentA.agentId}`)).toBe(false);

      // Case B: "Edit & Resend" (`run.finished` crosses `await loadCloudClearanceMaps` while `session.rewound` + new `run.started` arrive) -> 0 pre-rewind messages staged!
      const agentB = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Edit Resend Race', engineType: 'native', modelId: 'gpt-4.1' });
      const outboxB: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      const runsB = new Map<string, ActiveStandaloneRunEntry>([
        ['run-old-1', { agentId: agentB.agentId, text: 'pre-rewind assistant answer', deferredUsers: [{ messageId: 'u-old-1', text: 'pre-rewind user prompt' }] }]
      ]);
      let releaseClearance!: () => void;
      const clearanceEnteredP = new Promise<void>((resEntered) => {
        const clearanceGateP = new Promise<void>((resGate) => { releaseClearance = resGate; });
        observeLocalStandaloneConversationEvent(
          {
            isClosed: () => false,
            getSyncScope: () => ({ authEpoch: 1, userId: 'u-r36' }),
            orchestrator: orch,
            knowledge: {
              listCollections: async () => {
                resEntered();
                await clearanceGateP;
                return [];
              },
              listDocuments: async () => []
            },
            stateStore,
            outbox: outboxB,
            activeStandaloneRunText: runsB,
            rewindEpochs,
            flushRealtimeOutboxIfUnlocked: () => {}
          },
          {
            seq: 1,
            projectId: GENERAL_WORKSPACE_PROJECT_ID,
            agentId: agentB.agentId,
            runId: 'run-old-1',
            timestamp: 1_410_100,
            payload: {
              type: 'run.finished',
              status: 'completed',
              totalUsage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 }
            }
          }
        );
      });
      await clearanceEnteredP;
      const liveObsCtxB = {
        isClosed: () => false,
        getSyncScope: () => ({ authEpoch: 1, userId: 'u-r36' }),
        orchestrator: orch,
        stateStore,
        outbox: outboxB,
        activeStandaloneRunText: runsB,
        rewindEpochs,
        flushRealtimeOutboxIfUnlocked: () => {}
      };
      // Rewind + immediate new run (`run-new-2`) start while stale Run 1 is still awaiting clearance!
      observeLocalStandaloneConversationEvent(liveObsCtxB, {
        seq: 2,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: agentB.agentId,
        runId: 'run-rewind-b',
        timestamp: 1_410_110,
        payload: { type: 'session.rewound', targetMessageId: 'u-old-1', removedCount: 2, remainingCount: 0 }
      });
      observeLocalStandaloneConversationEvent(liveObsCtxB, {
        seq: 3,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: agentB.agentId,
        runId: 'run-new-2',
        timestamp: 1_410_120,
        payload: { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot: generalWs }
      });
      releaseClearance();
      await new Promise((r) => setTimeout(r, 30));
      expect(outboxB.pendingEventOutbox).toHaveLength(0);
      expect(outboxB.pendingItemOutbox.size).toBe(0);
    } finally {
      orch.close();
    }
  });

  it('R36 P2-2: plan-only and whole-card state-only ACK track syncedConversationIds and emit deletion tombstones when deleted locally', async () => {
    const root = await makeTempDir('fugue-r36-p2-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      await vault.setCloudSession({
        serverUrl: 'https://cloud.example.test',
        accessToken: 'tok-p2',
        refreshToken: 'ref-p2',
        expiresAt: 9_999_999_999_000,
        user: { userId: 'u-r36-p2', email: 'p2@example.test', displayName: 'P2', providers: ['email'], createdAt: 1_411_000 }
      });
      const key = await deriveE2eeKey('r36-p2-pass');
      const stateP22 = new CloudStateStore(join(root, 'p22-state.json'), 'https://cloud.example.test', () => 3_000);
      const agentPlanOnly = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Plan Only', engineType: 'native', modelId: 'gpt-4.1' });
      const agentStateOnly = await orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'State Only', engineType: 'native', modelId: 'gpt-4.1' });
      const outboxP22: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map([
          [
            `conversation_plan:plan:${agentPlanOnly.agentId}`,
            {
              itemKind: 'conversation_plan',
              itemKey: `plan:${agentPlanOnly.agentId}`,
              calibratedTsMs: 3_010,
              deviceId: stateP22.getDeviceId(),
              payload: { conversationId: agentPlanOnly.agentId, plan: { agentId: agentPlanOnly.agentId, steps: [{ id: 's1', title: 'Step 1', status: 'pending' }], updatedAt: 3_010 } },
              digest: 'dig-plan-only'
            }
          ],
          [
            `conversation_state:card:${agentStateOnly.agentId}`,
            {
              itemKind: 'conversation_state',
              itemKey: `card:${agentStateOnly.agentId}`,
              calibratedTsMs: 3_020,
              deviceId: stateP22.getDeviceId(),
              payload: { conversationId: agentStateOnly.agentId, card: makeCard({ slot1_goalAndHardConstraintsRef: ['Whole Card Only'] }) },
              digest: 'dig-state-only'
            }
          ]
        ]),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      const httpClient = new CloudHttpClient({
        providerVault: vault,
        stateStore: stateP22,
        nowFn: () => 3_050,
        fetchImpl: async (_input, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            items?: Array<{ itemKind: string; itemKey: string; calibratedTsMs: number; deviceId: string }>;
          };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              latestSeq: 5,
              itemAcks: (body.items ?? []).map((it) => ({
                itemKind: it.itemKind, itemKey: it.itemKey, applied: true, winnerTsMs: it.calibratedTsMs, winnerDeviceId: it.deviceId
              })),
              eventAcks: []
            }),
            text: async () => '{}'
          };
        }
      });
      await flushDeltaOutboxBatch({
        stateStore: stateP22,
        httpClient,
        outbox: outboxP22,
        getUnlockedE2ee: () => ({ passphrase: 'r36-p2-pass', key: key.key, kdfSaltBase64: key.kdfSaltBase64, keyFingerprint: key.keyFingerprint }),
        markDeltaSupported: () => {}
      });
      expect(stateP22.current.syncedConversationIds).toContain(agentPlanOnly.agentId);
      expect(stateP22.current.syncedConversationIds).toContain(agentStateOnly.agentId);

      // Delete both locally -> `enqueueLocalStateDiffs()` stages deletion tombstones + `conversation.deleted`!
      orch.deleteAgent(agentPlanOnly.agentId);
      orch.deleteAgent(agentStateOnly.agentId);
      await enqueueLocalStateDiffs({ orchestrator: orch, providerVault: vault, stateStore: stateP22, outbox: outboxP22 });
      expect(outboxP22.pendingItemOutbox.get(`conversation_plan:plan:${agentPlanOnly.agentId}`)?.deleted).toBe(true);
      expect(outboxP22.pendingItemOutbox.get(`conversation_state:card:${agentStateOnly.agentId}`)?.deleted).toBe(true);
      expect(outboxP22.pendingEventOutbox.some((e) => e.conversationId === agentPlanOnly.agentId && e.eventType === 'conversation.deleted')).toBe(true);
      expect(outboxP22.pendingEventOutbox.some((e) => e.conversationId === agentStateOnly.agentId && e.eventType === 'conversation.deleted')).toBe(true);
    } finally {
      orch.close();
    }
  });
});
