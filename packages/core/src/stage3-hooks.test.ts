import { describe, expect, it } from 'vitest';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  CanonicalMessage,
  EventEnvelope,
  FileLeaseAcquireParams,
  FileLeaseCoordinator,
  FileLeaseHandle,
  InferenceRequest,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  SandboxedTool,
  SessionGoalAnchor,
  Tier0AnchorStore,
  ToolExecutionContext,
  ToolExecutionResult,
  TraceRecorder
} from '@fugue/protocol';
import { assembleContextSegments, NativeRuntimeKernel } from './index.js';

const stage3Model: ModelProfile = {
  id: 'stage3-test-model',
  displayName: 'Stage 3 Test Model',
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

class InMemoryStage3Trace implements TraceRecorder {
  readonly events: EventEnvelope[] = [];
  async appendEvent(envelope: EventEnvelope): Promise<void> {
    this.events.push(envelope);
  }
}

class InMemoryStage3Anchors implements Tier0AnchorStore {
  readonly goals = new Map<string, SessionGoalAnchor>();
  readonly collabSnapshots = new Map<string, string>();
  collabLoadCalls: Array<{ projectId: string; agentId: string }> = [];

  async loadGoalAnchor(projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined> {
    return this.goals.get(`${projectId}:${sessionId}`);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    this.goals.set(`${projectId}:${anchor.sessionId}`, anchor);
  }

  async loadCollabGroupSnapshot(projectId: string, agentId: string): Promise<string | undefined> {
    this.collabLoadCalls.push({ projectId, agentId });
    return this.collabSnapshots.get(`${projectId}:${agentId}`);
  }

  async saveCollabGroupSnapshot(
    projectId: string,
    agentId: string,
    markdown: string
  ): Promise<void> {
    this.collabSnapshots.set(`${projectId}:${agentId}`, markdown);
  }

  async clearCollabGroupSnapshot(projectId: string, agentId: string): Promise<void> {
    this.collabSnapshots.delete(`${projectId}:${agentId}`);
  }
}

describe('Stage 3 Layer-2/Knowledge cross-layer hooks in NativeRuntimeKernel', () => {
  it('injects zero collaboration bytes for standalone agents and mounts Tier-0 collab snapshot deterministically for grouped agents', async () => {
    // 1. Prefix assembler pure check: omitted or whitespace collabGroupSnapshot produces zero diff
    const baseSegments = assembleContextSegments({
      globalStaticPrompt: 'Core system instructions.',
      projectRules: ['Keep workspace clean.']
    });
    const emptyCollabSegments = assembleContextSegments({
      globalStaticPrompt: 'Core system instructions.',
      projectRules: ['Keep workspace clean.'],
      collabGroupSnapshot: '   '
    });
    expect(emptyCollabSegments).toEqual(baseSegments);
    expect(emptyCollabSegments.find((s) => s.id === 'tier0_anchors')?.content).not.toContain(
      'Collaboration Group Snapshot'
    );
    expect(emptyCollabSegments.find((s) => s.id === 'dynamic_tail')).toBeUndefined();

    // Mutating dynamic collabGroupSnapshot MUST leave cacheable Segments 1–3 byte-identical
    const collabA = assembleContextSegments({
      globalStaticPrompt: 'Core system instructions.',
      projectRules: ['Keep workspace clean.'],
      collabGroupSnapshot: 'Tasks: 1 pending'
    });
    const collabB = assembleContextSegments({
      globalStaticPrompt: 'Core system instructions.',
      projectRules: ['Keep workspace clean.'],
      collabGroupSnapshot: 'Tasks: 0 pending, 1 completed'
    });
    expect(collabA.filter((s) => s.cacheable)).toEqual(collabB.filter((s) => s.cacheable));
    expect(collabA.find((s) => s.id === 'tier0_anchors')?.content).not.toContain(
      'Collaboration Group Snapshot'
    );
    const tailA = collabA.find((s) => s.id === 'dynamic_tail');
    const tailB = collabB.find((s) => s.id === 'dynamic_tail');
    expect(tailA?.cacheable).toBe(false);
    expect(tailA?.content).toContain('Tasks: 1 pending');
    expect(tailB?.content).toContain('Tasks: 0 pending, 1 completed');

    // 2. Standalone run: never loads collab snapshot even if store has data for another state
    const standaloneRequests: InferenceRequest[] = [];
    const standaloneProvider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
        standaloneRequests.push(request);
        yield { type: 'text_delta', delta: 'Standalone reply.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };
    const anchors = new InMemoryStage3Anchors();
    await anchors.saveCollabGroupSnapshot(
      'proj_iso',
      'agent_solo',
      'Should never be loaded for standalone runs.'
    );

    const standaloneKernel = new NativeRuntimeKernel({
      provider: standaloneProvider,
      tools: [],
      trace: new InMemoryStage3Trace(),
      anchors
    });

    for await (const _env of standaloneKernel.runTurnLoop({
      projectId: 'proj_iso',
      agentId: 'agent_solo',
      runId: 'run_solo_1',
      workspaceRoot: '/workspace/iso',
      model: stage3Model,
      userPrompt: 'Just a casual standalone question.'
    })) {
      // consume
    }

    expect(anchors.collabLoadCalls).toEqual([]);
    const soloTier0 = standaloneRequests[0]?.systemSegments?.find((s) => s.id === 'tier0_anchors');
    expect(soloTier0?.content).not.toContain('Collaboration Group Snapshot');
    expect(soloTier0?.content).not.toContain('Should never be loaded');

    // 3. Grouped run (auto-loaded via anchors.loadCollabGroupSnapshot when groupId is set)
    await anchors.saveCollabGroupSnapshot(
      'proj_iso',
      'agent_be1',
      'Group: E-Commerce Revamp\nRole (@be-1): Own order service APIs.'
    );

    const groupedRequests: InferenceRequest[] = [];
    let groupedTurn = 0;
    const groupedProvider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
        groupedRequests.push(request);
        groupedTurn += 1;
        if (groupedTurn === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'c_probe', toolName: 'probe_tool' };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Grouped turn done.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const probeTool: SandboxedTool = {
      definition: {
        name: 'probe_tool',
        description: 'No-op read probe.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: 'ok' };
      }
    };

    const groupedKernel = new NativeRuntimeKernel({
      provider: groupedProvider,
      tools: [probeTool],
      trace: new InMemoryStage3Trace(),
      anchors
    });

    for await (const _env of groupedKernel.runTurnLoop({
      projectId: 'proj_iso',
      agentId: 'agent_be1',
      groupId: 'grp_revamp',
      runId: 'run_grp_1',
      workspaceRoot: '/workspace/iso',
      model: stage3Model,
      userPrompt: 'Start order API design.'
    })) {
      // consume
    }

    expect(anchors.collabLoadCalls).toEqual([{ projectId: 'proj_iso', agentId: 'agent_be1' }]);
    const seg2Turn1 = groupedRequests[0]?.systemSegments?.find((s) => s.id === 'tier0_anchors');
    const seg2Turn2 = groupedRequests[1]?.systemSegments?.find((s) => s.id === 'tier0_anchors');
    const seg4Turn1 = groupedRequests[0]?.systemSegments?.find((s) => s.id === 'dynamic_tail');
    const seg4Turn2 = groupedRequests[1]?.systemSegments?.find((s) => s.id === 'dynamic_tail');
    // Collab snapshot sits in uncached Segment 4 (dynamic_tail) so Segments 1–3 stay 100% cache-stable
    expect(seg2Turn1?.cacheable).toBe(true);
    expect(seg2Turn1?.content).not.toContain('Collaboration Group Snapshot');
    expect(seg2Turn2?.content).toBe(seg2Turn1?.content);
    expect(seg4Turn1?.cacheable).toBe(false);
    expect(seg4Turn1?.content).toContain('## Collaboration Group Snapshot');
    expect(seg4Turn1?.content).toContain('Role (@be-1): Own order service APIs.');
    expect(seg4Turn2?.content).toBe(seg4Turn1?.content);
  });

  it('auto-mounts deterministic Tier-0 KB catalog map once per run when knowledge.buildCatalogMap and knowledgeAllowedTiers are provided', async () => {
    const catalogCalls: Array<{ projectId: string; tiers: readonly AccessClearanceTier[] }> = [];
    const mockKnowledge: TemporalKnowledgeEngine = {
      async search() {
        return [];
      },
      async getLineageHistory() {
        return [];
      },
      async buildCatalogMap(projectId, allowedTiers) {
        catalogCalls.push({ projectId, tiers: [...allowedTiers] });
        return '- [POL-SEC v2.1 active] Security Compliance Policy (tier: internal)';
      }
    };

    const capturedRequests: InferenceRequest[] = [];
    let turn = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
        capturedRequests.push(request);
        turn += 1;
        if (turn === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'kb_probe', toolName: 'ping' };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Checked KB catalog.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const pingTool: SandboxedTool = {
      definition: {
        name: 'ping',
        description: 'Ping.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: 'pong' };
      }
    };

    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [pingTool],
      trace: new InMemoryStage3Trace(),
      anchors: new InMemoryStage3Anchors(),
      knowledge: mockKnowledge
    });

    for await (const _env of kernel.runTurnLoop({
      projectId: 'proj_kb',
      agentId: 'agent_kb',
      runId: 'run_kb_1',
      workspaceRoot: '/workspace/kb',
      model: stage3Model,
      userPrompt: 'Review compliance rules.',
      knowledgeAllowedTiers: ['public', 'internal']
    })) {
      // consume
    }

    // Called exactly once at Run start (not re-fetched per turn)
    expect(catalogCalls).toEqual([
      { projectId: 'proj_kb', tiers: ['public', 'internal'] }
    ]);
    const turn1Tier0 = capturedRequests[0]?.systemSegments?.find((s) => s.id === 'tier0_anchors');
    const turn2Tier0 = capturedRequests[1]?.systemSegments?.find((s) => s.id === 'tier0_anchors');
    expect(turn1Tier0?.content).toContain('## Knowledge Catalog Map (Tier-0)');
    expect(turn1Tier0?.content).toContain('POL-SEC v2.1 active');
    expect(turn2Tier0?.content).toBe(turn1Tier0?.content);
  });

  it('wires initialSeq, external fileHashTracker, fileLease forwarding, zero-polling drainInboxMessages, and onMessagesUpdated persistence', async () => {
    const externalHashes = new Map<string, string>([
      ['/workspace/collab/existing.ts', 'sha256_initial_hash']
    ]);
    const leaseAcquisitions: FileLeaseAcquireParams[] = [];

    const mockFileLease: FileLeaseCoordinator = {
      async acquire(params): Promise<FileLeaseHandle> {
        leaseAcquisitions.push(params);
        return {
          projectId: params.projectId,
          agentId: params.agentId,
          canonicalPath: params.canonicalPath,
          acquiredAt: Date.now(),
          release() {
            // released
          }
        };
      },
      async withLease<T>(params: FileLeaseAcquireParams, fn: () => Promise<T>): Promise<T> {
        const handle = await this.acquire(params);
        try {
          return await fn();
        } finally {
          handle.release();
        }
      }
    };

    let observedToolCtx: ToolExecutionContext | undefined;
    const leasedWriteTool: SandboxedTool = {
      definition: {
        name: 'leased_write',
        description: 'Mutates file under Layer-2 file lease.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute(args, ctx): Promise<ToolExecutionResult> {
        observedToolCtx = ctx;
        const targetPath = String(args['path'] ?? '/workspace/collab/existing.ts');
        const prevHash = ctx.fileHashTracker?.get(targetPath);
        if (ctx.fileLease) {
          await ctx.fileLease.withLease(
            { projectId: ctx.projectId, agentId: ctx.agentId, canonicalPath: targetPath },
            async () => {
              ctx.fileHashTracker?.set(targetPath, 'sha256_updated_hash');
            }
          );
        }
        return { ok: true, output: `updated (prev=${prevHash ?? 'none'})` };
      }
    };

    const capturedRequests: InferenceRequest[] = [];
    let turn = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
        capturedRequests.push(request);
        turn += 1;
        if (turn === 1) {
          yield {
            type: 'tool_call_start',
            index: 0,
            callId: 'call_lease_1',
            toolName: 'leased_write'
          };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({ path: '/workspace/collab/existing.ts' })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Acknowledged peer mention and completed.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    let drainCallCount = 0;
    const inboxQueue: CanonicalMessage[][] = [
      [], // Before Turn 1: empty inbox
      [
        {
          id: 'inbox_msg_1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: '[@fe-1 -> @be-1] Please include pagination cursor.' }],
          createdAt: Date.now()
        }
      ] // Before Turn 2: peer message delivered while Turn 1 tool ran
    ];

    const messageSnapshots: Array<readonly CanonicalMessage[]> = [];
    const trace = new InMemoryStage3Trace();
    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [leasedWriteTool],
      trace,
      anchors: new InMemoryStage3Anchors()
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_collab',
      agentId: 'agent_be1',
      groupId: 'grp_main',
      runId: 'run_collab_42',
      workspaceRoot: '/workspace/collab',
      model: stage3Model,
      userPrompt: 'Update existing.ts under lease.',
      collabGroupSnapshot: 'Members: @lead, @be-1, @fe-1',
      initialSeq: 40,
      fileHashTracker: externalHashes,
      fileLease: mockFileLease,
      drainInboxMessages: async () => {
        const batch = inboxQueue[drainCallCount] ?? [];
        drainCallCount += 1;
        return batch;
      },
      onMessagesUpdated: async (msgs) => {
        messageSnapshots.push(msgs);
      }
    })) {
      events.push(env);
    }

    // 1. Event seq starts at initialSeq + 1 = 41 and increments monotonically
    expect(events.length).toBeGreaterThan(5);
    expect(events[0]?.seq).toBe(41);
    for (let i = 0; i < events.length; i += 1) {
      expect(events[i]?.seq).toBe(41 + i);
    }

    // 2. External fileHashTracker reused in-place & fileLease forwarded into ToolExecutionContext
    expect(observedToolCtx?.fileHashTracker).toBe(externalHashes);
    expect(observedToolCtx?.fileLease).toBe(mockFileLease);
    expect(externalHashes.get('/workspace/collab/existing.ts')).toBe('sha256_updated_hash');
    expect(leaseAcquisitions).toEqual([
      {
        projectId: 'proj_collab',
        agentId: 'agent_be1',
        canonicalPath: '/workspace/collab/existing.ts'
      }
    ]);

    // 3. Zero-polling drainInboxMessages injected peer message before Turn 2 without altering Segments 1–2
    expect(drainCallCount).toBe(2);
    const turn2Req = capturedRequests[1];
    expect(
      turn2Req?.messages.some((m) => {
        const firstBlock = m.blocks[0];
        return (
          m.id === 'inbox_msg_1' &&
          firstBlock?.type === 'text' &&
          firstBlock.text.includes('pagination cursor')
        );
      })
    ).toBe(true);
    expect(capturedRequests[1]?.systemSegments).toEqual(capturedRequests[0]?.systemSegments);

    // 4. onMessagesUpdated persisted every evolution and captured complete final transcript
    expect(messageSnapshots.length).toBe(5);
    const finalSnapshot = messageSnapshots[messageSnapshots.length - 1];
    expect(finalSnapshot?.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'user',
      'assistant'
    ]);
  });
});
