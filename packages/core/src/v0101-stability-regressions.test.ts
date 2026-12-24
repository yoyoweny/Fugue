import type {
  AnchoredStateCard,
  CanonicalMessage,
  EventEnvelope,
  InferenceRequest,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  Tier0AnchorStore
} from '@fugue/protocol';
import { describe, expect, it, vi } from 'vitest';
import { SessionProjectionCache } from './context/projection-cache.js';
import { NativeRuntimeKernel } from './kernel.js';

describe('v0.10.1 core stability regressions', () => {
  it('QA-P1-05: 200-turn isolated session (disableSharedStateCard=true) reuses isolatedProjectionCache instead of compacting every turn and writes 0 shared anchors', async () => {
    let totalLlmCalls = 0;
    let compactionCalls = 0;

    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        totalLlmCalls += 1;
        const isCompactionCall =
          req.messages.length === 1 && req.messages[0]?.id.startsWith('tier2_merge_gen_');
        if (isCompactionCall) {
          compactionCalls += 1;
          const card: AnchoredStateCard = {
            compactionGeneration: compactionCalls,
            slot1_goalAndHardConstraintsRef: ['Isolated long session goal'],
            slot2_architecturalConsensus: ['Keep isolated cache warm'],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: `Compaction generation ${compactionCalls}`,
            slot7_pendingNextSteps: ['Continue conversation']
          };
          yield { type: 'text_delta', delta: JSON.stringify(card) };
          yield {
            type: 'usage',
            usage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 80 }
          };
          yield {
            type: 'done',
            stopReason: 'end_turn'
          };
          return;
        }
        yield {
          type: 'text_delta',
          delta: `Reply payload ${'x'.repeat(240)}`
        };
        yield {
          type: 'usage',
          usage: { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 60 }
        };
        yield {
          type: 'done',
          stopReason: 'end_turn'
        };
      }
    };

    const loadStateCard = vi.fn(async () => ({
      compactionGeneration: 99,
      slot1_goalAndHardConstraintsRef: ['SHARED_CARD_SHOULD_NOT_BE_LOADED'],
      slot2_architecturalConsensus: [],
      slot3_modifiedFilesLedger: [],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: [],
      slot6_currentActiveFocus: 'SHARED_CARD_SECRET',
      slot7_pendingNextSteps: []
    }));
    const saveStateCard = vi.fn(async () => {});
    const loadGoalAnchor = vi.fn(async () => undefined);
    const saveGoalAnchor = vi.fn(async () => {});

    const anchors: Tier0AnchorStore = {
      loadGoalAnchor,
      saveGoalAnchor,
      loadStateCard,
      saveStateCard
    };

    const smallModel: ModelProfile = {
      id: 'isolated-long-model',
      displayName: 'Isolated Long Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 6_000,
      effectiveContextLimit: 4_000,
      maxOutputTokens: 512,
      capabilities: { tools: false, thinking: false, vision: false, promptCaching: false }
    };

    const sharedCache = new SessionProjectionCache();
    const isolatedCache = new SessionProjectionCache();
    const kernel = new NativeRuntimeKernel(
      {
        provider,
        tools: [],
        trace: { appendEvent: async () => {}, appendRawRecord: async () => {} },
        anchors
      },
      { projectionCache: sharedCache }
    );

    let history: CanonicalMessage[] = [];
    let compactedEvents = 0;

    for (let turn = 1; turn <= 200; turn += 1) {
      const events: EventEnvelope[] = [];
      for await (const ev of kernel.runTurnLoop({
        projectId: 'p-iso',
        agentId: 'ag-iso',
        runId: `run-${turn}`,
        sessionId: 'ag-iso',
        workspaceRoot: '/var/tmp/fugue-iso-ws',
        model: smallModel,
        userPrompt: `Turn ${turn}: ${'payload '.repeat(30)}`,
        initialMessages: history,
        projectionCache: sharedCache,
        isolatedProjectionCache: isolatedCache,
        disableSharedStateCard: true,
        onMessagesUpdated: (msgs) => {
          history = [...msgs];
        }
      })) {
        events.push(ev);
        if (ev.payload.type === 'context.compacted') {
          compactedEvents += 1;
        }
      }
      expect(events.some((e) => e.payload.type === 'run.finished')).toBe(true);
    }

    // Without isolatedProjectionCache reuse, 200 turns with a 4000-token window compacts ~160+ times.
    // With isolatedProjectionCache reuse, compaction triggers ONLY when the tail overflows!
    expect(compactedEvents).toBeGreaterThan(0);
    expect(compactedEvents).toBeLessThanOrEqual(25);
    expect(compactionCalls).toBe(compactedEvents);
    expect(totalLlmCalls).toBe(200 + compactionCalls);

    // Zero leakage to shared anchors OR shared projectionCache!
    expect(loadStateCard).not.toHaveBeenCalled();
    expect(saveStateCard).not.toHaveBeenCalled();
    expect(loadGoalAnchor).not.toHaveBeenCalled();
    expect(saveGoalAnchor).not.toHaveBeenCalled();
    expect(sharedCache.hasAny('ag-iso')).toBe(false);
    expect(isolatedCache.hasAny('ag-iso')).toBe(true);
  });
});
