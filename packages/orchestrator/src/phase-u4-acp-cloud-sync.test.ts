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
  InferenceRequest,
  JsonRpcResponse,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  SessionGetHistoryRpcResult
} from '@fugue/protocol';
import { FileTier0AnchorStore } from '@fugue/trace';
import { applyIncomingLwwItem } from './cloud/delta-apply-items.js';
import { observeLocalStandaloneConversationEvent } from './cloud/delta-event-observer.js';
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './cloud/delta-local-diff.js';
import { decryptAndApplyDeltaBatch } from './cloud/delta-transport.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './cloud/e2ee-helpers.js';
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

      // P0-4: Zero echo re-push loop after remote section merge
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

      // P0-4: Older whole-card (T=11_000) arriving after newer focus section (T=12_000) merges other slots WITHOUT overwriting newer focus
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
          calibratedTsMs: 11_000,
          deviceId: 'dev-mac-a',
          envelope: dummyEnvelope
        },
        {
          conversationId: convA.agentId,
          card: {
            ...rawCard,
            slot2_architecturalConsensus: ['Updated consensus at T11'],
            slot6_currentActiveFocus: 'STALE_FOCUS_AT_T11'
          }
        }
      );
      const mergedCardB = await anchorsB.loadStateCard(GENERAL_WORKSPACE_PROJECT_ID, convA.agentId);
      expect(mergedCardB?.slot6_currentActiveFocus).toBe('Verifying mobile handoff banner');
      expect(mergedCardB?.slot2_architecturalConsensus).toEqual(['Updated consensus at T11']);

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
      // Valid whole-card at T=11_000 set goal=11_000; malformed goal patch at T=99_999 must NOT poison it!
      expect(cloudStateB.current.itemVersions[`conversation_state:card:${convA.agentId}:goal`]).toEqual({
        calibratedTsMs: 11_000,
        deviceId: 'dev-mac-a'
      });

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

      // P1-5: Empty plan local clear emits deleted: true tombstone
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
          displayName: 'Clearance & Order Audit',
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
});
