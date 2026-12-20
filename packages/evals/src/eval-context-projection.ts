import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  archiveColdToolOutputs,
  computeClearanceCacheScope,
  NativeRuntimeKernel,
  SessionProjectionCache,
  TOOL_CLUE_STUB_PREFIX
} from '@fugue/core';
import { createRecallSessionHistoryTool } from '@fugue/orchestrator';
import type {
  CanonicalMessage,
  InferenceRequest,
  ModelProviderAdapter,
  ProviderStreamChunk,
  ToolExecutionContext
} from '@fugue/protocol';
import { FileTier0AnchorStore, JsonlTraceRecorder } from '@fugue/trace';
import { buildEvalModelProfile, withTempEvalDir } from './helpers.js';
import type { EvalCaseResult } from './types.js';

/**
 * Suite (a): Big -> Small -> Big context projection fidelity & `[Tool Clue]` cold artifact recall.
 */
export async function runContextProjectionAndRecallEval(): Promise<EvalCaseResult> {
  const startedAt = performance.now();
  return withTempEvalDir('fugue-eval-projection-', async (rootDir) => {
    const workspaceDir = join(rootDir, 'workspace');
    const artifactDir = join(rootDir, 'artifacts');
    const snapshotDir = join(rootDir, 'snapshots');
    const traceDir = join(rootDir, 'traces');
    const anchorDir = join(rootDir, 'anchors');
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(artifactDir, { recursive: true });
    await mkdir(snapshotDir, { recursive: true });
    let assertions = 0;

    const capturedRequests: InferenceRequest[] = [];
    const mockProvider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        const flatSystem = [
          request.systemPrompt ?? '',
          ...(request.systemSegments?.map((s) => s.content) ?? [])
        ].join('\n');
        const isMergerCall =
          flatSystem.includes('slot2_architecturalConsensus') ||
          flatSystem.includes('AnchoredStateCard') ||
          flatSystem.includes('JSON compaction extractor');
        if (!isMergerCall) {
          capturedRequests.push(request);
        }
        const replyText = isMergerCall
          ? JSON.stringify({
              slot2_architecturalConsensus: ['Seeded early architectural needle'],
              slot3_modifiedFilesLedger: [],
              slot4_unresolvedIssuesAndNextSteps: ['Verify Big->Small->Big recall'],
              slot5_rehydratedFileRefs: []
            })
          : 'Turn acknowledged.';
        yield { type: 'text_delta', delta: replyText };
        yield {
          type: 'usage',
          usage: {
            inputTokens: 512,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 24
          }
        };
        yield {
          type: 'done',
          stopReason: 'end_turn'
        };
      }
    };

    const bigModel = buildEvalModelProfile('eval-big-256k', 256_000, 8_192);
    // Keep effectiveContextLimit tightly bounded so multi-KB early history triggers Tier-2 projection on Small.
    const smallModel = buildEvalModelProfile('eval-small-8k', 8_192, 1_024);

    const projectionCache = new SessionProjectionCache();
    const anchors = new FileTier0AnchorStore(anchorDir);
    const trace = new JsonlTraceRecorder(traceDir);

    const earlyNeedle = 'NEEDLE-ALPHA-7391-CANONICAL-VERBATIM';
    const coldArtifactNeedle = 'ARTIFACT-OMEGA-4829-EXACT-PAYLOAD';
    const paddingParagraph =
      'Context window pressure filler segment for Tier-2 projection verification. '.repeat(85);

    let canonicalLedger: CanonicalMessage[] = [];
    for (let i = 1; i <= 6; i += 1) {
      canonicalLedger.push({
        id: `m-user-${i}`,
        role: 'user',
        turnIndex: i,
        createdAt: 1_000 + i * 10,
        blocks: [
          {
            type: 'text',
            text:
              i === 1
                ? `Initial architecture spec (${earlyNeedle}):\n${paddingParagraph}`
                : `Follow-up engineering note #${i}:\n${paddingParagraph}`
          }
        ]
      });
      canonicalLedger.push({
        id: `m-asst-${i}`,
        role: 'assistant',
        turnIndex: i,
        createdAt: 1_005 + i * 10,
        blocks: [
          {
            type: 'text',
            text: `Recorded engineering note #${i}.\n${paddingParagraph}`
          }
        ]
      });
    }

    const kernel = new NativeRuntimeKernel(
      {
        provider: mockProvider,
        tools: [],
        anchors,
        trace
      },
      {
        projectionCache,
        artifactDir,
        snapshotDir
      }
    );

    // 1. Run on Small model -> triggers Tier-2 window-scoped projection without mutating canonicalLedger
    for await (const _env of kernel.runTurnLoop({
      projectId: 'proj-eval',
      agentId: 'agent-eval',
      sessionId: 'sess-eval-1',
      runId: 'run-small-1',
      workspaceRoot: workspaceDir,
      userPrompt: 'Summarize active progress under tight context window.',
      model: smallModel,
      initialMessages: canonicalLedger,
      projectionCache,
      onMessagesUpdated: (msgs) => {
        canonicalLedger = [...msgs];
      }
    })) {
      // consume stream
    }

    const cachedSmallProjection = projectionCache.get(
      'sess-eval-1',
      smallModel.effectiveContextLimit,
      computeClearanceCacheScope(smallModel.trustDomain)
    );
    if (!cachedSmallProjection) {
      throw new Error('Expected SessionProjectionCache to store Tier-2 projection for Small model.');
    }
    assertions += 1;

    const smallTurnReq = capturedRequests[capturedRequests.length - 1];
    if (!smallTurnReq) {
      throw new Error('Expected outbound provider request on Small model turn.');
    }
    const smallSerialized = JSON.stringify(smallTurnReq.messages);
    if (smallSerialized.includes(earlyNeedle)) {
      throw new Error('Expected Small model projection to compress covered early prefix turns.');
    }
    assertions += 1;

    // 2. Switch back to Big model -> canonical early turn with NEEDLE-ALPHA-7391 MUST reappear verbatim!
    for await (const _env of kernel.runTurnLoop({
      projectId: 'proj-eval',
      agentId: 'agent-eval',
      sessionId: 'sess-eval-1',
      runId: 'run-big-2',
      workspaceRoot: workspaceDir,
      userPrompt: 'Verify earliest architectural needle verbatim on Big model.',
      model: bigModel,
      initialMessages: canonicalLedger,
      projectionCache,
      onMessagesUpdated: (msgs) => {
        canonicalLedger = [...msgs];
      }
    })) {
      // consume stream
    }

    const bigTurnReq = capturedRequests[capturedRequests.length - 1];
    if (!bigTurnReq) {
      throw new Error('Expected outbound provider request on Big model turn.');
    }
    const bigSerialized = JSON.stringify(bigTurnReq.messages);
    if (!bigSerialized.includes(earlyNeedle)) {
      throw new Error(
        'Big->Small->Big regression: early canonical needle was lost after Small projection!'
      );
    }
    assertions += 1;

    // 3. Verify Tier-1 cold tool archival -> `[Tool Clue | ... artifact=<id>]` -> exact recall via recall_session_history
    const largeToolPayload = [
      '=== DIAGNOSTIC TRACE HEADER ===',
      coldArtifactNeedle,
      'line-detail: '.repeat(120)
    ].join('\n');

    const toolMessages: CanonicalMessage[] = [
      {
        id: 't-asst-call',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 100,
        blocks: [
          {
            type: 'tool_call',
            callId: 'call_diag_1',
            toolName: 'read_file',
            args: { path: 'diagnostics/report.log' }
          }
        ]
      },
      {
        id: 't-tool-res',
        role: 'tool',
        turnIndex: 1,
        createdAt: 101,
        blocks: [
          {
            type: 'tool_result',
            callId: 'call_diag_1',
            toolName: 'read_file',
            content: largeToolPayload,
            isError: false
          }
        ]
      },
      ...Array.from({ length: 6 }, (_, idx): CanonicalMessage => ({
        id: `t-tail-${idx}`,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        turnIndex: idx + 2,
        createdAt: 200 + idx,
        blocks: [{ type: 'text', text: `Subsequent turn ${idx}` }]
      }))
    ];

    const archiveResult = archiveColdToolOutputs(toolMessages, 8, 3, 256, artifactDir);
    if (archiveResult.archivedCallIds.length !== 1) {
      throw new Error(
        `Expected 1 archived cold tool output, got ${archiveResult.archivedCallIds.length}.`
      );
    }
    assertions += 1;

    const stubBlock = toolMessages[1]?.blocks[0];
    if (
      !stubBlock ||
      stubBlock.type !== 'tool_result' ||
      !stubBlock.content.startsWith(TOOL_CLUE_STUB_PREFIX)
    ) {
      throw new Error('Expected archived tool_result to start with [Tool Clue | prefix.');
    }
    const artifactMatch = /artifact=([0-9a-f]{16})/.exec(stubBlock.content);
    if (!artifactMatch?.[1]) {
      throw new Error(`Expected 16-hex artifact ID in Tool Clue stub: ${stubBlock.content}`);
    }
    const artifactId = artifactMatch[1];
    assertions += 1;

    const recallTool = createRecallSessionHistoryTool({
      getArtifactDirs: () => [artifactDir],
      getMessages: () => canonicalLedger
    });
    const toolCtx: ToolExecutionContext = {
      projectId: 'proj-eval',
      agentId: 'agent-eval',
      runId: 'run-recall',
      workspaceRoot: workspaceDir,
      artifactDir,
      snapshotDir
    };

    const recalledArtifact = await recallTool.execute({ artifactId }, toolCtx);
    if (!recalledArtifact.ok || !recalledArtifact.output.includes(coldArtifactNeedle)) {
      throw new Error('recall_session_history failed to recover cold artifact payload verbatim.');
    }
    assertions += 1;

    const recalledMessages = await recallTool.execute({ query: 'NEEDLE-ALPHA-7391' }, toolCtx);
    if (!recalledMessages.ok || !recalledMessages.output.includes(earlyNeedle)) {
      throw new Error('recall_session_history failed to search canonical message ledger.');
    }
    assertions += 1;

    await trace.flush?.();

    return {
      scenarioId: 'eval-01-big-small-big-projection-and-recall',
      category: 'multi_compaction_fidelity',
      passed: true,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      assertionsChecked: assertions,
      details: {
        smallBucket: cachedSmallProjection.contextLimitBucket,
        coveredPrefixLen: cachedSmallProjection.coveredPrefixLen,
        artifactId
      }
    };
  });
}
