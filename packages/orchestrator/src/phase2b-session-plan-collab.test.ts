import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BridgeDispatchParams } from '@fugue/bridges';
import { normalizeDirectoryScopeRule } from '@fugue/core';
import type {
  EventEnvelope,
  ExecutionPermissionPolicy,
  InferenceRequest,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  ToolResultContentBlock
} from '@fugue/protocol';
import { createCoreToolSet } from '@fugue/tools';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { AgentSessionHost, type SessionBridge } from './session-host.js';
import { OrchestratorStore } from './store.js';

const tempDirs: string[] = [];
const closeCallbacks: Array<() => void> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const TEST_MODEL: ModelProfile = {
  id: 'claude-sonnet-4-test',
  displayName: 'Claude Sonnet Test',
  provider: 'anthropic',
  dialect: 'anthropic-messages',
  maxContextWindow: 200_000,
  effectiveContextLimit: 160_000,
  maxOutputTokens: 8_192,
  capabilities: {
    tools: true,
    thinking: true,
    vision: false,
    promptCaching: true
  },
  trustDomain: 'private_local'
};

const STRICT_ASK_POLICY: ExecutionPermissionPolicy = {
  mode: 'ask',
  workspaceWritePolicy: 'ask',
  allowSafeReadOnlyShell: true,
  allowedCommandPrefixes: [],
  deniedCommandPatterns: []
};

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  while (closeCallbacks.length > 0) {
    const fn = closeCallbacks.pop();
    try {
      fn?.();
    } catch {
      // ignore teardown errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
});

describe('Phase 2B Upgrade 2: Plan -> Build Execution Mode & Persistent Directory Grants', () => {
  it('intercepts edit_file and write_file in Plan mode with [PLAN_MODE_READ_ONLY] without prompting approval, and permits edits in Build mode', async () => {
    const workspaceRoot = await makeTempDir('fugue-p2b-plan-ws-');
    const dbDir = await makeTempDir('fugue-p2b-plan-db-');
    const dbPath = join(dbDir, 'orchestrator.db');

    await mkdir(join(workspaceRoot, 'src'), { recursive: true });
    const targetFile = join(workspaceRoot, 'src', 'demo.ts');
    const newFile = join(workspaceRoot, 'src', 'created.ts');
    await writeFile(targetFile, 'export const count = 1;\n', 'utf8');

    const store = new OrchestratorStore({ dbPath });
    const orch = new LocalWorkspaceOrchestrator({ store });
    closeCallbacks.push(() => {
      orch.close();
      store.close();
    });

    const project = await orch.registerProject('PlanBuildDemo', workspaceRoot);
    const agent = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'PlannerBuilder',
      modelId: TEST_MODEL.id,
      permissionMode: 'ask'
    });

    let callRound = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        callRound += 1;
        if (callRound === 1) {
          // Plan mode turn 1: model attempts mutating edit_file + write_file
          yield { type: 'tool_call_start', index: 0, callId: 'call_plan_edit', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'src/demo.ts',
              target: 'export const count = 1;',
              replacement: 'export const count = 999;'
            })
          };
          yield { type: 'tool_call_start', index: 1, callId: 'call_plan_write', toolName: 'write_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 1,
            argsDelta: JSON.stringify({
              path: 'src/created.ts',
              content: 'export const hacked = true;\n'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        if (callRound === 2) {
          yield { type: 'text_delta', delta: 'Plan mode blocked writes; awaiting switch to Build.' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        if (callRound === 3) {
          // Build mode turn 2: model edits src/demo.ts cleanly
          yield { type: 'tool_call_start', index: 0, callId: 'call_build_edit', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'src/demo.ts',
              target: 'export const count = 1;',
              replacement: 'export const count = 2;'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Applied edit in Build mode.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL },
      provider,
      baseTools: () => createCoreToolSet(),
      getPermissionPolicy: () => STRICT_ASK_POLICY
    });
    closeCallbacks.push(() => host.close());

    const planApprovalEvents: EventEnvelope[] = [];
    const unsubPlan = orch.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        planApprovalEvents.push(env);
      }
    });

    // 1. Plan mode via sendPrompt
    const planSend = await host.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Plan updates to src/demo.ts without modifying files.',
      executionMode: 'plan'
    });
    const planSummary = await host.waitForRun(planSend.runId);
    unsubPlan();

    expect(planSummary).toBeDefined();
    expect(planApprovalEvents).toHaveLength(0);
    expect(await readFile(targetFile, 'utf8')).toBe('export const count = 1;\n');
    expect(await fileExists(newFile)).toBe(false);

    const planToolResults = (planSummary?.messages ?? [])
      .filter((m) => m.role === 'tool')
      .flatMap((m) =>
        m.blocks.filter((b): b is ToolResultContentBlock => b.type === 'tool_result')
      );
    const editBlocked = planToolResults.find((b) => b.callId === 'call_plan_edit');
    const writeBlocked = planToolResults.find((b) => b.callId === 'call_plan_write');
    expect(editBlocked?.isError).toBe(true);
    expect(editBlocked?.content).toContain('[PLAN_MODE_READ_ONLY]');
    expect(writeBlocked?.isError).toBe(true);
    expect(writeBlocked?.content).toContain('[PLAN_MODE_READ_ONLY]');

    // 2. Build mode via sendPrompt
    const buildSend = await host.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Now apply the edit in Build mode.',
      executionMode: 'build',
      permissionMode: 'full_auto'
    });
    const buildSummary = await host.waitForRun(buildSend.runId);

    expect(buildSummary?.finalLifecycleState).toBe('WAITING');
    expect(await readFile(targetFile, 'utf8')).toBe('export const count = 2;\n');
  });

  it('persists allowDirectoryScope across simulated daemon restarts and enforces strict directory boundaries', async () => {
    const workspaceRoot = await makeTempDir('fugue-p2b-dirgrant-ws-');
    const dbDir = await makeTempDir('fugue-p2b-dirgrant-db-');
    const dbPath = join(dbDir, 'orchestrator.db');

    const grantedDir = join(workspaceRoot, 'packages', 'app');
    const siblingSecretDir = join(workspaceRoot, 'packages', 'app-secret');
    await mkdir(grantedDir, { recursive: true });
    await mkdir(siblingSecretDir, { recursive: true });

    const fileA = join(grantedDir, 'a.ts');
    const fileB = join(grantedDir, 'b.ts');
    const fileSecret = join(siblingSecretDir, 'secret.ts');
    const fileOutside = join(workspaceRoot, 'outside.ts');

    await writeFile(fileA, 'export const a = 1;\n', 'utf8');
    await writeFile(fileB, 'export const b = 1;\n', 'utf8');
    await writeFile(fileSecret, 'export const secret = 1;\n', 'utf8');
    await writeFile(fileOutside, 'export const outside = 1;\n', 'utf8');

    // ---------------- Phase 1: Initial daemon instance grants packages/app ----------------
    const store1 = new OrchestratorStore({ dbPath });
    const orch1 = new LocalWorkspaceOrchestrator({ store: store1 });
    const project = await orch1.registerProject('DirGrantDemo', workspaceRoot);
    const agent = await orch1.createAgent({
      projectId: project.projectId,
      displayName: 'ScopedEditor',
      modelId: TEST_MODEL.id,
      permissionMode: 'ask'
    });

    let phase1Turn = 0;
    const provider1: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        phase1Turn += 1;
        if (phase1Turn === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'call_a', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'packages/app/a.ts',
              target: 'export const a = 1;',
              replacement: 'export const a = 2;'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Edited a.ts.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const host1 = new AgentSessionHost({
      orchestrator: orch1,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL },
      provider: provider1,
      baseTools: () => createCoreToolSet(),
      getPermissionPolicy: () => STRICT_ASK_POLICY
    });

    const phase1Approvals: string[] = [];
    const unsub1 = orch1.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        phase1Approvals.push(String(env.payload.args['path'] ?? ''));
        void host1.approveTool({
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          callId: env.payload.callId,
          approved: true,
          allowDirectoryScope: 'packages/app'
        });
      }
    });

    const run1 = await host1.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Update packages/app/a.ts',
      executionMode: 'build'
    });
    await host1.waitForRun(run1.runId);
    unsub1();

    expect(phase1Approvals).toEqual(['packages/app/a.ts']);
    expect(await readFile(fileA, 'utf8')).toBe('export const a = 2;\n');

    const persistedRules = store1.getAgentSessionAllowRules(agent.agentId);
    const expectedDirRule = normalizeDirectoryScopeRule('packages/app', project.workspaceRoot);
    expect(expectedDirRule).toBeDefined();
    expect(persistedRules).toContain(expectedDirRule);

    // Tear down first daemon completely to simulate full process restart
    host1.close();
    orch1.close();
    store1.close();

    // ---------------- Phase 2: Brand-new daemon instances on SAME SQLite DB ----------------
    const store2 = new OrchestratorStore({ dbPath });
    const orch2 = new LocalWorkspaceOrchestrator({ store: store2 });
    closeCallbacks.push(() => {
      orch2.close();
      store2.close();
    });

    const plannedEdits: Array<{ callId: string; path: string; target: string; replacement: string }> =
      [
        {
          callId: 'call_b',
          path: 'packages/app/b.ts',
          target: 'export const b = 1;',
          replacement: 'export const b = 2;'
        },
        {
          callId: 'call_secret',
          path: 'packages/app-secret/secret.ts',
          target: 'export const secret = 1;',
          replacement: 'export const secret = 2;'
        },
        {
          callId: 'call_outside',
          path: 'outside.ts',
          target: 'export const outside = 1;',
          replacement: 'export const outside = 2;'
        }
      ];

    let editIdx = 0;
    let emitToolNext = true;
    const provider2: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        if (emitToolNext && editIdx < plannedEdits.length) {
          const next = plannedEdits[editIdx]!;
          editIdx += 1;
          emitToolNext = false;
          yield { type: 'tool_call_start', index: 0, callId: next.callId, toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: next.path,
              target: next.target,
              replacement: next.replacement
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        emitToolNext = true;
        yield { type: 'text_delta', delta: 'Turn completed.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const host2 = new AgentSessionHost({
      orchestrator: orch2,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL },
      provider: provider2,
      baseTools: () => createCoreToolSet(),
      getPermissionPolicy: () => STRICT_ASK_POLICY
    });
    closeCallbacks.push(() => host2.close());

    const phase2ApprovalPaths: string[] = [];
    const unsub2 = orch2.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        phase2ApprovalPaths.push(String(env.payload.args['path'] ?? ''));
        void host2.approveTool({
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          callId: env.payload.callId,
          approved: false,
          feedback: 'Denied outside granted directory scope.'
        });
      }
    });

    // 2a. Editing another file inside granted `packages/app` MUST auto-allow with ZERO prompts!
    const runB = await host2.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Edit packages/app/b.ts',
      executionMode: 'build'
    });
    await host2.waitForRun(runB.runId);
    expect(phase2ApprovalPaths).toEqual([]);
    expect(await readFile(fileB, 'utf8')).toBe('export const b = 2;\n');

    // 2b. Editing sibling prefix-collision dir `packages/app-secret/secret.ts` MUST still prompt!
    const runSecret = await host2.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Edit packages/app-secret/secret.ts',
      executionMode: 'build'
    });
    await host2.waitForRun(runSecret.runId);
    expect(phase2ApprovalPaths).toEqual(['packages/app-secret/secret.ts']);
    expect(await readFile(fileSecret, 'utf8')).toBe('export const secret = 1;\n');

    // 2c. Editing workspace-root file outside `packages/app` MUST still prompt!
    const runOutside = await host2.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Edit outside.ts',
      executionMode: 'build'
    });
    await host2.waitForRun(runOutside.runId);
    unsub2();

    expect(phase2ApprovalPaths).toEqual(['packages/app-secret/secret.ts', 'outside.ts']);
    expect(await readFile(fileOutside, 'utf8')).toBe('export const outside = 1;\n');
  });

  it('forwards read-only plan mode instructions cleanly to external bridges without mutating user history', async () => {
    const workspaceRoot = await makeTempDir('fugue-p2b-bridge-ws-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    closeCallbacks.push(() => orch.close());

    const project = await orch.registerProject('BridgePlanDemo', workspaceRoot);
    const agent = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'BridgeCodex',
      engineType: 'bridge:codex',
      modelId: 'codex-default'
    });

    const dispatchedParams: Array<BridgeDispatchParams & { executionMode?: string }> = [];
    const mockBridge: SessionBridge = {
      engineType: 'bridge:codex',
      capabilities: {
        supportsInteractiveApproval: false,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: false,
        supportsTokenUsage: false
      },
      async isAvailable() {
        return true;
      },
      async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
        dispatchedParams.push(params as BridgeDispatchParams & { executionMode?: string });
        const now = Date.now();
        yield {
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: (params.initialSeq ?? 0) + 1,
          timestamp: now,
          payload: { type: 'run.started', modelId: 'codex-default', workspaceRoot: params.workspaceRoot }
        };
        yield {
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: (params.initialSeq ?? 0) + 2,
          timestamp: now + 1,
          payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Read-only bridge plan.' }
        };
        yield {
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: (params.initialSeq ?? 0) + 3,
          timestamp: now + 2,
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
          }
        };
      }
    };

    const host = new AgentSessionHost({
      orchestrator: orch,
      bridges: { 'bridge:codex': mockBridge },
      enableBridgeFallbackToNative: false
    });
    closeCallbacks.push(() => host.close());

    const summary = await host.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Propose a safe migration plan.',
      executionMode: 'plan'
    });

    expect(dispatchedParams).toHaveLength(1);
    expect(dispatchedParams[0]?.executionMode).toBe('plan');
    expect(dispatchedParams[0]?.prompt).toContain('[Execution Mode: PLAN (Read-Only)]');
    expect(dispatchedParams[0]?.prompt).toContain('Propose a safe migration plan.');

    // Canonical user history retains the clean user prompt without internal prefix
    const userMsg = summary.messages.find((m) => m.role === 'user');
    const userText = userMsg?.blocks.find((b) => b.type === 'text');
    expect(userText?.type === 'text' ? userText.text : '').toBe('Propose a safe migration plan.');
  });
});

describe('Phase 2B Upgrade 3: Static vs Dynamic Collab Cache Isolation', () => {
  it('keeps cacheable Segments 1-3 and cacheBreakpoints byte-identical across task/board mutations while updating Segment 4', async () => {
    const workspaceRoot = await makeTempDir('fugue-p2b-collab-ws-');
    const dbDir = await makeTempDir('fugue-p2b-collab-db-');
    const dbPath = join(dbDir, 'collab.db');

    const store = new OrchestratorStore({ dbPath });
    const orch = new LocalWorkspaceOrchestrator({ store });
    closeCallbacks.push(() => {
      orch.close();
      store.close();
    });

    const project = await orch.registerProject('CacheIsolationProj', workspaceRoot);
    const lead = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Team Lead',
      modelId: TEST_MODEL.id
    });
    const worker = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Core Worker',
      modelId: TEST_MODEL.id
    });
    const solo = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Solo Chat',
      modelId: TEST_MODEL.id
    });

    const group = await orch.formOrUpdateCollabGroup({
      projectId: project.projectId,
      name: 'Phase 2B Refactor Squad',
      sharedGoal: 'Decompose orchestrator with zero prompt cache invalidation',
      leadAgentId: lead.agentId,
      members: [
        {
          agentId: lead.agentId,
          memberAlias: 'lead',
          roleDirective: 'Coordinate contracts and review diffs',
          focusScope: 'docs/**'
        },
        {
          agentId: worker.agentId,
          memberAlias: 'worker',
          roleDirective: 'Implement modular session and orchestrator layers',
          focusScope: 'packages/orchestrator/src/**'
        }
      ]
    });

    // Solo agent MUST receive strictly zero noise across all snapshot APIs
    expect(await orch.buildStaticCollabTopologyForAgent(solo.agentId)).toBeUndefined();
    expect(await orch.buildDynamicCollabSnapshotForAgent(solo.agentId)).toBeUndefined();
    expect(await orch.buildGroupSnapshotForAgent(solo.agentId)).toBeUndefined();
    expect(await orch.buildSplitCollabContextForAgent(solo.agentId)).toEqual({});

    // Grouped agent static topology contains charter/roles only (never task/board state)
    const task1 = await orch.createTask({
      groupId: group.groupId,
      title: 'Split orchestrator module',
      briefContext: 'Decompose orchestrator.ts cleanly',
      acceptanceCriteria: 'All files <= 450L',
      assigneeAgentId: worker.agentId
    });

    const staticBefore = await orch.buildStaticCollabTopologyForAgent(worker.agentId);
    const dynamicBefore = await orch.buildDynamicCollabSnapshotForAgent(worker.agentId);
    expect(staticBefore).toContain('Phase 2B Refactor Squad');
    expect(staticBefore).toContain('@worker');
    expect(staticBefore).toContain('Implement modular session and orchestrator layers');
    expect(staticBefore).not.toContain('Split orchestrator module');
    expect(dynamicBefore).toContain('Split orchestrator module');
    expect(dynamicBefore).toContain('[ready]');

    const capturedRequests: InferenceRequest[] = [];
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
        capturedRequests.push(request);
        yield { type: 'text_delta', delta: `Acknowledged turn ${capturedRequests.length}.` };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL },
      provider,
      autoStartOnWakeup: false
    });
    closeCallbacks.push(() => host.close());

    // Turn 1
    const run1 = await host.runAgent({
      projectId: project.projectId,
      agentId: worker.agentId,
      prompt: 'Check my current assignments and confirm.'
    });

    // Mutate volatile runtime collaboration state ONLY (leave group member topology unchanged)
    await orch.updateTaskStatus({
      taskId: task1.taskId,
      status: 'completed',
      deliverableSummary: 'orchestrator split complete',
      actorAgentId: worker.agentId
    });
    await orch.createTask({
      groupId: group.groupId,
      title: 'Wire dual-track collab cache isolation',
      briefContext: 'Thread staticTopology and dynamicSnapshot separately',
      acceptanceCriteria: 'Cache breakpoints remain stable',
      assigneeAgentId: worker.agentId,
      dependsOn: [task1.taskId]
    });
    await orch.postBoardMessage({
      groupId: group.groupId,
      authorAgentId: lead.agentId,
      content: 'Task 1 verified! Please start the cache isolation follow-up now.'
    });

    // Static topology MUST remain 100% byte-identical after task & board mutations
    const staticAfter = await orch.buildStaticCollabTopologyForAgent(worker.agentId);
    expect(staticAfter).toBe(staticBefore);

    // Turn 2
    const run2 = await host.runAgent({
      projectId: project.projectId,
      agentId: worker.agentId,
      prompt: 'Report latest task status.'
    });

    expect(capturedRequests).toHaveLength(2);
    const req1Segments = capturedRequests[0]?.systemSegments ?? [];
    const req2Segments = capturedRequests[1]?.systemSegments ?? [];

    // 1. Cacheable Segments 1-3 MUST stay 100% byte-identical
    const cacheable1 = req1Segments.filter((s) => s.cacheable);
    const cacheable2 = req2Segments.filter((s) => s.cacheable);
    expect(cacheable1.length).toBeGreaterThanOrEqual(2);
    expect(cacheable2).toEqual(cacheable1);

    // 2. Segment 2 (tier0_anchors) holds static topology ONLY (no volatile tasks/board messages)
    const seg2Turn1 = req1Segments.find((s) => s.id === 'tier0_anchors');
    const seg2Turn2 = req2Segments.find((s) => s.id === 'tier0_anchors');
    expect(seg2Turn1?.cacheable).toBe(true);
    expect(seg2Turn1?.content).toContain('## Collaboration Topology (Tier-0)');
    expect(seg2Turn1?.content).toContain('Phase 2B Refactor Squad');
    expect(seg2Turn1?.content).not.toContain('Wire dual-track collab cache isolation');
    expect(seg2Turn1?.content).not.toContain('Task 1 verified!');
    expect(seg2Turn2?.content).toBe(seg2Turn1?.content);

    // 3. Segment 4 (dynamic_tail) is non-cacheable and reflects fresh task & board updates
    const seg4Turn1 = req1Segments.find((s) => s.id === 'dynamic_tail');
    const seg4Turn2 = req2Segments.find((s) => s.id === 'dynamic_tail');
    expect(seg4Turn1?.cacheable).toBe(false);
    expect(seg4Turn2?.cacheable).toBe(false);
    expect(seg4Turn1?.content).toContain('[ready]');
    expect(seg4Turn1?.content).not.toContain('Wire dual-track collab cache isolation');
    expect(seg4Turn2?.content).toContain('[completed]');
    expect(seg4Turn2?.content).toContain('orchestrator split complete');
    expect(seg4Turn2?.content).toContain('Wire dual-track collab cache isolation');
    expect(seg4Turn2?.content).toContain('Task 1 verified!');

    // 4. `turn.llm_request` cacheBreakpoints MUST be 100% unchanged between Turn 1 and Turn 2
    const llmReq1 = run1.events.find((e) => e.payload.type === 'turn.llm_request');
    const llmReq2 = run2.events.find((e) => e.payload.type === 'turn.llm_request');
    expect(llmReq1?.payload.type).toBe('turn.llm_request');
    expect(llmReq2?.payload.type).toBe('turn.llm_request');
    if (llmReq1?.payload.type === 'turn.llm_request' && llmReq2?.payload.type === 'turn.llm_request') {
      expect(llmReq1.payload.cacheBreakpoints.length).toBeGreaterThanOrEqual(2);
      expect(llmReq2.payload.cacheBreakpoints).toEqual(llmReq1.payload.cacheBreakpoints);
    }
  });
});
