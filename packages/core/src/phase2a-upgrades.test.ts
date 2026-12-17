import { describe, expect, it } from 'vitest';
import type {
  CanonicalMessage,
  EventEnvelope,
  ExecutionPermissionPolicy,
  InferenceRequest,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  SandboxedTool,
  SessionGoalAnchor,
  Tier0AnchorStore,
  ToolExecutionResult,
  ToolResultContentBlock,
  TraceRecorder
} from '@fugue/protocol';
import {
  assembleContextSegments,
  computeSegmentCacheBreakpoints,
  DynamicTokenEstimator,
  evaluatePlanModeGuard,
  NativeRuntimeKernel,
  type ApprovalDecision,
  type ApprovalRequest
} from './index.js';

const testModel: ModelProfile = {
  id: 'phase2a-test-model',
  displayName: 'Phase 2A Test Model',
  provider: 'anthropic',
  dialect: 'anthropic-messages',
  maxContextWindow: 200_000,
  effectiveContextLimit: 200_000,
  maxOutputTokens: 16_384,
  capabilities: {
    tools: true,
    thinking: false,
    vision: false,
    promptCaching: true
  }
};

class InMemoryTrace implements TraceRecorder {
  readonly events: EventEnvelope[] = [];
  async appendEvent(envelope: EventEnvelope): Promise<void> {
    this.events.push(envelope);
  }
}

class InMemoryAnchors implements Tier0AnchorStore {
  readonly goals = new Map<string, SessionGoalAnchor>();

  async loadGoalAnchor(projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined> {
    return this.goals.get(`${projectId}:${sessionId}`);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    this.goals.set(`${projectId}:${anchor.sessionId}`, anchor);
  }
}

function makeMockTool(params: {
  name: string;
  readOnly: boolean;
  defaultPermission?: 'auto_allow' | 'ask_user' | 'deny';
  onExecute?: (args: Record<string, unknown>) => ToolExecutionResult;
}): SandboxedTool {
  return {
    definition: {
      name: params.name,
      description: `Mock ${params.name} tool`,
      inputSchema: { type: 'object' },
      defaultPermission: params.defaultPermission ?? (params.readOnly ? 'auto_allow' : 'ask_user'),
      readOnly: params.readOnly
    },
    async execute(args: Record<string, unknown>): Promise<ToolExecutionResult> {
      return params.onExecute ? params.onExecute(args) : { ok: true, output: `${params.name} ok` };
    }
  };
}

describe('Phase 2A Upgrade 1: Explicit Plan -> Build Execution Mode', () => {
  it('evaluatePlanModeGuard allows read-only tools, update_plan, ask_user_choice, and read-only shell while blocking mutations', () => {
    const readTool = makeMockTool({ name: 'read_file', readOnly: true });
    const searchTool = makeMockTool({ name: 'search_files', readOnly: true });
    const planTool = makeMockTool({ name: 'update_plan', readOnly: true });
    const choiceTool = makeMockTool({ name: 'ask_user_choice', readOnly: false });
    const editTool = makeMockTool({ name: 'edit_file', readOnly: false });
    const writeTool = makeMockTool({ name: 'write_file', readOnly: false });
    const shellTool = makeMockTool({ name: 'run_shell', readOnly: false });

    expect(
      evaluatePlanModeGuard({ executionMode: 'plan', tool: readTool, callArgs: { path: 'a.ts' } })
        .allowed
    ).toBe(true);
    expect(
      evaluatePlanModeGuard({
        executionMode: 'plan',
        tool: searchTool,
        callArgs: { pattern: 'foo' }
      }).allowed
    ).toBe(true);
    expect(
      evaluatePlanModeGuard({ executionMode: 'plan', tool: planTool, callArgs: { steps: [] } })
        .allowed
    ).toBe(true);
    expect(
      evaluatePlanModeGuard({
        executionMode: 'plan',
        tool: choiceTool,
        callArgs: { question: 'Pick A or B?' }
      }).allowed
    ).toBe(true);
    expect(
      evaluatePlanModeGuard({
        executionMode: 'plan',
        tool: shellTool,
        callArgs: { command: 'git status && git diff --stat' },
        workspaceRoot: '/workspace/demo'
      }).allowed
    ).toBe(true);

    const editBlock = evaluatePlanModeGuard({
      executionMode: 'plan',
      tool: editTool,
      callArgs: { path: 'src/index.ts', oldString: 'a', newString: 'b' }
    });
    expect(editBlock.allowed).toBe(false);
    expect(editBlock.reason).toContain('[PLAN_MODE_READ_ONLY]');

    const writeBlock = evaluatePlanModeGuard({
      executionMode: 'plan',
      tool: writeTool,
      callArgs: { path: 'src/new.ts', content: 'export const x = 1;' }
    });
    expect(writeBlock.allowed).toBe(false);
    expect(writeBlock.reason).toContain('[PLAN_MODE_READ_ONLY]');

    const mutatingShellBlock = evaluatePlanModeGuard({
      executionMode: 'plan',
      tool: shellTool,
      callArgs: { command: 'echo hello > out.txt' },
      workspaceRoot: '/workspace/demo'
    });
    expect(mutatingShellBlock.allowed).toBe(false);
    expect(mutatingShellBlock.reason).toContain('[PLAN_MODE_READ_ONLY]');

    const destructiveShellBlock = evaluatePlanModeGuard({
      executionMode: 'plan',
      tool: shellTool,
      callArgs: { command: 'rm -rf dist' },
      workspaceRoot: '/workspace/demo'
    });
    expect(destructiveShellBlock.allowed).toBe(false);
    expect(destructiveShellBlock.reason).toContain('[PLAN_MODE_READ_ONLY]');

    // Build mode allows mutations cleanly
    expect(
      evaluatePlanModeGuard({
        executionMode: 'build',
        tool: editTool,
        callArgs: { path: 'src/index.ts' }
      }).allowed
    ).toBe(true);
    expect(
      evaluatePlanModeGuard({
        executionMode: undefined,
        tool: writeTool,
        callArgs: { path: 'src/new.ts' }
      }).allowed
    ).toBe(true);
  });

  it('intercepts edit_file, write_file, and mutating run_shell BEFORE approval/execution in Plan mode while allowing read-only tools and update_plan', async () => {
    const executedTools: string[] = [];
    const approvalPrompts: ApprovalRequest[] = [];
    const capturedMessages: CanonicalMessage[][] = [];

    const tools: SandboxedTool[] = [
      makeMockTool({
        name: 'read_file',
        readOnly: true,
        onExecute: () => {
          executedTools.push('read_file');
          return { ok: true, output: 'file contents' };
        }
      }),
      makeMockTool({
        name: 'search_files',
        readOnly: true,
        onExecute: () => {
          executedTools.push('search_files');
          return { ok: true, output: 'match line 1' };
        }
      }),
      makeMockTool({
        name: 'update_plan',
        readOnly: true,
        onExecute: () => {
          executedTools.push('update_plan');
          return { ok: true, output: 'Plan updated' };
        }
      }),
      makeMockTool({
        name: 'ask_user_choice',
        readOnly: true,
        onExecute: () => {
          executedTools.push('ask_user_choice');
          return { ok: true, output: 'option_a' };
        }
      }),
      makeMockTool({
        name: 'edit_file',
        readOnly: false,
        onExecute: () => {
          executedTools.push('edit_file');
          return { ok: true, output: 'edited' };
        }
      }),
      makeMockTool({
        name: 'write_file',
        readOnly: false,
        onExecute: () => {
          executedTools.push('write_file');
          return { ok: true, output: 'written' };
        }
      }),
      makeMockTool({
        name: 'run_shell',
        readOnly: false,
        onExecute: (args) => {
          executedTools.push(`run_shell:${String(args['command'] ?? '')}`);
          return { ok: true, output: 'shell output' };
        }
      })
    ];

    let turn = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        turn += 1;
        if (turn === 1) {
          // Mix allowed read-only / plan / choice / read-only shell AND blocked mutations
          yield { type: 'tool_call_start', index: 0, callId: 'c_read', toolName: 'read_file' };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{"path":"README.md"}' };
          yield { type: 'tool_call_start', index: 1, callId: 'c_search', toolName: 'search_files' };
          yield { type: 'tool_call_args_delta', index: 1, argsDelta: '{"pattern":"Fugue"}' };
          yield { type: 'tool_call_start', index: 2, callId: 'c_plan', toolName: 'update_plan' };
          yield { type: 'tool_call_args_delta', index: 2, argsDelta: '{"steps":[]}' };
          yield {
            type: 'tool_call_start',
            index: 3,
            callId: 'c_choice',
            toolName: 'ask_user_choice'
          };
          yield { type: 'tool_call_args_delta', index: 3, argsDelta: '{"question":"Proceed?"}' };
          yield { type: 'tool_call_start', index: 4, callId: 'c_sh_ro', toolName: 'run_shell' };
          yield { type: 'tool_call_args_delta', index: 4, argsDelta: '{"command":"git status"}' };
          yield { type: 'tool_call_start', index: 5, callId: 'c_edit', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 5,
            argsDelta: '{"path":"src/app.ts","oldString":"a","newString":"b"}'
          };
          yield { type: 'tool_call_start', index: 6, callId: 'c_write', toolName: 'write_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 6,
            argsDelta: '{"path":"src/new.ts","content":"x"}'
          };
          yield { type: 'tool_call_start', index: 7, callId: 'c_sh_mut', toolName: 'run_shell' };
          yield {
            type: 'tool_call_args_delta',
            index: 7,
            argsDelta: '{"command":"touch hacked.txt"}'
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Plan finalized; awaiting user confirmation to switch to Build mode.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const permissionPolicy: ExecutionPermissionPolicy = {
      mode: 'ask',
      workspaceWritePolicy: 'ask',
      allowSafeReadOnlyShell: true,
      allowedCommandPrefixes: [],
      deniedCommandPatterns: []
    };

    const trace = new InMemoryTrace();
    const kernel = new NativeRuntimeKernel(
      {
        provider,
        tools,
        trace,
        anchors: new InMemoryAnchors()
      },
      {
        approvalHandler: async (req): Promise<ApprovalDecision> => {
          approvalPrompts.push(req);
          return { approved: true };
        }
      }
    );

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_plan',
      agentId: 'agent_plan',
      runId: 'run_plan_1',
      workspaceRoot: '/workspace/plan',
      model: testModel,
      userPrompt: 'Plan the refactor before editing.',
      executionMode: 'plan',
      permissionPolicy,
      onMessagesUpdated: (msgs) => {
        capturedMessages.push([...msgs]);
      }
    })) {
      events.push(env);
    }

    // Mutating tools MUST NOT execute and MUST NOT prompt for approval
    expect(approvalPrompts).toEqual([]);
    expect(events.filter((e) => e.payload.type === 'tool.approval_required')).toEqual([]);
    expect(executedTools).toEqual([
      'read_file',
      'search_files',
      'update_plan',
      'ask_user_choice',
      'run_shell:git status'
    ]);

    const lastMessages = capturedMessages[capturedMessages.length - 1] ?? [];
    const toolMsg = lastMessages.find((m) => m.role === 'tool');
    expect(toolMsg).toBeDefined();
    const resultsById = new Map<string, ToolResultContentBlock>();
    for (const block of toolMsg?.blocks ?? []) {
      if (block.type === 'tool_result') {
        resultsById.set(block.callId, block);
      }
    }

    expect(resultsById.get('c_read')?.isError).toBe(false);
    expect(resultsById.get('c_search')?.isError).toBe(false);
    expect(resultsById.get('c_plan')?.isError).toBe(false);
    expect(resultsById.get('c_choice')?.isError).toBe(false);
    expect(resultsById.get('c_sh_ro')?.isError).toBe(false);

    for (const blockedId of ['c_edit', 'c_write', 'c_sh_mut']) {
      const blockedResult = resultsById.get(blockedId);
      expect(blockedResult?.isError).toBe(true);
      expect(blockedResult?.content).toContain('[PLAN_MODE_READ_ONLY]');
      expect(blockedResult?.content).toContain('Build mode');
    }
  });

  it('allows mutations in Build mode and honors ApprovalDecision.allowDirectoryScope for subsequent edits in the approved subtree', async () => {
    const executedPaths: string[] = [];
    const approvalPrompts: ApprovalRequest[] = [];

    const editTool = makeMockTool({
      name: 'edit_file',
      readOnly: false,
      defaultPermission: 'ask_user',
      onExecute: (args) => {
        executedPaths.push(String(args['path'] ?? ''));
        return { ok: true, output: 'edited' };
      }
    });

    let turn = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        turn += 1;
        if (turn === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'c_e1', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: '{"path":"packages/core/src/a.ts"}'
          };
          yield { type: 'tool_call_start', index: 1, callId: 'c_e2', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 1,
            argsDelta: '{"path":"packages/core/src/b.ts"}'
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Both edits applied.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const permissionPolicy: ExecutionPermissionPolicy = {
      mode: 'ask',
      workspaceWritePolicy: 'ask',
      allowSafeReadOnlyShell: true,
      allowedCommandPrefixes: [],
      deniedCommandPatterns: []
    };

    const persistedRuleUpdates: string[][] = [];
    const sessionAllowRules = new Set<string>();

    const kernel = new NativeRuntimeKernel(
      {
        provider,
        tools: [editTool],
        trace: new InMemoryTrace(),
        anchors: new InMemoryAnchors()
      },
      {
        approvalHandler: async (req): Promise<ApprovalDecision> => {
          approvalPrompts.push(req);
          return {
            approved: true,
            allowDirectoryScope: 'packages/core/src'
          };
        }
      }
    );

    for await (const _env of kernel.runTurnLoop({
      projectId: 'proj_build',
      agentId: 'agent_build',
      runId: 'run_build_1',
      workspaceRoot: '/workspace/demo',
      model: testModel,
      userPrompt: 'Apply the approved edits.',
      executionMode: 'build',
      permissionPolicy,
      sessionAllowRules,
      onSessionAllowRulesChanged: (rules) => {
        persistedRuleUpdates.push([...rules]);
      }
    })) {
      // consume
    }

    // First edit prompted & granted allowDirectoryScope; second edit in same subtree auto-allowed
    expect(approvalPrompts).toHaveLength(1);
    expect(executedPaths).toEqual(['packages/core/src/a.ts', 'packages/core/src/b.ts']);
    expect(persistedRuleUpdates).toHaveLength(1);
    expect(Array.from(sessionAllowRules).some((r) => r.startsWith('dir_scope:'))).toBe(true);
  });
});

describe('Phase 2A Upgrade 2: Multi-Agent Prompt Cache Alignment', () => {
  it('places collabStaticTopology in cacheable Segment 2 and keeps volatile collabGroupSnapshot in non-cacheable Segment 4 with byte-identical Segments 1-3 and cache breakpoints', () => {
    const estimator = new DynamicTokenEstimator();
    const staticTopology = [
      'Group: Phase 2A Swarm',
      '- @lead: Coordinator & protocol contracts',
      '- @core-worker: packages/core/** and packages/providers/**'
    ].join('\n');

    const turn1Segments = assembleContextSegments({
      globalStaticPrompt: 'Core static system instructions.',
      projectRules: ['Keep files under 450 lines.'],
      collabStaticTopology: staticTopology,
      collabGroupSnapshot: 'Board seq #12 | Tasks: 3 pending, 0 done'
    });

    const turn2Segments = assembleContextSegments({
      globalStaticPrompt: 'Core static system instructions.',
      projectRules: ['Keep files under 450 lines.'],
      collabStaticTopology: staticTopology,
      collabGroupSnapshot: 'Board seq #48 | Tasks: 0 pending, 3 done | New comment from @lead'
    });

    // Static topology MUST sit in cacheable Segment 2 (tier0_anchors)
    const seg2Turn1 = turn1Segments.find((s) => s.id === 'tier0_anchors');
    const seg2Turn2 = turn2Segments.find((s) => s.id === 'tier0_anchors');
    expect(seg2Turn1?.cacheable).toBe(true);
    expect(seg2Turn1?.content).toContain('## Collaboration Topology (Tier-0)');
    expect(seg2Turn1?.content).toContain('@core-worker');
    expect(seg2Turn1?.content).not.toContain('Board seq #12');
    expect(seg2Turn2?.content).toBe(seg2Turn1?.content);

    // Volatile snapshot MUST sit strictly in non-cacheable Segment 4 (dynamic_tail)
    const seg4Turn1 = turn1Segments.find((s) => s.id === 'dynamic_tail');
    const seg4Turn2 = turn2Segments.find((s) => s.id === 'dynamic_tail');
    expect(seg4Turn1?.cacheable).toBe(false);
    expect(seg4Turn1?.content).toContain('Board seq #12');
    expect(seg4Turn2?.cacheable).toBe(false);
    expect(seg4Turn2?.content).toContain('Board seq #48');
    expect(seg4Turn2?.content).not.toBe(seg4Turn1?.content);

    // Segments 1-3 (all cacheable segments) and cache breakpoints MUST be 100% identical
    expect(turn1Segments.filter((s) => s.cacheable)).toEqual(
      turn2Segments.filter((s) => s.cacheable)
    );
    expect(computeSegmentCacheBreakpoints(turn1Segments, estimator)).toEqual(
      computeSegmentCacheBreakpoints(turn2Segments, estimator)
    );
  });

  it('threads collabStaticTopology and collabGroupSnapshot across NativeRuntimeKernel turns with zero cache breakpoint drift', async () => {
    const capturedRequests: InferenceRequest[] = [];
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
        capturedRequests.push(request);
        yield { type: 'text_delta', delta: 'Acknowledged.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const anchors = new InMemoryAnchors();
    const trace = new InMemoryTrace();
    const estimator = new DynamicTokenEstimator();
    const staticTopology = 'Members: @lead (coordinator), @core (packages/core/**)';

    const kernel = new NativeRuntimeKernel(
      {
        provider,
        tools: [],
        trace,
        anchors
      },
      {
        collabStaticTopology: staticTopology,
        tokenEstimator: estimator
      }
    );

    const run1Events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_cache',
      agentId: 'agent_core',
      groupId: 'grp_phase2a',
      sessionId: 'sess_cache_1',
      runId: 'run_cache_1',
      workspaceRoot: '/workspace/cache',
      model: testModel,
      userPrompt: 'Start task 1.',
      collabGroupSnapshot: 'Live board #1: task-1 in_progress'
    })) {
      run1Events.push(env);
    }

    const run2Events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_cache',
      agentId: 'agent_core',
      groupId: 'grp_phase2a',
      sessionId: 'sess_cache_1',
      runId: 'run_cache_2',
      workspaceRoot: '/workspace/cache',
      model: testModel,
      userPrompt: 'Start task 2.',
      collabGroupSnapshot: 'Live board #27: task-1 done, task-2 in_progress, extra volatile status text'
    })) {
      run2Events.push(env);
    }

    expect(capturedRequests).toHaveLength(2);
    const req1Segments = capturedRequests[0]?.systemSegments ?? [];
    const req2Segments = capturedRequests[1]?.systemSegments ?? [];

    expect(req1Segments.filter((s) => s.cacheable)).toEqual(
      req2Segments.filter((s) => s.cacheable)
    );
    expect(req1Segments.find((s) => s.id === 'tier0_anchors')?.content).toContain(staticTopology);
    expect(req1Segments.find((s) => s.id === 'tier0_anchors')?.content).not.toContain(
      'Live board #1'
    );
    expect(req1Segments.find((s) => s.id === 'dynamic_tail')?.content).toContain('Live board #1');
    expect(req2Segments.find((s) => s.id === 'dynamic_tail')?.content).toContain('Live board #27');

    const reqEvent1 = run1Events.find((e) => e.payload.type === 'turn.llm_request');
    const reqEvent2 = run2Events.find((e) => e.payload.type === 'turn.llm_request');
    expect(reqEvent1?.payload.type).toBe('turn.llm_request');
    expect(reqEvent2?.payload.type).toBe('turn.llm_request');
    if (
      reqEvent1?.payload.type === 'turn.llm_request' &&
      reqEvent2?.payload.type === 'turn.llm_request'
    ) {
      expect(reqEvent1.payload.cacheBreakpoints).toEqual(reqEvent2.payload.cacheBreakpoints);
    }
  });
});
