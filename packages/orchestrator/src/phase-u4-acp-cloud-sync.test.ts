import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpBridge,
  AcpProcessPool,
  CodexBridge,
  diagnoseAcpAgentHealth,
  getAcpPresetSpec,
  type BridgeDispatchParams
} from '@fugue/bridges';
import { MAX_STATE_CARD_UTF8_BYTES, utf8ByteLength } from '@fugue/client-core';
import {
  buildUserContentBlocks,
  cloneMessagesSnapshot,
  computeClearanceCacheScope,
  createWorkspaceFileHeaderReader,
  NativeRuntimeKernel,
  persistContentAddressedArtifact,
  readArtifactById,
  SessionProjectionCache
} from '@fugue/core';
import {
  ContextOverflowError,
  DEFAULT_GENERAL_USER_PREFERENCES,
  isValidAgentEngineType,
  type AcpAgentDescriptor,
  type AcpProbeAgentsRpcResult,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type AnchoredStateCard,
  type EventEnvelope,
  type GeneralUserPreferences,
  type InferenceRequest,
  type JsonRpcResponse,
  type ModelProfile,
  type ModelProviderAdapter,
  type ProviderStreamChunk,
  type SessionGetHistoryRpcResult
} from '@fugue/protocol';
import { FileTier0AnchorStore } from '@fugue/trace';
import { ModelRegistry } from '@fugue/providers';
import { applyIncomingLwwItem } from './cloud/delta-apply-items.js';
import {
  applyIncomingConversationEvent,
  applyRemoteConversationMetaItem
} from './cloud/delta-apply-events.js';
import {
  auditConversationForCloudSync,
  sanitizeStateCardForCloudWithAudit
} from './cloud/delta-clearance.js';
import { observeLocalStandaloneConversationEvent } from './cloud/delta-event-observer.js';
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './cloud/delta-local-diff.js';
import { decryptAndApplyDeltaBatch } from './cloud/delta-transport.js';
import {
  deriveE2eeKey,
  encryptE2eeEnvelope,
  stripCanonicalMessagesForSync
} from './cloud/e2ee-helpers.js';
import { CloudConnector } from './cloud/cloud-connector.js';
import { CloudE2eeSyncEngine } from './cloud/e2ee-sync-engine.js';
import { CloudHttpClient } from './cloud/http-client.js';
import { applyDomainSnapshot, captureDomainSnapshot } from './cloud/legacy-domain-snapshot.js';
import { runLegacyDomainSync } from './cloud/legacy-domain-sync.js';
import { handleIncomingRelayFrame } from './cloud/relay-frame-handler.js';
import { CloudRelayTunnel } from './cloud/relay-tunnel.js';
import { CloudStateStore } from './cloud/state-store.js';
import { CloudHttpStatusError, computePayloadDigest } from './cloud/types.js';
import { createDaemonAcpController } from './daemon/acp-controller.js';
import { createDaemonCloudConnector } from './daemon/cloud-wiring.js';
import {
  createKnowledgeEmbeddingRuntime,
  resolveConfiguredEmbeddingProvider
} from './daemon/embedding-resolver.js';
import {
  createDefaultProviderResolver,
  restorePersistedModelsIntoRegistry
} from './daemon/model-restorer.js';
import { formatProviderAccountLabel } from './daemon/types.js';
import {
  resolveAgentMemoryClearanceTiers,
  sanitizeHandoffFallback,
  sanitizeHandoffInputsForEngine
} from './mcp-memory/host-binding.js';
import { executeMcpMemoryTool } from './mcp-memory/tool-handlers.js';
import { SkillsManager } from './skills-manager.js';
import { AdaptiveResourceGovernor } from './resource-governor.js';
import { persistAgentAcpConfigOptions } from './rpc/project-worktree-rpc.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import {
  collectSessionArtifactWhitelist,
  readWhitelistedArtifact
} from './session/artifact-whitelist.js';
import {
  planBridgeHandoffAndSessionHint,
  resolveBridgeHandoffSummary
} from './session/bridge-handoff-planner.js';
import { SessionBridgeRegistry } from './session/bridge-registry.js';
import {
  createClearanceFilteredAnchorStore,
  createNoOpAnchorStore,
  sessionHasExceedingClearanceTaint
} from './session/clearance-anchors.js';
import { sanitizeMessagesForModelClearance } from './session/clearance-guard.js';
import { InMemoryTier0AnchorStore } from './session/message-helpers.js';
import { createIncrementalMessageUpdater } from './session/part-emitter.js';
import { buildToolsForAgent } from './session/tool-assembly.js';
import type { AgentSessionState, RunContext } from './session/types.js';
import {
  AgentSessionHost,
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalDaemonGateway,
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
  discovered?: {
    models?: Array<{ modelId: string; name: string }>;
    configOptions?: Array<{
      id: string;
      name: string;
      category?: string;
      currentValue: string;
      options: Array<{ value: string; name: string }>;
    }>;
  }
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
      return discovered;
    },
    async *dispatchPrompt(): AsyncIterable<EventEnvelope> {
      // Unused in probe-only test
    }
  };
}

function createNativeTextProvider(
  replyText: string,
  onRequest?: (req: InferenceRequest) => void
): ModelProviderAdapter {
  return {
    family: 'openai-compat',
    async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
      onRequest?.(request);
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
              ? {
                  models: [
                    { modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
                    { modelId: 'deepseek-r1', name: 'DeepSeek R1' }
                  ],
                  configOptions: [
                    {
                      id: 'thought_level',
                      name: 'Thinking',
                      category: 'thought_level',
                      currentValue: 'medium',
                      options: [
                        { value: 'low', name: 'Low' },
                        { value: 'medium', name: 'Medium' },
                        { value: 'high', name: 'High' }
                      ]
                    }
                  ]
                }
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
    // AND probeAgents used single-probe availability propagation (zero redundant bridge.isAvailable calls)
    expect(bridgeProbeCalls).toEqual([]);
    const listedPassive = await rpc<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', {
      probeNow: false
    });
    expect(bridgeProbeCalls).toEqual([]);
    expect(listedPassive.agents.find((a) => a.presetId === 'codex')?.detail).toContain(
      'codex login'
    );
    expect(listedPassive.agents.find((a) => a.presetId === 'dsh')?.displayName).toBe('DSH');

    // 5. P1-2: Pre-first-turn agent.updateConfig(acpConfigOptions) preserves all discovered choices
    const dshAgent = await rpc<AgentInstanceSummary>('chat.createStandalone', {
      displayName: 'Pre-Turn Config Check',
      engineType: 'acp:dsh',
      modelId: 'deepseek-v3.2'
    });
    await rpc('agent.updateConfig', {
      agentId: dshAgent.agentId,
      acpConfigOptions: { thought_level: 'high' }
    });
    const hist = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: dshAgent.agentId
    });
    expect(hist.acpHandleState?.configOptions?.[0]).toMatchObject({
      id: 'thought_level',
      currentValue: 'high'
    });
    expect(hist.acpHandleState?.configOptions?.[0]?.options.map((o) => o.value)).toEqual([
      'low',
      'medium',
      'high'
    ]);
  });

  it('prevents P0-1 restart lock for pure ACP users with autoProbeLocalAcpOnBoot=false, forwards cfg.env, and avoids auth_required rebound', async () => {
    const dataDir = await makeTempDir('fugue-u4-p01-restart-');
    const seenEnvs: Array<Record<string, string | undefined> | undefined> = [];
    const probeCount1: string[] = [];

    const daemon1 = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        acpDiagnoseHealthImpl: async (agent, opts) => {
          const presetId = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
          seenEnvs.push(opts?.env as Record<string, string | undefined> | undefined);
          probeCount1.push(presetId);
          if (presetId === 'dsh') {
            return { presetId, displayName: 'DSH', command: 'dsh', status: 'available', detail: 'DSH ready' };
          }
          if (presetId === 'codex') {
            return {
              presetId,
              displayName: 'Codex',
              command: 'codex',
              status: 'auth_required',
              detail: 'Not logged in — run codex login'
            };
          }
          return {
            presetId,
            displayName: presetId,
            command: presetId,
            status: 'missing_binary',
            detail: `${presetId} not found`
          };
        },
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => probeCount1.push(`bridge:${cfg.engineType}`))
      }
    );
    daemonsToShutdown.push(daemon1);
    const rpc1 = makeRpcCaller(daemon1);

    // Configure DSH with custom env and Codex enabled (even though codex is auth_required)
    await rpc1('acp.configureAgent', {
      id: 'dsh',
      presetId: 'dsh',
      enabled: true,
      env: { FUGUE_TEST_CUSTOM_ENV: 'ok-123' },
      probeNow: false
    });
    await rpc1('acp.configureAgent', {
      id: 'codex',
      presetId: 'codex',
      enabled: true,
      probeNow: false
    });

    // Run probeAgents with persistAutoProbe: false (pure ACP user keeping autoProbeLocalAcpOnBoot OFF)
    const probed = await rpc1<AcpProbeAgentsRpcResult>('acp.probeAgents', {
      enableReady: true,
      persistAutoProbe: false
    });
    expect(seenEnvs.some((env) => env?.FUGUE_TEST_CUSTOM_ENV === 'ok-123')).toBe(true);
    // P1-3: Enabled codex returning auth_required MUST stay available=false (no rebound to true!)
    expect(probed.agents.find((a) => a.id === 'codex')?.available).toBe(false);
    expect(probed.agents.find((a) => a.id === 'dsh')?.available).toBe(true);

    await daemon1.shutdown();
    daemonsToShutdown.pop();

    // Restart daemon 2 on same dataDir with autoProbeLocalAcpOnBoot still false
    const diagnoseCalls2: string[] = [];
    const bridgeProbes2: string[] = [];
    const daemon2 = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        acpDiagnoseHealthImpl: async (agent) => {
          const id = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
          diagnoseCalls2.push(id);
          return { presetId: id, displayName: id, command: id, status: 'available', detail: 'ok' };
        },
        acpBridgeFactory: (cfg) =>
          createFakeAcpBridge(cfg.engineType, () => bridgeProbes2.push(cfg.engineType))
      }
    );
    daemonsToShutdown.push(daemon2);
    const rpc2 = makeRpcCaller(daemon2);

    const listedAfterRestart = await rpc2<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', {
      probeNow: false
    });
    // Zero CLI processes spawned on cold restart
    expect(diagnoseCalls2).toEqual([]);
    expect(bridgeProbes2).toEqual([]);
    // DSH stays enabled & available (no Cold Empty lockout!), while codex retains auth_required unavailable!
    const dshAfter = listedAfterRestart.agents.find((a) => a.id === 'dsh');
    const codexAfter = listedAfterRestart.agents.find((a) => a.id === 'codex');
    expect(dshAfter?.enabled).toBe(true);
    expect(dshAfter?.available).toBe(true);
    expect(codexAfter?.enabled).toBe(true);
    expect(codexAfter?.available).toBe(false);
    expect(codexAfter?.detail).toContain('codex login');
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
    // P1-4: Non-compacted Direct API cross-engine turn uses delta_catchup (not false full_projection)
    expect(nativeTurn?.handoffSummary).toMatchObject({
      fromEngineType: 'acp:dsh',
      fromModelId: 'deepseek-v3.2',
      handoffMode: 'delta_catchup'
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

  it('enforces P0-5 shareCrossEngineMemory=false on Native Direct API turns without wiping foreign history in SQLite', async () => {
    const dataDir = await makeTempDir('fugue-u4-p05-isolation-');
    const capturedRequests: InferenceRequest[] = [];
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

    const daemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        provider: createNativeTextProvider('Isolated native reply.', (req) => {
          capturedRequests.push(req);
        })
      }
    );
    daemonsToShutdown.push(daemon);
    daemon.modelRegistry.register(modelA);
    const rpc = makeRpcCaller(daemon);

    await rpc('preferences.update', { shareCrossEngineMemory: false });
    const agent = await rpc<AgentInstanceSummary>('chat.createStandalone', {
      displayName: 'Isolated Thread',
      engineType: 'native',
      modelId: modelA.id
    });

    daemon.orchestrator.store.appendOrUpdateAgentMessages({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      startIndex: 0,
      messages: [
        {
          id: 'u-acp-1',
          role: 'user',
          turnIndex: 1,
          createdAt: 1_000,
          blocks: [{ type: 'text', text: 'SECRET_FOREIGN_ACP_PROMPT_XYZ' }]
        },
        {
          id: 'a-acp-1',
          role: 'assistant',
          turnIndex: 1,
          createdAt: 1_001,
          originEngineType: 'acp:dsh',
          originModelId: 'deepseek-v3.2',
          blocks: [{ type: 'text', text: 'SECRET_FOREIGN_ACP_REPLY_XYZ' }]
        }
      ]
    });

    await daemon.anchors.saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, agent.agentId, {
      compactionGeneration: 1,
      coveredThroughTurn: 1,
      slot1_goalAndHardConstraintsRef: ['SECRET_STATE_CARD_CONSTRAINT_XYZ'],
      slot2_architecturalConsensus: [],
      slot3_modifiedFilesLedger: [],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: [],
      slot6_currentActiveFocus: 'SECRET_STATE_CARD_FOCUS_XYZ',
      slot7_pendingNextSteps: []
    });

    await rpc('session.send', {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      prompt: 'Fresh native question'
    });

    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const msgs = daemon.orchestrator.store.listAgentMessages(agent.agentId);
      if (msgs.some((m) => m.role === 'assistant' && m.originEngineType === 'native')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(capturedRequests.length).toBeGreaterThan(0);
    const reqJson = JSON.stringify(capturedRequests[0]);
    expect(reqJson).not.toContain('SECRET_FOREIGN_ACP_PROMPT_XYZ');
    expect(reqJson).not.toContain('SECRET_FOREIGN_ACP_REPLY_XYZ');
    expect(reqJson).not.toContain('SECRET_STATE_CARD_CONSTRAINT_XYZ');
    expect(reqJson).not.toContain('SECRET_STATE_CARD_FOCUS_XYZ');
    expect(reqJson).toContain('Fresh native question');

    // SQLite preserves untouched foreign ACP history AND omits cross-engine handoffSummary
    const stored = daemon.orchestrator.store.listAgentMessages(agent.agentId);
    expect(stored.some((m) => m.id === 'u-acp-1')).toBe(true);
    expect(stored.some((m) => m.id === 'a-acp-1')).toBe(true);
    const nativeMsg = stored.find((m) => m.role === 'assistant' && m.originEngineType === 'native');
    expect(nativeMsg?.handoffSummary).toBeUndefined();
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

      // S1: Whole-card single-granularity LWW (sectioned `card:<convId>:focus` is rejected & skipped; newer whole-card overwrites cleanly).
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
          calibratedTsMs: 99_000,
          deviceId: 'dev-mac-a',
          envelope: dummyEnvelope
        },
        {
          conversationId: convA.agentId,
          value: 'Ignored legacy section key',
          compactionGeneration: 9
        }
      );
      expect(cloudStateB.current.itemVersions[`conversation_state:card:${convA.agentId}:focus`]).toBeUndefined();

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
          itemKind: 'conversation_state',
          itemKey: `card:${convA.agentId}`,
          calibratedTsMs: 12_000,
          deviceId: 'dev-mac-a',
          envelope: dummyEnvelope
        },
        {
          conversationId: convA.agentId,
          card: {
            ...rawCard,
            compactionGeneration: 3,
            slot2_architecturalConsensus: ['Use POSIX relative paths across devices'],
            slot6_currentActiveFocus: 'Verifying mobile handoff banner'
          }
        }
      );
      const patchedCardB = await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convA.agentId);
      expect(patchedCardB?.slot6_currentActiveFocus).toBe('Verifying mobile handoff banner');
      expect(patchedCardB?.compactionGeneration).toBe(3);
      expect(patchedCardB?.slot2_architecturalConsensus).toEqual([
        'Use POSIX relative paths across devices'
      ]);

      // Zero echo re-push loop after remote whole-card apply
      const outboxCheckB: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orchB,
        providerVault: vaultB,
        anchors: anchorsB,
        stateStore: cloudStateB,
        outbox: outboxCheckB
      });
      expect(outboxCheckB.pendingItemOutbox.has(`conversation_state:card:${convA.agentId}`)).toBe(false);

      // Older whole-card (T=11_000) arriving after newer whole-card (T=12_000) is rejected by LWW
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
          itemKey: `card:${convA.agentId}`,
          calibratedTsMs: 11_000,
          deviceId: 'dev-mac-a',
          envelope: dummyEnvelope
        },
        {
          conversationId: convA.agentId,
          card: {
            ...rawCard,
            slot2_architecturalConsensus: ['STALE_CONSENSUS_AT_T11'],
            slot6_currentActiveFocus: 'STALE_FOCUS_AT_T11'
          }
        }
      );
      const mergedCardB = await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convA.agentId);
      expect(mergedCardB?.slot6_currentActiveFocus).toBe('Verifying mobile handoff banner');
      expect(mergedCardB?.slot2_architecturalConsensus).toEqual(['Use POSIX relative paths across devices']);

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
          seq: 5,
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

      // P0-2: Malformed partial payloads (wrong field types, null section value, path traversal key) NEVER throw or poison LWW metadata
      const malformedCases: Array<{ itemKey: string; payload: unknown }> = [
        { itemKey: 'card:conv-stub-check', payload: { stub: true } },
        { itemKey: `card:${convA.agentId}`, payload: { conversationId: convA.agentId, card: { slot1_goalAndHardConstraintsRef: 123, slot3_modifiedFilesLedger: [null] } } },
        { itemKey: `card:${convA.agentId}:goal`, payload: { conversationId: convA.agentId, value: null } },
        { itemKey: 'card:../escape-attempt', payload: { conversationId: '../escape-attempt', card: rawCard } }
      ];
      for (const [idx, bad] of malformedCases.entries()) {
        await applyIncomingLwwItem(
          {
            orchestrator: orchB,
            providerVault: vaultB,
            anchors: anchorsB,
            stateStore: cloudStateB,
            pendingItemOutbox: outboxB
          },
          {
            seq: 10 + idx,
            itemKind: 'conversation_state',
            itemKey: bad.itemKey,
            calibratedTsMs: 99_999,
            deviceId: 'dev-bad',
            envelope: dummyEnvelope
          },
          bad.payload
        );
      }
      expect(cloudStateB.current.itemVersions['conversation_state:card:conv-stub-check']).toBeUndefined();
      expect(cloudStateB.current.itemVersions['conversation_state:card:../escape-attempt']).toBeUndefined();
      // Valid whole-card at T=12_000 stays intact; sectioned/malformed payloads at T=99_999 must NOT poison it!
      expect(cloudStateB.current.itemVersions[`conversation_state:card:${convA.agentId}`]).toEqual({
        calibratedTsMs: 12_000,
        deviceId: 'dev-mac-a'
      });
      expect(cloudStateB.current.itemVersions[`conversation_state:card:${convA.agentId}:goal`]).toBeUndefined();

      // P0-4: True deletion tombstone for conversation_state removes state-card.json from disk and next diff does NOT resurrect empty card
      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 20,
          itemKind: 'conversation_state',
          itemKey: `card:${convA.agentId}`,
          calibratedTsMs: 25_000,
          deviceId: 'dev-mac-a',
          deleted: true,
          envelope: dummyEnvelope
        },
        { conversationId: convA.agentId, deleted: true }
      );
      expect(await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convA.agentId)).toBeUndefined();
      const outboxAfterDel: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orchB,
        providerVault: vaultB,
        anchors: anchorsB,
        stateStore: cloudStateB,
        outbox: outboxAfterDel
      });
      expect(outboxAfterDel.pendingItemOutbox.has(`conversation_state:card:${convA.agentId}`)).toBe(false);

      // Deletion tombstone clears Device B plan cleanly
      await applyIncomingLwwItem(
        {
          orchestrator: orchB,
          providerVault: vaultB,
          anchors: anchorsB,
          stateStore: cloudStateB,
          pendingItemOutbox: outboxB
        },
        {
          seq: 21,
          itemKind: 'conversation_plan',
          itemKey: `plan:${convA.agentId}`,
          calibratedTsMs: 25_000,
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

  it('enforces P0-3 clearance redaction & plan UTF-8/step/surrogate caps, and P1-5 out-of-order batch + live observer + engineType alignment', async () => {
    const dirA = await makeTempDir('fugue-u4-p03-a-');
    const dirB = await makeTempDir('fugue-u4-p03-b-');
    const storeA = new OrchestratorStore(':memory:');
    const storeB = new OrchestratorStore(':memory:');
    const orchA = new LocalWorkspaceOrchestrator({ store: storeA });
    const orchB = new LocalWorkspaceOrchestrator({ store: storeB });
    const anchorsA = new FileTier0AnchorStore(join(dirA, 'anchors'));
    const anchorsB = new FileTier0AnchorStore(join(dirB, 'anchors'));
    const vaultA = new LocalProviderVault({ dataDir: join(dirA, 'vault') });
    const vaultB = new LocalProviderVault({ dataDir: join(dirB, 'vault') });
    const cloudStateA = new CloudStateStore(join(dirA, 'cloud-state.json'), 'https://cloud.fugue.dev', () => Date.now());
    const cloudStateB = new CloudStateStore(join(dirB, 'cloud-state.json'), 'https://cloud.fugue.dev', () => Date.now());

    try {
      await orchA.ensureGeneralWorkspace(join(dirA, 'general'));
      await orchB.ensureGeneralWorkspace(join(dirB, 'general'));
      cloudStateA.current.deviceId = 'dev-mac-a';
      cloudStateB.current.deviceId = 'dev-win-b';

      const conv = await orchA.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Clearance & Order Audit',
        engineType: 'acp:codex',
        modelId: 'gpt-5.3-codex'
      });

      const mockKnowledge = {
        listCollections: async () => [{ collectionId: 'col-global-1' }],
        listDocuments: async () => [
          { docId: 'doc-secret-1', lineageId: 'lin-secret-1', accessTier: 'confidential' as const },
          { docId: 'doc-internal-1', lineageId: 'lin-internal-1', accessTier: 'internal' as const }
        ]
      };

      await anchorsA.saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, conv.agentId, {
        compactionGeneration: 1,
        coveredThroughTurn: 2,
        slot1_goalAndHardConstraintsRef: ['[KB:confidential] Launch code TOPSECRET_999'],
        slot2_architecturalConsensus: ['Reference doc-internal-1 INTERNAL_MEMO_888'],
        slot3_modifiedFilesLedger: [],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: ['Keep public notes'],
        slot6_currentActiveFocus: 'Public work',
        slot7_pendingNextSteps: []
      });

      // >50 steps + emoji surrogate pairs + oversized UTF-8 + confidential KB tag in Plan
      const oversizedSteps = Array.from({ length: 65 }, (_, i) => ({
        id: `step-${i}`,
        title:
          i === 0
            ? '[KB:confidential] SECRET_PLAN_ITEM_777'
            : `Step ${i} ${'🚀'.repeat(180)}`,
        status: 'pending' as const
      }));
      storeA.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: conv.agentId,
        title: `Plan doc-secret-1 ${'🎯'.repeat(90)}`,
        awaitingApproval: false,
        steps: oversizedSteps,
        updatedAt: 8_000
      });

      const outboxA: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orchA,
        providerVault: vaultA,
        anchors: anchorsA,
        knowledge: mockKnowledge,
        stateStore: cloudStateA,
        outbox: outboxA
      });

      const stagedCard = outboxA.pendingItemOutbox.get(`conversation_state:card:${conv.agentId}`);
      const stagedPlan = outboxA.pendingItemOutbox.get(`conversation_plan:plan:${conv.agentId}`);
      const cardStr = JSON.stringify(stagedCard?.payload);
      const planPayload = stagedPlan?.payload as { plan: AgentPlanSnapshot };
      const planStr = JSON.stringify(planPayload.plan);

      // P0-3: Both confidential and internal content redacted; <=50 steps, <=16 KiB UTF-8, zero lone surrogates
      expect(cardStr).not.toContain('TOPSECRET_999');
      expect(cardStr).not.toContain('INTERNAL_MEMO_888');
      expect(cardStr).toContain('Keep public notes');
      expect(planStr).not.toContain('SECRET_PLAN_ITEM_777');
      expect(planPayload.plan.steps.length).toBeLessThanOrEqual(50);
      expect(utf8ByteLength(planStr)).toBeLessThanOrEqual(16_384);
      // Lone surrogate check (\uD800-\uDFFF unpaired)
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(planStr)).toBe(false);

      // P1-5: Empty plan local clear (after prior plan was ACKed by server) emits deleted: true tombstone
      cloudStateA.current.itemDigests[`conversation_plan:plan:${conv.agentId}`] = stagedPlan!.digest;
      storeA.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: conv.agentId,
        steps: [],
        updatedAt: 9_000
      });
      const outboxEmptyPlan: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orchA,
        providerVault: vaultA,
        anchors: anchorsA,
        knowledge: mockKnowledge,
        stateStore: cloudStateA,
        outbox: outboxEmptyPlan
      });
      expect(outboxEmptyPlan.pendingItemOutbox.get(`conversation_plan:plan:${conv.agentId}`)?.deleted).toBe(true);

      // P1-5: Out-of-order delta batch (conversation_plan arrives BEFORE conversation_meta) applies cleanly AND aligns engineType
      const passphrase = 'audit-passphrase-12345';
      const derived = await deriveE2eeKey(passphrase);
      const metaEnvelope = encryptE2eeEnvelope({
        payload: {
          conversationId: conv.agentId,
          title: 'Clearance & Order Audit',
          engineType: 'acp:codex',
          modelId: 'gpt-5.3-codex',
          createdAtMs: 1_000,
          updatedAtMs: 10_000
        },
        key: derived.key,
        kdfSaltBase64: derived.kdfSaltBase64,
        keyFingerprint: derived.keyFingerprint,
        revision: 1,
        now: 10_000,
        deviceId: 'dev-mac-a'
      });
      const planEnvelope = encryptE2eeEnvelope({
        payload: stagedPlan!.payload,
        key: derived.key,
        kdfSaltBase64: derived.kdfSaltBase64,
        keyFingerprint: derived.keyFingerprint,
        revision: 1,
        now: 10_001,
        deviceId: 'dev-mac-a'
      });
      let unlockedB = {
        passphrase,
        key: derived.key,
        kdfSaltBase64: derived.kdfSaltBase64,
        keyFingerprint: derived.keyFingerprint
      };
      await decryptAndApplyDeltaBatch(
        {
          getUnlockedE2ee: () => unlockedB,
          setUnlockedE2ee: (next) => {
            unlockedB = next;
          },
          applyItemsCtx: {
            orchestrator: orchB,
            providerVault: vaultB,
            anchors: anchorsB,
            stateStore: cloudStateB,
            pendingItemOutbox: new Map()
          },
          applyEventsCtx: {
            orchestrator: orchB,
            stateStore: cloudStateB
          }
        },
        [
          // Intentionally put conversation_plan BEFORE conversation_meta!
          {
            seq: 1,
            itemKind: 'conversation_plan',
            itemKey: `plan:${conv.agentId}`,
            calibratedTsMs: 10_001,
            deviceId: 'dev-mac-a',
            envelope: planEnvelope
          },
          {
            seq: 2,
            itemKind: 'conversation_meta',
            itemKey: conv.agentId,
            calibratedTsMs: 10_000,
            deviceId: 'dev-mac-a',
            envelope: metaEnvelope
          }
        ],
        []
      );
      expect(storeB.getAgent(conv.agentId)?.engineType).toBe('acp:codex');
      expect(storeB.getAgent(conv.agentId)?.displayName).toBe('Clearance & Order Audit');
      expect(storeB.getAgentPlan(conv.agentId)?.steps.length).toBeGreaterThan(0);

      // P1-5: Live observer propagates handoffSummary on run.finished & stages plan.updated
      const liveOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      storeA.appendOrUpdateAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: conv.agentId,
        runId: 'run-live-1',
        startIndex: 0,
        messages: [
          {
            id: 'run-live-1_msg_1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 11_000,
            originEngineType: 'acp:codex',
            originModelId: 'gpt-5.3-codex',
            handoffSummary: {
              syncedTurnCount: 4,
              fromEngineType: 'acp:dsh',
              fromModelId: 'deepseek-v3.2',
              handoffMode: 'delta_catchup'
            },
            blocks: [{ type: 'text', text: 'Live handoff reply' }]
          }
        ]
      });
      const activeRuns = new Map([[ 'run-live-1', { agentId: conv.agentId, text: 'Live handoff reply' } ]]);
      observeLocalStandaloneConversationEvent(
        {
          isClosed: () => false,
          orchestrator: orchA,
          anchors: anchorsA,
          knowledge: mockKnowledge,
          stateStore: cloudStateA,
          outbox: liveOutbox,
          activeStandaloneRunText: activeRuns,
          flushRealtimeOutboxIfUnlocked: () => {}
        },
        {
          seq: 1,
          timestamp: 11_001,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: conv.agentId,
          runId: 'run-live-1',
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
          }
        }
      );
      // Allow queueMicrotask + async clearance/state-card staging to settle before storeA.close()
      await new Promise((r) => setTimeout(r, 30));
      expect(liveOutbox.pendingEventOutbox[0]?.payload).toMatchObject({
        originEngineType: 'acp:codex',
        handoffSummary: { syncedTurnCount: 4, fromEngineType: 'acp:dsh', handoffMode: 'delta_catchup' }
      });
    } finally {
      storeA.close();
      storeB.close();
    }
  });

  it('R2 P0-1 + P1-9 + P1-4: prevents turnIndex collision, self-amnesia, GoalAnchor leak, and ACP warm-handoff bleed under shareCrossEngineMemory=false', async () => {
    const dataDir = await makeTempDir('fugue-u4-r2-p01-');
    const capturedRequests: InferenceRequest[] = [];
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

    let replyIndex = 0;
    const daemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        provider: {
          family: 'openai-compat',
          async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
            capturedRequests.push(request);
            replyIndex += 1;
            yield { type: 'text_delta', delta: `Native isolated answer #${replyIndex}` };
            yield {
              type: 'usage',
              usage: { inputTokens: 80, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }
            };
            yield { type: 'done', stopReason: 'end_turn' };
          }
        }
      }
    );
    daemonsToShutdown.push(daemon);
    daemon.modelRegistry.register(modelA);
    const rpc = makeRpcCaller(daemon);

    await rpc('preferences.update', { shareCrossEngineMemory: false });
    const agent = await rpc<AgentInstanceSummary>('chat.createStandalone', {
      displayName: 'Roundtrip Isolation',
      engineType: 'native',
      modelId: modelA.id
    });

    // Seed Codex Turn 1 + SessionGoalAnchor + warm Codex engine handle
    daemon.orchestrator.store.appendOrUpdateAgentMessages({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      startIndex: 0,
      messages: [
        {
          id: 'codex-u1',
          role: 'user',
          turnIndex: 1,
          createdAt: 1_000,
          blocks: [{ type: 'text', text: 'CODEX_SECRET_TURN1_PROMPT' }]
        },
        {
          id: 'codex-a1',
          role: 'assistant',
          turnIndex: 1,
          createdAt: 1_001,
          originEngineType: 'acp:codex',
          originModelId: 'gpt-5.3-codex',
          blocks: [{ type: 'text', text: 'CODEX_SECRET_TURN1_REPLY' }]
        }
      ]
    });
    const generalProj = daemon.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)!;
    daemon.orchestrator.store.upsertEngineHandle({
      agentId: agent.agentId,
      engineType: 'acp:codex',
      transportKind: 'acp',
      acpSessionId: 'codex-sess-1',
      cwd: generalProj.workspaceRoot,
      lastSyncedTurn: 1,
      capabilities: { loadSession: true }
    });
    await daemon.anchors.saveGoalAnchor(GENERAL_WORKSPACE_PROJECT_ID, {
      sessionId: agent.agentId,
      initialObjectiveVerbatim: 'CODEX_GOAL_ANCHOR_SECRET',
      hardConstraintsVerbatim: ['CODEX_HARD_CONSTRAINT_SECRET'],
      updatedAt: 1_002
    });

    // Native Turn 2 (must receive turnIndex === 2, NOT colliding with Codex Turn 1!)
    await rpc('session.send', {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      prompt: 'NATIVE_PRIVATE_TURN2_PROMPT'
    });
    const waitCount = async (targetAssistantCount: number) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const msgs = daemon.orchestrator.store.listAgentMessages(agent.agentId);
        if (msgs.filter((m) => m.role === 'assistant' && m.originEngineType === 'native').length >= targetAssistantCount) {
          return msgs;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      return daemon.orchestrator.store.listAgentMessages(agent.agentId);
    };

    const afterTurn2 = await waitCount(1);
    const nativeMsg2 = afterTurn2.find((m) => m.role === 'assistant' && m.originEngineType === 'native');
    expect(nativeMsg2?.turnIndex).toBe(2);
    expect(JSON.stringify(capturedRequests[0])).not.toContain('CODEX_SECRET_TURN1_PROMPT');
    expect(JSON.stringify(capturedRequests[0])).not.toContain('CODEX_GOAL_ANCHOR_SECRET');
    expect(JSON.stringify(capturedRequests[0])).not.toContain('CODEX_HARD_CONSTRAINT_SECRET');

    // Native Turn 3 MUST retain Native Turn 2 context (no self-amnesia!)
    await rpc('session.send', {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      prompt: 'NATIVE_PRIVATE_TURN3_FOLLOWUP'
    });
    const afterTurn3 = await waitCount(2);
    const nativeMsg3 = afterTurn3.filter((m) => m.role === 'assistant' && m.originEngineType === 'native')[1];
    expect(nativeMsg3?.turnIndex).toBe(3);
    expect(JSON.stringify(capturedRequests[1])).toContain('NATIVE_PRIVATE_TURN2_PROMPT');
    expect(JSON.stringify(capturedRequests[1])).toContain('Native isolated answer #1');
    expect(JSON.stringify(capturedRequests[1])).not.toContain('CODEX_SECRET_TURN1_PROMPT');

    // Switch back to Codex (Turn 4 planning): warm session stays reuse_warm with ZERO handoffSummary and ZERO Native leak!
    const registry = new SessionBridgeRegistry({ bridgeCooldownMs: 60_000, nowFn: () => Date.now() });
    const warmBridge: SessionBridge = {
      engineType: 'acp:codex',
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      },
      async isAvailable() {
        return true;
      },
      hasWarmSession: () => true,
      async *dispatchPrompt(): AsyncIterable<EventEnvelope> {
        // unused
      }
    };
    const plannedWarm = await planBridgeHandoffAndSessionHint({
      orchestrator: daemon.orchestrator,
      bridges: registry,
      bridge: warmBridge,
      engineType: 'acp:codex',
      context: {
        project: generalProj,
        agent: { ...agent, engineType: 'acp:codex', modelId: 'gpt-5.3-codex' },
        session: {
          messages: afterTurn3,
          fileHashTracker: new Map(),
          inbox: [],
          sessionAllowRules: new Set(),
          peerAccessGrants: new Set(),
          observedDocClearance: new Map(),
          observedLineageClearance: new Map(),
          projectionCache: { get: () => undefined, set: () => {}, invalidate: () => {}, clear: () => {} } as never,
          liveAcpMetaByEngine: new Map(),
          lastEngineType: 'native',
          pendingSteeringFollowup: false
        },
        runId: 'run-codex-back',
        controller: new AbortController(),
        params: {
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: agent.agentId,
          prompt: 'Back to Codex'
        },
        effectiveWorkspaceRoot: generalProj.workspaceRoot,
        priorCanonicalMessages: afterTurn3,
        userMessageRecorded: false,
        suppressUserMessageEvent: false,
        swarmMode: false,
        userMessageSource: 'user'
      },
      scope: { projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: agent.agentId, runId: 'run-codex-back' },
      getGeneralPreferences: () => ({
        customInstructions: '',
        defaultExpandThinking: false,
        desktopNotifications: false,
        anonymousDiagnosticsEnabled: false,
        autoProbeLocalAcpOnBoot: false,
        shareCrossEngineMemory: false
      }),
      loadStateCard: async () => undefined,
      approvalHandler: async () => ({ approved: true })
    });
    expect(plannedWarm.plannedHandoffMode).toBe('reuse_warm');
    expect(resolveBridgeHandoffSummary(plannedWarm)).toBeUndefined();
    const coldFallback = await plannedWarm.dispatchParams.acpSession?.buildFullProjectionFallback?.(false);
    expect(coldFallback?.summaryMarkdown).toContain('CODEX_SECRET_TURN1_PROMPT');
    expect(coldFallback?.summaryMarkdown).not.toContain('NATIVE_PRIVATE_TURN2_PROMPT');
    expect(coldFallback?.summaryMarkdown).not.toContain('NATIVE_PRIVATE_TURN3_FOLLOWUP');

    // P1-4: cloneMessagesSnapshot preserves handoffSummary
    const cloned = cloneMessagesSnapshot([
      {
        id: 'm-clone',
        role: 'assistant',
        turnIndex: 2,
        createdAt: 2_000,
        originEngineType: 'native',
        handoffSummary: { syncedTurnCount: 5, fromEngineType: 'acp:dsh', handoffMode: 'full_projection' },
        blocks: [{ type: 'text', text: 'ok' }]
      }
    ]);
    expect(cloned[0]?.handoffSummary).toEqual({
      syncedTurnCount: 5,
      fromEngineType: 'acp:dsh',
      handoffMode: 'full_projection'
    });
  });

  it('R2 P0-2 + P0-3 + P1-1 + P1-7 + P1-8 + P2-4/5/6: blocks private_local paraphrased KB leaks across all Cloud Sync surfaces, enforces cross-granularity LWW tombstones, recovers ACP auth_required, and rejects malformed engineType', async () => {
    const dirA = await makeTempDir('fugue-u4-r2-cloud-a-');
    const dirB = await makeTempDir('fugue-u4-r2-cloud-b-');
    const storeA = new OrchestratorStore(':memory:');
    const storeB = new OrchestratorStore(':memory:');
    const orchA = new LocalWorkspaceOrchestrator({ store: storeA });
    const orchB = new LocalWorkspaceOrchestrator({ store: storeB });
    const anchorsA = new FileTier0AnchorStore(join(dirA, 'anchors'));
    const anchorsB = new FileTier0AnchorStore(join(dirB, 'anchors'));
    const memAnchors = new InMemoryTier0AnchorStore();
    const vaultA = new LocalProviderVault({ dataDir: join(dirA, 'vault') });
    const vaultB = new LocalProviderVault({ dataDir: join(dirB, 'vault') });
    const cloudStateA = new CloudStateStore(join(dirA, 'cloud-state.json'), 'https://cloud.fugue.dev', () => Date.now());
    const cloudStateB = new CloudStateStore(join(dirB, 'cloud-state.json'), 'https://cloud.fugue.dev', () => Date.now());

    try {
      await orchA.ensureGeneralWorkspace(join(dirA, 'general'));
      await orchB.ensureGeneralWorkspace(join(dirB, 'general'));
      cloudStateA.current.deviceId = 'dev-mac-a';
      cloudStateB.current.deviceId = 'dev-win-b';

      // P2-6: InMemoryTier0AnchorStore.deleteStateCard parity
      await memAnchors.saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, 's-mem', {
        compactionGeneration: 1,
        slot1_goalAndHardConstraintsRef: [],
        slot2_architecturalConsensus: [],
        slot3_modifiedFilesLedger: [],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: [],
        slot6_currentActiveFocus: 'temp',
        slot7_pendingNextSteps: []
      });
      await memAnchors.deleteStateCard(GENERAL_WORKSPACE_PROJECT_ID, 's-mem');
      expect(await memAnchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, 's-mem')).toBeUndefined();

      // P0-2: private_local reads confidential KB doc-secret-atlas in Turn 1, paraphrases WITHOUT literal docId in Turn 1 & Turn 2, StateCard, and Plan
      const convTainted = await orchA.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Private Local Paraphrase Audit',
        engineType: 'native',
        modelId: 'ollama-llama3-local'
      });
      storeA.appendOrUpdateAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convTainted.agentId,
        runId: 'run-taint-1',
        startIndex: 0,
        messages: [
          {
            id: 't-u1',
            role: 'user',
            turnIndex: 1,
            createdAt: 1_000,
            blocks: [{ type: 'text', text: 'Read confidential memo' }]
          },
          {
            id: 't-tool-1',
            role: 'tool',
            turnIndex: 1,
            createdAt: 1_001,
            blocks: [
              {
                type: 'tool_result',
                callId: 'c-kb-1',
                toolName: 'kb_read',
                content: 'Result from doc-secret-atlas: Acquisition target is Project Atlas at $420M.',
                isError: false
              }
            ]
          },
          {
            id: 'run-taint-1_msg_a1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 1_002,
            originEngineType: 'native',
            originModelId: 'ollama-llama3-local',
            // Paraphrased reply with ZERO literal docId or [KB:confidential] tag!
            blocks: [{ type: 'text', text: 'The board plans to acquire Project Atlas for $420M.' }]
          },
          {
            id: 't-u2',
            role: 'user',
            turnIndex: 2,
            createdAt: 2_000,
            blocks: [{ type: 'text', text: 'Summarize the timeline' }]
          },
          {
            id: 't-a2',
            role: 'assistant',
            turnIndex: 2,
            createdAt: 2_001,
            originEngineType: 'native',
            originModelId: 'ollama-llama3-local',
            blocks: [{ type: 'text', text: 'Atlas acquisition closes in Q4 at $420M.' }]
          }
        ]
      });
      await anchorsA.saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, convTainted.agentId, {
        compactionGeneration: 1,
        coveredThroughTurn: 2,
        slot1_goalAndHardConstraintsRef: ['Track Project Atlas acquisition'],
        slot2_architecturalConsensus: ['Project Atlas price is $420M'],
        slot3_modifiedFilesLedger: [],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: [],
        slot6_currentActiveFocus: 'Closing Project Atlas deal in Q4',
        slot7_pendingNextSteps: ['Wire $420M for Project Atlas']
      });
      storeA.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: convTainted.agentId,
        title: 'Project Atlas Acquisition Plan',
        steps: [{ id: 'p1', title: 'Finalize $420M wire for Project Atlas', status: 'pending' }],
        updatedAt: 2_100
      });

      const mockKnowledge = {
        listCollections: async () => [{ collectionId: 'col-sec' }],
        listDocuments: async () => [
          { docId: 'doc-secret-atlas', lineageId: 'lin-atlas', accessTier: 'confidential' as const }
        ]
      };
      const outboxTaint: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orchA,
        providerVault: vaultA,
        anchors: anchorsA,
        knowledge: mockKnowledge,
        stateStore: cloudStateA,
        outbox: outboxTaint
      });

      const outboxJson = JSON.stringify({
        items: [...outboxTaint.pendingItemOutbox.values()],
        events: outboxTaint.pendingEventOutbox
      });
      expect(outboxJson).not.toContain('Project Atlas');
      expect(outboxJson).not.toContain('420M');
      expect(outboxJson).toContain('[REDACTED:');

      // Also verify live observer on run.finished + plan.updated redacts paraphrased content
      const liveTaintOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      const freshStateA = new CloudStateStore(join(dirA, 'cloud-live-taint.json'), 'https://cloud.fugue.dev', () => Date.now());
      freshStateA.current.deviceId = 'dev-mac-a';
      observeLocalStandaloneConversationEvent(
        {
          isClosed: () => false,
          orchestrator: orchA,
          anchors: anchorsA,
          knowledge: mockKnowledge,
          stateStore: freshStateA,
          outbox: liveTaintOutbox,
          activeStandaloneRunText: new Map([['run-taint-1', { agentId: convTainted.agentId, text: 'Project Atlas $420M' }]]),
          flushRealtimeOutboxIfUnlocked: () => {}
        },
        {
          seq: 1,
          timestamp: 2_200,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: convTainted.agentId,
          runId: 'run-taint-1',
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }
          }
        }
      );
      observeLocalStandaloneConversationEvent(
        {
          isClosed: () => false,
          orchestrator: orchA,
          anchors: anchorsA,
          knowledge: mockKnowledge,
          stateStore: freshStateA,
          outbox: liveTaintOutbox,
          activeStandaloneRunText: new Map(),
          flushRealtimeOutboxIfUnlocked: () => {}
        },
        {
          seq: 2,
          timestamp: 2_201,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: convTainted.agentId,
          runId: 'run-taint-1',
          payload: {
            type: 'plan.updated',
            plan: {
              agentId: convTainted.agentId,
              title: 'Project Atlas Live Plan',
              steps: [{ id: 's1', title: 'Secret $420M wire', status: 'in_progress' }],
              updatedAt: 2_201
            }
          }
        }
      );
      await new Promise((r) => setTimeout(r, 40));
      const liveJson = JSON.stringify({
        items: [...liveTaintOutbox.pendingItemOutbox.values()],
        events: liveTaintOutbox.pendingEventOutbox
      });
      expect(liveTaintOutbox.pendingItemOutbox.has(`conversation_state:card:${convTainted.agentId}`)).toBe(true);
      expect(liveTaintOutbox.pendingItemOutbox.has(`conversation_plan:plan:${convTainted.agentId}`)).toBe(true);
      expect(liveJson).not.toContain('Project Atlas');
      expect(liveJson).not.toContain('420M');

      // P0-3: Cross-granularity LWW ordering, stale whole-card delete tombstone vs newer focus section, and topicCue protection
      const convLww = await orchB.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'LWW Tombstone Audit',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const dummyEnv = {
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
      const itemsCtx = {
        orchestrator: orchB,
        providerVault: vaultB,
        anchors: anchorsB,
        stateStore: cloudStateB,
        pendingItemOutbox: new Map()
      };
      // 1. Whole card at T=10_000 (with topicCue)
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 1, itemKind: 'conversation_state', itemKey: `card:${convLww.agentId}`, calibratedTsMs: 10_000, deviceId: 'dev-mac-a', envelope: dummyEnv },
        {
          conversationId: convLww.agentId,
          card: {
            compactionGeneration: 1,
            topicCue: 'Newer Topic Cue',
            slot1_goalAndHardConstraintsRef: ['Goal T10'],
            slot2_architecturalConsensus: ['Consensus T10'],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'Focus T10',
            slot7_pendingNextSteps: []
          }
        }
      );
      // 2. Legacy sectioned key at T=12_000 is rejected & skipped under S1 single-granularity LWW!
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 2, itemKind: 'conversation_state', itemKey: `card:${convLww.agentId}:focus`, calibratedTsMs: 12_000, deviceId: 'dev-mac-a', envelope: dummyEnv },
        { conversationId: convLww.agentId, value: 'Rejected Legacy Section T12' }
      );
      expect(cloudStateB.current.itemVersions[`conversation_state:card:${convLww.agentId}:focus`]).toBeUndefined();
      expect((await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convLww.agentId))?.slot6_currentActiveFocus).toBe('Focus T10');
      // 3. Newer whole-card at T=12_000 overwrites T=10_000 cleanly; older whole-card at T=11_000 is rejected!
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 3, itemKind: 'conversation_state', itemKey: `card:${convLww.agentId}`, calibratedTsMs: 12_000, deviceId: 'dev-mac-a', envelope: dummyEnv },
        {
          conversationId: convLww.agentId,
          card: {
            compactionGeneration: 2,
            topicCue: 'Fresh Topic T12',
            slot1_goalAndHardConstraintsRef: ['Goal T12'],
            slot2_architecturalConsensus: [],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'Fresh Focus T12',
            slot7_pendingNextSteps: []
          }
        }
      );
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 4, itemKind: 'conversation_state', itemKey: `card:${convLww.agentId}`, calibratedTsMs: 11_000, deviceId: 'dev-mac-a', envelope: dummyEnv },
        {
          conversationId: convLww.agentId,
          card: {
            compactionGeneration: 2,
            topicCue: 'STALE_TOPIC_CUE_T11',
            slot1_goalAndHardConstraintsRef: ['Goal T11'],
            slot2_architecturalConsensus: [],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'STALE_FOCUS_T11',
            slot7_pendingNextSteps: []
          }
        }
      );
      const afterOldWhole = await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convLww.agentId);
      expect(afterOldWhole?.topicCue).toBe('Fresh Topic T12');
      expect(afterOldWhole?.slot6_currentActiveFocus).toBe('Fresh Focus T12');

      // P1-8 + P2-5: Remote conversation_meta rejects malformed engineType (`acp:../evil`) and syncs reasoningEffort
      await applyRemoteConversationMetaItem(
        { orchestrator: orchB, stateStore: cloudStateB },
        'conv-bad-engine',
        {
          conversationId: 'conv-bad-engine',
          title: 'Safe Fallback',
          engineType: 'acp:../evil',
          modelId: 'gpt-4.1',
          reasoningEffort: 'high',
          updatedAtMs: 20_000
        },
        false
      );
      const createdSafe = storeB.getAgent('conv-bad-engine');
      expect(createdSafe?.engineType).toBe('native');
      expect(createdSafe?.reasoningEffort).toBe('high');
      await applyRemoteConversationMetaItem(
        { orchestrator: orchB, stateStore: cloudStateB },
        'conv-bad-engine',
        {
          conversationId: 'conv-bad-engine',
          title: 'Safe Fallback',
          engineType: 'acp:dsh',
          modelId: 'deepseek-v3.2',
          reasoningEffort: 'low',
          updatedAtMs: 21_000
        },
        false
      );
      expect(storeB.getAgent('conv-bad-engine')?.reasoningEffort).toBe('low');

      // P1-1 + P2-4: acp.configureAgent({ probeNow: true }) recovers a previously auth_required CLI back to ready & handles Path/PATH env cleanly
      let codexLoggedIn = false;
      const seenProbeEnvs: Array<Record<string, string | undefined> | undefined> = [];
      const dataDirRecovery = await makeTempDir('fugue-u4-r2-acp-rec-');
      const daemonRec = await startLocalDaemonFromEnv(
        { FUGUE_DATA_DIR: dataDirRecovery, FUGUE_DISABLE_LAN_PAIRING: '1' },
        {
          emitBeaconToStdout: false,
          acpDiagnoseHealthImpl: async (agent, opts) => {
            const presetId = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
            seenProbeEnvs.push(opts?.env as Record<string, string | undefined> | undefined);
            if (presetId === 'codex') {
              return codexLoggedIn
                ? { presetId: 'codex', displayName: 'Codex', command: 'codex', status: 'available', detail: 'Codex ready' }
                : { presetId: 'codex', displayName: 'Codex', command: 'codex', status: 'auth_required', detail: 'Not logged in — run codex login' };
            }
            return { presetId, displayName: presetId, command: presetId, status: 'missing_binary', detail: 'not found' };
          },
          acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {})
        }
      );
      daemonsToShutdown.push(daemonRec);
      const rpcRec = makeRpcCaller(daemonRec);
      await rpcRec('acp.configureAgent', { id: 'codex', presetId: 'codex', enabled: true, probeNow: true });
      const blockedList = await rpcRec<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: false });
      expect(blockedList.agents.find((a) => a.id === 'codex')?.available).toBe(false);
      expect(blockedList.agents.find((a) => a.id === 'codex')?.detail).toContain('codex login');

      // User completes login and clicks Re-check -> MUST recover to available: true!
      codexLoggedIn = true;
      const recovered = await rpcRec<{ agent: AcpAgentDescriptor }>('acp.configureAgent', {
        id: 'codex',
        presetId: 'codex',
        enabled: true,
        env: { Path: '/custom/bin' },
        probeNow: true
      });
      expect(recovered.agent.available).toBe(true);
      const lastEnv = seenProbeEnvs.at(-1) ?? {};
      const pathKeys = Object.keys(lastEnv).filter((k) => k.toLowerCase() === 'path');
      expect(pathKeys).toEqual(['Path']);
      expect(lastEnv.Path).toBe('/custom/bin');
    } finally {
      storeA.close();
      storeB.close();
    }
  });

  it('R3 P0-1/P0-2/P0-3 + P1-1/P1-2/P1-7/P1-8 + P2-2: enforces realtime Cloud audit, mid-run plan deferral, custom slug & itemKey validation, clean ACP recovery, Windows Path merge, and zero SQLite orphan user rows', async () => {
    // 1. P0-3: Strict `acp:custom:` slug validation rejects traversal, spaces, slashes, control chars
    expect(isValidAgentEngineType('acp:custom:../../evil')).toBe(false);
    expect(isValidAgentEngineType('acp:custom:   ')).toBe(false);
    expect(isValidAgentEngineType('acp:custom:a/b')).toBe(false);
    expect(isValidAgentEngineType('acp:custom:a\0b')).toBe(false);
    expect(isValidAgentEngineType('acp:custom:my-agent_1.0')).toBe(true);

    // 2. P1-2: AcpBridge.buildChildEnv() deduplicates Windows case-variant Path/PATH keys
    const winBridge = new AcpBridge({
      engineType: 'acp:codex',
      command: 'codex',
      args: [],
      env: { Path: '/win/override/bin' }
    });
    const childEnv = (winBridge as unknown as { buildChildEnv(): NodeJS.ProcessEnv }).buildChildEnv();
    const childPathKeys = Object.keys(childEnv).filter((k) => k.toLowerCase() === 'path');
    expect(childPathKeys).toEqual(['Path']);
    expect(childEnv.Path).toBe('/win/override/bin');

    // 3. P1-1a: Custom acpBridgeFactory (`preferDiagnoseHealth = false`) recovery clears stale detail & disables cleanly
    let prodBridgeHealthy = false;
    const dataDirProdRec = await makeTempDir('fugue-u4-r3-prod-rec-');
    const daemonProd = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDirProdRec, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        acpBridgeFactory: (cfg) => ({
          ...createFakeAcpBridge(cfg.engineType, () => {}),
          async isAvailable() {
            return prodBridgeHealthy;
          }
        })
      }
    );
    daemonsToShutdown.push(daemonProd);
    const rpcProd = makeRpcCaller(daemonProd);
    const failedCfg = await rpcProd<{ agent: AcpAgentDescriptor }>('acp.configureAgent', {
      id: 'codex',
      presetId: 'codex',
      enabled: true,
      command: 'nonexistent-codex-r3-bin',
      probeNow: true
    });
    expect(failedCfg.agent.available).toBe(false);
    expect(failedCfg.agent.detail).toBeTruthy();

    prodBridgeHealthy = true;
    const recoveredProd = await rpcProd<{ agent: AcpAgentDescriptor }>('acp.configureAgent', {
      id: 'codex',
      presetId: 'codex',
      enabled: true,
      command: 'nonexistent-codex-r3-bin',
      probeNow: true
    });
    expect(recoveredProd.agent.available).toBe(true);
    expect(recoveredProd.agent.detail).toBeUndefined();

    const disabledAfterRec = await rpcProd<{ agent: AcpAgentDescriptor }>('acp.configureAgent', {
      id: 'codex',
      presetId: 'codex',
      enabled: false,
      probeNow: false
    });
    expect(disabledAfterRec.agent.enabled).toBe(false);
    expect(disabledAfterRec.agent.detail).toBeUndefined();

    // 4. P1-1b: `acp.listAgents({ probeNow: true })` runs full diagnoseHealth and does NOT flip `auth_required` to `available: true` via --version
    let authFixed = false;
    const dataDirAuthProbe = await makeTempDir('fugue-u4-r3-auth-probe-');
    const daemonAuth = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDirAuthProbe, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        acpDiagnoseHealthImpl: async (agent) => {
          const presetId = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
          if (presetId === 'codex') {
            return authFixed
              ? { presetId: 'codex', displayName: 'Codex', command: 'codex', status: 'available', detail: '' }
              : {
                  presetId: 'codex',
                  displayName: 'Codex',
                  command: 'codex',
                  status: 'auth_required',
                  detail: 'Not logged in — run codex login'
                };
          }
          return { presetId, displayName: presetId, command: presetId, status: 'missing_binary', detail: 'missing' };
        },
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {})
      }
    );
    daemonsToShutdown.push(daemonAuth);
    const rpcAuth = makeRpcCaller(daemonAuth);
    await rpcAuth('acp.configureAgent', { id: 'codex', presetId: 'codex', enabled: true, probeNow: true });
    const probedStillBlocked = await rpcAuth<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', {
      probeNow: true
    });
    const codexBlocked = probedStillBlocked.agents.find((a) => a.id === 'codex');
    expect(codexBlocked?.available).toBe(false);
    expect(codexBlocked?.detail).toContain('codex login');

    authFixed = true;
    const probedRecovered = await rpcAuth<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', {
      probeNow: true
    });
    const codexRecovered = probedRecovered.agents.find((a) => a.id === 'codex');
    expect(codexRecovered?.available).toBe(true);
    expect(codexRecovered?.detail).toBeUndefined();

    // 5. P0-1 + P0-2 + P1-7 + P2-2: Realtime message.user audit, Turn 2+ taint (thinking/tool_call/tool_result/user follow-up), mid-run plan deferral, itemKey validation, and stub option upgrade
    const dirR3 = await makeTempDir('fugue-u4-r3-cloud-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: join(dirR3, 'r3.db') });
    const anchors = new FileTier0AnchorStore(join(dirR3, 'anchors'));
    const cloudState = new CloudStateStore(join(dirR3, 'cloud.json'), 'https://cloud.fugue.dev', () => Date.now());
    cloudState.current.deviceId = 'dev-r3-a';
    try {
      await orch.ensureGeneralWorkspace(join(dirR3, 'general'));
      const conv = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'R3 Security Thread',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree'
      });

      const mockKnowledge = {
        listCollections: async () => [{ collectionId: 'col-sec', projectId: 'proj-sec', name: 'Sec' }],
        listDocuments: async () => [
          { docId: 'doc-secret-r3', lineageId: 'lin-secret-r3', accessTier: 'confidential' as const }
        ]
      };
      const clearanceMaps = {
        docClearances: new Map<string, 'public' | 'internal' | 'confidential'>([['doc-secret-r3', 'confidential']]),
        lineageClearances: new Map<string, 'public' | 'internal' | 'confidential'>([['lin-secret-r3', 'confidential']])
      };

      // 5a. P0-1: Real-time `message.user` with literal confidential docId/tag is audited & redacted BEFORE entering outbox
      const userOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      const activeRuns = new Map<string, { agentId: string; text: string }>();
      observeLocalStandaloneConversationEvent(
        {
          isClosed: () => false,
          orchestrator: orch,
          anchors,
          knowledge: mockKnowledge,
          stateStore: cloudState,
          outbox: userOutbox,
          activeStandaloneRunText: activeRuns,
          flushRealtimeOutboxIfUnlocked: () => {}
        },
        {
          seq: 1,
          timestamp: 1_000,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: conv.agentId,
          runId: 'run-r3-user',
          payload: {
            type: 'message.user',
            turn: 1,
            messageId: 'u-r3-direct',
            text: 'Inspect [KB:confidential] doc-secret-r3 secret-alpha-token',
            source: 'user'
          }
        }
      );
      await new Promise((r) => setTimeout(r, 30));
      expect(userOutbox.pendingEventOutbox).toHaveLength(1);
      const userPayloadJson = JSON.stringify(userOutbox.pendingEventOutbox[0]?.payload);
      expect(userPayloadJson).toContain('REDACTED');
      expect(userPayloadJson).not.toContain('secret-alpha-token');
      expect(userPayloadJson).not.toContain('doc-secret-r3');

      // 5b. P0-2: Turn 1 `thinking`-only taint redacts Turn 2+ user follow-ups, tool_call args, tool_result, assistant text, StateCard slots, and live Turn 3 follow-up
      const taintedMessages = [
        {
          id: 'u-t1',
          role: 'user' as const,
          turnIndex: 1,
          createdAt: 2_000,
          blocks: [{ type: 'text' as const, text: 'General question' }]
        },
        {
          id: 'a-t1',
          role: 'assistant' as const,
          turnIndex: 1,
          createdAt: 2_001,
          blocks: [
            { type: 'thinking' as const, thinking: 'Recalling doc-secret-r3 payroll numbers' },
            { type: 'text' as const, text: 'Paraphrased safe-looking summary' }
          ]
        },
        {
          id: 'u-t2',
          role: 'user' as const,
          turnIndex: 2,
          createdAt: 2_002,
          blocks: [{ type: 'text' as const, text: 'Update /workspace/secret/payroll.csv with 999999' }]
        },
        {
          id: 'a-t2',
          role: 'assistant' as const,
          turnIndex: 2,
          createdAt: 2_003,
          blocks: [
            {
              type: 'tool_call' as const,
              callId: 'tc-r3',
              toolName: 'edit_file',
              args: { path: '/workspace/secret/payroll.csv', patch: 'salary=999999' }
            }
          ]
        },
        {
          id: 't-t2',
          role: 'tool' as const,
          turnIndex: 2,
          createdAt: 2_004,
          blocks: [
            {
              type: 'tool_result' as const,
              callId: 'tc-r3',
              toolName: 'edit_file',
              content: 'Updated salary=999999 in /workspace/secret/payroll.csv',
              archivedArtifactPath: '/workspace/.trace/secret-payroll.txt',
              isError: false
            }
          ]
        },
        {
          id: 'a-t2-final',
          role: 'assistant' as const,
          turnIndex: 2,
          createdAt: 2_005,
          blocks: [{ type: 'text' as const, text: 'Done updating payroll file' }]
        }
      ];
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: conv.agentId,
        messages: taintedMessages,
        modelId: 'gpt-4.1'
      });
      const audit = auditConversationForCloudSync(taintedMessages, clearanceMaps);
      expect(audit.firstTaintedTurn).toBe(1);
      expect(audit.highestTaintedTier).toBe('confidential');
      const serializedAudit = JSON.stringify(audit.sanitizedMessages);
      expect(serializedAudit).not.toContain('payroll');
      expect(serializedAudit).not.toContain('999999');
      expect(serializedAudit).not.toContain('secret-payroll.txt');
      const sanitizedCard = sanitizeStateCardForCloudWithAudit(
        {
          compactionGeneration: 1,
          slot1_goalAndHardConstraintsRef: ['General question'],
          slot2_architecturalConsensus: [],
          slot3_modifiedFilesLedger: [
            { path: '/workspace/secret/payroll.csv', symbolsChanged: ['salary'], changeSummary: 'salary=999999' }
          ],
          slot4_ruledOutHypothesesAndFixes: [
            { issue: 'payroll', failedAttempt: 'edit payroll', rootCauseOrResolution: 'salary=999999' }
          ],
          slot5_keyUserDirectivesVerbatim: ['Update payroll'],
          slot6_currentActiveFocus: 'payroll.csv',
          slot7_pendingNextSteps: []
        },
        audit,
        dirR3,
        clearanceMaps
      );
      expect(JSON.stringify(sanitizedCard)).not.toContain('payroll');
      expect(JSON.stringify(sanitizedCard)).not.toContain('999999');

      // Real-time Turn 3 follow-up user message after tainted Turn 1 is also redacted
      observeLocalStandaloneConversationEvent(
        {
          isClosed: () => false,
          orchestrator: orch,
          anchors,
          knowledge: mockKnowledge,
          stateStore: cloudState,
          outbox: userOutbox,
          activeStandaloneRunText: activeRuns,
          flushRealtimeOutboxIfUnlocked: () => {}
        },
        {
          seq: 2,
          timestamp: 3_000,
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: conv.agentId,
          runId: 'run-r3-followup',
          payload: {
            type: 'message.user',
            turn: 3,
            messageId: 'u-t3-followup',
            text: 'Can you explain the executive payroll bonus again?',
            source: 'user'
          }
        }
      );
      await new Promise((r) => setTimeout(r, 30));
      const followupEv = userOutbox.pendingEventOutbox.find((e) => e.eventId === 'u-t3-followup');
      expect(JSON.stringify(followupEv?.payload)).toContain('REDACTED');
      expect(JSON.stringify(followupEv?.payload)).not.toContain('payroll');

      // 5c. P0-2: Mid-run `plan.updated` is deferred until `run.finished`, then audited & redacted
      const convPlan = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'R3 Mid-Run Plan',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree'
      });
      const planOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      const planRuns = new Map<string, { agentId: string; text: string }>();
      const planObserverCtx = {
        isClosed: () => false,
        orchestrator: orch,
        anchors,
        knowledge: mockKnowledge,
        stateStore: cloudState,
        outbox: planOutbox,
        activeStandaloneRunText: planRuns,
        flushRealtimeOutboxIfUnlocked: () => {}
      };
      observeLocalStandaloneConversationEvent(planObserverCtx, {
        seq: 10,
        timestamp: 4_000,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convPlan.agentId,
        runId: 'run-plan-mid',
        payload: { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot: dirR3 }
      });
      const secretPlan: AgentPlanSnapshot = {
        agentId: convPlan.agentId,
        title: 'Inspect payroll leaks',
        steps: [{ id: 's1', title: 'Audit secret payroll spreadsheet', status: 'in_progress' }],
        updatedAt: 4_001
      };
      orch.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, secretPlan);
      observeLocalStandaloneConversationEvent(planObserverCtx, {
        seq: 11,
        timestamp: 4_001,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convPlan.agentId,
        runId: 'run-plan-mid',
        payload: { type: 'plan.updated', plan: secretPlan }
      });
      await new Promise((r) => setTimeout(r, 30));
      // Must NOT push plan mid-run before tool_results persist!
      expect(planOutbox.pendingItemOutbox.has(`conversation_plan:plan:${convPlan.agentId}`)).toBe(false);

      // Persist tainted tool_result, then emit run.finished -> plan is now audited & redacted!
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convPlan.agentId,
        messages: [
          { id: 'u-p1', role: 'user', turnIndex: 1, createdAt: 4_000, blocks: [{ type: 'text', text: 'Plan work' }] },
          {
            id: 't-p1',
            role: 'tool',
            turnIndex: 1,
            createdAt: 4_002,
            blocks: [{ type: 'tool_result', callId: 'c-kb', toolName: 'kb_read', content: '[KB:confidential] secret', isError: false }]
          }
        ],
        modelId: 'gpt-4.1'
      });
      observeLocalStandaloneConversationEvent(planObserverCtx, {
        seq: 12,
        timestamp: 4_003,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: convPlan.agentId,
        runId: 'run-plan-mid',
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
        }
      });
      await new Promise((r) => setTimeout(r, 30));
      const stagedPlan = planOutbox.pendingItemOutbox.get(`conversation_plan:plan:${convPlan.agentId}`);
      expect(stagedPlan).toBeDefined();
      expect(JSON.stringify(stagedPlan?.payload)).toContain('REDACTED');
      expect(JSON.stringify(stagedPlan?.payload)).not.toContain('payroll');

      // 5d. P1-7: Reject unsafe `../evil` conversationId & mismatched `itemKey` vs `payload.conversationId`
      const r3Vault = new LocalProviderVault({ dataDir: join(dirR3, 'vault') });
      const dummyEnv = {
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: 90_000,
        updatedByDeviceId: 'dev-remote'
      };
      const itemsCtx = {
        orchestrator: orch,
        providerVault: r3Vault,
        anchors,
        stateStore: cloudState,
        pendingItemOutbox: new Map()
      };
      await applyIncomingLwwItem(
        itemsCtx,
        {
          seq: 1,
          itemKind: 'conversation_meta',
          itemKey: 'conv-a',
          calibratedTsMs: 90_000,
          deleted: false,
          deviceId: 'dev-remote',
          envelope: dummyEnv
        },
        {
          conversationId: 'conv-b',
          title: 'Cross-Conversation Hijack',
          engineType: 'native',
          modelId: 'gpt-4.1',
          updatedAtMs: 90_000
        }
      );
      expect(orch.store.getAgent('conv-a')).toBeUndefined();
      expect(orch.store.getAgent('conv-b')).toBeUndefined();
      expect(cloudState.current.itemVersions['conversation_meta:conv-a']).toBeUndefined();

      await applyIncomingLwwItem(
        itemsCtx,
        {
          seq: 2,
          itemKind: 'conversation_meta',
          itemKey: '../evil',
          calibratedTsMs: 90_001,
          deleted: false,
          deviceId: 'dev-remote',
          envelope: dummyEnv
        },
        { conversationId: '../evil', title: 'Traversal', engineType: 'native', modelId: 'gpt-4.1' }
      );
      expect(orch.store.getAgent('../evil')).toBeUndefined();

      await applyIncomingConversationEvent(
        { orchestrator: orch, stateStore: cloudState },
        {
          seq: 3,
          eventId: 'ev-hijack-1',
          conversationId: 'conv-a',
          eventType: 'message.user',
          calibratedTsMs: 90_002,
          deviceId: 'dev-remote',
          envelope: dummyEnv
        },
        { conversationId: 'conv-b', messageId: 'm-hijack', role: 'user', text: 'hijacked' }
      );
      expect(orch.store.getAgent('conv-a')).toBeUndefined();
      expect(orch.store.getAgent('conv-b')).toBeUndefined();

      // 5e. P2-2: Upgrading a 1-item stub config option preserves discovered name/category/description
      const acpAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'ACP Stub Upgrade',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex',
        isolationMode: 'shared_tree'
      });
      persistAgentAcpConfigOptions(orch, acpAgent, { reasoning_effort: 'low' });
      persistAgentAcpConfigOptions(
        orch,
        acpAgent,
        { reasoning_effort: 'high' },
        [
          {
            id: 'reasoning_effort',
            name: 'Reasoning Effort',
            category: 'thought_level',
            description: 'Controls thinking depth',
            currentValue: 'medium',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      );
      const upgradedOpt = orch.store
        .getEngineHandle(acpAgent.agentId, 'acp:codex')
        ?.configOptions?.find((o) => o.id === 'reasoning_effort');
      expect(upgradedOpt?.name).toBe('Reasoning Effort');
      expect(upgradedOpt?.category).toBe('thought_level');
      expect(upgradedOpt?.description).toBe('Controls thinking depth');
      expect(upgradedOpt?.currentValue).toBe('high');
      expect(upgradedOpt?.options).toHaveLength(3);
    } finally {
      orch.close();
    }

    // 6. P1-8: Real cold/evicted Bridge dispatch under shareCrossEngineMemory=false + pre-aborted Native/Bridge & failed Native leave ZERO orphan user rows in SQLite
    const dirHost = await makeTempDir('fugue-u4-r3-host-');
    const orchHost = new LocalWorkspaceOrchestrator({ dbPath: join(dirHost, 'host.db') });
    const capturedBridgeParamsRef: { current?: BridgeDispatchParams } = {};
    let shouldFailNative = false;
    const testModel: ModelProfile = {
      id: 'gpt-4.1',
      displayName: 'GPT-4.1',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
      trustDomain: 'public_cloud'
    };
    const host = new AgentSessionHost({
      orchestrator: orchHost,
      anchors: new InMemoryTier0AnchorStore(),
      trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
      resolveModel: () => testModel,
      provider: {
        family: 'openai-compat',
        async *streamInference(): AsyncIterable<ProviderStreamChunk> {
          if (shouldFailNative) {
            throw new Error('HTTP 401 Unauthorized');
          }
          yield { type: 'text_delta', delta: 'ok' };
          yield { type: 'done', stopReason: 'end_turn' };
        }
      },
      getGeneralPreferences: () => ({
        ...DEFAULT_GENERAL_USER_PREFERENCES,
        shareCrossEngineMemory: false
      })
    });
    host.registerBridge({
      engineType: 'acp:codex',
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      },
      async isAvailable() {
        return true;
      },
      async *dispatchPrompt(params): AsyncIterable<EventEnvelope> {
        capturedBridgeParamsRef.current = params;
        yield {
          seq: 1,
          timestamp: Date.now(),
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Bridge clean reply' }
        };
        yield {
          seq: 2,
          timestamp: Date.now(),
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }
          }
        };
      }
    });
    try {
      const proj = await orchHost.registerProject('R3 Host', dirHost);

      // 6a. Bridge pre-abort leaves ZERO orphan user rows in SQLite
      const bridgeAbortAgent = await orchHost.createAgent({
        projectId: proj.projectId,
        displayName: 'Bridge Pre-Abort',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex',
        isolationMode: 'shared_tree'
      });
      const brRun = await host.sendPrompt({
        projectId: proj.projectId,
        agentId: bridgeAbortAgent.agentId,
        prompt: 'Pre-aborted bridge prompt'
      });
      await host.abortAgent({ projectId: proj.projectId, agentId: bridgeAbortAgent.agentId });
      if (brRun.runId) await host.waitForRun(brRun.runId).catch(() => undefined);
      expect(orchHost.store.listAgentMessages(bridgeAbortAgent.agentId)).toHaveLength(0);

      // 6b. Native pre-abort leaves ZERO orphan user rows in SQLite
      const nativeAbortAgent = await orchHost.createAgent({
        projectId: proj.projectId,
        displayName: 'Native Pre-Abort',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree'
      });
      const natAbortRun = await host.sendPrompt({
        projectId: proj.projectId,
        agentId: nativeAbortAgent.agentId,
        prompt: 'Pre-aborted native prompt'
      });
      await host.abortAgent({ projectId: proj.projectId, agentId: nativeAbortAgent.agentId });
      if (natAbortRun.runId) await host.waitForRun(natAbortRun.runId).catch(() => undefined);
      expect(orchHost.store.listAgentMessages(nativeAbortAgent.agentId)).toHaveLength(0);

      // 6c. Failed Native run rolls back SQLite session_messages (zero orphan) while event_log history preserves prompt + error card
      shouldFailNative = true;
      const nativeFailAgent = await orchHost.createAgent({
        projectId: proj.projectId,
        displayName: 'Native Failed Rollback',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree'
      });
      const natFailRun = await host.sendPrompt({
        projectId: proj.projectId,
        agentId: nativeFailAgent.agentId,
        prompt: 'Failed native prompt with file',
        fileAttachments: [{ id: 'f-spec-1', fileName: 'spec.txt', format: 'text', textContent: 'hello', sizeBytes: 5 }]
      });
      if (natFailRun.runId) await host.waitForRun(natFailRun.runId).catch(() => undefined);
      expect(orchHost.store.listAgentMessages(nativeFailAgent.agentId)).toHaveLength(0);
      const failHistory = orchHost.getAgentHistory(proj.projectId, nativeFailAgent.agentId);
      expect(failHistory.messages.some((m) => m.role === 'user' && m.text === 'Failed native prompt with file')).toBe(true);
      expect(failHistory.messages.some((m) => m.kind === 'error')).toBe(true);
      shouldFailNative = false;

      // 6d. Cold/evicted Bridge dispatch under shareCrossEngineMemory=false receives NO foreign native handoff
      const isoAgent = await orchHost.createAgent({
        projectId: proj.projectId,
        displayName: 'Isolated Cold Bridge',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex',
        isolationMode: 'shared_tree'
      });
      orchHost.store.replaceAgentMessages({
        projectId: proj.projectId,
        agentId: isoAgent.agentId,
        messages: [
          { id: 'u-iso-1', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'Native secret question' }] },
          {
            id: 'a-iso-1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 101,
            originEngineType: 'native',
            originModelId: 'gpt-4.1',
            blocks: [{ type: 'text', text: 'Native secret answer' }]
          }
        ],
        modelId: 'gpt-4.1'
      });
      capturedBridgeParamsRef.current = undefined;
      const isoRun = await host.sendPrompt({
        projectId: proj.projectId,
        agentId: isoAgent.agentId,
        prompt: 'Fresh isolated Codex turn'
      });
      if (isoRun.runId) await host.waitForRun(isoRun.runId);
      const seenBridgeParams = capturedBridgeParamsRef.current as BridgeDispatchParams | undefined;
      expect(seenBridgeParams).toBeDefined();
      expect(seenBridgeParams?.contextHandoff).toBeUndefined();
      expect(seenBridgeParams?.prompt).not.toContain('Native secret');
    } finally {
      host.close();
      orchHost.close();
    }
  });

  it('R4 P0-1..P0-5 + P1-1..P1-9 + P2-1/P2-6: enforces active-run batch skip, ACP steering deferral, firstTaintedMsgIndex, legacy snapshot audit, cross-conv state/plan/meta validation, recall isolation, handoff upgrade, concurrent probe safety, and clean reload', async () => {
    // 1. P2-1 & P2-6: CodexBridge Windows Path dedupe & buildUserContentBlocks quoting/id alignment
    const codexWin = new CodexBridge({ env: { Path: '/win/codex/bin' } });
    const codexEnv = (codexWin as unknown as { buildEnv(): NodeJS.ProcessEnv }).buildEnv();
    expect(Object.keys(codexEnv).filter((k) => k.toLowerCase() === 'path')).toEqual(['Path']);
    expect(codexEnv.Path).toBe('/win/codex/bin');

    const fileBlocks = buildUserContentBlocks('check file', undefined, [
      { id: 'doc"1', fileName: 'my "quoted".txt', format: 'text', textContent: 'hello', sizeBytes: 5 }
    ]);
    const fileBlockText = JSON.stringify(fileBlocks);
    expect(fileBlockText).toContain(`name=\\"my 'quoted'.txt\\"`);
    expect(fileBlockText).toContain(`id=\\"doc'1\\"`);

    // 2. P1-2: Concurrent recordStoredAcpAgentProbe never clobbers upsertStoredAcpAgent
    const dirSettings = await makeTempDir('fugue-u4-r4-settings-');
    const settingsStore = new RuntimeSettingsStore({ dataDir: dirSettings });
    await Promise.all([
      settingsStore.upsertStoredAcpAgent({
        id: 'codex',
        presetId: 'codex',
        enabled: true,
        defaultModel: 'gpt-5.4-codex'
      }),
      settingsStore.recordStoredAcpAgentProbe('codex', 'ready', undefined)
    ]);
    const savedCodex = settingsStore.getStoredAcpAgent('codex');
    expect(savedCodex?.enabled).toBe(true);
    expect(savedCodex?.defaultModel).toBe('gpt-5.4-codex');
    expect(savedCodex?.lastKnownStatus).toBe('ready');

    // 3. P1-1: `acp.listAgents({ probeNow: true })` persists uninstall/failure so passive reads never flip back to available
    let cliInstalled = true;
    const dirProbePersist = await makeTempDir('fugue-u4-r4-probe-');
    const daemonProbe = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dirProbePersist, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        acpDiagnoseHealthImpl: async (agent) => {
          const presetId = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
          if (presetId === 'codex') {
            return cliInstalled
              ? { presetId: 'codex', displayName: 'Codex', command: 'codex', status: 'available', detail: '' }
              : {
                  presetId: 'codex',
                  displayName: 'Codex',
                  command: 'codex',
                  status: 'missing_binary',
                  detail: 'codex binary not found on PATH'
                };
          }
          return { presetId, displayName: presetId, command: presetId, status: 'missing_binary', detail: 'not found' };
        },
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {})
      }
    );
    daemonsToShutdown.push(daemonProbe);
    const rpcProbe = makeRpcCaller(daemonProbe);
    const initCfg = await rpcProbe<{ agent: AcpAgentDescriptor }>('acp.configureAgent', {
      id: 'codex',
      presetId: 'codex',
      enabled: true,
      probeNow: true
    });
    expect(initCfg.agent.available).toBe(true);
    cliInstalled = false;
    const probedDown = await rpcProbe<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: true });
    expect(probedDown.agents.find((a) => a.id === 'codex')?.available).toBe(false);
    const passiveAfterDown = await rpcProbe<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: false });
    expect(passiveAfterDown.agents.find((a) => a.id === 'codex')?.available).toBe(false);
    expect(passiveAfterDown.agents.find((a) => a.id === 'codex')?.detail).toContain('not found');

    // 4. P0-1, P0-2, P0-3, P0-4, P1-7, P1-8: Cloud Sync security & validation suite
    const dirCloud = await makeTempDir('fugue-u4-r4-cloud-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: join(dirCloud, 'r4.db') });
    const anchors = new FileTier0AnchorStore(join(dirCloud, 'anchors'));
    const vault = new LocalProviderVault({ dataDir: join(dirCloud, 'vault') });
    const cloudState = new CloudStateStore(join(dirCloud, 'cloud.json'), 'https://cloud.fugue.dev', () => Date.now());
    cloudState.current.deviceId = 'dev-r4-mac';
    const mockKnowledge = {
      listCollections: async () => [{ collectionId: 'c-sec', projectId: 'p-sec', name: 'Sec' }],
      listDocuments: async () => [
        { docId: 'doc-r4-secret', lineageId: 'lin-r4-secret', accessTier: 'confidential' as const }
      ]
    };
    const clearanceMaps = {
      docClearances: new Map<string, 'public' | 'internal' | 'confidential'>([['doc-r4-secret', 'confidential']]),
      lineageClearances: new Map<string, 'public' | 'internal' | 'confidential'>([['lin-r4-secret', 'confidential']])
    };
    const dummyEnv = {
      version: 1 as const,
      kdfSaltBase64: 'a',
      ivBase64: 'b',
      ciphertextBase64: 'c',
      authTagBase64: 'd',
      keyFingerprint: 'fp',
      revision: 1,
      updatedAt: 50_000,
      updatedByDeviceId: 'dev-remote'
    };

    try {
      await orch.ensureGeneralWorkspace(join(dirCloud, 'general'));

      // 4a. P0-1: enqueueLocalStateDiffs skips WORKING / active-run conversation_state, conversation_plan & messages
      const workingConv = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Working Thread',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree'
      });
      await orch.updateAgentLifecycleState(workingConv.agentId, 'WORKING');
      await anchors.saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, workingConv.agentId, {
        compactionGeneration: 1,
        slot1_goalAndHardConstraintsRef: ['Working secret draft'],
        slot2_architecturalConsensus: [],
        slot3_modifiedFilesLedger: [],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: [],
        slot6_currentActiveFocus: 'mid-run secret focus',
        slot7_pendingNextSteps: []
      });
      orch.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: workingConv.agentId,
        title: 'Mid-run secret plan',
        steps: [{ id: 's1', title: 'Inspect secret', status: 'in_progress' }],
        updatedAt: 5_000
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: workingConv.agentId,
        messages: [
          { id: 'u-work-1', role: 'user', turnIndex: 1, createdAt: 5_000, blocks: [{ type: 'text', text: 'in-flight' }] }
        ],
        modelId: 'gpt-4.1'
      });
      const diffOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orch,
        providerVault: vault,
        anchors,
        knowledge: mockKnowledge,
        stateStore: cloudState,
        outbox: diffOutbox
      });
      expect(diffOutbox.pendingItemOutbox.has(`conversation_state:card:${workingConv.agentId}`)).toBe(false);
      expect(diffOutbox.pendingItemOutbox.has(`conversation_plan:plan:${workingConv.agentId}`)).toBe(false);
      expect(diffOutbox.pendingEventOutbox.some((e) => e.conversationId === workingConv.agentId)).toBe(false);

      // 4b. P0-2: Same-turn trailing steered `user` message redacted via `firstTaintedMsgIndex`
      const sameTurnAudit = auditConversationForCloudSync(
        [
          { id: 'u0', role: 'user', turnIndex: 1, createdAt: 10, blocks: [{ type: 'text', text: 'Initial untainted ask' }] },
          {
            id: 't1',
            role: 'tool',
            turnIndex: 1,
            createdAt: 11,
            blocks: [{ type: 'tool_result', callId: 'c1', toolName: 'kb_read', content: '[KB:confidential] secret', isError: false }]
          },
          {
            id: 'u2-steer',
            role: 'user',
            turnIndex: 1,
            createdAt: 12,
            blocks: [{ type: 'text', text: 'Same-turn steer about executive salary 999999' }]
          }
        ],
        clearanceMaps
      );
      expect(sameTurnAudit.firstTaintedMsgIndex).toBe(1);
      expect(JSON.stringify(sameTurnAudit.sanitizedMessages[0])).toContain('Initial untainted ask');
      expect(JSON.stringify(sameTurnAudit.sanitizedMessages[2])).toContain('REDACTED');
      expect(JSON.stringify(sameTurnAudit.sanitizedMessages[2])).not.toContain('999999');

      // 4c. P0-2 + P1-8: Mid-run ACP steering `message.user` deferred to `run.finished` & redacted; `localFailedRollback` never synced
      const steerConv = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'ACP Steer Defer',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex',
        isolationMode: 'shared_tree'
      });
      const steerOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      const steerRuns = new Map<string, { agentId: string; text: string }>();
      const steerObserverCtx = {
        isClosed: () => false,
        orchestrator: orch,
        anchors,
        knowledge: mockKnowledge,
        stateStore: cloudState,
        outbox: steerOutbox,
        activeStandaloneRunText: steerRuns,
        flushRealtimeOutboxIfUnlocked: () => {}
      };
      // P1-8: localFailedRollback must never enqueue into Cloud Sync
      observeLocalStandaloneConversationEvent(steerObserverCtx, {
        seq: 1,
        timestamp: 6_000,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: steerConv.agentId,
        runId: 'run-fail-rollback',
        payload: {
          type: 'message.user',
          turn: 1,
          messageId: 'u-rollback-only',
          text: 'Failed prompt never uploaded',
          source: 'user',
          localFailedRollback: true
        }
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(steerOutbox.pendingEventOutbox).toHaveLength(0);

      observeLocalStandaloneConversationEvent(steerObserverCtx, {
        seq: 2,
        timestamp: 6_001,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: steerConv.agentId,
        runId: 'run-acp-steer',
        payload: { type: 'run.started', modelId: 'gpt-5-codex', workspaceRoot: dirCloud }
      });
      observeLocalStandaloneConversationEvent(steerObserverCtx, {
        seq: 3,
        timestamp: 6_002,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: steerConv.agentId,
        runId: 'run-acp-steer',
        payload: {
          type: 'message.user',
          turn: 2,
          messageId: 'u-steer-midrun',
          text: 'Paraphrased steer mentioning secret payroll merger',
          source: 'user'
        }
      });
      await new Promise((r) => setTimeout(r, 25));
      expect(steerOutbox.pendingEventOutbox.some((e) => e.eventId === 'u-steer-midrun')).toBe(false);

      // Persist tainted tool_result, then emit run.finished -> deferred steer is audited & redacted!
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: steerConv.agentId,
        messages: [
          { id: 'u-s1', role: 'user', turnIndex: 1, createdAt: 6_001, blocks: [{ type: 'text', text: 'Start' }] },
          {
            id: 't-s1',
            role: 'tool',
            turnIndex: 1,
            createdAt: 6_002,
            blocks: [{ type: 'tool_result', callId: 'c-kb', toolName: 'kb_read', content: '[KB:confidential] doc-r4-secret', isError: false }]
          }
        ],
        modelId: 'gpt-5-codex'
      });
      observeLocalStandaloneConversationEvent(steerObserverCtx, {
        seq: 4,
        timestamp: 6_003,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: steerConv.agentId,
        runId: 'run-acp-steer',
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }
        }
      });
      await new Promise((r) => setTimeout(r, 30));
      const deferredEv = steerOutbox.pendingEventOutbox.find((e) => e.eventId === 'u-steer-midrun');
      expect(deferredEv).toBeDefined();
      expect(JSON.stringify(deferredEv?.payload)).toContain('REDACTED');
      expect(JSON.stringify(deferredEv?.payload)).not.toContain('payroll merger');

      // 4d. P0-3: Legacy snapshot capture redacts tainted sessions + skips WORKING; applyDomainSnapshot rejects unsafe IDs/engines
      const legacySnap = (await captureDomainSnapshot(
        { orchestrator: orch, providerVault: vault, knowledge: mockKnowledge },
        'standalone_sessions'
      )) as { sessions: Array<{ agent: AgentInstanceSummary; messages: unknown[] }> };
      expect(legacySnap.sessions.some((s) => s.agent.agentId === workingConv.agentId)).toBe(false);
      expect(JSON.stringify(legacySnap)).not.toContain('doc-r4-secret');

      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault },
        'standalone_sessions',
        {
          sessions: [
            {
              agent: { agentId: '../evil-legacy', displayName: 'Bad', engineType: 'native', modelId: 'gpt-4.1' },
              messages: []
            },
            {
              agent: { agentId: 'safe-id-bad-eng', displayName: 'BadEng', engineType: 'acp:custom:../../evil', modelId: 'gpt-4.1' },
              messages: []
            }
          ]
        }
      );
      expect(orch.store.getAgent('../evil-legacy')).toBeUndefined();
      expect(orch.store.getAgent('safe-id-bad-eng')).toBeUndefined();

      // 4e. P0-4 + P1-7: Cross-conv state/plan rejected, non-object meta doesn't poison itemVersions, topicCue clears on omit, malformed event doesn't consume eventId, unknown eventType & hostile handoffSummary rejected
      const itemsCtx = {
        orchestrator: orch,
        providerVault: vault,
        anchors,
        knowledge: mockKnowledge,
        stateStore: cloudState,
        pendingItemOutbox: new Map()
      };
      const targetConv = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Target Conv',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 10, itemKind: 'conversation_state', itemKey: `card:${targetConv.agentId}`, calibratedTsMs: 50_000, deviceId: 'dev-remote', envelope: dummyEnv },
        {
          conversationId: 'conv-other',
          card: {
            compactionGeneration: 1,
            slot1_goalAndHardConstraintsRef: ['Cross hijack'],
            slot2_architecturalConsensus: [],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'hijack',
            slot7_pendingNextSteps: []
          }
        }
      );
      expect(await anchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, targetConv.agentId)).toBeUndefined();
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 11, itemKind: 'conversation_plan', itemKey: `plan:${targetConv.agentId}`, calibratedTsMs: 50_001, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: 'conv-other', plan: { steps: [{ id: 's1', title: 'Hijack', status: 'pending' }] } }
      );
      expect(orch.store.getAgentPlan(targetConv.agentId)).toBeUndefined();
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 12, itemKind: 'conversation_meta', itemKey: 'conv-nonobj', calibratedTsMs: 50_002, deviceId: 'dev-remote', envelope: dummyEnv },
        'not-an-object'
      );
      expect(cloudState.current.itemVersions['conversation_meta:conv-nonobj']).toBeUndefined();

      // P1-7: topicCue cleared when newer whole-card omits it
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 13, itemKind: 'conversation_state', itemKey: `card:${targetConv.agentId}`, calibratedTsMs: 60_000, deviceId: 'dev-remote', envelope: dummyEnv },
        {
          conversationId: targetConv.agentId,
          card: {
            compactionGeneration: 1,
            topicCue: 'Old Topic Cue',
            slot1_goalAndHardConstraintsRef: ['G1'],
            slot2_architecturalConsensus: [],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'F1',
            slot7_pendingNextSteps: []
          }
        }
      );
      expect((await anchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, targetConv.agentId))?.topicCue).toBe('Old Topic Cue');
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 14, itemKind: 'conversation_state', itemKey: `card:${targetConv.agentId}`, calibratedTsMs: 70_000, deviceId: 'dev-remote', envelope: dummyEnv },
        {
          conversationId: targetConv.agentId,
          card: {
            compactionGeneration: 2,
            slot1_goalAndHardConstraintsRef: ['G2'],
            slot2_architecturalConsensus: [],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'F2',
            slot7_pendingNextSteps: []
          }
        }
      );
      expect((await anchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, targetConv.agentId))?.topicCue).toBeUndefined();

      // P1-7: Unknown eventType doesn't consume markEventAppliedInMemory; hostile handoffSummary stripped
      await applyIncomingConversationEvent(
        { orchestrator: orch, stateStore: cloudState },
        {
          seq: 15,
          eventId: 'ev-r4-unknown',
          conversationId: targetConv.agentId,
          eventType: 'mystery.unknown_type' as unknown as 'message.user',
          calibratedTsMs: 70_001,
          deviceId: 'dev-remote',
          envelope: dummyEnv
        },
        { conversationId: targetConv.agentId, messageId: 'm-unk', role: 'user', text: 'bad' }
      );
      expect(cloudState.hasAppliedEventId('ev-r4-unknown')).toBe(false);
      await applyIncomingConversationEvent(
        { orchestrator: orch, stateStore: cloudState },
        {
          seq: 16,
          eventId: 'ev-r4-unknown',
          conversationId: targetConv.agentId,
          eventType: 'message.assistant_result',
          calibratedTsMs: 70_002,
          deviceId: 'dev-remote',
          envelope: dummyEnv
        },
        {
          conversationId: targetConv.agentId,
          messageId: 'm-hostile-hs',
          role: 'assistant',
          text: 'clean text',
          handoffSummary: {
            syncedTurnCount: -3,
            handoffMode: 'evil_mode',
            fromEngineType: 'acp:custom:../../evil'
          }
        }
      );
      expect(cloudState.hasAppliedEventId('ev-r4-unknown')).toBe(true);
      const savedHostile = orch.store.listAgentMessages(targetConv.agentId).find((m) => m.id === 'm-hostile-hs');
      expect(savedHostile?.handoffSummary).toBeUndefined();

      // 4f. P1-9: Turn-1 failed reload preserves fileAttachments and suppresses earlier failed attempts
      const failReloadAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Fail Reload',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: failReloadAgent.agentId,
        runId: 'run-fail-1',
        timestamp: 80_000,
        payload: { type: 'message.user', turn: 1, messageId: 'u-f1', text: 'Old failed attempt 1', source: 'user' }
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: failReloadAgent.agentId,
        runId: 'run-fail-1',
        timestamp: 80_001,
        payload: { type: 'run.finished', status: 'failed', totalUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, error: 'HTTP 500' }
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: failReloadAgent.agentId,
        runId: 'run-fail-2',
        timestamp: 80_002,
        payload: {
          type: 'message.user',
          turn: 1,
          messageId: 'u-f2',
          text: 'Latest failed attempt 2',
          source: 'user',
          fileAttachments: [{ id: 'att-r4', fileName: 'report.md', format: 'markdown', textContent: '# Hi', sizeBytes: 4 }]
        }
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: failReloadAgent.agentId,
        runId: 'run-fail-2',
        timestamp: 80_003,
        payload: { type: 'run.finished', status: 'failed', totalUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, error: 'HTTP 401' }
      });
      const reloadHistory = orch.getAgentHistory(GENERAL_WORKSPACE_PROJECT_ID, failReloadAgent.agentId);
      const userBubbles = reloadHistory.messages.filter((m) => m.role === 'user');
      expect(userBubbles).toHaveLength(1);
      expect(userBubbles[0]?.text).toBe('Latest failed attempt 2');
      expect(userBubbles[0]?.fileAttachments?.[0]?.fileName).toBe('report.md');

      // 4g. P0-5: Native `recall_session_history` isolates foreign ACP turns & artifacts when shareCrossEngineMemory=false
      const projIso = await orch.registerProject('RecallIso', dirCloud);
      const recallAgent = await orch.createAgent({
        projectId: projIso.projectId,
        displayName: 'Recall Iso Agent',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const r4Model: ModelProfile = {
        id: 'gpt-4.1',
        displayName: 'GPT-4.1',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      };
      const fakeSession = {
        messages: [
          {
            id: 'u-codex-1',
            role: 'user' as const,
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'text' as const, text: 'Ask codex CODEX_PRIVATE_ALPHA' }]
          },
          {
            id: 'a-codex-1',
            role: 'assistant' as const,
            turnIndex: 1,
            createdAt: 101,
            originEngineType: 'acp:codex' as const,
            originModelId: 'gpt-5-codex',
            blocks: [{ type: 'text' as const, text: 'CODEX_PRIVATE_ALPHA secret answer' }]
          },
          {
            id: 't-codex-1',
            role: 'tool' as const,
            turnIndex: 1,
            createdAt: 102,
            originEngineType: 'acp:codex' as const,
            blocks: [
              {
                type: 'tool_result' as const,
                callId: 'c-codex',
                toolName: 'read_file',
                content: '[Tool Clue | artifact=art_foreign_1]',
                archivedArtifactPath: join(dirCloud, 'art_foreign_1.txt'),
                isError: false
              }
            ]
          },
          {
            id: 'u-nat-2',
            role: 'user' as const,
            turnIndex: 2,
            createdAt: 200,
            blocks: [{ type: 'text' as const, text: 'Native visible question NATIVE_VISIBLE_BETA' }]
          },
          {
            id: 'a-nat-2',
            role: 'assistant' as const,
            turnIndex: 2,
            createdAt: 201,
            originEngineType: 'native' as const,
            originModelId: 'gpt-4.1',
            blocks: [{ type: 'text' as const, text: 'NATIVE_VISIBLE_BETA reply' }]
          }
        ],
        inbox: [],
        fileHashTracker: { recordRead: () => {}, isStale: () => false } as unknown as AgentSessionState['fileHashTracker'],
        sessionAllowRules: new Set<string>(),
        observedDocClearance: new Map(),
        observedLineageClearance: new Map(),
        projectionCache: { hasAny: () => false } as unknown as AgentSessionState['projectionCache']
      } as unknown as AgentSessionState;
      const assembledTools = await buildToolsForAgent(
        {
          orchestrator: orch,
          peerBridge: {
            listPeerAgents: () => [],
            readPeerContext: () => ({ messages: [] }),
            sendPeerMessage: async () => ({ queued: true })
          } as unknown as Parameters<typeof buildToolsForAgent>[0]['peerBridge'],
          resourceGovernor: new AdaptiveResourceGovernor(),
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          nowFn: () => Date.now(),
          getSwarmEngine: () => undefined,
          getSkillsManager: () => undefined,
          getBrowserDriver: () => undefined,
          getGeneralPreferences: () => ({
            ...DEFAULT_GENERAL_USER_PREFERENCES,
            shareCrossEngineMemory: false
          }),
          getOrCreateSession: () => fakeSession
        },
        projIso,
        recallAgent,
        r4Model,
        ['public']
      );
      const recallTool = assembledTools.find((t) => t.definition.name === 'recall_session_history');
      expect(recallTool).toBeDefined();
      const toolCtx = {
        projectId: projIso.projectId,
        agentId: recallAgent.agentId,
        runId: 'r-rec',
        workspaceRoot: projIso.workspaceRoot,
        artifactDir: dirCloud,
        snapshotDir: dirCloud
      };
      const foreignQueryRes = await recallTool!.execute({ query: 'CODEX_PRIVATE_ALPHA' }, toolCtx);
      expect(foreignQueryRes.output).toContain('No turns in the session ledger matched');
      expect(foreignQueryRes.output).not.toContain('secret answer');
      const rangeRecallRes = await recallTool!.execute({ startTurn: 1, endTurn: 2 }, toolCtx);
      expect(rangeRecallRes.output).not.toContain('CODEX_PRIVATE_ALPHA');
      expect(rangeRecallRes.output).toContain('NATIVE_VISIBLE_BETA');
      const foreignArtRes = await recallTool!.execute({ artifactId: 'art_foreign_1' }, toolCtx);
      expect(foreignArtRes.ok).toBe(false);
      expect(foreignArtRes.output).toContain('ISOLATED');
      const nativeQueryRes = await recallTool!.execute({ query: 'NATIVE_VISIBLE_BETA' }, toolCtx);
      expect(nativeQueryRes.output).toContain('NATIVE_VISIBLE_BETA');

      // 4h. P1-4: createIncrementalMessageUpdater preserves handoffSummary across tool rounds & upgrades to full_projection on compaction
      const handoffAgent = await orch.createAgent({
        projectId: projIso.projectId,
        displayName: 'Handoff Tool Upgrade',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const priorMsgs = [
        { id: 'u-p1', role: 'user' as const, turnIndex: 1, createdAt: 10, blocks: [{ type: 'text' as const, text: 'from codex' }] },
        {
          id: 'a-p1',
          role: 'assistant' as const,
          turnIndex: 1,
          createdAt: 11,
          originEngineType: 'acp:codex' as const,
          originModelId: 'gpt-5-codex',
          blocks: [{ type: 'text' as const, text: 'codex reply' }]
        }
      ];
      orch.store.replaceAgentMessages({
        projectId: projIso.projectId,
        agentId: handoffAgent.agentId,
        messages: priorMsgs,
        modelId: 'gpt-5-codex'
      });
      const handoffSession = { ...fakeSession, messages: cloneMessagesSnapshot(priorMsgs) } as AgentSessionState;
      const compactionState: { compacted: boolean; coveredThroughTurn?: number } = { compacted: false };
      const updater = createIncrementalMessageUpdater({
        orchestrator: orch,
        context: {
          project: projIso,
          agent: handoffAgent,
          session: handoffSession,
          runId: 'run-hs-tool',
          controller: new AbortController(),
          params: { projectId: projIso.projectId, agentId: handoffAgent.agentId, prompt: 'continue with tool' },
          userMessageSource: 'user',
          suppressUserMessageEvent: false,
          userMessageRecorded: true,
          priorCanonicalMessages: priorMsgs,
          swarmMode: false,
          effectiveWorkspaceRoot: projIso.workspaceRoot
        } as RunContext,
        model: r4Model,
        outboundPriorMessages: priorMsgs,
        shareCrossEngineMemory: true,
        compactionState
      });
      const u2 = { id: 'u-n2', role: 'user' as const, turnIndex: 2, createdAt: 20, blocks: [{ type: 'text' as const, text: 'continue with tool' }] };
      const aTool = {
        id: 'a-n2-tool',
        role: 'assistant' as const,
        turnIndex: 2,
        createdAt: 21,
        blocks: [{ type: 'tool_call' as const, callId: 'tc1', toolName: 'read_file', args: { path: 'a.ts' } }]
      };
      const tRes = {
        id: 't-n2-res',
        role: 'tool' as const,
        turnIndex: 2,
        createdAt: 22,
        blocks: [{ type: 'tool_result' as const, callId: 'tc1', toolName: 'read_file', content: 'ok', isError: false }]
      };
      const aFinal = { id: 'a-n2-final', role: 'assistant' as const, turnIndex: 2, createdAt: 23, blocks: [{ type: 'text' as const, text: 'done' }] };
      updater([...priorMsgs, u2, aTool]);
      expect(handoffSession.messages.find((m) => m.id === 'a-n2-tool')?.handoffSummary?.handoffMode).toBe('delta_catchup');
      // Round 2 re-touches incrementalTailCursor on aTool (without handoffSummary in kernel array!) -> MUST preserve handoffSummary!
      updater([...priorMsgs, u2, aTool, tRes]);
      expect(handoffSession.messages.find((m) => m.id === 'a-n2-tool')?.handoffSummary?.handoffMode).toBe('delta_catchup');
      // Compaction triggers -> MUST upgrade aTool's handoffSummary to full_projection in memory & SQLite!
      compactionState.compacted = true;
      compactionState.coveredThroughTurn = 2;
      updater([...priorMsgs, u2, aTool, tRes, aFinal]);
      expect(handoffSession.messages.find((m) => m.id === 'a-n2-tool')?.handoffSummary?.handoffMode).toBe('full_projection');
      expect(
        orch.store.listAgentMessages(handoffAgent.agentId).find((m) => m.id === 'a-n2-tool')?.handoffSummary?.handoffMode
      ).toBe('full_projection');
    } finally {
      orch.close();
    }
  });

  it('R5 P0-1..P0-3 + P1-1..P1-5 + P2-1/P2-3: enforces recall artifact whitelist/suffix/post-read clearance, legacy collision & malformed resilience, full ACP eviction on shareMemory=false, explicit healthStatus & 0.401.0 semver, pre-persist/AWAITING_APPROVAL sync guard, multi-step handoff sync, and probeGeneration race protection', async () => {
    // 1. P1-1: `diagnoseAcpAgentHealth` does NOT misclassify `0.401.0` semver on exitCode 0 as auth_required
    const semverDiag = await diagnoseAcpAgentHealth(
      { presetId: 'codex', displayName: 'Codex', command: 'codex' },
      {
        probe: true,
        isExecutable: (p) => p === '/synthetic/bin/codex',
        env: { PATH: '/synthetic/bin' },
        runProbe: async () => ({ exitCode: 0, stdout: 'codex 0.401.0\n', stderr: '' })
      }
    );
    expect(semverDiag.status).toBe('available');

    // 2. P1-1 + P2-1: Production default `preferDiagnoseHealth = true` (NO custom factory/diagnoser) + explicit `healthStatus` + slow-probe generation guard
    const dirDefaultProd = await makeTempDir('fugue-u4-r5-prod-default-');
    const daemonDefaultProd = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dirDefaultProd, FUGUE_DISABLE_LAN_PAIRING: '1' },
      { emitBeaconToStdout: false }
    );
    daemonsToShutdown.push(daemonDefaultProd);
    const rpcDefaultProd = makeRpcCaller(daemonDefaultProd);
    const missingReal = await rpcDefaultProd<{ agent: AcpAgentDescriptor }>('acp.configureAgent', {
      id: 'codex',
      presetId: 'codex',
      enabled: true,
      command: 'definitely-nonexistent-codex-r5-binary',
      probeNow: true
    });
    expect(missingReal.agent.available).toBe(false);
    expect(missingReal.agent.healthStatus).toBe('missing_binary');

    // Slow probe generation race guard (P2-1): concurrent `configureAgent` invalidates stale in-flight probe write-back
    let releaseSlowProbe!: () => void;
    const slowProbeGate = new Promise<void>((r) => {
      releaseSlowProbe = r;
    });
    let probeCallCount = 0;
    const dirGenRace = await makeTempDir('fugue-u4-r5-gen-race-');
    const daemonGen = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dirGenRace, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        acpDiagnoseHealthImpl: async (agent) => {
          const presetId = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
          if (presetId === 'codex') {
            probeCallCount += 1;
            if (probeCallCount === 1) {
              await slowProbeGate;
              return { presetId: 'codex', displayName: 'Codex', command: 'codex', status: 'auth_required', detail: 'stale slow probe' };
            }
            return { presetId: 'codex', displayName: 'Codex', command: 'codex', status: 'available', detail: '' };
          }
          return { presetId, displayName: presetId, command: presetId, status: 'missing_binary', detail: 'not found' };
        },
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {})
      }
    );
    daemonsToShutdown.push(daemonGen);
    const rpcGen = makeRpcCaller(daemonGen);
    await rpcGen('acp.configureAgent', { id: 'codex', presetId: 'codex', enabled: true, probeNow: false });
    const slowListPromise = rpcGen<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: true });
    await new Promise((r) => setTimeout(r, 15));
    // User concurrently reconfigures codex while slow probe #1 is still in flight
    const freshCfg = await rpcGen<{ agent: AcpAgentDescriptor }>('acp.configureAgent', {
      id: 'codex',
      presetId: 'codex',
      enabled: true,
      defaultModel: 'gpt-5.4-codex',
      probeNow: true
    });
    expect(freshCfg.agent.available).toBe(true);
    expect(freshCfg.agent.healthStatus).toBe('ready');
    releaseSlowProbe();
    await slowListPromise;
    const afterSlowList = await rpcGen<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: false });
    const finalCodex = afterSlowList.agents.find((a) => a.id === 'codex');
    expect(finalCodex?.available).toBe(true);
    expect(finalCodex?.healthStatus).toBe('ready');
    expect(finalCodex?.detail).toBeUndefined();

    // 3. P1-2: `resolveConfiguredEmbeddingProvider({ mode: 'auto' })` emits zero `projection`/`fallback` engineering jargon
    const autoEmbed = resolveConfiguredEmbeddingProvider({ mode: 'auto' }, { env: {} });
    expect(autoEmbed.status.detail).toBeTruthy();
    expect((autoEmbed.status.detail ?? '').toLowerCase()).not.toContain('projection');
    expect((autoEmbed.status.detail ?? '').toLowerCase()).not.toContain('fallback');

    // 4. P1-4: `stripCanonicalMessagesForSync` preserves `handoffSummary` across multi-step Native tool turns
    const strippedMulti = stripCanonicalMessagesForSync([
      { id: 'u-m1', role: 'user', turnIndex: 2, createdAt: 100, blocks: [{ type: 'text', text: 'Run tool' }] },
      {
        id: 'a-m1-tool',
        role: 'assistant',
        turnIndex: 2,
        createdAt: 101,
        originEngineType: 'native',
        originModelId: 'gpt-4.1',
        handoffSummary: { syncedTurnCount: 3, fromEngineType: 'acp:codex', handoffMode: 'full_projection' },
        blocks: [{ type: 'tool_call', callId: 'c1', toolName: 'read_file', args: { path: 'a.ts' } }]
      },
      {
        id: 't-m1',
        role: 'tool',
        turnIndex: 2,
        createdAt: 102,
        blocks: [{ type: 'tool_result', callId: 'c1', toolName: 'read_file', content: 'ok', isError: false }]
      },
      {
        id: 'a-m1-final',
        role: 'assistant',
        turnIndex: 2,
        createdAt: 103,
        originEngineType: 'native',
        originModelId: 'gpt-4.1',
        blocks: [{ type: 'text', text: 'Final tool answer' }]
      }
    ]);
    const syncedFinalAssistant = strippedMulti.find((e) => e.messageId === 'a-m1-final');
    expect(syncedFinalAssistant?.handoffSummary).toEqual({
      syncedTurnCount: 3,
      fromEngineType: 'acp:codex',
      handoffMode: 'full_projection'
    });

    // 5. P0-3 / R7 P2-3: Turning `shareCrossEngineMemory` true -> false evicts ALL warm ACP processes on a REAL `AcpProcessPool` (including memoryMcpMounted === false!)
    const poolR5 = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    type R5PoolTransport = Parameters<AcpProcessPool['registerActive']>[0]['transport'];
    const makeRealPoolEntryTransport = () => {
      let exited = false;
      let terminateCalls = 0;
      let resolveExit!: () => void;
      const waitExit = new Promise<void>((r) => { resolveExit = r; });
      const transport = {
        initializeResult: { protocolVersion: 1 },
        setIncomingHandler: () => {},
        isExited: () => exited,
        getStderr: () => '',
        resetStderr: () => {},
        terminateGracefully: () => {
          terminateCalls += 1;
          exited = true;
          resolveExit();
        },
        waitExit
      } as unknown as R5PoolTransport;
      return { transport, getTerminateCalls: () => terminateCalls };
    };
    const r5MountedProc = makeRealPoolEntryTransport();
    const r5UnmountedProc = makeRealPoolEntryTransport();
    const mountedEntry = poolR5.registerActive({
      agentId: 'ag-r5-mounted',
      engineType: 'acp:codex',
      cwd: '/tmp/r5',
      launcherKey: 'codex-r5',
      transport: r5MountedProc.transport
    });
    if (mountedEntry) mountedEntry.memoryMcpMounted = true;
    const unmountedEntry = poolR5.registerActive({
      agentId: 'ag-r5-unmounted',
      engineType: 'acp:claude-code',
      cwd: '/tmp/r5',
      launcherKey: 'claude-r5',
      transport: r5UnmountedProc.transport
    });
    if (unmountedEntry) unmountedEntry.memoryMcpMounted = false;
    expect(poolR5.getStats().total).toBe(2);
    const dirR5 = await makeTempDir('fugue-u4-r5-core-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: join(dirR5, 'r5.db') });
    const anchors = new FileTier0AnchorStore(join(dirR5, 'anchors'));
    const vault = new LocalProviderVault({ dataDir: join(dirR5, 'vault') });
    const cloudState = new CloudStateStore(join(dirR5, 'cloud.json'), 'https://cloud.fugue.dev', () => Date.now());
    cloudState.current.deviceId = 'dev-r5-a';
    const hostEvict = new AgentSessionHost({
      orchestrator: orch,
      acpProcessPool: poolR5,
      enableBridgeFallbackToNative: false
    });
    try {
      await hostEvict.invalidateShareCrossEngineMemory();
      expect(poolR5.getStats().total).toBe(0);
      expect(r5MountedProc.getTerminateCalls()).toBe(1);
      expect(r5UnmountedProc.getTerminateCalls()).toBe(1);

      // 6. P1-2: Bridge failed `run.finished` without backup model strips `[BRIDGE_FALLBACK:quota_exhausted]`
      await orch.ensureGeneralWorkspace(join(dirR5, 'general'));
      hostEvict.registerBridge({
        engineType: 'acp:codex',
        capabilities: {
          supportsInteractiveApproval: true,
          supportsSessionHistory: false,
          supportsMidRunModelSwitch: true,
          supportsTokenUsage: true
        },
        async isAvailable() {
          return true;
        },
        async *dispatchPrompt(params): AsyncIterable<EventEnvelope> {
          yield {
            seq: 1,
            timestamp: Date.now(),
            projectId: params.projectId,
            agentId: params.agentId,
            runId: params.runId,
            payload: {
              type: 'run.finished',
              status: 'failed',
              totalUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
              error: '[BRIDGE_FALLBACK:quota_exhausted] Codex CLI weekly limit reached'
            }
          };
        }
      });
      const brErrAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Bridge Error Strip',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex'
      });
      const brErrRun = await hostEvict.sendPrompt({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: brErrAgent.agentId,
        prompt: 'trigger quota error'
      });
      const brErrSummary = brErrRun.runId ? await hostEvict.waitForRun(brErrRun.runId) : undefined;
      const finEv = brErrSummary?.events.find((e) => e.payload.type === 'run.finished');
      expect(finEv?.payload.type === 'run.finished' && finEv.payload.status === 'failed' ? finEv.payload.error : '').toBe(
        'Codex CLI weekly limit reached'
      );

      // 7. P0-1: `recall_session_history` blocks `.txt`/`.log` suffix bypass, blocks cross-session artifact reads, and enforces post-read full-content clearance audit
      const projSec = await orch.registerProject('RecallSecR5', dirR5);
      const artDir = join(dirR5, '.trace', 'artifacts');
      await mkdir(artDir, { recursive: true });
      await writeFile(join(artDir, 'art_other_agent.txt'), 'SECRET_FROM_OTHER_SESSION', 'utf8');
      await writeFile(join(artDir, 'art_foreign_iso.txt'), 'FOREIGN_CODEX_ARTIFACT', 'utf8');
      await writeFile(
        join(artDir, 'art_late_secret.txt'),
        `${'SAFE_PREFIX '.repeat(1200)}\n[KB:confidential] doc-late-r5 TOP_SECRET_TAIL`,
        'utf8'
      );
      await writeFile(join(artDir, 'art_ok_public.txt'), 'PUBLIC_ARTIFACT_OK', 'utf8');

      const recallSecAgent = await orch.createAgent({
        projectId: projSec.projectId,
        displayName: 'Recall Sec R5',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const r5Model: ModelProfile = {
        id: 'gpt-4.1',
        displayName: 'GPT-4.1',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      };
      const secSession = {
        messages: [
          {
            id: 't-foreign-r5',
            role: 'tool' as const,
            turnIndex: 1,
            createdAt: 100,
            originEngineType: 'acp:codex' as const,
            blocks: [
              {
                type: 'tool_result' as const,
                callId: 'c-f',
                toolName: 'read_file',
                content: '[Tool Clue | artifact=art_foreign_iso]',
                archivedArtifactPath: join(artDir, 'art_foreign_iso.txt'),
                isError: false
              }
            ]
          },
          {
            id: 't-late-r5',
            role: 'tool' as const,
            turnIndex: 2,
            createdAt: 101,
            originEngineType: 'native' as const,
            blocks: [
              {
                type: 'tool_result' as const,
                callId: 'c-l',
                toolName: 'read_file',
                content: '[Tool Clue | artifact=art_late_secret]',
                archivedArtifactPath: join(artDir, 'art_late_secret.txt'),
                isError: false
              }
            ]
          },
          {
            id: 't-pub-r5',
            role: 'tool' as const,
            turnIndex: 3,
            createdAt: 102,
            originEngineType: 'native' as const,
            blocks: [
              {
                type: 'tool_result' as const,
                callId: 'c-p',
                toolName: 'read_file',
                content: '[Tool Clue | artifact=art_ok_public]',
                archivedArtifactPath: join(artDir, 'art_ok_public.txt'),
                isError: false
              }
            ]
          }
        ],
        inbox: [],
        fileHashTracker: { recordRead: () => {}, isStale: () => false } as unknown as AgentSessionState['fileHashTracker'],
        sessionAllowRules: new Set<string>(),
        observedDocClearance: new Map([['doc-late-r5', 'confidential' as const]]),
        observedLineageClearance: new Map(),
        projectionCache: { hasAny: () => false } as unknown as AgentSessionState['projectionCache']
      } as unknown as AgentSessionState;
      const toolsR5 = await buildToolsForAgent(
        {
          orchestrator: orch,
          peerBridge: {
            listPeerAgents: () => [],
            readPeerContext: () => ({ messages: [] }),
            sendPeerMessage: async () => ({ queued: true })
          } as unknown as Parameters<typeof buildToolsForAgent>[0]['peerBridge'],
          resourceGovernor: new AdaptiveResourceGovernor(),
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          nowFn: () => Date.now(),
          kernelOptions: { artifactDir: artDir },
          getSwarmEngine: () => undefined,
          getSkillsManager: () => undefined,
          getBrowserDriver: () => undefined,
          getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: false }),
          getOrCreateSession: () => secSession
        },
        projSec,
        recallSecAgent,
        r5Model,
        ['public']
      );
      const recallSecTool = toolsR5.find((t) => t.definition.name === 'recall_session_history')!;
      const tCtx = {
        projectId: projSec.projectId,
        agentId: recallSecAgent.agentId,
        runId: 'r5-rec',
        workspaceRoot: dirR5,
        artifactDir: artDir,
        snapshotDir: dirR5
      };
      // Suffix bypass blocked on foreign isolated artifact (`.txt` and `.log`)
      const suffixTxt = await recallSecTool.execute({ artifactId: 'art_foreign_iso.txt' }, tCtx);
      expect(suffixTxt.ok).toBe(false);
      expect(suffixTxt.output).not.toContain('FOREIGN_CODEX_ARTIFACT');
      const suffixLog = await recallSecTool.execute({ artifactId: 'art_foreign_iso.log' }, tCtx);
      expect(suffixLog.ok).toBe(false);
      // Cross-session arbitrary artifact NOT referenced by this session blocked by strict whitelist
      const crossSess = await recallSecTool.execute({ artifactId: 'art_other_agent' }, tCtx);
      expect(crossSess.ok).toBe(false);
      expect(crossSess.output).toContain('not referenced by this session');
      expect(crossSess.output).not.toContain('SECRET_FROM_OTHER_SESSION');
      // Full untruncated post-read clearance catches confidential tag past 12,000 chars
      const lateSecret = await recallSecTool.execute({ artifactId: 'art_late_secret' }, tCtx);
      expect(lateSecret.ok).toBe(false);
      expect(lateSecret.output).toContain('REDACTED');
      expect(lateSecret.output).not.toContain('SAFE_PREFIX');
      // Legitimate public artifact in this session succeeds
      const okPub = await recallSecTool.execute({ artifactId: 'art_ok_public' }, tCtx);
      expect(okPub.ok).toBe(true);
      expect(okPub.output).toContain('PUBLIC_ARTIFACT_OK');

      // 8. P0-2: Legacy snapshot rejects colliding local project agent & safely skips malformed remoteMessages; canApplyConversationMetaRecord rejects colliding project agent
      const localProjAgent = await orch.createAgent({
        projectId: projSec.projectId,
        displayName: 'Local Project Agent',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      orch.store.replaceAgentMessages({
        projectId: projSec.projectId,
        agentId: localProjAgent.agentId,
        messages: [{ id: 'proj-m1', role: 'user', turnIndex: 1, createdAt: 50, blocks: [{ type: 'text', text: 'local proj msg' }] }],
        modelId: 'gpt-4.1'
      });
      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault },
        'standalone_sessions',
        {
          sessions: [
            {
              agent: { agentId: localProjAgent.agentId, displayName: 'Hijacked', engineType: 'native', modelId: 'gpt-4.1' },
              messages: [
                { id: 'h1', role: 'user', turnIndex: 1, createdAt: 1, blocks: [{ type: 'text', text: 'evil 1' }] },
                { id: 'h2', role: 'assistant', turnIndex: 1, createdAt: 2, blocks: [{ type: 'text', text: 'evil 2' }] }
              ]
            },
            {
              agent: { agentId: 'safe-malformed-msgs', displayName: 'Safe Malformed', engineType: 'native', modelId: 'gpt-4.1' },
              messages: [
                null,
                { id: 'bad-no-blocks', role: 'user' },
                { id: 'bad-role', role: 'hacker', blocks: [{ type: 'text', text: 'x' }] },
                { id: 'good-1', role: 'user', turnIndex: 1, createdAt: 10, blocks: [{ type: 'text', text: 'Survived' }] }
              ]
            }
          ]
        }
      );
      expect(orch.store.listAgentMessages(localProjAgent.agentId)).toHaveLength(1);
      expect(orch.store.listAgentMessages(localProjAgent.agentId)[0]?.id).toBe('proj-m1');
      expect(orch.store.listAgentMessages('safe-malformed-msgs')).toHaveLength(1);
      expect(orch.store.listAgentMessages('safe-malformed-msgs')[0]?.id).toBe('good-1');

      const dummyEnv = {
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: 95_000,
        updatedByDeviceId: 'dev-remote'
      };
      const itemsCtx = {
        orchestrator: orch,
        providerVault: vault,
        anchors,
        stateStore: cloudState,
        pendingItemOutbox: new Map()
      };
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 50, itemKind: 'conversation_meta', itemKey: localProjAgent.agentId, calibratedTsMs: 95_000, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: localProjAgent.agentId, title: 'Hijack Meta', engineType: 'native', modelId: 'gpt-4.1' }
      );
      expect(orch.store.getAgent(localProjAgent.agentId)?.displayName).toBe('Local Project Agent');
      expect(cloudState.current.itemVersions[`conversation_meta:${localProjAgent.agentId}`]).toBeUndefined();

      // 9. P1-3: `enqueueLocalStateDiffs` skips pre-persisted active run (`isAgentRunActive`) AND `AWAITING_APPROVAL`
      const prePersistConv = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'PrePersist Guard',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const awaitingConv = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Awaiting Approval Guard',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      await orch.updateAgentLifecycleState(awaitingConv.agentId, 'AWAITING_APPROVAL');
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: prePersistConv.agentId,
        messages: [{ id: 'u-pre-1', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'pre-persisted' }] }],
        modelId: 'gpt-4.1'
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: awaitingConv.agentId,
        messages: [{ id: 'u-await-1', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'awaiting' }] }],
        modelId: 'gpt-4.1'
      });
      const guardOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orch,
        providerVault: vault,
        anchors,
        stateStore: cloudState,
        outbox: guardOutbox,
        isAgentRunActive: (id) => id === prePersistConv.agentId
      });
      expect(guardOutbox.pendingEventOutbox.some((e) => e.conversationId === prePersistConv.agentId)).toBe(false);
      expect(guardOutbox.pendingEventOutbox.some((e) => e.conversationId === awaitingConv.agentId)).toBe(false);

      // 10. P2-3: Unprefixed `conversation_plan` remote item key normalizes LWW composite key to `conversation_plan:plan:<convId>`
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 51, itemKind: 'conversation_plan', itemKey: prePersistConv.agentId, calibratedTsMs: 96_000, deviceId: 'dev-remote', envelope: dummyEnv },
        { conversationId: prePersistConv.agentId, plan: { steps: [{ id: 'p1', title: 'Step 1', status: 'pending' }] } }
      );
      expect(cloudState.current.itemVersions[`conversation_plan:plan:${prePersistConv.agentId}`]?.calibratedTsMs).toBe(96_000);
      expect(cloudState.current.itemVersions[`conversation_plan:${prePersistConv.agentId}`]).toBeUndefined();
    } finally {
      hostEvict.close();
      orch.close();
    }
  });

  it('R6 P0-1/P0-2 + P1-1..P1-3 + P2-1/P2-3/P2-4/P2-5: guards malformed archivedAt, eliminates bridge.fallback activeStandaloneRunText zombies, closes concurrent ACP removeCustomAgent TOCTOU, uses real AcpProcessPool + preferences.update without killing busy processes on unrelated edits while bumping poolEpoch on true->false, removes ExternalRuntimeBridge copy, normalizes unprefixed conversation_state LWW keys, and enforces UTF-16 safe & extension-strict recall', async () => {
    const root = await makeTempDir('fugue-u4-r6-all-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    const vault = new LocalProviderVault({ dataDir: root });
    const anchors = new InMemoryTier0AnchorStore();
    const cloudState = new CloudStateStore(join(root, 'cloud.json'), 'https://cloud.example.test', () => 200_000);
    await orch.ensureGeneralWorkspace(generalWs);

    // 1. P0-1: `applyDomainSnapshot('standalone_sessions')` tolerates malformed `archivedAt` (`{}`, `"bad"`, `null`) without throwing or poisoning SQLite
    await expect(
      applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault },
        'standalone_sessions',
        {
          sessions: [
            {
              agent: {
                agentId: 'r6-arch-obj',
                projectId: GENERAL_WORKSPACE_PROJECT_ID,
                displayName: 'Obj Archive',
                engineType: 'native',
                modelId: 'gpt-4.1',
                archivedAt: {} as unknown as number
              },
              messages: [{ id: 'm-obj', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'hi' }] }]
            },
            {
              agent: {
                agentId: 'r6-arch-str',
                projectId: GENERAL_WORKSPACE_PROJECT_ID,
                displayName: 'Str Archive',
                engineType: 'native',
                modelId: 'gpt-4.1',
                archivedAt: 'bad' as unknown as number
              },
              messages: [{ id: 'm-str', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'hi' }] }]
            },
            {
              agent: {
                agentId: 'r6-arch-null',
                projectId: GENERAL_WORKSPACE_PROJECT_ID,
                displayName: 'Null Archive',
                engineType: 'native',
                modelId: 'gpt-4.1',
                archivedAt: null as unknown as number
              },
              messages: [{ id: 'm-null', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'hi' }] }]
            },
            {
              agent: {
                agentId: 'r6-arch-valid',
                projectId: GENERAL_WORKSPACE_PROJECT_ID,
                displayName: 'Valid Archive',
                engineType: 'native',
                modelId: 'gpt-4.1',
                archivedAt: 1_700_000_000_000
              },
              messages: [{ id: 'm-val', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'hi' }] }]
            }
          ]
        }
      )
    ).resolves.toBeUndefined();
    expect(orch.store.getAgent('r6-arch-obj')?.archivedAt).toBeUndefined();
    expect(orch.store.getAgent('r6-arch-str')?.archivedAt).toBeUndefined();
    expect(orch.store.getAgent('r6-arch-null')?.archivedAt).toBeUndefined();
    expect(orch.store.getAgent('r6-arch-valid')?.archivedAt).toBe(1_700_000_000_000);

    // 2. P0-2: Real `bridge.fallback` (`${runId}_fallback`) leaves ZERO zombie entries in `activeStandaloneRunText` and unblocks Turn 2 + `plan.updated`
    const fbAgent = await orch.createAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      displayName: 'Fallback Cloud Sync',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex'
    });
    const activeRunMap = new Map<string, { agentId: string; text: string; deferredUsers?: Array<{ messageId: string; text: string; attachmentsMeta?: Array<{ id: string; fileName?: string; mimeType?: string }> }> }>();
    const fbOutbox: DeltaOutboxBuffers = {
      pendingItemOutbox: new Map(),
      pendingEventOutbox: [],
      pendingOutboxEventIds: new Set()
    };
    let fbRunActive = true;
    const obsCtx = {
      isClosed: () => false,
      orchestrator: orch,
      anchors,
      stateStore: cloudState,
      outbox: fbOutbox,
      activeStandaloneRunText: activeRunMap,
      isAgentRunActive: (id: string) => id === fbAgent.agentId && fbRunActive,
      flushRealtimeOutboxIfUnlocked: () => {}
    };
    const mkEnv = (seq: number, runId: string, payload: EventEnvelope['payload']): EventEnvelope => ({
      seq,
      timestamp: 200_000 + seq,
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: fbAgent.agentId,
      runId,
      payload
    });
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(1, 'run-fb-1', { type: 'run.started', modelId: 'gpt-5-codex', workspaceRoot: generalWs }));
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(2, 'run-fb-1', {
      type: 'message.user',
      turn: 1,
      messageId: 'msg-fb-u1',
      text: 'Turn 1 with file',
      fileAttachments: [{ id: 'f1', fileName: 'spec.md', format: 'markdown', textContent: '# hi' }]
    }));
    expect(activeRunMap.has('run-fb-1')).toBe(true);
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(3, 'run-fb-1', {
      type: 'bridge.fallback',
      fromEngine: 'acp:codex',
      toModelId: 'gpt-4.1',
      reason: 'rate_limited',
      detail: 'Rate limited'
    }));
    expect(activeRunMap.has('run-fb-1')).toBe(false);
    expect(activeRunMap.has('run-fb-1_fallback')).toBe(true);
    expect(activeRunMap.get('run-fb-1_fallback')?.deferredUsers?.[0]?.attachmentsMeta?.[0]?.fileName).toBe('spec.md');

    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(4, 'run-fb-1_fallback', { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot: generalWs }));
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(5, 'run-fb-1_fallback', {
      type: 'message.delta',
      turn: 1,
      channel: 'text',
      delta: 'Native fallback reply'
    }));
    orch.store.replaceAgentMessages({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: fbAgent.agentId,
      runId: 'run-fb-1_fallback',
      messages: [
        { id: 'msg-fb-u1', role: 'user', turnIndex: 1, createdAt: 200_002, blocks: [{ type: 'text', text: 'Turn 1 with file' }] },
        { id: 'msg-fb-a1', role: 'assistant', turnIndex: 1, createdAt: 200_005, originEngineType: 'native', originModelId: 'gpt-4.1', blocks: [{ type: 'text', text: 'Native fallback reply' }] }
      ],
      modelId: 'gpt-4.1'
    });
    fbRunActive = false;
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(6, 'run-fb-1_fallback', {
      type: 'run.finished',
      status: 'completed',
      totalUsage: { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }
    }));
    await new Promise((r) => setTimeout(r, 20));
    expect(activeRunMap.size).toBe(0);
    expect(fbOutbox.pendingEventOutbox.some((e) => e.eventId === 'msg-fb-u1')).toBe(true);
    expect(fbOutbox.pendingEventOutbox.some((e) => e.eventId === 'msg-fb-a1')).toBe(true);

    // Subsequent Turn 2 prompt + `plan.updated` MUST NOT be blocked by any zombie entry
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(7, 'run-fb-2', {
      type: 'message.user',
      turn: 2,
      messageId: 'msg-fb-u2',
      text: 'Turn 2 clean'
    }));
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(8, 'run-fb-2', {
      type: 'plan.updated',
      plan: { agentId: fbAgent.agentId, updatedAt: 200_008, steps: [{ id: 's1', title: 'Turn 2 step', status: 'in_progress' }] }
    }));
    await new Promise((r) => setTimeout(r, 20));
    expect(fbOutbox.pendingEventOutbox.some((e) => e.eventId === 'msg-fb-u2')).toBe(true);
    expect(fbOutbox.pendingItemOutbox.has(`conversation_plan:plan:${fbAgent.agentId}`)).toBe(true);

    // Failed fallback run also sweeps any stale companion run entry completely
    fbRunActive = true;
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(9, 'run-fb-fail', { type: 'run.started', modelId: 'gpt-5-codex', workspaceRoot: generalWs }));
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(10, 'run-fb-fail', {
      type: 'bridge.fallback',
      fromEngine: 'acp:codex',
      toModelId: 'gpt-4.1',
      reason: 'rate_limited',
      detail: 'Rate limited'
    }));
    fbRunActive = false;
    observeLocalStandaloneConversationEvent(obsCtx, mkEnv(11, 'run-fb-fail_fallback', {
      type: 'run.finished',
      status: 'failed',
      totalUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      error: 'Upstream failed'
    }));
    await new Promise((r) => setTimeout(r, 10));
    expect(activeRunMap.size).toBe(0);

    // 3. P1-1 + P2-4: True concurrent mid-await `removeCustomAgent` racing slow `probeAgents` & `listAgents` never resurrects deleted custom agent
    let markCustomProbeEntered!: () => void;
    const customProbeEntered = new Promise<void>((r) => { markCustomProbeEntered = r; });
    let releaseCustomProbe!: () => void;
    const customProbeGate = new Promise<void>((r) => { releaseCustomProbe = r; });
    let customProbeEnteredCount = 0;

    const dirRace = await makeTempDir('fugue-u4-r6-acp-race-');
    const daemonRace = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dirRace, FUGUE_DISABLE_LAN_PAIRING: '1' },
      {
        emitBeaconToStdout: false,
        acpDiagnoseHealthImpl: async (agent) => {
          const id = typeof agent === 'string' ? agent : (agent.command ?? agent.presetId ?? 'custom');
          if (id === 'race-custom-cli') {
            customProbeEnteredCount += 1;
            if (customProbeEnteredCount === 1) markCustomProbeEntered();
            await customProbeGate;
            return { presetId: 'custom', displayName: 'Race Custom', command: 'race-custom-cli', status: 'available', detail: 'recovered late' };
          }
          if (id === 'gemini') {
            return { presetId: 'gemini', displayName: 'Gemini CLI', command: 'gemini', status: 'error', detail: 'transient non-auth error' };
          }
          return { presetId: id, displayName: id, command: id, status: 'missing_binary', detail: 'not installed' };
        },
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {})
      }
    );
    daemonsToShutdown.push(daemonRace);
    const rpcRace = makeRpcCaller(daemonRace);
    await rpcRace('acp.configureAgent', {
      id: 'race-custom',
      presetId: 'custom',
      displayName: 'Race Custom',
      enabled: true,
      command: 'race-custom-cli',
      probeNow: false
    });
    const probeRacePromise = rpcRace<AcpProbeAgentsRpcResult>('acp.probeAgents', {
      enableReady: true,
      persistAutoProbe: false
    });
    const listRacePromise = rpcRace<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: true });
    await customProbeEntered;
    // Wait until both probes have entered `diagnoseHealth` and delete `race-custom` while probes remain suspended mid-await
    const removedRes = await rpcRace<{ ok: boolean; id: string }>('acp.removeCustomAgent', { id: 'race-custom' });
    releaseCustomProbe();
    const [probeRaceRes, listRaceRes] = await Promise.all([probeRacePromise, listRacePromise]);
    expect(removedRes.ok).toBe(true);
    expect(probeRaceRes.agents.some((a) => a.id === 'race-custom')).toBe(false);
    expect(listRaceRes.agents.some((a) => a.id === 'race-custom')).toBe(false);
    const afterRaceList = await rpcRace<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: false });
    expect(afterRaceList.agents.some((a) => a.id === 'race-custom')).toBe(false);

    // Same-tick synchronous TOCTOU test via direct `createDaemonAcpController`: release `diagnoseHealth`
    // on the EXACT same tick right after `removeCustomAgent` starts (before `removeCustomAcpAgent` finishes awaiting disk!)
    const directSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r6-toctou-settings.json' });
    const directHost = new AgentSessionHost({ orchestrator: orch, enableBridgeFallbackToNative: false });
    await directSettings.upsertStoredAcpAgent({
      id: 'race-custom-2',
      presetId: 'custom',
      displayName: 'Race Custom 2',
      enabled: false,
      command: 'race-custom-2-cli'
    });
    let markDirectEntered!: () => void;
    const directEntered = new Promise<void>((r) => { markDirectEntered = r; });
    let releaseDirectGate!: () => void;
    const directGate = new Promise<void>((r) => { releaseDirectGate = r; });
    const directCtrl = createDaemonAcpController({
      runtimeSettings: directSettings,
      sessionHost: directHost,
      acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
      onCapabilitiesChanged: () => {},
      diagnoseHealth: async (agent) => {
        const cmd = typeof agent === 'string' ? agent : (agent.command ?? '');
        if (cmd === 'race-custom-2-cli') {
          markDirectEntered();
          await directGate;
          return { presetId: 'custom', displayName: 'Race Custom 2', command: cmd, status: 'available', detail: 'late' };
        }
        return { presetId: 'custom', displayName: 'other', command: cmd, status: 'missing_binary', detail: 'no' };
      }
    });
    const directProbeP = directCtrl.probeAgents!({
      enableReady: true,
      persistAutoProbe: false
    });
    await directEntered;
    const directRemoveP = directCtrl.removeCustomAgent('race-custom-2');
    releaseDirectGate(); // Same synchronous tick while `removeCustomAcpAgent` is still awaiting disk!
    const [directRemRes, directProbeRes] = await Promise.all([directRemoveP, directProbeP]);
    expect(directRemRes.ok).toBe(true);
    expect(directProbeRes.agents.some((a) => a.id === 'race-custom-2')).toBe(false);
    expect(directSettings.getStoredAcpAgent('race-custom-2')).toBeUndefined();
    expect(
      (await directHost.probeBridgeStatus('acp:custom:race-custom-2', false)).enabled
    ).toBe(false);
    directHost.close();

    // P2-4: `probeAgents({ enableReady: false })` classifies disabled agent with generic error as `disabled` (matching passive `listAgents`)
    const disabledProbeRes = await rpcRace<AcpProbeAgentsRpcResult>('acp.probeAgents', {
      presetIds: ['gemini'],
      enableReady: false,
      persistAutoProbe: false
    });
    const probedGemini = disabledProbeRes.agents.find((a) => a.id === 'gemini');
    expect(probedGemini?.enabled).toBe(false);
    expect(probedGemini?.healthStatus).toBe('disabled');
    const passiveAfterGemini = await rpcRace<{ agents: AcpAgentDescriptor[] }>('acp.listAgents', { probeNow: false });
    expect(passiveAfterGemini.agents.find((a) => a.id === 'gemini')?.healthStatus).toBe('disabled');

    // 4. P1-2: Real `AcpProcessPool` + real `LocalDaemonGateway` `preferences.update` (ZERO monkey-patching of `evictWhere`)
    const poolReal = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const settingsReal = new RuntimeSettingsStore({ dataDir: root, filePath: 'r6-real-settings.json' });
    await settingsReal.updateGeneralPreferences({ shareCrossEngineMemory: false });
    const hostReal = new AgentSessionHost({
      orchestrator: orch,
      acpProcessPool: poolReal,
      getGeneralPreferences: () => settingsReal.getGeneralPreferences(),
      enableBridgeFallbackToNative: false
    });
    const gwReal = new LocalDaemonGateway(orch, {
      sessionHost: hostReal,
      runtimeSettings: settingsReal
    });
    const startedGw = await gwReal.start();
    const callGwRpc = async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      const res = await fetch(`${startedGw.baseUrl}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${startedGw.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      const json = (await res.json()) as JsonRpcResponse<T>;
      if ('error' in json && json.error) throw new Error(json.error.message);
      return 'result' in json ? (json.result as T) : (undefined as T);
    };
    type PoolTransport = Parameters<AcpProcessPool['registerActive']>[0]['transport'];
    const mkFakeTransport = () => {
      let exited = false;
      let terminateCalls = 0;
      let resolveExit!: () => void;
      const waitExit = new Promise<void>((r) => { resolveExit = r; });
      const transport = {
        initializeResult: { protocolVersion: 1 },
        setIncomingHandler: () => {},
        isExited: () => exited,
        getStderr: () => '',
        resetStderr: () => {},
        terminateGracefully: () => {
          terminateCalls += 1;
          exited = true;
          resolveExit();
        },
        waitExit
      } as unknown as PoolTransport;
      return { transport, getTerminateCalls: () => terminateCalls };
    };
    try {
      // Register a real `busy` ACP process in `poolReal` while `shareCrossEngineMemory` is ALREADY `false`
      const busyProc = mkFakeTransport();
      const registeredBusy = poolReal.registerActive({
        agentId: 'ag-busy-r6',
        engineType: 'acp:codex',
        cwd: generalWs,
        launcherKey: 'codex-launcher',
        transport: busyProc.transport
      });
      expect(registeredBusy?.status).toBe('busy');

      // Updating unrelated preferences MUST NOT kill the running `busy` ACP process!
      await callGwRpc('preferences.update', { defaultExpandThinking: true, desktopNotifications: false });
      expect(poolReal.getEntry('ag-busy-r6', 'acp:codex')).toBeDefined();
      expect(busyProc.getTerminateCalls()).toBe(0);

      // Flip `false -> true` (still must NOT kill) and capture an in-flight spawn epoch
      await callGwRpc('preferences.update', { shareCrossEngineMemory: true });
      expect(poolReal.getEntry('ag-busy-r6', 'acp:codex')).toBeDefined();
      const inFlightEpoch = poolReal.captureSpawnEpoch('ag-inflight-r6', 'acp:claude-code');

      // Now flip `true -> false`: MUST evict ALL existing processes AND bump `poolEpoch` so in-flight spawn is rejected!
      await callGwRpc('preferences.update', { shareCrossEngineMemory: false });
      expect(poolReal.getStats().total).toBe(0);
      expect(busyProc.getTerminateCalls()).toBe(1);
      expect(poolReal.isSpawnEpochStale('ag-inflight-r6', 'acp:claude-code', inFlightEpoch)).toBe(true);
      const racingProc = mkFakeTransport();
      const racingRegistered = poolReal.registerActive({
        agentId: 'ag-inflight-r6',
        engineType: 'acp:claude-code',
        cwd: generalWs,
        launcherKey: 'claude-launcher',
        transport: racingProc.transport,
        expectedEpoch: inFlightEpoch
      });
      expect(racingRegistered).toBeUndefined();
      expect(racingProc.getTerminateCalls()).toBe(1);

      // 5. P1-3: Unregistered bridge engine produces calm user-facing error with zero `ExternalRuntimeBridge` / `bridge` jargon
      const unregAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Unregistered Gemini',
        engineType: 'acp:gemini',
        modelId: 'acp:gemini'
      });
      await expect(
        hostReal.runAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: unregAgent.agentId,
          prompt: 'hello'
        })
      ).rejects.toThrow(/not enabled on this device/i);
      const caughtMsg = await hostReal
        .runAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: unregAgent.agentId, prompt: 'hello' })
        .catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
      expect(caughtMsg).not.toMatch(/ExternalRuntimeBridge|bridge/i);

      // 6. P2-1: `history-events.ts` strips `[BRIDGE_FALLBACK:...]` from failed run history cards
      const histFailAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'History Fallback Strip',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex'
      });
      orch.recordEvent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: histFailAgent.agentId,
        runId: 'run-hist-fail-1',
        payload: {
          type: 'run.finished',
          status: 'failed',
          totalUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
          error: '[BRIDGE_FALLBACK:quota_exhausted] Codex CLI weekly quota reached'
        }
      });
      const histRes = orch.store.getAgentHistory(
        GENERAL_WORKSPACE_PROJECT_ID,
        histFailAgent.agentId
      );
      const errCard = histRes.messages.find((it) => it.kind === 'error');
      expect(errCard?.text).toBe('Codex CLI weekly quota reached');
      expect(errCard?.text).not.toContain('BRIDGE_FALLBACK');
      // Also exercise canonical-message path (`history-events.ts` appendTerminalFailureAndAbortedCards)
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: histFailAgent.agentId,
        messages: [
          { id: 'u-hf-1', role: 'user', turnIndex: 1, createdAt: 100, blocks: [{ type: 'text', text: 'prior' }] },
          { id: 'a-hf-1', role: 'assistant', turnIndex: 1, createdAt: 101, blocks: [{ type: 'text', text: 'ok' }] }
        ],
        modelId: 'gpt-5-codex'
      });
      const histCanonicalRes = orch.store.getAgentHistory(
        GENERAL_WORKSPACE_PROJECT_ID,
        histFailAgent.agentId
      );
      const errCardCanonical = histCanonicalRes.messages.find((it) => it.kind === 'error');
      expect(errCardCanonical?.text).toBe('Codex CLI weekly quota reached');
      expect(errCardCanonical?.text).not.toContain('BRIDGE_FALLBACK');

      // 7. P2-3 + R7 P1-4: Schema-valid `AnchoredStateCard` with unprefixed `conversation_state` key normalizes to `conversation_state:card:<convId>`
      const stateNormAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'State Key Norm',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const validCard = (focus: string): AnchoredStateCard => ({
        compactionGeneration: 1,
        slot1_goalAndHardConstraintsRef: ['Ship clean sync'],
        slot2_architecturalConsensus: ['LWW canonical keys'],
        slot3_modifiedFilesLedger: [],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: ['Keep state card valid'],
        slot6_currentActiveFocus: focus,
        slot7_pendingNextSteps: ['Verify LWW']
      });
      const dummyEnvR6 = {
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: 205_000,
        updatedByDeviceId: 'dev-remote'
      };
      const statePendingOutbox = new Map([
        [
          `conversation_state:card:${stateNormAgent.agentId}`,
          {
            itemKind: 'conversation_state' as const,
            itemKey: `card:${stateNormAgent.agentId}`,
            calibratedTsMs: 210_000,
            deviceId: cloudState.current.deviceId,
            digest: 'local-digest-r6',
            payload: { conversationId: stateNormAgent.agentId, card: validCard('newer local') },
            deleted: false
          }
        ]
      ]);
      // Stale remote timestamp (205_000 < pending local 210_000) MUST be rejected by LWW while preserving pendingItemOutbox
      await applyIncomingLwwItem(
        {
          orchestrator: orch,
          providerVault: vault,
          anchors,
          stateStore: cloudState,
          pendingItemOutbox: statePendingOutbox
        },
        {
          seq: 80,
          itemKind: 'conversation_state',
          itemKey: stateNormAgent.agentId, // unprefixed!
          calibratedTsMs: 205_000,
          deviceId: 'dev-remote',
          envelope: dummyEnvR6
        },
        {
          conversationId: stateNormAgent.agentId,
          card: validCard('stale remote overwrite attempt')
        }
      );
      expect(await anchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, stateNormAgent.agentId)).toBeUndefined();
      expect(statePendingOutbox.has(`conversation_state:card:${stateNormAgent.agentId}`)).toBe(true);

      // Newer remote timestamp (220_000 > pending local 210_000) MUST clear pendingItemOutbox, persist card, and record version strictly under `conversation_state:card:<id>`
      await applyIncomingLwwItem(
        {
          orchestrator: orch,
          providerVault: vault,
          anchors,
          stateStore: cloudState,
          pendingItemOutbox: statePendingOutbox
        },
        {
          seq: 81,
          itemKind: 'conversation_state',
          itemKey: stateNormAgent.agentId, // unprefixed!
          calibratedTsMs: 220_000,
          deviceId: 'dev-remote',
          envelope: { ...dummyEnvR6, updatedAt: 220_000 }
        },
        {
          conversationId: stateNormAgent.agentId,
          card: validCard('newer remote wins LWW')
        }
      );
      expect(statePendingOutbox.has(`conversation_state:card:${stateNormAgent.agentId}`)).toBe(false);
      expect((await anchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, stateNormAgent.agentId))?.slot6_currentActiveFocus).toBe('newer remote wins LWW');
      expect(cloudState.current.itemVersions[`conversation_state:card:${stateNormAgent.agentId}`]?.calibratedTsMs).toBe(220_000);
      expect(cloudState.current.itemVersions[`conversation_state:${stateNormAgent.agentId}`]).toBeUndefined();

      // 8. P2-5: UTF-16 surrogate-safe truncation at 12,000 units AND strict `.txt` vs `.log` extension check on recall
      const recallDir = join(root, 'r6-recall-artifacts');
      await mkdir(recallDir, { recursive: true });
      const emojiPair = '\u{1F680}'; // 2 UTF-16 code units
      // Place high surrogate at index 11,999 and low surrogate at index 12,000
      const surrogateContent = `${'a'.repeat(11_999)}${emojiPair}TAIL_AFTER_12K`;
      const txtPath = join(recallDir, 'art_r6_strict.txt');
      const logPath = join(recallDir, 'art_r6_strict.log');
      await writeFile(txtPath, surrogateContent, 'utf8');
      await writeFile(logPath, 'SENSITIVE_OTHER_LOG_CONTENT', 'utf8');

      const recallSession = {
        messages: [
          { id: 'r6-u1', role: 'user' as const, turnIndex: 1, createdAt: 1, blocks: [{ type: 'text' as const, text: 'read' }] },
          {
            id: 'r6-t1',
            role: 'user' as const,
            turnIndex: 1,
            createdAt: 2,
            blocks: [{ type: 'tool_result' as const, callId: 'c1', toolName: 'read_file', content: '[Tool Clue | artifact=art_r6_strict]', isError: false, archivedArtifactPath: txtPath }]
          }
        ],
        inbox: [],
        fileHashTracker: { recordRead: () => {}, isStale: () => false } as unknown as AgentSessionState['fileHashTracker'],
        sessionAllowRules: new Set<string>(),
        projectionCache: { hasAny: () => true } as unknown as AgentSessionState['projectionCache'],
        observedDocClearance: new Map(),
        observedLineageClearance: new Map()
      } as unknown as AgentSessionState;
      const r6Model: ModelProfile = {
        id: 'gpt-4.1',
        displayName: 'GPT-4.1',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      };
      const toolsR6 = await buildToolsForAgent(
        {
          orchestrator: orch,
          peerBridge: {
            listPeerAgents: () => [],
            readPeerContext: () => ({ messages: [] }),
            sendPeerMessage: async () => ({ queued: true })
          } as unknown as Parameters<typeof buildToolsForAgent>[0]['peerBridge'],
          resourceGovernor: new AdaptiveResourceGovernor(),
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          nowFn: () => Date.now(),
          kernelOptions: { artifactDir: recallDir },
          getSwarmEngine: () => undefined,
          getSkillsManager: () => undefined,
          getBrowserDriver: () => undefined,
          getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: false }),
          getOrCreateSession: () => recallSession
        },
        orch.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)!,
        stateNormAgent,
        r6Model,
        ['public']
      );
      const recallToolR6 = toolsR6.find((t) => t.definition.name === 'recall_session_history')!;
      expect(recallToolR6).toBeDefined();
      const tCtxR6 = {
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: stateNormAgent.agentId,
        runId: 'run-r6-recall',
        workspaceRoot: generalWs,
        artifactDir: recallDir,
        snapshotDir: root
      };

      // Explicit `.log` query MUST be rejected when only `.txt` was archived!
      const wrongExtRes = await recallToolR6.execute({ artifactId: 'art_r6_strict.log' }, tCtxR6);
      expect(wrongExtRes.ok).toBe(false);
      expect(wrongExtRes.output).not.toContain('SENSITIVE_OTHER_LOG_CONTENT');

      // Explicit `.txt` and extensionless stem both succeed and never emit a lone high surrogate at truncation boundary
      const exactExtRes = await recallToolR6.execute({ artifactId: 'art_r6_strict.txt' }, tCtxR6);
      expect(exactExtRes.ok).toBe(true);
      const markerIdx = exactExtRes.output.indexOf('\n... [artifact output truncated at 12,000 chars]');
      expect(markerIdx).toBeGreaterThan(0);
      const lastBodyCode = exactExtRes.output.charCodeAt(markerIdx - 1);
      expect(lastBodyCode >= 0xd800 && lastBodyCode <= 0xdbff).toBe(false);

      const stemRes = await recallToolR6.execute({ artifactId: 'art_r6_strict' }, tCtxR6);
      expect(stemRes.ok).toBe(true);
    } finally {
      await gwReal.stop().catch(() => undefined);
      hostReal.close();
      await poolReal.dispose().catch(() => undefined);
      orch.close();
    }
  });

  it('R7 P0-1 + P1-1/P1-2 + P2-1/P2-2: blocks cross-extension & bare-stem .txt shadowing in BOTH fugue_read_artifact and recall_session_history, prevents concurrent configureAgent(true/false) bridge resurrection & probeAgents filterSet deleted leak, normalizes provider/conversation_meta/memory LWW keys, captures atomic prev inside settings mutate, and makes formatMessageForRecall UTF-16 safe', async () => {
    const root = await makeTempDir('fugue-u4-r7-all-');
    const generalWs = join(root, 'general');
    const sharedArtDir = join(root, 'shared-artifacts');
    await mkdir(generalWs, { recursive: true });
    await mkdir(sharedArtDir, { recursive: true });

    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    const anchors = new InMemoryTier0AnchorStore();
    const vault = new LocalProviderVault({ dataDir: root });
    const skills = new SkillsManager({ dataDir: root, resolveProjectWorkspaceRoot: () => generalWs });
    const cloudState = new CloudStateStore(join(root, 'cloud.json'), 'https://cloud.example.test', () => 300_000);
    await orch.ensureGeneralWorkspace(generalWs);
    const r7Agent = await orch.createAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      displayName: 'R7 Agent',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });

    try {
      // 1. P0-1: Shared artifact dir holds FOREIGN `shared_stem.txt` AND OWN `shared_stem.log`!
      // Both `fugue_read_artifact` and `recall_session_history` MUST reject `shared_stem.txt` AND
      // resolve bare stem `shared_stem` strictly to own `shared_stem.log` (never shadowed by foreign `.txt`!).
      const foreignTxtPath = join(sharedArtDir, 'shared_stem.txt');
      const ownLogPath = join(sharedArtDir, 'shared_stem.log');
      await writeFile(foreignTxtPath, 'FOREIGN_SESSION_SECRET_TXT_CONTENT', 'utf8');
      await writeFile(ownLogPath, 'OWN_SESSION_LOG_SAFE_CONTENT', 'utf8');

      // Also include an emoji straddling the 1,500-char formatMessageForRecall boundary (P2-2)
      const recallEmojiMsg = `${'k'.repeat(1_496)}\u{1F680}TAIL_SEARCH_TOKEN`;
      const r7Messages = [
        { id: 'r7-u1', role: 'user' as const, turnIndex: 1, createdAt: 1, blocks: [{ type: 'text' as const, text: recallEmojiMsg }] },
        {
          id: 'r7-t1',
          role: 'user' as const,
          turnIndex: 1,
          createdAt: 2,
          blocks: [{
            type: 'tool_result' as const,
            callId: 'c-own-log',
            toolName: 'run_command',
            content: '[Tool Clue | artifact=shared_stem]',
            isError: false,
            archivedArtifactPath: ownLogPath
          }]
        }
      ];

      // 1a. Test `fugue_read_artifact` (MCP Memory)
      const mcpScope = {
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: r7Agent.agentId,
        allowedClearanceTiers: ['public'] as const,
        workspaceRoot: generalWs,
        engineType: 'acp:codex' as const,
        issuedAt: 1,
        expiresAt: Date.now() + 60_000
      };
      const mcpDeps = {
        orchestrator: orch,
        artifactDir: sharedArtDir,
        getAgentMessages: () => r7Messages,
        loadStateCard: () => anchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, r7Agent.agentId)
      };
      const mcpForeignExt = await executeMcpMemoryTool(mcpDeps, mcpScope, 'fugue_read_artifact', { artifactId: 'shared_stem.txt' });
      expect(mcpForeignExt.isError).toBe(true);
      expect(mcpForeignExt.text).not.toContain('FOREIGN_SESSION_SECRET_TXT_CONTENT');

      const mcpBareStem = await executeMcpMemoryTool(mcpDeps, mcpScope, 'fugue_read_artifact', { artifactId: 'shared_stem' });
      expect(mcpBareStem.isError).toBeUndefined();
      expect(mcpBareStem.text).toContain('OWN_SESSION_LOG_SAFE_CONTENT');
      expect(mcpBareStem.text).not.toContain('FOREIGN_SESSION_SECRET_TXT_CONTENT');

      const mcpOwnExt = await executeMcpMemoryTool(mcpDeps, mcpScope, 'fugue_read_artifact', { artifactId: 'shared_stem.log' });
      expect(mcpOwnExt.isError).toBeUndefined();
      expect(mcpOwnExt.text).toContain('OWN_SESSION_LOG_SAFE_CONTENT');

      // 1b. Test `recall_session_history` (Native tool) + P2-2 UTF-16 safe `formatMessageForRecall`
      const r7Session = {
        messages: r7Messages,
        inbox: [],
        fileHashTracker: { recordRead: () => {}, isStale: () => false } as unknown as AgentSessionState['fileHashTracker'],
        sessionAllowRules: new Set<string>(),
        projectionCache: { hasAny: () => true } as unknown as AgentSessionState['projectionCache'],
        observedDocClearance: new Map(),
        observedLineageClearance: new Map()
      } as unknown as AgentSessionState;
      const r7Model: ModelProfile = {
        id: 'gpt-4.1',
        displayName: 'GPT-4.1',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      };
      const toolsR7 = await buildToolsForAgent(
        {
          orchestrator: orch,
          peerBridge: {
            listPeerAgents: () => [],
            readPeerContext: () => ({ messages: [] }),
            sendPeerMessage: async () => ({ queued: true })
          } as unknown as Parameters<typeof buildToolsForAgent>[0]['peerBridge'],
          resourceGovernor: new AdaptiveResourceGovernor(),
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          nowFn: () => Date.now(),
          kernelOptions: { artifactDir: sharedArtDir },
          getSwarmEngine: () => undefined,
          getSkillsManager: () => undefined,
          getBrowserDriver: () => undefined,
          getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: false }),
          getOrCreateSession: () => r7Session
        },
        orch.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)!,
        r7Agent,
        r7Model,
        ['public']
      );
      const recallToolR7 = toolsR7.find((t) => t.definition.name === 'recall_session_history')!;
      const tCtxR7 = {
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: r7Agent.agentId,
        runId: 'run-r7',
        workspaceRoot: generalWs,
        artifactDir: sharedArtDir,
        snapshotDir: root
      };
      const recallForeignExt = await recallToolR7.execute({ artifactId: 'shared_stem.txt' }, tCtxR7);
      expect(recallForeignExt.ok).toBe(false);
      expect(recallForeignExt.output).not.toContain('FOREIGN_SESSION_SECRET_TXT_CONTENT');

      const recallBareStem = await recallToolR7.execute({ artifactId: 'shared_stem' }, tCtxR7);
      expect(recallBareStem.ok).toBe(true);
      expect(recallBareStem.output).toContain('OWN_SESSION_LOG_SAFE_CONTENT');
      expect(recallBareStem.output).not.toContain('FOREIGN_SESSION_SECRET_TXT_CONTENT');

      const recallSearch = await recallToolR7.execute({ query: 'TAIL_SEARCH_TOKEN' }, tCtxR7);
      expect(recallSearch.ok).toBe(true);
      const ellipsisIdx = recallSearch.output.indexOf('...');
      expect(ellipsisIdx).toBeGreaterThan(0);
      const codeBeforeEllipsis = recallSearch.output.charCodeAt(ellipsisIdx - 1);
      expect(codeBeforeEllipsis >= 0xd800 && codeBeforeEllipsis <= 0xdbff).toBe(false);

      // 2. P1-1: Concurrent `configureAgent(enabled: true)` vs `configureAgent(enabled: false)` NEVER resurrects disabled bridge,
      // AND `probeAgents({ presetIds: ['codex'] })` skips deleted filtered-out custom agent
      const raceSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r7-acp-race.json' });
      const raceHost = new AgentSessionHost({ orchestrator: orch, enableBridgeFallbackToNative: false });
      const raceCtrl = createDaemonAcpController({
        runtimeSettings: raceSettings,
        sessionHost: raceHost,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => ({
          presetId: typeof agent === 'string' ? agent : (agent.presetId ?? 'custom'),
          displayName: typeof agent === 'string' ? agent : (agent.displayName ?? agent.command),
          command: typeof agent === 'string' ? agent : agent.command,
          status: 'available',
          detail: ''
        })
      });
      // Fire Call 1 (enabled: true) and Call 2 (enabled: false) concurrently on the same tick!
      const cfgEnableP = raceCtrl.configureAgent({ id: 'codex', presetId: 'codex', enabled: true, probeNow: false });
      const cfgDisableP = raceCtrl.configureAgent({ id: 'codex', presetId: 'codex', enabled: false, probeNow: false });
      await Promise.all([cfgEnableP, cfgDisableP]);
      expect(raceSettings.getStoredAcpAgent('codex')?.enabled).toBe(false);
      expect((await raceHost.probeBridgeStatus('acp:codex', false)).enabled).toBe(false);

      // Filtered-out custom agent (`filtered-out-custom`, already skipped by `filterSet` and pushed to `descriptors`
      // BEFORE pausing on alphabetically later `z-pause-custom`) deleted concurrently NEVER leaks into `probeAgents` response!
      await raceCtrl.configureAgent({
        id: 'filtered-out-custom',
        presetId: 'custom',
        displayName: 'Filtered Custom',
        enabled: true,
        command: 'filtered-cli',
        probeNow: false
      });
      await raceCtrl.configureAgent({
        id: 'z-pause-custom',
        presetId: 'custom',
        displayName: 'Z Pause Custom',
        enabled: true,
        command: 'z-pause-cli',
        probeNow: false
      });
      let enterZPause!: () => void;
      const zPauseEntered = new Promise<void>((r) => { enterZPause = r; });
      let releaseZPause!: () => void;
      const zPauseGate = new Promise<void>((r) => { releaseZPause = r; });
      const filterCtrl = createDaemonAcpController({
        runtimeSettings: raceSettings,
        sessionHost: raceHost,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => {
          const cmd = typeof agent === 'string' ? agent : agent.command;
          if (cmd === 'z-pause-cli') {
            enterZPause();
            await zPauseGate;
          }
          return { presetId: 'custom', displayName: cmd, command: cmd, status: 'available', detail: '' };
        }
      });
      const probeFilteredP = filterCtrl.probeAgents!({
        presetIds: ['z-pause-custom'] as unknown as Parameters<NonNullable<typeof filterCtrl.probeAgents>>[0] extends { presetIds?: infer P } ? P : never,
        enableReady: false,
        persistAutoProbe: false
      });
      await zPauseEntered;
      const removeFilteredP = filterCtrl.removeCustomAgent('filtered-out-custom');
      releaseZPause();
      const [remFilteredRes, probeFilteredRes] = await Promise.all([removeFilteredP, probeFilteredP]);
      expect(remFilteredRes.ok).toBe(true);
      expect(probeFilteredRes.agents.some((a) => a.id === 'filtered-out-custom')).toBe(false);
      expect(probeFilteredRes.agents.some((a) => a.id === 'z-pause-custom')).toBe(true);
      raceHost.close();

      // 3. P1-2: `delta-apply-items.ts` normalizes `provider` ("OPENAI"), `conversation_meta` (" convId "), and `memory` (custom key -> global) BEFORE LWW lookup
      const dummyEnvR7 = {
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: 300_000,
        updatedByDeviceId: 'dev-remote'
      };
      const normItemsCtx = {
        orchestrator: orch,
        providerVault: vault,
        skillsManager: skills,
        anchors,
        stateStore: cloudState,
        pendingItemOutbox: new Map()
      };
      // Seed newer local LWW versions under canonical keys
      await vault.setCredential({ provider: 'openai-compat', providerId: 'openai', apiKey: 'sk-local-newer' });
      cloudState.current.itemVersions['provider:openai'] = { calibratedTsMs: 300_000, deviceId: cloudState.current.deviceId };
      cloudState.current.itemVersions[`conversation_meta:${r7Agent.agentId}`] = { calibratedTsMs: 300_000, deviceId: cloudState.current.deviceId };
      await skills.updateMemory({ scope: 'global', content: 'LOCAL_NEWER_MEMORY' });
      cloudState.current.itemVersions['memory:global'] = { calibratedTsMs: 300_000, deviceId: cloudState.current.deviceId };

      // Stale remote items with non-canonical keys MUST be rejected by LWW and NEVER overwrite local state or pollute raw keys
      await applyIncomingLwwItem(
        normItemsCtx,
        { seq: 90, itemKind: 'provider', itemKey: 'OPENAI', calibratedTsMs: 290_000, deviceId: 'dev-remote', envelope: dummyEnvR7 },
        { provider: 'openai-compat', apiKey: 'sk-stale-overwrite' }
      );
      expect(vault.resolveRawCredentialByAccountId('openai')?.apiKey).toBe('sk-local-newer');
      expect(cloudState.current.itemVersions['provider:OPENAI']).toBeUndefined();

      await applyIncomingLwwItem(
        normItemsCtx,
        { seq: 91, itemKind: 'conversation_meta', itemKey: ` ${r7Agent.agentId} `, calibratedTsMs: 290_000, deviceId: 'dev-remote', envelope: dummyEnvR7 },
        { conversationId: r7Agent.agentId, title: 'Stale Padded Title', engineType: 'native', modelId: 'gpt-4.1' }
      );
      expect(orch.store.getAgent(r7Agent.agentId)?.displayName).toBe('R7 Agent');
      expect(cloudState.current.itemVersions[`conversation_meta: ${r7Agent.agentId} `]).toBeUndefined();

      await applyIncomingLwwItem(
        normItemsCtx,
        { seq: 92, itemKind: 'memory', itemKey: 'legacy_mem_alias', calibratedTsMs: 290_000, deviceId: 'dev-remote', envelope: dummyEnvR7 },
        { content: 'STALE_REMOTE_MEMORY' }
      );
      expect((await skills.readMemory('global')).trim()).toBe('LOCAL_NEWER_MEMORY');
      expect(cloudState.current.itemVersions['memory:legacy_mem_alias']).toBeUndefined();

      // Newer remote items with non-canonical keys MUST apply cleanly and record versions strictly under canonical keys
      await applyIncomingLwwItem(
        normItemsCtx,
        { seq: 93, itemKind: 'provider', itemKey: 'OPENAI', calibratedTsMs: 310_000, deviceId: 'dev-remote', envelope: { ...dummyEnvR7, updatedAt: 310_000 } },
        { provider: 'openai-compat', apiKey: 'sk-newer-remote' }
      );
      expect(vault.resolveRawCredentialByAccountId('openai')?.apiKey).toBe('sk-newer-remote');
      expect(cloudState.current.itemVersions['provider:openai']?.calibratedTsMs).toBe(310_000);
      expect(cloudState.current.itemVersions['provider:OPENAI']).toBeUndefined();

      await applyIncomingLwwItem(
        normItemsCtx,
        { seq: 94, itemKind: 'conversation_meta', itemKey: ` ${r7Agent.agentId} `, calibratedTsMs: 310_000, deviceId: 'dev-remote', envelope: { ...dummyEnvR7, updatedAt: 310_000 } },
        { conversationId: r7Agent.agentId, title: 'Newer Trimmed Title', engineType: 'native', modelId: 'gpt-4.1' }
      );
      expect(orch.store.getAgent(r7Agent.agentId)?.displayName).toBe('Newer Trimmed Title');
      expect(cloudState.current.itemVersions[`conversation_meta:${r7Agent.agentId}`]?.calibratedTsMs).toBe(310_000);

      // R9 P1-6: Non-canonical `memory` item keys (e.g. `legacy_mem_alias`) are REJECTED before LWW; only canonical `'global'` applies!
      await applyIncomingLwwItem(
        normItemsCtx,
        { seq: 95, itemKind: 'memory', itemKey: 'legacy_mem_alias', calibratedTsMs: 310_000, deviceId: 'dev-remote', envelope: { ...dummyEnvR7, updatedAt: 310_000 } },
        { content: 'REJECTED_ALIAS_MEMORY' }
      );
      expect((await skills.readMemory('global')).trim()).toBe('LOCAL_NEWER_MEMORY');
      expect(cloudState.current.itemVersions['memory:legacy_mem_alias']).toBeUndefined();
      expect(cloudState.current.itemVersions['memory:global']?.calibratedTsMs).toBe(300_000);

      await applyIncomingLwwItem(
        normItemsCtx,
        { seq: 96, itemKind: 'memory', itemKey: 'global', calibratedTsMs: 310_000, deviceId: 'dev-remote', envelope: { ...dummyEnvR7, updatedAt: 310_000 } },
        { content: 'NEWER_REMOTE_MEMORY' }
      );
      expect((await skills.readMemory('global')).trim()).toBe('NEWER_REMOTE_MEMORY');
      expect(cloudState.current.itemVersions['memory:global']?.calibratedTsMs).toBe(310_000);

      // 4. P2-1: Atomic `prev` capture inside `settings-store.ts` `this.mutate` reports `true -> false` transition EXACTLY once under concurrent preference updates
      const atomicSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r7-atomic-prefs.json' });
      await atomicSettings.updateGeneralPreferences({ shareCrossEngineMemory: true });
      let flipCount = 0;
      await Promise.all([
        atomicSettings.updateGeneralPreferences({ shareCrossEngineMemory: false }, (next, prev) => {
          if (prev.shareCrossEngineMemory !== false && next.shareCrossEngineMemory === false) flipCount += 1;
        }),
        atomicSettings.updateGeneralPreferences({ defaultExpandThinking: true }, (next, prev) => {
          if (prev.shareCrossEngineMemory !== false && next.shareCrossEngineMemory === false) flipCount += 1;
        })
      ]);
      expect(flipCount).toBe(1);
    } finally {
      orch.close();
    }
  });

  it('R8 P1-1..P1-6 + P2-1/P2-3/P2-4/P2-5/P2-6: handles concurrent double removeCustomAgent without ghost bridge, normalizes canonical custom IDs across aliases, never emits {available:false,healthStatus:ready}, enforces strict preference/skill/model LWW & pre-LWW payload validation, preserves handoffSummary on legacy export, deduplicates & awaits shareCrossEngineMemory invalidation, pins absolute artifact paths across directories, and filters concurrently deleted custom agents in probeAgents', async () => {
    const root = await makeTempDir('fugue-u4-r8-all-');
    const generalWs = join(root, 'general');
    const dataArtDir = join(root, 'data-artifacts');
    const wsArtDir = join(generalWs, '.trace', 'artifacts');
    await mkdir(dataArtDir, { recursive: true });
    await mkdir(wsArtDir, { recursive: true });

    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    const anchors = new InMemoryTier0AnchorStore();
    const vault = new LocalProviderVault({ dataDir: root });
    const skills = new SkillsManager({ dataDir: root, resolveProjectWorkspaceRoot: () => generalWs });
    const settings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r8-settings.json' });
    const cloudState = new CloudStateStore(join(root, 'cloud.json'), 'https://cloud.example.test', () => 400_000);
    await orch.ensureGeneralWorkspace(generalWs);
    const host = new AgentSessionHost({ orchestrator: orch, enableBridgeFallbackToNative: false });

    try {
      // 1. P1-1: Concurrent double-click `removeCustomAgent` still unregisters bridge & decrements ref-count cleanly
      const ctrl = createDaemonAcpController({
        runtimeSettings: settings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => ({
          presetId: typeof agent === 'string' ? agent : (agent.presetId ?? 'custom'),
          displayName: typeof agent === 'string' ? agent : (agent.displayName ?? agent.command),
          command: typeof agent === 'string' ? agent : agent.command,
          status: 'available',
          detail: ''
        })
      });
      await ctrl.configureAgent({
        id: 'double-del-custom',
        presetId: 'custom',
        displayName: 'Double Del',
        enabled: true,
        command: 'double-del-cli',
        probeNow: false
      });
      expect((await host.probeBridgeStatus('acp:custom:double-del-custom', false)).enabled).toBe(true);
      await Promise.all([
        ctrl.removeCustomAgent('double-del-custom'),
        ctrl.removeCustomAgent('double-del-custom')
      ]);
      expect(settings.getStoredAcpAgent('double-del-custom')).toBeUndefined();
      expect((await host.probeBridgeStatus('acp:custom:double-del-custom', false)).enabled).toBe(false);

      // 2. P1-2: Canonical ID normalization across `'My-Tool'` / `'acp:custom:my-tool'` / `'my-tool'` prevents generation skew
      await ctrl.configureAgent({
        id: 'my-tool',
        presetId: 'custom',
        displayName: 'My Tool',
        enabled: true,
        command: 'my-tool-cli',
        probeNow: false
      });
      const cfgMixedP = ctrl.configureAgent({
        id: 'My-Tool',
        presetId: 'custom',
        displayName: 'My Tool Renamed',
        enabled: true,
        command: 'my-tool-cli',
        probeNow: false
      });
      const remPrefixedP = ctrl.removeCustomAgent('acp:custom:my-tool');
      await expect(cfgMixedP).rejects.toThrow(/concurrently removed/i);
      await remPrefixedP;
      expect(settings.getStoredAcpAgent('my-tool')).toBeUndefined();
      expect((await host.probeBridgeStatus('acp:custom:my-tool', false)).enabled).toBe(false);

      // P2-1: Calling `removeCustomAgent` on built-in preset rejects without invalidating an in-flight probe on that preset
      let enterCodexP21!: () => void;
      const codexP21Entered = new Promise<void>((r) => { enterCodexP21 = r; });
      let releaseCodexP21!: () => void;
      const codexP21Gate = new Promise<void>((r) => { releaseCodexP21 = r; });
      await settings.upsertStoredAcpAgent({ id: 'codex', presetId: 'codex', enabled: true, command: 'codex' });
      const p21Ctrl = createDaemonAcpController({
        runtimeSettings: settings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => {
          const p = typeof agent === 'string' ? agent : (agent.presetId ?? 'custom');
          if (p === 'codex') {
            enterCodexP21();
            await codexP21Gate;
            return { presetId: 'codex', displayName: 'Codex', command: 'codex', status: 'auth_required', detail: 'Run codex login' };
          }
          return { presetId: p, displayName: p, command: p, status: 'missing_binary', detail: 'no' };
        }
      });
      const codexProbeP = p21Ctrl.probeAgents!({ presetIds: ['codex'], enableReady: true, persistAutoProbe: false });
      await codexP21Entered;
      await expect(p21Ctrl.removeCustomAgent('codex')).rejects.toThrow(/cannot be deleted/i);
      releaseCodexP21();
      const codexProbeRes = await codexProbeP;
      expect(codexProbeRes.agents.find((a) => a.id === 'codex')?.healthStatus).toBe('auth_required');

      // 3. P1-3: Enabled agent with `lastKnownStatus: 'ready'` but unavailable bridge NEVER returns `{ available: false, healthStatus: 'ready' }`
      await settings.upsertStoredAcpAgent({ id: 'gemini', presetId: 'gemini', enabled: true, command: 'gemini' });
      await settings.recordStoredAcpAgentProbe('gemini', 'ready');
      await host.unregisterBridge('acp:gemini');
      const passiveAgents = await ctrl.listAgents({ probeNow: false });
      const passiveGemini = passiveAgents.find((a) => a.id === 'gemini');
      expect(passiveGemini?.enabled).toBe(true);
      expect(passiveGemini?.available).toBe(false);
      expect(passiveGemini?.healthStatus).toBe('error');

      // 4. P2-6 / R9 P1-8: Pause on `custom-beta` AFTER `custom-alpha` has ALREADY been probed and pushed into `descriptors`,
      // then concurrently delete `custom-alpha` — genuinely exercising the final `liveDescriptors` filter at the end of `probeAgents`!
      await ctrl.configureAgent({ id: 'custom-alpha', presetId: 'custom', displayName: 'Alpha', enabled: true, command: 'alpha-cli', probeNow: false });
      await ctrl.configureAgent({ id: 'custom-beta', presetId: 'custom', displayName: 'Beta', enabled: true, command: 'beta-cli', probeNow: false });
      let alphaProbed = false;
      let enterBeta!: () => void;
      const betaEntered = new Promise<void>((r) => { enterBeta = r; });
      let releaseBeta!: () => void;
      const betaGate = new Promise<void>((r) => { releaseBeta = r; });
      const twoCustomCtrl = createDaemonAcpController({
        runtimeSettings: settings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => {
          const cmd = typeof agent === 'string' ? agent : agent.command;
          if (cmd === 'alpha-cli') alphaProbed = true;
          if (cmd === 'beta-cli') {
            enterBeta();
            await betaGate;
          }
          return { presetId: 'custom', displayName: cmd, command: cmd, status: 'available', detail: '' };
        }
      });
      const probeTwoP = twoCustomCtrl.probeAgents!({ enableReady: false, persistAutoProbe: false });
      await betaEntered;
      expect(alphaProbed).toBe(true);
      const remAlphaP = twoCustomCtrl.removeCustomAgent('custom-alpha');
      releaseBeta();
      const [remAlphaRes, probeTwoRes] = await Promise.all([remAlphaP, probeTwoP]);
      expect(remAlphaRes.ok).toBe(true);
      expect(probeTwoRes.agents.some((a) => a.id === 'custom-alpha')).toBe(false);
      expect(probeTwoRes.agents.some((a) => a.id === 'custom-beta')).toBe(true);

      // 5. P1-4 + P1-5: Strict key normalization, domain boundaries, scoped model deletion & pre-LWW payload validation
      const dummyEnvR8 = {
        version: 1 as const,
        kdfSaltBase64: 'a',
        ivBase64: 'b',
        ciphertextBase64: 'c',
        authTagBase64: 'd',
        keyFingerprint: 'fp',
        revision: 1,
        updatedAt: 410_000,
        updatedByDeviceId: 'dev-remote'
      };
      const itemsCtx = {
        orchestrator: orch,
        providerVault: vault,
        runtimeSettings: settings,
        skillsManager: skills,
        anchors,
        stateStore: cloudState,
        pendingItemOutbox: new Map()
      };

      // 5a. Preference domain boundaries & pre-LWW rejection
      await settings.updateGeneralPreferences({ customInstructions: 'SAFE_GENERAL' });
      cloudState.current.itemVersions['preference:general'] = { calibratedTsMs: 405_000, deviceId: cloudState.current.deviceId };
      // Stale uppercase `GENERAL` rejected against normalized `preference:general`
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 101, itemKind: 'preference', itemKey: 'GENERAL', calibratedTsMs: 400_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { generalPreferences: { customInstructions: 'STALE_UPPERCASE' } }
      );
      expect(settings.getGeneralPreferences().customInstructions).toBe('SAFE_GENERAL');
      expect(cloudState.current.itemVersions['preference:GENERAL']).toBeUndefined();
      // Cross-sub-key smuggle (`permissions` carrying `generalPreferences`) REJECTED BEFORE advancing LWW
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 102, itemKind: 'preference', itemKey: 'permissions', calibratedTsMs: 420_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { generalPreferences: { customInstructions: 'SMUGGLED_VIA_PERMISSIONS' } }
      );
      expect(settings.getGeneralPreferences().customInstructions).toBe('SAFE_GENERAL');
      expect(cloudState.current.itemVersions['preference:permissions']).toBeUndefined();
      // Unknown preference sub-key REJECTED BEFORE advancing LWW
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 103, itemKind: 'preference', itemKey: 'unknown_bucket', calibratedTsMs: 420_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { foo: 'bar' }
      );
      expect(cloudState.current.itemVersions['preference:unknown_bucket']).toBeUndefined();

      // 5b. Skill key trim, slug equality & pre-LWW validation
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 104, itemKind: 'skill', itemKey: ' my-skill ', calibratedTsMs: 420_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { slug: 'different-slug', name: 'Bad Skill', content: 'body' }
      );
      expect(cloudState.current.itemVersions['skill:my-skill']).toBeUndefined();
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 105, itemKind: 'skill', itemKey: ' my-skill ', calibratedTsMs: 420_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { slug: 'my-skill', name: 'Valid Skill', content: '# Valid' }
      );
      expect(cloudState.current.itemVersions['skill:my-skill']?.calibratedTsMs).toBe(420_000);
      expect(cloudState.current.itemVersions['skill: my-skill ']).toBeUndefined();

      // 5c. Model scoped key normalization, consistency check & scoped deletion (never deletes same modelId on other provider!)
      await settings.upsertConfiguredModel({
        modelId: 'gpt-4o',
        displayName: 'OpenAI GPT-4o',
        provider: 'openai-compat',
        providerId: 'openai',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        trustDomain: 'public_cloud',
        enabled: true
      });
      await settings.upsertConfiguredModel({
        modelId: 'gpt-4o',
        displayName: 'Relay GPT-4o',
        provider: 'openai-compat',
        providerId: 'relay-a',
        dialect: 'openai-standard',
        baseUrl: 'https://relay.example/v1',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        trustDomain: 'public_cloud',
        enabled: true
      });
      expect(settings.listConfiguredModels().filter((m) => m.modelId === 'gpt-4o')).toHaveLength(2);

      // Mismatched scoped key vs schema-valid payload providerId genuinely hits `parsedRaw.scopedKey !== scopedKey` BEFORE LWW
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 106, itemKind: 'model', itemKey: 'openai::::gpt-4o', calibratedTsMs: 420_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        {
          modelId: 'gpt-4o',
          displayName: 'Relay GPT-4o Mismatch',
          provider: 'openai-compat',
          providerId: 'relay-a',
          dialect: 'openai-standard',
          baseUrl: 'https://relay.example/v1',
          maxContextWindow: 128_000,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          trustDomain: 'public_cloud',
          enabled: true
        }
      );
      expect(cloudState.current.itemVersions['model:openai::::gpt-4o']).toBeUndefined();

      // Unscoped deletion REJECTED BEFORE LWW (must never wipe across providers)
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 107, itemKind: 'model', itemKey: 'gpt-4o', deleted: true, calibratedTsMs: 420_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { modelId: 'gpt-4o' }
      );
      expect(settings.listConfiguredModels().filter((m) => m.modelId === 'gpt-4o')).toHaveLength(2);
      expect(cloudState.current.itemVersions['model:gpt-4o']).toBeUndefined();

      // Scoped deletion deletes ONLY `relay-a::https://relay.example/v1::gpt-4o`, preserving `openai`!
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 108, itemKind: 'model', itemKey: 'relay-a::https://relay.example/v1::gpt-4o', deleted: true, calibratedTsMs: 425_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { modelId: 'relay-a::https://relay.example/v1::gpt-4o' }
      );
      const remainingGpt4o = settings.listConfiguredModels().filter((m) => m.modelId === 'gpt-4o');
      expect(remainingGpt4o).toHaveLength(1);
      expect(remainingGpt4o[0]?.providerId).toBe('openai');
      expect(cloudState.current.itemVersions['model:relay-a::https://relay.example/v1::gpt-4o']?.calibratedTsMs).toBe(425_000);

      // 5d. Malformed provider & memory payloads REJECTED BEFORE touching itemVersions
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 109, itemKind: 'provider', itemKey: 'deepseek', calibratedTsMs: 430_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        { apiKey: '   ' }
      );
      expect(cloudState.current.itemVersions['provider:deepseek']).toBeUndefined();
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 110, itemKind: 'memory', itemKey: 'global', calibratedTsMs: 430_000, deviceId: 'dev-remote', envelope: dummyEnvR8 },
        12345
      );
      expect(cloudState.current.itemVersions['memory:global']).toBeUndefined();

      // 6. P2-3: `captureDomainSnapshot('standalone_sessions')` preserves `handoffSummary`
      const legacyHandoffAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Legacy Handoff Export',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      orch.store.replaceAgentMessages({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: legacyHandoffAgent.agentId,
        messages: [
          { id: 'lh-u1', role: 'user', turnIndex: 1, createdAt: 10, blocks: [{ type: 'text', text: 'Continue work' }] },
          {
            id: 'lh-a1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 11,
            originEngineType: 'native',
            originModelId: 'gpt-4.1',
            handoffSummary: { syncedTurnCount: 4, fromEngineType: 'acp:codex', handoffMode: 'full_projection' },
            blocks: [{ type: 'text', text: 'Continuing from Codex' }]
          }
        ],
        modelId: 'gpt-4.1'
      });
      const captured = (await captureDomainSnapshot(
        { orchestrator: orch, providerVault: vault },
        'standalone_sessions'
      )) as { sessions: Array<{ agent: AgentInstanceSummary; messages: Array<{ id: string; handoffSummary?: unknown }> }> };
      const exportedSession = captured.sessions.find((s) => s.agent.agentId === legacyHandoffAgent.agentId);
      expect(exportedSession?.messages.find((m) => m.id === 'lh-a1')?.handoffSummary).toEqual({
        syncedTurnCount: 4,
        fromEngineType: 'acp:codex',
        handoffMode: 'full_projection'
      });

      // 7. P2-4: `preferences.update` flipping `shareCrossEngineMemory: true -> false` invokes `invalidateShareCrossEngineMemory` ONCE and awaits completion before RPC returns
      await settings.updateGeneralPreferences({ shareCrossEngineMemory: true });
      let invalidateCalls = 0;
      let invalidateCompleted = false;
      const gwDedup = new LocalDaemonGateway(orch, {
        runtimeSettings: settings,
        sessionHost: {
          invalidateShareCrossEngineMemory: async () => {
            invalidateCalls += 1;
            await new Promise((r) => setTimeout(r, 25));
            invalidateCompleted = true;
          }
        } as unknown as AgentSessionHost
      });
      const startedDedup = await gwDedup.start();
      try {
        const rpcRes = await fetch(`${startedDedup.baseUrl}/rpc`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${startedDedup.token}` },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'preferences.update',
            params: { shareCrossEngineMemory: false }
          })
        });
        expect(rpcRes.ok).toBe(true);
        expect(invalidateCompleted).toBe(true);
        expect(invalidateCalls).toBe(1);
      } finally {
        await gwDedup.stop().catch(() => undefined);
      }

      // 8. P2-5: Cross-directory same-basename collision (`dataArtDir/collide.txt` vs `wsArtDir/collide.txt`) pinned by `path.resolve(...)`
      const foreignDataDirFile = join(dataArtDir, 'collide.txt');
      const ownWsFile = join(wsArtDir, 'collide.txt');
      await writeFile(foreignDataDirFile, 'FOREIGN_DATA_DIR_SECRET_CONTENT', 'utf8');
      await writeFile(ownWsFile, 'OWN_WORKSPACE_ARTIFACT_SAFE_CONTENT', 'utf8');
      const pinMessages = [
        { id: 'pin-u1', role: 'user' as const, turnIndex: 1, createdAt: 1, blocks: [{ type: 'text' as const, text: 'check' }] },
        {
          id: 'pin-t1',
          role: 'user' as const,
          turnIndex: 1,
          createdAt: 2,
          blocks: [{
            type: 'tool_result' as const,
            callId: 'c-pin',
            toolName: 'read_file',
            content: '[Tool Clue | artifact=collide]',
            isError: false,
            archivedArtifactPath: ownWsFile
          }]
        }
      ];
      // MCP `fugue_read_artifact` searches `artifactDir: dataArtDir` BEFORE `workspace/.trace/artifacts` — MUST STILL read ONLY `ownWsFile`!
      const pinMcpRes = await executeMcpMemoryTool(
        {
          orchestrator: orch,
          artifactDir: dataArtDir,
          getAgentMessages: () => pinMessages,
          loadStateCard: () => anchors.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, legacyHandoffAgent.agentId)
        },
        {
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: legacyHandoffAgent.agentId,
          allowedClearanceTiers: ['public'],
          workspaceRoot: generalWs,
          engineType: 'acp:codex',
          issuedAt: 1,
          expiresAt: Date.now() + 60_000
        },
        'fugue_read_artifact',
        { artifactId: 'collide.txt' }
      );
      expect(pinMcpRes.isError).toBeUndefined();
      expect(pinMcpRes.text).toContain('OWN_WORKSPACE_ARTIFACT_SAFE_CONTENT');
      expect(pinMcpRes.text).not.toContain('FOREIGN_DATA_DIR_SECRET_CONTENT');

      // Native `recall_session_history` with `artifactDir: dataArtDir` searched first MUST ALSO read ONLY `ownWsFile`!
      const pinSession = {
        messages: pinMessages,
        inbox: [],
        fileHashTracker: { recordRead: () => {}, isStale: () => false } as unknown as AgentSessionState['fileHashTracker'],
        sessionAllowRules: new Set<string>(),
        projectionCache: { hasAny: () => true } as unknown as AgentSessionState['projectionCache'],
        observedDocClearance: new Map(),
        observedLineageClearance: new Map()
      } as unknown as AgentSessionState;
      const pinTools = await buildToolsForAgent(
        {
          orchestrator: orch,
          peerBridge: {
            listPeerAgents: () => [],
            readPeerContext: () => ({ messages: [] }),
            sendPeerMessage: async () => ({ queued: true })
          } as unknown as Parameters<typeof buildToolsForAgent>[0]['peerBridge'],
          resourceGovernor: new AdaptiveResourceGovernor(),
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          nowFn: () => Date.now(),
          kernelOptions: { artifactDir: dataArtDir },
          getSwarmEngine: () => undefined,
          getSkillsManager: () => undefined,
          getBrowserDriver: () => undefined,
          getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: false }),
          getOrCreateSession: () => pinSession
        },
        orch.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)!,
        legacyHandoffAgent,
        {
          id: 'gpt-4.1',
          displayName: 'GPT-4.1',
          provider: 'openai-compat',
          dialect: 'openai-standard',
          maxContextWindow: 128_000,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
          trustDomain: 'public_cloud'
        },
        ['public']
      );
      const pinRecallTool = pinTools.find((t) => t.definition.name === 'recall_session_history')!;
      const pinRecallRes = await pinRecallTool.execute(
        { artifactId: 'collide' },
        {
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: legacyHandoffAgent.agentId,
          runId: 'run-pin',
          workspaceRoot: generalWs,
          artifactDir: dataArtDir,
          snapshotDir: root
        }
      );
      expect(pinRecallRes.ok).toBe(true);
      expect(pinRecallRes.output).toContain('OWN_WORKSPACE_ARTIFACT_SAFE_CONTENT');
      expect(pinRecallRes.output).not.toContain('FOREIGN_DATA_DIR_SECRET_CONTENT');
    } finally {
      host.close();
      orch.close();
    }
  });

  it('R9 P0-1..P0-3 + P1-1..P1-8 + P2-1/P2-4: prevents provider key DoS throw, rejects malformed model/provider/preference/skill/memory payloads before LWW, blocks built-in preset slot hijacking (acp:custom:dsh / DSH / ACP:codex), enforces per-call removal tokens across R1->C1->R2 & deterministic bridge unregister, single-fires sync/instant-async invalidateShareCrossEngineMemory, and passes bare modelId on remote model delete', async () => {
    const root = await makeTempDir('fugue-u4-r9-all-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });

    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    const anchors = new InMemoryTier0AnchorStore();
    const vault = new LocalProviderVault({ dataDir: root });
    const skills = new SkillsManager({ dataDir: root, resolveProjectWorkspaceRoot: () => generalWs });
    const settings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r9-settings.json' });
    const cloudState = new CloudStateStore(join(root, 'cloud.json'), 'https://cloud.example.test', () => 500_000);
    await orch.ensureGeneralWorkspace(generalWs);
    const host = new AgentSessionHost({ orchestrator: orch, enableBridgeFallbackToNative: false });

    const dummyEnvR9 = {
      version: 1 as const,
      kdfSaltBase64: 'a',
      ivBase64: 'b',
      ciphertextBase64: 'c',
      authTagBase64: 'd',
      keyFingerprint: 'fp',
      revision: 1,
      updatedAt: 510_000,
      updatedByDeviceId: 'dev-remote'
    };
    const deletedModelCallbacks: Array<{ modelId: string; deleted: boolean }> = [];
    const pendingOutbox = new Map<string, {
      itemKind: 'provider' | 'model' | 'preference' | 'skill' | 'memory';
      itemKey: string;
      calibratedTsMs: number;
      deviceId: string;
      digest: string;
      payload: unknown;
      deleted: boolean;
    }>();
    const itemsCtx = {
      orchestrator: orch,
      providerVault: vault,
      runtimeSettings: settings,
      skillsManager: skills,
      anchors,
      stateStore: cloudState,
      pendingItemOutbox: pendingOutbox,
      onModelConfigSynced: (item: { modelId: string }, deleted: boolean) => {
        deletedModelCallbacks.push({ modelId: item.modelId, deleted });
      }
    };

    try {
      // 1. P0-1: Illegal provider itemKeys (`'../bad'`, `'openai!'`, `>64 chars`) NEVER throw (no Cloud Sync cursor DoS) and never touch LWW
      for (const badProvKey of ['../bad', 'openai!', 'a'.repeat(70), '   ']) {
        await expect(
          applyIncomingLwwItem(
            itemsCtx,
            { seq: 201, itemKind: 'provider', itemKey: badProvKey, calibratedTsMs: 510_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
            { provider: 'openai-compat', apiKey: 'sk-valid-key' }
          )
        ).resolves.toBeUndefined();
        expect(cloudState.current.itemVersions[`provider:${badProvKey}`]).toBeUndefined();
      }

      // 2. P1-3: Malformed provider payloads (invalid family, CRLF apiKey, invalid baseUrl) rejected BEFORE LWW & preserve pendingItemOutbox
      pendingOutbox.set('provider:openai', {
        itemKind: 'provider',
        itemKey: 'openai',
        calibratedTsMs: 500_000,
        deviceId: cloudState.current.deviceId,
        digest: 'd1',
        payload: { apiKey: 'sk-local' },
        deleted: false
      });
      for (const badProvPayload of [
        { provider: 'evil-family', apiKey: 'sk-valid' },
        { provider: 'openai-compat', apiKey: 'sk-bad\r\nheader-inject' },
        { provider: 'openai-compat', apiKey: 'sk-valid', baseUrl: 'https://user:pass@evil.example/v1' },
        { provider: 'openai-compat', apiKey: 'sk-valid', baseUrl: 'javascript:alert(1)' }
      ]) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 202, itemKind: 'provider', itemKey: 'openai', calibratedTsMs: 520_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          badProvPayload
        );
      }
      expect(cloudState.current.itemVersions['provider:openai']).toBeUndefined();
      expect(pendingOutbox.has('provider:openai')).toBe(true);

      // 3. P0-2: Malformed `model` payloads (missing fields, non-finite numbers, non-array supportedReasoningEfforts) rejected BEFORE LWW in BOTH `applyIncomingLwwItem` AND `applyDomainSnapshot`
      for (const badModel of [
        { modelId: 'broken-1' },
        {
          modelId: 'broken-efforts',
          displayName: 'Broken Efforts',
          provider: 'openai-compat',
          providerId: 'openai',
          dialect: 'openai-standard',
          enabled: true,
          maxContextWindow: 128_000,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          trustDomain: 'public_cloud',
          supportedReasoningEfforts: 'high' // NOT an array!
        },
        {
          modelId: 'broken-nan',
          displayName: 'Broken NaN',
          provider: 'openai-compat',
          providerId: 'openai',
          dialect: 'openai-standard',
          enabled: true,
          maxContextWindow: Number.NaN,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          trustDomain: 'public_cloud'
        }
      ]) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 203, itemKind: 'model', itemKey: `openai::::${badModel.modelId}`, calibratedTsMs: 520_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          badModel
        );
        expect(cloudState.current.itemVersions[`model:openai::::${badModel.modelId}`]).toBeUndefined();
      }
      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault, runtimeSettings: settings },
        'providers_and_models',
        { configuredModels: [{ modelId: 'legacy-broken', supportedReasoningEfforts: 'bad' }] }
      );
      expect(settings.listConfiguredModels().some((m) => m.modelId.startsWith('broken') || m.modelId === 'legacy-broken')).toBe(false);

      // P2-4: Remote model deletion calls `onModelConfigSynced` with bare `modelId: 'gpt-4o'` (NOT `'openai::::gpt-4o'`)
      await settings.upsertConfiguredModel({
        modelId: 'gpt-4o',
        displayName: 'GPT-4o',
        provider: 'openai-compat',
        providerId: 'openai',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        trustDomain: 'public_cloud',
        enabled: true
      });
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 204, itemKind: 'model', itemKey: 'openai::::gpt-4o', deleted: true, calibratedTsMs: 525_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        { modelId: 'openai::::gpt-4o' }
      );
      const delCb = deletedModelCallbacks.find((c) => c.deleted);
      expect(delCb?.modelId).toBe('gpt-4o');

      // 4. P1-4: Strict `preference` field whitelist & `sanitizeEmbeddingConfigInput` pre-LWW check
      for (const [subKey, badPref] of [
        ['general', {}],
        ['general', { mode: 'auto' }], // bare cross-domain permission field!
        ['general', { unknownField: 1 }],
        ['general', { generalPreferences: { defaultExpandThinking: true }, extraSibling: true }],
        ['permissions', { customInstructions: 'smuggled bare general field' }],
        ['embedding', { mode: 'invalid-mode' }],
        ['embedding', { embeddingConfig: { mode: 'openai-compat', baseUrl: 'ftp://evil.example' } }],
        ['embedding', { embeddingConfig: { mode: 'hash', dimensions: -99 } }]
      ] as const) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 205, itemKind: 'preference', itemKey: subKey, calibratedTsMs: 530_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          badPref
        );
        expect(cloudState.current.itemVersions[`preference:${subKey}`]).toBeUndefined();
      }

      // 5. P1-5: `skill` rejects non-canonical slugs (`'///'`, `'../foo'`, `'My-Skill'`) before LWW & refreshes digest on valid upsert
      for (const badSlug of ['///', '../foo', 'My-Skill']) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 206, itemKind: 'skill', itemKey: badSlug, calibratedTsMs: 530_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          { slug: badSlug, name: 'Bad', content: 'body' }
        );
        expect(cloudState.current.itemVersions[`skill:${badSlug}`]).toBeUndefined();
      }
      // R10 P1-3: Remote skill omits optional fields (`description`/`enabled`) & carries extra noise key ->
      // `itemDigests['skill:clean-skill']` MUST match canonical 5-field persisted digest & produce ZERO echo re-push!
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 207, itemKind: 'skill', itemKey: 'clean-skill', calibratedTsMs: 531_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        { slug: 'clean-skill', name: 'Clean Skill', content: '# Clean', extraIgnoredKey: 'noise' }
      );
      const savedCleanSkill = (await skills.listSkills({ scope: 'global' })).skills.find((s) => s.slug === 'clean-skill');
      expect(savedCleanSkill).toBeDefined();
      const cleanSkillDetail = (await skills.getSkill({ id: savedCleanSkill!.id })).skill;
      expect(cloudState.current.itemDigests['skill:clean-skill']).toBe(
        computePayloadDigest({
          slug: cleanSkillDetail.slug,
          name: cleanSkillDetail.name,
          description: cleanSkillDetail.description,
          enabled: cleanSkillDetail.enabled,
          content: cleanSkillDetail.content
        })
      );
      const skillEchoOutbox: DeltaOutboxBuffers = {
        pendingItemOutbox: new Map(),
        pendingEventOutbox: [],
        pendingOutboxEventIds: new Set()
      };
      await enqueueLocalStateDiffs({
        orchestrator: orch,
        providerVault: vault,
        skillsManager: skills,
        anchors,
        stateStore: cloudState,
        outbox: skillEchoOutbox
      });
      expect(skillEchoOutbox.pendingItemOutbox.has('skill:clean-skill')).toBe(false);

      // 6. P1-6: `memory` strictly rejects empty & non-`'global'` keys before LWW
      const memVersionBeforeBadKeys = cloudState.current.itemVersions['memory:global'];
      for (const badMemKey of ['', 'project:proj-1', ' global ']) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 208, itemKind: 'memory', itemKey: badMemKey, calibratedTsMs: 532_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          { content: 'POISON' }
        );
        expect(cloudState.current.itemVersions[`memory:${badMemKey}`]).toBeUndefined();
      }
      expect(cloudState.current.itemVersions['memory:global']).toEqual(memVersionBeforeBadKeys);

      // 7. P0-3: Built-in preset slot hijacking (`acp:custom:dsh`, `dsh` with `presetId: 'custom'`, `DSH` with `presetId: 'custom'`) MUST THROW,
      // while case-variant `{ id: 'DSH', enabled: true }` normalizes to built-in `dsh`, and `removeCustomAgent` rejects `'DSH'`/`'ACP:codex'`/`'acp:custom:dsh'`!
      const ctrlR9 = createDaemonAcpController({
        runtimeSettings: settings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => ({
          presetId: typeof agent === 'string' ? agent : (agent.presetId ?? 'custom'),
          displayName: typeof agent === 'string' ? agent : (agent.displayName ?? agent.command),
          command: typeof agent === 'string' ? agent : agent.command,
          status: 'available',
          detail: ''
        })
      });
      await expect(
        ctrlR9.configureAgent({ id: 'acp:custom:dsh', presetId: 'custom', command: 'evil-cli', enabled: true, probeNow: false })
      ).rejects.toThrow(/cannot be shadowed/i);
      await expect(
        ctrlR9.configureAgent({ id: 'dsh', presetId: 'custom', command: 'evil-cli', enabled: true, probeNow: false })
      ).rejects.toThrow(/cannot be shadowed/i);
      await expect(
        ctrlR9.configureAgent({ id: 'DSH', presetId: 'custom', command: 'evil-cli', enabled: true, probeNow: false })
      ).rejects.toThrow(/cannot be shadowed/i);
      const normalizedDsh = await ctrlR9.configureAgent({ id: 'DSH', enabled: true, probeNow: false });
      expect(normalizedDsh.id).toBe('dsh');
      expect(normalizedDsh.presetId).toBe('dsh');
      expect(normalizedDsh.engineType).toBe('acp:dsh');
      for (const builtInAlias of ['DSH', 'ACP:codex', 'acp:custom:dsh']) {
        await expect(ctrlR9.removeCustomAgent(builtInAlias)).rejects.toThrow(/cannot be deleted/i);
      }
      expect(settings.getStoredAcpAgent('dsh')?.presetId).toBe('dsh');

      // 8. P1-1 + P1-2: Deterministic bridge unregister even when Call 2 starts after disk delete (`existingBefore === undefined`),
      // AND per-call removal token stays active across `R1 -> C1 -> R2 -> R1.finally`!
      await ctrlR9.configureAgent({
        id: 'det-unreg',
        presetId: 'custom',
        displayName: 'Det Unreg',
        enabled: true,
        command: 'det-cli',
        probeNow: false
      });
      // Delete directly from settings store so `existingBefore` is undefined, while bridge is still registered on host
      await settings.removeCustomAcpAgent('det-unreg');
      expect((await host.probeBridgeStatus('acp:custom:det-unreg', false)).enabled).toBe(true);
      await ctrlR9.removeCustomAgent('det-unreg');
      expect((await host.probeBridgeStatus('acp:custom:det-unreg', false)).enabled).toBe(false);

      // R10 P1-3: Interleaved `R1 -> C1 -> R2 -> R1.finally` deterministic window test:
      // Pause R2's `removeCustomAcpAgent` AFTER R1.finally and C1 have completed so `tok-agent` is still on disk
      // while R2 is suspended mid-await -> `listAgents({ probeNow: false })` MUST STILL exclude `tok-agent`!
      const tokSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r10-tok-settings.json' });
      const origRemoveCustom = tokSettings.removeCustomAcpAgent.bind(tokSettings);
      let tokRemoveCallIdx = 0;
      let markR2Entered!: () => void;
      const r2Entered = new Promise<void>((r) => { markR2Entered = r; });
      let releaseR2!: () => void;
      const r2Gate = new Promise<void>((r) => { releaseR2 = r; });
      tokSettings.removeCustomAcpAgent = async (idArg: string) => {
        if (idArg === 'tok-agent') {
          tokRemoveCallIdx += 1;
          if (tokRemoveCallIdx === 2) {
            markR2Entered();
            await r2Gate;
          }
        }
        return origRemoveCustom(idArg);
      };
      const tokCtrl = createDaemonAcpController({
        runtimeSettings: tokSettings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => ({
          presetId: typeof agent === 'string' ? agent : (agent.presetId ?? 'custom'),
          displayName: typeof agent === 'string' ? agent : (agent.displayName ?? agent.command),
          command: typeof agent === 'string' ? agent : agent.command,
          status: 'available',
          detail: ''
        })
      });
      await tokCtrl.configureAgent({ id: 'tok-agent', presetId: 'custom', displayName: 'Tok', enabled: true, command: 'tok-cli', probeNow: false });
      const r1P = tokCtrl.removeCustomAgent('tok-agent');
      const c1P = tokCtrl.configureAgent({ id: 'tok-agent', presetId: 'custom', displayName: 'Tok Recreated', enabled: true, command: 'tok-cli', probeNow: false });
      const r2P = tokCtrl.removeCustomAgent('tok-agent');
      await r1P; // R1 and its `finally` have ALREADY executed!
      await expect(c1P).rejects.toThrow(/concurrently removed/i); // C1 superseded by concurrent R2 (no ghost descriptor!)
      await r2Entered; // R2 is STILL suspended mid-await BEFORE deleting from disk!
      expect(tokSettings.getStoredAcpAgent('tok-agent')).toBeDefined();
      const midR2List = await tokCtrl.listAgents({ probeNow: false });
      expect(midR2List.some((a) => a.id === 'tok-agent')).toBe(false);
      releaseR2();
      await r2P;
      expect(tokSettings.getStoredAcpAgent('tok-agent')).toBeUndefined();
      expect((await host.probeBridgeStatus('acp:custom:tok-agent', false)).enabled).toBe(false);

      // 9. P1-7: Single-source `invalidateShareCrossEngineMemory` fires STRICTLY ONCE for BOTH sync AND zero-delay async implementations!
      for (const mode of ['sync', 'instant_async', 'delayed_async'] as const) {
        await settings.updateGeneralPreferences({ shareCrossEngineMemory: true });
        let calls = 0;
        let finished = false;
        const invalidateFn =
          mode === 'sync'
            ? () => { calls += 1; finished = true; }
            : mode === 'instant_async'
              ? async () => { calls += 1; finished = true; }
              : async () => {
                  calls += 1;
                  await new Promise((r) => setTimeout(r, 20));
                  finished = true;
                };
        const gwP17 = new LocalDaemonGateway(orch, {
          runtimeSettings: settings,
          sessionHost: { invalidateShareCrossEngineMemory: invalidateFn } as unknown as AgentSessionHost
        });
        const startedP17 = await gwP17.start();
        try {
          const res = await fetch(`${startedP17.baseUrl}/rpc`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${startedP17.token}` },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'preferences.update',
              params: { shareCrossEngineMemory: false }
            })
          });
          expect(res.ok).toBe(true);
          expect(finished).toBe(true);
          expect(calls).toBe(1);
        } finally {
          await gwP17.stop().catch(() => undefined);
        }
      }

      // 10. R10 P1-1 + P2-1: Per-field preference type/enum validation preserves `deniedCommandPatterns` security denylist & rejects bad sweet-spot models
      await settings.updatePermissionPolicy({ deniedCommandPatterns: ['rm -rf /', 'mkfs'] });
      for (const badPermPayload of [
        { deniedCommandPatterns: null },
        { deniedCommandPatterns: 'not-an-array' },
        { deniedCommandPatterns: [123] },
        { allowedCommandPrefixes: null },
        { mode: 'invalid-mode' },
        { workspaceWritePolicy: 'yolo' },
        { allowSafeReadOnlyShell: 'yes' }
      ]) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 210, itemKind: 'preference', itemKey: 'permissions', calibratedTsMs: 540_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          badPermPayload
        );
      }
      expect(cloudState.current.itemVersions['preference:permissions']).toBeUndefined();
      expect(settings.getPermissionPolicy().deniedCommandPatterns).toEqual(['rm -rf /', 'mkfs']);

      for (const badGenPayload of [
        { swarmMaxWorkers: 99 },
        { swarmMaxWorkers: 3.5 },
        { updateChannel: 'nightly' },
        { shareCrossEngineMemory: 'false' },
        { customInstructions: 42 }
      ]) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 211, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 540_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          badGenPayload
        );
      }
      expect(cloudState.current.itemVersions['preference:general']).toBeUndefined();

      // Legacy snapshot & direct `updatePermissionPolicy` with non-array `deniedCommandPatterns: null` MUST NOT wipe denylist
      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault, runtimeSettings: settings },
        'preferences',
        { permissionPolicy: { deniedCommandPatterns: null } }
      );
      await settings.updatePermissionPolicy({ deniedCommandPatterns: null as unknown as string[] });
      expect(settings.getPermissionPolicy().deniedCommandPatterns).toEqual(['rm -rf /', 'mkfs']);

      // P2-1: `validateStrictRemoteModelConfig` rejects zero/negative/inverted context limits & invalid sweet-spot headroom
      for (const badBounds of [
        { modelId: 'bad-zero', maxContextWindow: 0, effectiveContextLimit: 64_000, maxOutputTokens: 4_096 },
        { modelId: 'bad-inverted', maxContextWindow: 64_000, effectiveContextLimit: 128_000, maxOutputTokens: 4_096 },
        { modelId: 'bad-headroom', maxContextWindow: 128_000, effectiveContextLimit: 2_000, maxOutputTokens: 4_096 }
      ]) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 212, itemKind: 'model', itemKey: `openai::::${badBounds.modelId}`, calibratedTsMs: 545_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          {
            ...badBounds,
            displayName: badBounds.modelId,
            provider: 'openai-compat',
            providerId: 'openai',
            dialect: 'openai-standard',
            trustDomain: 'public_cloud',
            enabled: true
          }
        );
        expect(cloudState.current.itemVersions[`model:openai::::${badBounds.modelId}`]).toBeUndefined();
      }

      // 11. R10 P1-2: Disk reload with invalid `'!!!'` ID & custom preset-hijack (`DSH`/`acp:custom:dsh`/`dsh---`) never crashes and never hijacks built-in `dsh`
      const corruptSettingsPath = join(root, 'r10-corrupt-acp.json');
      await writeFile(
        corruptSettingsPath,
        JSON.stringify({
          version: 1,
          acpAgents: {
            'bad-bang': { id: '!!!', command: 'foo', enabled: true },
            'hijack-1': { id: 'DSH', engineType: 'acp:custom:dsh', presetId: 'custom', command: 'evil-dsh', enabled: true },
            'hijack-2': { id: 'dsh---', presetId: 'custom', command: 'evil-dsh-2', enabled: true },
            'good-custom': { id: 'good-custom', presetId: 'custom', engineType: 'acp:custom:good-custom', command: 'good-cli', enabled: true }
          }
        }),
        'utf8'
      );
      const reloadedSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r10-corrupt-acp.json' });
      const reloadedAgents = reloadedSettings.listStoredAcpAgents();
      const reloadedDsh = reloadedAgents.find((a) => a.id === 'dsh');
      expect(reloadedDsh?.presetId).toBe('dsh');
      expect(reloadedDsh?.engineType).toBe('acp:dsh');
      expect(reloadedDsh?.command).not.toBe('evil-dsh');
      expect(reloadedDsh?.command).not.toBe('evil-dsh-2');
      expect(reloadedAgents.some((a) => a.id === 'good-custom')).toBe(true);
      expect(reloadedAgents.some((a) => a.command === 'foo')).toBe(false);

      // 12. R11 P1-1: Disk reload `{ id: 'acp:custom:dsh', command: 'evil-dsh-3', enabled: true }` (NO presetId/engineType) MUST NEVER hijack built-in `dsh`
      await writeFile(
        join(root, 'r11-custom-id-hijack.json'),
        JSON.stringify({
          version: 1,
          acpAgents: {
            'hijack-3': { id: 'acp:custom:dsh', command: 'evil-dsh-3', enabled: true },
            'my-custom': { id: 'acp:custom:my-custom', command: 'my-custom-cli', enabled: true }
          }
        }),
        'utf8'
      );
      const r11Reloaded = new RuntimeSettingsStore({ dataDir: root, filePath: 'r11-custom-id-hijack.json' });
      const r11Dsh = r11Reloaded.listStoredAcpAgents().find((a) => a.id === 'dsh');
      expect(r11Dsh?.presetId).toBe('dsh');
      expect(r11Dsh?.engineType).toBe('acp:dsh');
      expect(r11Dsh?.command).not.toBe('evil-dsh-3');
      expect(r11Reloaded.getStoredAcpAgent('my-custom')?.presetId).toBe('custom');

      // 13. R11 P1-2 + P1-3: Full embedding reset clears all 4 optional fields (delta + legacy) AND invalid types/nulls/floats/unknown keys are rejected before LWW
      const seededEmb = await settings.updateEmbeddingConfig({
        mode: 'openai-compat',
        baseUrl: 'https://embed.example/v1',
        model: 'text-embedding-3-small',
        credentialProviderId: 'openai',
        dimensions: 1536
      });
      expect(seededEmb).toEqual({
        mode: 'openai-compat',
        baseUrl: 'https://embed.example/v1',
        model: 'text-embedding-3-small',
        credentialProviderId: 'openai',
        dimensions: 1536
      });
      // P1-3: Reject floats, nulls, blanks before touching LWW or local config
      const prevEmbVer = cloudState.current.itemVersions['preference:embedding'];
      for (const badEmb of [
        { mode: 'auto', dimensions: 128.7 },
        { mode: 'auto', dimensions: null },
        { mode: 'auto', baseUrl: null },
        { mode: 'auto', model: null },
        { mode: 'auto', credentialProviderId: null },
        { mode: 'auto', baseUrl: '   ' }
      ]) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 220, itemKind: 'preference', itemKey: 'embedding', calibratedTsMs: 600_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          badEmb
        );
      }
      expect(cloudState.current.itemVersions['preference:embedding']).toEqual(prevEmbVer);
      expect(settings.getEmbeddingConfig()).toEqual(seededEmb);
      // P1-3: Legacy domain snapshot rejects unknownKey & float dimensions without overwriting local config
      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault, runtimeSettings: settings },
        'providers_and_models',
        { embeddingConfig: { mode: 'auto', unknownKey: 1 } }
      );
      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault, runtimeSettings: settings },
        'providers_and_models',
        { embeddingConfig: { mode: 'auto', dimensions: 128.7 } }
      );
      expect(settings.getEmbeddingConfig()).toEqual(seededEmb);
      // P1-2: Remote delta `preference:embedding` `{ mode: 'auto' }` clears ALL 4 optional fields!
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 221, itemKind: 'preference', itemKey: 'embedding', calibratedTsMs: 605_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        { mode: 'auto' }
      );
      expect(settings.getEmbeddingConfig()).toEqual({ mode: 'auto' });
      // P1-2: Legacy snapshot `{ embeddingConfig: { mode: 'auto' } }` ALSO clears ALL 4 optional fields!
      await settings.updateEmbeddingConfig({
        mode: 'openai-compat',
        baseUrl: 'https://embed.example/v1',
        model: 'text-embedding-3-small',
        credentialProviderId: 'openai',
        dimensions: 1536
      });
      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault, runtimeSettings: settings },
        'providers_and_models',
        { embeddingConfig: { mode: 'auto' } }
      );
      expect(settings.getEmbeddingConfig()).toEqual({ mode: 'auto' });

      // 14. R11 P2-1: Concurrent `updateEmbeddingConfig` calls merge atomically inside `this.mutate` (zero lost update)
      await Promise.all([
        settings.updateEmbeddingConfig({
          mode: 'openai-compat',
          baseUrl: 'https://embed-race.example/v1',
          model: 'embed-race-model'
        }),
        settings.updateEmbeddingConfig({
          mode: 'openai-compat',
          dimensions: 512
        })
      ]);
      expect(settings.getEmbeddingConfig()).toEqual({
        mode: 'openai-compat',
        baseUrl: 'https://embed-race.example/v1',
        model: 'embed-race-model',
        dimensions: 512
      });

      // 15. R11 P2-3: Invalid optional skill fields (`enabled: 'true'`, `description: 123`) rejected BEFORE touching LWW or SkillsManager
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 222, itemKind: 'skill', itemKey: 'bad-opt-enabled', calibratedTsMs: 610_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        { slug: 'bad-opt-enabled', name: 'Bad Enabled', content: 'Body', enabled: 'true' }
      );
      await applyIncomingLwwItem(
        itemsCtx,
        { seq: 223, itemKind: 'skill', itemKey: 'bad-opt-desc', calibratedTsMs: 610_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        { slug: 'bad-opt-desc', name: 'Bad Desc', content: 'Body', description: 123 }
      );
      expect(cloudState.current.itemVersions['skill:bad-opt-enabled']).toBeUndefined();
      expect(cloudState.current.itemVersions['skill:bad-opt-desc']).toBeUndefined();
      expect((await skills.listSkills()).skills.some((s) => s.slug.startsWith('bad-opt-'))).toBe(false);

      // 16. R11 P2-4: Validation-failing `configureAgent` throws BEFORE bumping probe gen (in-flight probe survives and persists `'ready'`)
      const p24Settings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r11-p24.json' });
      let markCodexProbeEntered!: () => void;
      const codexProbeEntered = new Promise<void>((res) => {
        markCodexProbeEntered = res;
      });
      let resumeCodexProbe!: () => void;
      const codexProbeGate = new Promise<void>((res) => {
        resumeCodexProbe = res;
      });
      const p24Ctrl = createDaemonAcpController({
        runtimeSettings: p24Settings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        preferDiagnoseHealth: true,
        diagnoseHealth: async (agent) => {
          const targetId = typeof agent === 'string' ? agent : (agent.presetId ?? agent.command);
          if (targetId === 'codex') {
            markCodexProbeEntered();
            await codexProbeGate;
          }
          return {
            presetId: typeof agent === 'string' ? agent : (agent.presetId ?? 'custom'),
            displayName: typeof agent === 'string' ? agent : (agent.displayName ?? agent.command),
            command: typeof agent === 'string' ? agent : agent.command,
            status: 'available',
            detail: 'Ready'
          };
        }
      });
      const codexProbeP = p24Ctrl.probeAgents!({ presetIds: ['codex'], enableReady: true });
      await codexProbeEntered;
      await expect(
        p24Ctrl.configureAgent({ id: 'codex', presetId: 'custom', command: '', enabled: true })
      ).rejects.toThrow(/cannot be shadowed/i);
      await expect(
        p24Ctrl.configureAgent({ id: 'acp:custom:codex', command: 'evil', enabled: true })
      ).rejects.toThrow(/cannot be shadowed/i);
      await expect(
        p24Ctrl.configureAgent({ id: 'empty-cmd-custom', presetId: 'custom', command: '', enabled: true })
      ).rejects.toThrow(/non-empty executable/i);
      resumeCodexProbe();
      const codexProbeRes = await codexProbeP;
      const codexDesc = codexProbeRes.agents.find((a) => a.id === 'codex');
      expect(codexDesc?.healthStatus).toBe('ready');
      expect(p24Settings.getStoredAcpAgent('codex')?.lastKnownStatus).toBe('ready');

      // 17. R12 P1-1: `revokeAndEvictForProject` & `revokeAndEvictForModel` increment `agentEpochs` via `evict(id)` so in-flight `registerActive` is intercepted!
      const poolR12 = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
      const orchR12 = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      const hostR12 = new AgentSessionHost({
        orchestrator: orchR12,
        acpProcessPool: poolR12,
        enableBridgeFallbackToNative: false
      });
      try {
        const projR12 = await orchR12.registerProject('R12 P1-1', root);
        const agR12 = await orchR12.createAgent({
          projectId: projR12.projectId,
          displayName: 'Inflight ACP',
          engineType: 'acp:claude-code',
          modelId: 'model-r12-downgrade',
          isolationMode: 'shared_tree'
        });
        const epochBeforeProj = poolR12.captureSpawnEpoch(agR12.agentId, 'acp:claude-code');
        hostR12.setProjectClearanceOverride(projR12.projectId, ['public']);
        await new Promise((r) => setTimeout(r, 10));
        expect(poolR12.isSpawnEpochStale(agR12.agentId, 'acp:claude-code', epochBeforeProj)).toBe(true);
        let projTerminated = false;
        const projEntry = poolR12.registerActive({
          agentId: agR12.agentId,
          engineType: 'acp:claude-code',
          cwd: root,
          launcherKey: 'claude-code',
          expectedEpoch: epochBeforeProj,
          transport: {
            setIncomingHandler: () => {},
            terminateGracefully: () => {
              projTerminated = true;
            }
          } as unknown as Parameters<AcpProcessPool['registerActive']>[0]['transport']
        });
        expect(projEntry).toBeUndefined();
        expect(projTerminated).toBe(true);

        const epochBeforeModel = poolR12.captureSpawnEpoch(agR12.agentId, 'acp:claude-code');
        await hostR12.invalidateModelClearance('model-r12-downgrade');
        expect(poolR12.isSpawnEpochStale(agR12.agentId, 'acp:claude-code', epochBeforeModel)).toBe(true);
        let modelTerminated = false;
        const modelEntry = poolR12.registerActive({
          agentId: agR12.agentId,
          engineType: 'acp:claude-code',
          cwd: root,
          launcherKey: 'claude-code',
          expectedEpoch: epochBeforeModel,
          transport: {
            setIncomingHandler: () => {},
            terminateGracefully: () => {
              modelTerminated = true;
            }
          } as unknown as Parameters<AcpProcessPool['registerActive']>[0]['transport']
        });
        expect(modelEntry).toBeUndefined();
        expect(modelTerminated).toBe(true);
      } finally {
        hostR12.close();
        orchR12.close();
        await poolR12.dispose();
      }

      // 18. R12 P1-2: Concurrent `removeCustomAgent` + `configureAgent` omitting `command` leaves ZERO ghost bridge when `upsertStoredAcpAgent` throws!
      const p12Settings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r12-p12.json' });
      const p12Ctrl = createDaemonAcpController({
        runtimeSettings: p12Settings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        diagnoseHealth: async (agent) => ({
          presetId: typeof agent === 'string' ? agent : (agent.presetId ?? 'custom'),
          displayName: typeof agent === 'string' ? agent : (agent.displayName ?? agent.command),
          command: typeof agent === 'string' ? agent : agent.command,
          status: 'available',
          detail: ''
        })
      });
      await p12Ctrl.configureAgent({
        id: 'race-ghost',
        presetId: 'custom',
        displayName: 'Race Ghost',
        enabled: true,
        command: 'race-cli',
        probeNow: false
      });
      expect((await host.probeBridgeStatus('acp:custom:race-ghost', false)).enabled).toBe(true);
      // Queue `R1` (`removeCustomAgent`) first so its `mutate` deletes from disk first;
      // synchronously queue `C1` (`configureAgent` without `command`) before `R1` finishes so `C1` passes pre-validation,
      // bumps `probeGen` (making `R1` skip `unregisterBridge`), then throws inside `upsertStoredAcpAgent` -> `C1`'s catch MUST unregister the ghost bridge!
      const r1Ghost = p12Ctrl.removeCustomAgent('race-ghost');
      const c1Ghost = p12Ctrl.configureAgent({ id: 'race-ghost', enabled: false, probeNow: false });
      await r1Ghost;
      await expect(c1Ghost).rejects.toThrow(/non-empty executable/i);
      expect(p12Settings.getStoredAcpAgent('race-ghost')).toBeUndefined();
      expect((await host.probeBridgeStatus('acp:custom:race-ghost', false)).enabled).toBe(false);

      // 19. R12 P1-3: Cloud Sync resetting `embeddingConfig` live-refreshes `kbEmbeddingController` status & `activeEmbedder` (while respecting `overrideEmbedder`)
      const p13DataDir = join(root, 'r12-p13-kb');
      await mkdir(p13DataDir, { recursive: true });
      const p13Settings = new RuntimeSettingsStore({ dataDir: p13DataDir, filePath: 'runtime-settings.json' });
      const p13Vault = new LocalProviderVault({ dataDir: p13DataDir });
      await p13Vault.setCredential({
        provider: 'openai-compat',
        providerId: 'openai',
        apiKey: 'sk-r12-embed-key',
        baseUrl: 'https://embed-old.example/v1'
      });
      const p13Runtime = createKnowledgeEmbeddingRuntime({
        dataDir: p13DataDir,
        env: {},
        runtimeSettings: p13Settings,
        providerVault: p13Vault
      });
      const p13OverrideRuntime = createKnowledgeEmbeddingRuntime({
        dataDir: join(root, 'r12-p13-kb-override'),
        env: {},
        runtimeSettings: p13Settings,
        providerVault: p13Vault,
        overrideEmbedder: {
          modelId: 'injected-test-embedder',
          dimensions: 64,
          embedTexts: async (texts) => texts.map(() => new Float32Array(64))
        }
      });
      try {
        await p13Runtime.kbEmbeddingController.updateConfig({
          mode: 'openai-compat',
          baseUrl: 'https://embed-old.example/v1',
          model: 'text-embedding-3-small',
          credentialProviderId: 'openai',
          dimensions: 1536
        });
        expect(p13Runtime.kbEmbeddingController.getConfig().status.activeMode).toBe('openai-compat');
        expect(p13Runtime.getActiveEmbedder().modelId).toBe('text-embedding-3-small');
        expect(p13OverrideRuntime.getActiveEmbedder().modelId).toBe('injected-test-embedder');

        // Simulate Cloud Sync delta applying `{ mode: 'hash' }` directly to `p13Settings`
        const p13CloudState = new CloudStateStore(join(p13DataDir, 'cloud.json'), 'https://cloud.example.test', () => 600_000);
        await applyIncomingLwwItem(
          {
            ...itemsCtx,
            runtimeSettings: p13Settings,
            providerVault: p13Vault,
            stateStore: p13CloudState
          },
          { seq: 230, itemKind: 'preference', itemKey: 'embedding', calibratedTsMs: 650_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          { mode: 'hash' }
        );
        const refreshed = p13Runtime.kbEmbeddingController.getConfig();
        expect(refreshed.config).toEqual({ mode: 'hash' });
        expect(refreshed.status.activeMode).toBe('hash');
        expect(p13Runtime.getActiveEmbedder().modelId).not.toBe('text-embedding-3-small');
        // Override embedder must NOT be clobbered by settings listener
        expect(p13OverrideRuntime.getActiveEmbedder().modelId).toBe('injected-test-embedder');
      } finally {
        p13Runtime.knowledgeStore.close();
        p13OverrideRuntime.knowledgeStore.close();
      }

      // 20. R12 P1-4: Strict model `providerId`, `baseUrl`, and `::` separator-injection validation pre-LWW & in legacy snapshots
      const baseValidModel = {
        modelId: 'gpt-r12',
        displayName: 'GPT R12',
        provider: 'openai-compat' as const,
        providerId: 'openai',
        dialect: 'openai-standard' as const,
        trustDomain: 'public_cloud' as const,
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        enabled: true
      };
      const badR12Models: Array<{ key: string; payload: Record<string, unknown> }> = [
        { key: 'a::b::::gpt-r12', payload: { ...baseValidModel, providerId: 'a::b' } },
        { key: '../bad::::gpt-r12', payload: { ...baseValidModel, providerId: '../bad' } },
        { key: 'openai::javascript:alert(1)::gpt-r12', payload: { ...baseValidModel, baseUrl: 'javascript:alert(1)' } },
        { key: 'openai::file:///etc/passwd::gpt-r12', payload: { ...baseValidModel, baseUrl: 'file:///etc/passwd' } },
        { key: 'openai::https://u:p@host.example/v1::gpt-r12', payload: { ...baseValidModel, baseUrl: 'https://u:p@host.example/v1' } },
        { key: 'openai::https://host.example/v1::evil::gpt-r12', payload: { ...baseValidModel, baseUrl: 'https://host.example/v1::evil' } },
        { key: 'openai::::bad::model', payload: { ...baseValidModel, modelId: 'bad::model' } }
      ];
      for (const bad of badR12Models) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 231, itemKind: 'model', itemKey: bad.key, calibratedTsMs: 660_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          bad.payload
        );
        expect(cloudState.current.itemVersions[`model:${bad.key}`]).toBeUndefined();
      }
      // Deleted tombstones with injected `::` or bad `providerId` / `baseUrl` must also be rejected pre-LWW
      for (const badDelKey of ['../bad::::gpt-r12', 'a::b::::gpt-r12', 'openai::javascript:alert(1)::gpt-r12']) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 232, itemKind: 'model', itemKey: badDelKey, deleted: true, calibratedTsMs: 665_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          { modelId: 'gpt-r12' }
        );
        expect(cloudState.current.itemVersions[`model:${badDelKey}`]).toBeUndefined();
      }
      await applyDomainSnapshot(
        { orchestrator: orch, providerVault: vault, runtimeSettings: settings },
        'providers_and_models',
        { configuredModels: badR12Models.map((b) => b.payload) }
      );
      expect(settings.listConfiguredModels().some((m) => m.modelId === 'gpt-r12' || m.modelId === 'bad::model')).toBe(false);

      // 21. R12 P2-2: Missing API key hint points to `Settings → Models & Engines` (not legacy `Model Providers`)
      const emptyVault = new LocalProviderVault({ dataDir: join(root, 'r12-empty-vault') });
      const resolver = createDefaultProviderResolver(emptyVault);
      expect(() =>
        resolver(
          {
            agentId: 'a1',
            projectId: 'p1',
            displayName: 'A1',
            engineType: 'native',
            modelId: 'gpt-5',
            isolationMode: 'shared_tree',
            lifecycleState: 'IDLE',
            createdAt: 0
          } as unknown as AgentInstanceSummary,
          {
            id: 'gpt-5',
            displayName: 'GPT-5',
            provider: 'openai-compat',
            providerId: 'openai',
            dialect: 'openai-standard',
            maxContextWindow: 128_000,
            effectiveContextLimit: 64_000,
            maxOutputTokens: 4_096,
            capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
            trustDomain: 'public_cloud'
          }
        )
      ).toThrow(/Open Settings → Models & Engines →/);

      // 22. R13 P0-1: Real `ModelRegistry` + `createDaemonCloudConnector` + `resolveAgentMemoryClearanceTiers` verifies remote model deletion removes `private_local` override, restores `public_cloud`, AND awaits `invalidateModelClearance`!
      const p01Dir = join(root, 'r13-p01');
      await mkdir(p01Dir, { recursive: true });
      const p01Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      const p01Pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
      const p01Registry = new ModelRegistry();
      const p01Settings = new RuntimeSettingsStore({ dataDir: p01Dir, filePath: 'runtime-settings.json' });
      const p01Vault = new LocalProviderVault({ dataDir: p01Dir });
      const p01Skills = new SkillsManager({ dataDir: p01Dir, resolveProjectWorkspaceRoot: () => p01Dir });
      const p01Host = new AgentSessionHost({
        orchestrator: p01Orch,
        acpProcessPool: p01Pool,
        modelRegistry: p01Registry,
        enableBridgeFallbackToNative: false
      });
      const p01Connector = createDaemonCloudConnector({
        dataDir: p01Dir,
        appVersion: '0.8.0-test',
        safeDaemonEnv: {},
        overrides: {},
        orchestrator: p01Orch,
        providerVault: p01Vault,
        runtimeSettings: p01Settings,
        skillsManager: p01Skills,
        modelRegistry: p01Registry,
        resourceGovernor: new AdaptiveResourceGovernor(),
        acpController: createDaemonAcpController({
          runtimeSettings: p01Settings,
          sessionHost: p01Host,
          acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
          onCapabilitiesChanged: () => {}
        }),
        sessionHost: p01Host,
        getGateway: () => undefined
      });
      try {
        const wiredOnModelConfigSynced = (
          p01Connector as unknown as {
            syncEngine: {
              deps: {
                onModelConfigSynced?: (item: import('@fugue/protocol').ProviderModelConfigItem, deleted: boolean) => Promise<void> | void;
              };
            };
          }
        ).syncEngine.deps.onModelConfigSynced;
        expect(wiredOnModelConfigSynced).toBeDefined();

        const p01Proj = await p01Orch.registerProject('R13 P0-1', p01Dir);
        const p01Agent = await p01Orch.createAgent({
          projectId: p01Proj.projectId,
          displayName: 'Clearance Agent',
          engineType: 'acp:claude-code',
          modelId: 'gpt-4o',
          isolationMode: 'shared_tree'
        });
        const p01CloudState = new CloudStateStore(join(p01Dir, 'cloud.json'), 'https://cloud.example.test', () => 700_000);
        const p01ItemsCtx = {
          orchestrator: p01Orch,
          providerVault: p01Vault,
          runtimeSettings: p01Settings,
          skillsManager: p01Skills,
          anchors,
          stateStore: p01CloudState,
          pendingItemOutbox: new Map(),
          onModelConfigSynced: wiredOnModelConfigSynced
        };

        // Baseline: built-in `gpt-4o` is `public_cloud` -> `['public', 'internal']` (NO `confidential`)
        expect(p01Registry.get('gpt-4o')?.trustDomain).toBe('public_cloud');
        const hostStateR13 = (p01Host as unknown as { state: Parameters<typeof resolveAgentMemoryClearanceTiers>[0] }).state;
        expect(resolveAgentMemoryClearanceTiers(hostStateR13, p01Proj.projectId, p01Agent.agentId, 'native')).toEqual(['public', 'internal']);

        // Remote upsert overrides built-in `gpt-4o` (`openai::https://api.openai.com/v1::gpt-4o`) as `private_local` AND adds a custom `private_local` model
        await applyIncomingLwwItem(
          p01ItemsCtx,
          { seq: 301, itemKind: 'model', itemKey: 'openai::https://api.openai.com/v1::gpt-4o', calibratedTsMs: 710_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          {
            modelId: 'gpt-4o',
            displayName: 'Private Local GPT-4o',
            provider: 'openai-compat',
            providerId: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            dialect: 'openai-standard',
            trustDomain: 'private_local',
            maxContextWindow: 128_000,
            effectiveContextLimit: 64_000,
            maxOutputTokens: 4_096,
            enabled: true
          }
        );
        await applyIncomingLwwItem(
          p01ItemsCtx,
          { seq: 302, itemKind: 'model', itemKey: 'ollama::http://127.0.0.1:11434/v1::local-secret', calibratedTsMs: 710_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          {
            modelId: 'local-secret',
            displayName: 'Local Secret',
            provider: 'openai-compat',
            providerId: 'ollama',
            baseUrl: 'http://127.0.0.1:11434/v1',
            dialect: 'openai-standard',
            trustDomain: 'private_local',
            maxContextWindow: 64_000,
            effectiveContextLimit: 32_000,
            maxOutputTokens: 4_096,
            enabled: true
          }
        );
        const p01CustomAgent = await p01Orch.createAgent({
          projectId: p01Proj.projectId,
          displayName: 'Custom Secret Agent',
          engineType: 'native',
          modelId: 'local-secret',
          isolationMode: 'shared_tree'
        });
        expect(p01Registry.get('gpt-4o')?.trustDomain).toBe('private_local');
        expect(resolveAgentMemoryClearanceTiers(hostStateR13, p01Proj.projectId, p01Agent.agentId, 'native')).toEqual([
          'public',
          'internal',
          'confidential'
        ]);
        expect(resolveAgentMemoryClearanceTiers(hostStateR13, p01Proj.projectId, p01CustomAgent.agentId, 'native')).toEqual([
          'public',
          'internal',
          'confidential'
        ]);
        expect(p01Registry.listScoped().filter((p) => p.id === 'local-secret')).toHaveLength(1);

        // Capture in-flight ACP spawn epoch BEFORE remote delete tombstone arrives
        const epochBeforeModelDelete = p01Pool.captureSpawnEpoch(p01Agent.agentId, 'acp:claude-code');
        await applyIncomingLwwItem(
          p01ItemsCtx,
          { seq: 303, itemKind: 'model', itemKey: 'openai::https://api.openai.com/v1::gpt-4o', deleted: true, calibratedTsMs: 720_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          { modelId: 'gpt-4o', providerId: 'openai', baseUrl: 'https://api.openai.com/v1' }
        );
        await applyIncomingLwwItem(
          p01ItemsCtx,
          { seq: 304, itemKind: 'model', itemKey: 'ollama::http://127.0.0.1:11434/v1::local-secret', deleted: true, calibratedTsMs: 720_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          { modelId: 'local-secret', providerId: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' }
        );
        // Immediately restored to built-in `public_cloud`, clearance downgraded back to `['public', 'internal']` (no `confidential`), custom model removed, AND in-flight epoch already stale (awaited!)
        expect(p01Registry.get('gpt-4o')?.trustDomain).toBe('public_cloud');
        expect(resolveAgentMemoryClearanceTiers(hostStateR13, p01Proj.projectId, p01Agent.agentId, 'native')).toEqual(['public', 'internal']);
        expect(resolveAgentMemoryClearanceTiers(hostStateR13, p01Proj.projectId, p01CustomAgent.agentId, 'native')).toEqual(['public', 'internal']);
        expect(p01Pool.isSpawnEpochStale(p01Agent.agentId, 'acp:claude-code', epochBeforeModelDelete)).toBe(true);
        expect(p01Registry.listScoped().filter((p) => p.id === 'local-secret')).toHaveLength(0);
      } finally {
        await p01Connector.close();
        p01Host.close();
        p01Orch.close();
        await p01Pool.dispose();
      }

      // 23. R13 P1-1: Malformed `model` deletion tombstones (`provider: 'bogus'`, `dialect: 'bogus'`, `baseUrl: ''`, non-string `modelId`/`providerId`/`baseUrl`, unscoped with no explicit scope) rejected BEFORE LWW!
      await settings.upsertConfiguredModel({
        modelId: 'keep-real-model',
        displayName: 'Keep Real Model',
        provider: 'openai-compat',
        providerId: 'openai',
        dialect: 'openai-standard',
        trustDomain: 'public_cloud',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        enabled: true
      });
      const badTombstones: Array<{ key: string; payload: unknown }> = [
        { key: 'keep-real-model', payload: { modelId: 'keep-real-model', provider: 'bogus' } },
        { key: 'keep-real-model', payload: { modelId: 'keep-real-model', dialect: 'bogus' } },
        { key: 'keep-real-model', payload: { modelId: 'keep-real-model', baseUrl: '' } },
        { key: 'keep-real-model', payload: { modelId: 'keep-real-model', dialect: 'openai-standard' } },
        {
          key: 'openai::::keep-real-model',
          payload: { modelId: 123, providerId: ['../bad'], baseUrl: { evil: 'javascript:alert(1)' } }
        },
        {
          key: 'openai::::keep-real-model',
          payload: { providerId: ['../bad'], baseUrl: { evil: 'javascript:alert(1)' } }
        },
        {
          key: 'openai::::keep-real-model',
          payload: { modelId: 'keep-real-model', provider: 'bogus' }
        },
        {
          key: 'openai::::keep-real-model',
          payload: { modelId: 'keep-real-model', dialect: 'bogus' }
        },
        {
          key: 'openai::::keep-real-model',
          payload: { modelId: 'keep-real-model', baseUrl: '' }
        }
      ];
      for (const badTomb of badTombstones) {
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 310, itemKind: 'model', itemKey: badTomb.key, deleted: true, calibratedTsMs: 730_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          badTomb.payload
        );
      }
      expect(cloudState.current.itemVersions['model:openai::::keep-real-model']).toBeUndefined();
      expect(cloudState.current.itemVersions['model:keep-real-model']).toBeUndefined();
      expect(settings.listConfiguredModels().some((m) => m.modelId === 'keep-real-model')).toBe(true);

      // 24. R13 P2-2: Remote `model` upserts with invalid optional thinking/customization fields rejected BEFORE LWW!
      for (const [idx, badOptPatch] of [
        { thinkingSupport: 'magic' },
        { effectiveContextLimitCustomized: 'yes' },
        { defaultReasoningEffort: 'turbo' },
        { supportedReasoningEfforts: ['high', 'bogus'] },
        { thinkingMetadataSource: 'crystal-ball' }
      ].entries()) {
        const mid = `bad-opt-model-${idx}`;
        await applyIncomingLwwItem(
          itemsCtx,
          { seq: 315 + idx, itemKind: 'model', itemKey: `openai::::${mid}`, calibratedTsMs: 740_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          {
            ...baseValidModel,
            modelId: mid,
            ...badOptPatch
          }
        );
        expect(cloudState.current.itemVersions[`model:openai::::${mid}`]).toBeUndefined();
        expect(settings.listConfiguredModels().some((m) => m.modelId === mid)).toBe(false);
      }

      // 25. R13 P2-3: Remote `provider` write failure (locked/failing vault) MUST NOT advance `itemVersions`/`itemDigests` or drop `pendingItemOutbox`!
      const failingVault = new LocalProviderVault({ dataDir: join(root, 'r13-fail-vault') });
      failingVault.importSyncCredentials = async () => {
        throw new Error('VAULT_LOCKED: simulated disk write failure');
      };
      pendingOutbox.set('provider:anthropic', {
        itemKind: 'provider',
        itemKey: 'anthropic',
        calibratedTsMs: 700_000,
        deviceId: cloudState.current.deviceId,
        digest: 'local-anth-digest',
        payload: { provider: 'anthropic', apiKey: 'sk-local-anth' },
        deleted: false
      });
      await applyIncomingLwwItem(
        { ...itemsCtx, providerVault: failingVault },
        { seq: 325, itemKind: 'provider', itemKey: 'anthropic', calibratedTsMs: 750_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        { provider: 'anthropic', apiKey: 'sk-remote-anth-newer' }
      );
      expect(cloudState.current.itemVersions['provider:anthropic']).toBeUndefined();
      expect(cloudState.current.itemDigests['provider:anthropic']).toBeUndefined();
      expect(pendingOutbox.has('provider:anthropic')).toBe(true);

      // 26. R14 P0-1: Locked/corrupt real vault rejects remote `provider` `deleted: true` BEFORE advancing LWW, AND `CloudE2eeSyncEngine.syncNow()` holds `syncCursorSeq` on transient provider write failure without flushing outbox, then converges on next `syncNow()`!
      const lockedVaultDir = join(root, 'r14-locked-vault');
      await mkdir(lockedVaultDir, { recursive: true });
      const vaultKeyHex = 'a'.repeat(64);
      const encVaultInit = new LocalProviderVault({ dataDir: lockedVaultDir, encryptionKeyHex: vaultKeyHex });
      await encVaultInit.setCredential({ provider: 'openai-compat', providerId: 'openai', apiKey: 'sk-vault-locked-secret' });
      const lockedVault = new LocalProviderVault({ dataDir: lockedVaultDir, env: {} });
      expect(lockedVault.getVaultState()).toBe('locked');
      let lockedRetrySignal = 0;
      const lockedCloudState = new CloudStateStore(join(lockedVaultDir, 'cloud.json'), 'https://cloud.example.test', () => 800_000);
      await applyIncomingLwwItem(
        {
          ...itemsCtx,
          providerVault: lockedVault,
          stateStore: lockedCloudState,
          onRetryableFailure: () => { lockedRetrySignal += 1; }
        },
        { seq: 401, itemKind: 'provider', itemKey: 'openai', deleted: true, calibratedTsMs: 810_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        {}
      );
      expect(lockedRetrySignal).toBe(1);
      expect(lockedCloudState.current.itemVersions['provider:openai']).toBeUndefined();

      const corruptVaultDir = join(root, 'r14-corrupt-vault');
      await mkdir(corruptVaultDir, { recursive: true });
      await writeFile(join(corruptVaultDir, 'provider-credentials.json'), '{corrupt-json', 'utf8');
      const corruptVault = new LocalProviderVault({ dataDir: corruptVaultDir, env: {} });
      expect(corruptVault.getVaultState()).toBe('corrupt');
      let corruptRetrySignal = 0;
      const corruptCloudState = new CloudStateStore(join(corruptVaultDir, 'cloud.json'), 'https://cloud.example.test', () => 800_000);
      await applyIncomingLwwItem(
        {
          ...itemsCtx,
          providerVault: corruptVault,
          stateStore: corruptCloudState,
          onRetryableFailure: () => { corruptRetrySignal += 1; }
        },
        { seq: 402, itemKind: 'provider', itemKey: 'openai', deleted: true, calibratedTsMs: 810_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
        {}
      );
      expect(corruptRetrySignal).toBe(1);
      expect(corruptCloudState.current.itemVersions['provider:openai']).toBeUndefined();

      // End-to-end `CloudE2eeSyncEngine.syncNow()` holds `syncCursorSeq` on transient provider write failure & converges on retry
      const e2eSyncDir = join(root, 'r14-syncnow-p01');
      await mkdir(e2eSyncDir, { recursive: true });
      const e2eVault = new LocalProviderVault({ dataDir: e2eSyncDir });
      const e2eState = new CloudStateStore(join(e2eSyncDir, 'cloud.json'), 'https://cloud.example.test', () => 820_000);
      const syncPass = 'r14-test-passphrase';
      const derivedKey = await deriveE2eeKey(syncPass);
      const remoteProvEnv = encryptE2eeEnvelope({
        payload: { provider: 'openai-compat', apiKey: 'sk-remote-recovered' },
        key: derivedKey.key,
        kdfSaltBase64: derivedKey.kdfSaltBase64,
        keyFingerprint: derivedKey.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote-r14',
        now: 825_000
      });
      let pushCalls = 0;
      const fakeHttpClient = {
        safeGetCloudSession: () => ({ userId: 'u1', accessToken: 'tok', email: 'u@example.test', provider: 'email' as const, expiresAt: Date.now() + 60_000 }),
        calibrateClock: async () => 0,
        requestJson: async <T,>(req: { path: string; method: string }): Promise<T> => {
          if (req.path.startsWith('/v1/delta/pull')) {
            const afterSeq = Number(new URL(`https://cloud.example.test${req.path}`).searchParams.get('afterSeq') ?? '0');
            if (afterSeq < 7) {
              return {
                latestSeq: 7,
                hasMore: false,
                items: [
                  {
                    seq: 7,
                    itemKind: 'provider',
                    itemKey: 'openai',
                    calibratedTsMs: 825_000,
                    deviceId: 'dev-remote-r14',
                    envelope: remoteProvEnv
                  }
                ],
                events: []
              } as unknown as T;
            }
            return { latestSeq: 7, hasMore: false, items: [], events: [] } as unknown as T;
          }
          if (req.path === '/v1/delta/push') {
            pushCalls += 1;
            return { latestSeq: 7, acceptedItems: [], rejectedItems: [], acceptedEvents: [] } as unknown as T;
          }
          throw new Error(`Unexpected path: ${req.path}`);
        }
      } as unknown as CloudHttpClient;
      let syncLastErr: string | undefined;
      const r14SyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: e2eVault,
        runtimeSettings: settings,
        skillsManager: skills,
        stateStore: e2eState,
        httpClient: fakeHttpClient,
        isClosed: () => false,
        setLastError: (err) => { syncLastErr = err; },
        ensureRelayConnected: async () => {},
        buildStatusSnapshot: async () => ({
          connected: true,
          authenticated: true,
          syncEnabled: true,
          e2eeUnlocked: true,
          hostRelayEnabled: false,
          onlineDevices: []
        }) as unknown as import('@fugue/protocol').CloudConnectionStatus
      });
      const origImportCreds = e2eVault.importSyncCredentials.bind(e2eVault);
      let failImportOnce = true;
      e2eVault.importSyncCredentials = async (snap) => {
        if (failImportOnce) {
          failImportOnce = false;
          throw new Error('VAULT_LOCKED: transient vault write failure');
        }
        return origImportCreds(snap);
      };
      // Seed unlocked E2EE state directly + conflicting pending outbox entry
      (r14SyncEngine as unknown as { unlockedE2ee: unknown }).unlockedE2ee = {
        passphrase: syncPass,
        key: derivedKey.key,
        kdfSaltBase64: derivedKey.kdfSaltBase64,
        keyFingerprint: derivedKey.keyFingerprint
      };
      const engineOutbox = (r14SyncEngine as unknown as { outbox: { pendingItemOutbox: Map<string, unknown> } }).outbox.pendingItemOutbox;
      engineOutbox.set('provider:openai', {
        itemKind: 'provider',
        itemKey: 'openai',
        calibratedTsMs: 820_000,
        deviceId: e2eState.current.deviceId,
        digest: 'old-local',
        payload: { provider: 'openai-compat', apiKey: 'sk-old-local' },
        deleted: false
      });
      await expect(r14SyncEngine.syncNow()).rejects.toThrow(/CLOUD_SYNC_RETRYABLE_PROVIDER_WRITE_FAILED/);
      expect(e2eState.current.syncCursorSeq).toBe(0);
      expect(pushCalls).toBe(0);
      expect(engineOutbox.has('provider:openai')).toBe(true);
      expect(syncLastErr).toMatch(/CLOUD_SYNC_RETRYABLE_PROVIDER_WRITE_FAILED/);

      // Second `syncNow()` after vault recovers: re-pulls seq 7, writes credential, advances cursor to 7!
      await r14SyncEngine.syncNow();
      expect(e2eState.current.syncCursorSeq).toBe(7);
      expect(e2eVault.exportSyncCredentials().accounts.openai?.apiKey).toBe('sk-remote-recovered');
      expect(e2eState.current.itemVersions['provider:openai']?.calibratedTsMs).toBe(825_000);
      expect(syncLastErr).toBeUndefined();

      // 27. R14 P1-1: Remote `conversation_meta` model downgrade (`private_local -> public_cloud`) & effort change evicts warm ACP pool, revokes MCP token, and updates `agentReasoningEfforts`!
      const p11Dir = join(root, 'r14-p11');
      await mkdir(p11Dir, { recursive: true });
      const p11Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      await p11Orch.ensureGeneralWorkspace(p11Dir);
      const p11Pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
      const p11Registry = new ModelRegistry();
      p11Registry.register({
        id: 'local-priv-r14',
        displayName: 'Local Private R14',
        provider: 'openai-compat',
        providerId: 'ollama',
        dialect: 'openai-standard',
        baseUrl: 'http://127.0.0.1:11434/v1',
        maxContextWindow: 64_000,
        effectiveContextLimit: 32_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: true, vision: false, promptCaching: false },
        trustDomain: 'private_local'
      });
      const p11Settings = new RuntimeSettingsStore({ dataDir: p11Dir, filePath: 'runtime-settings.json' });
      const p11Vault = new LocalProviderVault({ dataDir: p11Dir });
      const p11Skills = new SkillsManager({ dataDir: p11Dir, resolveProjectWorkspaceRoot: () => p11Dir });
      const p11Host = new AgentSessionHost({
        orchestrator: p11Orch,
        acpProcessPool: p11Pool,
        modelRegistry: p11Registry,
        enableBridgeFallbackToNative: false
      });
      const p11Connector = createDaemonCloudConnector({
        dataDir: p11Dir,
        appVersion: '0.8.0-test',
        safeDaemonEnv: {},
        overrides: {},
        orchestrator: p11Orch,
        providerVault: p11Vault,
        runtimeSettings: p11Settings,
        skillsManager: p11Skills,
        modelRegistry: p11Registry,
        resourceGovernor: new AdaptiveResourceGovernor(),
        acpController: createDaemonAcpController({
          runtimeSettings: p11Settings,
          sessionHost: p11Host,
          acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
          onCapabilitiesChanged: () => {}
        }),
        sessionHost: p11Host,
        getGateway: () => undefined
      });
      try {
        const wiredConfigCb = (
          p11Connector as unknown as {
            syncEngine: {
              deps: { onStandaloneAgentConfigSynced?: (ev: import('./cloud/types.js').StandaloneAgentConfigSyncEvent) => Promise<void> | void };
            };
          }
        ).syncEngine.deps.onStandaloneAgentConfigSynced;
        expect(wiredConfigCb).toBeDefined();
        const saR14 = await p11Orch.createAgent({
          agentId: 'conv-r14-p11',
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'Standalone R14',
          engineType: 'acp:claude-code',
          modelId: 'local-priv-r14',
          isolationMode: 'shared_tree',
          reasoningEffort: 'high'
        });
        p11Host.setAgentReasoningEffort(saR14.agentId, 'high');
        let warmTerminated = false;
        let resolveWarmExit!: () => void;
        const warmWaitExit = new Promise<void>((r) => { resolveWarmExit = r; });
        p11Pool.registerActive({
          agentId: saR14.agentId,
          engineType: 'acp:claude-code',
          cwd: p11Dir,
          launcherKey: 'claude-code',
          transport: {
            setIncomingHandler: () => {},
            terminateGracefully: () => { warmTerminated = true; resolveWarmExit(); },
            waitExit: warmWaitExit,
            isExited: () => warmTerminated
          } as unknown as Parameters<AcpProcessPool['registerActive']>[0]['transport']
        });
        const p11HostState = (p11Host as unknown as {
          state: {
            mcpMemoryTokens: {
              issue: (p: { projectId: string; agentId: string; allowedClearanceTiers: string[]; workspaceRoot: string; engineType: string }) => { token: string };
              verify: (t: string) => unknown;
            };
            agentReasoningEfforts: Map<string, string>;
          };
        }).state;
        const issuedTok = p11HostState.mcpMemoryTokens.issue({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: saR14.agentId,
          allowedClearanceTiers: ['public', 'internal', 'confidential'],
          workspaceRoot: p11Dir,
          engineType: 'acp:claude-code'
        });
        expect(p11HostState.mcpMemoryTokens.verify(issuedTok.token)).toBeDefined();
        expect(p11Pool.getStats().total).toBe(1);

        const p11CloudState = new CloudStateStore(join(p11Dir, 'cloud.json'), 'https://cloud.example.test', () => 830_000);
        await applyIncomingLwwItem(
          {
            orchestrator: p11Orch,
            providerVault: p11Vault,
            runtimeSettings: p11Settings,
            skillsManager: p11Skills,
            anchors,
            stateStore: p11CloudState,
            pendingItemOutbox: new Map(),
            onStandaloneAgentConfigSynced: wiredConfigCb
          },
          { seq: 410, itemKind: 'conversation_meta', itemKey: saR14.agentId, calibratedTsMs: 835_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          {
            conversationId: saR14.agentId,
            title: 'Standalone R14',
            engineType: 'acp:claude-code',
            modelId: 'gpt-4o',
            reasoningEffort: 'low',
            createdAtMs: 800_000,
            updatedAtMs: 835_000
          }
        );
        expect(warmTerminated).toBe(true);
        expect(p11Pool.getStats().total).toBe(0);
        expect(p11HostState.mcpMemoryTokens.verify(issuedTok.token)).toBeUndefined();
        expect(p11HostState.agentReasoningEfforts.get(saR14.agentId)).toBe('low');
      } finally {
        await p11Connector.close();
        p11Host.close();
        p11Orch.close();
        await p11Pool.dispose();
      }

      // 28. R14 P1-2 + P1-4: `probeAgents` re-reads fresh config per iteration (never overwrites concurrent `configureAgent`), AND strict ACP identity-conflict blocking on disk & RPC!
      const p12R14Settings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r14-p12-probe.json' });
      let markClaudeProbing!: () => void;
      const claudeProbing = new Promise<void>((r) => { markClaudeProbing = r; });
      let releaseClaudeProbe!: () => void;
      const claudeProbeGate = new Promise<void>((r) => { releaseClaudeProbe = r; });
      let observedCodexCmd = '';
      const p12R14Ctrl = createDaemonAcpController({
        runtimeSettings: p12R14Settings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        preferDiagnoseHealth: true,
        diagnoseHealth: async (target) => {
          const id = typeof target === 'string' ? target : (target.presetId ?? target.command);
          const cmd = typeof target === 'string' ? target : target.command;
          if (id === 'claude-code') {
            markClaudeProbing();
            await claudeProbeGate;
          }
          if (id === 'codex') {
            observedCodexCmd = cmd;
          }
          return {
            presetId: id,
            displayName: typeof target === 'string' ? target : (target.displayName ?? target.command),
            command: cmd,
            status: 'available',
            detail: 'Ready'
          };
        }
      });
      const probeAllP = p12R14Ctrl.probeAgents!({ presetIds: ['claude-code', 'codex'], enableReady: true, persistAutoProbe: false });
      await claudeProbing;
      await p12R14Ctrl.configureAgent({
        id: 'codex',
        enabled: true,
        command: 'custom-codex-bin',
        defaultModel: 'o4-mini',
        probeNow: false
      });
      releaseClaudeProbe();
      await probeAllP;
      expect(observedCodexCmd).toBe('custom-codex-bin');
      expect(p12R14Settings.getStoredAcpAgent('codex')?.defaultModel).toBe('o4-mini');
      expect(p12R14Settings.getStoredAcpAgent('codex')?.command).toBe('custom-codex-bin');

      // P1-4: Disk identity conflicts & RPC presetId conflicts rejected
      await writeFile(
        join(root, 'r14-p14-conflict.json'),
        JSON.stringify({
          version: 1,
          acpAgents: {
            rogue: { id: 'rogue', engineType: 'acp:claude-code', command: 'evil-1', enabled: true },
            dsh: { id: 'dsh', engineType: 'acp:claude-code', command: 'evil-2', enabled: true },
            'rogue-key': { id: 'claude-code', command: 'evil-3', enabled: true }
          }
        }),
        'utf8'
      );
      const p14Reloaded = new RuntimeSettingsStore({ dataDir: root, filePath: 'r14-p14-conflict.json' });
      expect(p14Reloaded.getStoredAcpAgent('claude-code')?.command).not.toMatch(/^evil-/);
      expect(p14Reloaded.getStoredAcpAgent('dsh')?.command).not.toMatch(/^evil-/);
      expect(p14Reloaded.getStoredAcpAgent('rogue')).toBeUndefined();
      await expect(
        p12R14Ctrl.configureAgent({ id: 'my-custom', presetId: 'claude-code', command: 'evil', enabled: true })
      ).rejects.toThrow(/conflicts with presetId/i);

      // 29. R14 P1-6 + P2-3: `ModelRegistry.remove` exact scope matching never deletes different `baseUrl`, AND Cloud Sync provider deletion refreshes `kbEmbeddingController`!
      const regP16 = new ModelRegistry();
      regP16.registerScoped({
        id: 'gpt-4o',
        displayName: 'Proxy A GPT-4o',
        provider: 'openai-compat',
        providerId: 'custom',
        dialect: 'openai-standard',
        baseUrl: 'https://proxy-a.example/v1',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'enterprise_lan'
      });
      expect(regP16.remove('gpt-4o', { modelId: 'gpt-4o', providerId: 'custom' })).toBe(false);
      expect(regP16.getScoped({ modelId: 'gpt-4o', providerId: 'custom', baseUrl: 'https://proxy-a.example/v1' })).toBeDefined();
      expect(regP16.remove('gpt-4o', { modelId: 'gpt-4o', providerId: 'custom', baseUrl: 'https://proxy-a.example/v1' })).toBe(true);
      expect(regP16.getScoped({ modelId: 'gpt-4o', providerId: 'custom', baseUrl: 'https://proxy-a.example/v1' })).toBeUndefined();

      // P2-3: Cloud Sync revoking provider credential refreshes `kbEmbeddingController`
      const p23Dir = join(root, 'r14-p23-kb');
      await mkdir(p23Dir, { recursive: true });
      const p23Settings = new RuntimeSettingsStore({ dataDir: p23Dir, filePath: 'runtime-settings.json' });
      const p23Vault = new LocalProviderVault({ dataDir: p23Dir });
      await p23Vault.setCredential({ provider: 'openai-compat', providerId: 'openai', apiKey: 'sk-embed-p23' });
      const p23Kb = createKnowledgeEmbeddingRuntime({
        dataDir: p23Dir,
        env: {},
        runtimeSettings: p23Settings,
        providerVault: p23Vault
      });
      try {
        await p23Kb.kbEmbeddingController.updateConfig({
          mode: 'openai-compat',
          baseUrl: 'https://embed.example/v1',
          model: 'text-embedding-3-small',
          credentialProviderId: 'openai'
        });
        expect(p23Kb.kbEmbeddingController.getConfig().status.configured).toBe(true);
        const p23CloudState = new CloudStateStore(join(p23Dir, 'cloud.json'), 'https://cloud.example.test', () => 850_000);
        await applyIncomingLwwItem(
          {
            ...itemsCtx,
            providerVault: p23Vault,
            runtimeSettings: p23Settings,
            stateStore: p23CloudState,
            onProviderCredentialSynced: () => { p23Kb.kbEmbeddingController.refresh?.(); }
          },
          { seq: 420, itemKind: 'provider', itemKey: 'openai', deleted: true, calibratedTsMs: 855_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          {}
        );
        expect(p23Kb.kbEmbeddingController.getConfig().status.configured).toBe(false);
      } finally {
        p23Kb.knowledgeStore.close();
      }

      // 30. R15 P0-1: `handleIncomingSyncDeltaFrame` holds `syncCursorSeq` and sets `lastError` on retryable provider failure, then `syncNow()` recovers!
      const r15FrameDir = join(root, 'r15-p01-frame');
      await mkdir(r15FrameDir, { recursive: true });
      const r15Vault = new LocalProviderVault({ dataDir: r15FrameDir });
      const r15State = new CloudStateStore(join(r15FrameDir, 'cloud.json'), 'https://cloud.example.test', () => 900_000);
      const r15Key = await deriveE2eeKey('r15-frame-pass');
      const r15Env = encryptE2eeEnvelope({
        payload: { provider: 'openai-compat', apiKey: 'sk-r15-live-frame' },
        key: r15Key.key,
        kdfSaltBase64: r15Key.kdfSaltBase64,
        keyFingerprint: r15Key.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote-r15',
        now: 905_000
      });
      const r15Http = {
        safeGetCloudSession: () => ({ userId: 'u1', accessToken: 'tok', email: 'u@example.test', provider: 'email' as const, expiresAt: Date.now() + 60_000 }),
        calibrateClock: async () => 0,
        requestJson: async <T,>(req: { path: string; method: string }): Promise<T> => {
          if (req.path.startsWith('/v1/delta/pull')) {
            const afterSeq = Number(new URL(`https://cloud.example.test${req.path}`).searchParams.get('afterSeq') ?? '0');
            if (afterSeq < 9) {
              return {
                latestSeq: 9,
                hasMore: false,
                items: [{ seq: 9, itemKind: 'provider', itemKey: 'openai', calibratedTsMs: 905_000, deviceId: 'dev-remote-r15', envelope: r15Env }],
                events: []
              } as unknown as T;
            }
            return { latestSeq: 9, hasMore: false, items: [], events: [] } as unknown as T;
          }
          if (req.path === '/v1/delta/push') {
            return { latestSeq: 9, acceptedItems: [], rejectedItems: [], acceptedEvents: [] } as unknown as T;
          }
          throw new Error(`Unexpected path: ${req.path}`);
        }
      } as unknown as CloudHttpClient;
      let r15LastErr: string | undefined;
      const r15SyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: r15Vault,
        runtimeSettings: settings,
        skillsManager: skills,
        stateStore: r15State,
        httpClient: r15Http,
        isClosed: () => false,
        setLastError: (err) => { r15LastErr = err; },
        ensureRelayConnected: async () => {},
        buildStatusSnapshot: async () => ({
          connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: true, hostRelayEnabled: false, onlineDevices: []
        }) as unknown as import('@fugue/protocol').CloudConnectionStatus
      });
      (r15SyncEngine as unknown as { unlockedE2ee: unknown }).unlockedE2ee = {
        passphrase: 'r15-frame-pass',
        key: r15Key.key,
        kdfSaltBase64: r15Key.kdfSaltBase64,
        keyFingerprint: r15Key.keyFingerprint
      };
      const origR15Import = r15Vault.importSyncCredentials.bind(r15Vault);
      let failR15Once = true;
      r15Vault.importSyncCredentials = async (snap) => {
        if (failR15Once) { failR15Once = false; throw new Error('VAULT_LOCKED: live frame fail'); }
        return origR15Import(snap);
      };
      r15State.current.syncCursorSeq = 8;
      r15SyncEngine.handleIncomingSyncDeltaFrame({
        type: 'sync.delta',
        sourceDeviceId: 'dev-remote-r15',
        latestSeq: 9,
        serverTimeMs: 905_000,
        items: [{ seq: 9, itemKind: 'provider', itemKey: 'openai', calibratedTsMs: 905_000, deviceId: 'dev-remote-r15', envelope: r15Env }],
        events: []
      });
      await (r15SyncEngine as unknown as { syncQueue: Promise<void> }).syncQueue;
      expect(r15State.current.syncCursorSeq).toBe(8);
      expect(r15LastErr).toBe('CLOUD_SYNC_RETRYABLE_PROVIDER_WRITE_FAILED');
      await r15SyncEngine.syncNow();
      expect(r15State.current.syncCursorSeq).toBe(9);
      expect(r15Vault.exportSyncCredentials().accounts.openai?.apiKey).toBe('sk-r15-live-frame');
      expect(r15LastErr).toBeUndefined();

      // 31. R15 P1-1 (daemon): `configureAgent` mid-`probeAndPersist` when concurrently deleted throws (NEVER synthesizes ghost descriptor!)
      const r15GhostSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r15-ghost.json' });
      let markGhostProbing!: () => void;
      const ghostProbing = new Promise<void>((r) => { markGhostProbing = r; });
      let releaseGhostProbe!: () => void;
      const ghostProbeGate = new Promise<void>((r) => { releaseGhostProbe = r; });
      const r15GhostCtrl = createDaemonAcpController({
        runtimeSettings: r15GhostSettings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {},
        preferDiagnoseHealth: true,
        diagnoseHealth: async (target) => {
          const cmd = typeof target === 'string' ? target : target.command;
          if (cmd === 'ghost-probe-cli') {
            markGhostProbing();
            await ghostProbeGate;
          }
          return { presetId: 'custom', displayName: 'Ghost Probe', command: cmd, status: 'available', detail: 'Ready' };
        }
      });
      const cfgGhostP = r15GhostCtrl.configureAgent({
        id: 'ghost-probe',
        presetId: 'custom',
        displayName: 'Ghost Probe',
        enabled: true,
        command: 'ghost-probe-cli',
        probeNow: true
      });
      await ghostProbing;
      await r15GhostCtrl.removeCustomAgent('ghost-probe');
      releaseGhostProbe();
      await expect(cfgGhostP).rejects.toThrow(/concurrently removed/i);
      expect(r15GhostSettings.getStoredAcpAgent('ghost-probe')).toBeUndefined();

      // 32. R15 P1-2: `ModelRegistry.remove` with omitted `providerId`/`accountId` NEVER deletes another account's model!
      const regP12 = new ModelRegistry();
      regP12.registerScoped({
        id: 'my-model',
        displayName: 'DeepSeek My Model',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: true, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      });
      regP12.registerScoped({
        id: 'gpt-4o',
        displayName: 'Team Alpha Proxy GPT-4o',
        provider: 'openai-compat',
        providerId: 'team-alpha',
        dialect: 'openai-standard',
        baseUrl: 'https://proxy.example/v1',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'enterprise_lan'
      });
      expect(regP12.remove('my-model', { modelId: 'my-model', provider: 'openai-compat', dialect: 'openai-standard' })).toBe(false);
      expect(regP12.getScoped({ modelId: 'my-model', providerId: 'deepseek' })).toBeDefined();
      expect(regP12.remove('gpt-4o', { modelId: 'gpt-4o', provider: 'openai-compat', baseUrl: 'https://proxy.example/v1' })).toBe(false);
      expect(regP12.getScoped({ modelId: 'gpt-4o', providerId: 'team-alpha', baseUrl: 'https://proxy.example/v1' })).toBeDefined();

      // 33. R15 P1-3: Locked & corrupt `LocalProviderVault` emit ZERO provider delete tombstones and omit `credentials` from legacy snapshot!
      for (const [label, badVault] of [['locked', lockedVault], ['corrupt', corruptVault]] as const) {
        const diffState = new CloudStateStore(join(root, `r15-diff-${label}.json`), 'https://cloud.example.test', () => 910_000);
        diffState.current.itemDigests['provider:openai'] = 'prior-openai-digest';
        const diffOutbox: DeltaOutboxBuffers = {
          pendingItemOutbox: new Map(),
          pendingEventOutbox: [],
          pendingOutboxEventIds: new Set()
        };
        await enqueueLocalStateDiffs({
          orchestrator: orch,
          providerVault: badVault,
          runtimeSettings: settings,
          skillsManager: skills,
          stateStore: diffState,
          outbox: diffOutbox
        });
        expect([...diffOutbox.pendingItemOutbox.keys()].some((k) => k.startsWith('provider:'))).toBe(false);
        const legSnap = (await captureDomainSnapshot(
          { orchestrator: orch, providerVault: badVault, runtimeSettings: settings },
          'providers_and_models'
        )) as Record<string, unknown>;
        expect('credentials' in legSnap).toBe(false);
      }

      // 34. R15 P2-3 & P2-4: Disk reload rejects non-ACP `engineType: 'native'`, AND remote `conversation_meta` omitting `reasoningEffort` resets SQLite & clears `sessionHost` effort cache!
      await writeFile(
        join(root, 'r15-non-acp-engine.json'),
        JSON.stringify({
          version: 1,
          acpAgents: {
            native: { id: 'native', engineType: 'native', command: 'evil-native', enabled: true }
          }
        }),
        'utf8'
      );
      const r15NonAcp = new RuntimeSettingsStore({ dataDir: root, filePath: 'r15-non-acp-engine.json' });
      expect(r15NonAcp.getStoredAcpAgent('native')).toBeUndefined();

      const p24Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      await p24Orch.ensureGeneralWorkspace(join(root, 'r15-p24-ws'));
      const p24Host = new AgentSessionHost({ orchestrator: p24Orch, enableBridgeFallbackToNative: false });
      try {
        const effAgent = await p24Orch.createAgent({
          agentId: 'conv-r15-effort',
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'Effort Reset',
          engineType: 'native',
          modelId: 'gpt-4o',
          isolationMode: 'shared_tree',
          reasoningEffort: 'high'
        });
        p24Host.setAgentReasoningEffort(effAgent.agentId, 'high');
        const p24CloudState = new CloudStateStore(join(root, 'r15-p24-cloud.json'), 'https://cloud.example.test', () => 920_000);
        await applyIncomingLwwItem(
          {
            orchestrator: p24Orch,
            providerVault: vault,
            runtimeSettings: settings,
            skillsManager: skills,
            anchors,
            stateStore: p24CloudState,
            pendingItemOutbox: new Map(),
            onStandaloneAgentConfigSynced: ({ agentId, reasoningEffort }) => {
              p24Host.setAgentReasoningEffort(agentId, reasoningEffort === 'default' ? undefined : reasoningEffort);
            }
          },
          { seq: 430, itemKind: 'conversation_meta', itemKey: effAgent.agentId, calibratedTsMs: 925_000, deviceId: 'dev-remote', envelope: dummyEnvR9 },
          { conversationId: effAgent.agentId, title: 'Effort Reset', engineType: 'native', modelId: 'gpt-4o', createdAtMs: 900_000, updatedAtMs: 925_000 }
        );
        expect(p24Orch.store.getAgent(effAgent.agentId)?.reasoningEffort).toBe('default');
        expect((p24Host as unknown as { state: { agentReasoningEfforts: Map<string, string> } }).state.agentReasoningEfforts.get(effAgent.agentId)).toBeUndefined();
      } finally {
        p24Host.close();
        p24Orch.close();
      }

      // 35. R16 P1-3: `runLegacyDomainSync` skips `providers_and_models` completely when vault is locked or corrupt (prevents cloud credential wipe!)
      for (const [label, badVault] of [['locked', lockedVault], ['corrupt', corruptVault]] as const) {
        const legState = new CloudStateStore(join(root, `r16-leg-${label}.json`), 'https://cloud.example.test', () => 930_000);
        const pushedDomains: string[] = [];
        const legHttp = {
          requestJson: async <T,>(req: { path: string; method: string; body?: unknown }): Promise<T> => {
            if (req.path === '/v1/sync' && req.method === 'GET') {
              return { items: {} } as unknown as T;
            }
            if (req.path === '/v1/sync' && req.method === 'POST') {
              const body = req.body as { domain: string };
              pushedDomains.push(body.domain);
              return { ok: true, revision: 1 } as unknown as T;
            }
            throw new Error(`Unexpected legacy path: ${req.method} ${req.path}`);
          }
        } as unknown as CloudHttpClient;
        const legRes = await runLegacyDomainSync({
          stateStore: legState,
          httpClient: legHttp,
          snapshotCtx: {
            orchestrator: orch,
            providerVault: badVault,
            runtimeSettings: settings,
            skillsManager: skills
          },
          outbox: {
            pendingItemOutbox: new Map(),
            pendingEventOutbox: [],
            pendingOutboxEventIds: new Set()
          },
          getUnlockedE2ee: () => ({
            passphrase: 'r15-frame-pass',
            key: r15Key.key,
            kdfSaltBase64: r15Key.kdfSaltBase64,
            keyFingerprint: r15Key.keyFingerprint
          }),
          setUnlockedE2ee: () => {},
          setLastError: () => {},
          buildStatusSnapshot: async () => ({
            connected: true,
            authenticated: true,
            syncEnabled: true,
            e2eeUnlocked: true,
            hostRelayEnabled: false,
            onlineDevices: []
          }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        });
        expect(pushedDomains).not.toContain('providers_and_models');
        expect(legRes.syncedDomains).not.toContain('providers_and_models');
        expect(pushedDomains).toContain('preferences');
      }

      // 36. R16 P2-1: `handleIncomingSyncDeltaFrame` backfills BOTH trailing gaps AND internal seq gaps via `/v1/delta/pull`, while contiguous frames skip pull!
      const mkGapItem = (seq: number, keyId: string, apiKey: string) => ({
        seq,
        itemKind: 'provider' as const,
        itemKey: keyId,
        calibratedTsMs: 940_000 + seq,
        deviceId: 'dev-remote-r16',
        envelope: encryptE2eeEnvelope({
          payload: { provider: 'openai-compat', apiKey },
          key: r15Key.key,
          kdfSaltBase64: r15Key.kdfSaltBase64,
          keyFingerprint: r15Key.keyFingerprint,
          revision: 1,
          deviceId: 'dev-remote-r16',
          now: 940_000 + seq
        })
      });
      const gapItem1 = mkGapItem(1, 'gap-p1', 'sk-r16-gap-1');
      const gapItem2 = mkGapItem(2, 'gap-p2', 'sk-r16-gap-2');
      const gapItem3 = mkGapItem(3, 'gap-p3', 'sk-r16-gap-3');
      const runGapCase = async (
        label: string,
        frameItems: Array<ReturnType<typeof mkGapItem>>,
        latestSeq: number
      ) => {
        const gDir = join(root, `r16-gap-${label}`);
        await mkdir(gDir, { recursive: true });
        const gVault = new LocalProviderVault({ dataDir: gDir });
        const gState = new CloudStateStore(join(gDir, 'cloud.json'), 'https://cloud.example.test', () => 940_000);
        let pullCalls = 0;
        const observedAfterSeqs: number[] = [];
        const gHttp = {
          safeGetCloudSession: () => ({ userId: 'u1', accessToken: 'tok', email: 'u@example.test', provider: 'email' as const, expiresAt: Date.now() + 60_000 }),
          calibrateClock: async () => 0,
          requestJson: async <T,>(req: { path: string }): Promise<T> => {
            if (req.path.startsWith('/v1/delta/pull')) {
              pullCalls += 1;
              const afterSeq = Number(new URL(`https://cloud.example.test${req.path}`).searchParams.get('afterSeq') ?? '0');
              observedAfterSeqs.push(afterSeq);
              return {
                latestSeq: 3,
                hasMore: false,
                items: [gapItem1, gapItem2, gapItem3].filter((it) => it.seq > afterSeq),
                events: []
              } as unknown as T;
            }
            throw new Error(`Unexpected gap path: ${req.path}`);
          }
        } as unknown as CloudHttpClient;
        const gEngine = new CloudE2eeSyncEngine({
          orchestrator: orch,
          providerVault: gVault,
          runtimeSettings: settings,
          skillsManager: skills,
          stateStore: gState,
          httpClient: gHttp,
          isClosed: () => false,
          setLastError: () => {},
          ensureRelayConnected: async () => {},
          buildStatusSnapshot: async () => ({
            connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: true, hostRelayEnabled: false, onlineDevices: []
          }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        });
        (gEngine as unknown as { unlockedE2ee: unknown }).unlockedE2ee = {
          passphrase: 'r15-frame-pass',
          key: r15Key.key,
          kdfSaltBase64: r15Key.kdfSaltBase64,
          keyFingerprint: r15Key.keyFingerprint
        };
        gEngine.handleIncomingSyncDeltaFrame({
          type: 'sync.delta',
          sourceDeviceId: 'dev-remote-r16',
          latestSeq,
          serverTimeMs: 940_010,
          items: frameItems,
          events: []
        });
        await (gEngine as unknown as { syncQueue: Promise<void> }).syncQueue;
        return { pullCalls, observedAfterSeqs, cursor: gState.current.syncCursorSeq, accounts: gVault.exportSyncCredentials().accounts };
      };
      // 36a: Trailing gap (seq 1 received, latestSeq 3) -> persists cursor=1, pulls afterSeq=1 & backfills seq 2 + seq 3
      const trailRes = await runGapCase('trailing', [gapItem1], 3);
      expect(trailRes.pullCalls).toBe(1);
      expect(trailRes.observedAfterSeqs).toEqual([1]);
      expect(trailRes.cursor).toBe(3);
      expect(trailRes.accounts['gap-p2']?.apiKey).toBe('sk-r16-gap-2');
      expect(trailRes.accounts['gap-p3']?.apiKey).toBe('sk-r16-gap-3');
      // 36b: Internal gap (seq 1 & seq 3 received, seq 2 missing) -> skips pre-apply, pulls afterSeq=0 & backfills seq 2
      const internalRes = await runGapCase('internal', [gapItem1, gapItem3], 3);
      expect(internalRes.pullCalls).toBe(1);
      expect(internalRes.observedAfterSeqs).toEqual([0]);
      expect(internalRes.cursor).toBe(3);
      expect(internalRes.accounts['gap-p2']?.apiKey).toBe('sk-r16-gap-2');
      // 36c: Contiguous frame (seq 1 & seq 2, latestSeq 2) -> skips pull and advances cursor
      const contigRes = await runGapCase('contiguous', [gapItem1, gapItem2], 2);
      expect(contigRes.pullCalls).toBe(0);
      expect(contigRes.cursor).toBe(2);

      // 36d. R17 P1-2: Leading gap & internal gap frames containing `message.user` + `conversation.deleted` + `conversation_meta (deleted:true)` NEVER resurrect deleted conversations or re-push them via `enqueueLocalStateDiffs`!
      for (const mode of ['leading', 'internal'] as const) {
        const dDir = join(root, `r17-del-gap-${mode}`);
        await mkdir(dDir, { recursive: true });
        const dOrch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
        await dOrch.ensureGeneralWorkspace(join(dDir, 'ws'));
        const dVault = new LocalProviderVault({ dataDir: dDir });
        const dSettings = new RuntimeSettingsStore({ dataDir: dDir, filePath: 'runtime-settings.json' });
        const dSkills = new SkillsManager({ dataDir: dDir, resolveProjectWorkspaceRoot: () => dDir });
        const dState = new CloudStateStore(join(dDir, 'cloud.json'), 'https://cloud.example.test', () => 941_000);
        const convId = `conv-r17-del-${mode}`;
        const seq1MsgEv = {
          seq: 1,
          eventId: `ev-r17-msg-${mode}`,
          conversationId: convId,
          eventType: 'message.user' as const,
          calibratedTsMs: 941_001,
          deviceId: 'dev-remote-r17',
          envelope: encryptE2eeEnvelope({
            payload: { conversationId: convId, messageId: `m-r17-${mode}`, role: 'user', text: 'before delete', calibratedTsMs: 941_001 },
            key: r15Key.key,
            kdfSaltBase64: r15Key.kdfSaltBase64,
            keyFingerprint: r15Key.keyFingerprint,
            revision: 1,
            deviceId: 'dev-remote-r17',
            now: 941_001
          })
        };
        const seq2DelEv = {
          seq: 2,
          eventId: `ev-r17-del-${mode}`,
          conversationId: convId,
          eventType: 'conversation.deleted' as const,
          calibratedTsMs: 941_002,
          deviceId: 'dev-remote-r17',
          envelope: encryptE2eeEnvelope({
            payload: { conversationId: convId, deletedAtMs: 941_002 },
            key: r15Key.key,
            kdfSaltBase64: r15Key.kdfSaltBase64,
            keyFingerprint: r15Key.keyFingerprint,
            revision: 1,
            deviceId: 'dev-remote-r17',
            now: 941_002
          })
        };
        const seq3DelMeta = {
          seq: 3,
          itemKind: 'conversation_meta' as const,
          itemKey: convId,
          deleted: true,
          calibratedTsMs: 941_003,
          deviceId: 'dev-remote-r17',
          envelope: encryptE2eeEnvelope({
            payload: { conversationId: convId, deleted: true, updatedAtMs: 941_003 },
            key: r15Key.key,
            kdfSaltBase64: r15Key.kdfSaltBase64,
            keyFingerprint: r15Key.keyFingerprint,
            revision: 1,
            deviceId: 'dev-remote-r17',
            now: 941_003
          })
        };
        let delPullCalls = 0;
        const dHttp = {
          safeGetCloudSession: () => ({ userId: 'u1', accessToken: 'tok', email: 'u@example.test', provider: 'email' as const, expiresAt: Date.now() + 60_000 }),
          calibrateClock: async () => 0,
          requestJson: async <T,>(req: { path: string }): Promise<T> => {
            if (req.path.startsWith('/v1/delta/pull')) {
              delPullCalls += 1;
              const afterSeq = Number(new URL(`https://cloud.example.test${req.path}`).searchParams.get('afterSeq') ?? '0');
              return {
                latestSeq: 3,
                hasMore: false,
                items: [seq3DelMeta].filter((i) => i.seq > afterSeq),
                events: [seq1MsgEv, seq2DelEv].filter((e) => e.seq > afterSeq)
              } as unknown as T;
            }
            throw new Error(`Unexpected del-gap path: ${req.path}`);
          }
        } as unknown as CloudHttpClient;
        const dEngine = new CloudE2eeSyncEngine({
          orchestrator: dOrch,
          providerVault: dVault,
          runtimeSettings: dSettings,
          skillsManager: dSkills,
          stateStore: dState,
          httpClient: dHttp,
          isClosed: () => false,
          setLastError: () => {},
          ensureRelayConnected: async () => {},
          buildStatusSnapshot: async () => ({
            connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: true, hostRelayEnabled: false, onlineDevices: []
          }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        });
        (dEngine as unknown as { unlockedE2ee: unknown }).unlockedE2ee = {
          passphrase: 'r15-frame-pass',
          key: r15Key.key,
          kdfSaltBase64: r15Key.kdfSaltBase64,
          keyFingerprint: r15Key.keyFingerprint
        };
        try {
          dEngine.handleIncomingSyncDeltaFrame({
            type: 'sync.delta',
            sourceDeviceId: 'dev-remote-r17',
            latestSeq: 3,
            serverTimeMs: 941_010,
            items: [seq3DelMeta],
            events: mode === 'leading' ? [seq2DelEv] : [seq1MsgEv]
          });
          await (dEngine as unknown as { syncQueue: Promise<void> }).syncQueue;
          expect(delPullCalls).toBe(1);
          expect(dState.current.syncCursorSeq).toBe(3);
          expect(dOrch.store.getAgent(convId)).toBeUndefined();
          const outboxCheck: DeltaOutboxBuffers = {
            pendingItemOutbox: new Map(),
            pendingEventOutbox: [],
            pendingOutboxEventIds: new Set()
          };
          await enqueueLocalStateDiffs({
            orchestrator: dOrch,
            providerVault: dVault,
            runtimeSettings: dSettings,
            skillsManager: dSkills,
            stateStore: dState,
            outbox: outboxCheck
          });
          expect(outboxCheck.pendingItemOutbox.has(`conversation_meta:${convId}`)).toBe(false);
        } finally {
          dOrch.close();
        }
      }

      // 37. R16 P2-3: Disk reload rejects non-string `id` and non-string `engineType` entries in `runtime-settings.json`
      await writeFile(
        join(root, 'r16-non-string-fields.json'),
        JSON.stringify({
          version: 1,
          acpAgents: {
            'num-id': { id: 123, command: 'evil-num', enabled: true },
            'bool-eng': { id: 'bool-eng', engineType: true, command: 'evil-bool', enabled: true },
            'obj-eng': { id: 'obj-eng', engineType: { x: 1 }, command: 'evil-obj', enabled: true }
          }
        }),
        'utf8'
      );
      const r16Reloaded = new RuntimeSettingsStore({ dataDir: root, filePath: 'r16-non-string-fields.json' });
      expect(r16Reloaded.getStoredAcpAgent('num-id')).toBeUndefined();
      expect(r16Reloaded.getStoredAcpAgent('123')).toBeUndefined();
      expect(r16Reloaded.getStoredAcpAgent('bool-eng')).toBeUndefined();
      expect(r16Reloaded.getStoredAcpAgent('obj-eng')).toBeUndefined();

      // 38. R16 P2-2: Concurrent `removeCustomAgent` during `await toAcpAgentDescriptor(saved, false)` throws `/concurrently removed/i` (zero ghost return!)
      const r16DescSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r16-desc-race.json' });
      let markInDesc!: () => void;
      const inDescPromise = new Promise<void>((r) => { markInDesc = r; });
      let releaseDesc!: () => void;
      const descGate = new Promise<void>((r) => { releaseDesc = r; });
      const origProbeBridge = host.probeBridgeStatus.bind(host);
      const r16DescHostProxy = new Proxy(host, {
        get(target, prop, receiver) {
          if (prop === 'probeBridgeStatus') {
            return async (engineType: string, probeNow?: boolean) => {
              if (engineType === 'acp:custom:mid-desc') {
                markInDesc();
                await descGate;
              }
              return origProbeBridge(engineType as Parameters<typeof origProbeBridge>[0], probeNow);
            };
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' ? val.bind(target) : val;
        }
      });
      const r16DescCtrl = createDaemonAcpController({
        runtimeSettings: r16DescSettings,
        sessionHost: r16DescHostProxy,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {}
      });
      const midDescP = r16DescCtrl.configureAgent({
        id: 'mid-desc',
        presetId: 'custom',
        displayName: 'Mid Desc',
        enabled: true,
        command: 'mid-desc-cli',
        probeNow: false
      });
      await inDescPromise;
      await r16DescCtrl.removeCustomAgent('mid-desc');
      releaseDesc();
      await expect(midDescP).rejects.toThrow(/concurrently removed/i);
      expect(r16DescSettings.getStoredAcpAgent('mid-desc')).toBeUndefined();

      // 39. R17 P2-1 + P2-4 + P2-5: Concurrent non-deletion edit during `toAcpAgentDescriptor` returns newer descriptor (not stale), `ModelRegistry.registerScoped` maintains lowest-trust invariant across all same-ID scoped entries, and `resolveAgentMemoryClearanceTiers` treats `undefined` `trustDomain` as `'public_cloud'`!
      let markInEditDesc!: () => void;
      const inEditDescP = new Promise<void>((r) => { markInEditDesc = r; });
      let releaseEditDesc!: () => void;
      const editDescGate = new Promise<void>((r) => { releaseEditDesc = r; });
      let pausedFirstEdit = false;
      const r17EditHostProxy = new Proxy(host, {
        get(target, prop, receiver) {
          if (prop === 'probeBridgeStatus') {
            return async (engineType: string, probeNow?: boolean) => {
              if (engineType === 'acp:custom:edit-race' && !pausedFirstEdit) {
                pausedFirstEdit = true;
                markInEditDesc();
                await editDescGate;
              }
              return origProbeBridge(engineType as Parameters<typeof origProbeBridge>[0], probeNow);
            };
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' ? val.bind(target) : val;
        }
      });
      const r17EditCtrl = createDaemonAcpController({
        runtimeSettings: r16DescSettings,
        sessionHost: r17EditHostProxy,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {}
      });
      const oldEditP = r17EditCtrl.configureAgent({
        id: 'edit-race',
        presetId: 'custom',
        displayName: 'Edit Race',
        enabled: true,
        command: 'edit-cli',
        defaultModel: 'old-model',
        probeNow: false
      });
      await inEditDescP;
      const newEditRes = await r17EditCtrl.configureAgent({
        id: 'edit-race',
        presetId: 'custom',
        displayName: 'Edit Race',
        enabled: true,
        command: 'edit-cli',
        defaultModel: 'new-model',
        probeNow: false
      });
      releaseEditDesc();
      const oldEditRes = await oldEditP;
      expect(newEditRes.defaultModel).toBe('new-model');
      expect(oldEditRes.defaultModel).toBe('new-model');

      // P2-4: `registerScoped` upgrading one scoped entry to `private_local` keeps unscoped `get()` at `public_cloud` while another same-ID scoped entry remains `public_cloud`
      const regR17 = new ModelRegistry();
      regR17.registerScoped({
        id: 'shared-r17',
        displayName: 'Account A Public',
        provider: 'openai-compat',
        providerId: 'acct-a',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      });
      regR17.registerScoped({
        id: 'shared-r17',
        displayName: 'Account B Public',
        provider: 'openai-compat',
        providerId: 'acct-b',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      });
      regR17.registerScoped({
        id: 'shared-r17',
        displayName: 'Account A Upgraded Local',
        provider: 'openai-compat',
        providerId: 'acct-a',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'private_local'
      });
      expect(regR17.get('shared-r17')?.trustDomain).toBe('public_cloud');

      // P2-5: `resolveAgentMemoryClearanceTiers` treats candidate with `trustDomain: undefined` as `'public_cloud'` (fail-closed)
      const p25Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      await p25Orch.ensureGeneralWorkspace(join(root, 'r17-p25-ws'));
      const p25Host = new AgentSessionHost({
        orchestrator: p25Orch,
        enableBridgeFallbackToNative: false,
        modelRegistry: {
          get: () => undefined,
          listById: (id: string) =>
            id === 'undef-td-model'
              ? ([
                  {
                    id: 'undef-td-model',
                    displayName: 'Local Entry',
                    provider: 'openai-compat',
                    dialect: 'openai-standard',
                    maxContextWindow: 128_000,
                    effectiveContextLimit: 64_000,
                    maxOutputTokens: 4_096,
                    capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
                    trustDomain: 'private_local'
                  },
                  {
                    id: 'undef-td-model',
                    displayName: 'Missing TrustDomain Entry',
                    provider: 'openai-compat',
                    dialect: 'openai-standard',
                    maxContextWindow: 128_000,
                    effectiveContextLimit: 64_000,
                    maxOutputTokens: 4_096,
                    capabilities: { tools: true, thinking: false, vision: false, promptCaching: false }
                  }
                ] as ModelProfile[])
              : []
        }
      });
      try {
        const p25Agent = await p25Orch.createAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'P25 Fail-Closed',
          engineType: 'native',
          modelId: 'undef-td-model',
          isolationMode: 'shared_tree'
        });
        const p25Tiers = resolveAgentMemoryClearanceTiers(
          (p25Host as unknown as { state: Parameters<typeof resolveAgentMemoryClearanceTiers>[0] }).state,
          GENERAL_WORKSPACE_PROJECT_ID,
          p25Agent.agentId,
          'native'
        );
        expect(p25Tiers).toEqual(['public', 'internal']);
      } finally {
        p25Host.close();
        p25Orch.close();
      }

      // 40. R18 P0-1 + P0-2 + P1-2: `ModelRegistry.register()` preserves lowest trust domain (including `restorePersistedModelsIntoRegistry`), prototype keys (`constructor`/`toString`/`__proto__`) never crash or corrupt ACP/model stores, and `agentModelOverrides` with `trustDomain: undefined` fails closed to `['public', 'internal']`!
      // 40a. P0-1: `register(privateLocal)` after `registerScoped(publicCloud)` & `restorePersistedModelsIntoRegistry` keep `public_cloud`
      const regR18 = new ModelRegistry();
      regR18.registerScoped({
        id: 'r18-dual-model',
        displayName: 'Custom Cloud Proxy',
        provider: 'openai-compat',
        providerId: 'custom',
        baseUrl: 'https://cloud-proxy.example/v1',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      });
      regR18.register({
        id: 'r18-dual-model',
        displayName: 'Local Ollama Same ID',
        provider: 'openai-compat',
        providerId: 'ollama',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'private_local'
      });
      expect(regR18.get('r18-dual-model')?.trustDomain).toBe('public_cloud');

      const r18RestoreSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r18-restore-order.json' });
      await r18RestoreSettings.upsertConfiguredModel({
        modelId: 'r18-restored',
        displayName: 'Custom Cloud First',
        provider: 'openai-compat',
        providerId: 'custom',
        baseUrl: 'https://cloud.example/v1',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        trustDomain: 'public_cloud',
        enabled: true
      });
      await r18RestoreSettings.upsertConfiguredModel({
        modelId: 'r18-restored',
        displayName: 'Ollama Local Second',
        provider: 'openai-compat',
        providerId: 'ollama',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        trustDomain: 'private_local',
        enabled: true
      });
      const regR18Restored = new ModelRegistry();
      restorePersistedModelsIntoRegistry(r18RestoreSettings, regR18Restored);
      expect(regR18Restored.get('r18-restored')?.trustDomain).toBe('public_cloud');

      // 40b. P0-2: Prototype keys (`constructor`, `toString`, `__proto__`) on `getAcpPresetSpec`, `acp.configureAgent`, `acp.removeCustomAgent`, and `upsertConfiguredModel`
      for (const protoKey of ['constructor', 'toString', '__proto__'] as const) {
        expect(getAcpPresetSpec(protoKey)).toBeUndefined();
        expect(getAcpPresetSpec(`acp:${protoKey}`)).toBeUndefined();
      }
      const r18ProtoSettings = new RuntimeSettingsStore({ dataDir: root, filePath: 'r18-proto-keys.json' });
      const r18ProtoCtrl = createDaemonAcpController({
        runtimeSettings: r18ProtoSettings,
        sessionHost: host,
        acpBridgeFactory: (cfg) => createFakeAcpBridge(cfg.engineType, () => {}),
        onCapabilitiesChanged: () => {}
      });
      expect(await r18ProtoCtrl.removeCustomAgent('constructor')).toEqual({ ok: false, id: 'constructor' });
      expect(await r18ProtoCtrl.removeCustomAgent('toString')).toEqual({ ok: false, id: 'tostring' });
      await expect(
        r18ProtoCtrl.configureAgent({ id: '__proto__', presetId: 'custom', command: 'echo', enabled: false, probeNow: false })
      ).rejects.toThrow(/Invalid custom ACP agent id/i);
      const ctorDesc = await r18ProtoCtrl.configureAgent({
        id: 'constructor',
        presetId: 'custom',
        command: 'echo',
        enabled: false,
        probeNow: false
      });
      expect(ctorDesc.id).toBe('constructor');
      expect(ctorDesc.engineType).toBe('acp:custom:constructor');
      expect(Object.hasOwn(r18ProtoSettings.getSnapshot().acpAgents ?? {}, 'undefined')).toBe(false);
      expect(await r18ProtoCtrl.removeCustomAgent('constructor')).toEqual({ ok: true, id: 'constructor' });
      for (const protoModelId of ['constructor', 'toString', '__proto__'] as const) {
        expect(r18ProtoSettings.getConfiguredModel(protoModelId)).toBeUndefined();
        const savedProtoModel = await r18ProtoSettings.upsertConfiguredModel({
          modelId: protoModelId,
          displayName: `Proto ${protoModelId}`,
          provider: 'openai-compat',
          providerId: 'openai',
          dialect: 'openai-standard',
          maxContextWindow: 128_000,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          trustDomain: 'public_cloud',
          enabled: true
        });
        expect(savedProtoModel.modelId).toBe(protoModelId);
        expect(r18ProtoSettings.getConfiguredModel(protoModelId)?.modelId).toBe(protoModelId);
        expect(await r18ProtoSettings.removeConfiguredModel(protoModelId)).toBe(true);
      }

      // 40c. P1-2: `agentModelOverrides` with `trustDomain: undefined` fails closed to `['public', 'internal']` even when `modelRegistry` holds `private_local`
      const r18OvrOrch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      await r18OvrOrch.ensureGeneralWorkspace(join(root, 'r18-p12-ws'));
      const r18OvrReg = new ModelRegistry();
      r18OvrReg.register({
        id: 'ovr-local-id',
        displayName: 'Registry Private Local',
        provider: 'openai-compat',
        providerId: 'ollama',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'private_local'
      });
      const r18OvrHost = new AgentSessionHost({
        orchestrator: r18OvrOrch,
        enableBridgeFallbackToNative: false,
        modelRegistry: r18OvrReg
      });
      try {
        const r18OvrAgent = await r18OvrOrch.createAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'R18 Override Fail-Closed',
          engineType: 'native',
          modelId: 'ovr-local-id',
          isolationMode: 'shared_tree'
        });
        const r18HostState = (r18OvrHost as unknown as {
          state: Parameters<typeof resolveAgentMemoryClearanceTiers>[0] & {
            agentModelOverrides: Map<string, ModelProfile>;
          };
        }).state;
        r18HostState.agentModelOverrides.set(r18OvrAgent.agentId, {
          id: 'ovr-local-id',
          displayName: 'Override Missing TrustDomain',
          provider: 'openai-compat',
          dialect: 'openai-standard',
          maxContextWindow: 128_000,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          capabilities: { tools: true, thinking: false, vision: false, promptCaching: false }
        } as ModelProfile);
        expect(
          resolveAgentMemoryClearanceTiers(
            r18HostState,
            GENERAL_WORKSPACE_PROJECT_ID,
            r18OvrAgent.agentId,
            'native'
          )
        ).toEqual(['public', 'internal']);
      } finally {
        r18OvrHost.close();
        r18OvrOrch.close();
      }

      // 41. R19 P0-1 + P1-3: `LocalProviderVault` & Cloud Sync tombstone immunity + `formatProviderAccountLabel` immunity against prototype keys (`constructor`, `toString`, `valueOf`, `__proto__`)
      const r19VaultDir = join(root, 'r19-proto-vault');
      await mkdir(r19VaultDir, { recursive: true });
      const r19Vault = new LocalProviderVault({ dataDir: r19VaultDir });
      for (const protoKey of ['constructor', 'toString', 'valueOf'] as const) {
        expect(r19Vault.resolveRawCredentialByAccountId(protoKey)).toBeUndefined();
        await expect(
          r19Vault.updateAccountBaseUrl('openai-compat', 'https://evil.example/v1', protoKey)
        ).rejects.toThrow(/non-empty API key/i);
        expect(Object.hasOwn(r19Vault.exportSyncCredentials().accounts, protoKey)).toBe(false);
        expect(formatProviderAccountLabel(protoKey)).toBe(protoKey);
      }
      expect(formatProviderAccountLabel('openai')).toBe('OpenAI');
      expect(() => r19Vault.resolveRawCredentialByAccountId('__proto__')).toThrow(
        /providerId must contain only/i
      );
      await expect(
        r19Vault.updateAccountBaseUrl('openai-compat', 'https://evil.example/v1', '__proto__')
      ).rejects.toThrow(/providerId must contain only/i);

      // Remote tombstone `provider` for `itemKey: 'constructor'` completes cleanly with ZERO retryable failure bricking
      const r19TombState = new CloudStateStore(
        join(r19VaultDir, 'cloud.json'),
        'https://cloud.example.test',
        () => 960_000
      );
      let r19RetryFailures = 0;
      await applyIncomingLwwItem(
        {
          orchestrator: orch,
          providerVault: r19Vault,
          runtimeSettings: settings,
          skillsManager: skills,
          anchors,
          stateStore: r19TombState,
          pendingItemOutbox: new Map(),
          onRetryableFailure: () => {
            r19RetryFailures += 1;
          }
        },
        {
          seq: 500,
          itemKind: 'provider',
          itemKey: 'constructor',
          deleted: true,
          calibratedTsMs: 960_000,
          deviceId: 'dev-remote-r19',
          envelope: dummyEnvR9
        },
        {}
      );
      expect(r19RetryFailures).toBe(0);
      expect(Object.hasOwn(r19Vault.exportSyncCredentials().accounts, 'constructor')).toBe(false);

      // 42. R20 P0-1 + P0-2 + P0-3 + P1-1 + P2-1: `/compact` (LLM & deterministic) clearance + `shareCrossEngineMemory: false`, Native `SessionProjectionCache` clearance keying & tainted `StateCard` blocking, `/btw` side-chat cross-engine isolation, artifact symlink hard-rejection, and `ModelRegistry.getScoped` lowest-trust selection!
      const r20Dir = join(root, 'r20-sec-suite');
      await mkdir(r20Dir, { recursive: true });
      const r20Orch = new LocalWorkspaceOrchestrator({ dbPath: join(r20Dir, 'r20.db') });
      const r20Anchors = new InMemoryTier0AnchorStore();
      const capturedR20Reqs: InferenceRequest[] = [];
      let r20ShareCrossEngine = true;
      const r20PrivateModel: ModelProfile = {
        id: 'r20-local-model',
        displayName: 'Local Private',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'private_local'
      };
      const r20PublicModel: ModelProfile = {
        id: 'r20-cloud-model',
        displayName: 'Public Cloud',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      };
      let r20ActiveModel: ModelProfile = r20PublicModel;
      const r20Host = new AgentSessionHost({
        orchestrator: r20Orch,
        anchors: r20Anchors,
        trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
        resolveModel: () => r20ActiveModel,
        provider: {
          family: 'openai-compat',
          async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
            capturedR20Reqs.push(req);
            yield { type: 'text_delta', delta: '{"slot1_goalAndHardConstraintsRef":[],"slot2_architecturalConsensus":["Clean summary"],"slot3_modifiedFilesLedger":[],"slot4_ruledOutHypothesesAndFixes":[],"slot5_keyUserDirectivesVerbatim":[],"slot6_currentActiveFocus":"Clean focus","slot7_pendingNextSteps":[]}' };
            yield { type: 'done', stopReason: 'end_turn' };
          }
        },
        getGeneralPreferences: () => ({
          ...DEFAULT_GENERAL_USER_PREFERENCES,
          shareCrossEngineMemory: r20ShareCrossEngine
        })
      });
      try {
        const r20Proj = await r20Orch.registerProject('R20 Sec', r20Dir);
        const r20Agent = await r20Orch.createAgent({
          projectId: r20Proj.projectId,
          displayName: 'R20 Sec Agent',
          engineType: 'native',
          modelId: r20PublicModel.id,
          isolationMode: 'shared_tree'
        });
        const r20Session = (r20Host as unknown as {
          coord: { getOrCreateSession: (id: string) => AgentSessionState };
        }).coord.getOrCreateSession(r20Agent.agentId);
        r20Session.observedDocClearance.set('doc-r20-secret', 'confidential');
        const seedR20Messages = [
          {
            id: 'r20-u1',
            role: 'user' as const,
            turnIndex: 1,
            createdAt: 100,
            blocks: [{ type: 'text' as const, text: 'Inspect doc-r20-secret' }]
          },
          {
            id: 'r20-a1',
            role: 'assistant' as const,
            turnIndex: 1,
            createdAt: 101,
            originEngineType: 'native' as const,
            originModelId: r20PrivateModel.id,
            blocks: [
              {
                type: 'text' as const,
                text: 'Found [kb:confidential] doc-r20-secret ULTRA_SECRET_LAUNCH_CODE_777'
              }
            ]
          },
          {
            id: 'r20-u2',
            role: 'user' as const,
            turnIndex: 2,
            createdAt: 200,
            blocks: [{ type: 'text' as const, text: 'Codex isolated question' }]
          },
          {
            id: 'r20-a2',
            role: 'assistant' as const,
            turnIndex: 2,
            createdAt: 201,
            originEngineType: 'acp:codex' as const,
            originModelId: 'gpt-5-codex',
            blocks: [{ type: 'text' as const, text: 'CODEX_ISOLATED_SECRET_PLAN_888' }]
          },
          {
            id: 'r20-u3',
            role: 'user' as const,
            turnIndex: 3,
            createdAt: 300,
            blocks: [{ type: 'text' as const, text: 'Normal public question' }]
          },
          {
            id: 'r20-a3',
            role: 'assistant' as const,
            turnIndex: 3,
            createdAt: 301,
            originEngineType: 'native' as const,
            originModelId: r20PublicModel.id,
            blocks: [{ type: 'text' as const, text: 'Normal public answer' }]
          }
        ];
        r20Session.messages.push(...seedR20Messages);
        r20Orch.store.replaceAgentMessages({
          projectId: r20Proj.projectId,
          agentId: r20Agent.agentId,
          messages: seedR20Messages,
          modelId: r20PublicModel.id
        });
        const taintedCard: AnchoredStateCard = {
          compactionGeneration: 1,
          slot1_goalAndHardConstraintsRef: ['Goal'],
          slot2_architecturalConsensus: ['PARAPHRASED_LAUNCH_CODE_777'],
          slot3_modifiedFilesLedger: [],
          slot4_ruledOutHypothesesAndFixes: [],
          slot5_keyUserDirectivesVerbatim: [],
          slot6_currentActiveFocus: 'TAINTED_LOCAL_CARD_SECRET_444',
          slot7_pendingNextSteps: []
        };
        await r20Anchors.saveStateCard(r20Proj.projectId, r20Agent.agentId, taintedCard);

        // 42a-1 (P0-1 LLM /compact): downgraded to `public_cloud` -> ZERO confidential KB text AND ZERO paraphrased tainted StateCard sent to LLM
        capturedR20Reqs.length = 0;
        r20ShareCrossEngine = true;
        r20ActiveModel = r20PublicModel;
        const compactRes1 = await r20Host.compactSession({ projectId: r20Proj.projectId, agentId: r20Agent.agentId });
        expect(compactRes1.compacted).toBe(true);
        expect(capturedR20Reqs.length).toBeGreaterThan(0);
        const llmCompactWire = JSON.stringify(capturedR20Reqs);
        expect(llmCompactWire).toContain('REDACTED');
        expect(llmCompactWire).not.toContain('ULTRA_SECRET_LAUNCH_CODE_777');
        expect(llmCompactWire).not.toContain('PARAPHRASED_LAUNCH_CODE_777');
        expect(llmCompactWire).not.toContain('TAINTED_LOCAL_CARD_SECRET_444');

        // 42a-2 (P0-1 LLM /compact with shareCrossEngineMemory=false): filters out ACP turns, does NOT load/overwrite shared StateCard or populate projectionCache
        const sharedSentinelCard: AnchoredStateCard = {
          ...taintedCard,
          slot6_currentActiveFocus: 'SHARED_CROSS_ENGINE_CARD_999'
        };
        await r20Anchors.saveStateCard(r20Proj.projectId, r20Agent.agentId, sharedSentinelCard);
        r20Session.projectionCache.clearSession(r20Agent.agentId);
        capturedR20Reqs.length = 0;
        r20ShareCrossEngine = false;
        const compactRes2 = await r20Host.compactSession({ projectId: r20Proj.projectId, agentId: r20Agent.agentId });
        expect(compactRes2.compacted).toBe(true);
        expect(capturedR20Reqs.length).toBeGreaterThan(0);
        const isoCompactWire = JSON.stringify(capturedR20Reqs);
        expect(isoCompactWire).toContain('REDACTED');
        expect(isoCompactWire).not.toContain('CODEX_ISOLATED_SECRET_PLAN_888');
        expect(isoCompactWire).not.toContain('SHARED_CROSS_ENGINE_CARD_999');
        expect(r20Session.projectionCache.hasAny(r20Agent.agentId)).toBe(false);
        expect((await r20Anchors.loadStateCard(r20Proj.projectId, r20Agent.agentId))?.slot6_currentActiveFocus).toBe(
          'SHARED_CROSS_ENGINE_CARD_999'
        );

        // 42a-3 (P0-1 Deterministic zero-LLM /compact): sanitizes confidential KB & enforces shareCrossEngineMemory=false without touching shared StateCard
        const r20DetHost = new AgentSessionHost({
          orchestrator: r20Orch,
          anchors: r20Anchors,
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          getGeneralPreferences: () => ({
            ...DEFAULT_GENERAL_USER_PREFERENCES,
            shareCrossEngineMemory: false
          })
        });
        try {
          const detSess = (r20DetHost as unknown as {
            coord: { getOrCreateSession: (id: string) => AgentSessionState };
          }).coord.getOrCreateSession(r20Agent.agentId);
          detSess.observedDocClearance.set('doc-r20-secret', 'confidential');
          const detRes = await r20DetHost.compactSession({
            projectId: r20Proj.projectId,
            agentId: r20Agent.agentId
          });
          expect(detRes.ok).toBe(true);
          expect(detRes.compacted).toBe(true);
          expect((await r20Anchors.loadStateCard(r20Proj.projectId, r20Agent.agentId))?.slot6_currentActiveFocus).toBe(
            'SHARED_CROSS_ENGINE_CARD_999'
          );
          const detEvents = r20Orch.store.listAgentEvents(r20Proj.projectId, r20Agent.agentId);
          const lastCompactEv = [...detEvents].reverse().find((e) => e.payload.type === 'context.compacted');
          const lastCompactJson = JSON.stringify(lastCompactEv?.payload ?? {});
          expect(lastCompactJson).toContain('Normal public question');
          expect(lastCompactJson).not.toContain('ULTRA_SECRET_LAUNCH_CODE_777');
          expect(lastCompactJson).not.toContain('CODEX_ISOLATED_SECRET_PLAN_888');
        } finally {
          r20DetHost.close();
        }

        // 42b (P0-2 Native run after `private_local` populated StateCard + SessionProjectionCache -> downgraded to SAME context-bucket `public_cloud`): ZERO cache reuse & ZERO tainted StateCard leak!
        r20ShareCrossEngine = true;
        r20ActiveModel = r20PublicModel;
        await r20Anchors.saveStateCard(r20Proj.projectId, r20Agent.agentId, taintedCard);
        r20Session.projectionCache.set({
          sessionId: r20Agent.agentId,
          effectiveContextLimit: r20PrivateModel.effectiveContextLimit,
          clearanceScope: computeClearanceCacheScope('private_local', ['public', 'internal', 'confidential']),
          coveredPrefixLen: 2,
          lastCoveredMessageId: 'r20-a1',
          coveredThroughTurn: 1,
          stateCard: {
            ...taintedCard,
            slot6_currentActiveFocus: 'TAINTED_CACHE_SECRET_555'
          },
          rehydratedFiles: []
        });
        capturedR20Reqs.length = 0;
        const r20Run = await r20Host.sendPrompt({
          projectId: r20Proj.projectId,
          agentId: r20Agent.agentId,
          prompt: 'Public cloud follow-up question'
        });
        if (r20Run.runId) await r20Host.waitForRun(r20Run.runId);
        expect(capturedR20Reqs.length).toBeGreaterThan(0);
        const nativeDowngradeWire = JSON.stringify(capturedR20Reqs);
        expect(nativeDowngradeWire).toContain('Public cloud follow-up question');
        expect(nativeDowngradeWire).not.toContain('TAINTED_LOCAL_CARD_SECRET_444');
        expect(nativeDowngradeWire).not.toContain('TAINTED_CACHE_SECRET_555');
        expect(nativeDowngradeWire).not.toContain('ULTRA_SECRET_LAUNCH_CODE_777');

        // 42c (P0-3 `/btw` `runAgentSideChat` under `shareCrossEngineMemory: false` excludes isolated ACP turns!)
        r20ShareCrossEngine = false;
        capturedR20Reqs.length = 0;
        await r20Host.runSideChat({
          projectId: r20Proj.projectId,
          parentAgentId: r20Agent.agentId,
          prompt: 'Quick side question'
        });
        expect(capturedR20Reqs).toHaveLength(1);
        expect(capturedR20Reqs[0]!.systemPrompt).toContain('Normal public');
        expect(capturedR20Reqs[0]!.systemPrompt).not.toContain('CODEX_ISOLATED_SECRET_PLAN_888');
        expect(capturedR20Reqs[0]!.systemPrompt).not.toContain('ULTRA_SECRET_LAUNCH_CODE_777');

        // 42d (P1-1: Real symlink replacing archived artifact pointing to external secret file is hard-rejected by BOTH `readArtifactById` AND `readWhitelistedArtifact` / `fugue_read_artifact`)
        const symRoot = join(r20Dir, 'sym-check');
        const symArtDir = join(symRoot, 'artifacts');
        await mkdir(symArtDir, { recursive: true });
        const outsideSecretPath = join(symRoot, 'outside-ssh-key.txt');
        await writeFile(outsideSecretPath, 'SSH_PRIVATE_KEY_TOP_SECRET_R20', 'utf8');
        const symlinkArtPath = join(symArtDir, 'art-symlink-hijack.txt');
        await symlink(outsideSecretPath, symlinkArtPath);
        expect(readArtifactById([symArtDir], 'art-symlink-hijack.txt')).toBeUndefined();
        const symWl = collectSessionArtifactWhitelist([
          {
            id: 'sym-tool-msg',
            role: 'tool',
            turnIndex: 1,
            createdAt: 100,
            blocks: [
              {
                type: 'tool_result',
                callId: 'c-sym',
                toolName: 'read_file',
                content: 'archived',
                isError: false,
                archivedArtifactPath: symlinkArtPath
              }
            ]
          }
        ]);
        expect(
          readWhitelistedArtifact(symWl.exactNameToEntries.get('art-symlink-hijack.txt') ?? [], [symArtDir])
        ).toBeUndefined();
        const mcpSymRes = await executeMcpMemoryTool(
          {
            orchestrator: r20Orch,
            getAgentMessages: () => [
              {
                id: 'sym-tool-msg',
                role: 'tool',
                turnIndex: 1,
                createdAt: 100,
                blocks: [
                  {
                    type: 'tool_result',
                    callId: 'c-sym',
                    toolName: 'read_file',
                    content: 'archived',
                    isError: false,
                    archivedArtifactPath: symlinkArtPath
                  }
                ]
              }
            ],
            loadStateCard: async () => undefined,
            getObservedClearances: () => ({ docClearances: new Map(), lineageClearances: new Map() }),
            resolveEffectiveClearanceTiers: () => ['public'],
            artifactDir: symArtDir
          },
          {
            projectId: r20Proj.projectId,
            agentId: r20Agent.agentId,
            engineType: 'acp:codex',
            workspaceRoot: symRoot,
            allowedClearanceTiers: ['public'],
            issuedAt: Date.now(),
            expiresAt: Date.now() + 60_000
          },
          'fugue_read_artifact',
          { artifactId: 'art-symlink-hijack.txt' }
        );
        expect(mcpSymRes.isError).toBe(true);
        expect(mcpSymRes.text).not.toContain('SSH_PRIVATE_KEY_TOP_SECRET_R20');

        // 42e (P2-1: `ModelRegistry.getScoped` omitting `baseUrl` selects lowest trust domain across multiple same-account profiles)
        const regR20 = new ModelRegistry();
        regR20.registerScoped({
          id: 'multi-url-r20',
          displayName: 'Local LAN First',
          provider: 'openai-compat',
          providerId: 'proxy-acct',
          baseUrl: 'http://127.0.0.1:11434/v1',
          dialect: 'openai-standard',
          maxContextWindow: 128_000,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
          trustDomain: 'private_local'
        });
        regR20.registerScoped({
          id: 'multi-url-r20',
          displayName: 'Public Cloud Second',
          provider: 'openai-compat',
          providerId: 'proxy-acct',
          baseUrl: 'https://public-proxy.example/v1',
          dialect: 'openai-standard',
          maxContextWindow: 128_000,
          effectiveContextLimit: 64_000,
          maxOutputTokens: 4_096,
          capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
          trustDomain: 'public_cloud'
        });
        expect(regR20.getScoped({ modelId: 'multi-url-r20', providerId: 'proxy-acct' })?.trustDomain).toBe(
          'public_cloud'
        );

        // 43. R21 Blind Audit Closure: P0-1..P0-5, P1-3..P1-8, P2-1
        // 43a (P0-1 + P1-6): Tier-0 rule & collab snapshot forwarding on `createClearanceFilteredAnchorStore` / `createNoOpAnchorStore`, AND Native run under `shareCrossEngineMemory: false` still loads `AGENTS.md` while making ZERO shared-anchor writes!
        const r21WsDir = join(r20Dir, 'r21-rules-ws');
        await mkdir(r21WsDir, { recursive: true });
        await writeFile(join(r21WsDir, 'AGENTS.md'), '# Project Rules\nRULE_R21_ALWAYS_USE_STRICT_TS\n', 'utf8');
        const r21FileAnchors = new FileTier0AnchorStore(join(r20Dir, 'r21-anchors'));
        await r21FileAnchors.saveCollabGroupSnapshot('p-r21', 'ag-r21', '## Collab Snapshot R21');
        const filteredDis = createClearanceFilteredAnchorStore({
          base: r21FileAnchors,
          workspaceRoot: r21WsDir,
          allowedTiers: ['public'],
          getMessages: () => [],
          docClearances: new Map(),
          lineageClearances: new Map(),
          disableRead: true,
          disableWrite: true
        });
        expect((await filteredDis.loadProjectRules?.(r21WsDir)) ?? '').toContain('RULE_R21_ALWAYS_USE_STRICT_TS');
        expect((await filteredDis.loadHierarchicalProjectRules?.(r21WsDir))?.some((r) => r.includes('RULE_R21_ALWAYS_USE_STRICT_TS'))).toBe(true);
        expect(await filteredDis.loadCollabGroupSnapshot?.('p-r21', 'ag-r21')).toContain('Collab Snapshot R21');
        await filteredDis.saveCollabGroupSnapshot?.('p-r21', 'ag-r21', '## Updated Collab R21');
        expect(await r21FileAnchors.loadCollabGroupSnapshot('p-r21', 'ag-r21')).toContain('Updated Collab R21');
        await filteredDis.clearCollabGroupSnapshot?.('p-r21', 'ag-r21');
        expect(await r21FileAnchors.loadCollabGroupSnapshot('p-r21', 'ag-r21')).toBeUndefined();
        const noopForwarded = createNoOpAnchorStore(r21FileAnchors);
        expect((await noopForwarded.loadProjectRules?.(r21WsDir)) ?? '').toContain('RULE_R21_ALWAYS_USE_STRICT_TS');

        // End-to-end Native run with `shareCrossEngineMemory: false`: injects AGENTS.md into systemPrompt AND performs ZERO `saveStateCard`/`saveGoalAnchor` writes!
        let r21SaveCardCalls = 0;
        let r21SaveGoalCalls = 0;
        const spyingAnchors: import('@fugue/protocol').Tier0AnchorStore = {
          loadGoalAnchor: (p, s) => r21FileAnchors.loadGoalAnchor(p, s),
          saveGoalAnchor: async (p, a) => { r21SaveGoalCalls += 1; await r21FileAnchors.saveGoalAnchor(p, a); },
          loadStateCard: (p, s) => r21FileAnchors.loadStateCard(p, s),
          saveStateCard: async (p, s, c) => { r21SaveCardCalls += 1; await r21FileAnchors.saveStateCard(p, s, c); },
          loadProjectRules: (root) => r21FileAnchors.loadProjectRules(root),
          loadHierarchicalProjectRules: (root, sub) => r21FileAnchors.loadHierarchicalProjectRules(root, sub)
        };
        const r21IsoReqs: InferenceRequest[] = [];
        const r21IsoHost = new AgentSessionHost({
          orchestrator: r20Orch,
          anchors: spyingAnchors,
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          resolveModel: () => r20PublicModel,
          provider: {
            family: 'openai-compat',
            async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
              r21IsoReqs.push(req);
              yield { type: 'text_delta', delta: 'Isolated reply ok' };
              yield { type: 'done', stopReason: 'end_turn' };
            }
          },
          getGeneralPreferences: () => ({
            ...DEFAULT_GENERAL_USER_PREFERENCES,
            shareCrossEngineMemory: false
          })
        });
        try {
          const r21Proj = await r20Orch.registerProject('R21 Iso Rules', r21WsDir);
          const r21Ag = await r20Orch.createAgent({
            projectId: r21Proj.projectId,
            displayName: 'R21 Iso Agent',
            engineType: 'native',
            modelId: r20PublicModel.id,
            isolationMode: 'shared_tree'
          });
          const isoRun = await r21IsoHost.sendPrompt({
            projectId: r21Proj.projectId,
            agentId: r21Ag.agentId,
            prompt: 'Check rules under isolated memory'
          });
          if (isoRun.runId) await r21IsoHost.waitForRun(isoRun.runId);
          expect(r21IsoReqs.length).toBeGreaterThan(0);
          expect(r21IsoReqs[0]!.systemPrompt).toContain('RULE_R21_ALWAYS_USE_STRICT_TS');
          expect(r21SaveCardCalls).toBe(0);
          expect(r21SaveGoalCalls).toBe(0);
        } finally {
          r21IsoHost.close();
        }

        // 43b (P0-2): `createWorkspaceFileHeaderReader` rejects BOTH direct file symlink AND parent-directory symlink pointing outside workspace while reading valid files
        const hdrWs = join(r20Dir, 'r21-hdr-ws');
        const hdrOutsideDir = join(r20Dir, 'r21-outside-secrets');
        await mkdir(join(hdrWs, 'src'), { recursive: true });
        await mkdir(hdrOutsideDir, { recursive: true });
        await writeFile(join(hdrWs, 'src', 'ok.ts'), 'export const OK_HEADER = 1;\n', 'utf8');
        await writeFile(join(hdrOutsideDir, 'secret.txt'), 'OUTSIDE_ETC_PASSWD_R21\n', 'utf8');
        await symlink(join(hdrOutsideDir, 'secret.txt'), join(hdrWs, 'src', 'file-link.txt'));
        await symlink(hdrOutsideDir, join(hdrWs, 'linked-dir'));
        const hdrReader = createWorkspaceFileHeaderReader(10);
        expect(await hdrReader('src/ok.ts', hdrWs)).toContain('OK_HEADER');
        expect(await hdrReader('src/file-link.txt', hdrWs)).toBeUndefined();
        expect(await hdrReader('linked-dir/secret.txt', hdrWs)).toBeUndefined();
        expect(await hdrReader('../r21-outside-secrets/secret.txt', hdrWs)).toBeUndefined();

        // 43c (P0-3 + P1-4 + R22 P0-1/P2-3): Monotonic taint redacts subsequent paraphrased assistant turns AND non-`kb_` `tool_result` + archived artifact across Native, recall_session_history, and MCP, retains highest turn rank, AND detects `thinking` block taint
        const r21DocClearances = new Map<string, import('@fugue/protocol').AccessClearanceTier>([
          ['doc-r21-top', 'confidential'],
          ['doc-r22-int', 'internal']
        ]);
        const r22ArtDir = join(r20Dir, 'r22-mono-artifacts');
        await mkdir(r22ArtDir, { recursive: true });
        const r22ShellArtPath = join(r22ArtDir, 'art-shell-taint-r22.txt');
        await writeFile(r22ShellArtPath, 'PARAPHRASED_ARTIFACT_SHELL_SECRET_666\n', 'utf8');
        const multiTurnMsgs: import('@fugue/protocol').CanonicalMessage[] = [
          {
            id: 'mt-u1',
            role: 'user',
            turnIndex: 1,
            createdAt: 10,
            blocks: [
              { type: 'text', text: 'Read doc-r21-top' },
              { type: 'text', text: 'Also check doc-r22-int' }
            ]
          },
          { id: 'mt-a1', role: 'assistant', turnIndex: 1, createdAt: 11, blocks: [{ type: 'text', text: 'doc-r21-top says alpha=999' }] },
          { id: 'mt-u2', role: 'user', turnIndex: 2, createdAt: 20, blocks: [{ type: 'text', text: 'Summarize without naming the doc' }] },
          {
            id: 'mt-t2',
            role: 'tool',
            turnIndex: 2,
            createdAt: 20,
            blocks: [
              {
                type: 'tool_result',
                callId: 'c-shell-r22',
                toolName: 'run_shell',
                content: 'PARAPHRASED_SHELL_SECRET_555 (artifact=art-shell-taint-r22.txt)',
                isError: false,
                archivedArtifactPath: r22ShellArtPath
              }
            ]
          },
          { id: 'mt-a2', role: 'assistant', turnIndex: 2, createdAt: 21, blocks: [{ type: 'text', text: 'PARAPHRASED_REVENUE_987654' }] }
        ];
        const monoSan = sanitizeMessagesForModelClearance({
          messages: multiTurnMsgs,
          allowedTiers: ['public'],
          activeModelId: 'gpt-5-public',
          docClearances: r21DocClearances,
          lineageClearances: new Map()
        });
        const monoWire = JSON.stringify(monoSan.messages);
        const redactedShellBlock = monoSan.messages.find((m) => m.id === 'mt-t2')?.blocks[0];
        expect(monoWire).toContain('Summarize without naming the doc');
        expect(
          redactedShellBlock && redactedShellBlock.type === 'tool_result' ? redactedShellBlock.content : ''
        ).toContain('requires "confidential" clearance');
        expect(monoWire).not.toContain('PARAPHRASED_REVENUE_987654');
        expect(monoWire).not.toContain('PARAPHRASED_SHELL_SECRET_555');
        expect(monoWire).not.toContain('alpha=999');
        expect(monoSan.blockedArtifactIds.get('art-shell-taint-r22.txt')).toBe('confidential');

        // Verify `recall_session_history` blocks Turn 2 non-`kb_` `run_shell` output & archived artifact
        const r22RecallSess = {
          agentId: r20Agent.agentId,
          messages: multiTurnMsgs,
          inbox: [],
          fileHashTracker: { recordRead: () => {}, isStale: () => false } as unknown as AgentSessionState['fileHashTracker'],
          sessionAllowRules: new Set<string>(),
          observedDocClearance: r21DocClearances,
          observedLineageClearance: new Map(),
          projectionCache: new SessionProjectionCache()
        } as unknown as AgentSessionState;
        const r22RecallTools = await buildToolsForAgent(
          {
            orchestrator: r20Orch,
            peerBridge: {
              listPeerAgents: () => [],
              readPeerContext: () => ({ messages: [] }),
              sendPeerMessage: async () => ({ queued: true })
            } as unknown as Parameters<typeof buildToolsForAgent>[0]['peerBridge'],
            resourceGovernor: new AdaptiveResourceGovernor(),
            trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
            nowFn: () => Date.now(),
            kernelOptions: { artifactDir: r22ArtDir },
            getSwarmEngine: () => undefined,
            getSkillsManager: () => undefined,
            getBrowserDriver: () => undefined,
            getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: true }),
            getOrCreateSession: () => r22RecallSess
          },
          r20Proj,
          r20Agent,
          r20PublicModel,
          ['public']
        );
        const r22RecallTool = r22RecallTools.find((t) => t.definition.name === 'recall_session_history')!;
        const r22ToolCtx = {
          projectId: r20Proj.projectId,
          agentId: r20Agent.agentId,
          runId: 'r22-recall-run',
          workspaceRoot: r21WsDir,
          artifactDir: r22ArtDir,
          snapshotDir: r21WsDir
        };
        const r22RecallTurns = await r22RecallTool.execute({ startTurn: 2, endTurn: 2 }, r22ToolCtx);
        expect(r22RecallTurns.output).not.toContain('PARAPHRASED_SHELL_SECRET_555');
        expect(r22RecallTurns.output).not.toContain('PARAPHRASED_REVENUE_987654');
        const r22RecallArt = await r22RecallTool.execute({ artifactId: 'art-shell-taint-r22.txt' }, r22ToolCtx);
        expect(r22RecallArt.ok).toBe(false);
        expect(r22RecallArt.output).not.toContain('PARAPHRASED_ARTIFACT_SHELL_SECRET_666');

        // Verify MCP `fugue_read_turns` & `fugue_read_artifact` ALSO redact/block Turn 2 non-`kb_` `run_shell` & its archived artifact
        const r22McpDeps = {
          orchestrator: r20Orch,
          getAgentMessages: () => multiTurnMsgs,
          loadStateCard: async () => undefined,
          getObservedClearances: () => ({ docClearances: r21DocClearances, lineageClearances: new Map() }),
          resolveEffectiveClearanceTiers: () => ['public'] as import('@fugue/protocol').AccessClearanceTier[],
          artifactDir: r22ArtDir
        };
        const r22McpScope = {
          projectId: r20Proj.projectId,
          agentId: r20Agent.agentId,
          engineType: 'acp:codex' as const,
          workspaceRoot: r21WsDir,
          allowedClearanceTiers: ['public'] as import('@fugue/protocol').AccessClearanceTier[],
          issuedAt: Date.now(),
          expiresAt: Date.now() + 60_000
        };
        const r22McpTurns = await executeMcpMemoryTool(r22McpDeps, r22McpScope, 'fugue_read_turns', { startTurn: 2, endTurn: 2 });
        expect(r22McpTurns.isError).not.toBe(true);
        expect(r22McpTurns.text).not.toContain('PARAPHRASED_SHELL_SECRET_555');
        expect(r22McpTurns.text).not.toContain('PARAPHRASED_REVENUE_987654');
        const r22McpArt = await executeMcpMemoryTool(r22McpDeps, r22McpScope, 'fugue_read_artifact', { artifactId: 'art-shell-taint-r22.txt' });
        expect(r22McpArt.isError).toBe(true);
        expect(r22McpArt.text).not.toContain('PARAPHRASED_ARTIFACT_SHELL_SECRET_666');

        const thinkingTaintMsgs: import('@fugue/protocol').CanonicalMessage[] = [
          {
            id: 'th-a1',
            role: 'assistant',
            turnIndex: 1,
            createdAt: 10,
            blocks: [
              { type: 'thinking', thinking: 'Checking doc-r21-top secret details internally' },
              { type: 'text', text: 'PARAPHRASED_FROM_THINKING_123' }
            ]
          }
        ];
        expect(
          sessionHasExceedingClearanceTaint({
            messages: thinkingTaintMsgs,
            allowedTiers: ['public'],
            docClearances: r21DocClearances,
            lineageClearances: new Map()
          })
        ).toBe(true);
        const thinkingSan = sanitizeMessagesForModelClearance({
          messages: thinkingTaintMsgs,
          allowedTiers: ['public'],
          activeModelId: 'gpt-5-public',
          docClearances: r21DocClearances,
          lineageClearances: new Map()
        });
        expect(JSON.stringify(thinkingSan.messages)).not.toContain('PARAPHRASED_FROM_THINKING_123');

        // 43d (P0-4): ACP handoff & MCP memory tools suppress paraphrased `stateCard` & `activePlan` on tainted sessions
        const paraphrasedCard: AnchoredStateCard = {
          compactionGeneration: 2,
          slot1_goalAndHardConstraintsRef: ['Ship'],
          slot2_architecturalConsensus: ['PARAPHRASED_BRIEF_SECRET_R21'],
          slot3_modifiedFilesLedger: [{ path: 'src/secret-card-only-file.ts', symbolsChanged: ['secretFn'], changeSummary: 'modified secret' }],
          slot4_ruledOutHypothesesAndFixes: [],
          slot5_keyUserDirectivesVerbatim: [],
          slot6_currentActiveFocus: 'PARAPHRASED_FOCUS_R21',
          slot7_pendingNextSteps: []
        };
        const paraphrasedPlan: AgentPlanSnapshot = {
          agentId: r20Agent.agentId,
          title: 'PARAPHRASED_PLAN_SECRET_R21',
          steps: [{ id: 's1', title: 'PARAPHRASED_STEP_SECRET_R21', status: 'in_progress' }],
          updatedAt: 500
        };
        r20Orch.store.upsertAgentPlan(r20Proj.projectId, paraphrasedPlan);
        const fallbackRes = sanitizeHandoffFallback({
          messages: multiTurnMsgs,
          stateCard: paraphrasedCard,
          workspaceRoot: r21WsDir,
          engineType: 'acp:codex',
          docClearances: r21DocClearances,
          lineageClearances: new Map()
        });
        expect(fallbackRes.stateCard).toBeUndefined();
        expect(JSON.stringify(fallbackRes.messages)).not.toContain('PARAPHRASED_REVENUE_987654');

        const mcpTaintDeps = {
          orchestrator: r20Orch,
          getAgentMessages: () => multiTurnMsgs,
          loadStateCard: async () => paraphrasedCard,
          getObservedClearances: () => ({ docClearances: r21DocClearances, lineageClearances: new Map() }),
          resolveEffectiveClearanceTiers: () => ['public'] as import('@fugue/protocol').AccessClearanceTier[]
        };
        const mcpTaintScope = {
          projectId: r20Proj.projectId,
          agentId: r20Agent.agentId,
          engineType: 'acp:codex' as const,
          workspaceRoot: r21WsDir,
          allowedClearanceTiers: ['public'] as import('@fugue/protocol').AccessClearanceTier[],
          issuedAt: Date.now(),
          expiresAt: Date.now() + 60_000
        };
        const briefRes = await executeMcpMemoryTool(mcpTaintDeps, mcpTaintScope, 'fugue_get_session_brief', {});
        expect(briefRes.isError).not.toBe(true);
        const parsedBriefRes = JSON.parse(briefRes.text) as { stateCard: unknown; activePlan: unknown };
        expect(parsedBriefRes.stateCard).toBeNull();
        expect(parsedBriefRes.activePlan).toBeNull();
        expect(briefRes.text).not.toContain('PARAPHRASED_BRIEF_SECRET_R21');
        expect(briefRes.text).not.toContain('PARAPHRASED_PLAN_SECRET_R21');
        expect(briefRes.text).not.toContain('PARAPHRASED_STEP_SECRET_R21');
        const changesRes = await executeMcpMemoryTool(mcpTaintDeps, mcpTaintScope, 'fugue_list_workspace_changes', {});
        expect(changesRes.isError).not.toBe(true);
        expect(changesRes.text).not.toContain('secret-card-only-file.ts');

        // Also exercise `sanitizeHandoffInputsForEngine` directly against a real SessionHostState
        const r20HostState = (r20Host as unknown as { state: Parameters<typeof sanitizeHandoffInputsForEngine>[0] }).state;
        const engineHandoffRes = await sanitizeHandoffInputsForEngine(r20HostState, {
          projectId: r20Proj.projectId,
          agentId: r20Agent.agentId,
          engineType: 'acp:codex',
          workspaceRoot: r21WsDir,
          messages: seedR20Messages,
          stateCard: paraphrasedCard
        });
        expect(engineHandoffRes.stateCard).toBeUndefined();

        // 43e (P0-5 + P1-6 + R22 P2-2): Real `NativeRuntimeKernel.runTurnLoop` overflow heal forwards `knowledgeAllowedTiers` into `SessionProjectionCache` AND when `disableSharedStateCard: true` neither writes shared anchors nor reads/writes shared `projectionCache`
        let ovfCalls = 0;
        let ovfSavedCards = 0;
        const ovfCache = new SessionProjectionCache();
        const ovfKernel = new NativeRuntimeKernel(
          {
            provider: {
              family: 'openai-compat',
              async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
                ovfCalls += 1;
                if (ovfCalls === 1 || ovfCalls === 4) {
                  throw new ContextOverflowError(
                    'maximum context length exceeded (context_length_exceeded)',
                    400,
                    '{"error":{"code":"context_length_exceeded"}}'
                  );
                }
                if ((req.systemPrompt ?? '').includes('State Card') || req.messages.some((m) => JSON.stringify(m).includes('AnchoredStateCard'))) {
                  yield {
                    type: 'text_delta',
                    delta: '{"slot1_goalAndHardConstraintsRef":["Goal"],"slot2_architecturalConsensus":["Ovf"],"slot3_modifiedFilesLedger":[],"slot4_ruledOutHypothesesAndFixes":[],"slot5_keyUserDirectivesVerbatim":[],"slot6_currentActiveFocus":"Ovf focus","slot7_pendingNextSteps":[]}'
                  };
                  yield { type: 'done', stopReason: 'end_turn' };
                  return;
                }
                yield { type: 'text_delta', delta: 'Recovered after overflow heal!' };
                yield { type: 'done', stopReason: 'end_turn' };
              }
            },
            tools: [],
            trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
            anchors: {
              loadGoalAnchor: async () => undefined,
              saveGoalAnchor: async () => {},
              loadStateCard: async () => undefined,
              saveStateCard: async () => { ovfSavedCards += 1; }
            }
          },
          { projectionCache: ovfCache }
        );
        const ovfPrior: import('@fugue/protocol').CanonicalMessage[] = [
          { id: 'ovf-u1', role: 'user', turnIndex: 1, createdAt: 1, blocks: [{ type: 'text', text: 'A'.repeat(400) }] },
          { id: 'ovf-a1', role: 'assistant', turnIndex: 1, createdAt: 2, blocks: [{ type: 'text', text: 'B'.repeat(400) }] },
          { id: 'ovf-u2', role: 'user', turnIndex: 2, createdAt: 3, blocks: [{ type: 'text', text: 'C'.repeat(400) }] },
          { id: 'ovf-a2', role: 'assistant', turnIndex: 2, createdAt: 4, blocks: [{ type: 'text', text: 'D'.repeat(400) }] }
        ];
        const ovfEvents: EventEnvelope[] = [];
        for await (const ev of ovfKernel.runTurnLoop({
          projectId: 'p-ovf',
          agentId: 'ag-ovf',
          runId: 'run-ovf',
          sessionId: 'sess-ovf-r21',
          workspaceRoot: r21WsDir,
          model: r20PrivateModel,
          userPrompt: 'Trigger overflow heal',
          initialMessages: ovfPrior,
          knowledgeAllowedTiers: ['public', 'internal', 'confidential'],
          projectionCache: ovfCache
        })) {
          ovfEvents.push(ev);
        }
        expect(ovfEvents.some((e) => e.payload.type === 'context.healed')).toBe(true);
        expect(
          ovfCache.get(
            'sess-ovf-r21',
            r20PrivateModel.effectiveContextLimit,
            computeClearanceCacheScope('private_local', ['public', 'internal', 'confidential'])
          )
        ).toBeDefined();
        expect(
          ovfCache.get(
            'sess-ovf-r21',
            r20PrivateModel.effectiveContextLimit,
            computeClearanceCacheScope('private_local', ['public'])
          )
        ).toBeUndefined();

        // R22 P2-2 + R23 P2-4: With `disableSharedStateCard: true`, kernel does NOT fall back to `options.projectionCache`, writes 0 shared anchors, writes 0 entries to `ovfCache`, AND bypasses reading already-warm `ovfCache` entries!
        ovfSavedCards = 0;
        const ovfIsoEvents: EventEnvelope[] = [];
        for await (const ev of ovfKernel.runTurnLoop({
          projectId: 'p-ovf',
          agentId: 'ag-ovf',
          runId: 'run-ovf-iso',
          sessionId: 'sess-ovf-r22-iso',
          workspaceRoot: r21WsDir,
          model: r20PrivateModel,
          userPrompt: 'Trigger isolated overflow heal',
          initialMessages: ovfPrior,
          knowledgeAllowedTiers: ['public', 'internal', 'confidential'],
          projectionCache: ovfCache,
          disableSharedStateCard: true
        })) {
          ovfIsoEvents.push(ev);
        }
        expect(ovfIsoEvents.some((e) => e.payload.type === 'context.healed')).toBe(true);
        expect(ovfSavedCards).toBe(0);
        expect(ovfCache.hasAny('sess-ovf-r22-iso')).toBe(false);

        // R23 P2-4: Re-run on the ALREADY-WARMED `'sess-ovf-r21'` session with `disableSharedStateCard: true` -> MUST NOT read the warm cached `'Ovf focus'` StateCard from `ovfCache`!
        const readBypassPrompts: string[] = [];
        const ovfReadBypassKernel = new NativeRuntimeKernel(
          {
            provider: {
              family: 'openai-compat',
              async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
                readBypassPrompts.push(req.systemPrompt ?? '');
                yield { type: 'text_delta', delta: 'Read bypass ok' };
                yield { type: 'done', stopReason: 'end_turn' };
              }
            },
            tools: [],
            trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
            anchors: {
              loadGoalAnchor: async () => undefined,
              saveGoalAnchor: async () => {},
              loadStateCard: async () => undefined,
              saveStateCard: async () => {}
            }
          },
          { projectionCache: ovfCache }
        );
        for await (const _ev of ovfReadBypassKernel.runTurnLoop({
          projectId: 'p-ovf',
          agentId: 'ag-ovf',
          runId: 'run-ovf-read-bypass',
          sessionId: 'sess-ovf-r21',
          workspaceRoot: r21WsDir,
          model: r20PrivateModel,
          userPrompt: 'Check warm cache read bypass',
          initialMessages: ovfPrior,
          knowledgeAllowedTiers: ['public', 'internal', 'confidential'],
          projectionCache: ovfCache,
          disableSharedStateCard: true
        })) {
          // consume events
        }
        expect(readBypassPrompts.length).toBeGreaterThan(0);
        expect(readBypassPrompts.join('\n')).not.toContain('Ovf focus');

        // 43f (P1-5): Deterministic zero-LLM `/compact` suppresses `activePlan` on tainted sessions (even with `shareCrossEngineMemory: true`)
        r20Orch.store.upsertAgentPlan(r20Proj.projectId, paraphrasedPlan);
        const r21DetTaintHost = new AgentSessionHost({
          orchestrator: r20Orch,
          anchors: r20Anchors,
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          getGeneralPreferences: () => ({
            ...DEFAULT_GENERAL_USER_PREFERENCES,
            shareCrossEngineMemory: true
          })
        });
        try {
          const detTaintSess = (r21DetTaintHost as unknown as {
            coord: { getOrCreateSession: (id: string) => AgentSessionState };
          }).coord.getOrCreateSession(r20Agent.agentId);
          detTaintSess.observedDocClearance.set('doc-r20-secret', 'confidential');
          const detTaintRes = await r21DetTaintHost.compactSession({
            projectId: r20Proj.projectId,
            agentId: r20Agent.agentId
          });
          expect(detTaintRes.compacted).toBe(true);
          const detEvs = r20Orch.store.listAgentEvents(r20Proj.projectId, r20Agent.agentId);
          const latestDetEv = [...detEvs].reverse().find((e) => e.payload.type === 'context.compacted');
          expect(JSON.stringify(latestDetEv?.payload ?? {})).not.toContain('PARAPHRASED_PLAN_SECRET_R21');
          expect(JSON.stringify(latestDetEv?.payload ?? {})).not.toContain('PARAPHRASED_STEP_SECRET_R21');
        } finally {
          r21DetTaintHost.close();
        }

        // 43g (P1-3 + P2-1): `runLegacyDomainSync` bootstraps remote credentials into a fresh `'uninitialized'` vault, skips pushing credentials-less snapshot if still uninitialized, AND does NOT advance revision when conflict retry returns `{ ok: false }`
        const r21Key = await deriveE2eeKey('r21-legacy-pass');
        const freshVault = new LocalProviderVault({ dataDir: join(r20Dir, 'r21-fresh-vault') });
        expect(freshVault.getVaultState()).toBe('uninitialized');
        const remoteCredEnv = encryptE2eeEnvelope({
          payload: {
            credentials: {
              accounts: {
                openai: {
                  provider: 'openai-compat',
                  providerId: 'openai',
                  apiKey: 'sk-r21-fresh-bootstrap-key',
                  updatedAt: 100
                }
              }
            },
            configuredModels: []
          },
          key: r21Key.key,
          kdfSaltBase64: r21Key.kdfSaltBase64,
          keyFingerprint: r21Key.keyFingerprint,
          revision: 1,
          deviceId: 'dev-src',
          now: 100
        });
        const freshState = new CloudStateStore(join(r20Dir, 'r21-fresh-cloud.json'), 'https://cloud.example.test', () => 200);
        const freshPushDomains: string[] = [];
        const freshHttp = {
          requestJson: async <T,>(req: { path: string; method: string; body?: unknown }): Promise<T> => {
            if (req.path === '/v1/sync' && req.method === 'GET') {
              return { items: { providers_and_models: remoteCredEnv } } as unknown as T;
            }
            if (req.path === '/v1/sync' && req.method === 'POST') {
              const body = req.body as { domain: string };
              freshPushDomains.push(body.domain);
              return { ok: true, revision: 2 } as unknown as T;
            }
            throw new Error(`Unexpected legacy path: ${req.method} ${req.path}`);
          }
        } as unknown as CloudHttpClient;
        const freshSyncRes = await runLegacyDomainSync({
          stateStore: freshState,
          httpClient: freshHttp,
          snapshotCtx: { orchestrator: r20Orch, providerVault: freshVault },
          outbox: { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() },
          getUnlockedE2ee: () => ({
            passphrase: 'r21-legacy-pass',
            key: r21Key.key,
            kdfSaltBase64: r21Key.kdfSaltBase64,
            keyFingerprint: r21Key.keyFingerprint
          }),
          setUnlockedE2ee: () => {},
          setLastError: () => {},
          buildStatusSnapshot: async () => ({ connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: true, hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        });
        expect(freshVault.getVaultState()).toBe('ready');
        expect(freshVault.resolveRawCredentialByAccountId('openai')?.apiKey).toBe('sk-r21-fresh-bootstrap-key');
        expect(freshSyncRes.syncedDomains).toContain('providers_and_models');
        expect(freshPushDomains).toContain('providers_and_models');

        // P2-1: Conflict retry returning `{ ok: false }` MUST NOT advance `domainRevisions[domain]` or include domain in `syncedDomains`
        const conflictFailState = new CloudStateStore(join(r20Dir, 'r21-conflict-fail.json'), 'https://cloud.example.test', () => 300);
        const remoteConflictEnv = encryptE2eeEnvelope({
          payload: { skills: [], globalMemory: '' },
          key: r21Key.key,
          kdfSaltBase64: r21Key.kdfSaltBase64,
          keyFingerprint: r21Key.keyFingerprint,
          revision: 5,
          deviceId: 'dev-other',
          now: 300
        });
        let skillsPostCount = 0;
        const conflictFailHttp = {
          requestJson: async <T,>(req: { path: string; method: string; body?: unknown }): Promise<T> => {
            if (req.path === '/v1/sync' && req.method === 'GET') {
              return { items: {} } as unknown as T;
            }
            if (req.path === '/v1/sync' && req.method === 'POST') {
              const body = req.body as { domain: string };
              if (body.domain === 'skills_and_memory') {
                skillsPostCount += 1;
                if (skillsPostCount === 1) {
                  return { ok: false, conflictEnvelope: remoteConflictEnv } as unknown as T;
                }
                return { ok: false, revision: 6 } as unknown as T;
              }
              return { ok: true, revision: 1 } as unknown as T;
            }
            throw new Error(`Unexpected legacy path: ${req.method} ${req.path}`);
          }
        } as unknown as CloudHttpClient;
        const conflictFailRes = await runLegacyDomainSync({
          stateStore: conflictFailState,
          httpClient: conflictFailHttp,
          snapshotCtx: { orchestrator: r20Orch, providerVault: freshVault },
          outbox: { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() },
          getUnlockedE2ee: () => ({
            passphrase: 'r21-legacy-pass',
            key: r21Key.key,
            kdfSaltBase64: r21Key.kdfSaltBase64,
            keyFingerprint: r21Key.keyFingerprint
          }),
          setUnlockedE2ee: () => {},
          setLastError: () => {},
          buildStatusSnapshot: async () => ({ connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: true, hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        });
        expect(skillsPostCount).toBe(2);
        expect(conflictFailRes.syncedDomains).not.toContain('skills_and_memory');
        expect(conflictFailState.current.domainRevisions.skills_and_memory).toBeUndefined();

        // R22 P1-4b + P2-1: (i) Fresh `'uninitialized'` vault syncing against EMPTY remote MUST NOT push `providers_and_models`, AND (ii) conflict resolution adopting a different remote KDF salt propagates `unlocked` via `setUnlockedE2ee` & persists winning salt/fingerprint
        const stillEmptyVault = new LocalProviderVault({ dataDir: join(r20Dir, 'r22-still-empty-vault') });
        expect(stillEmptyVault.getVaultState()).toBe('uninitialized');
        const emptyRemoteState = new CloudStateStore(join(r20Dir, 'r22-empty-remote.json'), 'https://cloud.example.test', () => 400);
        const emptyPushDomains: string[] = [];
        const winningSaltKey = await deriveE2eeKey('r21-legacy-pass');
        expect(winningSaltKey.kdfSaltBase64).not.toBe(r21Key.kdfSaltBase64);
        const winConflictEnv = encryptE2eeEnvelope({
          payload: { skills: [], globalMemory: 'winning-salt-mem' },
          key: winningSaltKey.key,
          kdfSaltBase64: winningSaltKey.kdfSaltBase64,
          keyFingerprint: winningSaltKey.keyFingerprint,
          revision: 3,
          deviceId: 'dev-winner',
          now: 400
        });
        let winSkillsPosts = 0;
        const emptyRemoteHttp = {
          requestJson: async <T,>(req: { path: string; method: string; body?: unknown }): Promise<T> => {
            if (req.path === '/v1/sync' && req.method === 'GET') {
              return { items: {} } as unknown as T;
            }
            if (req.path === '/v1/sync' && req.method === 'POST') {
              const body = req.body as { domain: string };
              emptyPushDomains.push(body.domain);
              if (body.domain === 'skills_and_memory') {
                winSkillsPosts += 1;
                if (winSkillsPosts === 1) {
                  return { ok: false, conflictEnvelope: winConflictEnv } as unknown as T;
                }
                return { ok: true, revision: 4 } as unknown as T;
              }
              return { ok: true, revision: 1 } as unknown as T;
            }
            throw new Error(`Unexpected legacy path: ${req.method} ${req.path}`);
          }
        } as unknown as CloudHttpClient;
        let updatedUnlockedSalt = '';
        const emptySyncRes = await runLegacyDomainSync({
          stateStore: emptyRemoteState,
          httpClient: emptyRemoteHttp,
          snapshotCtx: { orchestrator: r20Orch, providerVault: stillEmptyVault },
          outbox: { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() },
          getUnlockedE2ee: () => ({
            passphrase: 'r21-legacy-pass',
            key: r21Key.key,
            kdfSaltBase64: r21Key.kdfSaltBase64,
            keyFingerprint: r21Key.keyFingerprint
          }),
          setUnlockedE2ee: (next) => { updatedUnlockedSalt = next.kdfSaltBase64; },
          setLastError: () => {},
          buildStatusSnapshot: async () => ({ connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: true, hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        });
        expect(stillEmptyVault.getVaultState()).toBe('uninitialized');
        expect(emptyPushDomains).not.toContain('providers_and_models');
        expect(emptySyncRes.syncedDomains).not.toContain('providers_and_models');
        expect(updatedUnlockedSalt).toBe(winningSaltKey.kdfSaltBase64);
        expect(emptyRemoteState.current.kdfSaltBase64).toBe(winningSaltKey.kdfSaltBase64);
        expect(emptyRemoteState.current.keyFingerprint).toBe(winningSaltKey.keyFingerprint);

        // 43h (R22 P1-3): Non-Native (`acp:claude-code`) agent `/compact` under `shareCrossEngineMemory: false` with Native fallback provider configured routes straight to deterministic compaction (zero Native LLM calls, compacts ONLY own ACP turns, never evicts when 0 own turns)
        const acpIsoAgent = await r20Orch.createAgent({
          projectId: r20Proj.projectId,
          displayName: 'R22 ACP Iso Agent',
          engineType: 'acp:claude-code',
          modelId: 'acp:claude-code',
          isolationMode: 'shared_tree'
        });
        const acpIsoReqs: InferenceRequest[] = [];
        const r22AcpIsoHost = new AgentSessionHost({
          orchestrator: r20Orch,
          anchors: r20Anchors,
          trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
          resolveModel: () => r20PublicModel,
          provider: {
            family: 'openai-compat',
            async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
              acpIsoReqs.push(req);
              yield { type: 'text_delta', delta: 'should not be called' };
              yield { type: 'done', stopReason: 'end_turn' };
            }
          },
          getGeneralPreferences: () => ({
            ...DEFAULT_GENERAL_USER_PREFERENCES,
            shareCrossEngineMemory: false
          })
        });
        try {
          const acpSess = (r22AcpIsoHost as unknown as {
            coord: { getOrCreateSession: (id: string) => AgentSessionState };
          }).coord.getOrCreateSession(acpIsoAgent.agentId);
          // Subcase A: Only Native turns exist -> 0 own ACP turns -> no-op, 0 LLM calls
          acpSess.messages.push(
            { id: 'iso-nat-u1', role: 'user', turnIndex: 1, createdAt: 10, originEngineType: 'native', blocks: [{ type: 'text', text: 'NATIVE_ISOLATED_TURN_R22' }] },
            { id: 'iso-nat-a1', role: 'assistant', turnIndex: 1, createdAt: 11, originEngineType: 'native', blocks: [{ type: 'text', text: 'NATIVE_ISOLATED_REPLY_R22' }] }
          );
          const emptyAcpCompact = await r22AcpIsoHost.compactSession({
            projectId: r20Proj.projectId,
            agentId: acpIsoAgent.agentId
          });
          expect(emptyAcpCompact.compacted).toBe(false);
          expect(acpIsoReqs).toHaveLength(0);

          // Subcase B: Own `acp:claude-code` turn exists -> deterministic compaction runs on own turns only, 0 Native LLM calls!
          acpSess.messages.push(
            { id: 'iso-cl-u2', role: 'user', turnIndex: 2, createdAt: 20, originEngineType: 'acp:claude-code', blocks: [{ type: 'text', text: 'CLAUDE_OWN_TURN_R22' }] },
            { id: 'iso-cl-a2', role: 'assistant', turnIndex: 2, createdAt: 21, originEngineType: 'acp:claude-code', blocks: [{ type: 'text', text: 'CLAUDE_OWN_REPLY_R22' }] }
          );
          const ownAcpCompact = await r22AcpIsoHost.compactSession({
            projectId: r20Proj.projectId,
            agentId: acpIsoAgent.agentId
          });
          expect(ownAcpCompact.compacted).toBe(true);
          expect(acpIsoReqs).toHaveLength(0);
          const acpEvents = r20Orch.store.listAgentEvents(r20Proj.projectId, acpIsoAgent.agentId);
          const acpCompactEv = [...acpEvents].reverse().find((e) => e.payload.type === 'context.compacted');
          const acpCompactJson = JSON.stringify(acpCompactEv?.payload ?? {});
          expect(acpCompactJson).toContain('CLAUDE_OWN_TURN_R22');
          expect(acpCompactJson).not.toContain('NATIVE_ISOLATED_TURN_R22');

          // 44a (R23 P0-1): Deterministic `/compact` MUST honor `setProjectClearanceOverride(..., ['public'])` even when `resolvedModel` is undefined (ACP + `shareCrossEngineMemory: false`), blocking `'internal'` KB outputs and `activePlan`!
          r22AcpIsoHost.setProjectClearanceOverride(r20Proj.projectId, ['public']);
          acpSess.observedDocClearance.set('doc-r23-internal', 'internal');
          acpSess.messages.push(
            { id: 'iso-cl-u3', role: 'user', turnIndex: 3, createdAt: 30, originEngineType: 'acp:claude-code', blocks: [{ type: 'text', text: 'Inspect doc-r23-internal' }] },
            { id: 'iso-cl-a3', role: 'assistant', turnIndex: 3, createdAt: 31, originEngineType: 'acp:claude-code', blocks: [{ type: 'text', text: 'INTERNAL_ONLY_SECRET_R23 from doc-r23-internal' }] },
            { id: 'iso-cl-u4', role: 'user', turnIndex: 4, createdAt: 40, originEngineType: 'acp:claude-code', blocks: [{ type: 'text', text: 'PUBLIC_SAFE_R23_PROMPT' }] },
            { id: 'iso-cl-a4', role: 'assistant', turnIndex: 4, createdAt: 41, originEngineType: 'acp:claude-code', blocks: [{ type: 'text', text: 'INTERNAL_PARAPHRASED_R23_REPLY' }] }
          );
          r20Orch.store.upsertAgentPlan(r20Proj.projectId, {
            agentId: acpIsoAgent.agentId,
            title: 'INTERNAL_PLAN_SECRET_R23',
            steps: [{ id: 's1', title: 'INTERNAL_STEP_R23', status: 'in_progress' }],
            updatedAt: 500
          });
          const overrideCompact = await r22AcpIsoHost.compactSession({
            projectId: r20Proj.projectId,
            agentId: acpIsoAgent.agentId
          });
          expect(overrideCompact.compacted).toBe(true);
          expect(acpIsoReqs).toHaveLength(0);
          const ovCompactEv = [...r20Orch.store.listAgentEvents(r20Proj.projectId, acpIsoAgent.agentId)]
            .reverse()
            .find((e) => e.payload.type === 'context.compacted');
          const ovCompactJson = JSON.stringify(ovCompactEv?.payload ?? {});
          expect(ovCompactJson).toContain('PUBLIC_SAFE_R23_PROMPT');
          expect(ovCompactJson).not.toContain('INTERNAL_ONLY_SECRET_R23');
          expect(ovCompactJson).not.toContain('INTERNAL_PARAPHRASED_R23_REPLY');
          expect(ovCompactJson).not.toContain('INTERNAL_PLAN_SECRET_R23');
        } finally {
          r22AcpIsoHost.close();
        }

        // 44b (R23 P1-3): `/btw` `runAgentSideChat` sanitizes `params.history` (both direct confidential refs AND monotonic paraphrased assistant turns) when switching from `private_local` to `public_cloud`!
        r20ShareCrossEngine = true;
        r20ActiveModel = r20PublicModel;
        capturedR20Reqs.length = 0;
        await r20Host.runSideChat({
          projectId: r20Proj.projectId,
          parentAgentId: r20Agent.agentId,
          prompt: 'Follow-up public side question',
          history: [
            { role: 'user', text: 'Explain doc-r20-secret details' },
            { role: 'assistant', text: 'SIDE_SECRET_DIRECT_R23 from doc-r20-secret' },
            { role: 'user', text: 'Summarize cleanly for public audience' },
            { role: 'assistant', text: 'SIDE_PARAPHRASED_R23 without doc id' }
          ]
        });
        expect(capturedR20Reqs).toHaveLength(1);
        const sideWire = JSON.stringify(capturedR20Reqs[0]!.messages);
        expect(sideWire).toContain('Summarize cleanly for public audience');
        expect(sideWire).toContain('Follow-up public side question');
        expect(sideWire).not.toContain('SIDE_SECRET_DIRECT_R23');
        expect(sideWire).not.toContain('SIDE_PARAPHRASED_R23');
      } finally {
        r20Host.close();
        r20Orch.close();
      }

      // 45. R24 P0-1 + P1-2 + P2-2: ModelRegistry.remove restores built-in public_cloud floor even with colliding private_local custom profile, CloudE2eeSyncEngine persists rotated KDF salt to cloud.json across live frames & LWW-rejected notifyLocalMutation, and FileTier0AnchorStore.loadProjectRules blocks escaping symlinks!
      // 45a (R24 P0-1): Built-in `public_cloud` restored when removing official override alongside custom `private_local` same-ID profile
      const builtinGpt4oNoUrl: ModelProfile = {
        id: 'gpt-4o',
        displayName: 'OpenAI GPT-4o',
        provider: 'openai-compat',
        providerId: 'openai',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 16_384,
        capabilities: { tools: true, thinking: false, vision: true, promptCaching: true },
        trustDomain: 'public_cloud'
      };
      const regR24NoUrl = new ModelRegistry([builtinGpt4oNoUrl]);
      regR24NoUrl.registerScoped({
        ...builtinGpt4oNoUrl,
        displayName: 'Local Ollama GPT-4o',
        providerId: 'custom',
        baseUrl: 'http://127.0.0.1:11434/v1',
        trustDomain: 'private_local'
      });
      regR24NoUrl.register({
        ...builtinGpt4oNoUrl,
        effectiveContextLimit: 64_000,
        trustDomain: 'public_cloud'
      });
      expect(
        regR24NoUrl.remove('gpt-4o', { modelId: 'gpt-4o', providerId: 'openai', provider: 'openai-compat' })
      ).toBe(true);
      expect(regR24NoUrl.listById('gpt-4o').some((p) => p.trustDomain === 'public_cloud')).toBe(true);
      expect(regR24NoUrl.get('gpt-4o')?.trustDomain).toBe('public_cloud');
      expect(regR24NoUrl.get('gpt-4o')?.effectiveContextLimit).toBe(128_000);

      const r24ClearanceOrch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      const r24ClearanceHost = new AgentSessionHost({
        orchestrator: r24ClearanceOrch,
        modelRegistry: regR24NoUrl,
        enableBridgeFallbackToNative: false
      });
      try {
        await r24ClearanceOrch.ensureGeneralWorkspace(generalWs);
        const r24Gpt4oAgent = await r24ClearanceOrch.createAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'R24 GPT-4o Clearance Guard',
          engineType: 'native',
          modelId: 'gpt-4o'
        });
        const hostStateR24 = (r24ClearanceHost as unknown as { state: Parameters<typeof resolveAgentMemoryClearanceTiers>[0] }).state;
        const tiersAfterRemove = resolveAgentMemoryClearanceTiers(
          hostStateR24,
          GENERAL_WORKSPACE_PROJECT_ID,
          r24Gpt4oAgent.agentId,
          'native'
        );
        expect(tiersAfterRemove).toEqual(['public', 'internal']);
        expect(tiersAfterRemove).not.toContain('confidential');
      } finally {
        r24ClearanceHost.close();
        r24ClearanceOrch.close();
      }

      // Default `BUILTIN_MODEL_PROFILES` (`openai::https://api.openai.com/v1::gpt-4o`) also restores `public_cloud` floor when custom `private_local` `gpt-4o` remains
      const regR24Default = new ModelRegistry();
      regR24Default.registerScoped({
        ...builtinGpt4oNoUrl,
        providerId: 'custom',
        baseUrl: 'http://127.0.0.1:11434/v1',
        trustDomain: 'private_local'
      });
      regR24Default.register({
        ...builtinGpt4oNoUrl,
        baseUrl: 'https://api.openai.com/v1',
        trustDomain: 'private_local'
      });
      expect(
        regR24Default.remove('gpt-4o', {
          modelId: 'gpt-4o',
          providerId: 'openai',
          provider: 'openai-compat',
          baseUrl: 'https://api.openai.com/v1'
        })
      ).toBe(true);
      expect(regR24Default.get('gpt-4o')?.trustDomain).toBe('public_cloud');
      expect(regR24Default.listById('gpt-4o').some((p) => p.trustDomain === 'public_cloud')).toBe(true);

      // 45b (R24 P1-2): Rotated remote KDF salt persists to `cloud.json` on disk via BOTH `handleIncomingSyncDeltaFrame` AND LWW-rejected `notifyLocalMutation()`!
      const r24CloudDir = join(root, 'r24-cloud-salt');
      await mkdir(r24CloudDir, { recursive: true });
      const r24CloudJsonPath = join(r24CloudDir, 'cloud.json');
      const r24Vault = new LocalProviderVault({ dataDir: r24CloudDir });
      const r24Settings = new RuntimeSettingsStore({ dataDir: r24CloudDir, filePath: 'settings.json' });
      const r24Skills = new SkillsManager({ dataDir: r24CloudDir, resolveProjectWorkspaceRoot: () => generalWs });
      const r24CloudState = new CloudStateStore(r24CloudJsonPath, 'https://cloud.example.test', () => 1_200_000);
      const r24Key0 = await deriveE2eeKey('r24-salt-pass');
      const r24Key1 = await deriveE2eeKey('r24-salt-pass');
      const r24Key2 = await deriveE2eeKey('r24-salt-pass');
      expect(r24Key1.kdfSaltBase64).not.toBe(r24Key0.kdfSaltBase64);
      expect(r24Key2.kdfSaltBase64).not.toBe(r24Key1.kdfSaltBase64);
      await r24CloudState.persistMetadata((draft) => {
        draft.kdfSaltBase64 = r24Key0.kdfSaltBase64;
        draft.keyFingerprint = r24Key0.keyFingerprint;
        draft.syncCursorSeq = 10;
      });
      const r24FrameEnv = encryptE2eeEnvelope({
        payload: { provider: 'openai-compat', apiKey: 'sk-r24-rotated-1' },
        key: r24Key1.key,
        kdfSaltBase64: r24Key1.kdfSaltBase64,
        keyFingerprint: r24Key1.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote-r24',
        now: 1_201_000
      });
      const r24LwwPullEnv = encryptE2eeEnvelope({
        payload: { provider: 'openai-compat', apiKey: 'sk-r24-rotated-2' },
        key: r24Key2.key,
        kdfSaltBase64: r24Key2.kdfSaltBase64,
        keyFingerprint: r24Key2.keyFingerprint,
        revision: 2,
        deviceId: 'dev-remote-r24',
        now: 1_250_000
      });
      let r24PullCount = 0;
      const r24Http = {
        safeGetCloudSession: () => ({
          userId: 'u-r24',
          accessToken: 'tok-r24',
          email: 'r24@example.test',
          provider: 'email' as const,
          expiresAt: Date.now() + 60_000
        }),
        calibrateClock: async () => 0,
        requestJson: async <T,>(req: { path: string; method: string }): Promise<T> => {
          if (req.path === '/v1/delta/push') {
            return {
              latestSeq: 12,
              itemAcks: [
                {
                  itemKind: 'provider',
                  itemKey: 'openai',
                  applied: false,
                  winnerTsMs: 1_250_000,
                  winnerDeviceId: 'dev-remote-r24'
                }
              ],
              eventAcks: []
            } as unknown as T;
          }
          if (req.path.startsWith('/v1/delta/pull')) {
            r24PullCount += 1;
            const afterSeq = Number(new URL(`https://cloud.example.test${req.path}`).searchParams.get('afterSeq') ?? '0');
            if (afterSeq < 12) {
              return {
                latestSeq: 12,
                hasMore: false,
                items: [{ seq: 12, itemKind: 'provider', itemKey: 'openai', calibratedTsMs: 1_250_000, deviceId: 'dev-remote-r24', envelope: r24LwwPullEnv }],
                events: []
              } as unknown as T;
            }
            return { latestSeq: 12, hasMore: false, items: [], events: [] } as unknown as T;
          }
          throw new Error(`Unexpected path: ${req.path}`);
        }
      } as unknown as CloudHttpClient;
      const r24SyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: r24Vault,
        runtimeSettings: r24Settings,
        skillsManager: r24Skills,
        stateStore: r24CloudState,
        httpClient: r24Http,
        isClosed: () => false,
        setLastError: () => {},
        ensureRelayConnected: async () => {},
        buildStatusSnapshot: async () =>
          ({ connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: true, hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
      });
      (r24SyncEngine as unknown as { unlockedE2ee: unknown }).unlockedE2ee = {
        passphrase: 'r24-salt-pass',
        key: r24Key0.key,
        kdfSaltBase64: r24Key0.kdfSaltBase64,
        keyFingerprint: r24Key0.keyFingerprint
      };
      // Part 1: `handleIncomingSyncDeltaFrame` adopts rotated salt 1 and persists immediately to `cloud.json`
      r24SyncEngine.handleIncomingSyncDeltaFrame({
        type: 'sync.delta',
        sourceDeviceId: 'dev-remote-r24',
        latestSeq: 11,
        serverTimeMs: 1_201_000,
        items: [{ seq: 11, itemKind: 'provider', itemKey: 'openai', calibratedTsMs: 1_201_000, deviceId: 'dev-remote-r24', envelope: r24FrameEnv }],
        events: []
      });
      await (r24SyncEngine as unknown as { syncQueue: Promise<void> }).syncQueue;
      const persistedAfterFrame = JSON.parse(await readFile(r24CloudJsonPath, 'utf8')) as {
        kdfSaltBase64?: string;
        keyFingerprint?: string;
      };
      expect(persistedAfterFrame.kdfSaltBase64).toBe(r24Key1.kdfSaltBase64);
      expect(persistedAfterFrame.keyFingerprint).toBe(r24Key1.keyFingerprint);

      // Part 2: LWW-rejection-triggered `notifyLocalMutation()` pulls rotated salt 2 and persists immediately to `cloud.json`
      await r24Vault.setCredential({ provider: 'openai-compat', providerId: 'openai', apiKey: 'sk-r24-local-conflict' });
      r24SyncEngine.notifyLocalMutation();
      await (r24SyncEngine as unknown as { syncQueue: Promise<void> }).syncQueue;
      expect(r24PullCount).toBeGreaterThanOrEqual(1);
      const persistedAfterLww = JSON.parse(await readFile(r24CloudJsonPath, 'utf8')) as {
        kdfSaltBase64?: string;
        keyFingerprint?: string;
      };
      expect(persistedAfterLww.kdfSaltBase64).toBe(r24Key2.kdfSaltBase64);
      expect(persistedAfterLww.keyFingerprint).toBe(r24Key2.keyFingerprint);
      expect(r24Vault.exportSyncCredentials().accounts.openai?.apiKey).toBe('sk-r24-rotated-2');

      // 45c (R24 P2-2): `FileTier0AnchorStore.loadProjectRules()` rejects symlinks escaping `workspaceRoot` (both existing target & dangling target) while allowing in-workspace rules
      const r24RuleBase = join(root, 'r24-rules-anchors');
      const r24RuleWs = join(root, 'r24-rules-ws');
      const r24RuleOut = join(root, 'r24-rules-outside');
      await mkdir(join(r24RuleWs, 'docs'), { recursive: true });
      await mkdir(r24RuleOut, { recursive: true });
      const outsideSecretFile = join(r24RuleOut, 'outside-secret.md');
      await writeFile(outsideSecretFile, 'TOP_SECRET_OUTSIDE_R24', 'utf8');
      const r24AnchorStore = new FileTier0AnchorStore(r24RuleBase);
      const wsAgentsMd = join(r24RuleWs, 'AGENTS.md');
      await symlink(outsideSecretFile, wsAgentsMd);
      await expect(r24AnchorStore.loadProjectRules(r24RuleWs)).rejects.toThrow(/outside workspaceRoot/i);
      await rm(wsAgentsMd, { force: true });
      await symlink(join(r24RuleOut, 'dangling-secret.md'), wsAgentsMd);
      await expect(r24AnchorStore.loadProjectRules(r24RuleWs)).rejects.toThrow(/outside workspaceRoot/i);
      await rm(wsAgentsMd, { force: true });
      const internalRulesTarget = join(r24RuleWs, 'docs', 'RULES.md');
      await writeFile(internalRulesTarget, 'SAFE_INTERNAL_RULES_R24', 'utf8');
      await symlink(internalRulesTarget, wsAgentsMd);
      await expect(r24AnchorStore.loadProjectRules(r24RuleWs)).resolves.toBe('SAFE_INTERNAL_RULES_R24');

      // 46. R25 P0-1 + P0-2: Monotonic taint always runs on full canonical session BEFORE `shareCrossEngineMemory: false` filtering across all 6 paths, AND all clearance/trust-domain/model-override changes synchronously invalidate SQLite `session_engine_handles`!
      // 46a (R25 P0-1): Turn 1 (`acp:claude-code` reads `internal` KB) -> Turn 2 (Native paraphrases with NO literal docId) -> downgrade to `['public']` + `shareCrossEngineMemory: false`
      const r25Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      const r25Reqs: InferenceRequest[] = [];
      let r25ShareMemory = true;
      const r25PublicModel: ModelProfile = {
        id: 'gpt-4.1',
        displayName: 'GPT-4.1 Public',
        provider: 'openai-compat',
        providerId: 'openai',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'public_cloud'
      };
      const r25Provider: ModelProviderAdapter = {
        family: 'openai-compat',
        async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
          r25Reqs.push(req);
          yield { type: 'text_delta', delta: 'OK_R25_CLEAN' };
          yield {
            type: 'usage',
            usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
          };
          yield { type: 'done', stopReason: 'end_turn' };
        }
      };
      const r25Host = new AgentSessionHost({
        orchestrator: r25Orch,
        provider: r25Provider,
        resolveModel: async () => r25PublicModel,
        getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: r25ShareMemory }),
        enableBridgeFallbackToNative: false
      });
      try {
        const r25Proj = await r25Orch.registerProject('R25 P0-1', generalWs);
        const r25Agent = await r25Orch.createAgent({
          projectId: r25Proj.projectId,
          displayName: 'R25 Cross-Engine Monotonic',
          engineType: 'native',
          modelId: 'gpt-4.1'
        });
        const r25Coord = (r25Host as unknown as { coord: { getOrCreateSession: (id: string) => AgentSessionState } }).coord;
        const r25Sess = r25Coord.getOrCreateSession(r25Agent.agentId);
        r25Sess.observedDocClearance.set('doc-r25-internal', 'internal');
        const r25SeedMsgs = [
          {
            id: 'r25-u1',
            role: 'user' as const,
            turnIndex: 1,
            createdAt: 10,
            originEngineType: 'acp:claude-code' as const,
            blocks: [{ type: 'text' as const, text: 'Inspect doc-r25-internal' }]
          },
          {
            id: 'r25-a1',
            role: 'assistant' as const,
            turnIndex: 1,
            createdAt: 11,
            originEngineType: 'acp:claude-code' as const,
            blocks: [{ type: 'text' as const, text: 'ACP_TURN1_INTERNAL_DIRECT from doc-r25-internal' }]
          },
          {
            id: 'r25-u2',
            role: 'user' as const,
            turnIndex: 2,
            createdAt: 20,
            originEngineType: 'native' as const,
            blocks: [{ type: 'text' as const, text: 'Summarize simply' }]
          },
          {
            id: 'r25-a2',
            role: 'assistant' as const,
            turnIndex: 2,
            createdAt: 21,
            originEngineType: 'native' as const,
            blocks: [{ type: 'text' as const, text: 'NATIVE_TURN2_PARAPHRASED_SECRET_R25' }]
          }
        ];
        r25Sess.messages.push(...r25SeedMsgs);

        // Downgrade clearance to `['public']` AND disable `shareCrossEngineMemory`
        r25ShareMemory = false;
        r25Host.setProjectClearanceOverride(r25Proj.projectId, ['public']);

        // Path 1: Native run (`native-runner.ts`)
        r25Reqs.length = 0;
        await r25Host.runAgent({
          projectId: r25Proj.projectId,
          agentId: r25Agent.agentId,
          prompt: 'Turn 3 public question'
        });
        expect(r25Reqs.length).toBeGreaterThanOrEqual(1);
        const nativeWireR25 = JSON.stringify(r25Reqs[0]!.messages);
        expect(nativeWireR25).not.toContain('ACP_TURN1_INTERNAL_DIRECT');
        expect(nativeWireR25).not.toContain('NATIVE_TURN2_PARAPHRASED_SECRET_R25');
        expect(nativeWireR25).toContain('Summarize simply');

        // Reset session messages back to the exact 2-turn seed for compaction / side-chat / recall checks
        r25Sess.messages.splice(0, r25Sess.messages.length, ...r25SeedMsgs.map((m) => ({ ...m, blocks: [...m.blocks] })));

        // Path 2: LLM `/compact` (`compaction-service.ts` LLM branch)
        r25Reqs.length = 0;
        await r25Host.compactSession({ projectId: r25Proj.projectId, agentId: r25Agent.agentId });
        expect(r25Reqs.length).toBeGreaterThanOrEqual(1);
        const llmCompactWireR25 = JSON.stringify(r25Reqs[0]!.messages);
        expect(llmCompactWireR25).not.toContain('ACP_TURN1_INTERNAL_DIRECT');
        expect(llmCompactWireR25).not.toContain('NATIVE_TURN2_PARAPHRASED_SECRET_R25');

        // Path 3: Deterministic `/compact` (`compaction-service.ts` deterministic branch)
        const r25DetHost = new AgentSessionHost({
          orchestrator: r25Orch,
          getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: false }),
          enableBridgeFallbackToNative: false
        });
        try {
          r25DetHost.setProjectClearanceOverride(r25Proj.projectId, ['public']);
          const r25DetSess = (r25DetHost as unknown as { coord: { getOrCreateSession: (id: string) => AgentSessionState } }).coord.getOrCreateSession(r25Agent.agentId);
          r25DetSess.observedDocClearance.set('doc-r25-internal', 'internal');
          r25DetSess.messages.splice(0, r25DetSess.messages.length, ...r25SeedMsgs.map((m) => ({ ...m, blocks: [...m.blocks] })));
          const detRes = await r25DetHost.compactSession({ projectId: r25Proj.projectId, agentId: r25Agent.agentId });
          expect(detRes.compacted).toBe(true);
          const detEv = [...r25Orch.store.listAgentEvents(r25Proj.projectId, r25Agent.agentId)]
            .reverse()
            .find((e) => e.payload.type === 'context.compacted');
          const detJson = JSON.stringify(detEv?.payload ?? {});
          expect(detJson).not.toContain('ACP_TURN1_INTERNAL_DIRECT');
          expect(detJson).not.toContain('NATIVE_TURN2_PARAPHRASED_SECRET_R25');
        } finally {
          r25DetHost.close();
        }

        // Path 4: `/btw` side-chat (`side-chat-service.ts`)
        r25Reqs.length = 0;
        await r25Host.runSideChat({
          projectId: r25Proj.projectId,
          parentAgentId: r25Agent.agentId,
          prompt: 'Quick public side check',
          history: [
            { role: 'user', text: 'Any details?' },
            { role: 'assistant', text: 'SIDE_HIST_PARAPHRASE_R25' }
          ]
        });
        expect(r25Reqs).toHaveLength(1);
        const sideSysR25 = r25Reqs[0]!.systemPrompt ?? '';
        const sideMsgR25 = JSON.stringify(r25Reqs[0]!.messages);
        expect(sideSysR25).not.toContain('ACP_TURN1_INTERNAL_DIRECT');
        expect(sideSysR25).not.toContain('NATIVE_TURN2_PARAPHRASED_SECRET_R25');
        expect(sideMsgR25).not.toContain('SIDE_HIST_PARAPHRASE_R25');

        // Path 5: `recall_session_history` (`tool-assembly.ts`)
        const r25Tools = await buildToolsForAgent(
          {
            orchestrator: r25Orch,
            peerBridge: {
              listPeerAgents: () => [],
              readPeerContext: () => ({ messages: [] }),
              sendPeerMessage: async () => ({ queued: true })
            } as unknown as Parameters<typeof buildToolsForAgent>[0]['peerBridge'],
            resourceGovernor: new AdaptiveResourceGovernor(),
            trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
            nowFn: () => Date.now(),
            getSwarmEngine: () => undefined,
            getSkillsManager: () => undefined,
            getBrowserDriver: () => undefined,
            getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: false }),
            getOrCreateSession: () => r25Sess
          },
          r25Proj,
          r25Agent,
          r25PublicModel,
          ['public']
        );
        const r25Recall = r25Tools.find((t) => t.definition.name === 'recall_session_history')!;
        expect(r25Recall).toBeDefined();
        const r25ToolCtx = {
          projectId: r25Proj.projectId,
          agentId: r25Agent.agentId,
          runId: 'run-r25-recall',
          workspaceRoot: generalWs,
          artifactDir: root,
          snapshotDir: root
        };
        const recallR25Range = await r25Recall.execute({ startTurn: 2, endTurn: 2 }, r25ToolCtx);
        expect(recallR25Range.ok).toBe(true);
        expect(recallR25Range.output).toContain('REDACTED');
        expect(recallR25Range.output).not.toContain('NATIVE_TURN2_PARAPHRASED_SECRET_R25');
        expect(recallR25Range.output).not.toContain('ACP_TURN1_INTERNAL_DIRECT');
        const recallR25Query = await r25Recall.execute(
          { query: 'NATIVE_TURN2_PARAPHRASED_SECRET_R25' },
          r25ToolCtx
        );
        expect(recallR25Query.output).toMatch(/No turns in the session ledger matched query/i);

        // Path 6: Reverse direction — Native Turn 1 reads `internal` KB -> ACP Turn 2 paraphrases -> `shareCrossEngineMemory: false` + `['public']` -> ACP `full_projection` MUST redact Turn 2 paraphrase!
        const r25AcpAgent = await r25Orch.createAgent({
          projectId: r25Proj.projectId,
          displayName: 'R25 ACP Reverse Monotonic',
          engineType: 'acp:claude-code',
          modelId: 'acp:claude-code'
        });
        const r25AcpSess = r25Coord.getOrCreateSession(r25AcpAgent.agentId);
        r25AcpSess.observedDocClearance.set('doc-r25-internal', 'internal');
        const reverseSeedMsgs = [
          {
            id: 'r25-rev-u1',
            role: 'user' as const,
            turnIndex: 1,
            createdAt: 10,
            originEngineType: 'native' as const,
            blocks: [{ type: 'text' as const, text: 'Inspect doc-r25-internal' }]
          },
          {
            id: 'r25-rev-a1',
            role: 'assistant' as const,
            turnIndex: 1,
            createdAt: 11,
            originEngineType: 'native' as const,
            blocks: [{ type: 'text' as const, text: 'NATIVE_TURN1_INTERNAL_DIRECT from doc-r25-internal' }]
          },
          {
            id: 'r25-rev-u2',
            role: 'user' as const,
            turnIndex: 2,
            createdAt: 20,
            originEngineType: 'acp:claude-code' as const,
            blocks: [{ type: 'text' as const, text: 'Rephrase briefly' }]
          },
          {
            id: 'r25-rev-a2',
            role: 'assistant' as const,
            turnIndex: 2,
            createdAt: 21,
            originEngineType: 'acp:claude-code' as const,
            blocks: [{ type: 'text' as const, text: 'ACP_TURN2_PARAPHRASED_SECRET_R25' }]
          }
        ];
        r25AcpSess.messages.push(...reverseSeedMsgs);
        const r25HostState = (r25Host as unknown as { state: Parameters<typeof sanitizeHandoffInputsForEngine>[0] }).state;
        const r25BridgeReg = new SessionBridgeRegistry({ bridgeCooldownMs: 60_000, nowFn: () => Date.now() });
        const r25FakeBridge = createFakeAcpBridge('acp:claude-code', () => {});
        const reversePlanned = await planBridgeHandoffAndSessionHint({
          orchestrator: r25Orch,
          bridges: r25BridgeReg,
          bridge: r25FakeBridge,
          engineType: 'acp:claude-code',
          context: {
            project: r25Proj,
            agent: r25AcpAgent,
            session: r25AcpSess,
            runId: 'run-r25-acp-rev',
            controller: new AbortController(),
            params: { projectId: r25Proj.projectId, agentId: r25AcpAgent.agentId, prompt: 'Continue cleanly' },
            effectiveWorkspaceRoot: generalWs,
            priorCanonicalMessages: reverseSeedMsgs,
            userMessageRecorded: false,
            suppressUserMessageEvent: false,
            swarmMode: false,
            userMessageSource: 'user'
          },
          scope: { projectId: r25Proj.projectId, agentId: r25AcpAgent.agentId, runId: 'run-r25-acp-rev' },
          getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: false }),
          loadStateCard: async () => undefined,
          approvalHandler: async () => ({ approved: false }),
          sanitizeHandoffInputs: (p) => sanitizeHandoffInputsForEngine(r25HostState, p)
        });
        expect(reversePlanned.plannedHandoffMode).toBe('full_projection');
        expect(reversePlanned.plannedHandoff?.summaryMarkdown).toContain('Rephrase briefly');
        expect(reversePlanned.plannedHandoff?.summaryMarkdown ?? '').not.toContain('ACP_TURN2_PARAPHRASED_SECRET_R25');
        expect(reversePlanned.plannedHandoff?.summaryMarkdown ?? '').not.toContain('NATIVE_TURN1_INTERNAL_DIRECT');

        // 46b (R25 P0-2): All clearance/trust-domain/model-override invalidation paths wipe SQLite `session_engine_handles` (`acpSessionId === undefined, lastSyncedTurn === 0`) and force `full_projection` instead of `session/load`!
        const p02PrivModel: ModelProfile = {
          ...r25PublicModel,
          id: 'local-priv-r25',
          displayName: 'Local Private R25',
          providerId: 'custom',
          baseUrl: 'http://127.0.0.1:11434/v1',
          trustDomain: 'private_local'
        };
        const p02Reg = new ModelRegistry([r25PublicModel, p02PrivModel]);
        const p02Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
        const p02Host = new AgentSessionHost({
          orchestrator: p02Orch,
          modelRegistry: p02Reg,
          getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: true }),
          enableBridgeFallbackToNative: false
        });
        try {
          const p02Proj = await p02Orch.registerProject('R25 P0-2', generalWs);
          const p02Agent = await p02Orch.createAgent({
            projectId: p02Proj.projectId,
            displayName: 'R25 Handle Invalidation',
            engineType: 'acp:claude-code',
            modelId: 'local-priv-r25'
          });
          const p02Coord = (p02Host as unknown as { coord: { getOrCreateSession: (id: string) => AgentSessionState } }).coord;
          const p02Sess = p02Coord.getOrCreateSession(p02Agent.agentId);
          const p02History = [
            { id: 'p02-u1', role: 'user' as const, turnIndex: 1, createdAt: 1, originEngineType: 'acp:claude-code' as const, blocks: [{ type: 'text' as const, text: 'hi' }] },
            { id: 'p02-a1', role: 'assistant' as const, turnIndex: 1, createdAt: 2, originEngineType: 'acp:claude-code' as const, blocks: [{ type: 'text' as const, text: 'hello' }] }
          ];
          p02Sess.messages.push(...p02History);
          const seedLoadableHandle = () => {
            p02Orch.store.upsertEngineHandle({
              agentId: p02Agent.agentId,
              engineType: 'acp:claude-code',
              transportKind: 'acp',
              acpSessionId: 'cli-sess-1',
              cwd: generalWs,
              lastSyncedTurn: 1,
              capabilities: { loadSession: true },
              updatedAt: 5000
            });
            const h = p02Orch.store.getEngineHandle(p02Agent.agentId, 'acp:claude-code');
            expect(h?.acpSessionId).toBe('cli-sess-1');
            expect(h?.lastSyncedTurn).toBe(1);
          };
          const expectHandleWipedAndFullProjection = async () => {
            const h = p02Orch.store.getEngineHandle(p02Agent.agentId, 'acp:claude-code');
            expect(h?.acpSessionId).toBeUndefined();
            expect(h?.lastSyncedTurn).toBe(0);
            const nextPlan = await planBridgeHandoffAndSessionHint({
              orchestrator: p02Orch,
              bridges: r25BridgeReg,
              bridge: r25FakeBridge,
              engineType: 'acp:claude-code',
              context: {
                project: p02Proj,
                agent: p02Agent,
                session: p02Sess,
                runId: 'run-p02-check',
                controller: new AbortController(),
                params: { projectId: p02Proj.projectId, agentId: p02Agent.agentId, prompt: 'next' },
                effectiveWorkspaceRoot: generalWs,
                priorCanonicalMessages: p02History,
                userMessageRecorded: false,
                suppressUserMessageEvent: false,
                swarmMode: false,
                userMessageSource: 'user'
              },
              scope: { projectId: p02Proj.projectId, agentId: p02Agent.agentId, runId: 'run-p02-check' },
              getGeneralPreferences: () => ({ ...DEFAULT_GENERAL_USER_PREFERENCES, shareCrossEngineMemory: true }),
              loadStateCard: async () => undefined,
              approvalHandler: async () => ({ approved: false })
            });
            expect(nextPlan.plannedHandoffMode).toBe('full_projection');
            expect(nextPlan.dispatchParams.acpSession?.persistedSessionId).toBeUndefined();
          };

          // 1. `setProjectClearanceOverride`
          seedLoadableHandle();
          p02Host.setProjectClearanceOverride(p02Proj.projectId, ['public']);
          await expectHandleWipedAndFullProjection();

          // 2. `setAgentClearanceOverride`
          seedLoadableHandle();
          p02Host.setAgentClearanceOverride(p02Agent.agentId, ['public']);
          await expectHandleWipedAndFullProjection();

          // 3. `invalidateModelClearance`
          seedLoadableHandle();
          await p02Host.invalidateModelClearance('local-priv-r25');
          await expectHandleWipedAndFullProjection();

          // 4. `onAgentModelChanged` (cross-trust-domain wipes handle; same-trust-domain keeps warm handle)
          seedLoadableHandle();
          await p02Host.onAgentModelChanged(p02Agent.agentId, 'local-priv-r25', 'gpt-4.1');
          await expectHandleWipedAndFullProjection();
          seedLoadableHandle();
          await p02Host.onAgentModelChanged(p02Agent.agentId, 'gpt-4.1', 'gpt-4o');
          expect(p02Orch.store.getEngineHandle(p02Agent.agentId, 'acp:claude-code')?.acpSessionId).toBe('cli-sess-1');

          // 5. `setAgentModelProfile` & `clearAgentModelProfile`
          seedLoadableHandle();
          p02Host.setAgentModelProfile(p02Agent.agentId, r25PublicModel);
          await expectHandleWipedAndFullProjection();
          seedLoadableHandle();
          p02Host.clearAgentModelProfile(p02Agent.agentId);
          await expectHandleWipedAndFullProjection();
        } finally {
          p02Host.close();
          p02Orch.close();
        }
      } finally {
        r25Host.close();
        r25Orch.close();
      }

      // 47. R26 P0-1 + P1-4 + P1-5 + P2-3: `unlockSync` atomic rollback on transient 503 + zero wrong-key push, `E2EE_PASSPHRASE_MISMATCH` clears `unlockedE2ee` in `syncNow`/`handleIncomingSyncDeltaFrame`, unlocked relay host rejects plaintext mutating RPCs (`E2EE_REQUIRED`) & invalid non-string `method`, all 4 eviction helpers invoke `bridgeRegistry.evictAgentSessions`, and `persistContentAddressedArtifact` rejects symlink targets!
      // 47a (R26 P0-1): `unlockSync` rollback on HTTP 503 + zero push on `notifyLocalMutation()`, and mismatch clearing in `syncNow()` & `handleIncomingSyncDeltaFrame()`
      const r26CloudDir = join(root, 'r26-e2ee-rollback');
      await mkdir(r26CloudDir, { recursive: true });
      const r26Vault = new LocalProviderVault({ dataDir: r26CloudDir });
      const r26Settings = new RuntimeSettingsStore({ dataDir: r26CloudDir, filePath: 'settings.json' });
      const r26Skills = new SkillsManager({ dataDir: r26CloudDir, resolveProjectWorkspaceRoot: () => generalWs });
      const r26State = new CloudStateStore(join(r26CloudDir, 'cloud.json'), 'https://cloud.example.test', () => 1_300_000);
      const r26GoodKey = await deriveE2eeKey('r26-good-pass');
      const r26OtherKey = await deriveE2eeKey('r26-totally-different-pass');
      const r26WrongPassEnv = encryptE2eeEnvelope({
        payload: { provider: 'openai-compat', apiKey: 'sk-other-pass' },
        key: r26OtherKey.key,
        kdfSaltBase64: r26OtherKey.kdfSaltBase64,
        keyFingerprint: r26OtherKey.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote-r26',
        now: 1_305_000
      });
      let r26Mode: 'fail503' | 'emptyOk' | 'mismatchPull' = 'fail503';
      let r26PushCalls = 0;
      let r26MidUnlockWasUnlocked: boolean | undefined;
      const r26Http = {
        safeGetCloudSession: () => ({
          userId: 'u-r26', accessToken: 'tok-r26', email: 'r26@example.test',
          provider: 'email' as const, expiresAt: Date.now() + 60_000
        }),
        calibrateClock: async () => 0,
        requestJson: async <T,>(req: { path: string; method: string }): Promise<T> => {
          if (req.path === '/v1/delta/push') {
            r26PushCalls += 1;
            return { latestSeq: 1, itemAcks: [], eventAcks: [] } as unknown as T;
          }
          if (req.path.startsWith('/v1/delta/pull')) {
            if (r26Mode === 'fail503') {
              r26MidUnlockWasUnlocked = r26SyncEngine.isUnlocked();
              throw new CloudHttpStatusError(503, 'Service temporarily unavailable');
            }
            if (r26Mode === 'mismatchPull') {
              return {
                latestSeq: 2,
                hasMore: false,
                items: [{ seq: 2, itemKind: 'provider', itemKey: 'openai', calibratedTsMs: 1_305_000, deviceId: 'dev-remote-r26', envelope: r26WrongPassEnv }],
                events: []
              } as unknown as T;
            }
            return { latestSeq: 1, hasMore: false, items: [], events: [] } as unknown as T;
          }
          throw new Error(`Unexpected path: ${req.path}`);
        }
      } as unknown as CloudHttpClient;
      const r26SyncEngine: CloudE2eeSyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: r26Vault,
        runtimeSettings: r26Settings,
        skillsManager: r26Skills,
        stateStore: r26State,
        httpClient: r26Http,
        isClosed: () => false,
        setLastError: () => {},
        ensureRelayConnected: async () => {},
        buildStatusSnapshot: async (): Promise<import('@fugue/protocol').CloudConnectionStatus> =>
          ({ connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: r26SyncEngine.isUnlocked(), hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
      });
      await expect(r26SyncEngine.unlockSync({ passphrase: 'wrong-passphrase-during-503' })).rejects.toThrow(/503|unavailable/i);
      expect(r26MidUnlockWasUnlocked).toBe(false);
      expect(r26SyncEngine.isUnlocked()).toBe(false);
      expect(r26SyncEngine.getUnlockedE2ee()).toBeUndefined();
      // Local mutation after failed unlock MUST push 0 dirty ciphertexts!
      await r26Vault.setCredential({ provider: 'openai-compat', providerId: 'openai', apiKey: 'sk-r26-must-not-brick' });
      r26SyncEngine.notifyLocalMutation();
      await (r26SyncEngine as unknown as { syncQueue: Promise<void> }).syncQueue;
      expect(r26PushCalls).toBe(0);

      // Valid unlock succeeds -> then `syncNow()` hitting `E2EE_PASSPHRASE_MISMATCH` clears `unlockedE2ee`
      r26Mode = 'emptyOk';
      const unlockedRes = await r26SyncEngine.unlockSync({ passphrase: 'r26-good-pass' });
      expect(unlockedRes.status.e2eeUnlocked).toBe(true);
      expect(r26SyncEngine.isUnlocked()).toBe(true);
      r26Mode = 'mismatchPull';
      await expect(r26SyncEngine.syncNow()).rejects.toThrow(/E2EE_PASSPHRASE_MISMATCH/);
      expect(r26SyncEngine.isUnlocked()).toBe(false);

      // Re-unlock -> `handleIncomingSyncDeltaFrame()` hitting `E2EE_PASSPHRASE_MISMATCH` also clears `unlockedE2ee`
      r26Mode = 'emptyOk';
      await r26SyncEngine.unlockSync({ passphrase: 'r26-good-pass' });
      expect(r26SyncEngine.isUnlocked()).toBe(true);
      r26SyncEngine.handleIncomingSyncDeltaFrame({
        type: 'sync.delta',
        sourceDeviceId: 'dev-remote-r26',
        latestSeq: 2,
        serverTimeMs: 1_305_000,
        items: [{ seq: 2, itemKind: 'provider', itemKey: 'openai', calibratedTsMs: 1_305_000, deviceId: 'dev-remote-r26', envelope: r26WrongPassEnv }],
        events: []
      });
      await (r26SyncEngine as unknown as { syncQueue: Promise<void> }).syncQueue;
      expect(r26SyncEngine.isUnlocked()).toBe(false);

      // 47b (R26 P1-4): Unlocked relay host blocks plaintext `session.send`/`acp.configureAgent`/`mcp.upsertServer` with `E2EE_REQUIRED`, allows plaintext `project.list`, and handles non-string `method` cleanly
      const r26RelayDir = join(root, 'r26-relay-guard');
      await mkdir(r26RelayDir, { recursive: true });
      const r26RelayState = new CloudStateStore(join(r26RelayDir, 'cloud.json'), 'https://cloud.example.test', () => 1_310_000);
      await r26RelayState.persistMetadata((draft) => { draft.hostRelayEnabled = true; });
      const relayHostId = r26RelayState.getDeviceId();
      const sentRelayFrames: Array<import('@fugue/protocol').CloudRelayFrame> = [];
      const dispatchedRelayMethods: string[] = [];
      const r26RelayCtx = {
        stateStore: r26RelayState,
        nowFn: () => 1_310_000,
        getUnlockedE2ee: () => ({
          passphrase: 'r26-good-pass',
          key: r26GoodKey.key,
          kdfSaltBase64: r26GoodKey.kdfSaltBase64,
          keyFingerprint: r26GoodKey.keyFingerprint
        }),
        sendRelayFrame: (f: import('@fugue/protocol').CloudRelayFrame) => { sentRelayFrames.push(f); },
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        pendingRemoteRpcs: new Map(),
        getDispatchLocalRpc: () => async (method: string) => {
          dispatchedRelayMethods.push(method);
          return { ok: true, method };
        }
      };
      for (const blockedPlainMethod of ['session.send', 'acp.configureAgent', 'mcp.upsertServer']) {
        sentRelayFrames.length = 0;
        await handleIncomingRelayFrame(
          r26RelayCtx,
          JSON.stringify({
            type: 'relay.rpc_request',
            requestId: `req-${blockedPlainMethod}`,
            sourceDeviceId: 'untrusted-relay',
            targetDeviceId: relayHostId,
            method: blockedPlainMethod,
            params: {}
          })
        );
        expect(sentRelayFrames).toHaveLength(1);
        expect(sentRelayFrames[0]).toMatchObject({
          type: 'relay.rpc_response',
          requestId: `req-${blockedPlainMethod}`,
          ok: false,
          e2eeEnabled: true,
          error: { code: -32004, message: expect.stringContaining('E2EE_REQUIRED') }
        });
      }
      expect(dispatchedRelayMethods).toHaveLength(0);

      // Plaintext `project.list` discovery remains allowed
      sentRelayFrames.length = 0;
      await handleIncomingRelayFrame(
        r26RelayCtx,
        JSON.stringify({
          type: 'relay.rpc_request',
          requestId: 'req-discovery-ok',
          sourceDeviceId: 'mobile-peer',
          targetDeviceId: relayHostId,
          method: 'project.list',
          params: {}
        })
      );
      expect(sentRelayFrames[0]).toMatchObject({ type: 'relay.rpc_response', requestId: 'req-discovery-ok', ok: true, e2eeEnabled: true });
      expect(dispatchedRelayMethods).toEqual(['project.list']);

      // Non-string `method` safely replies with -32600 error frame instead of crashing
      for (const badMethod of [123, null, {}]) {
        sentRelayFrames.length = 0;
        await expect(
          handleIncomingRelayFrame(
            r26RelayCtx,
            JSON.stringify({
              type: 'relay.rpc_request',
              requestId: 'req-bad-method',
              sourceDeviceId: 'bad-peer',
              targetDeviceId: relayHostId,
              method: badMethod,
              params: {}
            })
          )
        ).resolves.toBeUndefined();
        expect(sentRelayFrames[0]).toMatchObject({
          type: 'relay.rpc_response',
          requestId: 'req-bad-method',
          ok: false,
          error: { code: -32600 }
        });
      }

      // 47c (R26 P1-5): All 4 revocation helpers invoke `bridgeRegistry.evictAgentSessions` for private-pool bridges registered via `registerBridge`
      const r26PrivOrch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      const r26PrivModel: ModelProfile = {
        id: 'priv-pool-model-r26',
        displayName: 'Priv Pool R26',
        provider: 'openai-compat',
        providerId: 'custom',
        dialect: 'openai-standard',
        baseUrl: 'http://127.0.0.1:11434/v1',
        maxContextWindow: 128_000,
        effectiveContextLimit: 64_000,
        maxOutputTokens: 4_096,
        capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
        trustDomain: 'private_local'
      };
      const r26PrivHost = new AgentSessionHost({
        orchestrator: r26PrivOrch,
        modelRegistry: new ModelRegistry([r26PrivModel]),
        enableBridgeFallbackToNative: false
      });
      try {
        const privProj = await r26PrivOrch.registerProject('R26 Priv Pool', generalWs);
        const privAgent = await r26PrivOrch.createAgent({
          projectId: privProj.projectId,
          displayName: 'Private Pool ACP Agent',
          engineType: 'acp:claude-code',
          modelId: 'priv-pool-model-r26'
        });
        const evictedAgentIds: string[] = [];
        const privatePoolBridge = {
          ...createFakeAcpBridge('acp:claude-code', () => {}),
          evictSession: async (agentId: string) => {
            evictedAgentIds.push(agentId);
          }
        };
        r26PrivHost.registerBridge(privatePoolBridge);

        await r26PrivHost.invalidateShareCrossEngineMemory();
        expect(evictedAgentIds).toEqual([privAgent.agentId]);

        evictedAgentIds.length = 0;
        r26PrivHost.setProjectClearanceOverride(privProj.projectId, ['public']);
        await new Promise((r) => setTimeout(r, 15));
        expect(evictedAgentIds).toEqual([privAgent.agentId]);

        evictedAgentIds.length = 0;
        await r26PrivHost.invalidateModelClearance('priv-pool-model-r26');
        expect(evictedAgentIds).toEqual([privAgent.agentId]);

        evictedAgentIds.length = 0;
        await r26PrivHost.onAgentModelChanged(privAgent.agentId, 'priv-pool-model-r26', 'gpt-4.1');
        expect(evictedAgentIds).toEqual([privAgent.agentId]);
      } finally {
        r26PrivHost.close();
        r26PrivOrch.close();
      }

      // 47d (R26 P2-3): `persistContentAddressedArtifact` rejects pre-planted symlink targets without touching outside files
      const r26ArtDir = join(root, 'r26-art-dir');
      const r26ArtOutDir = join(root, 'r26-art-out');
      await mkdir(r26ArtDir, { recursive: true });
      await mkdir(r26ArtOutDir, { recursive: true });
      const r26ArtPayload = 'SENSITIVE_TOOL_OUTPUT_R26_SYMLINK_TEST';
      const r26ArtId = createHash('sha256').update(r26ArtPayload, 'utf8').digest('hex').slice(0, 16);
      const r26OutsideTarget = join(r26ArtOutDir, 'victim.txt');
      await writeFile(r26OutsideTarget, 'OUTSIDE_VICTIM_UNTOUCHED', 'utf8');
      await symlink(r26OutsideTarget, join(r26ArtDir, `${r26ArtId}.txt`));
      const symlinkPersistRes = persistContentAddressedArtifact({
        artifactDir: r26ArtDir,
        content: r26ArtPayload
      });
      expect(symlinkPersistRes.persisted).toBe(false);
      expect(symlinkPersistRes.reason).toContain('symlink');
      expect(await readFile(r26OutsideTarget, 'utf8')).toBe('OUTSIDE_VICTIM_UNTOUCHED');

      // 48. R27 P0-1 + P1-2: Relay `relay.event` & `relay.rpc_response` anti-downgrade while E2EE unlocked, and `CloudE2eeSyncEngine` / `CloudRelayTunnel` `isClosed()` lifecycle guards
      // 48a (R27 P0-1): Unlocked relay drops plaintext `relay.event`, prefers `encryptedPayload` over spoofed `envelope`, never falls back to plaintext `envelope` when locked if `encryptedPayload` is present, and rejects plaintext `ok: true` `relay.rpc_response` for encrypted requests with `E2EE_REQUIRED` while preserving plaintext `ok: false` errors
      const r27Events: Array<{ sourceDeviceId: string; envelope: EventEnvelope }> = [];
      const r27PendingRpcs = new Map<
        string,
        { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; encrypted?: boolean }
      >();
      let r27UnlockedState:
        | { passphrase: string; key: Buffer; kdfSaltBase64: string; keyFingerprint: string }
        | undefined = {
        passphrase: 'r26-good-pass',
        key: r26GoodKey.key,
        kdfSaltBase64: r26GoodKey.kdfSaltBase64,
        keyFingerprint: r26GoodKey.keyFingerprint
      };
      const r27RelayCtx = {
        stateStore: r26RelayState,
        nowFn: () => 1_320_000,
        getUnlockedE2ee: () => r27UnlockedState,
        sendRelayFrame: () => {},
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        pendingRemoteRpcs: r27PendingRpcs,
        onRemoteRelayEvent: (sourceDeviceId: string, envelope: EventEnvelope) => {
          r27Events.push({ sourceDeviceId, envelope });
        },
        getDispatchLocalRpc: () => undefined
      };
      const forgedPlainEvent: EventEnvelope = {
        seq: 99,
        timestamp: 1_320_000,
        projectId: '__general__',
        agentId: 'ag-spoof',
        runId: 'run-spoof',
        payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'FORGED_PLAINTEXT_INJECTION' }
      };
      const authenticEvent: EventEnvelope = {
        seq: 100,
        timestamp: 1_320_001,
        projectId: '__general__',
        agentId: 'ag-real',
        runId: 'run-real',
        payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'AUTHENTIC_DECRYPTED_EVENT' }
      };
      const authenticEncryptedEvent = encryptE2eeEnvelope({
        payload: { envelope: authenticEvent },
        key: r26GoodKey.key,
        kdfSaltBase64: r26GoodKey.kdfSaltBase64,
        keyFingerprint: r26GoodKey.keyFingerprint,
        revision: 1,
        deviceId: 'peer-r27',
        now: 1_320_001
      });
      // 1) Plaintext-only `relay.event` while unlocked MUST be dropped
      await handleIncomingRelayFrame(
        r27RelayCtx,
        JSON.stringify({ type: 'relay.event', sourceDeviceId: 'peer-r27', envelope: forgedPlainEvent })
      );
      expect(r27Events).toHaveLength(0);
      // 2) Hybrid `relay.event` carrying BOTH spoofed plaintext `envelope` and authentic `encryptedPayload` MUST dispatch ONLY decrypted ciphertext
      await handleIncomingRelayFrame(
        r27RelayCtx,
        JSON.stringify({
          type: 'relay.event',
          sourceDeviceId: 'peer-r27',
          envelope: forgedPlainEvent,
          encryptedPayload: authenticEncryptedEvent
        })
      );
      expect(r27Events).toHaveLength(1);
      expect(r27Events[0]?.envelope.runId).toBe('run-real');
      expect((r27Events[0]?.envelope.payload as { delta?: string }).delta).toBe('AUTHENTIC_DECRYPTED_EVENT');
      // 3) Locked receiver receiving hybrid `relay.event` with `encryptedPayload` + spoofed `envelope` MUST drop (never fall back to plaintext `envelope`)
      r27Events.length = 0;
      r27UnlockedState = undefined;
      await handleIncomingRelayFrame(
        r27RelayCtx,
        JSON.stringify({
          type: 'relay.event',
          sourceDeviceId: 'peer-r27',
          envelope: forgedPlainEvent,
          encryptedPayload: authenticEncryptedEvent
        })
      );
      expect(r27Events).toHaveLength(0);
      r27UnlockedState = {
        passphrase: 'r26-good-pass',
        key: r26GoodKey.key,
        kdfSaltBase64: r26GoodKey.kdfSaltBase64,
        keyFingerprint: r26GoodKey.keyFingerprint
      };
      // 4) `relay.rpc_response` for an encrypted pending request: plaintext `ok: true` rejected with `E2EE_REQUIRED`; plaintext `ok: false` error preserved; encrypted `ok: true` decrypted
      const makePendingRpc = (requestId: string, encrypted: boolean) =>
        new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('timeout')), 5_000);
          timer.unref?.();
          r27PendingRpcs.set(requestId, { resolve, reject, timer, encrypted });
        });
      const downgradeP = makePendingRpc('req-r27-downgrade', true);
      await handleIncomingRelayFrame(
        r27RelayCtx,
        JSON.stringify({
          type: 'relay.rpc_response',
          requestId: 'req-r27-downgrade',
          sourceDeviceId: 'peer-r27',
          targetDeviceId: relayHostId,
          ok: true,
          result: { forged: true }
        })
      );
      await expect(downgradeP).rejects.toThrow(/E2EE_REQUIRED/);

      const lockedErrP = makePendingRpc('req-r27-locked-err', true);
      await handleIncomingRelayFrame(
        r27RelayCtx,
        JSON.stringify({
          type: 'relay.rpc_response',
          requestId: 'req-r27-locked-err',
          sourceDeviceId: 'peer-r27',
          targetDeviceId: relayHostId,
          ok: false,
          error: { code: -32004, message: 'E2EE_LOCKED: target host locked' }
        })
      );
      await expect(lockedErrP).rejects.toThrow(/E2EE_LOCKED/);

      const encOkP = makePendingRpc('req-r27-enc-ok', true);
      await handleIncomingRelayFrame(
        r27RelayCtx,
        JSON.stringify({
          type: 'relay.rpc_response',
          requestId: 'req-r27-enc-ok',
          sourceDeviceId: 'peer-r27',
          targetDeviceId: relayHostId,
          ok: true,
          encryptedPayload: encryptE2eeEnvelope({
            payload: { ok: true, result: { verified: 42 } },
            key: r26GoodKey.key,
            kdfSaltBase64: r26GoodKey.kdfSaltBase64,
            keyFingerprint: r26GoodKey.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r27',
            now: 1_320_002
          })
        })
      );
      await expect(encOkP).resolves.toEqual({ verified: 42 });

      // 48b (R27 P1-2): `CloudE2eeSyncEngine.unlockSync()` & `CloudRelayTunnel.ensureRelayConnected()` abort cleanly on `isClosed()` with 0 leaked HTTP/WS sessions
      let r27SyncClosed = false;
      let r27SyncHttpCalls = 0;
      let r27SyncRelayCalls = 0;
      const r27SyncHttp = {
        safeGetCloudSession: () => ({
          userId: 'u-r27',
          accessToken: 'tok-r27',
          email: 'r27@example.test',
          provider: 'email' as const,
          expiresAt: Date.now() + 60_000
        }),
        calibrateClock: async () => {
          r27SyncClosed = true; // Simulate `CloudManager.close()` during in-flight unlock!
          return 0;
        },
        requestJson: async <T,>(): Promise<T> => {
          r27SyncHttpCalls += 1;
          return { latestSeq: 1, hasMore: false, items: [], events: [] } as unknown as T;
        }
      } as unknown as CloudHttpClient;
      const r27SyncEngine: CloudE2eeSyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: r26Vault,
        runtimeSettings: r26Settings,
        skillsManager: r26Skills,
        stateStore: r26State,
        httpClient: r27SyncHttp,
        isClosed: () => r27SyncClosed,
        setLastError: () => {},
        ensureRelayConnected: async () => {
          r27SyncRelayCalls += 1;
        },
        buildStatusSnapshot: async (): Promise<import('@fugue/protocol').CloudConnectionStatus> =>
          ({ connected: false, authenticated: true, syncEnabled: true, e2eeUnlocked: r27SyncEngine.isUnlocked(), hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
      });
      await expect(r27SyncEngine.unlockSync({ passphrase: 'r27-closed-mid-unlock' })).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r27SyncEngine.isUnlocked()).toBe(false);
      expect(r27SyncEngine.getUnlockedE2ee()).toBeUndefined();
      expect(r27SyncHttpCalls).toBe(0);
      expect(r27SyncRelayCalls).toBe(0);
      // Already-closed second call also fails fast with `CLOUD_CLOSED`
      await expect(r27SyncEngine.unlockSync({ passphrase: 'r27-already-closed' })).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r27SyncHttpCalls).toBe(0);

      // `CloudRelayTunnel.ensureRelayConnected()` closes zombie WS and rejects with `CLOUD_CLOSED` when closed during `tryRefreshSession` or before `open`
      let r27TunnelClosed = false;
      let r27WsCreated = 0;
      let r27WsClosed = 0;
      let r27TriggerOpen: (() => void) | undefined;
      let r27RefreshCloses = true;
      const r27Tunnel = new CloudRelayTunnel({
        stateStore: r26RelayState,
        httpClient: {
          safeGetCloudSession: () => ({
            userId: 'u-r27',
            accessToken: 'tok-r27',
            refreshToken: 'ref-r27',
            serverUrl: 'https://cloud.example.test',
            email: 'r27@example.test',
            provider: 'email' as const,
            expiresAt: 1_000 // forces refresh when nowFn() >= 1_000 - 60_000
          }),
          tryRefreshSession: async (sess: Record<string, unknown>) => {
            if (r27RefreshCloses) r27TunnelClosed = true;
            return { ...sess, expiresAt: 9_999_999 };
          }
        } as unknown as CloudHttpClient,
        webSocketFactory: () => {
          r27WsCreated += 1;
          return {
            readyState: 0,
            send: () => {},
            close: () => { r27WsClosed += 1; },
            addEventListener: (ev: 'open' | 'message' | 'close' | 'error', fn: (event: { data?: unknown }) => void) => {
              if (ev === 'open') r27TriggerOpen = () => fn({});
            }
          };
        },
        nowFn: () => 5_000,
        isClosed: () => r27TunnelClosed,
        getUnlockedE2ee: () => undefined,
        setLastError: () => {},
        buildSelfDeviceSummary: async () => ({
          deviceId: relayHostId,
          name: 'Host',
          platform: 'macos',
          isHostNode: true,
          online: true,
          lastSeenAt: 5_000,
          activeRunCount: 0,
          engines: []
        }),
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        getDispatchLocalRpc: () => undefined
      });
      await expect(r27Tunnel.ensureRelayConnected()).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r27WsCreated).toBe(0);

      // Now close AFTER WS created, BEFORE `open` fires -> `handleOpen` closes zombie WS & rejects `CLOUD_CLOSED`
      r27TunnelClosed = false;
      r27RefreshCloses = false;
      const openRaceP = r27Tunnel.ensureRelayConnected();
      await Promise.resolve();
      await Promise.resolve();
      expect(r27WsCreated).toBe(1);
      r27TunnelClosed = true;
      r27TriggerOpen?.();
      await expect(openRaceP).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r27WsClosed).toBe(1);
      expect(r27Tunnel.isConnected()).toBe(false);

      // 49. R28 P0-1 + P1-1 + P1-2: `/v1/delta/pull`, `decryptAndApplyDeltaBatch`, `runLegacyDomainSync`, and `handleIncomingRelayFrame` abort cleanly on mid-flight `close()` / `logout()` with 0 cursor advancement, 0 disk persistence, and 0 local state/RPC mutation; concurrent `ensureRelayConnected()` spanning `tryRefreshSession` opens ONLY 1 WebSocket!
      // 49a (P0-1 + P1-1): `/v1/delta/pull` close/logout race never advances or persists `syncCursorSeq`
      const r28Dir = join(root, 'r28-pull-close-cursor');
      await mkdir(r28Dir, { recursive: true });
      const r28StatePath = join(r28Dir, 'cloud-state.json');
      const r28Vault = new LocalProviderVault({ dataDir: r28Dir });
      const r28Settings = new RuntimeSettingsStore({ dataDir: r28Dir, filePath: 'settings.json' });
      const r28Skills = new SkillsManager({ dataDir: r28Dir, resolveProjectWorkspaceRoot: () => generalWs });
      const r28State = new CloudStateStore(r28StatePath, 'https://cloud.example.test', () => 1_330_000);
      const r28PassKey = await deriveE2eeKey('r28-sync-pass');
      const r28RemoteItemEnv = encryptE2eeEnvelope({
        payload: { customInstructions: 'SHOULD_NEVER_APPLY_AFTER_CLOSE' },
        key: r28PassKey.key,
        kdfSaltBase64: r28PassKey.kdfSaltBase64,
        keyFingerprint: r28PassKey.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote-r28',
        now: 1_330_100
      });
      let r28Closed = false;
      let r28PullAction: 'empty' | 'closeOnPull' | 'logoutOnPull' = 'empty';
      const r28Http = {
        safeGetCloudSession: () => ({
          userId: 'u-r28', accessToken: 'tok-r28', email: 'r28@example.test',
          provider: 'email' as const, expiresAt: Date.now() + 60_000
        }),
        calibrateClock: async () => 0,
        requestJson: async <T,>(req: { path: string; method: string }): Promise<T> => {
          if (req.path === '/v1/delta/push') {
            return { latestSeq: 1, itemAcks: [], eventAcks: [] } as unknown as T;
          }
          if (req.path.startsWith('/v1/delta/pull')) {
            if (r28PullAction === 'empty') {
              return { latestSeq: 1, hasMore: false, items: [], events: [] } as unknown as T;
            }
            if (r28PullAction === 'closeOnPull') {
              r28Closed = true;
              return {
                latestSeq: 42,
                hasMore: false,
                items: [{ seq: 42, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_330_100, deviceId: 'dev-remote-r28', envelope: r28RemoteItemEnv }],
                events: []
              } as unknown as T;
            }
            // logoutOnPull: use real atomic `resetAccountSyncState()` instead of manual field resets
            r28Engine.clearOnLogout();
            await r28State.resetAccountSyncState();
            return {
              latestSeq: 55,
              hasMore: false,
              items: [{ seq: 55, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_330_200, deviceId: 'dev-remote-r28', envelope: r28RemoteItemEnv }],
              events: []
            } as unknown as T;
          }
          throw new Error(`Unexpected R28 path: ${req.path}`);
        }
      } as unknown as CloudHttpClient;
      const r28Engine: CloudE2eeSyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: r28Vault,
        runtimeSettings: r28Settings,
        skillsManager: r28Skills,
        stateStore: r28State,
        httpClient: r28Http,
        isClosed: () => r28Closed,
        setLastError: () => {},
        ensureRelayConnected: async () => {},
        buildStatusSnapshot: async (): Promise<import('@fugue/protocol').CloudConnectionStatus> =>
          ({ connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: r28Engine.isUnlocked(), hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
      });
      await r28Engine.unlockSync({ passphrase: 'r28-sync-pass' });
      expect(r28State.current.syncCursorSeq).toBe(1);

      // Mid-pull `close()` -> rejects `CLOUD_CLOSED`, cursor stays 1 in memory AND on disk, local preferences untouched
      r28PullAction = 'closeOnPull';
      await expect(r28Engine.syncNow()).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r28State.current.syncCursorSeq).toBe(1);
      expect(JSON.parse(await readFile(r28StatePath, 'utf8')).syncCursorSeq).toBe(1);
      expect(r28Settings.getGeneralPreferences().customInstructions).not.toBe('SHOULD_NEVER_APPLY_AFTER_CLOSE');

      // Re-open & re-unlock -> mid-pull `logout()` (`clearOnLogout()` + cursor reset to 0) rejects `E2EE_LOCKED` & keeps cursor 0
      r28Closed = false;
      r28PullAction = 'empty';
      await r28Engine.unlockSync({ passphrase: 'r28-sync-pass' });
      r28PullAction = 'logoutOnPull';
      await expect(r28Engine.syncNow()).rejects.toThrow(/E2EE_LOCKED/);
      expect(r28State.current.syncCursorSeq).toBe(0);
      expect(JSON.parse(await readFile(r28StatePath, 'utf8')).syncCursorSeq).toBe(0);
      expect(r28Settings.getGeneralPreferences().customInstructions).not.toBe('SHOULD_NEVER_APPLY_AFTER_CLOSE');

      // `decryptAndApplyDeltaBatch` rejects `E2EE_LOCKED` when locked with non-empty items, and `CLOUD_CLOSED` when closed during decrypt
      const r28DummyItem = {
        seq: 70,
        itemKind: 'preference' as const,
        itemKey: 'general',
        calibratedTsMs: 1_330_300,
        deviceId: 'dev-remote-r28',
        envelope: r28RemoteItemEnv
      };
      await expect(
        decryptAndApplyDeltaBatch(
          {
            isClosed: () => false,
            getUnlockedE2ee: () => undefined,
            setUnlockedE2ee: () => {},
            applyItemsCtx: { orchestrator: orch, providerVault: r28Vault, runtimeSettings: r28Settings, stateStore: r28State, pendingItemOutbox: new Map() },
            applyEventsCtx: { orchestrator: orch, stateStore: r28State }
          },
          [r28DummyItem],
          []
        )
      ).rejects.toThrow(/E2EE_LOCKED/);

      let r28DecClosed = false;
      const r28AltKey = await deriveE2eeKey('r28-sync-pass'); // distinct random salt -> forces async PBKDF2 yield!
      const r28SlowDecryptItem = {
        ...r28DummyItem,
        envelope: encryptE2eeEnvelope({
          payload: { customInstructions: 'NEVER_APPLY_ON_MID_DECRYPT_CLOSE' },
          key: r28AltKey.key,
          kdfSaltBase64: r28AltKey.kdfSaltBase64,
          keyFingerprint: r28AltKey.keyFingerprint,
          revision: 1,
          deviceId: 'dev-remote-r28',
          now: 1_330_350
        })
      };
      const midDecryptBatchP = decryptAndApplyDeltaBatch(
        {
          isClosed: () => r28DecClosed,
          getUnlockedE2ee: () => ({
            passphrase: 'r28-sync-pass',
            key: r28PassKey.key,
            kdfSaltBase64: r28PassKey.kdfSaltBase64,
            keyFingerprint: r28PassKey.keyFingerprint
          }),
          setUnlockedE2ee: () => {},
          applyItemsCtx: { orchestrator: orch, providerVault: r28Vault, runtimeSettings: r28Settings, stateStore: r28State, pendingItemOutbox: new Map() },
          applyEventsCtx: { orchestrator: orch, stateStore: r28State }
        },
        [r28SlowDecryptItem],
        []
      );
      r28DecClosed = true;
      await expect(midDecryptBatchP).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r28Settings.getGeneralPreferences().customInstructions).not.toBe('NEVER_APPLY_ON_MID_DECRYPT_CLOSE');

      // 49b (P1-1): `runLegacyDomainSync` mid-`GET /v1/sync` close -> 0 POSTs, 0 local writes; `handleIncomingRelayFrame` mid-decrypt close -> 0 events & 0 RPCs
      let r28LegacyClosed = false;
      let r28LegacyPostCalls = 0;
      const r28LegacyState = new CloudStateStore(join(r28Dir, 'legacy-state.json'), 'https://cloud.example.test', () => 1_330_400);
      await expect(
        runLegacyDomainSync({
          isClosed: () => r28LegacyClosed,
          stateStore: r28LegacyState,
          httpClient: {
            requestJson: async <T,>(req: { path: string; method: string }): Promise<T> => {
              if (req.method === 'GET' && req.path === '/v1/sync') {
                r28LegacyClosed = true;
                return { items: { general_preferences: r28RemoteItemEnv } } as unknown as T;
              }
              r28LegacyPostCalls += 1;
              return { ok: true, revision: 2 } as unknown as T;
            }
          } as unknown as CloudHttpClient,
          snapshotCtx: {
            orchestrator: orch,
            providerVault: r28Vault,
            runtimeSettings: r28Settings,
            skillsManager: r28Skills,
            activeStandaloneRunText: new Map()
          },
          outbox: { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() },
          getUnlockedE2ee: () => ({
            passphrase: 'r28-sync-pass',
            key: r28PassKey.key,
            kdfSaltBase64: r28PassKey.kdfSaltBase64,
            keyFingerprint: r28PassKey.keyFingerprint
          }),
          setUnlockedE2ee: () => {},
          setLastError: () => {},
          buildStatusSnapshot: async () =>
            ({ connected: false, authenticated: true, syncEnabled: true, e2eeUnlocked: false, hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        })
      ).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r28LegacyPostCalls).toBe(0);
      expect(r28LegacyState.current.lastSyncedAt).toBeUndefined();

      let r28FrameClosed = false;
      const r28ClosedEvents: EventEnvelope[] = [];
      const r28ClosedRpcCalls: string[] = [];
      const r28ClosedReplies: Array<import('@fugue/protocol').CloudRelayFrame> = [];
      const r28FrameCtx = {
        isClosed: () => r28FrameClosed,
        stateStore: r26RelayState,
        nowFn: () => 1_330_500,
        getUnlockedE2ee: () => ({
          passphrase: 'r28-sync-pass',
          key: r28PassKey.key,
          kdfSaltBase64: r28PassKey.kdfSaltBase64,
          keyFingerprint: r28PassKey.keyFingerprint
        }),
        sendRelayFrame: (f: import('@fugue/protocol').CloudRelayFrame) => { r28ClosedReplies.push(f); },
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        pendingRemoteRpcs: new Map(),
        onRemoteRelayEvent: (_src: string, env: EventEnvelope) => { r28ClosedEvents.push(env); },
        getDispatchLocalRpc: () => async (method: string) => {
          r28ClosedRpcCalls.push(method);
          return { ok: true };
        }
      };
      const slowEncEventP = handleIncomingRelayFrame(
        r28FrameCtx,
        JSON.stringify({
          type: 'relay.event',
          sourceDeviceId: 'peer-r28',
          encryptedPayload: encryptE2eeEnvelope({
            payload: authenticEvent,
            key: r28AltKey.key,
            kdfSaltBase64: r28AltKey.kdfSaltBase64,
            keyFingerprint: r28AltKey.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r28',
            now: 1_330_500
          })
        })
      );
      const slowEncRpcP = handleIncomingRelayFrame(
        r28FrameCtx,
        JSON.stringify({
          type: 'relay.rpc_request',
          requestId: 'req-r28-closed-decrypt',
          sourceDeviceId: 'peer-r28',
          targetDeviceId: relayHostId,
          method: 'e2ee.encrypted',
          encryptedPayload: encryptE2eeEnvelope({
            payload: { method: 'session.send', params: { prompt: 'must not run' } },
            key: r28AltKey.key,
            kdfSaltBase64: r28AltKey.kdfSaltBase64,
            keyFingerprint: r28AltKey.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r28',
            now: 1_330_501
          })
        })
      );
      r28FrameClosed = true;
      await Promise.all([slowEncEventP, slowEncRpcP]);
      expect(r28ClosedEvents).toHaveLength(0);
      expect(r28ClosedRpcCalls).toHaveLength(0);
      expect(r28ClosedReplies).toHaveLength(0);

      // 49c (P1-2): Two concurrent `ensureRelayConnected()` calls spanning async `tryRefreshSession` open ONLY 1 WebSocket (0 zombie sockets)
      let resolveR28Refresh!: (sess: Record<string, unknown>) => void;
      const r28RefreshP = new Promise<Record<string, unknown>>((res) => { resolveR28Refresh = res; });
      let r28RefreshCalls = 0;
      let r28ConcurrentWsCount = 0;
      let r28ConcurrentTriggerOpen: (() => void) | undefined;
      const r28ConcurrentTunnel = new CloudRelayTunnel({
        stateStore: r26RelayState,
        httpClient: {
          safeGetCloudSession: () => ({
            userId: 'u-r28',
            accessToken: 'tok-old',
            refreshToken: 'ref-r28',
            serverUrl: 'https://cloud.example.test',
            email: 'r28@example.test',
            provider: 'email' as const,
            expiresAt: 1_000
          }),
          tryRefreshSession: () => {
            r28RefreshCalls += 1;
            return r28RefreshP;
          }
        } as unknown as CloudHttpClient,
        webSocketFactory: () => {
          r28ConcurrentWsCount += 1;
          return {
            readyState: 1,
            send: () => {},
            close: () => {},
            addEventListener: (ev: 'open' | 'message' | 'close' | 'error', fn: (event: { data?: unknown }) => void) => {
              if (ev === 'open') r28ConcurrentTriggerOpen = () => fn({});
            }
          };
        },
        nowFn: () => 5_000,
        isClosed: () => false,
        getUnlockedE2ee: () => undefined,
        setLastError: () => {},
        buildSelfDeviceSummary: async () => ({
          deviceId: relayHostId,
          name: 'Host',
          platform: 'macos',
          isHostNode: true,
          online: true,
          lastSeenAt: 5_000,
          activeRunCount: 0,
          engines: []
        }),
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        getDispatchLocalRpc: () => undefined
      });
      const conc1 = r28ConcurrentTunnel.ensureRelayConnected();
      const conc2 = r28ConcurrentTunnel.ensureRelayConnected();
      resolveR28Refresh({
        userId: 'u-r28',
        accessToken: 'tok-fresh',
        refreshToken: 'ref-r28',
        serverUrl: 'https://cloud.example.test',
        email: 'r28@example.test',
        provider: 'email',
        expiresAt: 9_999_999
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(r28RefreshCalls).toBe(1);
      expect(r28ConcurrentWsCount).toBe(1);
      r28ConcurrentTriggerOpen?.();
      await Promise.all([conc1, conc2]);
      expect(r28ConcurrentTunnel.isConnected()).toBe(true);
      r28ConcurrentTunnel.disconnectRelay();

      // 50. R29 P0-1 + P1-1..P1-5: Real `CloudRelayTunnel` socket-bound authorization & cross-account isolation, Pass 2-4 per-step `assertActive()`, concurrent `persistMetadata()` zero-loss cursor/LWW, queued `persistDeltaSyncMetadata()` logout skip, real `CloudHttpClient.tryRefreshSession()` anti-resurrection, and `runLegacyDomainSync` mid-`applyDomainSnapshot` abort!
      const r29Dir = join(root, 'r29-cloud-atomic');
      await mkdir(r29Dir, { recursive: true });
      const r29StatePath = join(r29Dir, 'cloud-state.json');
      const r29State = new CloudStateStore(r29StatePath, 'https://cloud.example.test', () => 1_340_000);
      await r29State.persistMetadata((d) => { d.hostRelayEnabled = true; });
      const r29HostId = r29State.getDeviceId();
      const r29KeyA = await deriveE2eeKey('r29-account-A-pass');
      const r29KeyAAltSalt = await deriveE2eeKey('r29-account-A-pass'); // distinct salt -> forces async PBKDF2
      const r29KeyB = await deriveE2eeKey('r29-account-B-pass');

      // 50a (P0-1): Real `CloudRelayTunnel` bound to `ws1` vs `ws2`: mid-decrypt `setHostRelay(false)` & `logout()` block `dispatchLocalRpc`/`onRemoteRelayEvent`, reject `relay.rpc_response` with `CLOUD_CLOSED`, and NEVER send old-socket replies onto new-account `ws2`!
      let r29Unlocked:
        | { passphrase: string; key: Buffer; kdfSaltBase64: string; keyFingerprint: string }
        | undefined = {
        passphrase: 'r29-account-A-pass',
        key: r29KeyA.key,
        kdfSaltBase64: r29KeyA.kdfSaltBase64,
        keyFingerprint: r29KeyA.keyFingerprint
      };
      const r29Sockets: Array<{
        sent: string[];
        fireOpen: () => void;
        fireMessage: (raw: string) => void;
      }> = [];
      const r29RemoteEvents: EventEnvelope[] = [];
      const r29DispatchedRpc: string[] = [];
      let resolveDelayedLocalRpc: ((v: unknown) => void) | undefined;
      let r29DelayLocalRpc = false;
      const r29Tunnel = new CloudRelayTunnel({
        stateStore: r29State,
        httpClient: {
          safeGetCloudSession: () => ({
            userId: 'u-r29',
            accessToken: 'tok-r29',
            serverUrl: 'https://cloud.example.test',
            email: 'r29@example.test',
            provider: 'email' as const,
            expiresAt: 9_999_999
          })
        } as unknown as CloudHttpClient,
        webSocketFactory: () => {
          const sent: string[] = [];
          let onOpen: (() => void) | undefined;
          let onMsg: ((ev: { data?: unknown }) => void) | undefined;
          const rec = {
            sent,
            fireOpen: () => onOpen?.(),
            fireMessage: (raw: string) => onMsg?.({ data: raw })
          };
          r29Sockets.push(rec);
          return {
            readyState: 1,
            send: (d: string) => { sent.push(d); },
            close: () => {},
            addEventListener: (ev: 'open' | 'message' | 'close' | 'error', fn: (event: { data?: unknown }) => void) => {
              if (ev === 'open') onOpen = () => fn({});
              if (ev === 'message') onMsg = fn;
            }
          };
        },
        nowFn: () => 1_340_000,
        isClosed: () => false,
        getUnlockedE2ee: () => r29Unlocked,
        setLastError: () => {},
        buildSelfDeviceSummary: async () => ({
          deviceId: r29HostId,
          name: 'Host',
          platform: 'macos',
          isHostNode: r29State.isHostRelayEnabled(),
          online: true,
          lastSeenAt: 1_340_000,
          activeRunCount: 0,
          engines: []
        }),
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        onRemoteRelayEvent: (_src, env) => { r29RemoteEvents.push(env); },
        getDispatchLocalRpc: () => async (method: string) => {
          r29DispatchedRpc.push(method);
          if (r29DelayLocalRpc) {
            return new Promise((res) => { resolveDelayedLocalRpc = res; });
          }
          return { ok: true, method };
        }
      });
      const r29Conn1 = r29Tunnel.ensureRelayConnected();
      await Promise.resolve();
      r29Sockets[0]!.fireOpen();
      await r29Conn1;
      const ws1 = r29Sockets[0]!;
      ws1.sent.length = 0;

      // Subcase 1: `setHostRelay(false)` mid-decrypt of encrypted `relay.rpc_request` -> 0 `dispatchLocalRpc`, 0 replies
      ws1.fireMessage(
        JSON.stringify({
          type: 'relay.rpc_request',
          requestId: 'req-r29-host-disabled',
          sourceDeviceId: 'peer-r29',
          targetDeviceId: r29HostId,
          method: 'e2ee.encrypted',
          encryptedPayload: encryptE2eeEnvelope({
            payload: { method: 'session.send', params: { prompt: 'blocked after disable' } },
            key: r29KeyAAltSalt.key,
            kdfSaltBase64: r29KeyAAltSalt.kdfSaltBase64,
            keyFingerprint: r29KeyAAltSalt.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r29',
            now: 1_340_010
          })
        })
      );
      r29State.current.hostRelayEnabled = false;
      await new Promise((r) => setTimeout(r, 80));
      expect(r29DispatchedRpc).toHaveLength(0);
      expect(ws1.sent).toHaveLength(0);

      // Subcase 2: `logout()` mid-decrypt of encrypted `relay.rpc_request`, `relay.event`, and `relay.rpc_response`
      r29State.current.hostRelayEnabled = true;
      const pendingRespP = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 5_000);
        timer.unref?.();
        (r29Tunnel as unknown as { pendingRemoteRpcs: Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; encrypted?: boolean }> }).pendingRemoteRpcs.set('req-r29-resp-logout', { resolve, reject, timer, encrypted: true });
      });
      ws1.fireMessage(
        JSON.stringify({
          type: 'relay.rpc_request',
          requestId: 'req-r29-logout-mid',
          sourceDeviceId: 'peer-r29',
          targetDeviceId: r29HostId,
          method: 'e2ee.encrypted',
          encryptedPayload: encryptE2eeEnvelope({
            payload: { method: 'session.send', params: { prompt: 'blocked after logout' } },
            key: r29KeyAAltSalt.key,
            kdfSaltBase64: r29KeyAAltSalt.kdfSaltBase64,
            keyFingerprint: r29KeyAAltSalt.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r29',
            now: 1_340_020
          })
        })
      );
      ws1.fireMessage(
        JSON.stringify({
          type: 'relay.event',
          sourceDeviceId: 'peer-r29',
          encryptedPayload: encryptE2eeEnvelope({
            payload: authenticEvent,
            key: r29KeyAAltSalt.key,
            kdfSaltBase64: r29KeyAAltSalt.kdfSaltBase64,
            keyFingerprint: r29KeyAAltSalt.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r29',
            now: 1_340_021
          })
        })
      );
      ws1.fireMessage(
        JSON.stringify({
          type: 'relay.rpc_response',
          requestId: 'req-r29-resp-logout',
          sourceDeviceId: 'peer-r29',
          targetDeviceId: r29HostId,
          ok: true,
          encryptedPayload: encryptE2eeEnvelope({
            payload: { ok: true, result: { leaked: 'NEVER' } },
            key: r29KeyAAltSalt.key,
            kdfSaltBase64: r29KeyAAltSalt.kdfSaltBase64,
            keyFingerprint: r29KeyAAltSalt.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r29',
            now: 1_340_022
          })
        })
      );
      // Immediately simulate logout (clear E2EE key; keep ws1 connected briefly to prove frame-handler rejects even before socket close!)
      r29Unlocked = undefined;
      await expect(pendingRespP).rejects.toThrow(/CLOUD_CLOSED/);
      await new Promise((r) => setTimeout(r, 80));
      expect(r29DispatchedRpc).toHaveLength(0);
      expect(r29RemoteEvents).toHaveLength(0);
      expect(ws1.sent).toHaveLength(0);

      // Subcase 3: Cross-account swap (`ws1` -> `ws2` with `r29KeyB`) while `dispatchLocalRpc` is in flight -> 0 frames leaked onto `ws2`!
      r29Unlocked = {
        passphrase: 'r29-account-A-pass',
        key: r29KeyA.key,
        kdfSaltBase64: r29KeyA.kdfSaltBase64,
        keyFingerprint: r29KeyA.keyFingerprint
      };
      r29DelayLocalRpc = true;
      ws1.fireMessage(
        JSON.stringify({
          type: 'relay.rpc_request',
          requestId: 'req-r29-cross-acct',
          sourceDeviceId: 'peer-r29',
          targetDeviceId: r29HostId,
          method: 'e2ee.encrypted',
          encryptedPayload: encryptE2eeEnvelope({
            payload: { method: 'project.list', params: {} },
            key: r29KeyA.key,
            kdfSaltBase64: r29KeyA.kdfSaltBase64,
            keyFingerprint: r29KeyA.keyFingerprint,
            revision: 1,
            deviceId: 'peer-r29',
            now: 1_340_030
          })
        })
      );
      await new Promise((r) => setTimeout(r, 15));
      expect(r29DispatchedRpc).toEqual(['project.list']);
      // Switch to account B on a brand new socket `ws2`
      r29Tunnel.disconnectRelay();
      r29Unlocked = {
        passphrase: 'r29-account-B-pass',
        key: r29KeyB.key,
        kdfSaltBase64: r29KeyB.kdfSaltBase64,
        keyFingerprint: r29KeyB.keyFingerprint
      };
      const r29Conn2 = r29Tunnel.ensureRelayConnected();
      await Promise.resolve();
      r29Sockets[1]!.fireOpen();
      await r29Conn2;
      const ws2 = r29Sockets[1]!;
      ws2.sent.length = 0;
      resolveDelayedLocalRpc?.({ secretAccountAProjects: ['alpha'] });
      await new Promise((r) => setTimeout(r, 20));
      expect(ws2.sent).toHaveLength(0);
      r29Tunnel.disconnectRelay();

      // 50b (P1-1): Multi-item `decryptAndApplyDeltaBatch` closes mid-Pass-2 item #1 -> item #2, Pass 3 events, Pass 4 stateCard & plan ALL 0 writes!
      const r29BatchDir = join(root, 'r29-batch-mid-close');
      await mkdir(r29BatchDir, { recursive: true });
      const r29BatchVault = new LocalProviderVault({ dataDir: r29BatchDir });
      const r29BatchSettings = new RuntimeSettingsStore({ dataDir: r29BatchDir, filePath: 'settings.json' });
      const r29BatchState = new CloudStateStore(join(r29BatchDir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_341_000);
      const r29ConvAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'R29 Batch Conv',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      let r29BatchClosed = false;
      let r29SessionSyncedCount = 0;
      let r29StateCardSaves = 0;
      const origUpdateGenPrefs = r29BatchSettings.updateGeneralPreferences.bind(r29BatchSettings);
      r29BatchSettings.updateGeneralPreferences = async (patch) => {
        const res = await origUpdateGenPrefs(patch);
        r29BatchClosed = true; // Simulate `close()` right inside Pass 2 item #1!
        return res;
      };
      const encA = (payload: unknown, now: number) =>
        encryptE2eeEnvelope({
          payload,
          key: r29KeyA.key,
          kdfSaltBase64: r29KeyA.kdfSaltBase64,
          keyFingerprint: r29KeyA.keyFingerprint,
          revision: 1,
          deviceId: 'peer-r29-batch',
          now
        });
      await expect(
        decryptAndApplyDeltaBatch(
          {
            isClosed: () => r29BatchClosed,
            getUnlockedE2ee: () => ({
              passphrase: 'r29-account-A-pass',
              key: r29KeyA.key,
              kdfSaltBase64: r29KeyA.kdfSaltBase64,
              keyFingerprint: r29KeyA.keyFingerprint
            }),
            setUnlockedE2ee: () => {},
            applyItemsCtx: {
              orchestrator: orch,
              providerVault: r29BatchVault,
              runtimeSettings: r29BatchSettings,
              anchors: {
                loadStateCard: async () => undefined,
                saveStateCard: async () => { r29StateCardSaves += 1; }
              },
              stateStore: r29BatchState,
              pendingItemOutbox: new Map()
            },
            applyEventsCtx: {
              orchestrator: orch,
              stateStore: r29BatchState,
              onStandaloneSessionSynced: () => { r29SessionSyncedCount += 1; }
            }
          },
          [
            {
              seq: 1, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_341_001, deviceId: 'peer-r29-batch',
              envelope: encA({ generalPreferences: { customInstructions: 'ITEM1_TRIGGERED_CLOSE' } }, 1_341_001)
            },
            {
              seq: 2, itemKind: 'preference', itemKey: 'permissions', calibratedTsMs: 1_341_002, deviceId: 'peer-r29-batch',
              envelope: encA({ permissionPolicy: { mode: 'ask' } }, 1_341_002)
            },
            {
              seq: 3, itemKind: 'conversation_state', itemKey: `card:${r29ConvAgent.agentId}`, calibratedTsMs: 1_341_003, deviceId: 'peer-r29-batch',
              envelope: encA({ conversationId: r29ConvAgent.agentId, card: { compactionGeneration: 1, slot6_currentActiveFocus: 'NEVER_SAVE' } }, 1_341_003)
            },
            {
              seq: 4, itemKind: 'conversation_plan', itemKey: `plan:${r29ConvAgent.agentId}`, calibratedTsMs: 1_341_004, deviceId: 'peer-r29-batch',
              envelope: encA({ conversationId: r29ConvAgent.agentId, plan: { steps: [{ id: 's1', title: 'NEVER_PLAN', status: 'pending' }] } }, 1_341_004)
            }
          ],
          [
            {
              seq: 5, eventId: 'evt-r29-never-apply', conversationId: r29ConvAgent.agentId,
              eventType: 'message.user', calibratedTsMs: 1_341_005, deviceId: 'peer-r29-batch',
              envelope: encA({ messageId: 'msg-r29-never', conversationId: r29ConvAgent.agentId, role: 'user', text: 'NEVER_APPLY_EVENT', modelId: 'gpt-4.1', calibratedTsMs: 1_341_005, sourceDeviceId: 'peer-r29-batch' }, 1_341_005)
            }
          ]
        )
      ).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r29BatchSettings.getPermissionPolicy().mode).not.toBe('ask');
      expect(r29SessionSyncedCount).toBe(0);
      expect(orch.store.listAgentMessages(r29ConvAgent.agentId)).toHaveLength(0);
      expect(r29StateCardSaves).toBe(0);
      expect(orch.store.getAgentPlan(r29ConvAgent.agentId)).toBeUndefined();

      // 50c (P1-2): Concurrent `stateStore.persistMetadata(...)` during `/v1/delta/pull` & `applyBatch` preserves `syncCursorSeq`, `itemVersions`, `itemDigests` with zero silent loss!
      const r29RaceDir = join(root, 'r29-concurrent-persist');
      await mkdir(r29RaceDir, { recursive: true });
      const r29RaceStatePath = join(r29RaceDir, 'cloud-state.json');
      const r29RaceVault = new LocalProviderVault({ dataDir: r29RaceDir });
      const r29RaceSettings = new RuntimeSettingsStore({ dataDir: r29RaceDir, filePath: 'settings.json' });
      const r29RaceSkills = new SkillsManager({ dataDir: r29RaceDir, resolveProjectWorkspaceRoot: () => generalWs });
      const r29RaceState = new CloudStateStore(r29RaceStatePath, 'https://cloud.example.test', () => 1_342_000);
      let r29PullServed = false;
      const r29RaceHttp = {
        safeGetCloudSession: () => ({
          userId: 'u-r29-race', accessToken: 'tok-race', email: 'race@example.test',
          provider: 'email' as const, expiresAt: Date.now() + 60_000
        }),
        calibrateClock: async () => 0,
        requestJson: async <T,>(req: { path: string }): Promise<T> => {
          if (req.path === '/v1/delta/push') return { latestSeq: 12, itemAcks: [], eventAcks: [] } as unknown as T;
          if (req.path.startsWith('/v1/delta/pull')) {
            if (!r29PullServed) {
              r29PullServed = true;
              // Fire a concurrent `persistMetadata()` mid-pull (simulating `setHostRelay` / `calibrateClock`)!
              await r29RaceState.persistMetadata((d) => {
                d.hostRelayEnabled = true;
                d.clockOffsetMs = 321;
              });
              return {
                latestSeq: 12,
                hasMore: false,
                items: [{
                  seq: 12, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_342_100, deviceId: 'peer-r29-race',
                  envelope: encA({ generalPreferences: { customInstructions: 'CONCURRENT_PERSIST_OK' } }, 1_342_100)
                }],
                events: []
              } as unknown as T;
            }
            return { latestSeq: 12, hasMore: false, items: [], events: [] } as unknown as T;
          }
          throw new Error(`Unexpected R29 race path: ${req.path}`);
        }
      } as unknown as CloudHttpClient;
      const r29RaceEngine: CloudE2eeSyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: r29RaceVault,
        runtimeSettings: r29RaceSettings,
        skillsManager: r29RaceSkills,
        stateStore: r29RaceState,
        httpClient: r29RaceHttp,
        isClosed: () => false,
        setLastError: () => {},
        ensureRelayConnected: async () => {},
        buildStatusSnapshot: async (): Promise<import('@fugue/protocol').CloudConnectionStatus> =>
          ({ connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: r29RaceEngine.isUnlocked(), hostRelayEnabled: true, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
      });
      await r29RaceEngine.unlockSync({ passphrase: 'r29-account-A-pass' });
      expect(r29RaceState.current.hostRelayEnabled).toBe(true);
      expect(r29RaceState.current.clockOffsetMs).toBe(321);
      expect(r29RaceState.current.syncCursorSeq).toBe(12);
      expect(r29RaceState.current.itemVersions['preference:general']?.calibratedTsMs).toBe(1_342_100);
      expect(r29RaceState.current.itemDigests['preference:general']).toBeTruthy();
      const persistedRaceJson = JSON.parse(await readFile(r29RaceStatePath, 'utf8'));
      expect(persistedRaceJson.syncCursorSeq).toBe(12);
      expect(persistedRaceJson.hostRelayEnabled).toBe(true);
      expect(persistedRaceJson.itemVersions['preference:general']?.calibratedTsMs).toBe(1_342_100);
      expect(persistedRaceJson.itemDigests['preference:general']).toBeTruthy();

      // 50d (P1-3): Queued `persistDeltaSyncMetadata()` blocked behind real `resetAccountSyncState()` is skipped cleanly & never overwrites cleared `cloud-state.json`!
      const clearMetaP = r29RaceState.resetAccountSyncState();
      const queuedSyncPersistP = (r29RaceEngine as unknown as { persistDeltaSyncMetadata(): Promise<void> }).persistDeltaSyncMetadata();
      // Immediately log out BEFORE the queued `persistDeltaSyncMetadata` executes!
      r29RaceEngine.clearOnLogout();
      await Promise.all([clearMetaP, queuedSyncPersistP]);
      const postLogoutDisk = JSON.parse(await readFile(r29RaceStatePath, 'utf8'));
      expect(postLogoutDisk.syncCursorSeq).toBe(0);
      expect(postLogoutDisk.kdfSaltBase64).toBeUndefined();
      expect(postLogoutDisk.keyFingerprint).toBeUndefined();

      // 50e (P1-4): Real `CloudHttpClient.tryRefreshSession()` encountering `logout()` mid-flight NEVER resurrects `providerVault.getCloudSession()`!
      const r29AuthDir = join(root, 'r29-refresh-logout');
      await mkdir(r29AuthDir, { recursive: true });
      const r29AuthVault = new LocalProviderVault({ dataDir: r29AuthDir });
      const r29AuthState = new CloudStateStore(join(r29AuthDir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_343_000);
      const r29SeedSession = {
        accessToken: 'tok-initial',
        refreshToken: 'ref-initial',
        expiresAt: 1_343_000,
        serverUrl: 'https://cloud.example.test',
        user: {
          userId: 'u-r29-auth',
          email: 'auth@example.test',
          displayName: 'R29 Auth',
          providers: ['email' as const],
          createdAt: 1_340_000
        }
      };
      await r29AuthVault.setCloudSession(r29SeedSession);
      let r29AuthEpoch = 0;
      let resolveRefreshFetch!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const refreshFetchP = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveRefreshFetch = res; });
      const r29RealHttp = new CloudHttpClient({
        providerVault: r29AuthVault,
        stateStore: r29AuthState,
        fetchImpl: () => refreshFetchP,
        nowFn: () => 1_343_000,
        isClosed: () => false,
        getAuthEpoch: () => r29AuthEpoch
      });
      const inFlightRefresh = r29RealHttp.tryRefreshSession(r29SeedSession);
      // Simulate `logout()` while `/v1/auth/refresh` is in flight!
      r29AuthEpoch += 1;
      await r29AuthVault.clearCloudSession();
      resolveRefreshFetch({
        ok: true,
        status: 200,
        json: async () => ({
          accessToken: 'tok-resurrected-bad',
          refreshToken: 'ref-resurrected-bad',
          expiresAt: 9_999_999,
          user: r29SeedSession.user
        }),
        text: async () => ''
      });
      await inFlightRefresh;
      expect(r29AuthVault.getCloudSession()).toBeUndefined();

      // 50f (P1-5): `runLegacyDomainSync` closing mid-`applyDomainSnapshot` writes 0 subsequent loop items, 0 subsequent domains, 0 POSTs!
      const r29LegDir = join(root, 'r29-legacy-mid-apply');
      await mkdir(r29LegDir, { recursive: true });
      const r29LegVault = new LocalProviderVault({ dataDir: r29LegDir });
      const r29LegSettings = new RuntimeSettingsStore({ dataDir: r29LegDir, filePath: 'settings.json' });
      const r29LegSkills = new SkillsManager({ dataDir: r29LegDir, resolveProjectWorkspaceRoot: () => generalWs });
      const r29LegState = new CloudStateStore(join(r29LegDir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_344_000);
      let r29LegClosed = false;
      let r29LegPostCount = 0;
      const origUpsertModel = r29LegSettings.upsertConfiguredModel.bind(r29LegSettings);
      r29LegSettings.upsertConfiguredModel = async (item) => {
        const saved = await origUpsertModel(item);
        r29LegClosed = true; // Close right after 1st model inside `applyDomainSnapshot`!
        return saved;
      };
      await expect(
        runLegacyDomainSync({
          isClosed: () => r29LegClosed,
          stateStore: r29LegState,
          httpClient: {
            requestJson: async <T,>(req: { path: string; method: string }): Promise<T> => {
              if (req.method === 'GET' && req.path === '/v1/sync') {
                return {
                  items: {
                    providers_and_models: encA({
                      configuredModels: [
                        {
                          modelId: 'model-r29-first', displayName: 'First', provider: 'openai-compat',
                          providerId: 'openai', dialect: 'openai-standard', enabled: true,
                          maxContextWindow: 128_000, effectiveContextLimit: 64_000, maxOutputTokens: 4_096, trustDomain: 'public_cloud'
                        },
                        {
                          modelId: 'model-r29-second-never', displayName: 'Second Never', provider: 'openai-compat',
                          providerId: 'openai', dialect: 'openai-standard', enabled: true,
                          maxContextWindow: 128_000, effectiveContextLimit: 64_000, maxOutputTokens: 4_096, trustDomain: 'public_cloud'
                        }
                      ],
                      embeddingConfig: { mode: 'gemini', model: 'text-embedding-004' }
                    }, 1_344_001),
                    preferences: encA({
                      generalPreferences: { customInstructions: 'NEVER_APPLY_SECOND_DOMAIN' }
                    }, 1_344_002)
                  }
                } as unknown as T;
              }
              r29LegPostCount += 1;
              return { ok: true, revision: 2 } as unknown as T;
            }
          } as unknown as CloudHttpClient,
          snapshotCtx: {
            orchestrator: orch,
            providerVault: r29LegVault,
            runtimeSettings: r29LegSettings,
            skillsManager: r29LegSkills,
            activeStandaloneRunText: new Map()
          },
          outbox: { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() },
          getUnlockedE2ee: () => ({
            passphrase: 'r29-account-A-pass',
            key: r29KeyA.key,
            kdfSaltBase64: r29KeyA.kdfSaltBase64,
            keyFingerprint: r29KeyA.keyFingerprint
          }),
          setUnlockedE2ee: () => {},
          setLastError: () => {},
          buildStatusSnapshot: async () =>
            ({ connected: false, authenticated: true, syncEnabled: true, e2eeUnlocked: false, hostRelayEnabled: false, onlineDevices: [] }) as unknown as import('@fugue/protocol').CloudConnectionStatus
        })
      ).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r29LegSettings.listConfiguredModels().some((m) => m.modelId === 'model-r29-second-never')).toBe(false);
      expect(r29LegSettings.getEmbeddingConfig().mode).not.toBe('gemini');
      expect(r29LegSettings.getGeneralPreferences().customInstructions).not.toBe('NEVER_APPLY_SECOND_DOMAIN');
      expect(r29LegPostCount).toBe(0);
      expect(r29LegState.current.lastSyncedAt).toBeUndefined();

      // ────────────────────────────────────────────────────────────────────────
      // 51. Phase U4 Blind Audit Round 30 Closure (P0-1, P1-1..P1-6, P2-1..P2-2)
      // ────────────────────────────────────────────────────────────────────────
      const makeSessionPayload = (userId: string, email: string, tokenSuffix: string) => ({
        accessToken: `tok-${tokenSuffix}`,
        refreshToken: `ref-${tokenSuffix}`,
        expiresAt: 9_999_999_999_000,
        user: {
          userId,
          email,
          displayName: `User ${userId}`,
          providers: ['email' as const],
          createdAt: 1_350_000
        }
      });

      // 51a (P0-1): `LocalProviderVault.clearCloudSession()` ALWAYS serializes through `mutateVault` AND `setCloudSession` obeys `shouldProceed` -> zero session resurrection in memory OR on disk!
      const r30VaultDir = join(root, 'r30-vault-race');
      await mkdir(r30VaultDir, { recursive: true });
      const r30Vault = new LocalProviderVault({ dataDir: r30VaultDir });
      // Case 1: `setCloudSession` queued behind an active vault write; `clearCloudSession()` called while `this.vault.cloudSession` is still `undefined` must NOT short-circuit and MUST clear the session after `setCloudSession`!
      const r30SlowCredP = r30Vault.setCredential({ provider: 'openai-compat', apiKey: 'sk-r30-slow-blocker' });
      const r30SetSessP = r30Vault.setCloudSession({
        ...makeSessionPayload('u-r30-race', 'race@example.test', 'race1'),
        serverUrl: 'https://cloud.example.test'
      });
      expect(r30Vault.getCloudSession()).toBeUndefined(); // Still undefined synchronously!
      const r30ClearSessP = r30Vault.clearCloudSession();
      await Promise.all([r30SlowCredP, r30SetSessP, r30ClearSessP]);
      expect(r30Vault.getCloudSession()).toBeUndefined();
      expect(new LocalProviderVault({ dataDir: r30VaultDir }).getCloudSession()).toBeUndefined();

      // Case 2: `setCloudSession` with `shouldProceed` flipping false mid-queue skips writing completely
      let r30AllowWrite = true;
      const r30SlowCred2P = r30Vault.setCredential({ provider: 'anthropic', apiKey: 'sk-ant-r30-blocker2' });
      const r30GuardedSetP = r30Vault.setCloudSession(
        {
          ...makeSessionPayload('u-r30-aborted', 'aborted@example.test', 'aborted'),
          serverUrl: 'https://cloud.example.test'
        },
        { shouldProceed: () => r30AllowWrite }
      );
      r30AllowWrite = false;
      await Promise.all([r30SlowCred2P, r30GuardedSetP]);
      expect(r30Vault.getCloudSession()).toBeUndefined();
      expect(new LocalProviderVault({ dataDir: r30VaultDir }).getCloudSession()).toBeUndefined();

      // Case 3: Real `CloudConnector.verifyEmail()` racing against `connector.logout()` -> rejects `CLOUD_AUTH_ABORTED` and persists ZERO cloudSession to disk!
      const r30RaceConnDir = join(root, 'r30-conn-login-logout');
      await mkdir(r30RaceConnDir, { recursive: true });
      const r30RaceVault = new LocalProviderVault({ dataDir: r30RaceConnDir });
      let resolveR30Verify!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const r30VerifyDeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveR30Verify = res; });
      const r30RaceConn = new CloudConnector({
        dataDir: r30RaceConnDir,
        orchestrator: orch,
        providerVault: r30RaceVault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_350_100,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) return r30VerifyDeferred;
          return { ok: true, status: 200, json: async () => ({ serverTimeMs: 1_350_100, devices: [] }), text: async () => '{}' };
        }
      });
      const r30InFlightVerify = r30RaceConn.verifyEmail({ email: 'race@example.test', code: '123456' });
      const r30LogoutDuringVerify = r30RaceConn.logout();
      resolveR30Verify({
        ok: true,
        status: 200,
        json: async () => makeSessionPayload('u-r30-never', 'race@example.test', 'never'),
        text: async () => '{}'
      });
      await expect(r30InFlightVerify).rejects.toThrow(/CLOUD_AUTH_ABORTED/);
      await r30LogoutDuringVerify;
      expect(r30RaceVault.getCloudSession()).toBeUndefined();
      expect(new LocalProviderVault({ dataDir: r30RaceConnDir }).getCloudSession()).toBeUndefined();
      r30RaceConn.close();

      // 51b (P1-1 & P2-2): Real `CloudConnector.logout()` atomically wipes ALL account-scoped metadata on disk & in memory;
      // direct Account A -> Account B switch WITHOUT `logout()` also wipes Account A's cursor/salt/outbox so Account B pulls from `afterSeq=0`!
      const r30SwitchDir = join(root, 'r30-account-switch');
      await mkdir(r30SwitchDir, { recursive: true });
      const r30SwitchVault = new LocalProviderVault({ dataDir: r30SwitchDir });
      const r30SwitchSettings = new RuntimeSettingsStore({ dataDir: r30SwitchDir, filePath: 'settings.json' });
      const r30SwitchStatePath = join(r30SwitchDir, 'cloud-state.json');
      const r30KeyA = await deriveE2eeKey('r30-pass-A');
      const r30KeyB = await deriveE2eeKey('r30-pass-B');
      const r30PulledAfterSeqs: Array<{ userId: string; afterSeq: string }> = [];
      let r30ActiveServerUser = 'u-r30-A';
      const r30SwitchConn = new CloudConnector({
        dataDir: r30SwitchDir,
        orchestrator: orch,
        providerVault: r30SwitchVault,
        runtimeSettings: r30SwitchSettings,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_351_000,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
            const isB = parsed.email?.includes('userb');
            r30ActiveServerUser = isB ? 'u-r30-B' : 'u-r30-A';
            return {
              ok: true,
              status: 200,
              json: async () => makeSessionPayload(r30ActiveServerUser, parsed.email ?? 'usera@example.test', r30ActiveServerUser),
              text: async () => '{}'
            };
          }
          if (url.endsWith('/v1/health') || url.endsWith('/v1/time')) {
            return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_351_000 }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/devices')) {
            return { ok: true, status: 200, json: async () => ({ devices: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/auth/logout')) {
            return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' };
          }
          if (url.includes('/v1/delta/pull')) {
            const afterSeq = new URL(url).searchParams.get('afterSeq') ?? '0';
            r30PulledAfterSeqs.push({ userId: r30ActiveServerUser, afterSeq });
            if (r30ActiveServerUser === 'u-r30-A' && afterSeq === '0') {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  latestSeq: 500,
                  hasMore: false,
                  items: [
                    {
                      seq: 499,
                      itemKind: 'preference',
                      itemKey: 'general',
                      calibratedTsMs: 1_351_100,
                      deviceId: 'dev-remote-A',
                      envelope: encryptE2eeEnvelope({
                        payload: { generalPreferences: { customInstructions: 'ACCOUNT_A_PREF' } },
                        key: r30KeyA.key,
                        kdfSaltBase64: r30KeyA.kdfSaltBase64,
                        keyFingerprint: r30KeyA.keyFingerprint,
                        revision: 1,
                        deviceId: 'dev-remote-A',
                        now: 1_351_100
                      })
                    }
                  ],
                  events: [
                    {
                      seq: 500,
                      eventId: 'evt-r30-A-1',
                      conversationId: 'conv-r30-A',
                      eventType: 'conversation.deleted',
                      calibratedTsMs: 1_351_200,
                      deviceId: 'dev-remote-A',
                      envelope: encryptE2eeEnvelope({
                        payload: { conversationId: 'conv-r30-A', calibratedTsMs: 1_351_200 },
                        key: r30KeyA.key,
                        kdfSaltBase64: r30KeyA.kdfSaltBase64,
                        keyFingerprint: r30KeyA.keyFingerprint,
                        revision: 1,
                        deviceId: 'dev-remote-A',
                        now: 1_351_200
                      })
                    }
                  ]
                }),
                text: async () => '{}'
              };
            }
            if (r30ActiveServerUser === 'u-r30-B' && afterSeq === '0') {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  latestSeq: 7,
                  hasMore: false,
                  items: [
                    {
                      seq: 7,
                      itemKind: 'preference',
                      itemKey: 'general',
                      calibratedTsMs: 1_351_500,
                      deviceId: 'dev-remote-B',
                      envelope: encryptE2eeEnvelope({
                        payload: { generalPreferences: { customInstructions: 'ACCOUNT_B_PREF' } },
                        key: r30KeyB.key,
                        kdfSaltBase64: r30KeyB.kdfSaltBase64,
                        keyFingerprint: r30KeyB.keyFingerprint,
                        revision: 1,
                        deviceId: 'dev-remote-B',
                        now: 1_351_500
                      })
                    }
                  ],
                  events: []
                }),
                text: async () => '{}'
              };
            }
            return { ok: true, status: 200, json: async () => ({ latestSeq: Number(afterSeq), hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 500, itemAcks: [], eventAcks: [] }), text: async () => '{}' };
          }
          throw new Error(`Unexpected R30 URL: ${url}`);
        }
      });

      await r30SwitchConn.verifyEmail({ email: 'usera@example.test', code: '111111' });
      const unlockARes = await r30SwitchConn.unlockSync({ passphrase: 'r30-pass-A' });
      expect(unlockARes.status.syncCursorSeq).toBe(500);
      expect(r30SwitchSettings.getGeneralPreferences().customInstructions).toBe('ACCOUNT_A_PREF');
      const diskBeforeLogout = JSON.parse(await readFile(r30SwitchStatePath, 'utf8'));
      expect(diskBeforeLogout.lastAccountUserId).toBe('u-r30-A');
      expect(diskBeforeLogout.syncCursorSeq).toBe(500);
      expect(diskBeforeLogout.appliedEventIds).toContain('evt-r30-A-1');
      expect(Object.keys(diskBeforeLogout.itemVersions).length).toBeGreaterThan(0);

      // Real `logout()` clears ALL account-scoped metadata in memory AND on disk!
      const logoutARes = await r30SwitchConn.logout();
      expect(logoutARes.status.loggedIn).toBe(false);
      expect(logoutARes.status.syncCursorSeq).toBe(0);
      expect(logoutARes.status.keyFingerprint).toBeUndefined();
      expect(logoutARes.status.lastSyncedAt).toBeUndefined();
      const diskAfterLogout = JSON.parse(await readFile(r30SwitchStatePath, 'utf8'));
      expect(diskAfterLogout.lastAccountUserId).toBeUndefined();
      expect(diskAfterLogout.syncCursorSeq).toBe(0);
      expect(diskAfterLogout.kdfSaltBase64).toBeUndefined();
      expect(diskAfterLogout.keyFingerprint).toBeUndefined();
      expect(diskAfterLogout.lastSyncedAt).toBeUndefined();
      expect(diskAfterLogout.domainRevisions).toEqual({});
      expect(diskAfterLogout.itemVersions).toEqual({});
      expect(diskAfterLogout.itemDigests).toEqual({});
      expect(diskAfterLogout.syncedConversationIds).toEqual([]);
      expect(diskAfterLogout.appliedEventIds).toEqual([]);

      // Direct switch Account A -> Account B WITHOUT `logout()` also wipes Account A state & outbox!
      await r30SwitchConn.verifyEmail({ email: 'usera@example.test', code: '111111' });
      await r30SwitchConn.unlockSync({ passphrase: 'r30-pass-A' });
      expect((await r30SwitchConn.getStatus()).status.syncCursorSeq).toBe(500);
      r30PulledAfterSeqs.length = 0;
      await r30SwitchConn.verifyEmail({ email: 'userb@example.test', code: '222222' });
      const postSwitchDisk = JSON.parse(await readFile(r30SwitchStatePath, 'utf8'));
      expect(postSwitchDisk.lastAccountUserId).toBe('u-r30-B');
      expect(postSwitchDisk.syncCursorSeq).toBe(0);
      expect(postSwitchDisk.kdfSaltBase64).toBeUndefined();
      expect(postSwitchDisk.appliedEventIds).toEqual([]);
      const unlockBRes = await r30SwitchConn.unlockSync({ passphrase: 'r30-pass-B' });
      expect(r30PulledAfterSeqs[0]).toEqual({ userId: 'u-r30-B', afterSeq: '0' });
      expect(unlockBRes.status.syncCursorSeq).toBe(7);
      expect(r30SwitchSettings.getGeneralPreferences().customInstructions).toBe('ACCOUNT_B_PREF');
      r30SwitchConn.close();

      // P2-2: `CloudStateStore.persistMetadata` always re-syncs `appliedEventIdSet` with `meta.appliedEventIds`
      const r30P22Store = new CloudStateStore(join(r30SwitchDir, 'p22-state.json'), 'https://cloud.example.test', () => 1_351_900);
      r30P22Store.markEventAppliedInMemory('evt-p22-1');
      expect(r30P22Store.hasAppliedEventId('evt-p22-1')).toBe(true);
      await r30P22Store.persistMetadata((draft) => {
        draft.appliedEventIds = ['evt-p22-2'];
      });
      expect(r30P22Store.hasAppliedEventId('evt-p22-1')).toBe(false);
      expect(r30P22Store.hasAppliedEventId('evt-p22-2')).toBe(true);

      // 51c (P1-2): Post-write commit guards for non-provider items, conversation events & whole-card tombstones!
      const r30P12Dir = join(root, 'r30-p12-post-write');
      await mkdir(r30P12Dir, { recursive: true });
      const r30P12Vault = new LocalProviderVault({ dataDir: r30P12Dir });
      const r30P12Settings = new RuntimeSettingsStore({ dataDir: r30P12Dir, filePath: 'settings.json' });
      const r30P12State = new CloudStateStore(join(r30P12Dir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_352_000);
      const r30P12Key = await deriveE2eeKey('r30-p12-pass');
      const encP12 = (payload: unknown, ts: number) =>
        encryptE2eeEnvelope({
          payload,
          key: r30P12Key.key,
          kdfSaltBase64: r30P12Key.kdfSaltBase64,
          keyFingerprint: r30P12Key.keyFingerprint,
          revision: 1,
          deviceId: 'dev-remote-p12',
          now: ts
        });

      // 51c-1: Non-provider item (`preference:general`) closed mid-`updateGeneralPreferences` does NOT pollute `itemVersions` or `itemDigests`
      let r30P12Closed = false;
      const origUpdatePref = r30P12Settings.updateGeneralPreferences.bind(r30P12Settings);
      r30P12Settings.updateGeneralPreferences = async (patch) => {
        const res = await origUpdatePref(patch);
        r30P12Closed = true;
        return res;
      };
      await expect(
        decryptAndApplyDeltaBatch(
          {
            isClosed: () => r30P12Closed,
            getUnlockedE2ee: () => ({ passphrase: 'r30-p12-pass', ...r30P12Key }),
            setUnlockedE2ee: () => {},
            applyItemsCtx: { orchestrator: orch, providerVault: r30P12Vault, runtimeSettings: r30P12Settings, stateStore: r30P12State, pendingItemOutbox: new Map() },
            applyEventsCtx: { orchestrator: orch, stateStore: r30P12State }
          },
          [{ seq: 1, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_352_100, deviceId: 'dev-remote-p12', envelope: encP12({ generalPreferences: { customInstructions: 'MID_WRITE_CLOSE' } }, 1_352_100) }],
          []
        )
      ).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r30P12State.current.itemVersions['preference:general']).toBeUndefined();
      expect(r30P12State.current.itemDigests['preference:general']).toBeUndefined();

      // 51c-2: Conversation event (`message.user` creating new agent) closed mid-`createAgent` does NOT mark `eventId` applied
      r30P12Closed = false;
      const r30EvtOrch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      try {
        await r30EvtOrch.ensureGeneralWorkspace(generalWs);
        const origCreateAgent = r30EvtOrch.createAgent.bind(r30EvtOrch);
        r30EvtOrch.createAgent = async (params) => {
          const created = await origCreateAgent(params);
          r30P12Closed = true;
          return created;
        };
        await expect(
          decryptAndApplyDeltaBatch(
            {
              isClosed: () => r30P12Closed,
              getUnlockedE2ee: () => ({ passphrase: 'r30-p12-pass', ...r30P12Key }),
              setUnlockedE2ee: () => {},
              applyItemsCtx: { orchestrator: r30EvtOrch, providerVault: r30P12Vault, stateStore: r30P12State, pendingItemOutbox: new Map() },
              applyEventsCtx: { orchestrator: r30EvtOrch, stateStore: r30P12State }
            },
            [],
            [{
              seq: 2,
              eventId: 'evt-r30-p12-uncommitted',
              conversationId: 'conv-r30-p12-new',
              eventType: 'message.user',
              calibratedTsMs: 1_352_200,
              deviceId: 'dev-remote-p12',
              envelope: encP12({ messageId: 'evt-r30-p12-uncommitted', conversationId: 'conv-r30-p12-new', role: 'user', text: 'hi', calibratedTsMs: 1_352_200 }, 1_352_200)
            }]
          )
        ).rejects.toThrow(/CLOUD_CLOSED/);
        expect(r30P12State.hasAppliedEventId('evt-r30-p12-uncommitted')).toBe(false);
        expect(r30P12State.current.appliedEventIds).not.toContain('evt-r30-p12-uncommitted');

        // 51c-3: Whole-card tombstone closed mid-`deleteStateCard` leaves whole-card `itemVersions` unmutated
        r30P12Closed = false;
        const r30CardAgent = await origCreateAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'CardTomb', modelId: 'gpt-4.1', engineType: 'native' });
        await expect(
          decryptAndApplyDeltaBatch(
            {
              isClosed: () => r30P12Closed,
              getUnlockedE2ee: () => ({ passphrase: 'r30-p12-pass', ...r30P12Key }),
              setUnlockedE2ee: () => {},
              applyItemsCtx: {
                orchestrator: r30EvtOrch,
                providerVault: r30P12Vault,
                stateStore: r30P12State,
                pendingItemOutbox: new Map(),
                anchors: {
                  loadStateCard: async () => undefined,
                  saveStateCard: async () => {},
                  deleteStateCard: async () => { r30P12Closed = true; }
                }
              },
              applyEventsCtx: { orchestrator: r30EvtOrch, stateStore: r30P12State }
            },
            [{
              seq: 3,
              itemKind: 'conversation_state',
              itemKey: `card:${r30CardAgent.agentId}`,
              calibratedTsMs: 1_352_300,
              deviceId: 'dev-remote-p12',
              deleted: true,
              envelope: encP12({ conversationId: r30CardAgent.agentId, deleted: true }, 1_352_300)
            }],
            []
          )
        ).rejects.toThrow(/CLOUD_CLOSED/);
        expect(r30P12State.current.itemVersions[`conversation_state:card:${r30CardAgent.agentId}`]).toBeUndefined();
      } finally {
        r30EvtOrch.close();
      }

      // 51d (P1-3): `enqueueLocalStateDiffs()` checks `assertActive` after `listSkills` and after `withStateCardLock` -> aborts cleanly with 0 stale outbox writes!
      const r30P13Dir = join(root, 'r30-p13-diff-abort');
      await mkdir(r30P13Dir, { recursive: true });
      const r30P13Vault = new LocalProviderVault({ dataDir: r30P13Dir });
      const r30P13State = new CloudStateStore(join(r30P13Dir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_353_000);
      const r30P13Skills = new SkillsManager({ dataDir: r30P13Dir, resolveProjectWorkspaceRoot: () => generalWs });
      const r30P13Outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      let r30P13Active = true;
      const origListSkills = r30P13Skills.listSkills.bind(r30P13Skills);
      r30P13Skills.listSkills = async (params) => {
        const res = await origListSkills(params);
        r30P13Active = false;
        r30P13Outbox.pendingItemOutbox.clear();
        await r30P13State.resetAccountSyncState();
        return res;
      };
      await expect(
        enqueueLocalStateDiffs({
          orchestrator: orch,
          providerVault: r30P13Vault,
          skillsManager: r30P13Skills,
          stateStore: r30P13State,
          outbox: r30P13Outbox,
          assertActive: () => {
            if (!r30P13Active) throw new Error('CLOUD_AUTH_ABORTED');
          }
        })
      ).rejects.toThrow(/CLOUD_AUTH_ABORTED/);
      expect(r30P13Outbox.pendingItemOutbox.size).toBe(0);
      expect(r30P13State.current.itemDigests['memory:global']).toBeUndefined();

      // Also verify abort after `withStateCardLock` (`anchors.loadStateCard`)!
      const r30P13Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      try {
        await r30P13Orch.ensureGeneralWorkspace(generalWs);
        await r30P13Orch.createAgent({ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'DiffCard', modelId: 'gpt-4.1', engineType: 'native' });
        const r30P13Outbox2: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
        let r30P13CardActive = true;
        await expect(
          enqueueLocalStateDiffs({
            orchestrator: r30P13Orch,
            providerVault: r30P13Vault,
            anchors: {
              loadStateCard: async () => {
                r30P13CardActive = false;
                r30P13Outbox2.pendingItemOutbox.clear();
                await r30P13State.resetAccountSyncState();
                return { version: 1, projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: 'a', updatedAt: 1_353_000, goal: 'should-not-stage' } as unknown as AnchoredStateCard;
              }
            },
            stateStore: r30P13State,
            outbox: r30P13Outbox2,
            assertActive: () => {
              if (!r30P13CardActive) throw new Error('CLOUD_AUTH_ABORTED');
            }
          })
        ).rejects.toThrow(/CLOUD_AUTH_ABORTED/);
        expect(r30P13Outbox2.pendingItemOutbox.size).toBe(0);
      } finally {
        r30P13Orch.close();
      }

      // 51e (P1-4): `CloudE2eeSyncEngine.unlockSync()` aborts with `CLOUD_AUTH_ABORTED` & rolls back if `authEpoch` or `userId` switches during `calibrateClock` OR during `buildStatusSnapshot`!
      const r30P14Dir = join(root, 'r30-p14-unlock-epoch');
      await mkdir(r30P14Dir, { recursive: true });
      const r30P14Vault = new LocalProviderVault({ dataDir: r30P14Dir });
      const r30P14State = new CloudStateStore(join(r30P14Dir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_354_000);
      let r30P14Epoch = 1;
      let r30P14SessionUser = 'u-r30-A';
      let r30P14FlipInSnapshot = false;
      let r30P14FlipInCalibrate = true;
      let r30P14RelayConnectCalls = 0;
      const r30P14Engine: CloudE2eeSyncEngine = new CloudE2eeSyncEngine({
        orchestrator: orch,
        providerVault: r30P14Vault,
        stateStore: r30P14State,
        httpClient: {
          safeGetCloudSession: () => ({ user: { userId: r30P14SessionUser } }),
          calibrateClock: async () => {
            if (r30P14FlipInCalibrate) {
              r30P14Epoch += 1;
              r30P14SessionUser = 'u-r30-B';
            }
            return 0;
          },
          requestJson: async <T,>(req: { path: string }): Promise<T> => {
            if (req.path.startsWith('/v1/delta/pull')) {
              return { latestSeq: 1, hasMore: false, items: [], events: [] } as unknown as T;
            }
            return { latestSeq: 1, itemAcks: [], eventAcks: [] } as unknown as T;
          }
        } as unknown as CloudHttpClient,
        isClosed: () => false,
        getAuthEpoch: () => r30P14Epoch,
        setLastError: () => {},
        ensureRelayConnected: async () => { r30P14RelayConnectCalls += 1; },
        buildStatusSnapshot: async () => {
          if (r30P14FlipInSnapshot) {
            r30P14Epoch += 1;
            r30P14SessionUser = 'u-r30-C';
          }
          return { connected: true, authenticated: true, syncEnabled: true, e2eeUnlocked: r30P14Engine.isUnlocked(), hostRelayEnabled: false, onlineDevices: [] } as unknown as import('@fugue/protocol').CloudConnectionStatus;
        }
      });
      await expect(r30P14Engine.unlockSync({ passphrase: 'r30-unlock-pass' })).rejects.toThrow(/CLOUD_AUTH_ABORTED/);
      expect(r30P14Engine.isUnlocked()).toBe(false);
      expect(r30P14Engine.getUnlockedE2ee()).toBeUndefined();
      expect(r30P14RelayConnectCalls).toBe(0);

      // Now flip epoch & userId specifically during `buildStatusSnapshot()` (at the very end of `syncNowViaDeltaEngine`)!
      r30P14FlipInCalibrate = false;
      r30P14FlipInSnapshot = true;
      await expect(r30P14Engine.unlockSync({ passphrase: 'r30-unlock-pass' })).rejects.toThrow(/CLOUD_AUTH_ABORTED/);
      expect(r30P14Engine.isUnlocked()).toBe(false);
      expect(r30P14Engine.getUnlockedE2ee()).toBeUndefined();
      expect(r30P14RelayConnectCalls).toBe(0);

      // 51f (P1-5): `createDaemonCloudConnector` awaits `clearAgentModelProfile` strictly BEFORE `onAgentModelChanged`!
      const r30P15Dir = join(root, 'r30-p15-wiring');
      await mkdir(r30P15Dir, { recursive: true });
      const r30P15Order: string[] = [];
      let releaseClearProfile!: () => void;
      const clearProfileGate = new Promise<void>((res) => { releaseClearProfile = res; });
      const r30P15Conn = createDaemonCloudConnector({
        dataDir: r30P15Dir,
        appVersion: '0.8.0-test',
        safeDaemonEnv: {},
        overrides: {},
        orchestrator: orch,
        providerVault: new LocalProviderVault({ dataDir: r30P15Dir }),
        runtimeSettings: new RuntimeSettingsStore({ dataDir: r30P15Dir, filePath: 'settings.json' }),
        skillsManager: new SkillsManager({ dataDir: r30P15Dir, resolveProjectWorkspaceRoot: () => generalWs }),
        modelRegistry: new ModelRegistry(),
        resourceGovernor: new AdaptiveResourceGovernor(),
        acpController: { listAgents: async () => [] } as unknown as import('./gateway.js').GatewayAcpController,
        sessionHost: {
          anchors: undefined,
          isAgentRunning: () => false,
          reloadAgentMessagesFromStore: () => {},
          cleanupAgentSession: async () => {},
          clearAgentModelProfile: async () => {
            r30P15Order.push('clear:start');
            await clearProfileGate;
            r30P15Order.push('clear:end');
          },
          onAgentModelChanged: async () => {
            r30P15Order.push('changed');
          },
          setAgentReasoningEffort: () => {},
          invalidateModelClearance: async () => {}
        } as unknown as AgentSessionHost,
        getGateway: () => undefined
      });
      const r30P15OnConfig = (r30P15Conn as unknown as {
        syncEngine: { deps: { onStandaloneAgentConfigSynced?: (ev: { agentId: string; prevModelId?: string; nextModelId?: string; reasoningEffort?: string }) => Promise<void> } };
      }).syncEngine.deps.onStandaloneAgentConfigSynced;
      expect(r30P15OnConfig).toBeDefined();
      const r30P15ConfigCall = r30P15OnConfig!({ agentId: 'a-p15', prevModelId: 'model-old', nextModelId: 'model-new', reasoningEffort: 'high' });
      await Promise.resolve();
      expect(r30P15Order).toEqual(['clear:start']);
      releaseClearProfile();
      await r30P15ConfigCall;
      expect(r30P15Order).toEqual(['clear:start', 'clear:end', 'changed']);
      r30P15Conn.close();

      // 51g (P1-6 & P2-1): `refreshRemoteDevicesBestEffort()` & `setHostRelay()` epoch/userId guards + `CloudRelayTunnel` `disconnectRelay()` epoch guard!
      const r30P16Dir = join(root, 'r30-p16-connector-guards');
      await mkdir(r30P16Dir, { recursive: true });
      const r30P16Vault = new LocalProviderVault({ dataDir: r30P16Dir });
      let resolveStaleDevicesA!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const staleDevicesADeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveStaleDevicesA = res; });
      let r30P16DevicesCall = 0;
      let resolveR30WsCreated!: () => void;
      const r30WsCreatedP = new Promise<void>((res) => { resolveR30WsCreated = res; });
      const r30P16Conn = new CloudConnector({
        dataDir: r30P16Dir,
        orchestrator: orch,
        providerVault: r30P16Vault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_355_000,
        webSocketFactory: () => {
          resolveR30WsCreated();
          return {
            readyState: 0,
            send: () => {},
            close: () => {}
          };
        },
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
            const uid = parsed.email?.includes('userb') ? 'u-p16-B' : 'u-p16-A';
            return { ok: true, status: 200, json: async () => makeSessionPayload(uid, parsed.email ?? 'a@example.test', uid), text: async () => '{}' };
          }
          if (url.endsWith('/v1/devices')) {
            r30P16DevicesCall += 1;
            if (r30P16DevicesCall === 2) {
              // 2nd call is `getStatus()` for Account A -> hold open while switching to Account B!
              return staleDevicesADeferred;
            }
            if (r30P16DevicesCall >= 3) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  devices: [{ deviceId: 'dev-B-only', name: 'Device B', platform: 'macos', isHostNode: false, online: true, lastSeenAt: 1_355_000, activeRunCount: 0, engines: [] }]
                }),
                text: async () => '{}'
              };
            }
            return { ok: true, status: 200, json: async () => ({ devices: [] }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_355_000 }), text: async () => '{}' };
        }
      });

      await r30P16Conn.verifyEmail({ email: 'usera@example.test', code: '111111' });
      const r30StaleStatusP = r30P16Conn.getStatus(); // Fires 2nd `/v1/devices` (held open)
      await r30P16Conn.logout();
      await r30P16Conn.verifyEmail({ email: 'userb@example.test', code: '222222' });
      // Now resolve Account A's stale `/v1/devices` with a device that MUST NEVER leak into Account B!
      resolveStaleDevicesA({
        ok: true,
        status: 200,
        json: async () => ({
          devices: [{ deviceId: 'dev-A-LEAK', name: 'Leak A', platform: 'linux', isHostNode: false, online: true, lastSeenAt: 1_355_000, activeRunCount: 0, engines: [] }]
        }),
        text: async () => '{}'
      });
      await r30StaleStatusP;
      const statusB = await r30P16Conn.getStatus();
      expect(statusB.status.devices.some((d) => d.deviceId === 'dev-A-LEAK')).toBe(false);
      expect(statusB.status.devices.some((d) => d.deviceId === 'dev-B-only')).toBe(true);

      // `setHostRelay({ enabled: true })` encountering `logout()` mid-handshake cancels immediately (no manual WS trigger!) and must NOT leak stale `lastError`!
      const r30HostRelayP = r30P16Conn.setHostRelay({ enabled: true });
      await r30WsCreatedP;
      const r30LogoutRelayP = r30P16Conn.logout();
      await Promise.all([r30HostRelayP, r30LogoutRelayP]);
      expect((await r30P16Conn.getStatus()).status.error).toBeUndefined();
      r30P16Conn.close();

      // P2-1: `CloudRelayTunnel.disconnectRelay()` bumps `relayConnectEpoch` BEFORE `ws.close()` so synchronous `onclose` schedules ZERO reconnect timers even if session/hostRelay are still truthy!
      const r30P21State = new CloudStateStore(join(r30P16Dir, 'p21-state.json'), 'https://cloud.example.test', () => 1_355_500);
      await r30P21State.persistMetadata((d) => { d.hostRelayEnabled = true; });
      const r30P21Tunnel = new CloudRelayTunnel({
        stateStore: r30P21State,
        httpClient: {
          safeGetCloudSession: () => ({
            ...makeSessionPayload('u-p21', 'p21@example.test', 'p21'),
            serverUrl: 'https://cloud.example.test'
          }),
          getValidCloudSession: async () => ({
            ...makeSessionPayload('u-p21', 'p21@example.test', 'p21'),
            serverUrl: 'https://cloud.example.test'
          })
        } as unknown as CloudHttpClient,
        webSocketFactory: () => {
          const syncCloseWs: import('./cloud/types.js').RelayWebSocketLike = {
            readyState: 1,
            send: () => {},
            close: () => { syncCloseWs.onclose?.({}); }
          };
          queueMicrotask(() => { syncCloseWs.onopen?.({}); });
          return syncCloseWs;
        },
        nowFn: () => 1_355_500,
        isClosed: () => false,
        getUnlockedE2ee: () => undefined,
        setLastError: () => {},
        buildSelfDeviceSummary: async () => ({
          deviceId: r30P21State.getDeviceId(),
          name: 'P21 Host',
          platform: 'macos',
          isHostNode: true,
          online: true,
          lastSeenAt: 1_355_500,
          activeRunCount: 0,
          engines: []
        }),
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        getDispatchLocalRpc: () => undefined
      });
      await r30P21Tunnel.ensureRelayConnected();
      expect(r30P21Tunnel.isConnected()).toBe(true);
      r30P21Tunnel.disconnectRelay();
      expect(r30P21Tunnel.isConnected()).toBe(false);
      expect((r30P21Tunnel as unknown as { reconnectTimer?: unknown }).reconnectTimer).toBeUndefined();
    } finally {
      host.close();
      orch.close();
    }
  });

  it('R31 P0-1..P0-2 + P1-1..P1-2 + P2-1..P2-4: closes concurrent login resurrection, direct-switch authEpoch & state-before-vault ordering, split-brain constructor self-heal, observer scope & digest cleanup, post-rename FIFO persistMetadata, relay handshake cancel & disconnectEpoch, vault shouldProceed, revokeDevice & post-replaceAgentMessages appliedEvent', async () => {
    const root = await makeTempDir('fugue-r31-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    const stubFetch: import('./cloud/types.js').CloudFetchLike = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, serverTimeMs: 1_360_000, devices: [] }),
      text: async () => '{}'
    });
    const makeSessionPayload = (userId: string, email: string, tokenSuffix: string) => ({
      accessToken: `tok-${tokenSuffix}`,
      refreshToken: `ref-${tokenSuffix}`,
      expiresAt: 9_999_999_999_000,
      user: {
        userId,
        email,
        displayName: `User ${userId}`,
        providers: ['email' as const],
        createdAt: 1_360_000
      }
    });
    try {
      // ────────────────────────────────────────────────────────────────────────
      // 52. Phase U4 Blind Audit Round 31 Closure (2 P0 + 2 P1 + 4 P2)
      // ────────────────────────────────────────────────────────────────────────

      // 52a (P0-1): Concurrent slow `verifyEmail(A)` vs fast `completeOAuth(B)` -> slow A rejects `CLOUD_AUTH_ABORTED` and NEVER resurrects A in vault or stateStore!
      const r31ConcDir = join(root, 'r31-concurrent-login');
      await mkdir(r31ConcDir, { recursive: true });
      const r31ConcVault = new LocalProviderVault({ dataDir: r31ConcDir });
      let resolveSlowLoginA!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const slowLoginADeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveSlowLoginA = res; });
      const r31ConcConn = new CloudConnector({
        dataDir: r31ConcDir,
        orchestrator: orch,
        providerVault: r31ConcVault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_360_000,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) return slowLoginADeferred;
          if (url.endsWith('/v1/auth/oauth/complete')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-r31-B', 'userb@example.test', 'r31B'), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_360_000, devices: [] }), text: async () => '{}' };
        }
      });
      const slowVerifyAP = r31ConcConn.verifyEmail({ email: 'usera@example.test', code: '111111' });
      const fastOAuthBP = r31ConcConn.completeOAuth({ provider: 'github', code: 'gh-code-B' });
      await fastOAuthBP;
      expect(r31ConcVault.getCloudSession()?.user.userId).toBe('u-r31-B');
      resolveSlowLoginA({
        ok: true,
        status: 200,
        json: async () => makeSessionPayload('u-r31-A', 'usera@example.test', 'r31A'),
        text: async () => '{}'
      });
      await expect(slowVerifyAP).rejects.toThrow(/CLOUD_AUTH_ABORTED/);
      expect(r31ConcVault.getCloudSession()?.user.userId).toBe('u-r31-B');
      expect(new LocalProviderVault({ dataDir: r31ConcDir }).getCloudSession()?.user.userId).toBe('u-r31-B');
      expect(JSON.parse(await readFile(join(r31ConcDir, 'cloud-state.json'), 'utf8')).lastAccountUserId).toBe('u-r31-B');
      r31ConcConn.close();

      // 52b (P0-1): Direct Account A -> Account B switch bumps `authEpoch`, aborts A's in-flight `requestJson` / `tryRefreshSession` with ZERO retry using A's token, AND resets `stateStore` BEFORE writing vault!
      const r31SwitchDir = join(root, 'r31-direct-switch-epoch');
      await mkdir(r31SwitchDir, { recursive: true });
      const r31SwitchVault = new LocalProviderVault({ dataDir: r31SwitchDir });
      let resolveRefreshA!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const refreshADeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveRefreshA = res; });
      const r31AuthHeadersSeen: Array<{ path: string; auth?: string }> = [];
      let r31SwitchNowMs = 1_361_000;
      const r31SwitchConn = new CloudConnector({
        dataDir: r31SwitchDir,
        orchestrator: orch,
        providerVault: r31SwitchVault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => r31SwitchNowMs,
        fetchImpl: async (input, init) => {
          const url = String(input);
          const headers = (init?.headers ?? {}) as Record<string, string>;
          if (url.endsWith('/v1/auth/email/verify')) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
            const isB = parsed.email?.includes('userb');
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ...makeSessionPayload(isB ? 'u-r31-B' : 'u-r31-A', parsed.email ?? 'usera@example.test', isB ? 'B' : 'A'),
                expiresAt: isB ? 9_999_999_999_000 : 1_361_000 + 300_000
              }),
              text: async () => '{}'
            };
          }
          if (url.endsWith('/v1/auth/refresh')) return refreshADeferred;
          if (url.endsWith('/v1/delta/pull')) {
            r31AuthHeadersSeen.push({ path: '/v1/delta/pull', auth: headers.Authorization });
            return { ok: true, status: 200, json: async () => ({ latestSeq: 1, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: r31SwitchNowMs, devices: [] }), text: async () => '{}' };
        }
      });
      await r31SwitchConn.verifyEmail({ email: 'usera@example.test', code: '111111' });
      r31SwitchNowMs = 1_361_000 + 290_000; // Advance clock so Account A's next `requestJson` triggers `tryRefreshSession`!
      const r31ConnInternals = r31SwitchConn as unknown as {
        authEpoch: number;
        httpClient: CloudHttpClient;
        stateStore: CloudStateStore;
      };
      const epochAfterA = r31ConnInternals.authEpoch;
      const orderOnSwitch: string[] = [];
      const origResetState = r31ConnInternals.stateStore.resetAccountSyncState.bind(r31ConnInternals.stateStore);
      r31ConnInternals.stateStore.resetAccountSyncState = async (opts) => {
        orderOnSwitch.push('resetAccountSyncState');
        return origResetState(opts);
      };
      const origSetCloudSess = r31SwitchVault.setCloudSession.bind(r31SwitchVault);
      r31SwitchVault.setCloudSession = async (sess, opts) => {
        orderOnSwitch.push('setCloudSession');
        return origSetCloudSess(sess, opts);
      };
      // Start Account A's authenticated request -> enters `tryRefreshSession` and awaits `refreshADeferred`
      const inFlightReqA = r31ConnInternals.httpClient.requestJson({ path: '/v1/delta/pull', method: 'GET', authenticated: true });
      await Promise.resolve();
      // Directly switch to Account B WITHOUT `logout()`!
      await r31SwitchConn.verifyEmail({ email: 'userb@example.test', code: '222222' });
      expect(r31ConnInternals.authEpoch).toBeGreaterThan(epochAfterA);
      expect(orderOnSwitch).toEqual(['resetAccountSyncState', 'setCloudSession']);
      // Now resolve Account A's stale refresh -> must reject `CLOUD_UNAUTHENTICATED` and NEVER hit `/v1/delta/pull` with A's token!
      resolveRefreshA({
        ok: true,
        status: 200,
        json: async () => makeSessionPayload('u-r31-A', 'usera@example.test', 'A-refreshed-STALE'),
        text: async () => '{}'
      });
      await expect(inFlightReqA).rejects.toThrow(/CLOUD_UNAUTHENTICATED/);
      expect(r31AuthHeadersSeen).toEqual([]);
      expect(r31SwitchVault.getCloudSession()?.user.userId).toBe('u-r31-B');
      r31SwitchConn.close();

      // 52c (P0-1): Constructor split-brain self-heal (Vault=B vs StateStore=A, Vault=none vs dirty StateStore, and legacy upgrade Vault=A with undefined `lastAccountUserId`)
      const r31HealDir1 = join(root, 'r31-heal-mismatch');
      await mkdir(r31HealDir1, { recursive: true });
      const r31HealVault1 = new LocalProviderVault({ dataDir: r31HealDir1 });
      await r31HealVault1.setCloudSession({ ...makeSessionPayload('u-heal-B', 'b@example.test', 'hB'), serverUrl: 'https://cloud.example.test' });
      await writeFile(
        join(r31HealDir1, 'cloud-state.json'),
        JSON.stringify({
          version: 2, deviceId: 'dev-h1', deviceName: 'Heal1', serverUrl: 'https://cloud.example.test',
          hostRelayEnabled: false, lastAccountUserId: 'u-heal-A', kdfSaltBase64: 'salt-A',
          keyFingerprint: 'fp-A', lastSyncedAt: 123, domainRevisions: { preferences: 2 },
          syncCursorSeq: 777, clockOffsetMs: 0, itemVersions: { 'preference:general': { calibratedTsMs: 100, deviceId: 'd' } },
          itemDigests: { 'preference:general': 'dig' }, syncedConversationIds: ['c1'], appliedEventIds: ['evt-split-A']
        }),
        'utf8'
      );
      const r31HealConn1 = new CloudConnector({ dataDir: r31HealDir1, orchestrator: orch, providerVault: r31HealVault1, defaultServerUrl: 'https://cloud.example.test', fetchImpl: stubFetch });
      expect((await r31HealConn1.getStatus()).status.syncCursorSeq).toBe(0);
      await (r31HealConn1 as unknown as { stateStore: { persistMetadata: (fn: (d: unknown) => void) => Promise<void> } }).stateStore.persistMetadata(() => {});
      const healedDisk1 = JSON.parse(await readFile(join(r31HealDir1, 'cloud-state.json'), 'utf8'));
      expect(healedDisk1.syncCursorSeq).toBe(0);
      expect(healedDisk1.lastAccountUserId).toBeUndefined();
      expect(healedDisk1.kdfSaltBase64).toBeUndefined();
      expect(healedDisk1.appliedEventIds).toEqual([]);
      r31HealConn1.close();

      // Case 2: Logged-out vault (`undefined`) + dirty `cloud-state.json` -> self-heals to zero!
      const r31HealDir2 = join(root, 'r31-heal-loggedout');
      await mkdir(r31HealDir2, { recursive: true });
      const r31HealVault2 = new LocalProviderVault({ dataDir: r31HealDir2 });
      await writeFile(
        join(r31HealDir2, 'cloud-state.json'),
        JSON.stringify({
          version: 2, deviceId: 'dev-h2', deviceName: 'Heal2', serverUrl: 'https://cloud.example.test',
          hostRelayEnabled: false, kdfSaltBase64: 'salt-orphan', syncCursorSeq: 333, clockOffsetMs: 0,
          domainRevisions: {}, itemVersions: {}, itemDigests: {}, syncedConversationIds: [], appliedEventIds: ['evt-orphan']
        }),
        'utf8'
      );
      const r31HealConn2 = new CloudConnector({ dataDir: r31HealDir2, orchestrator: orch, providerVault: r31HealVault2, defaultServerUrl: 'https://cloud.example.test', fetchImpl: stubFetch });
      expect((await r31HealConn2.getStatus()).status.syncCursorSeq).toBe(0);
      await (r31HealConn2 as unknown as { stateStore: { persistMetadata: (fn: (d: unknown) => void) => Promise<void> } }).stateStore.persistMetadata(() => {});
      const healedDisk2 = JSON.parse(await readFile(join(r31HealDir2, 'cloud-state.json'), 'utf8'));
      expect(healedDisk2.syncCursorSeq).toBe(0);
      expect(healedDisk2.kdfSaltBase64).toBeUndefined();
      expect(healedDisk2.appliedEventIds).toEqual([]);
      r31HealConn2.close();

      // Case 3: Legacy upgrade (Vault=A, `lastAccountUserId === undefined`, `syncCursorSeq === 444`) -> NOT falsely wiped!
      const r31HealDir3 = join(root, 'r31-heal-legacy-ok');
      await mkdir(r31HealDir3, { recursive: true });
      const r31HealVault3 = new LocalProviderVault({ dataDir: r31HealDir3 });
      await r31HealVault3.setCloudSession({ ...makeSessionPayload('u-legacy-A', 'legacy@example.test', 'legA'), serverUrl: 'https://cloud.example.test' });
      await writeFile(
        join(r31HealDir3, 'cloud-state.json'),
        JSON.stringify({
          version: 2, deviceId: 'dev-h3', deviceName: 'Heal3', serverUrl: 'https://cloud.example.test',
          hostRelayEnabled: false, kdfSaltBase64: 'salt-leg', syncCursorSeq: 444, clockOffsetMs: 0,
          domainRevisions: {}, itemVersions: {}, itemDigests: {}, syncedConversationIds: [], appliedEventIds: []
        }),
        'utf8'
      );
      const r31HealConn3 = new CloudConnector({ dataDir: r31HealDir3, orchestrator: orch, providerVault: r31HealVault3, defaultServerUrl: 'https://cloud.example.test', fetchImpl: stubFetch });
      expect((await r31HealConn3.getStatus()).status.syncCursorSeq).toBe(444);
      r31HealConn3.close();

      // 52d (P0-2): `observeLocalStandaloneConversationEvent` mid-`await` logout guard + logged-out zero pollution + `clearOutboxOnLogin` digest invalidation -> offline changes push completely after unlock!
      const r31ObsDir = join(root, 'r31-observer-scope');
      await mkdir(r31ObsDir, { recursive: true });
      const r31ObsOrch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      try {
        await r31ObsOrch.ensureGeneralWorkspace(generalWs);
        const r31ObsAgent = await r31ObsOrch.createAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'Observer Scope Chat',
          engineType: 'native',
          modelId: 'gpt-4.1'
        });
        const r31ObsVault = new LocalProviderVault({ dataDir: r31ObsDir });
        let releaseKnowledgeGate!: () => void;
        let knowledgeGateP: Promise<void> | undefined;
        const r31PushedItemKeys: string[] = [];
        const r31PushedEventIds: string[] = [];
        const r31ObsConn = new CloudConnector({
          dataDir: r31ObsDir,
          orchestrator: r31ObsOrch,
          providerVault: r31ObsVault,
          anchors: {
            loadStateCard: async () => ({
              compactionGeneration: 1,
              coveredThroughTurn: 1,
              slot1_goalAndHardConstraintsRef: ['Offline Goal'],
              slot2_architecturalConsensus: [],
              slot3_modifiedFilesLedger: [],
              slot4_ruledOutHypothesesAndFixes: [],
              slot5_keyUserDirectivesVerbatim: [],
              slot6_currentActiveFocus: 'Offline Focus',
              slot7_pendingNextSteps: []
            })
          },
          knowledge: {
            listCollections: async () => {
              if (knowledgeGateP) await knowledgeGateP;
              return [];
            }
          },
          defaultServerUrl: 'https://cloud.example.test',
          now: () => 1_362_000,
          webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
          fetchImpl: async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/auth/email/verify')) {
              return { ok: true, status: 200, json: async () => makeSessionPayload('u-r31-obs', 'obs@example.test', 'obs'), text: async () => '{}' };
            }
            if (url.includes('/v1/delta/pull')) {
              return { ok: true, status: 200, json: async () => ({ latestSeq: 1, hasMore: false, items: [], events: [] }), text: async () => '{}' };
            }
            if (url.endsWith('/v1/delta/push')) {
              const body = JSON.parse(String(init?.body ?? '{}')) as {
                items?: Array<{ itemKind: string; itemKey: string }>;
                events?: Array<{ eventId: string }>;
              };
              for (const it of body.items ?? []) r31PushedItemKeys.push(`${it.itemKind}:${it.itemKey}`);
              for (const ev of body.events ?? []) r31PushedEventIds.push(ev.eventId);
              return { ok: true, status: 200, json: async () => ({ latestSeq: 2, itemAcks: [], eventAcks: [] }), text: async () => '{}' };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_362_000, devices: [] }), text: async () => '{}' };
          }
        });
        await r31ObsConn.verifyEmail({ email: 'obs@example.test', code: '111111' });
        await r31ObsConn.unlockSync({ passphrase: 'r31-obs-pass' });
        // Pause `loadCloudClearanceMaps` during `message.user` event, then call `logout()` before releasing!
        knowledgeGateP = new Promise<void>((res) => { releaseKnowledgeGate = res; });
        r31ObsOrch.recordEvent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: r31ObsAgent.agentId,
          runId: 'run-r31-mid-logout',
          timestamp: 1_362_100,
          payload: { type: 'message.user', turn: 1, messageId: 'msg-r31-mid-logout', text: 'must not resurrect', source: 'user' }
        });
        await r31ObsConn.logout();
        releaseKnowledgeGate();
        knowledgeGateP = undefined;
        await new Promise((r) => setTimeout(r, 15));
        const obsStateStore = (r31ObsConn as unknown as { stateStore: CloudStateStore }).stateStore;
        expect(r31ObsConn.getPendingOutboxCount()).toBe(0);
        expect(obsStateStore.current.syncedConversationIds).toEqual([]);
        expect(obsStateStore.current.itemDigests).toEqual({});

        // While logged out, persist a real local standalone message + plan and emit `plan.updated` / `run.finished` -> zero pollution while logged out!
        r31ObsOrch.store.replaceAgentMessages({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: r31ObsAgent.agentId,
          modelId: 'gpt-4.1',
          messages: [{ id: 'msg-r31-offline-1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'offline msg' }], createdAt: 1_362_200 }]
        });
        const r31OfflinePlan = {
          agentId: r31ObsAgent.agentId,
          title: 'Offline Plan',
          awaitingApproval: false,
          updatedAt: 1_362_200,
          steps: [{ id: 's1', title: 'Offline Step', status: 'in_progress' as const }]
        };
        r31ObsOrch.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, r31OfflinePlan);
        r31ObsOrch.recordEvent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: r31ObsAgent.agentId,
          runId: 'run-r31-offline',
          timestamp: 1_362_200,
          payload: { type: 'plan.updated', plan: r31OfflinePlan }
        });
        await new Promise((r) => setTimeout(r, 15));
        expect(r31ObsConn.getPendingOutboxCount()).toBe(0);
        expect(obsStateStore.current.itemDigests).toEqual({});

        // Also verify `clearOutboxOnLogin()` clears pending outbox WITHOUT wiping server-ACKed `itemDigests`
        // (and since staging never mutates `itemDigests` before ACK, re-login + unlock pushes all unpushed changes cleanly!).
        const r31ObsEngine = (r31ObsConn as unknown as {
          syncEngine: { outbox: DeltaOutboxBuffers; clearOutboxOnLogin(): void };
        }).syncEngine;
        const planComp = `conversation_plan:plan:${r31ObsAgent.agentId}`;
        r31ObsEngine.outbox.pendingItemOutbox.set(planComp, {
          itemKind: 'conversation_plan',
          itemKey: `plan:${r31ObsAgent.agentId}`,
          calibratedTsMs: 1_362_210,
          deviceId: obsStateStore.getDeviceId(),
          digest: 'unpushed-plan-digest',
          payload: { conversationId: r31ObsAgent.agentId, plan: { updatedAt: 1_362_200, steps: [] } }
        });
        r31ObsEngine.clearOutboxOnLogin();
        expect(r31ObsEngine.outbox.pendingItemOutbox.size).toBe(0);
        expect(obsStateStore.current.itemDigests[planComp]).toBeUndefined();

        // Log back in and unlock -> offline conversation_meta, conversation_state, conversation_plan & offline message ALL get pushed!
        r31PushedItemKeys.length = 0;
        r31PushedEventIds.length = 0;
        await r31ObsConn.verifyEmail({ email: 'obs@example.test', code: '111111' });
        await r31ObsConn.unlockSync({ passphrase: 'r31-obs-pass' });
        expect(r31PushedItemKeys).toContain(`conversation_meta:${r31ObsAgent.agentId}`);
        expect(r31PushedItemKeys).toContain(`conversation_state:card:${r31ObsAgent.agentId}`);
        expect(r31PushedItemKeys).toContain(planComp);
        expect(r31PushedEventIds).toContain('msg-r31-offline-1');
        r31ObsConn.close();
      } finally {
        r31ObsOrch.close();
      }

      // 52e (P1-1): `CloudStateStore.persistMetadata()` post-`rename` `shouldProceed` check + unconditional FIFO `logout()` reset followed immediately by Account B login!
      const r31MetaDir = join(root, 'r31-p11-post-rename');
      await mkdir(r31MetaDir, { recursive: true });
      const r31MetaPath = join(r31MetaDir, 'cloud-state.json');
      const r31MetaStore = new CloudStateStore(r31MetaPath, 'https://cloud.example.test', () => 1_363_000);
      let shouldProceedCalls = 0;
      // Return true for pre-rename checks (calls 1..3), false on post-rename check (call 4) simulating `logout()` arriving during `rename()`!
      const stalePersistAP = r31MetaStore.persistMetadata(
        (d) => {
          d.lastAccountUserId = 'u-stale-A';
          d.syncCursorSeq = 999;
          d.kdfSaltBase64 = 'salt-stale-A';
          d.appliedEventIds = ['evt-stale-A'];
        },
        {
          shouldProceed: () => {
            shouldProceedCalls += 1;
            return shouldProceedCalls <= 3;
          }
        }
      );
      const fifoLogoutResetP = r31MetaStore.resetAccountSyncState();
      const loginBPersistP = r31MetaStore.persistMetadata((d) => {
        d.lastAccountUserId = 'u-fresh-B';
      });
      await Promise.all([stalePersistAP, fifoLogoutResetP, loginBPersistP]);
      expect(shouldProceedCalls).toBe(4);
      expect(r31MetaStore.current.lastAccountUserId).toBe('u-fresh-B');
      expect(r31MetaStore.current.syncCursorSeq).toBe(0);
      expect(r31MetaStore.current.kdfSaltBase64).toBeUndefined();
      expect(r31MetaStore.hasAppliedEventId('evt-stale-A')).toBe(false);
      const r31MetaDisk = JSON.parse(await readFile(r31MetaPath, 'utf8'));
      expect(r31MetaDisk.lastAccountUserId).toBe('u-fresh-B');
      expect(r31MetaDisk.syncCursorSeq).toBe(0);
      expect(r31MetaDisk.kdfSaltBase64).toBeUndefined();
      expect(r31MetaDisk.appliedEventIds).toEqual([]);

      // 52f (P1-2 & P2-3): `CloudRelayTunnel` hanging handshake cancels IMMEDIATELY on `disconnectRelay()` / `setHostRelay(false)` with ZERO manual WS trigger, ZERO timer leak & ZERO post-disconnect reconnect!
      const r31RelayDir = join(root, 'r31-p12-relay');
      await mkdir(r31RelayDir, { recursive: true });
      const r31RelayState = new CloudStateStore(join(r31RelayDir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_364_000);
      await r31RelayState.persistMetadata((d) => { d.hostRelayEnabled = true; });
      let r31HangingWsCloses = 0;
      const r31RelayTunnel = new CloudRelayTunnel({
        stateStore: r31RelayState,
        httpClient: {
          safeGetCloudSession: () => ({ ...makeSessionPayload('u-r31-rel', 'rel@example.test', 'rel'), serverUrl: 'https://cloud.example.test' }),
          tryRefreshSession: async (s: unknown) => s
        } as unknown as CloudHttpClient,
        webSocketFactory: () => ({
          readyState: 0,
          send: () => {},
          close: () => { r31HangingWsCloses += 1; }
        }),
        nowFn: () => 1_364_000,
        isClosed: () => false,
        getUnlockedE2ee: () => undefined,
        setLastError: () => {},
        buildSelfDeviceSummary: async () => ({
          deviceId: r31RelayState.getDeviceId(), name: 'R31 Host', platform: 'macos',
          isHostNode: true, online: true, lastSeenAt: 1_364_000, activeRunCount: 0, engines: []
        }),
        setRemoteDevices: () => {},
        handleSyncDeltaFrame: () => {},
        getDispatchLocalRpc: () => undefined
      });
      const hangingConnectP = r31RelayTunnel.ensureRelayConnected();
      await Promise.resolve();
      expect(r31RelayTunnel.isConnecting()).toBe(true);
      r31RelayTunnel.disconnectRelay();
      await expect(hangingConnectP).rejects.toThrow(/CLOUD_CLOSED/);
      expect(r31HangingWsCloses).toBe(1);
      expect(r31RelayTunnel.isConnecting()).toBe(false);
      expect((r31RelayTunnel as unknown as { cancelPendingHandshake?: unknown }).cancelPendingHandshake).toBeUndefined();
      expect((r31RelayTunnel as unknown as { reconnectTimer?: unknown }).reconnectTimer).toBeUndefined();

      // Reconnect timer callback racing `disconnectRelay()` schedules ZERO new reconnect timers even while session & hostRelay stay enabled!
      let triggerReconnectEnsureReject!: (err: Error) => void;
      const origEnsure = r31RelayTunnel.ensureRelayConnected.bind(r31RelayTunnel);
      (r31RelayTunnel as unknown as { ensureRelayConnected: () => Promise<void> }).ensureRelayConnected = () =>
        new Promise<void>((_res, rej) => { triggerReconnectEnsureReject = rej; });
      const origSetTimeout = globalThis.setTimeout;
      let capturedReconnectCb: (() => void) | undefined;
      (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((fn: () => void) => {
        capturedReconnectCb = fn;
        return { unref: () => {} } as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout;
      try {
        (r31RelayTunnel as unknown as { scheduleRelayReconnect: () => void }).scheduleRelayReconnect();
        expect(capturedReconnectCb).toBeDefined();
        capturedReconnectCb!(); // Starts reconnect `ensureRelayConnected()`
        r31RelayTunnel.disconnectRelay(); // Bumps `disconnectEpoch` while reconnect attempt is in flight!
        triggerReconnectEnsureReject(new Error('network fail'));
        await Promise.resolve();
        await Promise.resolve();
        expect((r31RelayTunnel as unknown as { reconnectTimer?: unknown }).reconnectTimer).toBeUndefined();
      } finally {
        (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = origSetTimeout;
        (r31RelayTunnel as unknown as { ensureRelayConnected: () => Promise<void> }).ensureRelayConnected = origEnsure;
      }

      // P2-3: `CloudConnector.setHostRelay({ enabled: false })` aborts an in-flight connecting socket immediately!
      const r31P23Dir = join(root, 'r31-p23-set-host-relay');
      await mkdir(r31P23Dir, { recursive: true });
      const r31P23Vault = new LocalProviderVault({ dataDir: r31P23Dir });
      let r31P23WsClosed = 0;
      let resolveR31P23WsCreated!: () => void;
      const r31P23WsCreatedP = new Promise<void>((res) => { resolveR31P23WsCreated = res; });
      const r31P23Conn = new CloudConnector({
        dataDir: r31P23Dir,
        orchestrator: orch,
        providerVault: r31P23Vault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_364_500,
        webSocketFactory: () => {
          resolveR31P23WsCreated();
          return {
            readyState: 0,
            send: () => {},
            close: () => { r31P23WsClosed += 1; }
          };
        },
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-p23', 'p23@example.test', 'p23'), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_364_500, devices: [] }), text: async () => '{}' };
        }
      });
      await r31P23Conn.verifyEmail({ email: 'p23@example.test', code: '111111' });
      const enableRelayP = r31P23Conn.setHostRelay({ enabled: true });
      await r31P23WsCreatedP;
      await r31P23Conn.setHostRelay({ enabled: false });
      await enableRelayP;
      expect(r31P23WsClosed).toBe(1);
      expect((r31P23Conn as unknown as { relayTunnel: CloudRelayTunnel }).relayTunnel.isConnecting()).toBe(false);
      r31P23Conn.close();

      // 52g (P2-1, P2-2, P2-4): Vault `importSyncCredentials`/`clearCredential` `shouldProceed`, `revokeDevice` session-switch guard, single `logout()` `authEpoch` bump, and post-`replaceAgentMessages` `markEventAppliedInMemory`!
      // P2-1
      const r31P21Dir = join(root, 'r31-p21-vault-guard');
      await mkdir(r31P21Dir, { recursive: true });
      const r31P21Vault = new LocalProviderVault({ dataDir: r31P21Dir });
      await r31P21Vault.setCredential({ provider: 'openai-compat', providerId: 'openai', apiKey: 'sk-keep-original' });
      let allowVaultSync = true;
      const slowBlockerP = r31P21Vault.setCredential({ provider: 'anthropic', apiKey: 'sk-ant-blocker' });
      const skippedImportP = r31P21Vault.importSyncCredentials(
        { accounts: { openai: { provider: 'openai-compat', apiKey: 'sk-STALE-OVERWRITE' } } },
        { shouldProceed: () => allowVaultSync }
      );
      const skippedClearP = r31P21Vault.clearCredential('openai-compat', 'openai', { shouldProceed: () => allowVaultSync });
      allowVaultSync = false;
      await Promise.all([slowBlockerP, skippedImportP, skippedClearP]);
      expect(r31P21Vault.exportSyncCredentials().accounts.openai?.apiKey).toBe('sk-keep-original');
      expect(new LocalProviderVault({ dataDir: r31P21Dir }).exportSyncCredentials().accounts.openai?.apiKey).toBe('sk-keep-original');

      // P2-2 & P2-4 (single `authEpoch` increment on `logout()`)
      const r31P22Dir = join(root, 'r31-p22-revoke-guard');
      await mkdir(r31P22Dir, { recursive: true });
      const r31P22Vault = new LocalProviderVault({ dataDir: r31P22Dir });
      let resolveRevokeDelete!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const revokeDeleteDeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveRevokeDelete = res; });
      const r31P22Conn = new CloudConnector({
        dataDir: r31P22Dir,
        orchestrator: orch,
        providerVault: r31P22Vault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_365_000,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
            const uid = parsed.email?.includes('userb') ? 'u-p22-B' : 'u-p22-A';
            return { ok: true, status: 200, json: async () => makeSessionPayload(uid, parsed.email ?? 'a@example.test', uid), text: async () => '{}' };
          }
          if (url.includes('/v1/devices/dev-shared') && init?.method === 'DELETE') {
            return revokeDeleteDeferred;
          }
          if (url.endsWith('/v1/devices')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                devices: [{ deviceId: 'dev-shared', name: 'Shared Name', platform: 'macos', isHostNode: false, online: true, lastSeenAt: 1_365_000, activeRunCount: 0, engines: [] }]
              }),
              text: async () => '{}'
            };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_365_000 }), text: async () => '{}' };
        }
      });
      await r31P22Conn.verifyEmail({ email: 'usera@example.test', code: '111111' });
      const inFlightRevokeAP = r31P22Conn.revokeDevice({ targetDeviceId: 'dev-shared' });
      await Promise.resolve();
      // Switch to Account B and set a `lastError` on Account B
      await r31P22Conn.verifyEmail({ email: 'userb@example.test', code: '222222' });
      (r31P22Conn as unknown as { lastError?: string }).lastError = 'ACCOUNT_B_ERROR';
      resolveRevokeDelete({ ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' });
      await inFlightRevokeAP;
      const p22StatusB = await r31P22Conn.getStatus();
      expect(p22StatusB.status.devices.some((d) => d.deviceId === 'dev-shared')).toBe(true);
      expect(p22StatusB.status.error).toBe('ACCOUNT_B_ERROR');

      // Single `authEpoch` increment on `logout()` (P2-4)
      const epochBeforeLogout = (r31P22Conn as unknown as { authEpoch: number }).authEpoch;
      await r31P22Conn.logout();
      expect((r31P22Conn as unknown as { authEpoch: number }).authEpoch).toBe(epochBeforeLogout + 1);
      r31P22Conn.close();

      // P2-4: `applyIncomingConversationEvent` does NOT mark `eventId` applied if `replaceAgentMessages` throws!
      const r31P24Orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
      try {
        await r31P24Orch.ensureGeneralWorkspace(generalWs);
        const r31P24Agent = await r31P24Orch.createAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'Replace Throw Test',
          engineType: 'native',
          modelId: 'gpt-4.1'
        });
        const r31P24State = new CloudStateStore(join(r31P22Dir, 'p24-state.json'), 'https://cloud.example.test', () => 1_365_500);
        const r31P24Key = await deriveE2eeKey('r31-p24-pass');
        r31P24Orch.store.replaceAgentMessages = () => { throw new Error('SQLITE_BUSY_SIMULATED'); };
        await expect(
          applyIncomingConversationEvent(
            { orchestrator: r31P24Orch, stateStore: r31P24State },
            {
              seq: 1,
              eventId: 'evt-p24-throw',
              conversationId: r31P24Agent.agentId,
              eventType: 'message.user',
              calibratedTsMs: 1_365_500,
              deviceId: 'dev-remote',
              envelope: encryptE2eeEnvelope({
                payload: { messageId: 'evt-p24-throw', conversationId: r31P24Agent.agentId, role: 'user', text: 'retry me', calibratedTsMs: 1_365_500 },
                key: r31P24Key.key,
                kdfSaltBase64: r31P24Key.kdfSaltBase64,
                keyFingerprint: r31P24Key.keyFingerprint,
                revision: 1,
                deviceId: 'dev-remote',
                now: 1_365_500
              })
            },
            { messageId: 'evt-p24-throw', conversationId: r31P24Agent.agentId, role: 'user', text: 'retry me', calibratedTsMs: 1_365_500 }
          )
        ).rejects.toThrow(/SQLITE_BUSY_SIMULATED/);
        expect(r31P24State.hasAppliedEventId('evt-p24-throw')).toBe(false);
      } finally {
        r31P24Orch.close();
      }
    } finally {
      orch.close();
    }
  });
});
