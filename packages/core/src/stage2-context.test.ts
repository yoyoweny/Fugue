import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeTriggerThreshold,
  ContextOverflowError,
  type AnchoredStateCard,
  type CanonicalMessage,
  type EventEnvelope,
  type InferenceRequest,
  type ModelProfile,
  type ModelProviderAdapter,
  type PostToolVerificationHook,
  type ProviderStreamChunk,
  type SandboxedTool,
  type SessionGoalAnchor,
  type Tier0AnchorStore,
  type ToolExecutionResult,
  type ToolResultContentBlock,
  type TraceRecorder
} from '@fugue/protocol';
import {
  assembleContextSegments,
  buildStructuredToolClueStub,
  DynamicTokenEstimator,
  findSafeCompactionSplit,
  NativeRuntimeKernel,
  persistContentAddressedArtifact,
  readArtifactById,
  SessionProjectionCache,
  shouldTriggerTier2Compaction,
  TOOL_CLUE_STUB_PREFIX
} from './index.js';

class InMemoryStage2Trace implements TraceRecorder {
  readonly events: EventEnvelope[] = [];
  async appendEvent(envelope: EventEnvelope): Promise<void> {
    this.events.push(envelope);
  }
}

class InMemoryStage2AnchorStore implements Tier0AnchorStore {
  readonly goals = new Map<string, SessionGoalAnchor>();
  readonly stateCards = new Map<string, AnchoredStateCard>();
  readonly hierarchicalRules: string[];

  constructor(hierarchicalRules: string[] = []) {
    this.hierarchicalRules = hierarchicalRules;
  }

  async loadGoalAnchor(projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined> {
    return this.goals.get(`${projectId}:${sessionId}`);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    this.goals.set(`${projectId}:${anchor.sessionId}`, anchor);
  }

  async loadHierarchicalProjectRules(
    _workspaceRoot: string,
    _activeSubPath?: string
  ): Promise<string[]> {
    return [...this.hierarchicalRules];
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

function assertToolCallPairsIntact(messages: readonly CanonicalMessage[]): void {
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg) {
      continue;
    }

    if (msg.role === 'tool') {
      // A tool message must NEVER appear at index 0 or without an immediately preceding tool_call assistant message
      expect(i).toBeGreaterThan(0);
      const prev = messages[i - 1];
      expect(prev?.role).toBe('assistant');
      const prevCallIds = new Set(
        (prev?.blocks ?? [])
          .filter((b) => b.type === 'tool_call')
          .map((b) => b.callId)
      );
      for (const block of msg.blocks) {
        if (block.type === 'tool_result') {
          expect(prevCallIds.has(block.callId)).toBe(true);
        }
      }
    }

    if (msg.role === 'assistant') {
      const toolCalls = msg.blocks.filter((b) => b.type === 'tool_call');
      if (toolCalls.length > 0) {
        const next = messages[i + 1];
        expect(next?.role).toBe('tool');
        const nextResultIds = new Set(
          (next?.blocks ?? [])
            .filter((b) => b.type === 'tool_result')
            .map((b) => b.callId)
        );
        for (const tc of toolCalls) {
          expect(nextResultIds.has(tc.callId)).toBe(true);
        }
      }
    }
  }
}

describe('Stage 2 Four-Tier Anti-Drift Context Engine & PostToolVerificationHook', () => {
  it('enforces exact sweet-spot trigger threshold and safe tool-pair split boundaries', () => {
    const tightModel: ModelProfile = {
      id: 'tight-sweet-spot',
      displayName: 'Tight Sweet Spot',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 8_192,
      effectiveContextLimit: 2_000,
      maxOutputTokens: 1_024,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };

    const threshold = computeTriggerThreshold(tightModel);
    expect(threshold).toBe(2_000 - 1_024);
    expect(shouldTriggerTier2Compaction(threshold - 1, tightModel)).toBe(false);
    expect(shouldTriggerTier2Compaction(threshold, tightModel)).toBe(true);

    const estimator = new DynamicTokenEstimator();
    const bigPayload = 'line of diagnostic context '.repeat(60);
    const messages: CanonicalMessage[] = [
      { id: 'u0', role: 'user', turnIndex: 0, blocks: [{ type: 'text', text: 'Initial goal' }], createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        turnIndex: 1,
        blocks: [{ type: 'tool_call', callId: 'c1', toolName: 'read_file', args: { path: 'a.ts' } }],
        createdAt: 2
      },
      {
        id: 't1',
        role: 'tool',
        turnIndex: 1,
        blocks: [{ type: 'tool_result', callId: 'c1', toolName: 'read_file', content: bigPayload, isError: false }],
        createdAt: 3
      },
      {
        id: 'a2',
        role: 'assistant',
        turnIndex: 2,
        blocks: [{ type: 'tool_call', callId: 'c2', toolName: 'read_file', args: { path: 'b.ts' } }],
        createdAt: 4
      },
      {
        id: 't2',
        role: 'tool',
        turnIndex: 2,
        blocks: [{ type: 'tool_result', callId: 'c2', toolName: 'read_file', content: bigPayload, isError: false }],
        createdAt: 5
      }
    ];

    const split = findSafeCompactionSplit(messages, {
      model: tightModel,
      tokenEstimator: estimator
    });

    expect(split.deltaMessages.length).toBeGreaterThan(0);
    expect(split.retainedMessages.length).toBeGreaterThan(0);
    expect([...split.deltaMessages, ...split.retainedMessages].map((m) => m.id)).toEqual(
      messages.map((m) => m.id)
    );
    assertToolCallPairsIntact(split.deltaMessages);
    assertToolCallPairsIntact(split.retainedMessages);
  });

  it('triggers >= 3 consecutive Tier-2 incremental compactions, retains Tier-0 constraints & early slot4 hypotheses losslessly, preserves tool-call pairs, and re-hydrates active files', async () => {
    const tightModel: ModelProfile = {
      id: 'tiny-window-compaction-test',
      displayName: 'Tiny Window Model',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 8_192,
      effectiveContextLimit: 1_900,
      maxOutputTokens: 1_024,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };

    const hardConstraints = [
      'NEVER break SQLite WAL single-file storage invariant',
      'ALWAYS preserve backwards-compatible JSON-RPC envelope schema'
    ];

    const earlyRuledOut = {
      issue: 'Memory spike during full-corpus scan',
      failedAttempt: 'Loaded full vector table into Node heap',
      rootCauseOrResolution: 'Switched to SQLite mmap streaming scan'
    };

    const agentRequests: InferenceRequest[] = [];
    const mergeRequests: InferenceRequest[] = [];
    const usageEstimator = new DynamicTokenEstimator();
    let agentTurn = 0;
    let mergeCallCount = 0;

    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        const isMergerCall =
          request.tools.length === 0 &&
          (request.systemPrompt?.includes('Tier-2 Incremental State Card Merger') ?? false);

        if (isMergerCall) {
          mergeRequests.push(request);
          mergeCallCount += 1;

          // Intentionally omit `earlyRuledOut` in Gen 3 model output to prove lossless carry-forward merge!
          const cardPayload: AnchoredStateCard = {
            compactionGeneration: mergeCallCount,
            slot1_goalAndHardConstraintsRef: [`Milestone ${mergeCallCount} aligned`],
            slot2_architecturalConsensus: [`Consensus item gen-${mergeCallCount}`],
            slot3_modifiedFilesLedger: [
              {
                path: `src/module-${mergeCallCount}.ts`,
                symbolsChanged: [`updateModule${mergeCallCount}`],
                changeSummary: `Implemented phase ${mergeCallCount} updates`
              }
            ],
            slot4_ruledOutHypothesesAndFixes:
              mergeCallCount === 1
                ? [earlyRuledOut]
                : [
                    {
                      issue: `Phase ${mergeCallCount} race condition`,
                      failedAttempt: `Unbuffered retry in gen ${mergeCallCount}`,
                      rootCauseOrResolution: `Added serialized queue in gen ${mergeCallCount}`
                    }
                  ],
            slot5_keyUserDirectivesVerbatim: [`Keep phase ${mergeCallCount} deterministic`],
            slot6_currentActiveFocus: `Advancing phase ${mergeCallCount + 1}`,
            slot7_pendingNextSteps: [`Finish phase ${mergeCallCount + 1}`]
          };

          yield { type: 'text_delta', delta: JSON.stringify(cardPayload) };
          yield {
            type: 'usage',
            usage: { inputTokens: 180, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 90 }
          };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        agentRequests.push(request);
        agentTurn += 1;
        const realisticInputTokens = Math.max(
          100,
          usageEstimator.estimateMessages(request.messages, request.systemPrompt, request.tools)
        );

        if (agentTurn <= 5) {
          yield {
            type: 'tool_call_start',
            index: 0,
            callId: `call_step_${agentTurn}`,
            toolName: 'inspect_step'
          };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({ step: agentTurn, path: `src/step-${agentTurn}.ts` })
          };
          yield { type: 'tool_call_end', index: 0 };
          yield {
            type: 'usage',
            usage: {
              inputTokens: realisticInputTokens,
              cacheReadTokens: 120,
              cacheWriteTokens: 0,
              outputTokens: 40
            }
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }

        yield { type: 'text_delta', delta: 'Completed all 5 steps across multiple compactions.' };
        yield {
          type: 'usage',
          usage: {
            inputTokens: realisticInputTokens,
            cacheReadTokens: 200,
            cacheWriteTokens: 0,
            outputTokens: 30
          }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const inspectTool: SandboxedTool = {
      definition: {
        name: 'inspect_step',
        description: 'Returns substantial step diagnostics to grow active context quickly.',
        inputSchema: {
          type: 'object',
          properties: { step: { type: 'number' }, path: { type: 'string' } }
        },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(args): Promise<ToolExecutionResult> {
        const step = Number(args['step'] ?? 0);
        // ~480 tokens per step so every new turn crosses the 876-token sweet spot
        const body = `Step ${step} analysis block: ${'diagnostic_token_entry '.repeat(90)}`;
        return { ok: true, output: body };
      }
    };

    const trace = new InMemoryStage2Trace();
    const anchors = new InMemoryStage2AnchorStore([
      'Root rule: zero black-box frameworks.',
      'Subdir rule (packages/core): strict ESM NodeNext.'
    ]);

    const rehydratedRequestedPaths: string[] = [];
    const kernel = new NativeRuntimeKernel(
      {
        provider,
        tools: [inspectTool],
        trace,
        anchors,
        knowledgeCatalogSummary: 'KB Collections: architecture-specs (active v5.0)'
      },
      {
        readFileHeader: async (filePath) => {
          rehydratedRequestedPaths.push(filePath);
          return `1: // Re-hydrated header for ${filePath}\n2: export function activeHandler() {}`;
        }
      }
    );

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_stage2',
      agentId: 'agent_stage2',
      runId: 'run_stage2_multi_compact',
      sessionId: 'sess_stage2_multi_compact',
      workspaceRoot: '/workspace/fugue',
      activeSubPath: 'packages/core',
      model: tightModel,
      userPrompt: 'Execute a 5-step long-horizon refactoring without losing constraints.',
      hardConstraints
    })) {
      events.push(env);
    }

    // 1. Triggered >= 3 consecutive Tier-2 compactions with strictly incrementing generations
    const compactedEvents = events.filter((e) => e.payload.type === 'context.compacted');
    expect(compactedEvents.length).toBeGreaterThanOrEqual(3);
    expect(mergeRequests.length).toBe(compactedEvents.length);

    const generations: number[] = [];
    for (const ev of compactedEvents) {
      if (ev.payload.type === 'context.compacted') {
        generations.push(ev.payload.stateCard.compactionGeneration);
      }
    }
    expect(generations).toEqual(generations.map((_, idx) => idx + 1));

    // 2. Final persisted AnchoredStateCard retains Gen 1 early slot4 hypothesis 100% losslessly!
    const persistedCard = await anchors.loadStateCard('proj_stage2', 'sess_stage2_multi_compact');
    expect(persistedCard).toBeDefined();
    expect(persistedCard?.compactionGeneration).toBe(compactedEvents.length);
    expect(persistedCard?.slot4_ruledOutHypothesesAndFixes).toContainEqual(earlyRuledOut);

    // 3. Every agent turn preserved Tier-0 verbatim hard constraints AND intact tool_call/tool_result pairs
    expect(agentRequests.length).toBe(6);
    for (const req of agentRequests) {
      assertToolCallPairsIntact(req.messages);

      const tier0Seg = req.systemSegments?.find((s) => s.id === 'tier0_anchors');
      expect(tier0Seg?.cacheable).toBe(true);
      expect(tier0Seg?.content).toContain(hardConstraints[0] ?? '');
      expect(tier0Seg?.content).toContain(hardConstraints[1] ?? '');
      expect(tier0Seg?.content).toContain('KB Collections: architecture-specs');
      expect(tier0Seg?.content).toContain('Subdir rule (packages/core)');
    }

    // 4. Final agent turn has Segment 3 (Tier-2 state card with early slot4) + Segment 4 (re-hydrated files)
    const lastAgentReq = agentRequests[agentRequests.length - 1];
    const seg3 = lastAgentReq?.systemSegments?.find((s) => s.id === 'tier2_state_card');
    const seg4 = lastAgentReq?.systemSegments?.find((s) => s.id === 'dynamic_tail');
    expect(seg3?.cacheable).toBe(true);
    expect(seg3?.content).toContain('Memory spike during full-corpus scan');
    expect(seg4?.cacheable).toBe(false);
    expect(seg4?.content).toContain('Workspace Re-Hydration');
    expect(rehydratedRequestedPaths.length).toBeGreaterThan(0);

    const terminal = events[events.length - 1]?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
    }
  });

  it('keeps Segments 1–3 100% byte-identical across consecutive non-compacted turns for prompt caching', async () => {
    const roomyModel: ModelProfile = {
      id: 'cache-alignment-model',
      displayName: 'Cache Alignment Model',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 200_000,
      effectiveContextLimit: 200_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };

    const existingCard: AnchoredStateCard = {
      compactionGeneration: 2,
      slot1_goalAndHardConstraintsRef: ['Ship Stage 2 context engine'],
      slot2_architecturalConsensus: ['4-segment prefix cache layout'],
      slot3_modifiedFilesLedger: [
        {
          path: 'packages/core/src/kernel.ts',
          symbolsChanged: ['NativeRuntimeKernel'],
          changeSummary: 'Integrated systemSegments'
        }
      ],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: ['Zero black-box frameworks'],
      slot6_currentActiveFocus: 'Verifying prefix cache determinism',
      slot7_pendingNextSteps: ['Run remote tests']
    };

    const capturedRequests: InferenceRequest[] = [];
    let turn = 0;

    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        capturedRequests.push(request);
        turn += 1;

        if (turn <= 2) {
          yield {
            type: 'tool_call_start',
            index: 0,
            callId: `cache_call_${turn}`,
            toolName: 'noop_read'
          };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }

        yield { type: 'text_delta', delta: 'Prefix stayed byte-identical.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const noopTool: SandboxedTool = {
      definition: {
        name: 'noop_read',
        description: 'Fast read-only probe.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: 'probe ok' };
      }
    };

    const trace = new InMemoryStage2Trace();
    const anchors = new InMemoryStage2AnchorStore(['Rule 1: Keep prefix deterministic.']);
    await anchors.saveStateCard('proj_cache', 'sess_cache', existingCard);

    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [noopTool],
      trace,
      anchors,
      knowledgeCatalogSummary: 'Docs: ARCHITECTURE.md'
    });

    for await (const _env of kernel.runTurnLoop({
      projectId: 'proj_cache',
      agentId: 'agent_cache',
      runId: 'run_cache_1',
      sessionId: 'sess_cache',
      workspaceRoot: '/workspace/cache-demo',
      model: roomyModel,
      userPrompt: 'Check prefix stability across 3 turns.',
      hardConstraints: ['No dynamic timestamps in prefix']
    })) {
      // consume stream
    }

    expect(capturedRequests.length).toBe(3);
    const segsTurn1 = capturedRequests[0]?.systemSegments ?? [];
    const segsTurn2 = capturedRequests[1]?.systemSegments ?? [];
    const segsTurn3 = capturedRequests[2]?.systemSegments ?? [];

    expect(segsTurn1.map((s) => s.id)).toEqual([
      'global_static',
      'tier0_anchors',
      'tier2_state_card'
    ]);
    expect(segsTurn1.every((s) => s.cacheable)).toBe(true);

    // Exact byte-for-byte identity across consecutive non-compacted turns
    for (let i = 0; i < 3; i += 1) {
      expect(segsTurn2[i]?.content).toBe(segsTurn1[i]?.content);
      expect(segsTurn3[i]?.content).toBe(segsTurn1[i]?.content);
    }

    // Also verify mutating Segment 4 (dynamic_tail) leaves Segments 1–3 byte-identical
    const withTailA = assembleContextSegments({
      globalStaticPrompt: 'Static prompt',
      projectRules: ['Rule A'],
      stateCard: existingCard,
      dynamicTailSections: ['Active file A']
    });
    const withTailB = assembleContextSegments({
      globalStaticPrompt: 'Static prompt',
      projectRules: ['Rule A'],
      stateCard: existingCard,
      dynamicTailSections: ['Active file B (updated)']
    });
    expect(withTailA.slice(0, 3)).toEqual(withTailB.slice(0, 3));
    expect(withTailA[3]?.cacheable).toBe(false);
    expect(withTailA[3]?.content).not.toBe(withTailB[3]?.content);
  });

  it('forwards manual /compact focusInstruction via compactSession and safely falls back on non-JSON output', async () => {
    const model: ModelProfile = {
      id: 'compact-focus-model',
      displayName: 'Compact Focus Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };

    const capturedPrompts: string[] = [];
    let shouldReturnMalformed = false;

    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        const firstBlock = request.messages[0]?.blocks[0];
        const userText = firstBlock?.type === 'text' ? firstBlock.text : '';
        capturedPrompts.push(userText);

        if (shouldReturnMalformed) {
          yield { type: 'text_delta', delta: 'Sorry, here is a plain-text summary without JSON.' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        const card: AnchoredStateCard = {
          compactionGeneration: 1,
          slot1_goalAndHardConstraintsRef: ['Migrate OAuth2 PKCE flow'],
          slot2_architecturalConsensus: ['Use S256 code_challenge'],
          slot3_modifiedFilesLedger: [
            {
              path: 'src/auth/pkce.ts',
              symbolsChanged: ['createPkceChallenge'],
              changeSummary: 'Implemented S256 PKCE helper'
            }
          ],
          slot4_ruledOutHypothesesAndFixes: [
            {
              issue: 'Token refresh 400 error',
              failedAttempt: 'Reused expired verifier',
              rootCauseOrResolution: 'Generate fresh verifier per auth flow'
            }
          ],
          slot5_keyUserDirectivesVerbatim: ['Focus on OAuth2 PKCE refresh error codes'],
          slot6_currentActiveFocus: 'OAuth2 PKCE token refresh state machine',
          slot7_pendingNextSteps: ['Add refresh retry tests']
        };
        yield { type: 'text_delta', delta: JSON.stringify(card) };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const trace = new InMemoryStage2Trace();
    const anchors = new InMemoryStage2AnchorStore();
    await anchors.saveGoalAnchor('proj_compact', {
      sessionId: 'sess_compact',
      initialObjectiveVerbatim: 'Implement OAuth2 PKCE authentication',
      hardConstraintsVerbatim: ['Never log refresh tokens'],
      updatedAt: 1
    });

    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [],
      trace,
      anchors
    });

    const conversation: CanonicalMessage[] = [
      { id: 'm1', role: 'user', turnIndex: 0, blocks: [{ type: 'text', text: 'Start OAuth2 PKCE' }], createdAt: 1 },
      {
        id: 'm2',
        role: 'assistant',
        turnIndex: 1,
        blocks: [{ type: 'tool_call', callId: 'c1', toolName: 'edit_file', args: { path: 'src/auth/pkce.ts' } }],
        createdAt: 2
      },
      {
        id: 'm3',
        role: 'tool',
        turnIndex: 1,
        blocks: [{ type: 'tool_result', callId: 'c1', toolName: 'edit_file', content: 'Edited pkce.ts', isError: false }],
        createdAt: 3
      },
      {
        id: 'm4',
        role: 'assistant',
        turnIndex: 2,
        blocks: [{ type: 'text', text: 'Ready to test refresh token flow.' }],
        createdAt: 4
      }
    ];

    const res1 = await kernel.compactSession({
      projectId: 'proj_compact',
      agentId: 'agent_compact',
      runId: 'run_compact_1',
      sessionId: 'sess_compact',
      workspaceRoot: '/workspace/auth',
      model,
      messages: conversation,
      focusInstruction: 'Preserve OAuth2 PKCE token refresh error codes'
    });

    expect(capturedPrompts[0]).toContain('Preserve OAuth2 PKCE token refresh error codes');
    expect(res1.usedFallback).toBe(false);
    expect(res1.stateCard.compactionGeneration).toBe(1);
    expect(res1.event.payload.type).toBe('context.compacted');
    expect(trace.events.length).toBe(1);

    // Second manual compaction where provider outputs malformed non-JSON -> fallback keeps Gen 1 slots intact!
    shouldReturnMalformed = true;
    const res2 = await kernel.compactSession({
      projectId: 'proj_compact',
      agentId: 'agent_compact',
      runId: 'run_compact_2',
      sessionId: 'sess_compact',
      workspaceRoot: '/workspace/auth',
      model,
      messages: [
        ...res1.retainedMessages,
        { id: 'm5', role: 'user', turnIndex: 3, blocks: [{ type: 'text', text: 'Keep strict audit logs' }], createdAt: 5 }
      ],
      focusInstruction: 'Keep strict audit logging notes'
    });

    expect(res2.usedFallback).toBe(true);
    expect(res2.stateCard.compactionGeneration).toBe(2);
    expect(res2.stateCard.slot3_modifiedFilesLedger.some((f) => f.path === 'src/auth/pkce.ts')).toBe(
      true
    );
    expect(res2.stateCard.slot4_ruledOutHypothesesAndFixes.length).toBe(1);
    expect(res2.stateCard.slot6_currentActiveFocus).toContain('Keep strict audit logging notes');
  });

  it('runs PostToolVerificationHook after edit_file and injects compiler diagnostics so the model self-repairs on next turn', async () => {
    const model: ModelProfile = {
      id: 'hook-self-repair-model',
      displayName: 'Hook Self-Repair Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };

    let currentFileContent = 'export function double(n: number): number { return n * 2; }';
    const editTool: SandboxedTool = {
      definition: {
        name: 'edit_file',
        description: 'Applies code replacement.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute(args): Promise<ToolExecutionResult> {
        currentFileContent = String(args['replacement'] ?? '');
        return { ok: true, output: `Edited "${String(args['path'] ?? '')}" successfully.` };
      }
    };

    let hookInvocations = 0;
    const tscVerificationHook: PostToolVerificationHook = {
      name: 'tsc-typecheck',
      shouldRun(toolName, _args, result) {
        return toolName === 'edit_file' && result.ok;
      },
      async run(_ctx, _toolName, args) {
        hookInvocations += 1;
        if (currentFileContent.includes('return "bad"')) {
          return {
            hookName: 'tsc-typecheck',
            ok: false,
            diagnostics: `${String(args['path'] ?? '')}(1,43): error TS2322: Type 'string' is not assignable to type 'number'.`,
            durationMs: 38
          };
        }
        return {
          hookName: 'tsc-typecheck',
          ok: true,
          diagnostics: '',
          durationMs: 24
        };
      }
    };

    const requests: InferenceRequest[] = [];
    let turn = 0;
    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        requests.push(request);
        turn += 1;

        if (turn === 1) {
          yield {
            type: 'tool_call_start',
            index: 0,
            callId: 'edit_broken',
            toolName: 'edit_file'
          };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'src/math.ts',
              replacement: 'export function double(n: number): number { return "bad"; }'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }

        if (turn === 2) {
          yield {
            type: 'tool_call_start',
            index: 0,
            callId: 'edit_fixed',
            toolName: 'edit_file'
          };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'src/math.ts',
              replacement: 'export function double(n: number): number { return n * 2; }'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }

        yield { type: 'text_delta', delta: 'Fixed TS2322 and typecheck passed.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const trace = new InMemoryStage2Trace();
    const anchors = new InMemoryStage2AnchorStore();
    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [editTool],
      trace,
      anchors,
      verificationHooks: [tscVerificationHook]
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_hook',
      agentId: 'agent_hook',
      runId: 'run_hook_1',
      workspaceRoot: '/workspace/hook-demo',
      model,
      userPrompt: 'Update double() in src/math.ts safely.'
    })) {
      events.push(env);
    }

    expect(hookInvocations).toBe(2);
    expect(currentFileContent).toBe('export function double(n: number): number { return n * 2; }');

    // Turn 2 received the deterministic TS2322 compiler diagnostic appended to Turn 1's tool_result
    const turn2ToolMsg = requests[1]?.messages.find((m) => m.role === 'tool');
    const turn2ToolResults = (turn2ToolMsg?.blocks ?? []).filter(
      (b): b is ToolResultContentBlock => b.type === 'tool_result'
    );
    expect(turn2ToolResults[0]?.content).toContain('POST-TOOL VERIFICATION FAILED');
    expect(turn2ToolResults[0]?.content).toContain('tsc-typecheck');
    expect(turn2ToolResults[0]?.content).toContain('TS2322');

    // Turn 3's tool_result has NO verification failure after the model fixed the type error
    const turn3ToolMsgs = (requests[2]?.messages ?? []).filter((m) => m.role === 'tool');
    const secondToolResult = (turn3ToolMsgs[1]?.blocks ?? []).find(
      (b): b is ToolResultContentBlock => b.type === 'tool_result'
    );
    expect(secondToolResult?.content).not.toContain('POST-TOOL VERIFICATION FAILED');

    const terminal = events[events.length - 1]?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
    }
  });

  it('falls back to Tier-2 emergency compaction on ContextOverflowError when no large unarchived outputs exist', async () => {
    const model: ModelProfile = {
      id: 'overflow-tier2-model',
      displayName: 'Overflow Tier-2 Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };

    let threwOverflow = false;
    let agentTurn = 0;

    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        const isMergerCall =
          request.tools.length === 0 &&
          (request.systemPrompt?.includes('Tier-2 Incremental State Card Merger') ?? false);
        if (isMergerCall) {
          const card: AnchoredStateCard = {
            compactionGeneration: 1,
            slot1_goalAndHardConstraintsRef: ['Recover from HTTP 413'],
            slot2_architecturalConsensus: [],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'Resuming after overflow',
            slot7_pendingNextSteps: ['Finish answer']
          };
          yield { type: 'text_delta', delta: JSON.stringify(card) };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        agentTurn += 1;
        if (agentTurn === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'small_1', toolName: 'small_tool' };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }

        if (!threwOverflow) {
          threwOverflow = true;
          throw new ContextOverflowError('context_length_exceeded', 413, '{"error":"overflow"}');
        }

        yield { type: 'text_delta', delta: 'Recovered cleanly via Tier-2 emergency compaction.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const smallTool: SandboxedTool = {
      definition: {
        name: 'small_tool',
        description: 'Returns tiny output (below Tier-1 archive threshold).',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: 'tiny output' };
      }
    };

    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [smallTool],
      trace: new InMemoryStage2Trace(),
      anchors: new InMemoryStage2AnchorStore()
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_t3',
      agentId: 'agent_t3',
      runId: 'run_t3',
      workspaceRoot: '/workspace/t3',
      model,
      userPrompt: 'Test Tier-3 -> Tier-2 healing'
    })) {
      events.push(env);
    }

    expect(events.some((e) => e.payload.type === 'context.compacted')).toBe(true);
    expect(events.some((e) => e.payload.type === 'context.healed')).toBe(true);
    const terminal = events[events.length - 1]?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
    }
  });

  it('preserves canonicalMessages losslessly across Big -> Small -> Small -> Big model switches with cached projection reuse and origin metadata', async () => {
    const bigModel: ModelProfile = {
      id: 'big-512k',
      displayName: 'Big 512K',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 512_000,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: true, vision: false, promptCaching: true }
    };

    const smallModel: ModelProfile = {
      id: 'small-tight',
      displayName: 'Small Tight',
      provider: 'gemini',
      dialect: 'gemini-native',
      maxContextWindow: 8_192,
      effectiveContextLimit: 2_200,
      maxOutputTokens: 1_024,
      capabilities: { tools: true, thinking: true, vision: false, promptCaching: true }
    };

    const recordedAgentRequests: InferenceRequest[] = [];
    let mergerCalls = 0;

    const makeProvider = (family: ModelProfile['provider'], replyText: string): ModelProviderAdapter => ({
      family,
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        const isMergerCall =
          request.tools.length === 0 &&
          (request.systemPrompt?.includes('Tier-2 Incremental State Card Merger') ?? false);
        if (isMergerCall) {
          mergerCalls += 1;
          const card: AnchoredStateCard = {
            compactionGeneration: mergerCalls,
            slot1_goalAndHardConstraintsRef: ['Preserve TOPIC_A_ALPHA_777'],
            slot2_architecturalConsensus: ['Non-destructive projection'],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: ['TOPIC_A_ALPHA_777'],
            slot6_currentActiveFocus: 'Small-model projected view',
            slot7_pendingNextSteps: ['Switch back to Big model']
          };
          yield { type: 'text_delta', delta: JSON.stringify(card) };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        recordedAgentRequests.push(request);
        yield { type: 'thinking_delta', delta: `Reasoning from ${request.model.id}` };
        yield { type: 'text_delta', delta: replyText };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    });

    const anchors = new InMemoryStage2AnchorStore();
    const projectionCache = new SessionProjectionCache();
    let canonicalLedger: CanonicalMessage[] = [
      {
        id: 'seed_u1',
        role: 'user',
        turnIndex: 1,
        blocks: [{ type: 'text', text: `TOPIC_A_ALPHA_777 ${'historical_context_chunk '.repeat(120)}` }],
        createdAt: 10
      },
      {
        id: 'seed_a1',
        role: 'assistant',
        turnIndex: 1,
        originProvider: 'anthropic',
        originModelId: bigModel.id,
        blocks: [{ type: 'text', text: `Acknowledged TOPIC_A_ALPHA_777 ${'detailed_design_notes '.repeat(120)}` }],
        createdAt: 11
      },
      {
        id: 'seed_u2',
        role: 'user',
        turnIndex: 2,
        blocks: [{ type: 'text', text: `Topic B details ${'more_context_tokens '.repeat(100)}` }],
        createdAt: 12
      },
      {
        id: 'seed_a2',
        role: 'assistant',
        turnIndex: 2,
        originProvider: 'anthropic',
        originModelId: bigModel.id,
        blocks: [{ type: 'text', text: 'Topic B summary ready.' }],
        createdAt: 13
      }
    ];

    const runOne = async (
      model: ModelProfile,
      runId: string,
      prompt: string,
      replyText: string
    ): Promise<EventEnvelope[]> => {
      const kernel = new NativeRuntimeKernel(
        {
          provider: makeProvider(model.provider, replyText),
          tools: [],
          trace: new InMemoryStage2Trace(),
          anchors
        },
        { projectionCache }
      );
      const out: EventEnvelope[] = [];
      for await (const env of kernel.runTurnLoop({
        projectId: 'proj_proj',
        agentId: 'agent_proj',
        runId,
        sessionId: 'sess_proj',
        workspaceRoot: '/workspace/proj',
        model,
        userPrompt: prompt,
        initialMessages: canonicalLedger,
        onMessagesUpdated: (msgs) => {
          canonicalLedger = [...msgs];
        }
      })) {
        out.push(env);
      }
      return out;
    };

    // 1. Switch Big -> Small: triggers compacted projection WITHOUT deleting canonicalLedger
    const smallEvents1 = await runOne(
      smallModel,
      'run_small_1',
      'Work on small model turn 1',
      'SMALL_MODEL_TURN_888'
    );
    expect(mergerCalls).toBe(1);
    const smallReq1 = smallEvents1.find((e) => e.payload.type === 'turn.llm_request');
    expect(
      smallReq1?.payload.type === 'turn.llm_request' &&
        smallReq1.payload.projection?.isCompactedProjection
    ).toBe(true);
    expect(canonicalLedger.some((m) => m.id === 'seed_u1')).toBe(true);
    const smallAsst = canonicalLedger.find(
      (m) => m.role === 'assistant' && m.originModelId === smallModel.id
    );
    expect(smallAsst?.originProvider).toBe('gemini');
    expect(
      smallAsst?.blocks.some((b) => b.type === 'thinking' && b.originProvider === 'gemini')
    ).toBe(true);

    // 2. Consecutive Small turn reuses cached projection with ZERO extra LLM compaction
    const smallEvents2 = await runOne(
      smallModel,
      'run_small_2',
      'Quick follow-up on small',
      'SMALL_FOLLOWUP_OK'
    );
    expect(mergerCalls).toBe(1);
    const smallReq2 = smallEvents2.find((e) => e.payload.type === 'turn.llm_request');
    expect(
      smallReq2?.payload.type === 'turn.llm_request' &&
        smallReq2.payload.projection?.isCompactedProjection
    ).toBe(true);

    // 3. Switch Small -> Big: restores FULL verbatim canonical ledger (both TOPIC_A_ALPHA_777 and SMALL_MODEL_TURN_888!)
    const bigEvents = await runOne(
      bigModel,
      'run_big_back',
      'Recall everything on big model',
      'Restored full history.'
    );
    expect(mergerCalls).toBe(1);
    const bigReqEnv = bigEvents.find((e) => e.payload.type === 'turn.llm_request');
    expect(
      bigReqEnv?.payload.type === 'turn.llm_request' &&
        bigReqEnv.payload.projection?.isCompactedProjection
    ).toBe(false);
    const bigInferenceReq = recordedAgentRequests[recordedAgentRequests.length - 1]!;
    const serializedBig = JSON.stringify(bigInferenceReq.messages);
    expect(serializedBig).toContain('TOPIC_A_ALPHA_777');
    expect(serializedBig).toContain('SMALL_MODEL_TURN_888');
    expect(serializedBig).toContain('SMALL_FOLLOWUP_OK');
    expect(bigInferenceReq.systemSegments?.some((s) => s.id === 'tier2_state_card')).toBe(false);
  });

  it('persists content-addressed Structured Tool Clue-Stubs with SHA-256 dedup and bounded LRU eviction', () => {
    const tempArtifactDir = mkdtempSync(path.join(tmpdir(), 'fugue-artifact-lru-'));
    try {
      const payloadA = `Header line for src/kernel.ts\n${'content_line_alpha '.repeat(200)}`;
      const clue1 = buildStructuredToolClueStub({
        block: {
          type: 'tool_result',
          callId: 'c_1',
          toolName: 'read_file',
          content: payloadA,
          isError: false
        },
        artifactDir: tempArtifactDir,
        toolArgs: { path: 'src/kernel.ts' },
        maxFiles: 3
      });
      const clue2 = buildStructuredToolClueStub({
        block: {
          type: 'tool_result',
          callId: 'c_2',
          toolName: 'read_file',
          content: payloadA,
          isError: false
        },
        artifactDir: tempArtifactDir,
        toolArgs: { path: 'src/kernel.ts' },
        maxFiles: 3
      });

      expect(clue1.stub.startsWith(TOOL_CLUE_STUB_PREFIX)).toBe(true);
      expect(clue1.stub).toContain('read_file');
      expect(clue1.stub).toContain('target=src/kernel.ts');
      expect(clue1.stub).toContain(`chars=${payloadA.length}`);
      expect(clue1.stub).toContain(`artifact=${clue1.artifactId}`);
      expect(clue1.artifactId).toBe(clue2.artifactId);

      const loaded = readArtifactById([tempArtifactDir], clue1.artifactId);
      expect(loaded?.content).toBe(payloadA);

      // Write 4 more distinct artifacts with maxFiles=3 -> bounded LRU keeps at most 3 files
      for (let i = 0; i < 4; i += 1) {
        persistContentAddressedArtifact({
          artifactDir: tempArtifactDir,
          content: `distinct-payload-${i}-${'x'.repeat(256)}`,
          maxFiles: 3
        });
      }
      const remaining = readdirSync(tempArtifactDir);
      expect(remaining.length).toBeLessThanOrEqual(3);
    } finally {
      rmSync(tempArtifactDir, { recursive: true, force: true });
    }
  });

  it('P1-5: post-restart auto-compaction with empty SessionProjectionCache preserves prior Gen-2 StateCard generations & slots', async () => {
    const tightModel: ModelProfile = {
      id: 'tight-restart-model',
      displayName: 'Tight Restart Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 1_200,
      effectiveContextLimit: 1_200,
      maxOutputTokens: 200,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false }
    };

    const persistedGen2Card: AnchoredStateCard = {
      compactionGeneration: 2,
      coveredThroughTurn: 3,
      topicCue: 'Prior Gen-2 topic',
      slot1_goalAndHardConstraintsRef: ['Ship restart-safe compaction'],
      slot2_architecturalConsensus: ['Locked Gen-2 architectural consensus'],
      slot3_modifiedFilesLedger: [
        {
          path: 'packages/core/src/kernel/compaction-driver.ts',
          symbolsChanged: ['prepareTurnContextProjection'],
          changeSummary: 'Separated persistedStateCard from baseUnscopedStateCard'
        }
      ],
      slot4_ruledOutHypothesesAndFixes: [
        {
          issue: 'Gen-2 stale cache bug',
          failedAttempt: 'Dropped covered card on restart',
          rootCauseOrResolution: 'Pass persistedStateCard as previousCard'
        }
      ],
      slot5_keyUserDirectivesVerbatim: ['Never drop prior compaction generations'],
      slot6_currentActiveFocus: 'Post-restart recovery',
      slot7_pendingNextSteps: ['Run Gen-3 compaction']
    };

    const anchors = new InMemoryStage2AnchorStore([]);
    await anchors.saveStateCard('proj_restart', 'sess_restart', persistedGen2Card);

    const priorMessages: CanonicalMessage[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `restart_msg_${idx}`,
      role: idx % 2 === 0 ? 'user' : 'assistant',
      turnIndex: Math.floor(idx / 2) + 1,
      createdAt: 1_000 + idx * 10,
      blocks: [
        {
          type: 'text',
          text: `Historical turn ${idx + 1}: ${'Detailed engineering discussion payload '.repeat(22)}`
        }
      ]
    }));

    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        yield { type: 'text_delta', delta: 'Compacted cleanly after restart.' };
        yield {
          type: 'usage',
          usage: { inputTokens: 150, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    // Fresh kernel with brand-new empty SessionProjectionCache simulating daemon restart
    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [],
      trace: new InMemoryStage2Trace(),
      anchors
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_restart',
      agentId: 'agent_restart',
      runId: 'run_restart_1',
      sessionId: 'sess_restart',
      workspaceRoot: '/workspace/restart-demo',
      model: tightModel,
      initialMessages: priorMessages,
      userPrompt: 'Continue post-restart task and trigger auto-compaction cleanly.'
    })) {
      events.push(env);
    }

    const compactedEv = events.find((e) => e.payload.type === 'context.compacted');
    expect(compactedEv?.payload.type).toBe('context.compacted');
    if (compactedEv?.payload.type === 'context.compacted') {
      expect(compactedEv.payload.previousStateCard?.compactionGeneration).toBe(2);
      expect(compactedEv.payload.stateCard.compactionGeneration).toBe(3);
      expect(compactedEv.payload.stateCard.slot2_architecturalConsensus).toContain(
        'Locked Gen-2 architectural consensus'
      );
      expect(
        compactedEv.payload.stateCard.slot4_ruledOutHypothesesAndFixes.some(
          (e) => e.issue === 'Gen-2 stale cache bug'
        )
      ).toBe(true);
    }
  });

  it('P1-1 (Round 3): post-restart Tier-3 ContextOverflowError heal preserves prior persisted Gen-2 StateCard when proactive compaction did not trigger', async () => {
    const roomyModel: ModelProfile = {
      id: 'roomy-overflow-model',
      displayName: 'Roomy Overflow Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false }
    };

    const persistedGen2Card: AnchoredStateCard = {
      compactionGeneration: 2,
      coveredThroughTurn: 3,
      topicCue: 'Prior Gen-2 overflow topic',
      slot1_goalAndHardConstraintsRef: ['Ship Tier-3 restart-safe overflow heal'],
      slot2_architecturalConsensus: ['Locked Gen-2 overflow consensus'],
      slot3_modifiedFilesLedger: [
        {
          path: 'packages/core/src/kernel/overflow-healer.ts',
          symbolsChanged: ['attemptContextOverflowHeal'],
          changeSummary: 'Preserve persistedStateCard on post-restart overflow'
        }
      ],
      slot4_ruledOutHypothesesAndFixes: [
        {
          issue: 'Gen-2 overflow bug',
          failedAttempt: 'Passed undefined previousCard on overflow',
          rootCauseOrResolution: 'Fallback to params.persistedStateCard'
        }
      ],
      slot5_keyUserDirectivesVerbatim: ['Preserve Gen-2 across emergency overflow'],
      slot6_currentActiveFocus: 'Post-restart overflow recovery',
      slot7_pendingNextSteps: ['Heal to Gen 3']
    };

    const anchors = new InMemoryStage2AnchorStore([]);
    await anchors.saveStateCard('proj_ovf', 'sess_ovf', persistedGen2Card);

    const priorMessages: CanonicalMessage[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `ovf_msg_${idx}`,
      role: idx % 2 === 0 ? 'user' : 'assistant',
      turnIndex: Math.floor(idx / 2) + 1,
      createdAt: 2_000 + idx * 10,
      blocks: [{ type: 'text', text: `History message ${idx + 1}: ${'context payload '.repeat(12)}` }]
    }));

    let providerCalls = 0;
    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        providerCalls += 1;
        if (providerCalls === 1) {
          throw new ContextOverflowError(
            'Simulated upstream HTTP 400 context_length_exceeded',
            400,
            '{"error":"context_length_exceeded"}'
          );
        }
        yield { type: 'text_delta', delta: 'Recovered after Tier-3 overflow heal.' };
        yield {
          type: 'usage',
          usage: { inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const kernel = new NativeRuntimeKernel({
      provider,
      tools: [],
      trace: new InMemoryStage2Trace(),
      anchors
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop({
      projectId: 'proj_ovf',
      agentId: 'agent_ovf',
      runId: 'run_ovf_1',
      sessionId: 'sess_ovf',
      workspaceRoot: '/workspace/ovf-demo',
      model: roomyModel,
      initialMessages: priorMessages,
      userPrompt: 'Trigger unexpected upstream ContextOverflowError right after restart.'
    })) {
      events.push(env);
    }

    // 1 initial overflow + 1 Tier-3 StateCard merger call + 1 healed retry
    expect(providerCalls).toBe(3);
    const compactedEv = events.find((e) => e.payload.type === 'context.compacted');
    expect(compactedEv?.payload.type).toBe('context.compacted');
    if (compactedEv?.payload.type === 'context.compacted') {
      expect(compactedEv.payload.previousStateCard?.compactionGeneration).toBe(2);
      expect(compactedEv.payload.stateCard.compactionGeneration).toBe(3);
      expect(compactedEv.payload.stateCard.slot2_architecturalConsensus).toContain(
        'Locked Gen-2 overflow consensus'
      );
      expect(
        compactedEv.payload.stateCard.slot4_ruledOutHypothesesAndFixes.some(
          (e) => e.issue === 'Gen-2 overflow bug'
        )
      ).toBe(true);
    }
  });
});
