import { describe, expect, it } from 'vitest';
import {
  computeTriggerThreshold,
  type AnchoredStateCard,
  type CanonicalMessage,
  type EventEnvelope,
  type InferenceRequest,
  type ModelProfile,
  type ModelProviderAdapter,
  type ProviderStreamChunk,
  type SandboxedTool,
  type SessionGoalAnchor,
  type Tier0AnchorStore,
  type ToolExecutionResult,
  type TraceRecorder
} from '@consumagent/protocol';
import {
  buildToolDiffMetadata,
  DEFAULT_DIFF_PREVIEW_CHARS,
  DynamicTokenEstimator,
  NativeRuntimeKernel
} from './index.js';

const inspectorModel: ModelProfile = {
  id: 'claude-sonnet-4-5',
  displayName: 'Claude Sonnet 4.5',
  provider: 'anthropic',
  dialect: 'anthropic-messages',
  maxContextWindow: 200_000,
  effectiveContextLimit: 128_000,
  maxOutputTokens: 16_384,
  capabilities: {
    tools: true,
    thinking: true,
    vision: true,
    promptCaching: true
  }
};

class InMemoryInspectorTrace implements TraceRecorder {
  readonly events: EventEnvelope[] = [];
  readonly rawRecords: Record<string, unknown>[] = [];

  async appendEvent(envelope: EventEnvelope): Promise<void> {
    this.events.push(envelope);
  }

  async appendRawRecord(record: Record<string, unknown>): Promise<void> {
    this.rawRecords.push(record);
  }
}

class InMemoryInspectorAnchors implements Tier0AnchorStore {
  readonly goals = new Map<string, SessionGoalAnchor>();
  readonly stateCards = new Map<string, AnchoredStateCard>();

  async loadGoalAnchor(projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined> {
    return this.goals.get(`${projectId}:${sessionId}`);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    this.goals.set(`${projectId}:${anchor.sessionId}`, anchor);
  }

  async loadStateCard(projectId: string, sessionId: string): Promise<AnchoredStateCard | undefined> {
    return this.stateCards.get(`${projectId}:${sessionId}`);
  }

  async saveStateCard(
    projectId: string,
    sessionId: string,
    card: AnchoredStateCard
  ): Promise<void> {
    this.stateCards.set(`${projectId}:${sessionId}`, card);
  }
}

describe('Stage 4 Harness Runtime Inspector telemetry pipeline', () => {
  it('attaches model budget metrics and redacted requestSnapshot onto turn.llm_request while preserving strict event ordering', async () => {
    let callCount = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        callCount += 1;

        if (callCount === 1) {
          // Turn 1: emits request_snapshot first (real adapter behavior)
          yield {
            type: 'request_snapshot',
            url: 'https://api.anthropic.com/v1/messages',
            headers: { 'x-api-key': '[REDACTED]', 'anthropic-version': '2023-06-01' },
            body: { model: inspectorModel.id, stream: true }
          };
          yield { type: 'text_delta', delta: 'Calling probe...' };
          yield { type: 'tool_call_start', index: 0, callId: 'c1', toolName: 'read_file' };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{"path":"README.md"}' };
          yield { type: 'tool_call_end', index: 0 };
          yield {
            type: 'usage',
            usage: { inputTokens: 310, cacheReadTokens: 0, cacheWriteTokens: 150, outputTokens: 25 }
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }

        // Turn 2: mock adapter WITHOUT request_snapshot (must still emit turn.llm_request before deltas)
        yield { type: 'text_delta', delta: 'Finished without snapshot.' };
        yield {
          type: 'usage',
          usage: { inputTokens: 420, cacheReadTokens: 290, cacheWriteTokens: 0, outputTokens: 15 }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const readTool: SandboxedTool = {
      definition: {
        name: 'read_file',
        description: 'Reads a file.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: 'README content' };
      }
    };

    const trace = new InMemoryInspectorTrace();
    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [readTool],
      trace,
      anchors: new InMemoryInspectorAnchors()
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_insp',
      agentId: 'agent_insp',
      runId: 'run_insp_1',
      workspaceRoot: '/workspace/insp',
      model: inspectorModel,
      userPrompt: 'Check README.'
    })) {
      events.push(env);
    }

    const expectedTrigger = computeTriggerThreshold(inspectorModel);
    const llmRequestIndices: number[] = [];
    const deltaIndices: number[] = [];
    const llmResponseIndices: number[] = [];

    for (let i = 0; i < events.length; i += 1) {
      const payloadType = events[i]?.payload.type;
      if (payloadType === 'turn.llm_request') {
        llmRequestIndices.push(i);
      } else if (payloadType === 'message.delta') {
        deltaIndices.push(i);
      } else if (payloadType === 'turn.llm_response') {
        llmResponseIndices.push(i);
      }
    }

    expect(llmRequestIndices.length).toBe(2);
    expect(llmResponseIndices.length).toBe(2);
    expect(deltaIndices.length).toBe(2);

    // Ordering invariant: turn.llm_request < message.delta < turn.llm_response on BOTH turns
    const req1Idx = llmRequestIndices[0] ?? -1;
    const delta1Idx = deltaIndices[0] ?? -1;
    const resp1Idx = llmResponseIndices[0] ?? -1;
    const req2Idx = llmRequestIndices[1] ?? -1;
    const delta2Idx = deltaIndices[1] ?? -1;
    const resp2Idx = llmResponseIndices[1] ?? -1;

    expect(req1Idx).toBeGreaterThan(0);
    expect(req1Idx).toBeLessThan(delta1Idx);
    expect(delta1Idx).toBeLessThan(resp1Idx);
    expect(req2Idx).toBeGreaterThan(resp1Idx);
    expect(req2Idx).toBeLessThan(delta2Idx);
    expect(delta2Idx).toBeLessThan(resp2Idx);

    // Turn 1 turn.llm_request carries model metrics + redacted requestSnapshot
    const turn1Payload = events[req1Idx]?.payload;
    expect(turn1Payload?.type).toBe('turn.llm_request');
    if (turn1Payload?.type === 'turn.llm_request') {
      expect(turn1Payload.modelId).toBe(inspectorModel.id);
      expect(turn1Payload.effectiveContextLimit).toBe(128_000);
      expect(turn1Payload.triggerThreshold).toBe(expectedTrigger);
      expect(turn1Payload.requestSnapshot).toEqual({
        url: 'https://api.anthropic.com/v1/messages',
        headers: { 'x-api-key': '[REDACTED]', 'anthropic-version': '2023-06-01' },
        body: { model: inspectorModel.id, stream: true }
      });
    }

    // Turn 2 turn.llm_request (no request_snapshot chunk) still has model metrics & undefined snapshot
    const turn2Payload = events[req2Idx]?.payload;
    expect(turn2Payload?.type).toBe('turn.llm_request');
    if (turn2Payload?.type === 'turn.llm_request') {
      expect(turn2Payload.modelId).toBe(inspectorModel.id);
      expect(turn2Payload.effectiveContextLimit).toBe(128_000);
      expect(turn2Payload.triggerThreshold).toBe(expectedTrigger);
      expect(turn2Payload.requestSnapshot).toBeUndefined();
    }
  });

  it('includes deep-cloned previousStateCard on consecutive Tier-2 compactions and manual compactSession', async () => {
    const tightModel: ModelProfile = {
      id: 'tight-diff-card-model',
      displayName: 'Tight Diff Card Model',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 8_192,
      effectiveContextLimit: 1_900,
      maxOutputTokens: 1_024,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };

    const usageEstimator = new DynamicTokenEstimator();
    let mergeGen = 0;
    let agentTurn = 0;

    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        const isMerger =
          request.tools.length === 0 &&
          (request.systemPrompt?.includes('Tier-2 Incremental State Card Merger') ?? false);
        if (isMerger) {
          mergeGen += 1;
          const card: AnchoredStateCard = {
            compactionGeneration: mergeGen,
            slot1_goalAndHardConstraintsRef: [`Goal checkpoint ${mergeGen}`],
            slot2_architecturalConsensus: [`Consensus ${mergeGen}`],
            slot3_modifiedFilesLedger: [
              {
                path: `src/stage-${mergeGen}.ts`,
                symbolsChanged: [`fn${mergeGen}`],
                changeSummary: `Added stage ${mergeGen}`
              }
            ],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: `Focus gen ${mergeGen}`,
            slot7_pendingNextSteps: [`Next step ${mergeGen + 1}`]
          };
          yield { type: 'text_delta', delta: JSON.stringify(card) };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        agentTurn += 1;
        const estTokens = Math.max(
          100,
          usageEstimator.estimateMessages(request.messages, request.systemPrompt, request.tools)
        );
        if (agentTurn <= 4) {
          yield { type: 'tool_call_start', index: 0, callId: `step_${agentTurn}`, toolName: 'bulk_read' };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: JSON.stringify({ step: agentTurn }) };
          yield { type: 'done', stopReason: 'tool_calls' };
          yield {
            type: 'usage',
            usage: { inputTokens: estTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
          };
          return;
        }
        yield { type: 'text_delta', delta: 'All done.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const bulkReadTool: SandboxedTool = {
      definition: {
        name: 'bulk_read',
        description: 'Produces sizable output to force repeated Tier-2 compaction.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(args): Promise<ToolExecutionResult> {
        return {
          ok: true,
          output: `Step ${String(args['step'] ?? '')}: ${'telemetry_payload_word '.repeat(90)}`
        };
      }
    };

    const anchors = new InMemoryInspectorAnchors();
    const trace = new InMemoryInspectorTrace();
    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [bulkReadTool],
      trace,
      anchors
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_card_diff',
      agentId: 'agent_card_diff',
      runId: 'run_card_diff',
      sessionId: 'sess_card_diff',
      workspaceRoot: '/workspace/card-diff',
      model: tightModel,
      userPrompt: 'Run multi-compaction inspection.'
    })) {
      events.push(env);
    }

    const compactedPayloads = events
      .map((e) => e.payload)
      .filter((p): p is Extract<EventEnvelope['payload'], { type: 'context.compacted' }> => p.type === 'context.compacted');

    expect(compactedPayloads.length).toBeGreaterThanOrEqual(2);

    const gen1Event = compactedPayloads[0];
    const gen2Event = compactedPayloads[1];
    expect(gen1Event?.stateCard.compactionGeneration).toBe(1);
    expect(gen1Event?.previousStateCard).toBeUndefined();

    expect(gen2Event?.stateCard.compactionGeneration).toBe(2);
    expect(gen2Event?.previousStateCard?.compactionGeneration).toBe(1);
    expect(gen2Event?.previousStateCard?.slot6_currentActiveFocus).toBe('Focus gen 1');
    expect(gen2Event?.stateCard.slot6_currentActiveFocus).toBe('Focus gen 2');
    expect(gen2Event?.previousStateCard?.slot3_modifiedFilesLedger.map((f) => f.path)).toEqual([
      'src/stage-1.ts'
    ]);
    expect(gen2Event?.stateCard.slot3_modifiedFilesLedger.map((f) => f.path)).toEqual([
      'src/stage-1.ts',
      'src/stage-2.ts'
    ]);

    // Deep clone isolation: mutating gen2Event.stateCard must not touch gen2Event.previousStateCard
    gen2Event?.stateCard.slot2_architecturalConsensus.push('MUTATED');
    expect(gen2Event?.previousStateCard?.slot2_architecturalConsensus).not.toContain('MUTATED');

    // Manual compactSession also attaches deep-cloned previousStateCard from persisted store
    const persistedBeforeManual = await anchors.loadStateCard('proj_card_diff', 'sess_card_diff');
    expect(persistedBeforeManual).toBeDefined();

    const manualMessages: CanonicalMessage[] = [
      { id: 'u1', role: 'user', turnIndex: 0, blocks: [{ type: 'text', text: 'Manual compact now' }], createdAt: 1 },
      { id: 'a1', role: 'assistant', turnIndex: 1, blocks: [{ type: 'text', text: 'Compacting.' }], createdAt: 2 }
    ];
    const manualRes = await kernel.compactSession({
      projectId: 'proj_card_diff',
      agentId: 'agent_card_diff',
      runId: 'run_manual_diff',
      sessionId: 'sess_card_diff',
      workspaceRoot: '/workspace/card-diff',
      model: tightModel,
      messages: manualMessages,
      focusInstruction: 'Inspect diff card'
    });

    const manualPayload = manualRes.event.payload;
    expect(manualPayload.type).toBe('context.compacted');
    if (manualPayload.type === 'context.compacted') {
      expect(manualPayload.previousStateCard?.compactionGeneration).toBe(
        persistedBeforeManual?.compactionGeneration
      );
      expect(manualPayload.stateCard.compactionGeneration).toBe(
        (persistedBeforeManual?.compactionGeneration ?? 0) + 1
      );
    }
  });

  it('populates filePath and bounded unified diffPreview on successful edit_file and write_file tool.finished events', async () => {
    // Pure helper truncation check for large write_file content
    const hugeDiff = buildToolDiffMetadata(
      'write_file',
      { path: 'src/big.ts', content: 'export const line = 1;\n'.repeat(200) },
      DEFAULT_DIFF_PREVIEW_CHARS
    );
    expect(hugeDiff.filePath).toBe('src/big.ts');
    expect(hugeDiff.diffPreview).toBeDefined();
    expect(hugeDiff.diffPreview?.length ?? 0).toBeLessThanOrEqual(DEFAULT_DIFF_PREVIEW_CHARS);
    expect(hugeDiff.diffPreview).toContain('... [diff truncated]');

    let turn = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        turn += 1;
        if (turn === 1) {
          // 1. edit_file with oldString/newString (ok)
          yield { type: 'tool_call_start', index: 0, callId: 'c_edit_oldnew', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'src/calc.ts',
              oldString: 'return a - b;',
              newString: 'return a + b;'
            })
          };
          // 2. edit_file with ConsumAgent native target/replacement (ok)
          yield { type: 'tool_call_start', index: 1, callId: 'c_edit_native', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 1,
            argsDelta: JSON.stringify({
              path: 'src/util.ts',
              target: 'const mode = "dev";',
              replacement: 'const mode = "prod";'
            })
          };
          // 3. write_file with content (ok)
          yield { type: 'tool_call_start', index: 2, callId: 'c_write_ok', toolName: 'write_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 2,
            argsDelta: JSON.stringify({
              path: 'src/new-feature.ts',
              content: 'export const enabled = true;\nexport const version = 4;\n'
            })
          };
          // 4. edit_file that fails (must NOT populate filePath/diffPreview)
          yield { type: 'tool_call_start', index: 3, callId: 'c_edit_fail', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 3,
            argsDelta: JSON.stringify({
              path: 'src/missing.ts',
              target: 'nope',
              replacement: 'still nope'
            })
          };
          // 5. read_file (must NOT populate filePath/diffPreview)
          yield { type: 'tool_call_start', index: 4, callId: 'c_read', toolName: 'read_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 4,
            argsDelta: JSON.stringify({ path: 'src/calc.ts' })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }

        yield { type: 'text_delta', delta: 'Edits applied.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const editTool: SandboxedTool = {
      definition: {
        name: 'edit_file',
        description: 'Edits a file.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute(args): Promise<ToolExecutionResult> {
        if (args['path'] === 'src/missing.ts') {
          return { ok: false, output: 'FILE_NOT_FOUND' };
        }
        return { ok: true, output: `Edited ${String(args['path'] ?? '')}` };
      }
    };

    const writeTool: SandboxedTool = {
      definition: {
        name: 'write_file',
        description: 'Writes a file.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute(args): Promise<ToolExecutionResult> {
        return { ok: true, output: `Wrote ${String(args['path'] ?? '')}` };
      }
    };

    const readTool: SandboxedTool = {
      definition: {
        name: 'read_file',
        description: 'Reads a file.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: 'read ok' };
      }
    };

    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [editTool, writeTool, readTool],
      trace: new InMemoryInspectorTrace(),
      anchors: new InMemoryInspectorAnchors()
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_diff',
      agentId: 'agent_diff',
      runId: 'run_diff_1',
      workspaceRoot: '/workspace/diff',
      model: inspectorModel,
      userPrompt: 'Edit and write files.'
    })) {
      events.push(env);
    }

    const finishedTools = events
      .map((e) => e.payload)
      .filter(
        (p): p is Extract<EventEnvelope['payload'], { type: 'tool.finished' }> =>
          p.type === 'tool.finished'
      );

    const byCallId = new Map(finishedTools.map((item) => [item.callId, item]));

    // 1. edit_file (oldString/newString)
    const editOldNew = byCallId.get('c_edit_oldnew');
    expect(editOldNew?.ok).toBe(true);
    expect(editOldNew?.filePath).toBe('src/calc.ts');
    expect(editOldNew?.diffPreview).toContain('--- a/src/calc.ts');
    expect(editOldNew?.diffPreview).toContain('+++ b/src/calc.ts');
    expect(editOldNew?.diffPreview).toContain('-return a - b;');
    expect(editOldNew?.diffPreview).toContain('+return a + b;');

    // 2. edit_file (target/replacement)
    const editNative = byCallId.get('c_edit_native');
    expect(editNative?.ok).toBe(true);
    expect(editNative?.filePath).toBe('src/util.ts');
    expect(editNative?.diffPreview).toContain('--- a/src/util.ts');
    expect(editNative?.diffPreview).toContain('+++ b/src/util.ts');
    expect(editNative?.diffPreview).toContain('-const mode = "dev";');
    expect(editNative?.diffPreview).toContain('+const mode = "prod";');

    // 3. write_file (content)
    const writeOk = byCallId.get('c_write_ok');
    expect(writeOk?.ok).toBe(true);
    expect(writeOk?.filePath).toBe('src/new-feature.ts');
    expect(writeOk?.diffPreview).toContain('--- a/src/new-feature.ts');
    expect(writeOk?.diffPreview).toContain('+++ b/src/new-feature.ts');
    expect(writeOk?.diffPreview).toContain('+export const enabled = true;');
    expect(writeOk?.diffPreview).toContain('+export const version = 4;');

    // 4. Failed edit_file & read_file must NOT carry diff metadata
    const editFail = byCallId.get('c_edit_fail');
    expect(editFail?.ok).toBe(false);
    expect(editFail?.filePath).toBeUndefined();
    expect(editFail?.diffPreview).toBeUndefined();

    const readRes = byCallId.get('c_read');
    expect(readRes?.ok).toBe(true);
    expect(readRes?.filePath).toBeUndefined();
    expect(readRes?.diffPreview).toBeUndefined();
  });
});
