import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { utf8ByteLength, MAX_STATE_CARD_UTF8_BYTES } from '@fugue/client-core';
import { repairOrphanToolCalls } from '@fugue/core';
import {
  createEventEnvelope,
  type EventEnvelope,
  type InferenceRequest,
  type ModelProfile,
  type ModelProviderAdapter,
  type ProviderStreamChunk
} from '@fugue/protocol';
import { LocalDaemonGateway } from './gateway.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import { AgentSessionHost, type SessionBridge } from './session-host.js';
import { OrchestratorStore } from './store.js';

const DIRECT_MODEL: ModelProfile = {
  id: 'direct-test-model',
  displayName: 'Direct Test Model',
  provider: 'openai-compat',
  dialect: 'openai-standard',
  maxContextWindow: 128_000,
  effectiveContextLimit: 100_000,
  maxOutputTokens: 4_096,
  capabilities: {
    tools: true,
    thinking: false,
    vision: false,
    promptCaching: false
  }
};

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

describe('Phase U1A — Unified Cross-Agent Memory, Structured ACP Transcripts & Engine Handles', () => {
  it('migrates legacy SQLite safely, persists origin_engine_type, and manages session_engine_handles lifecycle + cascade', async () => {
    const tmpDir = await makeTempDir('fugue-u1a-migrate-');
    const dbPath = path.join(tmpDir, 'legacy.sqlite');
    try {
      // 1. Seed a legacy pre-U1A SQLite DB missing `origin_engine_type` & `session_engine_handles`
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE projects (
          project_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          workspace_root TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          last_event_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE agents (
          agent_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          display_name TEXT NOT NULL,
          engine_type TEXT NOT NULL,
          model_id TEXT NOT NULL,
          isolation_mode TEXT NOT NULL DEFAULT 'shared_tree',
          worktree_path TEXT,
          worktree_branch TEXT,
          lifecycle_state TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE session_messages (
          agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          seq_order INTEGER NOT NULL,
          message_id TEXT NOT NULL,
          run_id TEXT,
          model_id TEXT,
          origin_provider TEXT,
          role TEXT NOT NULL,
          turn_index INTEGER NOT NULL,
          blocks_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (agent_id, seq_order)
        );
        INSERT INTO projects VALUES ('p1', 'Demo', '/tmp/demo', 1000, 0);
        INSERT INTO agents VALUES ('a1', 'p1', 'Lead', 'acp:dsh', 'deepseek-chat', 'shared_tree', NULL, NULL, 'WAITING', 1000);
      `);
      legacy.close();

      // 2. Open with OrchestratorStore -> safe idempotent migration
      const store = new OrchestratorStore(dbPath);
      try {
        expect(store.listTableNames()).toContain('session_engine_handles');

        store.appendOrUpdateAgentMessages({
          projectId: 'p1',
          agentId: 'a1',
          startIndex: 0,
          runId: 'run_1',
          modelId: 'deepseek-chat',
          messages: [
            {
              id: 'run_1_msg_user_1',
              role: 'user',
              turnIndex: 1,
              blocks: [{ type: 'text', text: 'Inspect store' }],
              createdAt: 1001
            },
            {
              id: 'run_1_msg_assistant_1',
              role: 'assistant',
              turnIndex: 1,
              originEngineType: 'acp:dsh',
              originModelId: 'deepseek-chat',
              blocks: [{ type: 'text', text: 'Store inspected.' }],
              createdAt: 1002
            }
          ]
        });

        const stored = store.listAgentMessages('a1');
        expect(stored[1]?.originEngineType).toBe('acp:dsh');
        const queried = store.queryAgentMessages('a1', { startTurn: 1, endTurn: 1 });
        expect(queried[1]?.originEngineType).toBe('acp:dsh');

        // 3. session_engine_handles CRUD, monotonic cloud seq, selective turn invalidation, cascade delete
        const handleDsh = store.upsertEngineHandle({
          agentId: 'a1',
          engineType: 'acp:dsh',
          transportKind: 'acp',
          acpSessionId: 'dsh_sess_42',
          cwd: '/tmp/demo',
          lastSyncedTurn: 5,
          currentModelId: 'deepseek-reasoner',
          currentModeId: 'code',
          configOptions: [
            {
              id: 'thought_level',
              name: 'Thinking',
              currentValue: 'high',
              options: [{ value: 'high', name: 'High' }]
            }
          ],
          capabilities: { loadSession: true, mcpCapabilities: { http: true } },
          updatedAt: 2000
        });
        expect(handleDsh.acpSessionId).toBe('dsh_sess_42');
        expect(handleDsh.lastSyncedTurn).toBe(5);
        expect(handleDsh.capabilities?.loadSession).toBe(true);

        store.upsertEngineHandle({
          agentId: 'a1',
          engineType: 'acp:claude-code',
          transportKind: 'acp',
          acpSessionId: 'cc_sess_9',
          cwd: '/tmp/demo',
          lastSyncedTurn: 2,
          updatedAt: 1500
        });

        expect(store.listAgentEngineHandles('a1')).toHaveLength(2);
        expect(store.markEngineHandleCloudSeqInjected('a1', 'acp:dsh', 120)).toBe(true);
        expect(store.markEngineHandleCloudSeqInjected('a1', 'acp:dsh', 80)).toBe(true);
        expect(store.getEngineHandle('a1', 'acp:dsh')?.lastInjectedCloudSeq).toBe(120);

        // History returns both originEngineType and active acpHandleState (warm defaults to false without live pool overlay)
        const history = store.getAgentHistory('p1', 'a1');
        expect(history.messages[1]?.originEngineType).toBe('acp:dsh');
        expect(history.acpHandleState?.warm).toBe(false);
        expect(
          store.getAgentHistory('p1', 'a1', { liveAcpHandle: { warm: true } }).acpHandleState?.warm
        ).toBe(true);
        expect(history.acpHandleState?.acpSessionId).toBe('dsh_sess_42');
        expect(history.acpHandleState?.configOptions?.[0]?.currentValue).toBe('high');

        // Rewind to turn 3 invalidates acp:dsh (turn 5 > 3) but preserves acp:claude-code (turn 2 <= 3)
        const invalidated = store.invalidateEngineHandlesAfterTurn('a1', 3);
        expect(invalidated).toBe(1);
        const afterInvalidationDsh = store.getEngineHandle('a1', 'acp:dsh');
        expect(afterInvalidationDsh?.acpSessionId).toBeUndefined();
        expect(afterInvalidationDsh?.lastSyncedTurn).toBe(0);
        expect(afterInvalidationDsh?.currentModelId).toBe('deepseek-reasoner');
        expect(afterInvalidationDsh?.configOptions?.[0]?.currentValue).toBe('high');
        expect(store.getEngineHandle('a1', 'acp:claude-code')?.acpSessionId).toBe('cc_sess_9');

        // Deleting agent cascades and removes all session_engine_handles
        expect(store.deleteAgent('a1')).toBe(true);
        expect(store.listAgentEngineHandles('a1')).toHaveLength(0);
      } finally {
        store.close();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs zero-API-key ACP turns with Deterministic Tier-0/1 StateCard updates and zero-LLM session.compact', async () => {
    const tmpDir = await makeTempDir('fugue-u1a-zero-llm-');
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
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
      yield next({
        type: 'plan.updated',
        plan: {
          agentId: params.agentId,
          title: 'Phase U1A',
          steps: [
            { id: 's1', title: 'Update ACP schema', status: 'completed' },
            { id: 's2', title: 'Add StateCard tests', status: 'in_progress' },
            { id: 's3', title: 'Run blind audit', status: 'pending' }
          ],
          updatedAt: Date.now()
        }
      });
      yield next({
        type: 'tool.started',
        callId: 'c_fail',
        toolName: 'run_shell',
        args: { command: 'pnpm test' }
      });
      yield next({
        type: 'tool.finished',
        callId: 'c_fail',
        toolName: 'run_shell',
        ok: false,
        outputPreview: 'AssertionError: expected 2 to be 3',
        durationMs: 20
      });
      yield next({
        type: 'tool.started',
        callId: 'c_edit',
        toolName: 'edit_file',
        args: { path: path.join(params.workspaceRoot, 'src', 'app.ts') }
      });
      yield next({
        type: 'tool.finished',
        callId: 'c_edit',
        toolName: 'edit_file',
        ok: true,
        outputPreview: 'Applied patch cleanly',
        filePath: path.join(params.workspaceRoot, 'src', 'app.ts'),
        diffPreview: '--- src/app.ts\n+++ src/app.ts\n-const v = 2;\n+const v = 3;\n+export { v };',
        durationMs: 12
      });
      yield next({
        type: 'tool.started',
        callId: 'c_pass',
        toolName: 'run_shell',
        args: { command: 'pnpm test' }
      });
      yield next({
        type: 'tool.finished',
        callId: 'c_pass',
        toolName: 'run_shell',
        ok: true,
        outputPreview: 'All tests passed',
        durationMs: 15
      });
      yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Fixed app.ts and tests pass.' });
      yield next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 40 }
      });
    });

    // Notice: provider is intentionally OMITTED (zero API keys configured!)
    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'acp:dsh': dshBridge },
      enableBridgeFallbackToNative: false
    });

    try {
      const project = await orchestrator.registerProject('ZeroKey', tmpDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'DSH Worker',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });

      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Fix the failing assertion in src/app.ts'
      });

      const goalAnchor = await host.anchors.loadGoalAnchor(project.projectId, agent.agentId);
      expect(goalAnchor?.initialObjectiveVerbatim).toContain('Fix the failing assertion');

      const card = await host.anchors.loadStateCard?.(project.projectId, agent.agentId);
      expect(card).toBeDefined();
      expect(card!.compactionGeneration).toBe(0);
      expect(card!.coveredThroughTurn).toBe(1);
      expect(card!.slot3_modifiedFilesLedger.some((f) => f.path === 'src/app.ts')).toBe(true);
      expect(
        card!.slot3_modifiedFilesLedger.find((f) => f.path === 'src/app.ts')?.changeSummary
      ).toContain('+2/-1 lines');
      expect(card!.slot7_pendingNextSteps).toEqual([
        '[in_progress] Add StateCard tests',
        'Run blind audit'
      ]);
      expect(card!.slot4_ruledOutHypothesesAndFixes[0]?.rootCauseOrResolution).toContain(
        'Resolved on turn 1'
      );
      expect(utf8ByteLength(JSON.stringify(card))).toBeLessThanOrEqual(MAX_STATE_CARD_UTF8_BYTES);

      // Zero-LLM session.compact succeeds cleanly with provider === undefined
      const compactRes = await host.compactSession({
        projectId: project.projectId,
        agentId: agent.agentId,
        focus: 'Preserve src/app.ts fix'
      });
      expect(compactRes.ok).toBe(true);
      expect(compactRes.compacted).toBe(true);
      expect(compactRes.detail).toContain('zero LLM tokens');

      const compactedCard = await host.anchors.loadStateCard?.(project.projectId, agent.agentId);
      expect(compactedCard?.compactionGeneration).toBe(1);
      expect(compactedCard?.slot6_currentActiveFocus).toContain('Preserve src/app.ts fix');
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists structured ACP tool calls, archives > 4 KiB outputs to ArtifactCache, and uses O(1) incremental writes', async () => {
    const tmpDir = await makeTempDir('fugue-u1a-archive-');
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const hugeOutput = `START_MARKER\n${'L'.repeat(6_000)}\nEND_MARKER`;
    let turnCounter = 0;

    const acpBridge = makeFakeBridge('acp:claude-code', async function* (params) {
      turnCounter += 1;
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
      if (turnCounter === 1) {
        yield next({
          type: 'tool.started',
          callId: 'c_big',
          toolName: 'read_file',
          args: { path: 'logs/output.log' }
        });
        yield next({
          type: 'tool.finished',
          callId: 'c_big',
          toolName: 'read_file',
          ok: true,
          outputPreview: hugeOutput,
          durationMs: 30
        });
        yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Read large log.' });
      } else {
        yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Follow-up done.' });
      }
      yield next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
      });
    });

    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'acp:claude-code': acpBridge },
      enableBridgeFallbackToNative: false
    });

    try {
      const project = await orchestrator.registerProject('ArchiveDemo', tmpDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Claude ACP',
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4'
      });

      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Inspect big log'
      });

      const msgsAfterTurn1 = store.listAgentMessages(agent.agentId);
      // Turn 1: user, assistant[tool_call], tool[tool_result(clue)], assistant[text]
      expect(msgsAfterTurn1).toHaveLength(4);
      expect(msgsAfterTurn1[1]?.originEngineType).toBe('acp:claude-code');
      expect(msgsAfterTurn1[1]?.blocks.some((b) => b.type === 'tool_call' && b.callId === 'c_big')).toBe(
        true
      );
      const toolResultBlock = msgsAfterTurn1[2]?.blocks.find((b) => b.type === 'tool_result');
      expect(toolResultBlock?.type).toBe('tool_result');
      if (toolResultBlock?.type === 'tool_result') {
        expect(toolResultBlock.content).toContain('[Tool Clue |');
        expect(toolResultBlock.content).toContain('artifact=');
        expect(toolResultBlock.archivedArtifactPath).toBeTruthy();
        const archivedDiskContent = await fs.readFile(toolResultBlock.archivedArtifactPath!, 'utf8');
        expect(archivedDiskContent).toBe(hugeOutput);
      }

      // Turn 2: verify O(1) incremental upsert only writes Turn 2 rows (NOT rewriting Turn 1's 4 rows!)
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Quick follow-up'
      });
      // Pre-persisted user slot was already written in preflight; finalize writes ONLY the new assistant slot (1 row)!
      expect(store.lastMessageWriteCount).toBeLessThanOrEqual(2);
      expect(store.listAgentMessages(agent.agentId)).toHaveLength(6);
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('synthesizes closing tool_result on mid-tool ACP failure so switching to Direct API never triggers HTTP 400', async () => {
    const tmpDir = await makeTempDir('fugue-u1a-orphan-');
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });

    const crashingAcpBridge = makeFakeBridge('acp:claude-code', async function* (params) {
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
      yield next({
        type: 'tool.started',
        callId: 'call_orphan_acp',
        toolName: 'run_shell',
        args: { command: 'sleep 99' }
      });
      // Simulate sudden mid-tool failure without ever emitting tool.finished!
      yield next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { inputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 },
        error: 'ACP child process crashed mid-tool'
      });
    });

    // Strict Direct API provider that simulates Anthropic/OpenAI HTTP 400 on any unpaired tool_call
    const seenRequests: InferenceRequest[] = [];
    const strictDirectProvider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        seenRequests.push(request);
        for (let i = 0; i < request.messages.length; i += 1) {
          const msg = request.messages[i]!;
          if (msg.role === 'assistant') {
            const callIds = msg.blocks
              .filter((b) => b.type === 'tool_call')
              .map((b) => b.callId);
            if (callIds.length > 0) {
              const nextMsg = request.messages[i + 1];
              if (!nextMsg || nextMsg.role !== 'tool') {
                throw new Error('HTTP 400: assistant tool_call not followed by tool_result');
              }
              const resultIds = new Set(
                nextMsg.blocks.filter((b) => b.type === 'tool_result').map((b) => b.callId)
              );
              for (const cid of callIds) {
                if (!resultIds.has(cid)) {
                  throw new Error(`HTTP 400: missing tool_result for callId ${cid}`);
                }
              }
            }
          }
        }
        yield { type: 'text_delta', delta: 'Direct API recovered seamlessly.' };
        yield {
          type: 'usage',
          usage: { inputTokens: 60, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 15 }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'acp:claude-code': crashingAcpBridge },
      provider: strictDirectProvider,
      modelRegistry: new Map([[DIRECT_MODEL.id, DIRECT_MODEL]]),
      enableBridgeFallbackToNative: false
    });

    try {
      const project = await orchestrator.registerProject('OrphanGuard', tmpDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Hybrid Agent',
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4'
      });

      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Run long build'
      });

      const persistedAfterCrash = store.listAgentMessages(agent.agentId);
      expect(repairOrphanToolCalls(persistedAfterCrash).repairedCount).toBe(0);
      const toolMsg = persistedAfterCrash.find((m) => m.role === 'tool');
      expect(toolMsg).toBeDefined();
      const synthResult = toolMsg?.blocks.find((b) => b.type === 'tool_result');
      expect(synthResult?.type).toBe('tool_result');
      if (synthResult?.type === 'tool_result') {
        expect(synthResult.callId).toBe('call_orphan_acp');
        expect(synthResult.isError).toBe(true);
        expect(synthResult.content).toContain('interrupted');
      }

      // Switch SAME agent to Direct API ('native') and continue
      orchestrator.updateAgentConfig({
        agentId: agent.agentId,
        engineType: 'native',
        modelId: DIRECT_MODEL.id
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Continue with Direct API'
      });

      expect(seenRequests).toHaveLength(1);
      const finalMsgs = store.listAgentMessages(agent.agentId);
      const lastAssistant = [...finalMsgs].reverse().find((m) => m.role === 'assistant');
      expect(lastAssistant?.originEngineType).toBe('native');
      expect(
        lastAssistant?.blocks.some(
          (b) => b.type === 'text' && b.text.includes('Direct API recovered seamlessly.')
        )
      ).toBe(true);

      // Verify rewind invalidates engine handles cleanly
      store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:claude-code',
        acpSessionId: 'stale_sess_1',
        cwd: tmpDir,
        lastSyncedTurn: 2
      });
      const firstUserId = finalMsgs.find((m) => m.role === 'user')!.id;
      await host.rewindToMessage({ agentId: agent.agentId, messageId: firstUserId });
      const handleAfterRewind = store.getEngineHandle(agent.agentId, 'acp:claude-code');
      expect(handleAfterRewind?.acpSessionId).toBeUndefined();
      expect(handleAfterRewind?.lastSyncedTurn).toBe(0);
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists autoProbeLocalAcpOnBoot, shareCrossEngineMemory, and agent.updateConfig acpConfigOptions via RPC', async () => {
    const tmpDir = await makeTempDir('fugue-u1a-rpc-');
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const runtimeSettings = new RuntimeSettingsStore({ dataDir: tmpDir });
    const gateway = new LocalDaemonGateway(orchestrator, {
      runtimeSettings
    });

    try {
      const project = await orchestrator.registerProject('RpcTest', tmpDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'DSH Agent',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });

      const updatedPrefs = (await gateway.invokeRpcMethod('preferences.update', {
        autoProbeLocalAcpOnBoot: true,
        shareCrossEngineMemory: false
      })) as { preferences: { autoProbeLocalAcpOnBoot?: boolean; shareCrossEngineMemory?: boolean } };
      expect(updatedPrefs.preferences.autoProbeLocalAcpOnBoot).toBe(true);
      expect(updatedPrefs.preferences.shareCrossEngineMemory).toBe(false);

      const reloaded = new RuntimeSettingsStore({ dataDir: tmpDir });
      expect(reloaded.getGeneralPreferences().autoProbeLocalAcpOnBoot).toBe(true);
      expect(reloaded.getGeneralPreferences().shareCrossEngineMemory).toBe(false);

      await gateway.invokeRpcMethod('agent.updateConfig', {
        agentId: agent.agentId,
        acpConfigOptions: { thought_level: 'high', mode: 'plan' }
      });

      const handle = store.getEngineHandle(agent.agentId, 'acp:dsh');
      expect(handle?.configOptions).toEqual([
        {
          id: 'thought_level',
          name: 'thought_level',
          currentValue: 'high',
          options: [{ value: 'high', name: 'high' }]
        },
        {
          id: 'mode',
          name: 'mode',
          currentValue: 'plan',
          options: [{ value: 'plan', name: 'plan' }]
        }
      ]);
    } finally {
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
