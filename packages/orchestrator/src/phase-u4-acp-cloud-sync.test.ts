import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_STATE_CARD_UTF8_BYTES, utf8ByteLength } from '@fugue/client-core';
import type {
  AcpAgentDescriptor,
  AcpProbeAgentsRpcResult,
  AgentInstanceSummary,
  AgentPlanSnapshot,
  AnchoredStateCard,
  EventEnvelope,
  GeneralUserPreferences,
  JsonRpcResponse,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk
} from '@fugue/protocol';
import { FileTier0AnchorStore } from '@fugue/trace';
import { applyIncomingLwwItem } from './cloud/delta-apply-items.js';
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './cloud/delta-local-diff.js';
import { CloudStateStore } from './cloud/state-store.js';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalWorkspaceOrchestrator,
  OrchestratorStore,
  startLocalDaemonFromEnv,
  type RunningLocalDaemon,
  type SessionBridge
} from './index.js';
import { LocalProviderVault } from './provider-vault.js';

const tempDirs: string[] = [];
const daemonsToShutdown: RunningLocalDaemon[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (daemonsToShutdown.length > 0) {
    const daemon = daemonsToShutdown.pop();
    if (daemon) {
      await daemon.shutdown().catch(() => undefined);
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function makeRpcCaller(daemon: RunningLocalDaemon) {
  return async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${daemon.started.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${daemon.started.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        ...(params ? { params } : {})
      })
    });
    const frame = (await res.json()) as JsonRpcResponse<T>;
    if ('error' in frame) {
      throw new Error(`RPC ${method} failed: ${frame.error.message}`);
    }
    return frame.result;
  };
}

function createFakeAcpBridge(
  engineType: SessionBridge['engineType'],
  onProbe: () => void,
  discoveredModels?: Array<{ modelId: string; name: string }>
): SessionBridge {
  return {
    engineType,
    capabilities: {
      supportsInteractiveApproval: true,
      supportsSessionHistory: false,
      supportsMidRunModelSwitch: true,
      supportsTokenUsage: true
    },
    async isAvailable() {
      onProbe();
      return true;
    },
    getDiscoveredMetadata() {
      return discoveredModels ? { models: discoveredModels } : undefined;
    },
    async *dispatchPrompt(): AsyncIterable<EventEnvelope> {
      // Unused in probe-only test
    }
  };
}

function createNativeTextProvider(replyText: string): ModelProviderAdapter {
  return {
    family: 'openai-compat',
    async *streamInference(): AsyncIterable<ProviderStreamChunk> {
      yield { type: 'text_delta', delta: replyText };
      yield {
        type: 'usage',
        usage: { inputTokens: 120, outputTokens: 45, cacheReadTokens: 0, cacheWriteTokens: 0 }
      };
      yield { type: 'done', stopReason: 'end_turn' };
    }
  };
}

describe('Phase U4 — Option A Zero-Unsolicited-Probe Boot, acp.probeAgents & StateCard/Plan Cloud Sync', () => {
  it('enforces Option A zero-probe boot, activates ready CLIs via acp.probeAgents, and persists autoProbeLocalAcpOnBoot', async () => {
    const dataDir = await makeTempDir('fugue-u4-opt-a-');
    const diagnoseCalls: string[] = [];
    const bridgeProbeCalls: string[] = [];

    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DATA_DIR: dataDir,
        FUGUE_DISABLE_LAN_PAIRING: '1'
      },
      {
        emitBeaconToStdout: false,
        acpDiagnoseHealthImpl: async (agent) => {
          const presetId = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
          const displayName =
            typeof agent === 'string' ? agent : (agent.displayName ?? presetId);
          const command =
            typeof agent === 'string'
              ? agent
              : 'command' in agent && typeof agent.command === 'string'
                ? agent.command
                : presetId;
          diagnoseCalls.push(presetId);
          if (presetId === 'dsh') {
            return { presetId, displayName, command, status: 'available', detail: 'DSH 1.4 ready' };
          }
          if (presetId === 'claude-code') {
            return {
              presetId,
              displayName,
              command,
              status: 'available',
              detail: 'Claude Code 2.1 ready'
            };
          }
          if (presetId === 'codex') {
            return {
              presetId,
              displayName,
              command,
              status: 'auth_required',
              detail: 'Not logged in — run codex login'
            };
          }
          return {
            presetId,
            displayName,
            command,
            status: 'missing_binary',
            detail: `${command} not found in PATH`
          };
        },
        acpBridgeFactory: (cfg) =>
          createFakeAcpBridge(
            cfg.engineType,
            () => bridgeProbeCalls.push(cfg.engineType),
            cfg.presetId === 'dsh'
              ? [
                  { modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
                  { modelId: 'deepseek-r1', name: 'DeepSeek R1' }
                ]
              : undefined
          )
      }
    );
    daemonsToShutdown.push(daemon);
    const rpc = makeRpcCaller(daemon);

    // 1. Cold boot default: autoProbeLocalAcpOnBoot defaults falsy (off), 0 CLI probes executed
    const initialPrefs = await rpc<{ preferences: GeneralUserPreferences }>('preferences.get');
    expect(initialPrefs.preferences.autoProbeLocalAcpOnBoot ?? false).toBe(false);
    expect(initialPrefs.preferences.shareCrossEngineMemory ?? true).toBe(true);

    const listedCold = await rpc<{ agents: AcpAgentDescriptor[] }>('acp.listAgents');
    expect(listedCold.agents.length).toBeGreaterThanOrEqual(5);
    expect(diagnoseCalls).toEqual([]);
    expect(bridgeProbeCalls).toEqual([]);
    expect(listedCold.agents.every((a) => !a.enabled && !a.available)).toBe(true);

    // 2. User-authorized explicit scan via acp.probeAgents
    const probeRes = await rpc<AcpProbeAgentsRpcResult>('acp.probeAgents', {
      enableReady: true,
      persistAutoProbe: true
    });
    expect(probeRes.probedAt).toBeGreaterThan(0);
    expect(diagnoseCalls).toContain('dsh');
    expect(diagnoseCalls).toContain('claude-code');
    expect(diagnoseCalls).toContain('codex');

    const dsh = probeRes.agents.find((a) => a.presetId === 'dsh');
    const claude = probeRes.agents.find((a) => a.presetId === 'claude-code');
    const codex = probeRes.agents.find((a) => a.presetId === 'codex');
    const gemini = probeRes.agents.find((a) => a.presetId === 'gemini');

    expect(dsh?.enabled).toBe(true);
    expect(dsh?.available).toBe(true);
    expect(dsh?.discoveredModels?.map((m) => m.modelId)).toEqual(['deepseek-v3.2', 'deepseek-r1']);
    expect(claude?.enabled).toBe(true);
    expect(claude?.available).toBe(true);
    expect(codex?.enabled).toBe(false);
    expect(codex?.available).toBe(false);
    expect(codex?.detail).toContain('codex login');
    expect(gemini?.available).toBe(false);

    // 3. autoProbeLocalAcpOnBoot persisted as true
    const afterPrefs = await rpc<{ preferences: GeneralUserPreferences }>('preferences.get');
    expect(afterPrefs.preferences.autoProbeLocalAcpOnBoot).toBe(true);

    // 4. Subsequent passive listAgents({ probeNow: false }) triggers zero additional probes
    const callsBeforePassive = bridgeProbeCalls.length;
    const listedPassive = await rpc<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', {
      probeNow: false
    });
    expect(bridgeProbeCalls.length).toBe(callsBeforePassive);
    expect(listedPassive.agents.find((a) => a.presetId === 'codex')?.detail).toContain(
      'codex login'
    );
  });

  it('persists native handoffSummary and originModelId when switching engine or direct model mid-conversation', async () => {
    const dataDir = await makeTempDir('fugue-u4-native-handoff-');
    const modelA: ModelProfile = {
      id: 'deepseek-chat',
      displayName: 'DeepSeek V3.2',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 100_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false }
    };
    const modelB: ModelProfile = {
      ...modelA,
      id: 'claude-opus-4-6',
      displayName: 'Opus 4.6'
    };

    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DATA_DIR: dataDir,
        FUGUE_DISABLE_LAN_PAIRING: '1'
      },
      {
        emitBeaconToStdout: false,
        provider: createNativeTextProvider('Native continuation response.')
      }
    );
    daemonsToShutdown.push(daemon);
    daemon.modelRegistry.register(modelA);
    daemon.modelRegistry.register(modelB);
    const rpc = makeRpcCaller(daemon);

    const agent = await rpc<AgentInstanceSummary>('chat.createStandalone', {
      displayName: 'Switch Audit',
      engineType: 'native',
      modelId: modelA.id
    });

    // Seed an earlier ACP turn directly in SQLite so the next native turn crosses engines (acp:dsh -> native)
    daemon.orchestrator.store.appendOrUpdateAgentMessages({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      startIndex: 0,
      messages: [
        {
          id: 'u-1',
          role: 'user',
          turnIndex: 1,
          createdAt: 1_000,
          blocks: [{ type: 'text', text: 'Inspect API router' }]
        },
        {
          id: 'a-1',
          role: 'assistant',
          turnIndex: 1,
          createdAt: 1_001,
          originEngineType: 'acp:dsh',
          originModelId: 'deepseek-v3.2',
          blocks: [{ type: 'text', text: 'Checked router endpoints.' }]
        }
      ]
    });

    await rpc('session.send', {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      prompt: 'Now continue with direct API'
    });
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const msgs = daemon.orchestrator.store.listAgentMessages(agent.agentId);
      if (msgs.some((m) => m.role === 'assistant' && m.turnIndex === 2)) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    const afterCrossEngine = daemon.orchestrator.store.listAgentMessages(agent.agentId);
    const nativeTurn = afterCrossEngine.find((m) => m.role === 'assistant' && m.turnIndex === 2);
    expect(nativeTurn?.originEngineType).toBe('native');
    expect(nativeTurn?.originModelId).toBe(modelA.id);
    expect(nativeTurn?.handoffSummary).toMatchObject({
      fromEngineType: 'acp:dsh',
      fromModelId: 'deepseek-v3.2'
    });

    // Now switch direct model (modelA -> modelB) and verify direct model handoffSummary
    await rpc('agent.updateConfig', { agentId: agent.agentId, modelId: modelB.id });
    await rpc('session.send', {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      prompt: 'Review with Opus 4.6'
    });
    const deadline2 = Date.now() + 5_000;
    while (Date.now() < deadline2) {
      const msgs = daemon.orchestrator.store.listAgentMessages(agent.agentId);
      if (msgs.some((m) => m.role === 'assistant' && m.turnIndex === 3)) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    const afterModelSwitch = daemon.orchestrator.store.listAgentMessages(agent.agentId);
    const opusTurn = afterModelSwitch.find((m) => m.role === 'assistant' && m.turnIndex === 3);
    expect(opusTurn?.originModelId).toBe(modelB.id);
    expect(opusTurn?.handoffSummary).toMatchObject({
      fromEngineType: 'native',
      fromModelId: modelA.id
    });
  });

  it('syncs conversation_state (<=16KB POSIX-scrubbed) and conversation_plan via LWW delta items with zero stub poisoning', async () => {
    const dirA = await makeTempDir('fugue-u4-sync-a-');
    const dirB = await makeTempDir('fugue-u4-sync-b-');
    const storeA = new OrchestratorStore(':memory:');
    const storeB = new OrchestratorStore(':memory:');
    const orchA = new LocalWorkspaceOrchestrator({ store: storeA });
    const orchB = new LocalWorkspaceOrchestrator({ store: storeB });
    const anchorsA = new FileTier0AnchorStore(join(dirA, 'anchors'));
    const anchorsB = new FileTier0AnchorStore(join(dirB, 'anchors'));
    const vaultA = new LocalProviderVault({ dataDir: join(dirA, 'vault') });
    const vaultB = new LocalProviderVault({ dataDir: join(dirB, 'vault') });
    const cloudStateA = new CloudStateStore(
      join(dirA, 'cloud-state.json'),
      'https://cloud.fugue.dev',
      () => Date.now()
    );
    const cloudStateB = new CloudStateStore(
      join(dirB, 'cloud-state.json'),
      'https://cloud.fugue.dev',
      () => Date.now()
    );

    try {
      await orchA.ensureGeneralWorkspace(join(dirA, 'general'));
      await orchB.ensureGeneralWorkspace(join(dirB, 'general'));
      cloudStateA.current.deviceId = 'dev-mac-a';
      cloudStateB.current.deviceId = 'dev-win-b';

      const convA = await orchA.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Cross-Device Refactor',
        engineType: 'acp:dsh',
        modelId: 'deepseek-v3.2'
      });
      // Pre-create matching standalone conversation on Device B (simulating conversation_meta synced)
      storeB.insertAgent({
        ...convA,
        lifecycleState: 'WAITING'
      });

      const samplePersonalRoot = ['', 'Users', 'alice', 'private-repo'].join('/');
      const hugeNextSteps = Array.from({ length: 80 }, (_, idx) =>
        `Pending step #${idx + 1}: inspect ${samplePersonalRoot}/src/module-${idx}.ts cleanly with zero regressions ${'x'.repeat(220)}`
      );
      const rawCard: AnchoredStateCard = {
        compactionGeneration: 2,
        coveredThroughTurn: 8,
        slot1_goalAndHardConstraintsRef: [`Keep ${samplePersonalRoot}/src/auth/login.ts clean`],
        slot2_architecturalConsensus: ['Use POSIX relative paths across devices'],
        slot3_modifiedFilesLedger: [
          {
            path: `${samplePersonalRoot}/src/auth/login.ts`,
            symbolsChanged: ['handleCallback'],
            changeSummary: 'Updated OAuth callback'
          }
        ],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: ['Never leak personal absolute paths'],
        slot6_currentActiveFocus: `Inspecting ${samplePersonalRoot}/src/auth/login.ts`,
        slot7_pendingNextSteps: hugeNextSteps
      };
      await anchorsA.saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, convA.agentId, rawCard);

      const rawPlan: AgentPlanSnapshot = {
        agentId: convA.agentId,
        title: `Migration checklist for ${samplePersonalRoot}/src/auth`,
        awaitingApproval: true,
        steps: [
          { id: 's1', title: `Audit ${samplePersonalRoot}/src/auth/login.ts`, status: 'completed' },
          { id: 's2', title: 'Verify LWW convergence', status: 'in_progress' }
        ],
        updatedAt: 5_000
      };
      storeA.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, rawPlan);

      const outboxA: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orchA,
        providerVault: vaultA,
        anchors: anchorsA,
        stateStore: cloudStateA,
        outbox: outboxA
      });

      const stagedState = outboxA.pendingItemOutbox.get(`conversation_state:card:${convA.agentId}`);
      const stagedPlan = outboxA.pendingItemOutbox.get(`conversation_plan:plan:${convA.agentId}`);
      expect(stagedState).toBeDefined();
      expect(stagedPlan).toBeDefined();

      // Enforce <= 16 KB UTF-8 budget and personal-path scrubbing
      const statePayload = stagedState!.payload as { conversationId: string; card: AnchoredStateCard };
      const serializedStateJson = JSON.stringify(statePayload.card);
      expect(utf8ByteLength(serializedStateJson)).toBeLessThanOrEqual(MAX_STATE_CARD_UTF8_BYTES);
      expect(serializedStateJson).not.toContain(samplePersonalRoot);

      const planPayload = stagedPlan!.payload as { conversationId: string; plan: AgentPlanSnapshot };
      expect(JSON.stringify(planPayload.plan)).not.toContain(samplePersonalRoot);
      expect(planPayload.plan.awaitingApproval).toBe(true);
      expect(planPayload.plan.steps).toHaveLength(2);

      // Apply both items onto Device B
      const dummyEnvelope = {
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: 10_000,
        updatedByDeviceId: 'dev-mac-a'
      };
      const outboxB = new Map();

      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 1,
          itemKind: 'conversation_state',
          itemKey: `card:${convA.agentId}`,
          calibratedTsMs: 10_000,
          deviceId: 'dev-mac-a',
          envelope: dummyEnvelope
        },
        stagedState!.payload
      );

      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 2,
          itemKind: 'conversation_plan',
          itemKey: `plan:${convA.agentId}`,
          calibratedTsMs: 10_000,
          deviceId: 'dev-mac-a',
          envelope: dummyEnvelope
        },
        stagedPlan!.payload
      );

      const loadedCardB = await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convA.agentId);
      expect(loadedCardB?.compactionGeneration).toBe(2);
      expect(loadedCardB?.slot2_architecturalConsensus).toEqual([
        'Use POSIX relative paths across devices'
      ]);
      const loadedPlanB = storeB.getAgentPlan(convA.agentId);
      expect(loadedPlanB?.steps).toHaveLength(2);
      expect(loadedPlanB?.awaitingApproval).toBe(true);

      // Apply sectioned patch (card:<convId>:focus) with newer calibratedTsMs -> preserves other slots
      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 3,
          itemKind: 'conversation_state',
          itemKey: `card:${convA.agentId}:focus`,
          calibratedTsMs: 12_000,
          deviceId: 'dev-mac-a',
          envelope: dummyEnvelope
        },
        {
          conversationId: convA.agentId,
          value: 'Verifying mobile handoff banner',
          compactionGeneration: 3
        }
      );
      const patchedCardB = await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convA.agentId);
      expect(patchedCardB?.slot6_currentActiveFocus).toBe('Verifying mobile handoff banner');
      expect(patchedCardB?.compactionGeneration).toBe(3);
      expect(patchedCardB?.slot2_architecturalConsensus).toEqual([
        'Use POSIX relative paths across devices'
      ]);

      // Stale remote plan (older calibratedTsMs) must be rejected by LWW
      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 4,
          itemKind: 'conversation_plan',
          itemKey: `plan:${convA.agentId}`,
          calibratedTsMs: 2_000,
          deviceId: 'dev-stale-c',
          envelope: dummyEnvelope
        },
        {
          conversationId: convA.agentId,
          plan: {
            agentId: convA.agentId,
            steps: [{ id: 'stale', title: 'Stale overwrite attempt', status: 'pending' }],
            updatedAt: 2_000
          }
        }
      );
      expect(storeB.getAgentPlan(convA.agentId)?.steps).toHaveLength(2);

      // Malformed stub payload on a new key must NOT poison LWW itemVersions / itemDigests
      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 5,
          itemKind: 'conversation_state',
          itemKey: 'card:conv-stub-check',
          calibratedTsMs: 99_999,
          deviceId: 'dev-bad',
          envelope: dummyEnvelope
        },
        { stub: true }
      );
      expect(cloudStateB.current.itemVersions['conversation_state:card:conv-stub-check']).toBeUndefined();
      expect(cloudStateB.current.itemDigests['conversation_state:card:conv-stub-check']).toBeUndefined();

      // Deletion tombstone clears Device B plan & state card cleanly
      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 6,
          itemKind: 'conversation_plan',
          itemKey: `plan:${convA.agentId}`,
          calibratedTsMs: 20_000,
          deviceId: 'dev-mac-a',
          deleted: true,
          envelope: dummyEnvelope
        },
        { conversationId: convA.agentId, deleted: true }
      );
      expect(storeB.getAgentPlan(convA.agentId)?.steps).toEqual([]);
    } finally {
      storeA.close();
      storeB.close();
    }
  });
});
