import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AcpBridge } from '@fugue/bridges';
import { buildDeltaCatchupHandoff } from '@fugue/client-core';
import { repairOrphanToolCalls } from '@fugue/core';
import {
  createEventEnvelope,
  type CanonicalMessage,
  type CloudDeltaPushEventAck,
  type CloudDeltaPushItemAck,
  type CloudDeltaPushRequest,
  type CloudSyncEventRecord,
  type CloudSyncItemRecord,
  type EventEnvelope,
  type SyncedConversationMessagePayload
} from '@fugue/protocol';
import { FileTier0AnchorStore } from '@fugue/trace';
import { CloudConnector } from './cloud/cloud-connector.js';
import {
  applyIncomingConversationEvent,
  isTurnAdvancingUserMessage
} from './cloud/delta-apply-events.js';
import { applyIncomingLwwItem } from './cloud/delta-apply-items.js';
import { decryptAndApplyDeltaBatch } from './cloud/delta-transport.js';
import { decryptE2eeEnvelope, deriveE2eeKey, encryptE2eeEnvelope } from './cloud/e2ee-helpers.js';
import { applyDomainSnapshot, captureDomainSnapshot } from './cloud/legacy-domain-snapshot.js';
import { CloudStateStore } from './cloud/state-store.js';
import { GENERAL_WORKSPACE_PROJECT_ID, LocalWorkspaceOrchestrator } from './orchestrator.js';
import { LocalProviderVault } from './provider-vault.js';
import {
  AgentSessionHost,
  createRecallSessionHistoryTool,
  updateDeterministicStateCard,
  type SessionBridge
} from './session-host.js';
import { buildBridgeToolResultBlock } from './session/bridge-tool-result.js';
import { extractDeterministicSignals } from './session/state-card-signals.js';
import { AUTO_RESUME_PROMPT_PREFIX, OrchestratorStore } from './store.js';

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function makeFakeBridge(
  engineType: SessionBridge['engineType'],
  runner: (
    params: Parameters<SessionBridge['dispatchPrompt']>[0]
  ) => AsyncIterable<EventEnvelope>
): SessionBridge {
  return {
    engineType,
    capabilities: {
      supportsInteractiveApproval: true,
      supportsSessionHistory: false,
      supportsMidRunModelSwitch: false,
      supportsTokenUsage: true
    },
    async isAvailable() {
      return true;
    },
    dispatchPrompt(params) {
      return runner(params);
    }
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Timed out waiting for async cloud sync push.');
}

describe('Phase U1 Blind-Audit Round 2 Regressions (P0-1, P1-1..P1-4, P2-1, P2-2)', () => {
  it('P0-1: real CloudConnector observing 2-turn standalone ACP run (acp:dsh -> acp:claude-code) pushes exact 1:1 events with 0 Turn-1 duplicates and realtime Turn-2 attribution', async () => {
    const tmpDir = await makeTempDir('fugue-r2-p01-cloud-acp-');
    const dataDir = path.join(tmpDir, 'data');
    const generalWs = path.join(tmpDir, 'general');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(generalWs, { recursive: true });

    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const vault = new LocalProviderVault({ dataDir });
    await orchestrator.ensureGeneralWorkspace(generalWs);

    let seqCounter = 0;
    const pushedEvents: CloudSyncEventRecord[] = [];
    const seenEventIds = new Set<string>();
    const itemsByKey = new Map<string, CloudSyncItemRecord>();

    const fetchImpl = async (input: string | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string' && init.body.length > 0
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      const reply = (status: number, payload: unknown) => ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => payload,
        text: async () => JSON.stringify(payload)
      });

      if (method === 'GET' && url.pathname === '/v1/time') {
        return reply(200, { serverTimeMs: 1_700_000_000_000 });
      }
      if (method === 'POST' && url.pathname === '/v1/auth/email/verify') {
        return reply(200, {
          accessToken: 'tok_r2_p01',
          refreshToken: 'ref_r2_p01',
          expiresAt: Date.now() + 3_600_000,
          user: {
            userId: 'usr_r2',
            email: 'r2@example.test',
            displayName: 'R2 Tester',
            providers: ['email'],
            createdAt: 1_700_000_000_000
          }
        });
      }
      if (method === 'GET' && url.pathname === '/v1/devices') {
        return reply(200, { devices: [] });
      }
      if (method === 'GET' && url.pathname === '/v1/delta/pull') {
        return reply(200, {
          serverTimeMs: 1_700_000_000_000,
          latestSeq: seqCounter,
          hasMore: false,
          items: [],
          events: []
        });
      }
      if (method === 'POST' && url.pathname === '/v1/delta/push') {
        const req = body as unknown as CloudDeltaPushRequest;
        const itemAcks: CloudDeltaPushItemAck[] = (req.items ?? []).map((item) => {
          seqCounter += 1;
          const stored: CloudSyncItemRecord = { ...item, seq: seqCounter };
          itemsByKey.set(`${item.itemKind}:${item.itemKey}`, stored);
          return {
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            applied: true,
            seq: seqCounter,
            winnerTsMs: item.calibratedTsMs,
            winnerDeviceId: item.deviceId
          };
        });
        const eventAcks: CloudDeltaPushEventAck[] = (req.events ?? []).map((evt) => {
          const dup = seenEventIds.has(evt.eventId);
          seqCounter += 1;
          if (!dup) {
            seenEventIds.add(evt.eventId);
            pushedEvents.push({ ...evt, seq: seqCounter });
          }
          return {
            eventId: evt.eventId,
            accepted: true,
            deduplicated: dup,
            seq: seqCounter
          };
        });
        return reply(200, {
          serverTimeMs: 1_700_000_000_000,
          latestSeq: seqCounter,
          itemAcks,
          eventAcks
        });
      }
      return reply(404, { error: 'not_found' });
    };

    const dshBridge = makeFakeBridge('acp:dsh', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'deepseek-chat', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'DSH Turn 1 reply' });
      yield next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 8 }
      });
    });

    const claudeBridge = makeFakeBridge('acp:claude-code', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'claude-sonnet-4', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Claude Turn 2 reply' });
      yield next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
      });
    });

    const connector = new CloudConnector({
      dataDir,
      orchestrator,
      providerVault: vault,
      defaultServerUrl: 'https://sync.fugue.example',
      fetchImpl: fetchImpl as unknown as typeof fetch
    });
    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'acp:dsh': dshBridge, 'acp:claude-code': claudeBridge },
      enableBridgeFallbackToNative: false
    });

    try {
      const passphrase = 'r2-passphrase-strong-99';
      await connector.verifyEmail({ email: 'r2@example.test', code: '123456' });
      await connector.unlockSync({ passphrase });

      const agent = await orchestrator.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Standalone ACP Sync',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });

      // Turn 1 on acp:dsh
      await host.runAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: agent.agentId,
        prompt: 'Turn 1 question'
      });
      await waitUntil(
        () => pushedEvents.filter((e) => e.eventType === 'message.assistant_result').length === 1
      );

      // Switch to acp:claude-code for Turn 2
      store.updateAgentConfig({
        agentId: agent.agentId,
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4'
      });
      await host.runAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: agent.agentId,
        prompt: 'Turn 2 followup'
      });
      // Must be pushed in REALTIME (before periodic syncNow!)
      await waitUntil(
        () => pushedEvents.filter((e) => e.eventType === 'message.assistant_result').length === 2
      );

      // Periodic syncNow() must NOT duplicate Turn 1 or Turn 2!
      await connector.syncNow();

      const decryptedPayloads: SyncedConversationMessagePayload[] = [];
      for (const rec of pushedEvents) {
        const dec = await decryptE2eeEnvelope({ envelope: rec.envelope, passphrase });
        decryptedPayloads.push(dec.payload as SyncedConversationMessagePayload);
      }

      expect(pushedEvents).toHaveLength(4);
      const assistantEvents = decryptedPayloads.filter((p) => p.role === 'assistant');
      expect(assistantEvents).toHaveLength(2);
      expect(assistantEvents[0]?.text).toBe('DSH Turn 1 reply');
      expect(assistantEvents[0]?.originEngineType).toBe('acp:dsh');
      expect(assistantEvents[0]?.originModelId).toBe('deepseek-chat');
      expect(assistantEvents[1]?.text).toBe('Claude Turn 2 reply');
      expect(assistantEvents[1]?.originEngineType).toBe('acp:claude-code');
      expect(assistantEvents[1]?.originModelId).toBe('claude-sonnet-4');
      // Exact 1:1 messageId alignment with SQLite canonical rows (0 synthetic fallback IDs)
      const storedIds = new Set(store.listAgentMessages(agent.agentId).map((m) => m.id));
      for (const rec of pushedEvents) {
        expect(storedIds.has(rec.eventId)).toBe(true);
      }
    } finally {
      connector.close();
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-1 + P1-2 + P2-1: UTF-16 event tie-break, 1-based synced turnIndex surviving handoff/StateCard/recall, legacy snapshot attribution, and unimplemented itemKinds guard', async () => {
    const tmpDir = await makeTempDir('fugue-r2-p11-p12-p21-');
    const generalWs = path.join(tmpDir, 'general');
    await fs.mkdir(generalWs, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const vault = new LocalProviderVault({ dataDir: path.join(tmpDir, 'vault') });
    await orchestrator.ensureGeneralWorkspace(generalWs);

    try {
      const cloudState = new CloudStateStore(
        path.join(tmpDir, 'cloud-meta.json'),
        'https://sync.fugue.example',
        () => 1_000
      );
      const passphrase = 'lww-r2-passphrase';
      const derived = await deriveE2eeKey(passphrase);
      const unlocked = { passphrase, ...derived };

      // P1-1: Tied calibratedTsMs with mixed-case deviceId ('a-mac' vs 'Z-win') -> 'Z-win' applied first
      const appliedOrder: string[] = [];
      const makeEncryptedEvt = (
        seq: number,
        eventId: string,
        deviceId: string,
        text: string
      ): CloudSyncEventRecord => ({
        seq,
        eventId,
        conversationId: 'conv_order',
        eventType: 'message.user',
        calibratedTsMs: 5_000,
        deviceId,
        envelope: encryptE2eeEnvelope({
          payload: {
            messageId: eventId,
            conversationId: 'conv_order',
            role: 'user',
            text,
            modelId: 'deepseek-chat',
            calibratedTsMs: 5_000,
            sourceDeviceId: deviceId
          } satisfies SyncedConversationMessagePayload,
          key: unlocked.key,
          kdfSaltBase64: unlocked.kdfSaltBase64,
          keyFingerprint: unlocked.keyFingerprint,
          revision: 1,
          deviceId,
          now: 5_000
        })
      });

      await decryptAndApplyDeltaBatch(
        {
          getUnlockedE2ee: () => unlocked,
          setUnlockedE2ee: () => {},
          applyItemsCtx: {
            orchestrator,
            providerVault: vault,
            stateStore: cloudState,
            pendingItemOutbox: new Map()
          },
          applyEventsCtx: {
            orchestrator,
            stateStore: cloudState,
            onStandaloneSessionSynced: (_id, msgs) => {
              const last = msgs[msgs.length - 1];
              if (last) appliedOrder.push(last.id);
            }
          }
        },
        [],
        [
          makeEncryptedEvt(1, 'evt_a_mac', 'a-mac', 'From lowercase a-mac'),
          makeEncryptedEvt(2, 'evt_Z_win', 'Z-win', 'From uppercase Z-win')
        ]
      );
      expect(appliedOrder[0]).toBe('evt_Z_win');

      // P1-2: Cloud-synced messages use 1-based turnIndex so Message 0 survives handoff, StateCard, & recall
      await applyIncomingConversationEvent(
        { orchestrator, stateStore: cloudState },
        {
          seq: 10,
          eventId: 'sync_u0',
          conversationId: 'conv_turn1',
          eventType: 'message.user',
          calibratedTsMs: 1_000,
          deviceId: 'remote_1',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 1_000,
            updatedByDeviceId: 'remote_1'
          }
        },
        {
          messageId: 'sync_u0',
          conversationId: 'conv_turn1',
          role: 'user',
          text: 'CRITICAL_MESSAGE_ZERO_DIRECTIVE',
          modelId: 'deepseek-chat',
          calibratedTsMs: 1_000,
          sourceDeviceId: 'remote_1'
        }
      );
      await applyIncomingConversationEvent(
        { orchestrator, stateStore: cloudState },
        {
          seq: 11,
          eventId: 'sync_a0',
          conversationId: 'conv_turn1',
          eventType: 'message.assistant_result',
          calibratedTsMs: 1_100,
          deviceId: 'remote_1',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 1_100,
            updatedByDeviceId: 'remote_1'
          }
        },
        {
          messageId: 'sync_a0',
          conversationId: 'conv_turn1',
          role: 'assistant',
          text: 'ACK_MESSAGE_ZERO',
          modelId: 'deepseek-chat',
          originEngineType: 'acp:dsh',
          originModelId: 'deepseek-chat',
          calibratedTsMs: 1_100,
          sourceDeviceId: 'remote_1'
        }
      );

      await applyIncomingConversationEvent(
        { orchestrator, stateStore: cloudState },
        {
          seq: 12,
          eventId: 'sync_u1',
          conversationId: 'conv_turn1',
          eventType: 'message.user',
          calibratedTsMs: 1_200,
          deviceId: 'remote_1',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 1_200,
            updatedByDeviceId: 'remote_1'
          }
        },
        {
          messageId: 'sync_u1',
          conversationId: 'conv_turn1',
          role: 'user',
          text: 'TURN_TWO_ONLY_MARKER',
          modelId: 'deepseek-chat',
          calibratedTsMs: 1_200,
          sourceDeviceId: 'remote_1'
        }
      );

      const syncedMsgs = store.listAgentMessages('conv_turn1');
      expect(syncedMsgs.every((m) => m.turnIndex >= 1)).toBe(true);
      expect(syncedMsgs.map((m) => m.turnIndex)).toEqual([1, 1, 2]);
      const deltaHandoff = buildDeltaCatchupHandoff({
        messages: syncedMsgs,
        targetEngine: 'acp:claude-code',
        lastSyncedTurn: 0
      });
      expect(deltaHandoff.summaryMarkdown).toContain('CRITICAL_MESSAGE_ZERO_DIRECTIVE');

      const anchors = new FileTier0AnchorStore(path.join(tmpDir, 'anchors'));
      const cardRes = await updateDeterministicStateCard({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: 'conv_turn1',
        workspaceRoot: generalWs,
        messages: syncedMsgs,
        anchors,
        incrementGeneration: true
      });
      expect(cardRes.stateCard?.slot5_keyUserDirectivesVerbatim).toContain(
        'CRITICAL_MESSAGE_ZERO_DIRECTIVE'
      );

      // P1-4 (Round 3): Real startTurn/endTurn schema verifies Turn 1 included & Turn 2 excluded
      const recallTool = createRecallSessionHistoryTool({
        getMessages: () => syncedMsgs,
        getArtifactDirs: () => []
      });
      const recallRes = await recallTool.execute(
        { startTurn: 1, endTurn: 1 },
        {
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: 'conv_turn1',
          runId: 'r_recall',
          workspaceRoot: generalWs,
          artifactDir: path.join(tmpDir, 'art'),
          snapshotDir: path.join(tmpDir, 'snap')
        }
      );
      expect(recallRes.ok).toBe(true);
      expect(recallRes.output).toContain('CRITICAL_MESSAGE_ZERO_DIRECTIVE');
      expect(recallRes.output).not.toContain('TURN_TWO_ONLY_MARKER');

      // P1-2 (Round 3): Total-order comparator preserves equal-ms local [user, assistant(tool_call), tool(tool_result), assistant]
      await orchestrator.createAgent({
        agentId: 'conv_eq_ms',
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Equal Ms Tool Turn',
        engineType: 'native',
        modelId: 'deepseek-chat'
      });
      store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: 'conv_eq_ms',
        modelId: 'deepseek-chat',
        messages: [
          {
            id: 'eq_u1',
            role: 'user',
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'text', text: 'Run local tool' }]
          },
          {
            id: 'eq_a1_call',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'tool_call', callId: 'c_eq', toolName: 'read_file', args: { path: 'a.ts' } }]
          },
          {
            id: 'eq_t1_res',
            role: 'tool',
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'tool_result', callId: 'c_eq', toolName: 'read_file', content: 'ok', isError: false }]
          },
          {
            id: 'eq_a1_final',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'text', text: 'Local tool finished.' }]
          }
        ]
      });
      await applyIncomingConversationEvent(
        { orchestrator, stateStore: cloudState },
        {
          seq: 20,
          eventId: 'eq_remote_u2',
          conversationId: 'conv_eq_ms',
          eventType: 'message.user',
          calibratedTsMs: 200,
          deviceId: 'remote_2',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 200,
            updatedByDeviceId: 'remote_2'
          }
        },
        {
          messageId: 'eq_remote_u2',
          conversationId: 'conv_eq_ms',
          role: 'user',
          text: 'Remote Turn 2',
          modelId: 'deepseek-chat',
          calibratedTsMs: 200,
          sourceDeviceId: 'remote_2'
        }
      );
      const eqMerged = store.listAgentMessages('conv_eq_ms');
      expect(eqMerged.map((m) => m.id)).toEqual([
        'eq_u1',
        'eq_a1_call',
        'eq_t1_res',
        'eq_a1_final',
        'eq_remote_u2'
      ]);
      expect(eqMerged.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user']);
      expect(eqMerged.map((m) => m.turnIndex)).toEqual([1, 1, 1, 1, 2]);

      // P1-2: Legacy domain snapshot preserves originEngineType / originModelId & 1-based turnIndex
      const snap = (await captureDomainSnapshot(
        { orchestrator, providerVault: vault },
        'standalone_sessions'
      )) as { sessions: Array<{ agent: { agentId: string }; messages: CanonicalMessage[] }> };
      const capturedConv = snap.sessions.find((s) => s.agent.agentId === 'conv_turn1');
      expect(capturedConv?.messages[0]?.turnIndex).toBe(1);
      expect(capturedConv?.messages[1]?.originEngineType).toBe('acp:dsh');
      expect(capturedConv?.messages[1]?.originModelId).toBe('deepseek-chat');

      // Applying legacy remote snapshot with 0-based turnIndex normalizes to >= 1
      const store2 = new OrchestratorStore(':memory:');
      const orch2 = new LocalWorkspaceOrchestrator({ store: store2 });
      await orch2.ensureGeneralWorkspace(generalWs);
      try {
        await applyDomainSnapshot({ orchestrator: orch2, providerVault: vault }, 'standalone_sessions', {
          sessions: [
            {
              agent: store.getAgent('conv_turn1'),
              messages: capturedConv?.messages.map((m, i) => ({ ...m, turnIndex: i }))
            }
          ]
        });
        const appliedMsgs = store2.listAgentMessages('conv_turn1');
        expect(appliedMsgs.every((m) => m.turnIndex >= 1)).toBe(true);
        expect(appliedMsgs[1]?.originEngineType).toBe('acp:dsh');
      } finally {
        store2.close();
      }

      // P2-1: Unimplemented conversation_state / conversation_plan itemKinds do NOT poison LWW metadata
      const dummyEnv = {
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: 9_999,
        updatedByDeviceId: 'remote_2'
      };
      for (const kind of ['conversation_state', 'conversation_plan'] as const) {
        await applyIncomingLwwItem(
          {
            orchestrator,
            providerVault: vault,
            stateStore: cloudState,
            pendingItemOutbox: new Map()
          },
          {
            seq: 99,
            itemKind: kind,
            itemKey: 'conv_turn1',
            calibratedTsMs: 9_999,
            deviceId: 'remote_2',
            envelope: dummyEnv
          },
          { stub: true }
        );
        expect(cloudState.current.itemVersions[`${kind}:conv_turn1`]).toBeUndefined();
        expect(cloudState.current.itemDigests[`${kind}:conv_turn1`]).toBeUndefined();
      }
    } finally {
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-3 + P1-4 + P2-2: updateAgentConfig isolation invalidation, rewind lastEngineType recompute, incremental ACP in_progress diffs/archival, NaN turn guard, and pre-JSON Windows arg scrubbing', async () => {
    const tmpDir = await makeTempDir('fugue-r2-p13-p14-p22-');
    const workspaceDir = path.join(tmpDir, 'repo');
    const wtDir = path.join(tmpDir, 'wt');
    const dataDir = path.join(tmpDir, 'data');
    const artifactDir = path.join(dataDir, 'artifacts');
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(wtDir, { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });

    const bigLine = 'INCREMENTAL_ACP_STREAM_CHUNK_0123456789_PAYLOAD';
    const mockAcpScript = path.join(tmpDir, 'mock-incremental-acp.mjs');
    await fs.writeFile(
      mockAcpScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'inc_acp_sess_1' } });
  } else if (msg.method === 'session/prompt') {
    const bigChunk1 = Array.from({ length: 60 }, (_, i) => '${bigLine}_A_' + i).join('\\n');
    const bigChunk2 = Array.from({ length: 60 }, (_, i) => '${bigLine}_B_' + i).join('\\n');
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'inc_acp_sess_1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'inc_c1',
          title: 'stream_patch',
          rawInput: { target: 'multi' }
        }
      }
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'inc_acp_sess_1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'inc_c1',
          status: 'in_progress',
          content: [
            { type: 'content', content: { type: 'text', text: bigChunk1 } },
            { type: 'diff', path: 'src/inc-a.ts', oldText: 'const x = 1;', newText: 'const x = 2;' }
          ]
        }
      }
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'inc_acp_sess_1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'inc_c1',
          status: 'in_progress',
          content: [
            { type: 'content', content: { type: 'text', text: bigChunk2 } },
            { type: 'diff', path: 'src/inc-b.ts', oldText: 'const y = 1;', newText: 'const y = 3;' }
          ]
        }
      }
    });
    // Terminal completed frame carries ONLY toolCallId + status!
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'inc_acp_sess_1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'inc_c1',
          status: 'completed'
        }
      }
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'inc_acp_sess_1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Incremental patch finished.' }
        }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 30, outputTokens: 15 } } });
  }
});
`,
      'utf8'
    );

    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const acpBridge = new AcpBridge({
      engineType: 'acp:dsh',
      command: process.execPath,
      args: [mockAcpScript],
      timeoutMs: 15_000,
      initializeTimeoutMs: 10_000
    });
    const claudeBridge = makeFakeBridge('acp:claude-code', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'claude-sonnet-4', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Turn 2 by Claude' });
      yield next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
      });
    });

    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'acp:dsh': acpBridge, 'acp:claude-code': claudeBridge },
      enableBridgeFallbackToNative: false,
      kernelOptions: { artifactDir }
    });

    try {
      const project = await orchestrator.registerProject('Round2Repo', workspaceDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Round2 Agent',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });

      // P1-4: Real AcpBridge incremental in_progress tool_call_update archival + multi-file diffs
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Run incremental patch'
      });
      const msgsAfterT1 = store.listAgentMessages(agent.agentId);
      const toolBlock = msgsAfterT1
        .find((m) => m.role === 'tool')
        ?.blocks.find((b) => b.type === 'tool_result');
      expect(toolBlock?.type).toBe('tool_result');
      if (toolBlock?.type === 'tool_result') {
        const idMatch = /artifact=([a-f0-9]+)/.exec(toolBlock.content);
        expect(idMatch?.[1]).toBeTruthy();
        const recallTool = createRecallSessionHistoryTool({
          getMessages: () => msgsAfterT1,
          getArtifactDirs: () => [artifactDir]
        });
        const recalled = await recallTool.execute(
          { artifactId: idMatch![1]! },
          {
            projectId: project.projectId,
            agentId: agent.agentId,
            runId: 'inc_recall',
            workspaceRoot: workspaceDir,
            artifactDir,
            snapshotDir: path.join(dataDir, 'snap')
          }
        );
        expect(recalled.ok).toBe(true);
        expect(recalled.output).toContain(`${bigLine}_A_59`);
        expect(recalled.output).toContain(`${bigLine}_B_59`);
        expect(recalled.output).toContain('[file.diff | path=src/inc-a.ts | +1/-1]');
        expect(recalled.output).toContain('[file.diff | path=src/inc-b.ts | +1/-1]');
      }
      const cardAfterT1 = await host.anchors.loadStateCard?.(project.projectId, agent.agentId);
      const incLedgerA = cardAfterT1?.slot3_modifiedFilesLedger.find((f) => f.path === 'src/inc-a.ts');
      const incLedgerB = cardAfterT1?.slot3_modifiedFilesLedger.find((f) => f.path === 'src/inc-b.ts');
      expect(incLedgerA?.changeSummary).toContain('+1/-1');
      expect(incLedgerB?.changeSummary).toContain('+1/-1');

      // P1-3b: Switch to claude-code for Turn 2, rewind Turn 2, then run acp:dsh again:
      // session.lastEngineType must be recomputed back to 'acp:dsh' (NO bogus claude -> dsh switch!)
      store.updateAgentConfig({
        agentId: agent.agentId,
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Turn 2 on Claude'
      });
      const turn2UserMsg = store
        .listAgentMessages(agent.agentId)
        .filter((m) => m.role === 'user')
        .at(-1);
      expect(turn2UserMsg).toBeDefined();
      await host.rewindToMessage({
        agentId: agent.agentId,
        messageId: turn2UserMsg!.id,
        restoreFiles: false
      });

      store.updateAgentConfig({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Turn 2 redone on DSH'
      });
      const cardAfterRewindRedo = await host.anchors.loadStateCard?.(
        project.projectId,
        agent.agentId
      );
      const bogusSwitch = (cardAfterRewindRedo?.slot2_architecturalConsensus ?? []).some((line) =>
        line.includes('acp:claude-code -> acp:dsh')
      );
      expect(bogusSwitch).toBe(false);

      // P1-3a: Direct store.updateAgentConfig isolationMode change atomically invalidates handles & syncs cwd
      store.updateAgentWorktree(agent.agentId, {
        isolationMode: 'git_worktree',
        worktreePath: wtDir,
        worktreeBranch: 'fugue/r2'
      });
      store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        acpSessionId: 'sess_in_wt',
        cwd: wtDir,
        lastSyncedTurn: 5
      });
      store.updateAgentConfig({
        agentId: agent.agentId,
        isolationMode: 'shared_tree'
      });
      const handleAfterConfig = store.getEngineHandle(agent.agentId, 'acp:dsh');
      expect(handleAfterConfig?.acpSessionId).toBeUndefined();
      expect(handleAfterConfig?.lastSyncedTurn).toBe(0);
      expect(handleAfterConfig?.cwd).toBe(project.workspaceRoot);

      // P2-2: NaN maxValidTurn safely invalidates active handle (treated as 0)
      store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        acpSessionId: 'sess_nan_guard',
        cwd: project.workspaceRoot,
        lastSyncedTurn: 3
      });
      expect(store.invalidateEngineHandlesAfterTurn(agent.agentId, Number.NaN)).toBe(1);
      expect(store.getEngineHandle(agent.agentId, 'acp:dsh')?.acpSessionId).toBeUndefined();

      // P2-1 (Round 3): EngineHandlesRepo.upsert guards NaN numeric columns cleanly
      const nanUpsert = store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        acpSessionId: 'sess_nan_upsert',
        cwd: project.workspaceRoot,
        lastSyncedTurn: Number.NaN,
        lastInjectedCloudSeq: Number.NaN,
        updatedAt: Number.NaN
      });
      expect(nanUpsert.lastSyncedTurn).toBe(0);
      expect(nanUpsert.lastInjectedCloudSeq).toBe(0);
      expect(Number.isFinite(nanUpsert.updatedAt) && nanUpsert.updatedAt > 0).toBe(true);

      // P2-2 (Round 3): Unarchived <= 4 KiB multi-file ACP diff preserves exact per-file +add/-del in StateCard
      const smallDiffBridge = makeFakeBridge('acp:codex', async function* (params) {
        let seq = params.initialSeq ?? 0;
        const next = <T extends EventEnvelope['payload']>(payload: T) =>
          createEventEnvelope({
            projectId: params.projectId,
            agentId: params.agentId,
            runId: params.runId,
            seq: ++seq,
            payload
          });
        yield next({ type: 'run.started', modelId: 'codex', workspaceRoot: params.workspaceRoot });
        yield next({ type: 'tool.started', callId: 'c_small', toolName: 'apply_patch', args: {} });
        yield next({
          type: 'tool.finished',
          callId: 'c_small',
          toolName: 'apply_patch',
          ok: true,
          outputPreview: 'patched 2 files',
          durationMs: 5,
          fileDiffs: [
            {
              path: 'src/small-a.ts',
              diff: '--- src/small-a.ts\n+++ src/small-a.ts\n-old1\n+new1\n+new2'
            },
            {
              path: 'src/small-b.ts',
              diff: '--- src/small-b.ts\n+++ src/small-b.ts\n-d1\n-d2\n-d3\n+a1'
            },
            {
              path: 'src/empty-c.ts',
              diff: ''
            }
          ]
        });
        yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Small diffs done.' });
        yield next({
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
        });
      });
      const smallHost = new AgentSessionHost({
        orchestrator,
        bridges: { 'acp:codex': smallDiffBridge },
        enableBridgeFallbackToNative: false,
        kernelOptions: { artifactDir }
      });
      try {
        const smallAgent = await orchestrator.createAgent({
          projectId: project.projectId,
          displayName: 'SmallDiff',
          engineType: 'acp:codex',
          modelId: 'codex'
        });
        await smallHost.runAgent({
          projectId: project.projectId,
          agentId: smallAgent.agentId,
          prompt: 'Apply small multi-file patch'
        });
        const smallCard = await smallHost.anchors.loadStateCard?.(project.projectId, smallAgent.agentId);
        const smallA = smallCard?.slot3_modifiedFilesLedger.find((f) => f.path === 'src/small-a.ts');
        const smallB = smallCard?.slot3_modifiedFilesLedger.find((f) => f.path === 'src/small-b.ts');
        const emptyC = smallCard?.slot3_modifiedFilesLedger.find((f) => f.path === 'src/empty-c.ts');
        expect(smallA?.changeSummary).toContain('+2/-1');
        expect(smallB?.changeSummary).toContain('+1/-3');
        expect(emptyC?.changeSummary).toBe('Modified via apply_patch');
      } finally {
        smallHost.close();
      }

      // P2-1 (Round 4): NaN `now` guards on invalidateAfterTurn & markCloudSeqInjected
      store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        acpSessionId: 'sess_now_guard',
        cwd: project.workspaceRoot,
        lastSyncedTurn: 2
      });
      expect(store.invalidateEngineHandlesAfterTurn(agent.agentId, 0, Number.NaN)).toBe(1);
      const afterNaNInv = store.getEngineHandle(agent.agentId, 'acp:dsh');
      expect(Number.isFinite(afterNaNInv?.updatedAt) && (afterNaNInv?.updatedAt ?? 0) > 0).toBe(true);
      expect(store.markEngineHandleCloudSeqInjected(agent.agentId, 'acp:dsh', 7, Number.NaN)).toBe(true);
      const afterNaNSeq = store.getEngineHandle(agent.agentId, 'acp:dsh');
      expect(afterNaNSeq?.lastInjectedCloudSeq).toBe(7);
      expect(Number.isFinite(afterNaNSeq?.updatedAt) && (afterNaNSeq?.updatedAt ?? 0) > 0).toBe(true);

      // P1-3 (Round 4): Atomic rollback when handle invalidation throws inside rewind transaction
      const atomicAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'AtomicRewind',
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: atomicAgent.agentId,
        prompt: 'Turn 1 keep'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: atomicAgent.agentId,
        prompt: 'Turn 2 rollback target'
      });
      const atomicMsgsBefore = store.listAgentMessages(atomicAgent.agentId);
      const targetUser = atomicMsgsBefore.filter((m) => m.role === 'user').at(-1)!;
      store.upsertMessageCheckpoint({
        projectId: project.projectId,
        agentId: atomicAgent.agentId,
        messageId: targetUser.id,
        workspaceRoot: workspaceDir,
        treeHash: 'abc123treehash',
        fileCount: 2,
        createdAt: Date.now()
      });
      const origInvalidate = store.invalidateEngineHandlesAfterTurn.bind(store);
      store.invalidateEngineHandlesAfterTurn = () => {
        throw new Error('simulated_db_failure');
      };
      try {
        await expect(
          host.rewindToMessage({
            agentId: atomicAgent.agentId,
            messageId: targetUser.id,
            restoreFiles: false
          })
        ).rejects.toThrow('simulated_db_failure');
      } finally {
        store.invalidateEngineHandlesAfterTurn = origInvalidate;
      }
      expect(store.listAgentMessages(atomicAgent.agentId).length).toBe(atomicMsgsBefore.length);
      expect(store.getMessageCheckpoint(atomicAgent.agentId, targetUser.id)?.treeHash).toBe(
        'abc123treehash'
      );

      // P2-2: Pre-JSON scrubbing removes Windows username/workspaceRoot before JSON escaping & stays surrogate-safe
      const winRoot = 'C:\\Users\\Alice\\repo';
      const sigs = extractDeterministicSignals({
        workspaceRoot: winRoot,
        sinceTurn: 0,
        prevRuledOut: [],
        messages: [
          {
            id: 'm_u1',
            role: 'user',
            turnIndex: 1,
            createdAt: 1,
            blocks: [{ type: 'text', text: `${'🚀'.repeat(120)}` }]
          },
          {
            id: 'm_a1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 2,
            blocks: [
              {
                type: 'tool_call',
                callId: 'c_win',
                toolName: 'edit_file',
                args: { path: 'C:\\Users\\Alice\\repo\\src\\win.ts', note: '🚀'.repeat(40) }
              }
            ]
          },
          {
            id: 'm_t1',
            role: 'tool',
            turnIndex: 1,
            createdAt: 3,
            blocks: [
              {
                type: 'tool_result',
                callId: 'c_win',
                toolName: 'edit_file',
                content: 'ENOENT C:\\Users\\Alice\\repo\\src\\win.ts',
                isError: true
              }
            ]
          }
        ]
      });
      expect(sigs.newRuledOut[0]?.failedAttempt).toContain('src/win.ts');
      expect(sigs.newRuledOut[0]?.failedAttempt).not.toContain('Alice');
      expect(sigs.newRuledOut[0]?.failedAttempt).not.toContain('C:\\');
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-2 + P2-2 (Round 4): keeps unequal-ms, ACP T+1, and equal-ms tool_call/tool_result pairs strictly intact on remote merge and skips non-turn-advancing user rows', async () => {
    const tmpDir = await makeTempDir('fugue-r4-p12-merge-');
    const generalWs = path.join(tmpDir, 'general');
    await fs.mkdir(generalWs, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const vault = new LocalProviderVault({ dataDir: path.join(tmpDir, 'vault') });
    await orchestrator.ensureGeneralWorkspace(generalWs);

    try {
      const cloudState = new CloudStateStore(
        path.join(tmpDir, 'cloud-meta.json'),
        'https://sync.fugue.example',
        () => 2_000
      );
      const dummyEnv = (ts: number) => ({
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: ts,
        updatedByDeviceId: 'remote_r4'
      });
      const pushRemote = (
        seq: number,
        convId: string,
        eventId: string,
        ts: number,
        text: string
      ) =>
        applyIncomingConversationEvent(
          { orchestrator, stateStore: cloudState },
          {
            seq,
            eventId,
            conversationId: convId,
            eventType: 'message.user',
            calibratedTsMs: ts,
            deviceId: 'remote_r4',
            envelope: dummyEnv(ts)
          },
          {
            messageId: eventId,
            conversationId: convId,
            role: 'user',
            text,
            modelId: 'deepseek-chat',
            calibratedTsMs: ts,
            sourceDeviceId: 'remote_r4'
          }
        );

      // (a) Unequal-ms Native: [user(900), assistant(tool_call, 1000), tool(1500), assistant(1600)]
      // merged with remote messages at ts=1200 and ts=1500
      await orchestrator.createAgent({
        agentId: 'conv_unequal',
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Unequal Tool Turn',
        engineType: 'native',
        modelId: 'deepseek-chat'
      });
      store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: 'conv_unequal',
        modelId: 'deepseek-chat',
        messages: [
          { id: 'u900', role: 'user', turnIndex: 1, createdAt: 900, blocks: [{ type: 'text', text: 'Run' }] },
          {
            id: 'a1000',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 1000,
            blocks: [{ type: 'tool_call', callId: 'c_nat', toolName: 'run_shell', args: {} }]
          },
          {
            id: 't1500',
            role: 'tool',
            turnIndex: 1,
            createdAt: 1500,
            blocks: [{ type: 'tool_result', callId: 'c_nat', toolName: 'run_shell', content: 'done', isError: false }]
          },
          { id: 'a1600', role: 'assistant', turnIndex: 1, createdAt: 1600, blocks: [{ type: 'text', text: 'All set' }] }
        ]
      });
      await pushRemote(1, 'conv_unequal', 'rem_1200', 1200, 'Mid-tool remote msg');
      await pushRemote(2, 'conv_unequal', 'rem_1500', 1500, 'Result-ts remote msg');
      const mergedA = store.listAgentMessages('conv_unequal');
      expect(repairOrphanToolCalls(mergedA).repairedCount).toBe(0);
      const aCallIdx = mergedA.findIndex((m) => m.id === 'a1000');
      expect(mergedA[aCallIdx + 1]?.id).toBe('t1500');

      // (b) ACP T+1: [assistant(tool_call, 1000), tool(1001), assistant(1002)] + remote at ts=1001
      await orchestrator.createAgent({
        agentId: 'conv_acp_t1',
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'ACP T+1 Turn',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });
      store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: 'conv_acp_t1',
        modelId: 'deepseek-chat',
        messages: [
          {
            id: 'acp_a1000',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 1000,
            blocks: [{ type: 'tool_call', callId: 'c_acp', toolName: 'edit_file', args: {} }]
          },
          {
            id: 'acp_t1001',
            role: 'tool',
            turnIndex: 1,
            createdAt: 1001,
            blocks: [{ type: 'tool_result', callId: 'c_acp', toolName: 'edit_file', content: 'ok', isError: false }]
          },
          { id: 'acp_a1002', role: 'assistant', turnIndex: 1, createdAt: 1002, blocks: [{ type: 'text', text: 'Done' }] }
        ]
      });
      await pushRemote(3, 'conv_acp_t1', 'rem_1001', 1001, 'Remote at T+1');
      const mergedB = store.listAgentMessages('conv_acp_t1');
      expect(repairOrphanToolCalls(mergedB).repairedCount).toBe(0);
      const acpCallIdx = mergedB.findIndex((m) => m.id === 'acp_a1000');
      expect(mergedB[acpCallIdx + 1]?.id).toBe('acp_t1001');

      // (c) Equal-ms: [assistant(tool_call, 100), tool(100), assistant(100)] + remote at ts=100
      await orchestrator.createAgent({
        agentId: 'conv_eq_100',
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Equal 100ms Turn',
        engineType: 'native',
        modelId: 'deepseek-chat'
      });
      store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: 'conv_eq_100',
        modelId: 'deepseek-chat',
        messages: [
          {
            id: 'eq100_a1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'tool_call', callId: 'c_100', toolName: 'read_file', args: {} }]
          },
          {
            id: 'eq100_t1',
            role: 'tool',
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'tool_result', callId: 'c_100', toolName: 'read_file', content: 'ok', isError: false }]
          },
          { id: 'eq100_a2', role: 'assistant', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'End' }] }
        ]
      });
      await pushRemote(4, 'conv_eq_100', 'rem_100', 100, 'Remote at exact 100ms');
      const mergedC = store.listAgentMessages('conv_eq_100');
      expect(repairOrphanToolCalls(mergedC).repairedCount).toBe(0);
      const eqCallIdx = mergedC.findIndex((m) => m.id === 'eq100_a1');
      expect(mergedC[eqCallIdx + 1]?.id).toBe('eq100_t1');
      expect(mergedC[eqCallIdx + 2]?.id).toBe('eq100_a2');

      // isTurnAdvancingUserMessage skips tool-result-only user rows & internal system user prompts
      expect(
        isTurnAdvancingUserMessage({
          id: 'u_tr',
          role: 'user',
          turnIndex: 1,
          createdAt: 1,
          blocks: [{ type: 'tool_result', callId: 'c', toolName: 't', content: 'ok', isError: false }]
        })
      ).toBe(false);
      expect(
        isTurnAdvancingUserMessage({
          id: 'u_sys',
          role: 'user',
          turnIndex: 1,
          createdAt: 2,
          blocks: [{ type: 'text', text: `${AUTO_RESUME_PROMPT_PREFIX} resume now` }]
        })
      ).toBe(false);
      expect(
        isTurnAdvancingUserMessage({
          id: 'u_real',
          role: 'user',
          turnIndex: 1,
          createdAt: 3,
          blocks: [{ type: 'text', text: 'Normal prompt' }]
        })
      ).toBe(true);

      // P2-2: applyDomainSnapshot handles NaN turnIndex & skips tool-result-only user rows
      await applyDomainSnapshot({ orchestrator, providerVault: vault }, 'standalone_sessions', {
        sessions: [
          {
            agent: {
              agentId: 'conv_snap_nan',
              projectId: GENERAL_WORKSPACE_PROJECT_ID,
              displayName: 'Snap NaN',
              engineType: 'native',
              modelId: 'deepseek-chat',
              isolationMode: 'shared_tree',
              lifecycleState: 'WAITING',
              createdAt: 100
            },
            messages: [
              { id: 's_u1', role: 'user', turnIndex: Number.NaN, createdAt: 10, blocks: [{ type: 'text', text: 'Hi' }] },
              {
                id: 's_tr',
                role: 'user',
                turnIndex: Number.NaN,
                createdAt: 11,
                blocks: [{ type: 'tool_result', callId: 'c1', toolName: 'read_file', content: 'ok', isError: false }]
              },
              { id: 's_u2', role: 'user', turnIndex: 2, createdAt: 12, blocks: [{ type: 'text', text: 'Next' }] }
            ]
          }
        ]
      });
      const snapMsgs = store.listAgentMessages('conv_snap_nan');
      expect(snapMsgs.map((m) => m.turnIndex)).toEqual([1, 1, 2]);

      // P1-3 (Round 5): Full-line FILE_DIFF_MARKER_RE captures [id] dynamic routes and ignores unanchored diff-body markers
      const r5Signals = extractDeterministicSignals({
        workspaceRoot: generalWs,
        sinceTurn: 0,
        prevRuledOut: [],
        messages: [
          {
            id: 'r5_a1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 1,
            blocks: [{ type: 'tool_call', callId: 'c_r5', toolName: 'apply_patch', args: {} }]
          },
          {
            id: 'r5_t1',
            role: 'tool',
            turnIndex: 1,
            createdAt: 2,
            blocks: [
              {
                type: 'tool_result',
                callId: 'c_r5',
                toolName: 'apply_patch',
                isError: false,
                content: [
                  '[file.diff | path=app/users/[id]/page.tsx | +3/-1]',
                  '--- app/users/[id]/page.tsx',
                  '+++ app/users/[id]/page.tsx',
                  '+const hint = "[file.diff | path=src/fake.ts | +9/-9]";',
                  '+[file.diff | path=src/fake2.ts | +5/-5]'
                ].join('\n')
              }
            ]
          }
        ]
      });
      const r5Paths = r5Signals.modifiedFiles.map((f) => f.path);
      expect(r5Paths).toEqual(['app/users/[id]/page.tsx']);
      expect(r5Signals.modifiedFiles[0]?.changeSummary).toContain('+3/-1');

      // P2-1 (Round 5): Non-finite record.calibratedTsMs falls back cleanly to calibratedNowMs()
      await applyIncomingConversationEvent(
        { orchestrator, stateStore: cloudState },
        {
          seq: 55,
          eventId: 'ev_nan_ts',
          conversationId: 'conv_nan_ts',
          eventType: 'message.user',
          calibratedTsMs: Number.NaN,
          deviceId: 'remote_r5',
          envelope: dummyEnv(2_000)
        },
        {
          messageId: 'ev_nan_ts',
          conversationId: 'conv_nan_ts',
          role: 'user',
          text: 'NaN timestamp fallback',
          modelId: 'deepseek-chat',
          calibratedTsMs: Number.NaN,
          sourceDeviceId: 'remote_r5'
        }
      );
      const nanTsMsg = store.listAgentMessages('conv_nan_ts')[0];
      expect(Number.isFinite(nanTsMsg?.createdAt) && (nanTsMsg?.createdAt ?? 0) > 0).toBe(true);

      // P2-3 (Round 5): Archival-failure inline fallback still preserves compactDiffTrailers for StateCard
      const blockerFile = path.join(tmpDir, 'not-a-dir');
      await fs.writeFile(blockerFile, 'block', 'utf8');
      const fallbackBlock = buildBridgeToolResultBlock({
        call: { callId: 'c_fb', toolName: 'apply_patch', args: {} },
        result: {
          callId: 'c_fb',
          toolName: 'apply_patch',
          ok: true,
          outputPreview: 'large output',
          fullOutput: 'X'.repeat(5_000),
          fileDiffs: [
            {
              path: 'src/fallback-a.ts',
              diff: '--- src/fallback-a.ts\n+++ src/fallback-a.ts\n-old\n+new1\n+new2'
            }
          ]
        },
        engineType: 'acp:dsh',
        terminalStatus: 'completed',
        workspaceRoot: generalWs,
        artifactDir: blockerFile
      });
      expect(fallbackBlock.archivedArtifactPath).toBeUndefined();
      expect(fallbackBlock.content).toContain('[file.diff | path=src/fallback-a.ts | +2/-1]');
    } finally {
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
