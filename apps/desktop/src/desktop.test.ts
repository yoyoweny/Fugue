import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  createEventEnvelope,
  type AcpAgentDescriptor,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type AnchoredStateCard,
  type CloudConnectionStatus,
  type EventEnvelope,
  type ModelProfile,
  type ProjectWorkspace,
  type ProviderModelConfigItem,
  type SessionSearchHit,
  type SwarmSessionSnapshot
} from '@fugue/protocol';
import {
  ChatStage,
  buildEngineModelKey,
  buildGroupedModelSelectorOptions,
  buildRemoteEngineKey,
  parseRemoteEngineKey
} from './components/ChatStage';
import { formatEngineLabel, getMessages } from './i18n';
import { QrCodeSvg, buildQrSvgPath, encodeQrMatrix } from './components/ui/QrCodeSvg';
import {
  CommandPalette,
  buildCommandPaletteItems,
  splitSnippetHighlight
} from './components/CommandPalette';
import {
  ApprovalCardsList,
  PendingChoicesList,
  resolveApprovalRequesterMeta,
  resolveDockedApprovalSelection,
  sortPendingApprovalsForDock
} from './components/chat/ApprovalChoiceCards';
import {
  MarkdownContent,
  parseMarkdownBlocks,
  resolvePreviewableArtifactLang
} from './components/MarkdownContent';
import {
  MAX_IMAGE_ATTACHMENT_BYTES,
  applyAtMentionSelection,
  buildUnifiedMentionCandidates,
  classifyAttachmentFile,
  extractAtMentionContext,
  filterSlashCommands,
  filterWorkspaceMentionCandidates,
  flattenWorkspaceTreeEntries,
  validateImageFile
} from './components/chat/ChatComposer';
import { MAX_RAW_IMAGE_INGEST_BYTES } from './components/chat/composer/constants';
import { PlanStepsBar, summarizePlanProgress } from './components/chat/PlanStepsBar';
import {
  shouldThinkingBlockAutoOpen,
  shouldToolTimelineAutoOpen
} from './components/chat/ToolStepTimeline';
import {
  buildSwarmHiveStepSnapshot,
  computeSwarmHiveHexPoints
} from './components/SwarmHiveGraph';
import {
  buildInteractionScopedKey,
  coalesceAgentDiffCards,
  mergeHydratedWithLiveMessages,
  persistedItemsToChatMessages,
  resolveInteractionScopedKey
} from './state/store-helpers';
import {
  readWorkspaceSnapshot,
  resolveRestoredSessionTarget,
  writeWorkspaceSnapshot,
  type StorageLike,
  type WorkspaceSnapshotV1
} from './state/workspace-snapshot';
import {
  AUTO_CHECK_INTERVAL_MS,
  BROWSER_URL_CHANGED_EVENT,
  DaemonGatewayClient,
  DaemonHttpError,
  DaemonRpcError,
  GENERAL_PROJECT_ID,
  PTY_EXIT_EVENT,
  PTY_OUTPUT_EVENT,
  StreamDeltaBatcher,
  UPDATER_PROGRESS_EVENT,
  WORKSPACE_DIFF_DEBOUNCE_MS,
  WorkbenchStore,
  browserHideAll,
  browserTabAction,
  browserTabBounds,
  browserTabClose,
  browserTabNavigate,
  browserTabOpen,
  computeCacheHitMetrics,
  computeSessionEstimatedCost,
  computeStateCardDiff,
  computeSweetSpotGauge,
  computeTurnEstimatedCost,
  createDemoWorkbenchSnapshot,
  createTauriUpdaterClient,
  formatUsdCost,
  isNativeBrowserSupported,
  isNativePtySupported,
  listenBrowserUrlChanged,
  listenPtyExit,
  listenPtyOutput,
  openExternalUrl,
  parseCitations,
  pickAndReadTextFile,
  pickWorkspaceDirectory,
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyWrite,
  resolveActiveThinkingCapability,
  resolveDaemonConnection,
  restartDaemonConnection,
  syncNativeMenuLocale,
  type AppUpdateInfo,
  type AppUpdateProgress,
  type BrowserUrlChangedEvent,
  type FetchFn,
  type FrameScheduler,
  type PtyExitEvent,
  type PtyOutputEvent,
  type StreamDeltaBatchFlush,
  type UpdaterClient,
  type UpdaterProgressListener,
  type UpdaterProgressPayload
} from './index';

function createManualFrameScheduler(): {
  scheduler: FrameScheduler;
  scheduledCount: () => number;
  cancelledHandles: number[];
  runNextFrame: () => void;
} {
  let nextHandle = 1;
  let scheduled = 0;
  const callbacks = new Map<number, () => void>();
  const cancelledHandles: number[] = [];

  const scheduler: FrameScheduler = {
    schedule(cb) {
      scheduled += 1;
      const handle = nextHandle++;
      callbacks.set(handle, cb);
      return handle;
    },
    cancel(handle) {
      if (callbacks.delete(handle)) {
        cancelledHandles.push(handle);
      }
    }
  };

  return {
    scheduler,
    scheduledCount: () => scheduled,
    cancelledHandles,
    runNextFrame: () => {
      const entries = Array.from(callbacks.entries());
      callbacks.clear();
      for (const [, cb] of entries) {
        cb();
      }
    }
  };
}

function makeChunkedStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
}

describe('StreamDeltaBatcher (60fps rAF coalescing)', () => {
  it('coalesces concurrent deltas by (agentId, turn, channel) and preserves flush ordering', () => {
    const manual = createManualFrameScheduler();
    const flushes: StreamDeltaBatchFlush[][] = [];
    const batcher = new StreamDeltaBatcher({
      scheduler: manual.scheduler,
      onFlush: (batches) => flushes.push(batches)
    });

    batcher.push({
      projectId: 'proj-a',
      agentId: 'agent-1',
      turn: 1,
      channel: 'thinking',
      delta: 'Plan ',
      seq: 10
    });
    batcher.push({
      projectId: 'proj-a',
      agentId: 'agent-2',
      turn: 3,
      channel: 'text',
      delta: 'Hello ',
      seq: 11
    });
    batcher.push({
      projectId: 'proj-a',
      agentId: 'agent-1',
      turn: 1,
      channel: 'thinking',
      delta: 'verified.',
      seq: 12
    });
    batcher.push({
      projectId: 'proj-a',
      agentId: 'agent-2',
      turn: 3,
      channel: 'text',
      delta: 'world!',
      seq: 13
    });
    batcher.push({
      projectId: 'proj-a',
      agentId: 'agent-1',
      turn: 1,
      channel: 'text',
      delta: 'Done.',
      seq: 14
    });

    // Only a single rAF frame should have been scheduled for all 5 deltas.
    expect(manual.scheduledCount()).toBe(1);
    expect(batcher.pendingCount()).toBe(3);
    expect(flushes).toHaveLength(0);

    manual.runNextFrame();

    expect(flushes).toHaveLength(1);
    const frame = flushes[0];
    expect(frame).toEqual([
      {
        projectId: 'proj-a',
        agentId: 'agent-1',
        turn: 1,
        channel: 'thinking',
        delta: 'Plan verified.',
        frameCount: 2,
        lastSeq: 12
      },
      {
        projectId: 'proj-a',
        agentId: 'agent-2',
        turn: 3,
        channel: 'text',
        delta: 'Hello world!',
        frameCount: 2,
        lastSeq: 13
      },
      {
        projectId: 'proj-a',
        agentId: 'agent-1',
        turn: 1,
        channel: 'text',
        delta: 'Done.',
        frameCount: 1,
        lastSeq: 14
      }
    ]);
    expect(batcher.pendingCount()).toBe(0);
  });

  it('supports pushEnvelope filtering, flushNow cancellation, ring cap, and dispose', () => {
    const manual = createManualFrameScheduler();
    const received: StreamDeltaBatchFlush[] = [];
    const batcher = new StreamDeltaBatcher({
      scheduler: manual.scheduler,
      maxPendingBuckets: 2,
      onFlush: (batches) => received.push(...batches)
    });

    const nonDelta = createEventEnvelope({
      projectId: 'proj-a',
      agentId: 'agent-1',
      runId: 'run-1',
      seq: 1,
      payload: { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot: '/ws' }
    });
    expect(batcher.pushEnvelope(nonDelta)).toBe(false);

    const deltaA = createEventEnvelope({
      projectId: 'proj-a',
      agentId: 'agent-1',
      runId: 'run-1',
      seq: 2,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'A' }
    });
    const deltaB = createEventEnvelope({
      projectId: 'proj-a',
      agentId: 'agent-2',
      runId: 'run-1',
      seq: 3,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'B' }
    });
    const deltaC = createEventEnvelope({
      projectId: 'proj-a',
      agentId: 'agent-3',
      runId: 'run-1',
      seq: 4,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'C' }
    });

    expect(batcher.pushEnvelope(deltaA)).toBe(true);
    expect(batcher.pushEnvelope(deltaB)).toBe(true);
    // Exceeds maxPendingBuckets=2 -> flushes oldest bucket (agent-1) immediately without dropping tokens
    expect(batcher.pushEnvelope(deltaC)).toBe(true);
    expect(batcher.pendingCount()).toBe(2);
    expect(received.map((b) => b.delta)).toEqual(['A']);

    const flushed = batcher.flushNow();
    expect(manual.cancelledHandles).toHaveLength(1);
    expect(flushed.map((b) => b.agentId)).toEqual(['agent-2', 'agent-3']);
    expect(received.map((b) => b.delta)).toEqual(['A', 'B', 'C']);

    batcher.dispose();
    batcher.push({
      projectId: 'proj-a',
      agentId: 'agent-9',
      turn: 1,
      channel: 'text',
      delta: 'ignored'
    });
    expect(batcher.pendingCount()).toBe(0);

    // reset() cleanly re-arms a disposed batcher (React StrictMode remount resilience)
    batcher.reset();
    batcher.push({
      projectId: 'proj-a',
      agentId: 'agent-9',
      runId: 'run-recovered',
      turn: 1,
      channel: 'text',
      delta: 'resumed'
    });
    expect(batcher.pendingCount()).toBe(1);
    const resumed = batcher.flushNow();
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toMatchObject({
      agentId: 'agent-9',
      runId: 'run-recovered',
      delta: 'resumed'
    });
  });

  it('isolates same-turn deltas across distinct runIds for the same agent', () => {
    const manual = createManualFrameScheduler();
    const flushes: StreamDeltaBatchFlush[][] = [];
    const batcher = new StreamDeltaBatcher({
      scheduler: manual.scheduler,
      onFlush: (batches) => flushes.push(batches)
    });

    const run1Delta = createEventEnvelope({
      projectId: '__general__',
      agentId: 'agent-1',
      runId: 'run-1',
      seq: 1,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Reply 1' }
    });
    const run2Delta = createEventEnvelope({
      projectId: '__general__',
      agentId: 'agent-1',
      runId: 'run-2',
      seq: 2,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Reply 2' }
    });

    expect(batcher.pushEnvelope(run1Delta)).toBe(true);
    expect(batcher.pushEnvelope(run2Delta)).toBe(true);
    expect(batcher.pendingCount()).toBe(2);

    manual.runNextFrame();
    expect(flushes).toHaveLength(1);
    expect(flushes[0]?.map((b) => ({ runId: b.runId, turn: b.turn, delta: b.delta }))).toEqual([
      { runId: 'run-1', turn: 1, delta: 'Reply 1' },
      { runId: 'run-2', turn: 1, delta: 'Reply 2' }
    ]);
  });
});

describe('parseMarkdownBlocks (infinite-loop regressions & GFM rendering)', () => {
  it('terminates cleanly on streaming incomplete headings and arbitrary fenced code info strings', () => {
    for (const emptyHeadingEdge of ['# ', '## ', '### ', '###### ']) {
      const blocks = parseMarkdownBlocks(emptyHeadingEdge);
      expect(Array.isArray(blocks)).toBe(true);
    }
    for (const nonEmptyEdge of [
      'Paragraph\n# ',
      '```ts src/App.tsx\nconst x = 1;\n```',
      '```c#\nConsole.WriteLine("hi");\n```',
      '```json:config\n{"a":1}\n```',
      '```code```',
      '~~~bash -x\necho ok\n~~~',
      '***\nAfter rule'
    ]) {
      const blocks = parseMarkdownBlocks(nonEmptyEdge);
      expect(Array.isArray(blocks)).toBe(true);
      expect(blocks.length).toBeGreaterThan(0);
    }

    const tsFence = parseMarkdownBlocks('```ts src/App.tsx\nconst x = 1;\n```');
    expect(tsFence).toEqual([{ type: 'code', lang: 'ts', code: 'const x = 1;' }]);

    const csharpFence = parseMarkdownBlocks('```c#\nvar a = 1;\n```');
    expect(csharpFence).toEqual([{ type: 'code', lang: 'c#', code: 'var a = 1;' }]);
  });

  it('parses GFM tables with alignments/escaped pipes, H4-H6 headings, and nested lists', () => {
    const md = [
      '#### Level 4 Heading',
      '###### Level 6 Heading',
      '',
      '| Model | Context | Notes |',
      '| :--- | :---: | ---: |',
      '| DeepSeek | 1M | supports `a | b` and x\\|y |',
      '',
      '- Parent item',
      '  - Nested child item',
      '    1. Deep ordered item'
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    expect(blocks[0]).toEqual({ type: 'heading', level: 4, text: 'Level 4 Heading' });
    expect(blocks[1]).toEqual({ type: 'heading', level: 6, text: 'Level 6 Heading' });
    expect(blocks[2]).toEqual({
      type: 'table',
      headers: ['Model', 'Context', 'Notes'],
      alignments: ['left', 'center', 'right'],
      rows: [['DeepSeek', '1M', 'supports `a | b` and x|y']]
    });
    expect(blocks[3]).toMatchObject({
      type: 'list',
      ordered: false,
      items: [
        {
          text: 'Parent item',
          children: {
            type: 'list',
            ordered: false,
            items: [
              {
                text: 'Nested child item',
                children: {
                  type: 'list',
                  ordered: true,
                  items: [{ text: 'Deep ordered item' }]
                }
              }
            ]
          }
        }
      ]
    });
  });
});

describe('parseCitations', () => {
  it('parses range citations, single-line citations, adjacent citations, and plain text', () => {
    expect(parseCitations('')).toEqual([]);
    expect(parseCitations('Plain text without citations.')).toEqual([
      { type: 'text', text: 'Plain text without citations.' }
    ]);

    const parsed = parseCitations(
      'Rule [[cite:doc-sec-v3#L45-L62]] and [[cite:pol/pci.v2#L18]][[cite:spec-1#L9-L4]] apply.'
    );
    expect(parsed).toEqual([
      { type: 'text', text: 'Rule ' },
      {
        type: 'citation',
        raw: '[[cite:doc-sec-v3#L45-L62]]',
        docId: 'doc-sec-v3',
        startLine: 45,
        endLine: 62,
        label: 'doc-sec-v3#L45-L62'
      },
      { type: 'text', text: ' and ' },
      {
        type: 'citation',
        raw: '[[cite:pol/pci.v2#L18]]',
        docId: 'pol/pci.v2',
        startLine: 18,
        endLine: 18,
        label: 'pol/pci.v2#L18'
      },
      {
        type: 'citation',
        raw: '[[cite:spec-1#L9-L4]]',
        docId: 'spec-1',
        startLine: 9,
        endLine: 9,
        label: 'spec-1#L9'
      },
      { type: 'text', text: ' apply.' }
    ]);

    // Malformed markers stay intact as plain text.
    const malformed = parseCitations('Keep [[cite:missing-line]] and [[cite:doc#L0-L5]] literal.');
    expect(malformed).toEqual([
      { type: 'text', text: 'Keep [[cite:missing-line]] and [[cite:doc#L0-L5]] literal.' }
    ]);
  });
});

describe('computeSweetSpotGauge & computeCacheHitMetrics', () => {
  const sampleModel: ModelProfile = {
    id: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    dialect: 'anthropic-messages',
    maxContextWindow: 200_000,
    effectiveContextLimit: 116_384,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, thinking: true, vision: true, promptCaching: true }
  };

  it('computes optimal, approaching, and compacting sweet-spot gauge states', () => {
    // triggerThreshold = 116_384 - 16_384 = 100_000
    const optimal = computeSweetSpotGauge(50_000, sampleModel);
    expect(optimal.triggerThreshold).toBe(100_000);
    expect(optimal.outputReserve).toBe(16_384);
    expect(optimal.fillRatio).toBeCloseTo(0.5, 5);
    expect(optimal.fillPercent).toBe(50);
    expect(optimal.remainingHeadroom).toBe(50_000);
    expect(optimal.overflowTokens).toBe(0);
    expect(optimal.status).toBe('optimal');

    const approaching = computeSweetSpotGauge(82_000, sampleModel);
    expect(approaching.status).toBe('approaching');
    expect(approaching.remainingHeadroom).toBe(18_000);

    const compacting = computeSweetSpotGauge(105_000, sampleModel);
    expect(compacting.status).toBe('compacting');
    expect(compacting.fillPercent).toBe(100);
    expect(compacting.remainingHeadroom).toBe(0);
    expect(compacting.overflowTokens).toBe(5_000);
  });

  it('computes prefix cache hit ratios, write tokens, and latency bands safely', () => {
    const fast = computeCacheHitMetrics(
      {
        inputTokens: 100_000,
        cacheReadTokens: 86_400,
        cacheWriteTokens: 4_200,
        outputTokens: 1_500,
        reasoningTokens: 300
      },
      380
    );
    expect(fast.cacheHitRatio).toBeCloseTo(0.864, 5);
    expect(fast.cacheHitPercent).toBe(86.4);
    expect(fast.cacheWriteTokens).toBe(4_200);
    expect(fast.uncachedInputTokens).toBe(13_600);
    expect(fast.latencyBand).toBe('fast');
    expect(fast.latencySummary).toBe('380 ms TTFT (fast)');

    const empty = computeCacheHitMetrics({
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0
    });
    expect(empty.cacheHitRatio).toBe(0);
    expect(empty.latencyBand).toBe('unknown');
    expect(empty.ttftMs).toBeNull();

    const slow = computeCacheHitMetrics(
      { inputTokens: 10_000, cacheReadTokens: 2_500, cacheWriteTokens: 7_500, outputTokens: 200 },
      2_450
    );
    expect(slow.latencyBand).toBe('slow');
  });
});

describe('computeStateCardDiff (7-slot AnchoredStateCard)', () => {
  const prevCard: AnchoredStateCard = {
    compactionGeneration: 1,
    slot1_goalAndHardConstraintsRef: ['Goal A', 'Deprecated constraint'],
    slot2_architecturalConsensus: ['Consensus 1'],
    slot3_modifiedFilesLedger: [
      { path: 'src/a.ts', symbolsChanged: ['fnA'], changeSummary: 'Initial impl' },
      { path: 'src/b.ts', symbolsChanged: ['fnB'], changeSummary: 'Helper' },
      { path: 'src/removed.ts', symbolsChanged: ['oldFn'], changeSummary: 'Temp hack' }
    ],
    slot4_ruledOutHypothesesAndFixes: [
      { issue: 'Race 1', failedAttempt: 'Mutex', rootCauseOrResolution: 'Pending' },
      { issue: 'Stale cache', failedAttempt: 'TTL 10s', rootCauseOrResolution: 'Cleared' }
    ],
    slot5_keyUserDirectivesVerbatim: ['Never modify outside apps/desktop/**'],
    slot6_currentActiveFocus: 'Building daemon client',
    slot7_pendingNextSteps: ['Write SSE parser', 'Add unit tests']
  };

  const nextCard: AnchoredStateCard = {
    compactionGeneration: 2,
    slot1_goalAndHardConstraintsRef: ['Goal A', 'Zero local build artifacts'],
    slot2_architecturalConsensus: ['Consensus 1', 'Use rAF delta batcher'],
    slot3_modifiedFilesLedger: [
      { path: 'src/a.ts', symbolsChanged: ['fnA', 'fnA2'], changeSummary: 'Added reconnect' },
      { path: 'src/b.ts', symbolsChanged: ['fnB'], changeSummary: 'Helper' },
      { path: 'src/c.ts', symbolsChanged: ['fnC'], changeSummary: 'Added gauge' }
    ],
    slot4_ruledOutHypothesesAndFixes: [
      { issue: 'Race 1', failedAttempt: 'Mutex', rootCauseOrResolution: 'Fixed via monotonic seq' },
      { issue: 'Split UTF-8', failedAttempt: 'String concat', rootCauseOrResolution: 'Use TextDecoder stream:true' }
    ],
    slot5_keyUserDirectivesVerbatim: [
      'Never modify outside apps/desktop/**',
      'Keep demo mode rich'
    ],
    slot6_currentActiveFocus: 'Verifying Vitest suite',
    slot7_pendingNextSteps: ['Add unit tests', 'Run check-hygiene.sh']
  };

  it('computes exact added, removed, and changed diffs across all 7 slots', () => {
    const diff = computeStateCardDiff(prevCard, nextCard);
    expect(diff.previousGeneration).toBe(1);
    expect(diff.nextGeneration).toBe(2);
    expect(diff.hasAnyDiff).toBe(true);

    expect(diff.slot1_goalAndHardConstraintsRef).toEqual({
      added: ['Zero local build artifacts'],
      removed: ['Deprecated constraint'],
      unchangedCount: 1
    });
    expect(diff.slot2_architecturalConsensus).toEqual({
      added: ['Use rAF delta batcher'],
      removed: [],
      unchangedCount: 1
    });
    expect(diff.slot3_modifiedFilesLedger.added.map((e) => e.path)).toEqual(['src/c.ts']);
    expect(diff.slot3_modifiedFilesLedger.removed.map((e) => e.path)).toEqual(['src/removed.ts']);
    expect(diff.slot3_modifiedFilesLedger.changed.map((e) => e.path)).toEqual(['src/a.ts']);
    expect(diff.slot3_modifiedFilesLedger.unchangedCount).toBe(1);

    expect(diff.slot4_ruledOutHypothesesAndFixes.added.map((e) => e.issue)).toEqual(['Split UTF-8']);
    expect(diff.slot4_ruledOutHypothesesAndFixes.removed.map((e) => e.issue)).toEqual(['Stale cache']);
    expect(diff.slot4_ruledOutHypothesesAndFixes.changed.map((e) => e.issue)).toEqual(['Race 1']);

    expect(diff.slot5_keyUserDirectivesVerbatim).toEqual({
      added: ['Keep demo mode rich'],
      removed: [],
      unchangedCount: 1
    });
    expect(diff.slot6_currentActiveFocus).toEqual({
      changed: true,
      before: 'Building daemon client',
      after: 'Verifying Vitest suite'
    });
    expect(diff.slot7_pendingNextSteps).toEqual({
      added: ['Run check-hygiene.sh'],
      removed: ['Write SSE parser'],
      unchangedCount: 1
    });
  });

  it('treats all entries as added when previousCard is undefined', () => {
    const initial = computeStateCardDiff(undefined, nextCard);
    expect(initial.previousGeneration).toBeNull();
    expect(initial.slot6_currentActiveFocus).toEqual({
      changed: true,
      before: null,
      after: 'Verifying Vitest suite'
    });
    expect(initial.slot3_modifiedFilesLedger.added).toHaveLength(3);
    expect(initial.totalRemoved).toBe(0);
  });
});

describe('DaemonGatewayClient & resolveDaemonConnection', () => {
  const TEST_TOKEN = 'a'.repeat(64);

  it('sends authenticated JSON-RPC 2.0 POST /rpc requests and propagates 403 & RPC errors', async () => {
    const capturedRequests: Array<{ url: string; auth: string | null; body: unknown }> = [];

    const mockFetch: FetchFn = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      const headers = new Headers(init?.headers);
      const parsedBody = init?.body
        ? (JSON.parse(String(init.body)) as { id?: number | string; method?: string })
        : undefined;
      capturedRequests.push({
        url,
        auth: headers.get('Authorization'),
        body: parsedBody
      });

      if (parsedBody?.method === 'project.list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: parsedBody.id,
            result: [{ projectId: 'proj-1', name: 'Demo', workspaceRoot: '/ws', createdAt: 1 }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (parsedBody?.method === 'forbidden.test') {
        return new Response(
          JSON.stringify({ error: 'FORBIDDEN_TOKEN', message: 'Invalid daemon Bearer token.' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsedBody?.id ?? null,
          error: { code: -32601, message: 'Method not found' }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const client = new DaemonGatewayClient({
      beacon: { port: 54321, status: 'ready' },
      daemonToken: TEST_TOKEN,
      fetchImpl: mockFetch
    });

    const projects = await client.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]?.projectId).toBe('proj-1');
    expect(capturedRequests[0]?.url).toBe('http://127.0.0.1:54321/rpc');
    expect(capturedRequests[0]?.auth).toBe(`Bearer ${TEST_TOKEN}`);

    await expect(client.call('forbidden.test')).rejects.toMatchObject({
      name: 'DaemonHttpError',
      status: 403,
      errorCode: 'FORBIDDEN_TOKEN'
    });
    await expect(client.call('forbidden.test')).rejects.toBeInstanceOf(DaemonHttpError);

    await expect(client.call('unknown.method')).rejects.toBeInstanceOf(DaemonRpcError);
  });

  it('parses split multi-chunk SSE frames gaplessly with Last-Event-ID reconnect and deduplication', async () => {
    const env1 = createEventEnvelope({
      projectId: 'proj-x',
      agentId: 'agent-1',
      runId: 'run-1',
      seq: 6,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'chunk-1' }
    });
    const env2 = createEventEnvelope({
      projectId: 'proj-x',
      agentId: 'agent-1',
      runId: 'run-1',
      seq: 7,
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'chunk-2' }
    });
    const env3 = createEventEnvelope({
      projectId: 'proj-x',
      agentId: 'agent-1',
      runId: 'run-1',
      seq: 8,
      payload: { type: 'run.finished', status: 'completed', totalUsage: { inputTokens: 100, cacheReadTokens: 80, cacheWriteTokens: 0, outputTokens: 20 } }
    });

    const frame1 = `id: 6\nevent: message.delta\ndata: ${JSON.stringify(env1)}\n\n`;
    const frame2 = `id: 7\nevent: message.delta\ndata: ${JSON.stringify(env2)}\n\n`;
    const frame3 = `id: 8\nevent: run.finished\ndata: ${JSON.stringify(env3)}\n\n`;

    const seenRequests: Array<{ url: string; auth: string | null; lastEventId: string | null }> = [];
    let callCount = 0;

    const mockFetch: FetchFn = async (input, init) => {
      callCount += 1;
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString();
      const headers = new Headers(init?.headers);
      seenRequests.push({
        url,
        auth: headers.get('Authorization'),
        lastEventId: headers.get('Last-Event-ID')
      });

      if (callCount === 1) {
        // Deliberately split mid-JSON across chunks and include keep-alive comments.
        const splitAt = Math.floor(frame1.length / 2);
        return new Response(
          makeChunkedStream([
            ': keep-alive\n\n',
            frame1.slice(0, splitAt),
            frame1.slice(splitAt) + frame2.slice(0, 18),
            frame2.slice(18)
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }

      // Second connection replays duplicate seq 7 (must be ignored) + new seq 8.
      return new Response(makeChunkedStream([frame2, frame3]), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:54321',
      daemonToken: TEST_TOKEN,
      fetchImpl: mockFetch,
      defaultReconnectDelayMs: 5,
      defaultMaxReconnectAttempts: 1
    });

    const received: EventEnvelope[] = [];
    const sub = client.subscribeEvents({
      projectId: 'proj-x',
      lastSeenSeq: 5,
      onEnvelope: (env) => received.push(env),
      reconnectDelayMs: 5,
      maxReconnectAttempts: 1
    });

    await sub.done;

    expect(received.map((e) => e.seq)).toEqual([6, 7, 8]);
    expect(sub.getLastSeenSeq()).toBe(8);
    expect(seenRequests).toHaveLength(2);
    expect(seenRequests[0]).toEqual({
      url: 'http://127.0.0.1:54321/events?projectId=proj-x&lastSeenSeq=5',
      auth: `Bearer ${TEST_TOKEN}`,
      lastEventId: '5'
    });
    expect(seenRequests[1]).toEqual({
      url: 'http://127.0.0.1:54321/events?projectId=proj-x&lastSeenSeq=7',
      auth: `Bearer ${TEST_TOKEN}`,
      lastEventId: '7'
    });
  });

  it('stops cleanly on HTTP 403 SSE rejection without retrying', async () => {
    let attempts = 0;
    const mockFetch: FetchFn = async () => {
      attempts += 1;
      return new Response(
        JSON.stringify({ error: 'FORBIDDEN_TOKEN', message: 'Rejected token' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:54321',
      daemonToken: 'wrong-token',
      fetchImpl: mockFetch
    });

    const errors: Error[] = [];
    const sub = client.subscribeEvents({
      projectId: 'proj-x',
      onEnvelope: () => undefined,
      onError: (err) => errors.push(err),
      reconnectDelayMs: 1,
      maxReconnectAttempts: 3
    });

    await sub.done;
    expect(attempts).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(DaemonHttpError);
    expect((errors[0] as DaemonHttpError).status).toBe(403);
  });

  it('resolves desktop IPC connection when available (supporting invokeDesktopIpc & legacy invokeTauri) and falls back cleanly to demo mode in Node', async () => {
    const demo = await resolveDaemonConnection();
    expect(demo.mode).toBe('demo');

    const live = await resolveDaemonConnection({
      invokeDesktopIpc: async <T,>() =>
        ({
          port: 49152,
          daemonToken: TEST_TOKEN,
          baseUrl: 'http://127.0.0.1:49152'
        }) as T
    });
    expect(live).toEqual({
      mode: 'live',
      source: 'desktop-ipc',
      connection: {
        port: 49152,
        daemonToken: TEST_TOKEN,
        baseUrl: 'http://127.0.0.1:49152'
      }
    });

    const legacyLive = await resolveDaemonConnection({
      invokeTauri: async <T,>() =>
        ({
          port: 49153,
          daemonToken: TEST_TOKEN,
          baseUrl: 'http://127.0.0.1:49153'
        }) as T
    });
    expect(legacyLive).toEqual({
      mode: 'live',
      source: 'desktop-ipc',
      connection: {
        port: 49153,
        daemonToken: TEST_TOKEN,
        baseUrl: 'http://127.0.0.1:49153'
      }
    });
  });
});

describe('Demo Workbench Snapshot & WorkbenchStore', () => {
  it('models 2 isolated projects, 10 Project A agents (8 grouped + 2 standalone), and updates state reactively', async () => {
    const snapshot = createDemoWorkbenchSnapshot();
    expect(snapshot.projects).toHaveLength(2);
    const projectAAgents = snapshot.agents.filter((a) => a.projectId === 'proj-checkout-core');
    expect(projectAAgents).toHaveLength(10);
    expect(snapshot.collabMembers.filter((m) => m.groupId === 'grp-checkout-revamp')).toHaveLength(8);

    const store = new WorkbenchStore(snapshot);
    await store.updateModelSweetSpot('gpt-4.1', 512_000);
    const updatedModel = store.getSnapshot().models.find((m) => m.id === 'gpt-4.1');
    expect(updatedModel?.effectiveContextLimit).toBe(512_000);

    await store.resolveToolApproval('call-opencode-test-42', true);
    const resolvedApproval = store
      .getSnapshot()
      .approvals.find((a) => a.callId === 'call-opencode-test-42');
    expect(resolvedApproval?.status).toBe('approved');

    store.dispose();
  });

  it('handles bridge.fallback envelopes in applyEnvelope by appending notice and updating statusBanner', () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const initialMsgCount = store
      .getSnapshot()
      .messages.filter((m) => m.agentId === 'agent-be-6').length;

    const fallbackEnvelope = createEventEnvelope({
      projectId: 'proj-checkout-core',
      agentId: 'agent-be-6',
      runId: 'run-codex-77',
      seq: 99,
      payload: {
        type: 'bridge.fallback',
        fromEngine: 'bridge:codex',
        toModelId: 'claude-sonnet-4-5',
        reason: 'quota_exhausted',
        detail: 'ChatGPT.app Codex weekly quota reached; continuing seamlessly on claude-sonnet-4-5.'
      }
    });

    store.applyEnvelope(fallbackEnvelope);

    const state = store.getSnapshot();
    const agentMsgs = state.messages.filter((m) => m.agentId === 'agent-be-6');
    expect(agentMsgs).toHaveLength(initialMsgCount + 1);
    const latest = agentMsgs[agentMsgs.length - 1];
    expect(latest?.role).toBe('system');
    expect(latest?.kind).toBe('bridge_fallback');
    expect(latest?.fallbackNotice).toEqual({
      fromEngine: 'bridge:codex',
      toModelId: 'claude-sonnet-4-5',
      reason: 'quota_exhausted',
      detail: 'ChatGPT.app Codex weekly quota reached; continuing seamlessly on claude-sonnet-4-5.'
    });
    expect(state.statusBanner).toContain('Codex');
    expect(state.statusBanner).not.toContain('bridge:codex');
    expect(state.statusBanner).toContain('claude-sonnet-4-5');
    expect(
      state.bridgeStatuses.find((b) => b.engineType === 'bridge:codex')?.quotaExhausted
    ).toBe(true);

    store.dispose();
  });

  it('supports registering projects, creating agents, and masking provider credentials in WorkbenchStore', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());

    const project = await store.registerProject('Dogfood Repo', '/workspaces/dogfood-repo');
    expect(store.getSnapshot().activeProjectId).toBe(project.projectId);

    const agent = await store.createAgent({
      displayName: 'Codex Daily Driver',
      engineType: 'bridge:codex',
      modelId: 'claude-sonnet-4-5'
    });
    expect(agent.projectId).toBe(project.projectId);
    expect(agent.engineType).toBe('bridge:codex');
    expect(store.getSnapshot().activeAgentId).toBe(agent.agentId);

    await store.setProviderCredential('gemini', 'demo-test-token-9876', 'https://example.invalid/v1');
    const geminiCred = store
      .getSnapshot()
      .providerCredentials.find((c) => c.provider === 'gemini');
    expect(geminiCred).toEqual({
      provider: 'gemini',
      configured: true,
      source: 'vault',
      maskedHint: '****9876',
      baseUrl: 'https://example.invalid/v1'
    });

    await store.clearProviderCredential('gemini');
    const clearedCred = store
      .getSnapshot()
      .providerCredentials.find((c) => c.provider === 'gemini');
    expect(clearedCred?.configured).toBe(false);
    expect(clearedCred?.source).toBe('none');

    store.dispose();
  });
});

describe('DaemonGatewayClient Day-1 setup & settings RPCs', () => {
  const TEST_TOKEN = 'b'.repeat(64);

  it('invokes registerProject, createAgent, provider credential RPCs, and listBridgeStatus', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];

    const mockFetch: FetchFn = async (_input, init) => {
      const req = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params?: unknown;
      };
      calls.push({ method: req.method, params: req.params });

      let result: unknown;
      switch (req.method) {
        case 'project.register':
          result = {
            projectId: 'proj-live-1',
            name: 'Local Repo',
            workspaceRoot: '/workspaces/local-repo',
            createdAt: 100
          };
          break;
        case 'agent.create':
          result = {
            agentId: 'agent-live-1',
            projectId: 'proj-live-1',
            displayName: 'Codex Lead',
            engineType: 'bridge:codex',
            modelId: 'claude-sonnet-4-5',
            isolationMode: 'shared_tree',
            lifecycleState: 'WAITING',
            createdAt: 101
          };
          break;
        case 'provider.setCredential':
          result = {
            provider: 'anthropic',
            configured: true,
            source: 'vault',
            maskedHint: '****4321'
          };
          break;
        case 'provider.listCredentials':
          result = {
            credentials: [
              {
                provider: 'anthropic',
                configured: true,
                source: 'vault',
                maskedHint: '****4321'
              }
            ]
          };
          break;
        case 'provider.clearCredential':
          result = { ok: true };
          break;
        case 'bridge.listStatus':
          result = {
            bridges: [
              {
                engineType: 'bridge:codex',
                enabled: true,
                available: true,
                binaryOrEndpoint: '/opt/homebrew/bin/codex',
                model: 'gpt-6.3-astra',
                reasoningEffort: 'default',
                quotaExhausted: false
              }
            ]
          };
          break;
        default:
          result = null;
      }

      return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:54321',
      daemonToken: TEST_TOKEN,
      fetchImpl: mockFetch
    });

    const project = await client.registerProject('Local Repo', '/workspaces/local-repo');
    expect(project.projectId).toBe('proj-live-1');

    const agent = await client.createAgent({
      projectId: 'proj-live-1',
      displayName: 'Codex Lead',
      engineType: 'bridge:codex',
      modelId: 'claude-sonnet-4-5'
    });
    expect(agent.agentId).toBe('agent-live-1');
    expect(agent.engineType).toBe('bridge:codex');

    const saved = await client.setProviderCredential({
      provider: 'anthropic',
      apiKey: 'demo-anthropic-key-4321'
    });
    expect(saved.maskedHint).toBe('****4321');

    const credList = await client.listProviderCredentials();
    expect(credList.credentials).toHaveLength(1);

    const cleared = await client.clearProviderCredential({ provider: 'anthropic' });
    expect(cleared.ok).toBe(true);

    const bridges = await client.listBridgeStatus();
    expect(bridges.bridges[0]?.model).toBe('gpt-6.3-astra');
    expect(bridges.bridges[0]?.reasoningEffort).toBe('default');

    expect(calls.map((c) => c.method)).toEqual([
      'project.register',
      'agent.create',
      'provider.setCredential',
      'provider.listCredentials',
      'provider.clearCredential',
      'bridge.listStatus'
    ]);
  });

  it('invokes agent.updateConfig, agent.delete, session.send with reasoningEffort, and pickWorkspaceDirectory', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];

    const mockFetch: FetchFn = async (_input, init) => {
      const req = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params?: unknown;
      };
      calls.push({ method: req.method, params: req.params });

      let result: unknown;
      switch (req.method) {
        case 'agent.updateConfig':
          result = {
            agentId: 'agent-1',
            projectId: 'proj-1',
            displayName: 'Renamed Agent',
            engineType: 'bridge:codex',
            modelId: 'gpt-6.3-astra',
            isolationMode: 'git_worktree',
            lifecycleState: 'WAITING',
            createdAt: 100
          };
          break;
        case 'agent.delete':
          result = { ok: true, agentId: 'agent-1' };
          break;
        case 'session.send':
          result = {
            projectId: 'proj-1',
            agentId: 'agent-1',
            runId: 'run-42',
            accepted: true
          };
          break;
        default:
          result = null;
      }

      return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:54321',
      daemonToken: TEST_TOKEN,
      fetchImpl: mockFetch
    });

    const updated = await client.updateAgentConfig({
      agentId: 'agent-1',
      displayName: 'Renamed Agent',
      engineType: 'bridge:codex',
      modelId: 'gpt-6.3-astra',
      reasoningEffort: 'high',
      isolationMode: 'git_worktree'
    });
    expect(updated.displayName).toBe('Renamed Agent');

    const sent = await client.sendSessionPrompt({
      projectId: 'proj-1',
      agentId: 'agent-1',
      prompt: 'Audit auth flow',
      reasoningEffort: 'max'
    });
    expect(sent.accepted).toBe(true);

    const deleted = await client.deleteAgent('agent-1');
    expect(deleted).toEqual({ ok: true, agentId: 'agent-1' });

    expect(calls).toEqual([
      {
        method: 'agent.updateConfig',
        params: {
          agentId: 'agent-1',
          displayName: 'Renamed Agent',
          engineType: 'bridge:codex',
          modelId: 'gpt-6.3-astra',
          reasoningEffort: 'high',
          isolationMode: 'git_worktree'
        }
      },
      {
        method: 'session.send',
        params: {
          projectId: 'proj-1',
          agentId: 'agent-1',
          prompt: 'Audit auth flow',
          reasoningEffort: 'max'
        }
      },
      {
        method: 'agent.delete',
        params: { agentId: 'agent-1' }
      }
    ]);

    expect(await pickWorkspaceDirectory()).toBeNull();
    expect(
      await pickWorkspaceDirectory({
        invokeTauri: async <T,>() => '/workspaces/picked-folder' as T
      })
    ).toBe('/workspaces/picked-folder');
  });
});

describe('Fugue v1 UX WorkbenchStore defaults & zero-friction ergonomics', () => {
  it('starts with inspector closed, sidebar open, system theme/locale, and enter send shortcut', () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const snap = store.getSnapshot();

    expect(snap.inspectorOpen).toBe(false);
    expect(snap.sidebarOpen).toBe(true);
    expect(snap.activeMainView).toBe('chat');
    expect(snap.themePreference).toBe('system');
    expect(snap.localePreference).toBe('system');
    expect(snap.sendShortcut).toBe('enter');

    store.toggleSidebar();
    expect(store.getSnapshot().sidebarOpen).toBe(false);
    store.setSidebarOpen(true);
    expect(store.getSnapshot().sidebarOpen).toBe(true);

    store.setActiveMainView('knowledge');
    expect(store.getSnapshot().activeMainView).toBe('knowledge');
    expect(store.getSnapshot().activeTab).toBe('knowledge');

    store.setThemePreference('light');
    store.setLocalePreference('zh-CN');
    store.setSendShortcut('mod-enter');
    expect(store.getSnapshot().themePreference).toBe('light');
    expect(store.getSnapshot().localePreference).toBe('zh-CN');
    expect(store.getSnapshot().sendShortcut).toBe('mod-enter');

    store.dispose();
  });

  it('onboards a folder in 1 step via openProjectWithDefaultAgent and avoids duplicating on reopen', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());

    // Trust-first default: bridges are disabled until explicitly opted in, so native model is chosen first.
    await store.openProjectWithDefaultAgent('/workspaces/my-new-service/');
    const snap1 = store.getSnapshot();
    const project = snap1.projects.find((p) => p.projectId === snap1.activeProjectId);
    expect(project?.name).toBe('my-new-service');
    expect(snap1.activeMainView).toBe('chat');

    const createdAgent = snap1.agents.find((a) => a.agentId === snap1.activeAgentId);
    expect(createdAgent?.displayName).toBe('New Chat');
    expect(createdAgent?.engineType).toBe('native');
    expect(createdAgent?.modelId).toBe('claude-sonnet-4-5');

    // Reopening the same folder selects it without creating duplicate projects or agents.
    const projectCountBefore = snap1.projects.length;
    const agentCountBefore = snap1.agents.length;
    await store.openProjectWithDefaultAgent('/workspaces/my-new-service');
    expect(store.getSnapshot().projects).toHaveLength(projectCountBefore);
    expect(store.getSnapshot().agents).toHaveLength(agentCountBefore);

    // After explicit opt-in to Codex bridge, new default project onboarding uses bridge:codex.
    await store.configureBridge({
      engineType: 'bridge:codex',
      enabled: true,
      model: 'gpt-6.3-astra',
      probeNow: true
    });
    await store.openProjectWithDefaultAgent('/workspaces/codex-opted-in-service');
    const optInSnap = store.getSnapshot();
    const codexAgent = optInSnap.agents.find((a) => a.agentId === optInSnap.activeAgentId);
    expect(codexAgent?.engineType).toBe('bridge:codex');
    expect(codexAgent?.modelId).toBe('gpt-6.3-astra');

    store.dispose();
  });

  it('falls back to configured native model in openProjectWithDefaultAgent when Codex is unavailable', async () => {
    const dataset = createDemoWorkbenchSnapshot();
    dataset.bridgeStatuses = dataset.bridgeStatuses.map((b) =>
      b.engineType === 'bridge:codex' ? { ...b, enabled: false, available: false } : b
    );
    const store = new WorkbenchStore(dataset);
    store.setLocalePreference('zh-CN');

    await store.openProjectWithDefaultAgent('/workspaces/native-only-app');
    const snap = store.getSnapshot();
    const agent = snap.agents.find((a) => a.agentId === snap.activeAgentId);
    expect(agent?.displayName).toBe('新对话');
    expect(agent?.engineType).toBe('native');
    expect(agent?.modelId).toBe('claude-sonnet-4-5');

    store.dispose();
  });

  it('supports createNewChat, first-prompt auto-titling, updateAgentConfig, and deleteAgent', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const initialCount = store.getSnapshot().agents.length;

    await store.createNewChat(undefined, { reasoningEffort: 'high' });
    const afterNew = store.getSnapshot();
    expect(afterNew.agents).toHaveLength(initialCount + 1);
    const chatAgentId = afterNew.activeAgentId;
    expect(afterNew.reasoningEffortByAgent[chatAgentId]).toBe('high');
    expect(afterNew.agents.find((a) => a.agentId === chatAgentId)?.displayName).toBe('New Chat');

    // First prompt auto-titles generic 'New Chat' to a clean truncated <= 24-char summary.
    await store.sendPrompt('Investigate OAuth token refresh race condition in worker\nSecond line');
    const titledAgent = store.getSnapshot().agents.find((a) => a.agentId === chatAgentId);
    expect(titledAgent?.displayName).toBe('Investigate OAuth token…');
    expect((titledAgent?.displayName.length ?? 99)).toBeLessThanOrEqual(24);

    // Updating agent config updates both agent metadata and reasoningEffortByAgent.
    await store.updateAgentConfig(chatAgentId, {
      displayName: 'OAuth Debugger',
      engineType: 'native',
      modelId: 'gpt-4.1',
      reasoningEffort: 'medium',
      isolationMode: 'git_worktree'
    });
    const updated = store.getSnapshot().agents.find((a) => a.agentId === chatAgentId);
    expect(updated?.displayName).toBe('OAuth Debugger');
    expect(updated?.engineType).toBe('native');
    expect(updated?.modelId).toBe('gpt-4.1');
    expect(updated?.isolationMode).toBe('git_worktree');
    expect(store.getSnapshot().reasoningEffortByAgent[chatAgentId]).toBe('medium');

    // Deleting the active agent removes it and falls back to another agent in the same project.
    await store.deleteAgent(chatAgentId);
    const afterDelete = store.getSnapshot();
    expect(afterDelete.agents.some((a) => a.agentId === chatAgentId)).toBe(false);
    expect(afterDelete.reasoningEffortByAgent[chatAgentId]).toBeUndefined();
    expect(afterDelete.activeAgentId).not.toBe(chatAgentId);
    expect(afterDelete.activeAgentId.length).toBeGreaterThan(0);

    store.dispose();
  });
});

describe('Fugue v0.1.2 Trust-First IA, Standalone Chats & Opt-In Models/Bridges', () => {
  const TEST_TOKEN = 'c'.repeat(64);

  it('starts all bridges disabled (zero unsolicited detection) and supports opt-in configureBridge', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const initialBridges = store.getSnapshot().bridgeStatuses;
    expect(initialBridges.length).toBeGreaterThanOrEqual(2);
    for (const bridge of initialBridges) {
      expect(bridge.enabled).toBe(false);
      expect(bridge.available).toBe(false);
    }

    const enabled = await store.configureBridge({
      engineType: 'bridge:codex',
      enabled: true,
      binaryPath: '/opt/homebrew/bin/codex',
      model: 'gpt-6.3-astra',
      reasoningEffort: 'default',
      fallbackModelId: 'claude-sonnet-4-5',
      probeNow: true
    });
    expect(enabled.enabled).toBe(true);
    expect(enabled.available).toBe(true);
    expect(enabled.fallbackModelId).toBe('claude-sonnet-4-5');

    const disabled = await store.configureBridge({
      engineType: 'bridge:codex',
      enabled: false
    });
    expect(disabled.enabled).toBe(false);
    expect(disabled.available).toBe(false);

    store.dispose();
  });

  it('creates project-free standalone chats under GENERAL_PROJECT_ID without touching projects, and auto-creates on sendPrompt from empty state', async () => {
    const emptyDataset = {
      ...createDemoWorkbenchSnapshot(),
      projects: [],
      agents: [],
      messages: [],
      inspectorTurns: [],
      compactions: [],
      configuredModels: []
    };
    const store = new WorkbenchStore(emptyDataset);

    expect(store.getSnapshot().activeProjectId).toBe('');
    expect(store.getSnapshot().activeAgentId).toBe('');
    expect(store.getSnapshot().inspectorOpen).toBe(false);
    expect(store.getStandaloneChats()).toHaveLength(0);

    // Sending directly from empty state creates a standalone chat cleanly without requiring a folder.
    await store.sendPrompt('Explain zero-copy ring buffers in TypeScript');
    const afterSend = store.getSnapshot();
    expect(afterSend.projects).toHaveLength(0);
    expect(afterSend.activeProjectId).toBe('');
    expect(afterSend.activeAgentId.length).toBeGreaterThan(0);
    expect(store.getStandaloneChats()).toHaveLength(1);
    expect(store.getStandaloneChats()[0]?.projectId).toBe(GENERAL_PROJECT_ID);
    expect(store.getStandaloneChats()[0]?.displayName).toBe('Explain zero-copy ring…');

    // Explicit standalone chat + real project workspace stay cleanly separated.
    await store.createStandaloneChat({ displayName: 'Second Scratchpad' });
    expect(store.getStandaloneChats()).toHaveLength(2);
    expect(store.getSnapshot().projects).toHaveLength(0);

    const added = await store.addProjectWorkspace('/workspaces/real-repo', 'Real Repo');
    expect(added?.name).toBe('Real Repo');
    expect(store.getSnapshot().projects).toHaveLength(1);
    expect(store.getSnapshot().projects.some((p) => p.projectId === GENERAL_PROJECT_ID)).toBe(false);

    await store.createProjectAgent(added!.projectId, { displayName: 'Repo Coder' });
    expect(store.getProjectAgents(added!.projectId)).toHaveLength(1);
    expect(store.getStandaloneChats()).toHaveLength(2);

    store.openProjectSettings(added!.projectId);
    expect(store.getSnapshot().projectSettingsProjectId).toBe(added!.projectId);
    store.openProjectSettings(null);
    expect(store.getSnapshot().projectSettingsProjectId).toBeNull();

    store.dispose();
  });

  it('fetches provider models (defaulting newly discovered to disabled) and updates per-model config + context budget', async () => {
    const emptyDataset = {
      ...createDemoWorkbenchSnapshot(),
      configuredModels: []
    };
    const store = new WorkbenchStore(emptyDataset);

    const fetched = await store.fetchProviderModels('gemini');
    expect(fetched.provider).toBe('gemini');
    expect(fetched.models.length).toBeGreaterThan(0);
    expect(store.getSnapshot().fetchedModelsByProvider.gemini).toHaveLength(fetched.models.length);
    // Newly discovered models start disabled until the user explicitly toggles them on.
    expect(store.listEnabledModels()).toHaveLength(0);

    await store.updateModelConfig({
      modelId: 'gemini-2.5-pro',
      enabled: true,
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 32_768
    });

    const enabledModels = store.listEnabledModels();
    expect(enabledModels).toHaveLength(1);
    expect(enabledModels[0]?.modelId).toBe('gemini-2.5-pro');
    expect(enabledModels[0]?.effectiveContextLimit).toBe(256_000);
    expect(
      store.getSnapshot().models.find((m) => m.id === 'gemini-2.5-pro')?.effectiveContextLimit
    ).toBe(256_000);

    store.dispose();
  });

  it('invokes all 5 new v0.1.2 DaemonGatewayClient RPCs accurately', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];

    const mockFetch: FetchFn = async (_input, init) => {
      const req = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params?: unknown;
      };
      calls.push({ method: req.method, params: req.params });

      let result: unknown;
      switch (req.method) {
        case 'provider.fetchModels':
          result = {
            provider: 'openai-compat',
            source: 'remote',
            models: [
              {
                id: 'gpt-4.1',
                displayName: 'OpenAI GPT-4.1',
                provider: 'openai-compat',
                dialect: 'openai-standard',
                maxContextWindow: 1_047_576,
                effectiveContextLimit: 256_000,
                maxOutputTokens: 32_768
              }
            ]
          };
          break;
        case 'model.listConfigured':
          result = {
            models: [
              {
                modelId: 'gpt-4.1',
                displayName: 'OpenAI GPT-4.1',
                provider: 'openai-compat',
                dialect: 'openai-standard',
                enabled: true,
                maxContextWindow: 1_047_576,
                effectiveContextLimit: 256_000,
                maxOutputTokens: 32_768,
                trustDomain: 'public_cloud'
              }
            ]
          };
          break;
        case 'model.updateConfig':
          result = {
            modelId: 'gpt-4.1',
            displayName: 'OpenAI GPT-4.1',
            provider: 'openai-compat',
            dialect: 'openai-standard',
            enabled: true,
            maxContextWindow: 1_047_576,
            effectiveContextLimit: 192_000,
            maxOutputTokens: 32_768,
            trustDomain: 'public_cloud'
          };
          break;
        case 'bridge.configure':
          result = {
            engineType: 'bridge:codex',
            enabled: true,
            available: true,
            binaryOrEndpoint: '/opt/homebrew/bin/codex',
            model: 'gpt-6.3-astra',
            reasoningEffort: 'default'
          };
          break;
        case 'chat.createStandalone':
          result = {
            agentId: 'chat-standalone-1',
            projectId: GENERAL_PROJECT_ID,
            displayName: 'New Chat',
            engineType: 'native',
            modelId: 'gpt-4.1',
            isolationMode: 'shared_tree',
            lifecycleState: 'WAITING',
            createdAt: 200
          };
          break;
        default:
          result = null;
      }

      return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:54321',
      daemonToken: TEST_TOKEN,
      fetchImpl: mockFetch
    });

    const fetched = await client.fetchProviderModels({
      provider: 'openai-compat',
      baseUrl: 'https://api.openai.com/v1'
    });
    expect(fetched.source).toBe('remote');
    expect(fetched.models[0]?.id).toBe('gpt-4.1');

    const configured = await client.listConfiguredModels();
    expect(configured.models).toHaveLength(1);

    const updatedModel = await client.updateModelConfig({
      modelId: 'gpt-4.1',
      enabled: true,
      effectiveContextLimit: 192_000
    });
    expect(updatedModel.effectiveContextLimit).toBe(192_000);

    const bridge = await client.configureBridge({
      engineType: 'bridge:codex',
      enabled: true,
      model: 'gpt-6.3-astra',
      reasoningEffort: 'default',
      probeNow: true
    });
    expect(bridge.enabled).toBe(true);
    expect(bridge.available).toBe(true);

    const standalone = await client.createStandaloneChat({
      displayName: 'New Chat',
      engineType: 'native',
      modelId: 'gpt-4.1',
      reasoningEffort: 'default'
    });
    expect(standalone.projectId).toBe(GENERAL_PROJECT_ID);

    expect(calls.map((c) => c.method)).toEqual([
      'provider.fetchModels',
      'model.listConfigured',
      'model.updateConfig',
      'bridge.configure',
      'chat.createStandalone'
    ]);
  });

  it('supports v0.2.2 new-chat draft project/branch bar, Git vs non-Git inspection, and capability-driven reasoning effort', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const snap0 = store.getSnapshot();

    // 1. Capability resolution across none, always_on, effort_levels, and Codex bridge
    expect(
      resolveActiveThinkingCapability('native', 'gpt-4.1', snap0.models, snap0.configuredModels)
    ).toEqual({ mode: 'none', efforts: [] });
    expect(
      resolveActiveThinkingCapability(
        'native',
        'deepseek-reasoner',
        snap0.models,
        snap0.configuredModels
      )
    ).toEqual({ mode: 'always_on', efforts: [] });
    expect(
      resolveActiveThinkingCapability('native', 'o3', snap0.models, snap0.configuredModels)
    ).toEqual({ mode: 'effort_levels', efforts: ['low', 'medium', 'high'] });
    expect(
      resolveActiveThinkingCapability(
        'native',
        'claude-sonnet-4-5',
        snap0.models,
        snap0.configuredModels
      )
    ).toEqual({ mode: 'effort_levels', efforts: ['low', 'medium', 'high', 'max'] });
    expect(
      resolveActiveThinkingCapability(
        'bridge:codex',
        'gpt-6.3-astra',
        snap0.models,
        snap0.configuredModels
      )
    ).toEqual({ mode: 'effort_levels', efforts: ['low', 'medium', 'high'] });

    // 2. Starting a new-chat draft does NOT create an empty junk conversation in sidebar yet
    const initialAgentCount = store.getSnapshot().agents.length;
    store.startNewChatDraft(null);
    expect(store.getSnapshot().agents).toHaveLength(initialAgentCount);
    expect(store.getSnapshot().activeAgentId).toBe('');
    expect(store.getSnapshot().newChatDraft).toMatchObject({
      projectId: null,
      baseBranch: null,
      isolationMode: 'shared_tree',
      reasoningEffort: 'default'
    });

    // 3. Selecting a Git project loads branches and defaults to currentBranch
    store.setDraftProject('proj-checkout-core');
    await store.inspectProjectGit('proj-checkout-core', true);
    const gitDraft = store.getSnapshot().newChatDraft;
    expect(gitDraft?.projectId).toBe('proj-checkout-core');
    expect(gitDraft?.baseBranch).toBe('main');
    expect(store.getSnapshot().projectGitById['proj-checkout-core']?.branches).toContain(
      'feat/checkout-v3'
    );

    // 4. Switching to a plain non-Git directory hides branch & resets isolationMode
    const plainProj = await store.addProjectWorkspace('/workspaces/plain-notes', 'Plain Notes');
    store.startNewChatDraft(plainProj!.projectId);
    await store.inspectProjectGit(plainProj!.projectId, true);
    expect(store.getSnapshot().projectGitById[plainProj!.projectId]?.isGitRepo).toBe(false);
    expect(store.getSnapshot().newChatDraft?.baseBranch).toBeNull();
    expect(store.getSnapshot().newChatDraft?.isolationMode).toBe('shared_tree');

    // 5. Selecting Git project + custom branch + git_worktree + explicit effort materializes cleanly on first prompt
    store.setDraftProject('proj-checkout-core');
    await store.inspectProjectGit('proj-checkout-core', true);
    store.setDraftBranch('feat/checkout-v3');
    store.setDraftIsolationMode('git_worktree');
    store.setDraftModel('native', 'o3');
    store.setDraftReasoningEffort('high');

    await store.submitDraftPrompt('Refactor payment webhook signature check');
    const afterSubmit = store.getSnapshot();
    expect(afterSubmit.newChatDraft).toBeNull();
    expect(afterSubmit.agents).toHaveLength(initialAgentCount + 1);
    const created = afterSubmit.agents.find((a) => a.agentId === afterSubmit.activeAgentId);
    expect(created?.projectId).toBe('proj-checkout-core');
    expect(created?.baseBranch).toBe('feat/checkout-v3');
    expect(created?.isolationMode).toBe('git_worktree');
    expect(created?.modelId).toBe('o3');
    expect(afterSubmit.reasoningEffortByAgent[created!.agentId]).toBe('high');

    // 6. User override in ModelConfigModal updates resolved capability immediately
    await store.updateModelConfig({
      modelId: 'gpt-4.1',
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['none', 'low', 'high'],
      defaultReasoningEffort: 'high'
    });
    expect(
      resolveActiveThinkingCapability(
        'native',
        'gpt-4.1',
        store.getSnapshot().models,
        store.getSnapshot().configuredModels
      )
    ).toEqual({
      mode: 'effort_levels',
      efforts: ['none', 'low', 'high'],
      defaultEffort: 'high'
    });

    store.dispose();
  });

  it('tracks live agent run activity, surfaces run.finished(failed) inline errors with credential hint, and supports abortActiveRun', async () => {
    const store = new WorkbenchStore();
    const firstAgent = store.getSnapshot().agents[0]!;
    store.selectAgent(firstAgent.agentId);

    // 1. run.started & tool.started update live activity state
    store.applyEnvelope({
      projectId: firstAgent.projectId,
      agentId: firstAgent.agentId,
      runId: 'run-feedback-1',
      seq: 101,
      timestamp: Date.now(),
      payload: { type: 'run.started', modelId: firstAgent.modelId, workspaceRoot: '/tmp/demo' }
    });
    expect(store.getSnapshot().agentActivityById[firstAgent.agentId]?.phase).toBe('connecting');

    store.applyEnvelope({
      projectId: firstAgent.projectId,
      agentId: firstAgent.agentId,
      runId: 'run-feedback-1',
      seq: 102,
      timestamp: Date.now(),
      payload: { type: 'tool.started', callId: 'call-1', toolName: 'read_file', args: {} }
    });
    expect(store.getSnapshot().agentActivityById[firstAgent.agentId]).toMatchObject({
      phase: 'tool',
      toolName: 'read_file'
    });

    // 2. run.finished(failed) clears activity, restores WAITING, and inserts a visible inline error message
    store.applyEnvelope({
      projectId: firstAgent.projectId,
      agentId: firstAgent.agentId,
      runId: 'run-feedback-1',
      seq: 103,
      timestamp: Date.now(),
      payload: {
        type: 'run.finished',
        status: 'failed',
        totalUsage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        error: 'No API key configured for deepseek-flash. Set a provider credential first.'
      }
    });
    const afterFailure = store.getSnapshot();
    expect(afterFailure.agentActivityById[firstAgent.agentId]).toBeUndefined();
    expect(
      afterFailure.agents.find((a) => a.agentId === firstAgent.agentId)?.lifecycleState
    ).toBe('WAITING');
    const errorMsg = afterFailure.messages.find(
      (m) => m.agentId === firstAgent.agentId && m.kind === 'error'
    );
    expect(errorMsg).toBeDefined();
    expect(errorMsg?.isCredentialError).toBe(true);
    expect(errorMsg?.errorDetail).toContain('No API key configured');

    // 3. abortActiveRun cancels active demo run cleanly
    await store.sendPrompt('Test abort');
    expect(store.getSnapshot().agentActivityById[firstAgent.agentId]?.phase).toBe('connecting');
    await store.abortActiveRun(firstAgent.agentId);
    expect(store.getSnapshot().agentActivityById[firstAgent.agentId]).toBeUndefined();
    expect(
      store.getSnapshot().agents.find((a) => a.agentId === firstAgent.agentId)?.lifecycleState
    ).toBe('WAITING');

    store.dispose();
  });

  it('isolates providerAccounts and fetchedModelsByAccount strictly between openai and deepseek', async () => {
    const cleanDataset = {
      ...createDemoWorkbenchSnapshot(),
      configuredModels: [],
      providerCredentials: [
        { provider: 'openai-compat' as const, configured: false, source: 'none' as const },
        { provider: 'anthropic' as const, configured: false, source: 'none' as const },
        { provider: 'gemini' as const, configured: false, source: 'none' as const }
      ]
    };
    const store = new WorkbenchStore(cleanDataset);

    const initialAccounts = store.getSnapshot().providerAccounts;
    expect(initialAccounts.map((a) => a.providerId)).toEqual([
      'openai',
      'deepseek',
      'anthropic',
      'gemini',
      'custom'
    ]);
    expect(initialAccounts.every((a) => !a.configured)).toBe(true);

    // 1. Setting DeepSeek credential never touches OpenAI or Custom
    await store.setProviderCredential(
      'openai-compat',
      'sk-deepseek-demo-2222',
      'https://api.deepseek.com/v1',
      'deepseek'
    );
    const afterDeepSeek = store.getSnapshot().providerAccounts;
    expect(afterDeepSeek.find((a) => a.providerId === 'deepseek')).toEqual({
      provider: 'openai-compat',
      providerId: 'deepseek',
      configured: true,
      source: 'vault',
      maskedHint: '****2222',
      baseUrl: 'https://api.deepseek.com/v1'
    });
    expect(afterDeepSeek.find((a) => a.providerId === 'openai')).toMatchObject({
      provider: 'openai-compat',
      providerId: 'openai',
      configured: false,
      source: 'none'
    });
    expect(afterDeepSeek.find((a) => a.providerId === 'openai')?.baseUrl).toBeUndefined();

    // 2. Setting OpenAI credential never overwrites DeepSeek
    await store.setProviderCredential(
      'openai-compat',
      'sk-openai-demo-1111',
      'https://api.openai.com/v1',
      'openai'
    );
    const afterBoth = store.getSnapshot().providerAccounts;
    expect(afterBoth.find((a) => a.providerId === 'openai')).toEqual({
      provider: 'openai-compat',
      providerId: 'openai',
      configured: true,
      source: 'vault',
      maskedHint: '****1111',
      baseUrl: 'https://api.openai.com/v1'
    });
    expect(afterBoth.find((a) => a.providerId === 'deepseek')).toEqual({
      provider: 'openai-compat',
      providerId: 'deepseek',
      configured: true,
      source: 'vault',
      maskedHint: '****2222',
      baseUrl: 'https://api.deepseek.com/v1'
    });

    // 3. Fetching OpenAI and DeepSeek models populates isolated fetchedModelsByAccount buckets
    const openAiRes = await store.fetchProviderModels(
      'openai-compat',
      undefined,
      'https://api.openai.com/v1',
      'openai'
    );
    const deepSeekRes = await store.fetchProviderModels(
      'openai-compat',
      undefined,
      'https://api.deepseek.com/v1',
      'deepseek'
    );

    const snapAfterFetch = store.getSnapshot();
    const openAiModels = snapAfterFetch.fetchedModelsByAccount.openai ?? [];
    const deepSeekModels = snapAfterFetch.fetchedModelsByAccount.deepseek ?? [];

    expect(openAiRes.providerId).toBe('openai');
    expect(deepSeekRes.providerId).toBe('deepseek');
    expect(openAiModels.some((m) => m.id === 'gpt-4.1')).toBe(true);
    expect(openAiModels.some((m) => m.id.includes('deepseek'))).toBe(false);
    expect(openAiModels.every((m) => m.providerId === 'openai')).toBe(true);

    expect(deepSeekModels.some((m) => m.id === 'deepseek-reasoner')).toBe(true);
    expect(deepSeekModels.some((m) => m.id === 'gpt-4.1')).toBe(false);
    expect(deepSeekModels.every((m) => m.providerId === 'deepseek')).toBe(true);

    // 4. Updating a DeepSeek model config preserves providerId across configuredModels and models
    await store.updateModelConfig({
      modelId: 'deepseek-reasoner',
      enabled: true,
      provider: 'openai-compat',
      providerId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1'
    });
    expect(
      store.getSnapshot().configuredModels.find((m) => m.modelId === 'deepseek-reasoner')
        ?.providerId
    ).toBe('deepseek');
    expect(
      store.getSnapshot().models.find((m) => m.id === 'deepseek-reasoner')?.providerId
    ).toBe('deepseek');

    // 5. Clearing DeepSeek credential leaves OpenAI credential completely intact
    await store.clearProviderCredential('openai-compat', 'deepseek');
    const afterClear = store.getSnapshot().providerAccounts;
    expect(afterClear.find((a) => a.providerId === 'deepseek')?.configured).toBe(false);
    expect(afterClear.find((a) => a.providerId === 'openai')).toEqual({
      provider: 'openai-compat',
      providerId: 'openai',
      configured: true,
      source: 'vault',
      maskedHint: '****1111',
      baseUrl: 'https://api.openai.com/v1'
    });

    store.dispose();
  });
});

describe('Tauri 2 Native Auto-Updater Client & WorkbenchStore State Machine', () => {
  it('createTauriUpdaterClient safely degrades outside Tauri and bridges IPC + progress events inside Tauri', async () => {
    const unsupported = createTauriUpdaterClient();
    expect(unsupported.supported).toBe(false);
    expect(await unsupported.getAppVersion()).toBe('');
    expect(await unsupported.checkForUpdate()).toBeNull();
    await expect(unsupported.downloadUpdate()).resolves.toBeUndefined();
    await expect(unsupported.installAndRestart()).resolves.toBeUndefined();

    const invoked: string[] = [];
    let activeProgressHandler: ((event: { payload: UpdaterProgressPayload }) => void) | undefined;
    let unlistenCount = 0;

    const client = createTauriUpdaterClient({
      invokeTauri: async <T>(command: string): Promise<T> => {
        invoked.push(command);
        if (command === 'get_app_version') {
          return '0.2.8' as T;
        }
        if (command === 'check_for_update') {
          return {
            version: '0.2.9',
            currentVersion: '0.2.8',
            body: 'Auto-updater release',
            date: '2026-12-15T12:00:00Z'
          } as T;
        }
        if (command === 'download_app_update') {
          activeProgressHandler?.({ payload: { downloaded: 500, total: 1_000 } });
          activeProgressHandler?.({ payload: { downloaded: 1_000, total: 1_000 } });
          return undefined as T;
        }
        if (command === 'install_downloaded_update') {
          return undefined as T;
        }
        throw new Error(`Unexpected command: ${command}`);
      },
      listenTauri: async <T>(
        event: string,
        handler: (event: { payload: T }) => void
      ): Promise<() => void> => {
        expect(event).toBe(UPDATER_PROGRESS_EVENT);
        activeProgressHandler = handler as unknown as (event: {
          payload: UpdaterProgressPayload;
        }) => void;
        return () => {
          unlistenCount += 1;
          activeProgressHandler = undefined;
        };
      }
    });

    expect(client.supported).toBe(true);
    expect(await client.getAppVersion()).toBe('0.2.8');
    expect(await client.checkForUpdate()).toEqual({
      version: '0.2.9',
      currentVersion: '0.2.8',
      body: 'Auto-updater release',
      date: '2026-12-15T12:00:00Z'
    });

    const received: AppUpdateProgress[] = [];
    await client.downloadUpdate((progress) => received.push(progress));
    expect(received).toEqual([
      { downloaded: 500, total: 1_000, percent: 50 },
      { downloaded: 1_000, total: 1_000, percent: 100 }
    ]);
    expect(unlistenCount).toBe(1);

    await client.installAndRestart();
    expect(invoked).toEqual([
      'get_app_version',
      'check_for_update',
      'download_app_update',
      'install_downloaded_update'
    ]);
  });

  it('auto-downloads discovered updates, streams progress, transitions to ready, and invokes installAndRestartUpdate', async () => {
    const progressHistory: Array<AppUpdateProgress | undefined> = [];
    let installCalls = 0;

    const mockClient: UpdaterClient = {
      supported: true,
      getAppVersion: async () => '0.2.8',
      checkForUpdate: async (): Promise<AppUpdateInfo | null> => ({
        version: '0.2.9',
        currentVersion: '0.2.8',
        body: '## Highlights\n- Native auto-updates',
        date: '2026-12-15T12:00:00Z'
      }),
      downloadUpdate: async (onProgress?: UpdaterProgressListener) => {
        onProgress?.({ downloaded: 250, total: 1_000, percent: 25 });
        onProgress?.({ downloaded: 750, total: 1_000, percent: 75 });
        onProgress?.({ downloaded: 1_000, total: 1_000, percent: 100 });
      },
      installAndRestart: async () => {
        installCalls += 1;
      }
    };

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
      updaterClient: mockClient
    });
    const statuses: string[] = [];
    const unsub = store.subscribe(() => {
      const u = store.getSnapshot().updateState;
      statuses.push(u.status);
      if (u.status === 'downloading') {
        progressHistory.push(u.downloadProgress);
      }
    });

    expect(store.getSnapshot().updateState.supported).toBe(true);
    expect(store.getSnapshot().updateState.autoDownload).toBe(true);

    await store.checkForUpdate();

    const ready = store.getSnapshot().updateState;
    expect(ready.status).toBe('ready');
    expect(ready.currentVersion).toBe('0.2.8');
    expect(ready.latestVersion).toBe('0.2.9');
    expect(ready.releaseNotes).toContain('Native auto-updates');
    expect(ready.pubDate).toBe('2026-12-15T12:00:00Z');
    expect(ready.downloadProgress).toEqual({ downloaded: 1_000, total: 1_000, percent: 100 });
    expect(ready.lastCheckedAt).toBeTypeOf('number');
    expect(statuses).toContain('checking');
    expect(statuses).toContain('available');
    expect(statuses).toContain('downloading');
    expect(statuses).toContain('ready');
    expect(progressHistory).toContainEqual({ downloaded: 250, total: 1_000, percent: 25 });
    expect(progressHistory).toContainEqual({ downloaded: 750, total: 1_000, percent: 75 });

    // Once ready, duplicate checkForUpdate calls are ignored
    let duplicateChecks = 0;
    store.setUpdaterClient({
      ...mockClient,
      checkForUpdate: async () => {
        duplicateChecks += 1;
        return null;
      }
    });
    await store.checkForUpdate();
    expect(duplicateChecks).toBe(0);
    expect(store.getSnapshot().updateState.status).toBe('ready');

    await store.installAndRestartUpdate();
    expect(installCalls).toBe(1);

    unsub();
    store.dispose();
  });

  it('persists autoDownload preference in localStorage and supports manual download flow', async () => {
    const backing = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    const mockStorage = {
      get length() {
        return backing.size;
      },
      clear: () => backing.clear(),
      getItem: (key: string) => backing.get(key) ?? null,
      key: (index: number) => Array.from(backing.keys())[index] ?? null,
      removeItem: (key: string) => {
        backing.delete(key);
      },
      setItem: (key: string, value: string) => {
        backing.set(key, String(value));
      }
    } as Storage;

    (globalThis as { localStorage?: Storage }).localStorage = mockStorage;
    try {
      let downloadCalls = 0;
      const mockClient: UpdaterClient = {
        supported: true,
        getAppVersion: async () => '0.2.8',
        checkForUpdate: async () => ({
          version: '0.2.9',
          currentVersion: '0.2.8',
          body: 'Manual download release'
        }),
        downloadUpdate: async (onProgress) => {
          downloadCalls += 1;
          onProgress?.({ downloaded: 512, total: 512, percent: 100 });
        },
        installAndRestart: async () => {}
      };

      const store1 = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
        updaterClient: mockClient
      });
      store1.setAutoDownloadUpdates(false);
      expect(backing.get('fugue.pref.autoDownloadUpdates')).toBe('false');
      expect(store1.getSnapshot().updateState.autoDownload).toBe(false);
      store1.dispose();

      // New store reads persisted autoDownload=false and stops at 'available'
      const store2 = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
        updaterClient: mockClient
      });
      expect(store2.getSnapshot().updateState.autoDownload).toBe(false);

      await store2.checkForUpdate();
      expect(store2.getSnapshot().updateState.status).toBe('available');
      expect(store2.getSnapshot().updateState.latestVersion).toBe('0.2.9');
      expect(downloadCalls).toBe(0);

      await store2.downloadUpdate();
      expect(downloadCalls).toBe(1);
      expect(store2.getSnapshot().updateState.status).toBe('ready');

      store2.dispose();
    } finally {
      if (prevStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
      }
    }
  });

  it('suppresses silent check errors while surfacing manual check errors and READ_ONLY_VOLUME install errors', async () => {
    let failCheck = true;
    const mockClient: UpdaterClient = {
      supported: true,
      getAppVersion: async () => '0.2.8',
      checkForUpdate: async () => {
        if (failCheck) {
          throw new Error('GitHub releases unreachable');
        }
        return {
          version: '0.2.9',
          currentVersion: '0.2.8'
        };
      },
      downloadUpdate: async () => {},
      installAndRestart: async () => {
        throw new Error(
          'READ_ONLY_VOLUME: Move Fugue.app to /Applications before installing in-app updates.'
        );
      }
    };

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
      updaterClient: mockClient
    });

    // Silent background check failure stays quiet (does NOT enter 'error')
    await store.checkForUpdate({ silent: true });
    expect(store.getSnapshot().updateState.status).toBe('idle');
    expect(store.getSnapshot().updateState.error).toBeUndefined();

    // Manual check failure surfaces crisp error state
    await store.checkForUpdate({ silent: false });
    expect(store.getSnapshot().updateState.status).toBe('error');
    expect(store.getSnapshot().updateState.error).toBe('GitHub releases unreachable');
    expect(store.getSnapshot().updateState.isReadOnlyVolume).toBe(false);

    // Next check succeeds -> auto-downloads -> ready -> install hits READ_ONLY_VOLUME
    failCheck = false;
    await store.checkForUpdate();
    expect(store.getSnapshot().updateState.status).toBe('ready');

    await store.installAndRestartUpdate();
    const roState = store.getSnapshot().updateState;
    expect(roState.status).toBe('error');
    expect(roState.isReadOnlyVolume).toBe(true);
    expect(roState.error).toBe(
      'Move Fugue.app to /Applications before installing in-app updates.'
    );

    store.dispose();
  });

  it('fetches currentVersion on bootstrap, schedules 8s + 1h silent checks, and cancels timers on dispose', async () => {
    vi.useFakeTimers();
    try {
      expect(AUTO_CHECK_INTERVAL_MS).toBe(60 * 60 * 1_000);
      let checkCalls = 0;
      const mockClient: UpdaterClient = {
        supported: true,
        getAppVersion: async () => '0.2.10',
        checkForUpdate: async () => {
          checkCalls += 1;
          return null;
        },
        downloadUpdate: async () => {},
        installAndRestart: async () => {}
      };

      const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
        updaterClient: mockClient
      });

      await store.bootstrap();
      expect(store.getSnapshot().updateState.currentVersion).toBe('0.2.10');
      expect(checkCalls).toBe(0);

      await vi.advanceTimersByTimeAsync(7_999);
      expect(checkCalls).toBe(0);

      await vi.advanceTimersByTimeAsync(1);
      expect(checkCalls).toBe(1);
      expect(store.getSnapshot().updateState.status).toBe('up-to-date');

      await vi.advanceTimersByTimeAsync(60 * 60 * 1_000);
      expect(checkCalls).toBe(2);

      store.dispose();
      await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1_000);
      expect(checkCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('syncs native menu locale safely and recalculates context projection status immediately on model switch', async () => {
    // Outside Tauri: safe no-op
    await expect(syncNativeMenuLocale('zh-CN')).resolves.toBeUndefined();

    // Inside Tauri: invokes set_menu_locale with exact payload
    const menuCalls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    await syncNativeMenuLocale('zh-CN', {
      invokeTauri: async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
        menuCalls.push({ cmd: command, args });
        return undefined as T;
      }
    });
    expect(menuCalls).toEqual([{ cmd: 'set_menu_locale', args: { locale: 'zh-CN' } }]);

    // Switching from a large model to a smaller model immediately recalculates usage % & exceedsModelThreshold
    const snapshot = createDemoWorkbenchSnapshot();
    const smallModel: ModelProfile = {
      id: 'compact-32k',
      displayName: 'Compact 32K',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 32_768,
      effectiveContextLimit: 32_768,
      maxOutputTokens: 8_192,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
    };
    const bigModel: ModelProfile = {
      id: 'roomy-256k',
      displayName: 'Roomy 256K',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 256_000,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: true, vision: false, promptCaching: true }
    };
    snapshot.models = [bigModel, smallModel];
    const targetAgent = snapshot.agents[0]!;
    targetAgent.modelId = bigModel.id;
    snapshot.inspectorTurns = [
      {
        id: 'turn-big-1',
        projectId: targetAgent.projectId,
        agentId: targetAgent.agentId,
        runId: 'run-big-1',
        turn: 1,
        modelId: bigModel.id,
        estimatedInputTokens: 60_000,
        calibrationFactor: 1.0,
        effectiveContextLimit: bigModel.effectiveContextLimit,
        triggerThreshold: bigModel.effectiveContextLimit - 16_384,
        cacheBreakpoints: [],
        timestamp: 1_000
      }
    ];

    const store = new WorkbenchStore(snapshot);
    store.selectAgent(targetAgent.agentId);

    const beforeSwitch = store.getAgentContextProjectionStatus(targetAgent.agentId);
    expect(beforeSwitch?.exceedsModelThreshold).toBe(false);
    expect(beforeSwitch?.isModelSwitched).toBe(false);

    await store.updateAgentConfig(targetAgent.agentId, { modelId: smallModel.id });
    const afterSwitch = store.getAgentContextProjectionStatus(targetAgent.agentId);
    expect(afterSwitch?.targetModelId).toBe(smallModel.id);
    expect(afterSwitch?.effectiveContextLimit).toBe(32_768);
    expect(afterSwitch?.isModelSwitched).toBe(true);
    expect(afterSwitch?.exceedsModelThreshold).toBe(true);
    expect(afterSwitch!.usagePercent).toBeGreaterThan(100);

    store.dispose();
  });

  it('supports v0.3.0 openExternalUrl IPC/fallback, daemon RPCs, interactive choices, ui.open_url dedup, and live Swarm cockpit state', async () => {
    // 1. openExternalUrl validates schemes and routes via Tauri IPC when available
    const tauriInvokes: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    await openExternalUrl('https://fugue.dev/releases', {
      invokeTauri: async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
        tauriInvokes.push({ cmd: command, args });
        return undefined as T;
      }
    });
    expect(tauriInvokes).toEqual([
      { cmd: 'open_external_url', args: { url: 'https://fugue.dev/releases' } }
    ]);
    await expect(openExternalUrl('javascript:alert(1)')).rejects.toThrow(/Blocked external URL/);
    await expect(openExternalUrl('file:///etc/passwd')).rejects.toThrow(/Blocked external URL/);

    // 2. DaemonGatewayClient v0.3.0 RPCs (answerUserChoice, getSwarmSession, stopSwarm, getSwarmWorkerMessages, sendSessionPrompt swarmMode)
    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    const sampleSwarm: SwarmSessionSnapshot = {
      swarmId: 'swarm-1',
      groupId: 'grp-swarm-1',
      projectId: 'proj-checkout-core',
      coordinatorAgentId: 'agent-1',
      title: 'Checkout Audit Swarm',
      goal: 'Audit checkout idempotency and write tests',
      status: 'active',
      maxWorkers: 4,
      workers: [
        {
          agentId: 'worker-1',
          name: 'auditor',
          roleDirective: 'Inspect checkout flow',
          modelId: 'claude-sonnet-4-5',
          state: 'working',
          workspaceMode: 'worktree',
          tokensUsed: 4_200,
          turnsCompleted: 2,
          lastBoardSeq: 1
        }
      ],
      boardMessages: [
        {
          seq: 1,
          authorName: 'coordinator',
          authorAgentId: 'agent-1',
          content: '@auditor inspect idempotency keys',
          mentions: ['auditor'],
          timestamp: 100
        }
      ],
      createdAt: 100,
      updatedAt: 200
    };

    const mockFetch: FetchFn = async (_input, init) => {
      const req = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params?: unknown;
      };
      rpcCalls.push({ method: req.method, params: req.params });

      let result: unknown;
      switch (req.method) {
        case 'session.send':
          result = { projectId: 'proj-checkout-core', agentId: 'agent-1', runId: 'run-s1', accepted: true };
          break;
        case 'session.answerChoice':
          result = { ok: true, callId: 'call-choice-1', cancelled: false };
          break;
        case 'swarm.getSession':
          result = { swarm: sampleSwarm };
          break;
        case 'swarm.stopAll':
          result = { ok: true, swarm: { ...sampleSwarm, status: 'stopped' } };
          break;
        case 'swarm.getWorkerMessages':
          result = {
            workerAgentId: 'worker-1',
            messages: [
              {
                id: 'wm-1',
                projectId: 'proj-checkout-core',
                agentId: 'worker-1',
                runId: 'run-w1',
                role: 'assistant',
                turn: 1,
                text: 'Found 2 idempotency edge cases.',
                createdAt: 150
              }
            ]
          };
          break;
        default:
          result = null;
      }

      return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:54321',
      daemonToken: 'd'.repeat(64),
      fetchImpl: mockFetch
    });

    await client.sendSessionPrompt({
      projectId: 'proj-checkout-core',
      agentId: 'agent-1',
      prompt: '/swarm audit idempotency',
      swarmMode: true
    });
    const choiceRes = await client.answerUserChoice({
      projectId: 'proj-checkout-core',
      agentId: 'agent-1',
      runId: 'run-s1',
      callId: 'call-choice-1',
      selectedOptionIds: ['opt-a'],
      customText: 'Prefer minimal diff'
    });
    expect(choiceRes.ok).toBe(true);

    const fetchedSwarm = await client.getSwarmSession({
      projectId: 'proj-checkout-core',
      agentId: 'agent-1'
    });
    expect(fetchedSwarm.swarm?.swarmId).toBe('swarm-1');

    const workerMsgs = await client.getSwarmWorkerMessages({
      projectId: 'proj-checkout-core',
      workerAgentId: 'worker-1'
    });
    expect(workerMsgs.messages).toHaveLength(1);

    const stoppedSwarm = await client.stopSwarm({
      projectId: 'proj-checkout-core',
      coordinatorAgentId: 'agent-1'
    });
    expect(stoppedSwarm.swarm?.status).toBe('stopped');

    expect(rpcCalls.map((c) => c.method)).toEqual([
      'session.send',
      'session.answerChoice',
      'swarm.getSession',
      'swarm.getWorkerMessages',
      'swarm.stopAll'
    ]);
    expect(rpcCalls[0]?.params).toMatchObject({ swarmMode: true });

    // 3. WorkbenchStore SSE handling for interaction.choice_*, ui.open_url (+ replay dedup), and swarm.updated
    const openedUrls: string[] = [];
    const snapshot = createDemoWorkbenchSnapshot();
    const activeAgent = snapshot.agents[0]!;
    const store = new WorkbenchStore(snapshot, {
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      }
    });
    store.selectAgent(activeAgent.agentId);

    // 3a. interaction.choice_requested -> submitUserChoice -> resolvedChoicesByCallId
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: activeAgent.projectId,
        agentId: activeAgent.agentId,
        runId: 'run-choice-1',
        seq: 100,
        payload: {
          type: 'interaction.choice_requested',
          callId: 'call-c1',
          question: 'Which approach should we take?',
          options: [
            { id: 'fast', label: 'Fast patch', description: 'Minimal blast radius' },
            { id: 'full', label: 'Full refactor' }
          ],
          allowMultiple: false,
          allowCustomInput: true
        }
      })
    );
    expect(store.getSnapshot().pendingChoicesByAgent[activeAgent.agentId]).toHaveLength(1);

    await store.submitUserChoice(activeAgent.agentId, 'call-c1', {
      selectedOptionIds: ['fast'],
      customText: 'Add unit tests too'
    });
    expect(store.getSnapshot().pendingChoicesByAgent[activeAgent.agentId]).toBeUndefined();
    const resolvedC1 = Object.values(store.getSnapshot().resolvedChoicesByCallId).find(
      (item) => item.callId === 'call-c1'
    );
    expect(resolvedC1).toMatchObject({
      callId: 'call-c1',
      selectedOptionIds: ['fast'],
      selectedLabels: ['Fast patch'],
      customText: 'Add unit tests too'
    });

    // External interaction.choice_resolved event also reconciles cleanly
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: activeAgent.projectId,
        agentId: activeAgent.agentId,
        runId: 'run-choice-1',
        seq: 101,
        payload: {
          type: 'interaction.choice_requested',
          callId: 'call-c2',
          question: 'Proceed with deploy?',
          options: [{ id: 'yes', label: 'Yes' }]
        }
      })
    );
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: activeAgent.projectId,
        agentId: activeAgent.agentId,
        runId: 'run-choice-1',
        seq: 102,
        payload: {
          type: 'interaction.choice_resolved',
          callId: 'call-c2',
          selectedOptionIds: [],
          cancelled: true
        }
      })
    );
    expect(store.getSnapshot().pendingChoicesByAgent[activeAgent.agentId]).toBeUndefined();
    const resolvedC2 = Object.values(store.getSnapshot().resolvedChoicesByCallId).find(
      (item) => item.callId === 'call-c2'
    );
    expect(resolvedC2?.cancelled).toBe(true);

    // 3b. ui.open_url: external_browser opens once, duplicate & historical replays do NOT re-open
    const extEnvelope = createEventEnvelope({
      projectId: activeAgent.projectId,
      agentId: activeAgent.agentId,
      runId: 'run-ui-1',
      seq: 103,
      payload: {
        type: 'ui.open_url',
        url: 'https://example.com/report',
        target: 'external_browser',
        title: 'Report'
      }
    });
    store.ingestEnvelope(extEnvelope);
    store.ingestEnvelope(extEnvelope); // Duplicate replay -> ignored
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: activeAgent.projectId,
        agentId: activeAgent.agentId,
        runId: 'run-ui-old',
        seq: 50, // Older historical seq <= lastSeenSeq (103) -> ignored
        payload: {
          type: 'ui.open_url',
          url: 'https://example.com/stale',
          target: 'external_browser'
        }
      })
    );
    expect(openedUrls).toEqual(['https://example.com/report']);

    // ui.open_url: preview_panel sets previewUrlByAgent and focuses right panel on 'preview'
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: activeAgent.projectId,
        agentId: activeAgent.agentId,
        runId: 'run-ui-1',
        seq: 104,
        payload: {
          type: 'ui.open_url',
          url: 'http://localhost:5173/preview',
          target: 'preview_panel'
        }
      })
    );
    expect(store.getSnapshot().previewUrlByAgent[activeAgent.agentId]).toBe(
      'http://localhost:5173/preview'
    );
    expect(store.getSnapshot().inspectorOpen).toBe(true);
    expect(store.getSnapshot().rightPanelTab).toBe('preview');

    // 3c. swarm.updated transitions into 'active' -> auto-opens 'swarm' tab without hijacking later manual switches
    const liveSwarm: SwarmSessionSnapshot = {
      ...sampleSwarm,
      projectId: activeAgent.projectId,
      coordinatorAgentId: activeAgent.agentId
    };
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: activeAgent.projectId,
        agentId: activeAgent.agentId,
        runId: 'run-swarm-1',
        seq: 105,
        payload: {
          type: 'swarm.updated',
          swarm: liveSwarm
        }
      })
    );
    expect(store.getSnapshot().swarmSessionsByAgent[activeAgent.agentId]?.swarmId).toBe('swarm-1');
    expect(store.getSnapshot().inspectorOpen).toBe(true);
    expect(store.getSnapshot().rightPanelTab).toBe('swarm');

    // User switches away to 'diff'; subsequent active update preserves user's chosen tab
    store.openRightPanel('diff');
    expect(store.getSnapshot().rightPanelTab).toBe('diff');
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: activeAgent.projectId,
        agentId: activeAgent.agentId,
        runId: 'run-swarm-1',
        seq: 106,
        payload: {
          type: 'swarm.updated',
          swarm: { ...liveSwarm, updatedAt: 300 }
        }
      })
    );
    expect(store.getSnapshot().rightPanelTab).toBe('diff');

    // stopSwarm marks session & workers stopped in demo mode
    await store.stopSwarm(activeAgent.agentId);
    expect(store.getSnapshot().swarmSessionsByAgent[activeAgent.agentId]?.status).toBe('stopped');
    expect(store.getSnapshot().swarmSessionsByAgent[activeAgent.agentId]?.workers[0]?.state).toBe(
      'stopped'
    );

    // toggleSwarmMode toggles per-agent and draft swarm flags
    store.toggleSwarmMode(activeAgent.agentId);
    expect(store.getSnapshot().swarmModeByAgent[activeAgent.agentId]).toBe(true);
    store.toggleSwarmMode(activeAgent.agentId);
    expect(store.getSnapshot().swarmModeByAgent[activeAgent.agentId]).toBe(false);

    store.dispose();
  });

  it('supports v0.3.1 native KB picker, native-workbench-client IPC wrappers, dynamic workbench tabs, SSE batching, and swarmMaxWorkers preference', async () => {
    // 1. pickAndReadTextFile: safe null outside Tauri, typed IPC payload inside Tauri
    await expect(pickAndReadTextFile()).resolves.toBeNull();
    const pickedDoc = await pickAndReadTextFile({
      invokeTauri: async <T>(command: string): Promise<T> => {
        expect(command).toBe('pick_and_read_text_file');
        return {
          path: '/workspace/docs/spec.md',
          fileName: 'spec.md',
          content: '# Architecture\nDetails here.',
          sizeBytes: 28,
          isBinary: false
        } as T;
      }
    });
    expect(pickedDoc).toEqual({
      path: '/workspace/docs/spec.md',
      fileName: 'spec.md',
      content: '# Architecture\nDetails here.',
      sizeBytes: 28,
      isBinary: false
    });

    // 2. native-workbench-client: Browser + PTY IPC wrappers & listeners
    expect(isNativeBrowserSupported()).toBe(false);
    expect(isNativePtySupported()).toBe(false);

    const ipcCalls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invokeTauri = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      ipcCalls.push({ cmd: command, args });
      return undefined as T;
    };
    const eventHandlers = new Map<string, (event: { payload: unknown }) => void>();
    const listenTauri = async <T>(
      eventName: string,
      handler: (event: { payload: T }) => void
    ): Promise<() => void> => {
      eventHandlers.set(eventName, handler as (event: { payload: unknown }) => void);
      return () => {
        eventHandlers.delete(eventName);
      };
    };

    expect(isNativeBrowserSupported({ invokeTauri })).toBe(true);
    expect(isNativePtySupported({ invokeTauri })).toBe(true);

    await browserTabOpen(
      { tabId: 'tab-b1', url: 'https://example.com/docs', x: 10.6, y: -4, width: 520.4, height: 700.2 },
      { invokeTauri }
    );
    await browserTabBounds(
      { tabId: 'tab-b1', x: 20, y: 40, width: 500, height: 680, visible: true },
      { invokeTauri }
    );
    await browserTabNavigate({ tabId: 'tab-b1', url: 'example.org/page' }, { invokeTauri });
    await browserTabAction({ tabId: 'tab-b1', action: 'reload' }, { invokeTauri });
    await browserHideAll({ invokeTauri });
    await browserTabClose('tab-b1', { invokeTauri });
    await expect(
      browserTabOpen({ tabId: 'tab-bad', url: 'javascript:alert(1)', x: 0, y: 0, width: 100, height: 100 }, { invokeTauri })
    ).rejects.toThrow(/Blocked browser URL/);

    await ptySpawn({ sessionId: 'pty-1', cwd: '/workspace/repo', cols: 10, rows: 999 }, { invokeTauri });
    await ptyWrite('pty-1', 'ls -la\n', { invokeTauri });
    await ptyResize('pty-1', 120, 36, { invokeTauri });
    await ptyKill('pty-1', { invokeTauri });

    expect(ipcCalls).toEqual([
      {
        cmd: 'browser_tab_open',
        args: { tabId: 'tab-b1', url: 'https://example.com/docs', x: 11, y: 0, width: 520, height: 700 }
      },
      {
        cmd: 'browser_tab_bounds',
        args: { tabId: 'tab-b1', x: 20, y: 40, width: 500, height: 680, visible: true }
      },
      {
        cmd: 'browser_tab_navigate',
        args: { tabId: 'tab-b1', url: 'https://example.org/page' }
      },
      { cmd: 'browser_tab_action', args: { tabId: 'tab-b1', action: 'reload' } },
      { cmd: 'browser_hide_all', args: undefined },
      { cmd: 'browser_tab_close', args: { tabId: 'tab-b1' } },
      { cmd: 'pty_spawn', args: { sessionId: 'pty-1', cwd: '/workspace/repo', cols: 20, rows: 200 } },
      { cmd: 'pty_write', args: { sessionId: 'pty-1', data: 'ls -la\n' } },
      { cmd: 'pty_resize', args: { sessionId: 'pty-1', cols: 120, rows: 36 } },
      { cmd: 'pty_kill', args: { sessionId: 'pty-1' } }
    ]);

    const browserUrls: BrowserUrlChangedEvent[] = [];
    const ptyOutputs: PtyOutputEvent[] = [];
    const ptyExits: PtyExitEvent[] = [];
    const unsubBrowser = await listenBrowserUrlChanged((e) => browserUrls.push(e), { listenTauri });
    const unsubPtyOut = await listenPtyOutput((e) => ptyOutputs.push(e), { listenTauri });
    const unsubPtyExit = await listenPtyExit((e) => ptyExits.push(e), { listenTauri });

    eventHandlers.get(BROWSER_URL_CHANGED_EVENT)?.({ payload: { tabId: 'tab-b1', url: 'https://fugue.dev' } });
    eventHandlers.get(PTY_OUTPUT_EVENT)?.({ payload: { sessionId: 'pty-1', data: 'hello\r\n' } });
    eventHandlers.get(PTY_EXIT_EVENT)?.({ payload: { sessionId: 'pty-1', code: 0 } });

    expect(browserUrls).toEqual([{ tabId: 'tab-b1', url: 'https://fugue.dev' }]);
    expect(ptyOutputs).toEqual([{ sessionId: 'pty-1', data: 'hello\r\n' }]);
    expect(ptyExits).toEqual([{ sessionId: 'pty-1', code: 0 }]);
    unsubBrowser();
    unsubPtyOut();
    unsubPtyExit();
    expect(eventHandlers.size).toBe(0);

    // 3. Dynamic multi-tab workbench state + ui.open_url auto-browser-tab + KB zero-dead-end + swarmMaxWorkers
    const snapshot = createDemoWorkbenchSnapshot();
    snapshot.kbCollections = [];
    snapshot.kbDocuments = [];
    const projectAgent = snapshot.agents.find((a) => a.projectId !== GENERAL_PROJECT_ID)!;
    const store = new WorkbenchStore(snapshot);
    store.selectAgent(projectAgent.agentId);

    const fileTab = store.openWorkbenchTab(projectAgent.agentId, {
      kind: 'files',
      filePath: 'docs/AGENTS.md'
    });
    const termTab1 = store.openWorkbenchTab(projectAgent.agentId, { kind: 'terminal' });
    const termTab2 = store.openWorkbenchTab(projectAgent.agentId, { kind: 'terminal' });
    expect(fileTab.title).toBe('AGENTS.md');
    expect(termTab1.id).not.toBe(termTab2.id);
    expect(termTab1.ptySessionId).toBe(termTab1.id);
    expect(store.getSnapshot().workbenchTabsByAgent[projectAgent.agentId]).toHaveLength(3);
    expect(store.getSnapshot().activeWorkbenchTabIdByAgent[projectAgent.agentId]).toBe(termTab2.id);

    // New-tab launcher morphing in-place into a browser tab
    const launcherTab = store.openWorkbenchTab(projectAgent.agentId, { kind: 'new-tab' });
    store.updateWorkbenchTab(projectAgent.agentId, launcherTab.id, {
      kind: 'browser',
      url: 'https://fugue.dev/guide'
    });
    const morphed = store
      .getSnapshot()
      .workbenchTabsByAgent[projectAgent.agentId]?.find((t) => t.id === launcherTab.id);
    expect(morphed?.kind).toBe('browser');
    expect(morphed?.title).toBe('fugue.dev');
    expect(store.getSnapshot().previewUrlByAgent[projectAgent.agentId]).toBe('https://fugue.dev/guide');

    // ui.open_url preview_panel opens a new browser tab automatically
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: projectAgent.projectId,
        agentId: projectAgent.agentId,
        runId: 'run-browser-1',
        seq: 201,
        payload: {
          type: 'ui.open_url',
          url: 'http://localhost:3000/dashboard',
          target: 'preview_panel',
          title: 'Local App'
        }
      })
    );
    const activeAfterOpenUrl = store
      .getSnapshot()
      .workbenchTabsByAgent[projectAgent.agentId]?.find(
        (t) => t.id === store.getSnapshot().activeWorkbenchTabIdByAgent[projectAgent.agentId]
      );
    expect(activeAfterOpenUrl).toMatchObject({
      kind: 'browser',
      title: 'Local App',
      url: 'http://localhost:3000/dashboard'
    });

    // Closing all tabs closes the right workbench drawer cleanly
    const currentTabIds = (store.getSnapshot().workbenchTabsByAgent[projectAgent.agentId] ?? []).map(
      (t) => t.id
    );
    for (const id of currentTabIds) {
      store.closeWorkbenchTab(projectAgent.agentId, id);
    }
    expect(store.getSnapshot().workbenchTabsByAgent[projectAgent.agentId]).toBeUndefined();
    expect(store.getSnapshot().inspectorOpen).toBe(false);

    // Zero dead-end KB ingest: empty collections automatically create a default collection
    const ingestedDoc = await store.ingestKbDocument({
      collectionId: '',
      lineageId: 'lin-auto-1',
      title: 'Onboarding Guide',
      version: 'v1.0',
      effectiveFrom: '2026-12-16',
      accessTier: 'internal',
      sourceUri: 'onboarding.md',
      content: '# Welcome\nZero dead-end KB import.',
      scope: 'global'
    });
    expect(store.getSnapshot().kbCollections).toHaveLength(1);
    expect(ingestedDoc.collectionId).toBe(store.getSnapshot().kbCollections[0]?.collectionId);
    expect(store.getSnapshot().kbDocuments).toHaveLength(1);

    // swarmMaxWorkers preference clamping (3..8)
    await store.updateGeneralPreferences({ swarmMaxWorkers: 7 });
    expect(store.getSnapshot().generalPreferences.swarmMaxWorkers).toBe(7);
    await store.updateGeneralPreferences({ swarmMaxWorkers: 99 });
    expect(store.getSnapshot().generalPreferences.swarmMaxWorkers).toBe(8);
    await store.updateGeneralPreferences({ swarmMaxWorkers: 1 });
    expect(store.getSnapshot().generalPreferences.swarmMaxWorkers).toBe(3);

    // 4. Anti-lag high-concurrency SSE delta batching (zero synchronous per-token setState)
    vi.useFakeTimers();
    try {
      let notifications = 0;
      const unsubStore = store.subscribe(() => {
        notifications += 1;
      });
      const bgAgent = snapshot.agents.find((a) => a.agentId !== projectAgent.agentId)!;

      // Burst 10 background deltas -> 0 synchronous notifications, waits for background 96ms window
      for (let i = 1; i <= 10; i += 1) {
        store.ingestEnvelope(
          createEventEnvelope({
            projectId: bgAgent.projectId,
            agentId: bgAgent.agentId,
            runId: 'run-bg-1',
            seq: 300 + i,
            payload: { type: 'message.delta', turn: 1, channel: 'text', delta: `b${i} ` }
          })
        );
      }
      expect(notifications).toBe(0);
      await vi.advanceTimersByTimeAsync(30);
      expect(notifications).toBe(0); // Still coalescing in background 96ms lane

      // Foreground delta arrives -> upgrades timer immediately to 24ms fast lane & flushes both in 1 notification
      store.ingestEnvelope(
        createEventEnvelope({
          projectId: projectAgent.projectId,
          agentId: projectAgent.agentId,
          runId: 'run-fg-1',
          seq: 401,
          payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'fg-chunk' }
        })
      );
      expect(notifications).toBe(0);
      await vi.advanceTimersByTimeAsync(25);
      expect(notifications).toBe(1);
      expect(store.getSnapshot().lastSeenSeqByProject[projectAgent.projectId]).toBeGreaterThanOrEqual(401);
      expect(store.getSnapshot().lastSeenSeqByProject[bgAgent.projectId]).toBeGreaterThanOrEqual(310);

      unsubStore();
    } finally {
      vi.useRealTimers();
    }

    store.dispose();
  });

  it('v0.3.2 P0 hotfix: single global SSE across 10 project switches, reader.cancel(), stale watchdog, RPC timeout, instant optimistic stop, and mid-run steering', async () => {
    const encoder = new TextEncoder();

    // 1. DaemonGatewayClient: subscribeAllEvents per-project seq dedup + reader.cancel() on close
    let globalStreamCancelled = false;
    const globalUrls: string[] = [];
    const envProjA = createEventEnvelope({
      projectId: 'proj-a',
      agentId: 'agent-a',
      runId: 'run-a',
      seq: 2,
      payload: { type: 'run.started', modelId: 'deepseek-flash', workspaceRoot: '/ws/a' }
    });
    const envProjB = createEventEnvelope({
      projectId: 'proj-b',
      agentId: 'agent-b',
      runId: 'run-b',
      seq: 1, // Lower than proj-a's seq=2; MUST NOT be dropped by per-project dedup
      payload: { type: 'run.started', modelId: 'deepseek-flash', workspaceRoot: '/ws/b' }
    });

    const globalClient = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55111',
      daemonToken: 'e'.repeat(64),
      clientId: 'fugue_test_client',
      defaultRpcTimeoutMs: 40,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          globalUrls.push(url);
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `id: 2\nevent: run.started\ndata: ${JSON.stringify(envProjA)}\n\n` +
                    `id: 1\nevent: run.started\ndata: ${JSON.stringify(envProjB)}\n\n`
                )
              );
            },
            cancel() {
              globalStreamCancelled = true;
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          });
        }
        // Hanging RPC to verify timeout enforcement
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
    });

    const crossProjectEvents: EventEnvelope[] = [];
    const sub = globalClient.subscribeAllEvents({
      onEnvelope: (env) => crossProjectEvents.push(env),
      staleTimeoutMs: 0
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(globalUrls).toEqual(['http://127.0.0.1:55111/events?scope=all&clientId=fugue_test_client']);
    expect(crossProjectEvents.map((e) => `${e.projectId}:${e.seq}`)).toEqual(['proj-a:2', 'proj-b:1']);

    sub.close();
    await sub.done;
    expect(globalStreamCancelled).toBe(true);

    // Verify RPC timeout rejects cleanly instead of hanging forever
    await expect(globalClient.call('project.inspectGit', { projectId: 'proj-a' })).rejects.toThrow(
      /timed out after 40ms/i
    );

    // 2. Stale-stream watchdog cancels a silent stalled SSE connection and reconnects automatically
    let stallAttempts = 0;
    let firstStalledCancelled = false;
    const watchdogClient = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55112',
      daemonToken: 'f'.repeat(64),
      defaultReconnectDelayMs: 5,
      fetchImpl: async () => {
        stallAttempts += 1;
        if (stallAttempts === 1) {
          return new Response(
            new ReadableStream<Uint8Array>({
              start() {
                // Silent hang: never sends bytes or closes
              },
              cancel() {
                firstStalledCancelled = true;
              }
            }),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
          );
        }
        return new Response(
          makeChunkedStream([
            `id: 1\nevent: run.started\ndata: ${JSON.stringify(envProjB)}\n\n`
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }
    });

    const recoveredEvents: EventEnvelope[] = [];
    const watchdogSub = watchdogClient.subscribeAllEvents({
      onEnvelope: (env) => {
        recoveredEvents.push(env);
        watchdogSub.close();
      },
      staleTimeoutMs: 35,
      reconnectDelayMs: 5,
      maxReconnectAttempts: 2
    });
    await watchdogSub.done;
    expect(firstStalledCancelled).toBe(true);
    expect(stallAttempts).toBe(2);
    expect(recoveredEvents).toHaveLength(1);

    // 3. WorkbenchStore: 10 project switches keep EXACTLY 1 global SSE stream + instant optimistic stop + mid-run live steering
    const sseOpenUrls: string[] = [];
    let liveStreamCancelled = false;
    const sentRpcCalls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
    let resolveHangingAbort: (() => void) | undefined;

    const liveClient = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55113',
      daemonToken: 'a'.repeat(64),
      clientId: 'fugue_wb_single',
      defaultRpcTimeoutMs: 5_000,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          sseOpenUrls.push(url);
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(encoder.encode(': subscribed scope=all\n\n'));
              },
              cancel() {
                liveStreamCancelled = true;
              }
            }),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
          );
        }

        const req = JSON.parse(String(init?.body)) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        sentRpcCalls.push({ method: req.method, params: req.params });

        if (req.method === 'session.abort') {
          // Simulate a congested/slow abort RPC that doesn't resolve immediately
          await new Promise<void>((resolve) => {
            resolveHangingAbort = resolve;
          });
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { ok: true, aborted: true } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        let result: unknown = null;
        switch (req.method) {
          case 'gateway.ping':
            result = { ok: true, status: 'ready', timestamp: 1 };
            break;
          case 'project.list':
            result = [
              { projectId: 'proj-1', name: 'Alpha', workspaceRoot: '/ws/alpha', createdAt: 1 },
              { projectId: 'proj-2', name: 'Beta', workspaceRoot: '/ws/beta', createdAt: 2 }
            ];
            break;
          case 'agent.list': {
            const pId = String(req.params?.projectId ?? '');
            if (pId === 'proj-1') {
              result = [
                {
                  agentId: 'ag-1',
                  projectId: 'proj-1',
                  displayName: 'Alpha Agent',
                  engineType: 'native',
                  modelId: 'deepseek-flash',
                  isolationMode: 'shared_tree',
                  lifecycleState: 'WAITING',
                  createdAt: 10
                }
              ];
            } else if (pId === 'proj-2') {
              result = [
                {
                  agentId: 'ag-2',
                  projectId: 'proj-2',
                  displayName: 'Beta Agent',
                  engineType: 'native',
                  modelId: 'deepseek-flash',
                  isolationMode: 'shared_tree',
                  lifecycleState: 'WAITING',
                  createdAt: 11
                }
              ];
            } else {
              result = [];
            }
            break;
          }
          case 'session.getHistory':
            result = {
              projectId: req.params?.projectId,
              agentId: req.params?.agentId,
              latestSeq: 0,
              messages: [],
              inspectorTurns: [],
              pendingApprovals: [],
              pendingChoices: []
            };
            break;
          case 'session.send':
            result = {
              projectId: req.params?.projectId,
              agentId: req.params?.agentId,
              runId: 'run-active-1',
              accepted: true,
              queued: true
            };
            break;
          case 'collab.listGroups':
          case 'collab.listMembers':
          case 'collab.listTasks':
          case 'collab.listBoardMessages':
          case 'kb.listCollections':
          case 'kb.listDocuments':
            result = [];
            break;
          case 'model.listProfiles':
          case 'model.listConfigured':
            result = { models: [] };
            break;
          case 'provider.listCredentials':
            result = { credentials: [], accounts: [] };
            break;
          case 'bridge.listStatus':
            result = { bridges: [] };
            break;
          case 'permissions.getPolicy':
            result = {
              policy: {
                mode: 'auto',
                workspaceWritePolicy: 'auto',
                allowSafeReadOnlyShell: true,
                allowedCommandPrefixes: [],
                deniedCommandPatterns: []
              }
            };
            break;
          case 'preferences.get':
            result = {
              preferences: {
                customInstructions: '',
                defaultExpandThinking: false,
                desktopNotifications: true
              }
            };
            break;
          case 'mcp.listServers':
            result = { servers: [], statuses: [] };
            break;
          case 'swarm.getSession':
            result = { swarm: null };
            break;
          case 'workspace.gitDiff':
            result = { isGitRepo: false, files: [] };
            break;
          default:
            result = null;
        }

        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    await (
      store as unknown as {
        hydrateLiveSession: (
          client: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      liveClient,
      { port: 55113, baseUrl: 'http://127.0.0.1:55113', daemonToken: 'a'.repeat(64) },
      'env'
    );

    // Switch projects 10 times -> MUST remain strictly 1 global SSE connection
    for (let i = 0; i < 10; i += 1) {
      store.selectProject(i % 2 === 0 ? 'proj-2' : 'proj-1');
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(sseOpenUrls).toEqual(['http://127.0.0.1:55113/events?scope=all&clientId=fugue_wb_single']);

    // Put ag-1 into WORKING state with an active streaming message
    store.selectAgent('ag-1');
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-active-1',
        seq: 1,
        payload: { type: 'run.started', modelId: 'deepseek-flash', workspaceRoot: '/ws/alpha' }
      })
    );
    expect(store.getSnapshot().agents.find((a) => a.agentId === 'ag-1')?.lifecycleState).toBe(
      'WORKING'
    );

    // Mid-run live steering: sendPrompt while WORKING dispatches session.send & deduplicates on echo
    await store.sendPrompt('Check edge cases first');
    const sendCall = sentRpcCalls.find((c) => c.method === 'session.send');
    expect(sendCall?.params).toMatchObject({
      projectId: 'proj-1',
      agentId: 'ag-1',
      prompt: 'Check edge cases first'
    });
    const steerClientMsgId = String(sendCall?.params?.clientMessageId ?? '');
    expect(steerClientMsgId.length).toBeGreaterThan(0);
    expect(store.getSnapshot().agents.find((a) => a.agentId === 'ag-1')?.lifecycleState).toBe(
      'WORKING'
    );
    // Echoing back message.user with same clientMessageId MUST NOT duplicate bubble
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-active-1',
        seq: 2,
        payload: {
          type: 'message.user',
          turn: 1,
          messageId: steerClientMsgId,
          text: 'Check edge cases first',
          source: 'user'
        }
      })
    );
    expect(
      store.getSnapshot().messages.filter((m) => m.agentId === 'ag-1' && m.role === 'user')
    ).toHaveLength(1);

    // Instant optimistic stop: clears WORKING & agentActivityById IMMEDIATELY while session.abort RPC is still pending!
    const abortPromise = store.abortActiveRun('ag-1');
    expect(store.getSnapshot().agents.find((a) => a.agentId === 'ag-1')?.lifecycleState).toBe(
      'WAITING'
    );
    expect(store.getSnapshot().agentActivityById['ag-1']).toBeUndefined();

    resolveHangingAbort?.();
    await abortPromise;

    store.dispose();
    expect(liveStreamCancelled).toBe(true);
  });

  it('v0.3.3 coalesces workspace.gitDiff bursts with a 350ms trailing debounce and cleans up on dispose', async () => {
    let diffRpcCalls = 0;

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55114',
      daemonToken: 'b'.repeat(64),
      clientId: 'fugue_wb_debounce',
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(': connected\n\n'));
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          });
        }

        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: string;
          method: string;
          params?: Record<string, unknown>;
        };
        let result: unknown = null;
        switch (req.method) {
          case 'gateway.ping':
            result = { ok: true };
            break;
          case 'project.list':
            result = [
              {
                projectId: 'proj-debounce',
                name: 'Debounce',
                workspaceRoot: '/ws/debounce',
                createdAt: 1_700_000_000_000
              }
            ];
            break;
          case 'agent.list':
            result =
              req.params?.projectId === 'proj-debounce'
                ? [
                    {
                      agentId: 'ag-debounce',
                      projectId: 'proj-debounce',
                      displayName: 'Alpha',
                      engineType: 'native',
                      modelId: 'deepseek-flash',
                      lifecycleState: 'WAITING',
                      createdAt: 1_700_000_000_000
                    }
                  ]
                : [];
            break;
          case 'collab.listGroups':
          case 'collab.listMembers':
          case 'collab.listTasks':
          case 'collab.listBoardMessages':
          case 'kb.listCollections':
          case 'kb.listDocuments':
            result = [];
            break;
          case 'model.listProfiles':
          case 'model.listConfigured':
            result = { models: [] };
            break;
          case 'provider.listCredentials':
            result = { credentials: [], accounts: [] };
            break;
          case 'bridge.listStatus':
            result = { bridges: [] };
            break;
          case 'permissions.getPolicy':
            result = {
              policy: {
                mode: 'auto',
                workspaceWritePolicy: 'auto',
                allowSafeReadOnlyShell: true,
                allowedCommandPrefixes: [],
                deniedCommandPatterns: []
              }
            };
            break;
          case 'preferences.get':
            result = {
              preferences: {
                customInstructions: '',
                defaultExpandThinking: false,
                desktopNotifications: true
              }
            };
            break;
          case 'mcp.listServers':
            result = { servers: [], statuses: [] };
            break;
          case 'swarm.getSession':
            result = { swarm: null };
            break;
          case 'session.getHistory':
            result = {
              projectId: req.params?.projectId,
              agentId: req.params?.agentId,
              latestSeq: 0,
              messages: [],
              inspectorTurns: [],
              pendingApprovals: [],
              pendingChoices: []
            };
            break;
          case 'workspace.gitDiff':
            diffRpcCalls += 1;
            result = {
              isGitRepo: true,
              branch: 'main',
              files: [
                {
                  path: `src/change-${diffRpcCalls}.ts`,
                  status: 'modified',
                  staged: false,
                  additions: 3,
                  deletions: 1,
                  diff: '+export const ok = true;'
                }
              ]
            };
            break;
          default:
            result = null;
        }

        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    await (
      store as unknown as {
        hydrateLiveSession: (
          client: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      client,
      { port: 55114, baseUrl: 'http://127.0.0.1:55114', daemonToken: 'b'.repeat(64) },
      'env'
    );

    // Flush any startup diff refresh before starting deterministic fake-timer assertions
    await store.refreshWorkspaceDiff('ag-debounce', { immediate: true });
    diffRpcCalls = 0;

    expect(WORKSPACE_DIFF_DEBOUNCE_MS).toBe(350);
    vi.useFakeTimers();
    try {
      const burstPromises: Array<ReturnType<WorkbenchStore['refreshWorkspaceDiff']>> = [];
      for (let i = 0; i < 5; i += 1) {
        burstPromises.push(store.refreshWorkspaceDiff('ag-debounce'));
        if (i < 4) {
          vi.advanceTimersByTime(100);
        }
      }

      // Still inside trailing 350ms window after the 5th call -> zero gitDiff RPCs yet
      vi.advanceTimersByTime(349);
      expect(diffRpcCalls).toBe(0);

      // Crossing trailing 350ms threshold executes exactly 1 coalesced RPC for all 5 callers
      await vi.advanceTimersByTimeAsync(1);
      const burstResults = await Promise.all(burstPromises);
      expect(diffRpcCalls).toBe(1);
      for (const res of burstResults) {
        expect(res?.files[0]?.path).toBe('src/change-1.ts');
      }

      // Disposing cancels any pending debounced refresh and resolves awaiting callers to null
      const pendingBeforeDispose = store.refreshWorkspaceDiff('ag-debounce');
      store.dispose();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await pendingBeforeDispose).toBeNull();
      expect(diffRpcCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('v0.3.3 isolates per-agent messagesByAgent array references during background streaming', async () => {
    const dataset = createDemoWorkbenchSnapshot();
    const store = new WorkbenchStore(dataset);
    const initial = store.getSnapshot();

    const foregroundAgent = initial.agents.find((a) => a.agentId === initial.activeAgentId)!;
    const backgroundAgent = initial.agents.find((a) => a.agentId !== foregroundAgent.agentId)!;
    expect(foregroundAgent).toBeDefined();
    expect(backgroundAgent).toBeDefined();

    const initialForegroundBucket = initial.messagesByAgent[foregroundAgent.agentId];
    const initialBackgroundBucket = initial.messagesByAgent[backgroundAgent.agentId];
    expect(initialForegroundBucket).toEqual(
      initial.messages.filter((m) => m.agentId === foregroundAgent.agentId)
    );

    // Stream thinking + text deltas into the background agent
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: backgroundAgent.projectId,
        agentId: backgroundAgent.agentId,
        runId: 'run-bg-iso-1',
        seq: 101,
        payload: {
          type: 'message.delta',
          turn: 9,
          channel: 'thinking',
          delta: 'Analyzing module boundaries...'
        }
      })
    );
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: backgroundAgent.projectId,
        agentId: backgroundAgent.agentId,
        runId: 'run-bg-iso-1',
        seq: 102,
        payload: {
          type: 'message.delta',
          turn: 9,
          channel: 'text',
          delta: 'Background patch verified.'
        }
      })
    );

    // Wait past background batcher cadence (96ms) so applyStreamBatches commits
    await new Promise((resolve) => setTimeout(resolve, 140));

    const afterStream = store.getSnapshot();
    // Foreground agent keeps exact array reference (strict ===)
    expect(afterStream.messagesByAgent[foregroundAgent.agentId]).toBe(initialForegroundBucket);
    // Background agent received a new isolated array matching state.messages
    expect(afterStream.messagesByAgent[backgroundAgent.agentId]).not.toBe(initialBackgroundBucket);
    expect(afterStream.messagesByAgent[backgroundAgent.agentId]).toEqual(
      afterStream.messages.filter((m) => m.agentId === backgroundAgent.agentId)
    );
    const streamedBubble = afterStream.messagesByAgent[backgroundAgent.agentId]?.at(-1);
    expect(streamedBubble?.thinking).toContain('Analyzing module boundaries');
    expect(streamedBubble?.text).toContain('Background patch verified.');

    // Non-streaming message mutation on background agent also preserves foreground ref
    store.ingestEnvelope(
      createEventEnvelope({
        projectId: backgroundAgent.projectId,
        agentId: backgroundAgent.agentId,
        runId: 'run-bg-iso-2',
        seq: 103,
        payload: {
          type: 'message.user',
          turn: 10,
          messageId: 'bg-user-msg-10',
          text: 'Follow-up check',
          source: 'user'
        }
      })
    );
    const afterUserMsg = store.getSnapshot();
    expect(afterUserMsg.messagesByAgent[foregroundAgent.agentId]).toBe(initialForegroundBucket);
    expect(afterUserMsg.messagesByAgent[backgroundAgent.agentId]?.at(-1)?.text).toBe(
      'Follow-up check'
    );

    store.dispose();
  });

  it('v0.3.3 computes read-only estimated turn & session USD costs and cache savings accurately', () => {
    const claudePricing = { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0 };

    // Total-inclusive prompt tokens (demo-data / OpenAI / DeepSeek / Gemini convention)
    const inclusiveCost = computeTurnEstimatedCost(
      {
        inputTokens: 119_100,
        cacheReadTokens: 98_240,
        cacheWriteTokens: 12_450,
        outputTokens: 1_280
      },
      claudePricing
    );
    expect(inclusiveCost).not.toBeNull();
    expect(inclusiveCost!.inputCostUsd).toBeCloseTo(0.02523, 6);
    expect(inclusiveCost!.cacheReadCostUsd).toBeCloseTo(0.029472, 6);
    expect(inclusiveCost!.cacheWriteCostUsd).toBeCloseTo(0.0466875, 6);
    expect(inclusiveCost!.outputCostUsd).toBeCloseTo(0.0192, 6);
    expect(inclusiveCost!.totalCostUsd).toBeCloseTo(0.1205895, 6);
    expect(inclusiveCost!.cacheSavingsUsd).toBeCloseTo(0.265248, 6);

    // Live Anthropic API convention where input_tokens is uncached-only (< cacheRead + cacheWrite)
    const anthropicLiveCost = computeTurnEstimatedCost(
      {
        inputTokens: 120,
        cacheReadTokens: 2_800,
        cacheWriteTokens: 450,
        outputTokens: 195
      },
      claudePricing
    );
    expect(anthropicLiveCost).not.toBeNull();
    expect(anthropicLiveCost!.inputCostUsd).toBeCloseTo((120 * 3.0) / 1_000_000, 6);
    expect(anthropicLiveCost!.cacheReadCostUsd).toBeCloseTo((2_800 * 0.3) / 1_000_000, 6);
    expect(anthropicLiveCost!.cacheWriteCostUsd).toBeCloseTo((450 * 3.75) / 1_000_000, 6);
    expect(anthropicLiveCost!.outputCostUsd).toBeCloseTo((195 * 15.0) / 1_000_000, 6);

    // Missing usage or pricing returns null cleanly (no fake $0.00 noise)
    expect(computeTurnEstimatedCost(undefined, claudePricing)).toBeNull();
    expect(
      computeTurnEstimatedCost(
        { inputTokens: 1_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 100 },
        undefined
      )
    ).toBeNull();

    // Session aggregation sums priced turns and tracks savings
    const sessionCost = computeSessionEstimatedCost(
      [
        {
          modelId: 'claude-sonnet-4-5',
          usage: {
            inputTokens: 119_100,
            cacheReadTokens: 98_240,
            cacheWriteTokens: 12_450,
            outputTokens: 1_280
          }
        },
        {
          modelId: 'claude-sonnet-4-5'
        },
        {
          modelId: 'claude-sonnet-4-5',
          usage: {
            inputTokens: 20_000,
            cacheReadTokens: 15_000,
            cacheWriteTokens: 0,
            outputTokens: 500
          }
        }
      ],
      { id: 'claude-sonnet-4-5', pricingPerMillion: claudePricing }
    );
    expect(sessionCost).not.toBeNull();
    expect(sessionCost!.pricedTurnCount).toBe(2);
    expect(sessionCost!.totalTurnCount).toBe(3);
    expect(sessionCost!.totalCostUsd).toBeCloseTo(0.1205895 + 0.027, 6);
    expect(sessionCost!.cacheSavingsUsd).toBeCloseTo(0.265248 + 0.0405, 6);
    expect(computeSessionEstimatedCost([{ modelId: 'custom-unpriced' }])).toBeNull();

    // Compact USD formatting thresholds
    expect(formatUsdCost(0)).toBe('$0.00');
    expect(formatUsdCost(0.00004)).toBe('<$0.0001');
    expect(formatUsdCost(0.0042)).toBe('$0.0042');
    expect(formatUsdCost(0.1206)).toBe('$0.121');
    expect(formatUsdCost(1.246)).toBe('$1.25');
  });

  it('v0.4.0 wires kb.ingestFile, kb.updateEmbeddingConfig, and Electron desktopBridge IPC without @tauri-apps', async () => {
    const bridgeResolved = await resolveDaemonConnection({
      desktopBridge: {
        getDaemonConnection: async () => ({
          port: 55200,
          daemonToken: 'e'.repeat(64),
          baseUrl: 'http://127.0.0.1:55200'
        })
      }
    });
    expect(bridgeResolved.mode).toBe('live');
    if (bridgeResolved.mode === 'live') {
      expect(bridgeResolved.connection.port).toBe(55200);
    }

    const bridgeRestarted = await restartDaemonConnection({
      desktopBridge: {
        restartDaemon: async () => ({
          port: 55201,
          daemonToken: 'f'.repeat(64),
          baseUrl: 'http://127.0.0.1:55201'
        })
      }
    });
    expect(bridgeRestarted.mode).toBe('live');
    if (bridgeRestarted.mode === 'live') {
      expect(bridgeRestarted.connection.port).toBe(55201);
    }

    const pickedDir = await pickWorkspaceDirectory({
      desktopBridge: {
        pickWorkspaceDirectory: async () => '/workspaces/fugue-electron'
      }
    });
    expect(pickedDir).toBe('/workspaces/fugue-electron');

    const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55200',
      daemonToken: 'e'.repeat(64),
      clientId: 'fugue_wb_kb_v040',
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(': connected\n\n'));
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          });
        }
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: string;
          method: string;
          params?: Record<string, unknown>;
        };
        rpcCalls.push({ method: req.method, params: req.params });
        let result: unknown = null;
        switch (req.method) {
          case 'gateway.ping':
            result = { ok: true };
            break;
          case 'project.list':
          case 'agent.list':
          case 'collab.listGroups':
          case 'collab.listMembers':
          case 'collab.listTasks':
          case 'collab.listBoardMessages':
          case 'kb.listCollections':
            result = [];
            break;
          case 'kb.createCollection':
            result = {
              collectionId: 'col-global-1',
              name: String(req.params?.name ?? 'Global Knowledge'),
              scope: 'global',
              defaultTier: 'internal',
              embeddingModel: 'text-embedding-3-small',
              embeddingDim: 1536,
              createdAt: 1_700_000_000_000
            };
            break;
          case 'kb.ingestFile':
            result = {
              status: 'ingested',
              doc: {
                docId: 'doc-pdf-1',
                collectionId: String(req.params?.collectionId ?? 'col-global-1'),
                lineageId: String(req.params?.lineageId ?? 'lin-spec'),
                title: String(req.params?.title ?? 'Spec'),
                version: String(req.params?.version ?? 'v1.0'),
                status: 'active',
                effectiveFrom: String(req.params?.effectiveFrom ?? '2026-12-16'),
                accessTier: 'internal',
                sourceUri: String(req.params?.filePath ?? req.params?.fileName ?? 'spec.pdf'),
                fileSha256: 'abc123',
                indexedAt: 1_700_000_000_100
              },
              chunkCount: 4,
              sectionCount: 2,
              format: 'pdf',
              extractedChars: 4_820,
              pageCount: 3
            };
            break;
          case 'kb.listDocuments':
            result = [
              {
                docId: 'doc-pdf-1',
                collectionId: 'col-global-1',
                lineageId: 'lin-spec',
                title: 'Architecture Spec',
                version: 'v1.0',
                status: 'active',
                effectiveFrom: '2026-12-16',
                accessTier: 'internal',
                sourceUri: '/docs/spec.pdf',
                fileSha256: 'abc123',
                indexedAt: 1_700_000_000_100
              }
            ];
            break;
          case 'kb.getEmbeddingConfig':
            result = {
              config: { mode: 'auto' },
              status: {
                activeMode: 'hash',
                modelId: 'local-hash-256',
                dimensions: 256,
                configured: false
              }
            };
            break;
          case 'kb.updateEmbeddingConfig':
            result = {
              config: {
                mode: 'openai-compat',
                baseUrl: 'https://api.openai.com/v1',
                model: 'text-embedding-3-small',
                credentialProviderId: 'openai'
              },
              status: {
                activeMode: 'openai-compat',
                modelId: 'text-embedding-3-small',
                dimensions: 1536,
                configured: true,
                baseUrl: 'https://api.openai.com/v1',
                credentialProviderId: 'openai'
              }
            };
            break;
          case 'model.listProfiles':
          case 'model.listConfigured':
            result = { models: [] };
            break;
          case 'provider.listCredentials':
            result = { credentials: [], accounts: [] };
            break;
          case 'bridge.listStatus':
            result = { bridges: [] };
            break;
          case 'permissions.getPolicy':
            result = {
              policy: {
                mode: 'auto',
                workspaceWritePolicy: 'auto',
                allowSafeReadOnlyShell: true,
                allowedCommandPrefixes: [],
                deniedCommandPatterns: []
              }
            };
            break;
          case 'preferences.get':
            result = {
              preferences: {
                customInstructions: '',
                defaultExpandThinking: false,
                desktopNotifications: true
              }
            };
            break;
          case 'mcp.listServers':
            result = { servers: [], statuses: [] };
            break;
          default:
            result = null;
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    await (
      store as unknown as {
        hydrateLiveSession: (
          client: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      client,
      { port: 55200, baseUrl: 'http://127.0.0.1:55200', daemonToken: 'e'.repeat(64) },
      'env'
    );

    expect(store.getSnapshot().kbEmbeddingConfig.mode).toBe('auto');
    expect(store.getSnapshot().kbEmbeddingStatus.activeMode).toBe('hash');

    const ingestRes = await store.ingestKbFile({
      collectionId: '',
      filePath: '/docs/spec.pdf',
      fileName: 'spec.pdf',
      lineageId: 'lin-spec',
      title: 'Architecture Spec',
      version: 'v1.0',
      effectiveFrom: '2026-12-16',
      accessTier: 'internal',
      scope: 'global'
    });
    expect(ingestRes.format).toBe('pdf');
    expect(ingestRes.pageCount).toBe(3);
    expect(ingestRes.extractedChars).toBe(4_820);
    expect(store.getSnapshot().kbDocuments.some((d) => d.docId === 'doc-pdf-1')).toBe(true);
    expect(rpcCalls.some((c) => c.method === 'kb.ingestFile' && c.params?.filePath === '/docs/spec.pdf')).toBe(
      true
    );

    const embedRes = await store.updateKbEmbeddingConfig({
      mode: 'openai-compat',
      baseUrl: 'https://api.openai.com/v1',
      model: 'text-embedding-3-small',
      credentialProviderId: 'openai'
    });
    expect(embedRes.status.activeMode).toBe('openai-compat');
    expect(embedRes.status.dimensions).toBe(1536);
    expect(store.getSnapshot().kbEmbeddingConfig.mode).toBe('openai-compat');
    expect(store.getSnapshot().kbEmbeddingStatus.configured).toBe(true);

    store.dispose();
  });

  it('v0.4.0 handles in-place menu checkForUpdate up-to-date toast, error toast, and auto-download', async () => {
    let nextCheckResult: { version: string; currentVersion: string } | null = null;
    let shouldThrow = false;
    let downloadCalls = 0;

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
      updaterClient: {
        supported: true,
        getAppVersion: async () => '0.4.0',
        checkForUpdate: async () => {
          if (shouldThrow) {
            throw new Error('Network unreachable');
          }
          return nextCheckResult;
        },
        downloadUpdate: async (onProgress) => {
          downloadCalls += 1;
          onProgress?.({ downloaded: 50, total: 100, percent: 50 });
          onProgress?.({ downloaded: 100, total: 100, percent: 100 });
        },
        installAndRestart: async () => undefined
      }
    });

    // Background silent check returning up-to-date MUST NOT pop floating toast
    await store.checkForUpdate({ silent: true, source: 'auto' });
    expect(store.getSnapshot().updateState.status).toBe('up-to-date');
    expect(store.getSnapshot().updateNotice).toBeNull();

    // Menu check returning up-to-date emits compact up-to-date toast and dismisses cleanly
    await store.checkForUpdate({ silent: false, source: 'menu' });
    expect(store.getSnapshot().updateState.checkSource).toBe('menu');
    expect(store.getSnapshot().updateNotice).toMatchObject({
      kind: 'up-to-date',
      version: '0.4.0'
    });
    store.dismissUpdateNotice();
    expect(store.getSnapshot().updateNotice).toBeNull();

    // Menu check encountering an error surfaces error notice
    shouldThrow = true;
    await store.checkForUpdate({ silent: false, source: 'menu' });
    expect(store.getSnapshot().updateState.status).toBe('error');
    expect(store.getSnapshot().updateNotice).toMatchObject({
      kind: 'error',
      message: 'Network unreachable'
    });

    // Menu check discovering an update auto-downloads even when background autoDownload is off
    shouldThrow = false;
    store.setAutoDownloadUpdates(false);
    nextCheckResult = { version: '0.4.1', currentVersion: '0.4.0' };
    await store.checkForUpdate({ silent: false, source: 'menu' });
    expect(downloadCalls).toBe(1);
    expect(store.getSnapshot().updateState.status).toBe('ready');
    expect(store.getSnapshot().updateState.latestVersion).toBe('0.4.1');
    expect(store.getSnapshot().updateNotice).toBeNull();

    store.dispose();
  });

  it('v0.4.0 computes Swarm Hive hex geometry and deterministic timeline scrubber step snapshots', () => {
    const hexPts = computeSwarmHiveHexPoints(0, 0, 44).split(' ');
    expect(hexPts).toHaveLength(6);

    const session: SwarmSessionSnapshot = {
      swarmId: 'swarm-hive-1',
      groupId: 'grp-hive-1',
      projectId: 'proj-1',
      coordinatorAgentId: 'ag-coord',
      title: 'v0.4.0 Electron Launch',
      goal: 'Ship Electron shell, encrypted vault, and Swarm Hive Graph',
      status: 'active',
      maxWorkers: 5,
      workers: [
        {
          agentId: 'ag-w1',
          name: 'chat-flow',
          roleDirective: 'Vault & KB extractors',
          modelId: 'claude-sonnet-4-5',
          state: 'done',
          workspaceMode: 'inherit',
          tokensUsed: 12_400,
          turnsCompleted: 4,
          lastBoardSeq: 3
        },
        {
          agentId: 'ag-w2',
          name: 'shell-ux',
          roleDirective: 'Electron shell',
          modelId: 'gpt-5',
          state: 'working',
          workspaceMode: 'worktree',
          tokensUsed: 18_900,
          turnsCompleted: 6,
          lastBoardSeq: 2
        },
        {
          agentId: 'ag-w3',
          name: 'verifier',
          roleDirective: 'QA gate',
          modelId: 'deepseek-v4-pro',
          state: 'waiting',
          workspaceMode: 'inherit',
          tokensUsed: 3_100,
          turnsCompleted: 1
        }
      ],
      boardMessages: [
        {
          seq: 1,
          authorName: 'coordinator',
          authorAgentId: 'ag-coord',
          content: '@all Kickoff v0.4.0 Electron sprint.',
          mentions: ['all'],
          timestamp: 1_700_000_000_000
        },
        {
          seq: 2,
          authorName: 'shell-ux',
          authorAgentId: 'ag-w2',
          content: '@chat-flow Saved desktop-bridge.ts.',
          mentions: ['chat-flow'],
          timestamp: 1_700_000_060_000
        },
        {
          seq: 3,
          authorName: 'chat-flow',
          authorAgentId: 'ag-w1',
          content: '@coordinator [done] Vault & extractors complete.',
          mentions: ['coordinator'],
          timestamp: 1_700_000_120_000
        },
        {
          seq: 4,
          authorName: 'shell-ux',
          authorAgentId: 'ag-w2',
          content: '@verifier Ready for live Electron check.',
          mentions: ['verifier'],
          timestamp: 1_700_000_180_000
        }
      ],
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_180_000
    };

    // Step 0 (#1): coordinator -> @all fans out to all 3 workers
    const step0 = buildSwarmHiveStepSnapshot(session, 0);
    expect(step0.isLive).toBe(false);
    expect(step0.activeSenderId).toBe('coordinator');
    expect(step0.activeRecipientIds).toEqual(['ag-w1', 'ag-w2', 'ag-w3']);
    expect(step0.edges.filter((e) => e.kind === 'sent')).toHaveLength(3);
    expect(step0.doneWorkerCount).toBe(0);

    // Step 1 (#2): shell-ux -> @chat-flow
    const step1 = buildSwarmHiveStepSnapshot(session, 1);
    expect(step1.activeSenderId).toBe('ag-w2');
    expect(step1.activeRecipientIds).toEqual(['ag-w1']);
    expect(step1.edges).toContainEqual({
      id: 'sent:ag-w2->ag-w1',
      fromId: 'ag-w2',
      toId: 'ag-w1',
      kind: 'sent'
    });

    // Step 2 (#3): chat-flow posts [done] -> coordinator
    const step2 = buildSwarmHiveStepSnapshot(session, 2);
    expect(step2.doneWorkerCount).toBe(1);
    expect(step2.nodes.find((n) => n.id === 'ag-w1')?.state).toBe('done');
    expect(step2.edges).toContainEqual({
      id: 'sent:ag-w1->coordinator',
      fromId: 'ag-w1',
      toId: 'coordinator',
      kind: 'sent'
    });

    // Step 3 (#4, live tail): reflects live worker states & shell-ux -> verifier arc
    const stepLive = buildSwarmHiveStepSnapshot(session, 99);
    expect(stepLive.isLive).toBe(true);
    expect(stepLive.stepIndex).toBe(3);
    expect(stepLive.nodes).toHaveLength(4);
    expect(stepLive.nodes.find((n) => n.id === 'ag-w2')?.state).toBe('working');
    expect(stepLive.edges).toContainEqual({
      id: 'sent:ag-w2->ag-w3',
      fromId: 'ag-w2',
      toId: 'ag-w3',
      kind: 'sent'
    });

    // Live waiting worker that posted [done] promotes cleanly to done in Live view
    const liveWaitingAfterDone = buildSwarmHiveStepSnapshot(
      {
        ...session,
        workers: session.workers.map((w) =>
          w.agentId === 'ag-w1' ? { ...w, state: 'waiting' as const } : w
        )
      },
      99
    );
    expect(liveWaitingAfterDone.nodes.find((n) => n.id === 'ag-w1')?.state).toBe('done');
    expect(liveWaitingAfterDone.doneWorkerCount).toBe(1);
  });

  it('v0.4.1 store.rewindToMessage aborts active runs, truncates ledger, restores draft, and bumps composerFocusNonce', async () => {
    const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55301',
      daemonToken: 'c'.repeat(64),
      clientId: 'fugue_wb_rewind',
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(': connected\n\n'));
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          });
        }
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: string;
          method: string;
          params?: Record<string, unknown>;
        };
        rpcCalls.push({ method: req.method, params: req.params });
        let result: unknown = null;
        switch (req.method) {
          case 'gateway.ping':
            result = { ok: true };
            break;
          case 'project.list':
            result = [
              {
                projectId: 'proj-rw',
                name: 'Rewind',
                workspaceRoot: '/ws/rewind',
                createdAt: 1_700_000_000_000
              }
            ];
            break;
          case 'agent.list':
            result =
              req.params?.projectId === 'proj-rw'
                ? [
                    {
                      agentId: 'ag-rw-1',
                      projectId: 'proj-rw',
                      displayName: 'Primary',
                      engineType: 'native',
                      modelId: 'deepseek-flash',
                      lifecycleState: 'WORKING',
                      createdAt: 1_700_000_000_000
                    },
                    {
                      agentId: 'ag-rw-2',
                      projectId: 'proj-rw',
                      displayName: 'Peer',
                      engineType: 'native',
                      modelId: 'deepseek-flash',
                      lifecycleState: 'WAITING',
                      createdAt: 1_700_000_000_001
                    }
                  ]
                : [];
            break;
          case 'session.getHistory':
            result = {
              projectId: 'proj-rw',
              agentId: String(req.params?.agentId ?? 'ag-rw-1'),
              latestSeq: 4,
              messages:
                req.params?.agentId === 'ag-rw-1'
                  ? [
                      {
                        id: 'msg-u1',
                        projectId: 'proj-rw',
                        agentId: 'ag-rw-1',
                        role: 'user',
                        turn: 1,
                        text: 'First prompt',
                        createdAt: 1_700_000_000_100
                      },
                      {
                        id: 'msg-a1',
                        projectId: 'proj-rw',
                        agentId: 'ag-rw-1',
                        role: 'assistant',
                        turn: 1,
                        text: 'First reply',
                        createdAt: 1_700_000_000_200
                      },
                      {
                        id: 'msg-u2',
                        projectId: 'proj-rw',
                        agentId: 'ag-rw-1',
                        role: 'user',
                        turn: 2,
                        text: 'Second prompt to edit',
                        createdAt: 1_700_000_000_300
                      },
                      {
                        id: 'msg-a2',
                        projectId: 'proj-rw',
                        agentId: 'ag-rw-1',
                        role: 'assistant',
                        turn: 2,
                        text: 'Second reply to drop',
                        createdAt: 1_700_000_000_400
                      }
                    ]
                  : [],
              inspectorTurns: [],
              pendingApprovals: [],
              pendingChoices: []
            };
            break;
          case 'session.abort':
            result = { aborted: true };
            break;
          case 'session.rewindToMessage':
            result = {
              agentId: 'ag-rw-1',
              projectId: 'proj-rw',
              removedCount: 2,
              rewoundText: 'Second prompt to edit',
              remainingMessages: [
                {
                  id: 'msg-u1',
                  projectId: 'proj-rw',
                  agentId: 'ag-rw-1',
                  role: 'user',
                  turn: 1,
                  text: 'First prompt',
                  createdAt: 1_700_000_000_100
                },
                {
                  id: 'msg-a1',
                  projectId: 'proj-rw',
                  agentId: 'ag-rw-1',
                  role: 'assistant',
                  turn: 1,
                  text: 'First reply',
                  createdAt: 1_700_000_000_200
                }
              ]
            };
            break;
          case 'collab.listGroups':
          case 'collab.listMembers':
          case 'collab.listTasks':
          case 'collab.listBoardMessages':
          case 'kb.listCollections':
          case 'kb.listDocuments':
            result = [];
            break;
          case 'model.listProfiles':
          case 'model.listConfigured':
            result = { models: [] };
            break;
          case 'provider.listCredentials':
            result = { credentials: [], accounts: [] };
            break;
          case 'bridge.listStatus':
            result = { bridges: [] };
            break;
          case 'permissions.getPolicy':
            result = {
              policy: {
                mode: 'auto',
                workspaceWritePolicy: 'auto',
                allowSafeReadOnlyShell: true,
                allowedCommandPrefixes: [],
                deniedCommandPatterns: []
              }
            };
            break;
          case 'preferences.get':
            result = {
              preferences: {
                customInstructions: '',
                defaultExpandThinking: false,
                desktopNotifications: true
              }
            };
            break;
          case 'mcp.listServers':
            result = { servers: [], statuses: [] };
            break;
          case 'swarm.getSession':
            result = { swarm: null };
            break;
          case 'workspace.gitDiff':
            result = { isGitRepo: false, files: [] };
            break;
          default:
            result = null;
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    await (
      store as unknown as {
        hydrateLiveSession: (
          client: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      client,
      { port: 55301, baseUrl: 'http://127.0.0.1:55301', daemonToken: 'c'.repeat(64) },
      'env'
    );

    const beforeFocusNonce = store.getSnapshot().composerFocusNonce;
    const rewindRes = await store.rewindToMessage('ag-rw-1', 'msg-u2');
    expect(rewindRes?.removedCount).toBe(2);
    expect(rewindRes?.rewoundText).toBe('Second prompt to edit');
    expect(rpcCalls.some((c) => c.method === 'session.abort')).toBe(true);
    expect(
      rpcCalls.some(
        (c) =>
          c.method === 'session.rewindToMessage' &&
          c.params?.agentId === 'ag-rw-1' &&
          c.params?.messageId === 'msg-u2'
      )
    ).toBe(true);

    const after = store.getSnapshot();
    expect(after.messagesByAgent['ag-rw-1']?.map((m) => m.id)).toEqual(['msg-u1', 'msg-a1']);
    expect(after.draftsByKey['agent:ag-rw-1']).toBe('Second prompt to edit');
    expect(after.composerFocusNonce).toBe(beforeFocusNonce + 1);
    expect(after.pendingComposerInsert).toMatchObject({
      agentId: 'ag-rw-1',
      text: 'Second prompt to edit',
      mode: 'replace'
    });
    expect(after.agents.find((a) => a.agentId === 'ag-rw-1')?.lifecycleState).toBe('WAITING');

    store.dispose();
  });

  it('v0.4.1 store.forkAgent creates, hydrates, and selects a forked agent with cloned messages', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const initial = store.getSnapshot();
    const sourceAgent = initial.agents.find(
      (a) => (initial.messagesByAgent[a.agentId]?.length ?? 0) >= 2
    )!;
    expect(sourceAgent).toBeDefined();

    const sourceMessages = initial.messagesByAgent[sourceAgent.agentId]!;
    const cutMsg = sourceMessages[1]!;

    const forked = await store.forkAgent(sourceAgent.agentId, {
      upToMessageId: cutMsg.id,
      displayName: 'Custom Fork'
    });
    expect(forked).not.toBeNull();
    expect(forked!.displayName).toBe('Custom Fork');
    expect(forked!.projectId).toBe(sourceAgent.projectId);
    expect(forked!.isolationMode).toBe('shared_tree');

    const after = store.getSnapshot();
    expect(after.activeAgentId).toBe(forked!.agentId);
    expect(after.messagesByAgent[forked!.agentId]).toHaveLength(2);
    expect(after.messagesByAgent[forked!.agentId]?.[0]?.text).toBe(sourceMessages[0]?.text);
    expect(after.messagesByAgent[forked!.agentId]?.[1]?.text).toBe(cutMsg.text);
    // Source agent's message array stays completely untouched
    expect(after.messagesByAgent[sourceAgent.agentId]).toHaveLength(sourceMessages.length);

    store.dispose();
  });

  it('v0.4.1 store.togglePinAgent persists pinnedAgentIds and sorts pinned agents first per section', async () => {
    const backing = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, val: string) => {
        backing.set(key, val);
      },
      removeItem: (key: string) => {
        backing.delete(key);
      },
      clear: () => {
        backing.clear();
      },
      key: (idx: number) => Array.from(backing.keys())[idx] ?? null,
      get length() {
        return backing.size;
      }
    };
    const originalStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      value: fakeStorage,
      configurable: true,
      writable: true
    });

    try {
      const dataset = createDemoWorkbenchSnapshot();
      const store = new WorkbenchStore(dataset);
      const firstProjectId = store.getSnapshot().projects[0]!.projectId;
      const beforeList = store.getProjectAgents(firstProjectId);
      expect(beforeList.length).toBeGreaterThanOrEqual(3);

      const thirdAgent = beforeList[2]!;
      expect(store.isAgentPinned(thirdAgent.agentId)).toBe(false);

      const pinnedNow = store.togglePinAgent(thirdAgent.agentId);
      expect(pinnedNow).toBe(true);
      expect(store.isAgentPinned(thirdAgent.agentId)).toBe(true);
      expect(store.getProjectAgents(firstProjectId)[0]?.agentId).toBe(thirdAgent.agentId);
      expect(backing.get('fugue.pref.pinnedAgentIds')).toContain(thirdAgent.agentId);

      // New store hydrates persisted pinned order from localStorage
      const rehydrated = new WorkbenchStore(dataset);
      expect(rehydrated.isAgentPinned(thirdAgent.agentId)).toBe(true);
      expect(rehydrated.getProjectAgents(firstProjectId)[0]?.agentId).toBe(thirdAgent.agentId);

      // Unpinning restores original relative order
      expect(rehydrated.togglePinAgent(thirdAgent.agentId)).toBe(false);
      expect(rehydrated.getProjectAgents(firstProjectId)[0]?.agentId).toBe(beforeList[0]!.agentId);

      store.dispose();
      rehydrated.dispose();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalStorage,
        configurable: true,
        writable: true
      });
    }
  });
});

describe('v0.5.0 Reliability, Multimodal Vision, @file Autocomplete & Resource Lifecycle', () => {
  it('ARCH-01 / P1-13: subscribeAllEvents sends X-Fugue-Project-Cursors on connect/reconnect and invokes onReconnect only after drop', async () => {
    const capturedCursorHeaders: Array<Record<string, number> | null> = [];
    let attempt = 0;
    let reconnectCount = 0;
    const receivedSeqs: number[] = [];

    const dynamicCursors: Record<string, number> = {
      'proj-a': 10,
      '__general__': 4
    };

    const fetchMock: FetchFn = async (_input, init) => {
      attempt += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rawHeader = headers['X-Fugue-Project-Cursors'];
      capturedCursorHeaders.push(rawHeader ? (JSON.parse(rawHeader) as Record<string, number>) : null);

      const encoder = new TextEncoder();
      if (attempt === 1) {
        const env = createEventEnvelope({
          projectId: 'proj-a',
          agentId: 'ag-1',
          runId: 'run-1',
          seq: 12,
          payload: { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot: '/tmp/a' }
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`id: 12\ndata: ${JSON.stringify(env)}\n\n`));
            // Drop connection to trigger reconnect
            controller.close();
          }
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' }
        });
      }

      const env2 = createEventEnvelope({
        projectId: 'proj-a',
        agentId: 'ag-1',
        runId: 'run-1',
        seq: 15,
        payload: {
          type: 'tool.approval_required',
          callId: 'call-offline-1',
          toolName: 'run_shell',
          args: { command: 'pnpm test' }
        }
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`id: 15\ndata: ${JSON.stringify(env2)}\n\n`));
          controller.close();
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55401',
      daemonToken: 'd'.repeat(64),
      fetchImpl: fetchMock,
      defaultReconnectDelayMs: 5,
      defaultMaxReconnectAttempts: 1
    });

    const sub = client.subscribeAllEvents({
      lastSeenSeqByProject: dynamicCursors,
      getProjectCursors: () => dynamicCursors,
      reconnectDelayMs: 5,
      maxReconnectAttempts: 1,
      onReconnect: () => {
        reconnectCount += 1;
      },
      onEnvelope: (env) => {
        receivedSeqs.push(env.seq);
        dynamicCursors[env.projectId] = Math.max(dynamicCursors[env.projectId] ?? 0, env.seq);
      }
    });

    await sub.done;
    expect(attempt).toBe(2);
    expect(reconnectCount).toBe(1);
    expect(receivedSeqs).toEqual([12, 15]);
    expect(capturedCursorHeaders[0]).toEqual({ 'proj-a': 10, '__general__': 4 });
    expect(capturedCursorHeaders[1]).toEqual({ 'proj-a': 12, '__general__': 4 });
    expect(sub.getProjectCursors?.()).toEqual({ 'proj-a': 15, '__general__': 4 });
  });

  it('P1-07: submitDraftPrompt snapshots target project atomically and preserves new draft if user switches mid-flight', async () => {
    const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    let resolveInspectGit!: () => void;
    const inspectGitGate = new Promise<void>((resolve) => {
      resolveInspectGit = resolve;
    });

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55402',
      daemonToken: 'e'.repeat(64),
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          return new Response(new ReadableStream({ start() {} }), {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          });
        }
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        rpcCalls.push({ method: req.method, params: req.params });

        let result: unknown = null;
        switch (req.method) {
          case 'gateway.ping':
            result = { ok: true, status: 'ready', timestamp: Date.now() };
            break;
          case 'project.list':
            result = [
              { projectId: 'proj-alpha', name: 'Alpha', workspaceRoot: '/ws/alpha', createdAt: 1 },
              { projectId: 'proj-beta', name: 'Beta', workspaceRoot: '/ws/beta', createdAt: 2 }
            ];
            break;
          case 'agent.list':
            result = [];
            break;
          case 'project.inspectGit':
            if (req.params?.projectId === 'proj-alpha') {
              await inspectGitGate;
              result = {
                projectId: 'proj-alpha',
                isGitRepo: true,
                worktreeSupported: true,
                currentBranch: 'feat/alpha',
                branches: ['main', 'feat/alpha']
              };
            } else {
              result = {
                projectId: String(req.params?.projectId ?? ''),
                isGitRepo: true,
                worktreeSupported: true,
                currentBranch: 'main',
                branches: ['main']
              };
            }
            break;
          case 'agent.create':
            result = {
              agentId: 'ag-alpha-created',
              projectId: req.params?.projectId,
              displayName: req.params?.displayName,
              engineType: req.params?.engineType ?? 'native',
              modelId: req.params?.modelId ?? 'gpt-4.1',
              isolationMode: req.params?.isolationMode ?? 'shared_tree',
              baseBranch: req.params?.baseBranch,
              lifecycleState: 'WAITING',
              createdAt: Date.now()
            };
            break;
          case 'session.send':
            result = {
              projectId: req.params?.projectId,
              agentId: req.params?.agentId,
              runId: req.params?.runId ?? 'run-alpha-1',
              accepted: true
            };
            break;
          case 'model.listProfiles':
            result = { models: createDemoWorkbenchSnapshot().models };
            break;
          case 'model.listConfigured':
            result = {
              models: [
                {
                  modelId: 'gpt-4.1',
                  displayName: 'GPT-4.1',
                  provider: 'openai-compat',
                  dialect: 'openai-standard',
                  enabled: true,
                  maxContextWindow: 1_047_576,
                  effectiveContextLimit: 256_000,
                  maxOutputTokens: 32_768,
                  trustDomain: 'public_cloud'
                }
              ]
            };
            break;
          case 'provider.listCredentials':
            result = { credentials: [], accounts: [], vaultState: 'ready' };
            break;
          case 'bridge.listStatus':
            result = { bridges: [] };
            break;
          case 'collab.listGroups':
          case 'kb.listCollections':
          case 'kb.listDocuments':
            result = [];
            break;
          case 'permissions.getPolicy':
            result = {
              policy: {
                mode: 'auto',
                workspaceWritePolicy: 'auto',
                allowSafeReadOnlyShell: true,
                allowedCommandPrefixes: [],
                deniedCommandPatterns: []
              }
            };
            break;
          case 'preferences.get':
            result = {
              preferences: {
                customInstructions: '',
                defaultExpandThinking: false,
                desktopNotifications: true
              }
            };
            break;
          case 'mcp.listServers':
            result = { servers: [], statuses: [] };
            break;
          default:
            result = null;
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    await (
      store as unknown as {
        hydrateLiveSession: (
          c: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      client,
      { port: 55402, baseUrl: 'http://127.0.0.1:55402', daemonToken: 'e'.repeat(64) },
      'env'
    );

    // Start draft on Project Alpha and submit BEFORE inspectProjectGit resolves
    store.startNewChatDraft('proj-alpha');
    store.setDraftIsolationMode('git_worktree');
    const submitPromise = store.submitDraftPrompt('Build alpha pipeline');

    // User immediately switches to a fresh draft on Project Beta while Alpha is still awaiting git check
    store.startNewChatDraft('proj-beta');
    expect(store.getSnapshot().newChatDraft?.projectId).toBe('proj-beta');

    resolveInspectGit();
    await submitPromise;

    const createCall = rpcCalls.find((c) => c.method === 'agent.create');
    expect(createCall?.params?.projectId).toBe('proj-alpha');
    expect(createCall?.params?.isolationMode).toBe('git_worktree');

    const sendCall = rpcCalls.find((c) => c.method === 'session.send');
    expect(sendCall?.params?.projectId).toBe('proj-alpha');
    expect(sendCall?.params?.agentId).toBe('ag-alpha-created');
    expect(sendCall?.params?.prompt).toBe('Build alpha pipeline');

    // User's Project Beta draft remained intact instead of being wiped!
    expect(store.getSnapshot().newChatDraft?.projectId).toBe('proj-beta');
    expect(store.getSnapshot().agents.some((a) => a.agentId === 'ag-alpha-created')).toBe(true);

    store.dispose();
  });

  it('P1-08: merged multi-turn assistant bubbles record lastMessageId and forkAgent forwards lastMessageId + runId', async () => {
    // 1. Persisted history merge records lastMessageId
    const merged = persistedItemsToChatMessages([
      {
        id: 'm-user-1',
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-m1',
        role: 'user',
        turn: 1,
        text: 'Inspect repo',
        createdAt: 100
      },
      {
        id: 'm-asst-tool-1',
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-m1',
        role: 'assistant',
        turn: 1,
        thinking: 'Checking files...',
        text: '',
        toolSteps: [
          {
            callId: 'c1',
            toolName: 'list_dir',
            args: { path: '.' },
            status: 'completed',
            ok: true,
            startedAt: 110,
            finishedAt: 120
          }
        ],
        createdAt: 110
      },
      {
        id: 'm-asst-final-2',
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-m1',
        role: 'assistant',
        turn: 2,
        text: 'Here is the final answer after reading files.',
        createdAt: 130
      }
    ]);

    expect(merged).toHaveLength(2);
    expect(merged[1]?.id).toBe('m-asst-tool-1');
    expect(merged[1]?.lastMessageId).toBe('m-asst-final-2');
    expect(merged[1]?.text).toBe('Here is the final answer after reading files.');

    // 2. Live streaming merge records lastMessageId and forwards it to agent.fork RPC
    const forkPayloads: Array<Record<string, unknown>> = [];
    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55403',
      daemonToken: 'f'.repeat(64),
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          return new Response(new ReadableStream({ start() {} }), {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          });
        }
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        let result: unknown = null;
        if (req.method === 'agent.fork') {
          forkPayloads.push(req.params ?? {});
          result = {
            agentId: 'ag-forked-1',
            projectId: 'proj-1',
            displayName: 'Forked',
            engineType: 'native',
            modelId: 'gpt-4.1',
            isolationMode: 'shared_tree',
            lifecycleState: 'WAITING',
            createdAt: Date.now()
          };
        } else if (req.method === 'session.getHistory') {
          result = {
            projectId: 'proj-1',
            agentId: String(req.params?.agentId ?? ''),
            latestSeq: 10,
            messages: [],
            inspectorTurns: [],
            pendingApprovals: [],
            pendingChoices: []
          };
        } else if (req.method === 'gateway.ping') {
          result = { ok: true, status: 'ready', timestamp: Date.now() };
        } else if (req.method === 'project.list') {
          result = [{ projectId: 'proj-1', name: 'P1', workspaceRoot: '/ws/p1', createdAt: 1 }];
        } else if (req.method === 'agent.list') {
          result =
            req.params?.projectId === 'proj-1'
              ? [
                  {
                    agentId: 'ag-1',
                    projectId: 'proj-1',
                    displayName: 'Lead',
                    engineType: 'native',
                    modelId: 'gpt-4.1',
                    isolationMode: 'shared_tree',
                    lifecycleState: 'WAITING',
                    createdAt: 1
                  }
                ]
              : [];
        } else if (req.method === 'provider.listCredentials') {
          result = { credentials: [], accounts: [], vaultState: 'ready' };
        } else if (req.method === 'model.listProfiles') {
          result = { models: createDemoWorkbenchSnapshot().models };
        } else if (req.method === 'model.listConfigured') {
          result = { models: [] };
        } else if (req.method === 'bridge.listStatus') {
          result = { bridges: [] };
        } else if (req.method === 'permissions.getPolicy') {
          result = {
            policy: {
              mode: 'auto',
              workspaceWritePolicy: 'auto',
              allowSafeReadOnlyShell: true,
              allowedCommandPrefixes: [],
              deniedCommandPatterns: []
            }
          };
        } else if (req.method === 'preferences.get') {
          result = {
            preferences: {
              customInstructions: '',
              defaultExpandThinking: false,
              desktopNotifications: true
            }
          };
        } else if (req.method === 'mcp.listServers') {
          result = { servers: [], statuses: [] };
        } else if (
          req.method === 'collab.listGroups' ||
          req.method === 'kb.listCollections' ||
          req.method === 'kb.listDocuments'
        ) {
          result = [];
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    await (
      store as unknown as {
        hydrateLiveSession: (
          c: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      client,
      { port: 55403, baseUrl: 'http://127.0.0.1:55403', daemonToken: 'f'.repeat(64) },
      'env'
    );

    // Simulate turn 1 thinking + tool, then turn 2 final answer merging into the same bubble
    store.applyEnvelope(
      createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-live-9',
        seq: 11,
        payload: { type: 'message.delta', turn: 1, channel: 'thinking', delta: 'Step 1 thinking' }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-live-9',
        seq: 12,
        payload: { type: 'tool.started', callId: 'tc-1', toolName: 'read_file', args: { path: 'a.ts' } }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-live-9',
        seq: 13,
        payload: { type: 'message.delta', turn: 2, channel: 'text', delta: 'Final merged answer!' }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: 'proj-1',
        agentId: 'ag-1',
        runId: 'run-live-9',
        seq: 14,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
        }
      })
    );

    const liveBubble = store.getSnapshot().messagesByAgent['ag-1']?.[0];
    expect(liveBubble?.id).toBe('stream-ag-1-run-live-9-1');
    expect(liveBubble?.lastMessageId).toBe('stream-ag-1-run-live-9-2');

    // Forking using the bubble's original id resolves & sends `lastMessageId` so turn 2 is never dropped!
    await store.forkAgent('ag-1', { upToMessageId: liveBubble!.id });
    expect(forkPayloads[0]).toMatchObject({
      agentId: 'ag-1',
      upToMessageId: 'stream-ag-1-run-live-9-2',
      lastMessageId: 'stream-ag-1-run-live-9-2',
      runId: 'run-live-9'
    });

    store.dispose();
  });

  it('P1-09: rewindToMessage preserves distinct unsent draft in previousDraftByAgent and supports restore/dismiss', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const snap = store.getSnapshot();
    const targetAgent = snap.agents.find((a) =>
      (snap.messagesByAgent[a.agentId] ?? []).some((m) => m.role === 'user')
    )!;
    const userMsg = snap.messagesByAgent[targetAgent.agentId]!.find((m) => m.role === 'user')!;

    await store.rewindToMessage(targetAgent.agentId, userMsg.id, 'My long half-written draft');
    expect(store.getSnapshot().previousDraftByAgent[targetAgent.agentId]).toBe(
      'My long half-written draft'
    );
    expect(store.getSnapshot().draftsByKey[`agent:${targetAgent.agentId}`]).toBe(userMsg.text);

    // Restore puts unsent draft back into composer and clears previousDraftByAgent
    store.restorePreviousDraft(targetAgent.agentId);
    expect(store.getSnapshot().previousDraftByAgent[targetAgent.agentId]).toBeUndefined();
    expect(store.getSnapshot().draftsByKey[`agent:${targetAgent.agentId}`]).toBe(
      'My long half-written draft'
    );
    expect(store.getSnapshot().pendingComposerInsert?.text).toBe('My long half-written draft');

    // Re-save via rewind and test dismiss
    store.setComposerDraft(`agent:${targetAgent.agentId}`, 'Another unsent draft');
    store.applyEnvelope(
      createEventEnvelope({
        projectId: targetAgent.projectId,
        agentId: targetAgent.agentId,
        runId: 'run-rw-demo',
        seq: 1,
        payload: {
          type: 'message.user',
          turn: 1,
          messageId: 'u-demo-2',
          text: 'Earlier prompt'
        }
      })
    );
    await store.rewindToMessage(targetAgent.agentId, 'u-demo-2');
    expect(store.getSnapshot().previousDraftByAgent[targetAgent.agentId]).toBe(
      'Another unsent draft'
    );
    store.dismissPreviousDraft(targetAgent.agentId);
    expect(store.getSnapshot().previousDraftByAgent[targetAgent.agentId]).toBeUndefined();

    store.dispose();
  });

  it('P1-11: composite interaction keys isolate repeated fallback callIds across runs and agents', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const [agentA, agentB] = store.getSnapshot().agents;
    expect(agentA && agentB).toBeTruthy();

    // Two approvals sharing identical fallback vendor callId `gemini_call_0` in different runs/agents
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agentA!.projectId,
        agentId: agentA!.agentId,
        runId: 'run-A1',
        seq: 101,
        payload: {
          type: 'tool.approval_required',
          callId: 'gemini_call_0',
          toolName: 'run_shell',
          args: { command: 'echo alpha' }
        }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agentB!.projectId,
        agentId: agentB!.agentId,
        runId: 'run-B1',
        seq: 102,
        payload: {
          type: 'tool.approval_required',
          callId: 'gemini_call_0',
          toolName: 'run_shell',
          args: { command: 'echo beta' }
        }
      })
    );

    const matchingApprovals = store
      .getSnapshot()
      .approvals.filter((a) => a.callId === 'gemini_call_0' && a.status === 'pending');
    expect(matchingApprovals).toHaveLength(2);

    const keyA = buildInteractionScopedKey(
      agentA!.projectId,
      agentA!.agentId,
      'run-A1',
      'gemini_call_0'
    );
    const keyB = buildInteractionScopedKey(
      agentB!.projectId,
      agentB!.agentId,
      'run-B1',
      'gemini_call_0'
    );

    await store.resolveToolApproval(keyA, true);
    const afterA = store.getSnapshot().approvals;
    expect(afterA.find((a) => resolveInteractionScopedKey(a) === keyA)?.status).toBe('approved');
    expect(afterA.find((a) => resolveInteractionScopedKey(a) === keyB)?.status).toBe('pending');

    // Two choices sharing `gemini_call_0` in different runs on the SAME agent
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agentA!.projectId,
        agentId: agentA!.agentId,
        runId: 'run-choice-1',
        seq: 103,
        payload: {
          type: 'interaction.choice_requested',
          callId: 'gemini_call_0',
          question: 'Pick color?',
          options: [{ id: 'red', label: 'Red' }]
        }
      })
    );
    const choiceKey1 = buildInteractionScopedKey(
      agentA!.projectId,
      agentA!.agentId,
      'run-choice-1',
      'gemini_call_0'
    );
    await store.submitUserChoice(agentA!.agentId, choiceKey1, { selectedOptionIds: ['red'] });

    // A later run with the same fallback callId `gemini_call_0` MUST NOT be dropped as already-resolved!
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agentA!.projectId,
        agentId: agentA!.agentId,
        runId: 'run-choice-2',
        seq: 104,
        payload: {
          type: 'interaction.choice_requested',
          callId: 'gemini_call_0',
          question: 'Pick size?',
          options: [{ id: 'lg', label: 'Large' }]
        }
      })
    );
    expect(store.getSnapshot().pendingChoicesByAgent[agentA!.agentId]).toHaveLength(1);
    expect(store.getSnapshot().pendingChoicesByAgent[agentA!.agentId]?.[0]?.question).toBe(
      'Pick size?'
    );

    store.dispose();
  });

  it('ARCH-02 + P0-01 + P0-02: deleteAgent/deleteProject clean native browser+PTY resources, forward worktreeAction, and hydrate vaultState', async () => {
    const cleanups: Array<{ browserTabIds: string[]; ptySessionIds: string[]; ptyPrefixes?: string[] }> =
      [];
    const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55404',
      daemonToken: 'a'.repeat(64),
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          return new Response(new ReadableStream({ start() {} }), {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          });
        }
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        rpcCalls.push({ method: req.method, params: req.params });
        let result: unknown = null;
        switch (req.method) {
          case 'gateway.ping':
            result = { ok: true, status: 'ready', timestamp: Date.now() };
            break;
          case 'project.list':
            result = [{ projectId: 'proj-del', name: 'DelProj', workspaceRoot: '/ws/del', createdAt: 1 }];
            break;
          case 'agent.list':
            result =
              req.params?.projectId === 'proj-del'
                ? [
                    {
                      agentId: 'ag-del-1',
                      projectId: 'proj-del',
                      displayName: 'Agent One',
                      engineType: 'native',
                      modelId: 'gpt-4.1',
                      isolationMode: 'git_worktree',
                      lifecycleState: 'WAITING',
                      createdAt: 1
                    },
                    {
                      agentId: 'ag-del-2',
                      projectId: 'proj-del',
                      displayName: 'Agent Two',
                      engineType: 'native',
                      modelId: 'gpt-4.1',
                      isolationMode: 'git_worktree',
                      lifecycleState: 'WAITING',
                      createdAt: 2
                    }
                  ]
                : [];
            break;
          case 'provider.listCredentials':
            result = {
              credentials: [],
              accounts: [],
              vaultState: 'locked',
              vaultError: 'macOS Keychain locked'
            };
            break;
          case 'agent.inspectDeleteSafety':
            result = {
              agentId: req.params?.agentId,
              hasWorktree: true,
              safeToDelete: false,
              dirtyFiles: ['src/app.ts'],
              untrackedFiles: ['notes.tmp'],
              unmergedCommitCount: 1,
              branchName: 'ca/del/agent-one'
            };
            break;
          case 'agent.delete':
            result = { ok: true, agentId: req.params?.agentId };
            break;
          case 'project.delete':
            result = { ok: true, projectId: req.params?.projectId };
            break;
          case 'session.getHistory':
            result = {
              projectId: 'proj-del',
              agentId: String(req.params?.agentId ?? ''),
              latestSeq: 1,
              messages: [],
              inspectorTurns: [],
              pendingApprovals: [],
              pendingChoices: []
            };
            break;
          case 'model.listProfiles':
            result = { models: createDemoWorkbenchSnapshot().models };
            break;
          case 'model.listConfigured':
            result = { models: [] };
            break;
          case 'bridge.listStatus':
            result = { bridges: [] };
            break;
          case 'collab.listGroups':
          case 'kb.listCollections':
          case 'kb.listDocuments':
            result = [];
            break;
          case 'permissions.getPolicy':
            result = {
              policy: {
                mode: 'auto',
                workspaceWritePolicy: 'auto',
                allowSafeReadOnlyShell: true,
                allowedCommandPrefixes: [],
                deniedCommandPatterns: []
              }
            };
            break;
          case 'preferences.get':
            result = {
              preferences: {
                customInstructions: '',
                defaultExpandThinking: false,
                desktopNotifications: true
              }
            };
            break;
          case 'mcp.listServers':
            result = { servers: [], statuses: [] };
            break;
          default:
            result = null;
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
      cleanupNativeResources: async (payload) => {
        cleanups.push(payload);
      }
    });
    await (
      store as unknown as {
        hydrateLiveSession: (
          c: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      client,
      { port: 55404, baseUrl: 'http://127.0.0.1:55404', daemonToken: 'a'.repeat(64) },
      'env'
    );

    // P0-02: vaultState & vaultError hydrated
    expect(store.getSnapshot().vaultState).toBe('locked');
    expect(store.getSnapshot().vaultError).toBe('macOS Keychain locked');

    // Open browser + terminal tabs on both agents
    store.openWorkbenchTab('ag-del-1', { id: 'br-1', kind: 'browser', url: 'https://example.com' });
    store.openWorkbenchTab('ag-del-1', {
      id: 'term-1',
      kind: 'terminal',
      ptySessionId: 'pty-ag-del-1-main'
    });
    store.openWorkbenchTab('ag-del-2', { id: 'br-2', kind: 'browser', url: 'https://fugue.dev' });
    store.openWorkbenchTab('ag-del-2', {
      id: 'term-2',
      kind: 'terminal',
      ptySessionId: 'pty-ag-del-2-main'
    });

    // P0-01: inspectDeleteAgentSafety + deleteAgent('keep')
    const safety = await store.inspectDeleteAgentSafety('ag-del-1');
    expect(safety?.safeToDelete).toBe(false);
    expect(safety?.dirtyFiles).toEqual(['src/app.ts']);

    await store.deleteAgent('ag-del-1', 'keep');
    expect(
      rpcCalls.find((c) => c.method === 'agent.delete')?.params
    ).toEqual({ agentId: 'ag-del-1', worktreeAction: 'keep' });
    expect(cleanups[0]).toMatchObject({
      browserTabIds: ['br-1'],
      ptySessionIds: ['pty-ag-del-1-main'],
      ptyPrefixes: ['pty-ag-del-1-']
    });

    // deleteProject('discard') cleans remaining agent resources
    await store.deleteProject('proj-del', 'discard');
    expect(
      rpcCalls.find((c) => c.method === 'project.delete')?.params
    ).toEqual({ projectId: 'proj-del', worktreeAction: 'discard' });
    expect(cleanups[1]).toMatchObject({
      browserTabIds: ['br-2'],
      ptySessionIds: ['pty-ag-del-2-main'],
      ptyPrefixes: ['pty-ag-del-2-']
    });

    store.dispose();
  });

  it('UX-03: validates image attachments, sends multimodal attachments, and matches @file fuzzy autocomplete candidates', async () => {
    // 1. Image attachment validation
    expect(validateImageFile({ type: 'image/png', size: 1024 })).toEqual({
      ok: true,
      mimeType: 'image/png'
    });
    expect(validateImageFile({ type: 'image/svg+xml', size: 1024 })).toEqual({
      ok: false,
      reason: 'unsupported_type'
    });
    expect(
      validateImageFile({ type: 'image/jpeg', size: MAX_IMAGE_ATTACHMENT_BYTES + 1 })
    ).toEqual({
      ok: false,
      reason: 'too_large'
    });

    // 2. @file extraction, fuzzy ranking, and insertion
    expect(extractAtMentionContext('Please check @chat', 18)).toEqual({
      startIndex: 13,
      query: 'chat'
    });
    expect(extractAtMentionContext('email user@example.com', 22)).toBeNull();

    const flattened = flattenWorkspaceTreeEntries([
      {
        name: 'apps',
        path: 'apps',
        type: 'directory',
        children: [
          {
            name: 'ChatStage.tsx',
            path: 'apps/desktop/src/components/ChatStage.tsx',
            type: 'file'
          },
          {
            name: 'workbench-store.ts',
            path: 'apps/desktop/src/state/workbench-store.ts',
            type: 'file'
          }
        ]
      }
    ]);
    const filtered = filterWorkspaceMentionCandidates(flattened, 'chstage');
    expect(filtered[0]?.path).toBe('apps/desktop/src/components/ChatStage.tsx');

    const applied = applyAtMentionSelection(
      'Please check @chstage right now',
      13,
      21,
      'apps/desktop/src/components/ChatStage.tsx'
    );
    expect(applied.nextText).toBe(
      'Please check @apps/desktop/src/components/ChatStage.tsx right now'
    );

    // 3. Store sends multimodal attachments on optimistic user bubble
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const targetAgentId = store.getSnapshot().activeAgentId;
    await store.sendChatMessage('Look at this screenshot', {
      attachments: [
        {
          id: 'att-1',
          mimeType: 'image/png',
          dataBase64: 'iVBORw0KGgo=',
          fileName: 'shot.png'
        }
      ]
    });
    const lastUser = [...(store.getSnapshot().messagesByAgent[targetAgentId] ?? [])]
      .reverse()
      .find((m) => m.role === 'user');
    expect(lastUser?.attachments).toHaveLength(1);
    expect(lastUser?.attachments?.[0]?.fileName).toBe('shot.png');

    store.dispose();
  });

  it('v0.5.1 Fix 1A: enforces strict monotonic chronological tail ordering across text -> tool -> mid-run user steering -> thinking/tool/text', () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const agent = store.getSnapshot().agents[0]!;
    const runId = 'run-changan-45';
    const initialCount = (store.getSnapshot().messagesByAgent[agent.agentId] ?? []).length;

    // Turn 1: thinking + visible text ("收到交接")
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 501,
        timestamp: 10_000,
        payload: { type: 'message.delta', turn: 1, channel: 'thinking', delta: '理解交接需求' }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 502,
        timestamp: 10_100,
        payload: { type: 'message.delta', turn: 1, channel: 'text', delta: '收到交接，马上开始处理。' }
      })
    );

    // Turn 2: tool.started arrives WITHOUT prior thinking — MUST NOT attach above Turn 1 text!
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 503,
        timestamp: 10_200,
        payload: {
          type: 'tool.started',
          callId: 'tc-turn2',
          toolName: 'run_shell',
          args: { command: 'ls -l' }
        }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 504,
        timestamp: 10_300,
        payload: {
          type: 'tool.finished',
          callId: 'tc-turn2',
          toolName: 'run_shell',
          ok: true,
          outputPreview: 'ok',
          durationMs: 100
        }
      })
    );

    // Turn 3: mid-run user steering message lands at the tail
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 505,
        timestamp: 10_400,
        payload: {
          type: 'message.user',
          turn: 3,
          messageId: 'user-steer-3',
          text: '顺便把卷八也检查一下'
        }
      })
    );

    // Turn 4: assistant continues with thinking -> tool -> final text AFTER the user steering bubble
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 506,
        timestamp: 10_500,
        payload: { type: 'message.delta', turn: 4, channel: 'thinking', delta: '读取卷八' }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 507,
        timestamp: 10_600,
        payload: {
          type: 'tool.started',
          callId: 'tc-turn4',
          toolName: 'read_file',
          args: { path: 'data/source/juan08.txt' }
        }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 508,
        timestamp: 10_700,
        payload: {
          type: 'tool.finished',
          callId: 'tc-turn4',
          toolName: 'read_file',
          ok: true,
          outputPreview: 'juan08 content',
          durationMs: 80
        }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 509,
        timestamp: 10_800,
        payload: { type: 'message.delta', turn: 4, channel: 'text', delta: '卷八检查完成。' }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId,
        seq: 510,
        timestamp: 10_900,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50 }
        }
      })
    );

    const added = (store.getSnapshot().messagesByAgent[agent.agentId] ?? []).slice(initialCount);
    expect(added).toHaveLength(4);

    // 1. Turn 1 bubble has its own thinking + text, ZERO Turn-2 toolSteps injected above it
    expect(added[0]?.role).toBe('assistant');
    expect(added[0]?.text).toBe('收到交接，马上开始处理。');
    expect(added[0]?.toolSteps).toBeUndefined();
    expect(added[0]?.streaming).toBe(false);

    // 2. Turn 2 tool bubble sits strictly AFTER Turn 1
    expect(added[1]?.role).toBe('assistant');
    expect(added[1]?.text).toBe('');
    expect(added[1]?.toolSteps?.map((s) => s.callId)).toEqual(['tc-turn2']);

    // 3. Turn 3 mid-run user steering sits strictly AFTER Turn 2
    expect(added[2]?.role).toBe('user');
    expect(added[2]?.id).toBe('user-steer-3');
    expect(added[2]?.text).toBe('顺便把卷八也检查一下');

    // 4. Turn 4 assistant bubble sits strictly AFTER Turn 3 user steering (never jumped backwards!)
    expect(added[3]?.role).toBe('assistant');
    expect(added[3]?.thinking).toBe('读取卷八');
    expect(added[3]?.toolSteps?.map((s) => s.callId)).toEqual(['tc-turn4']);
    expect(added[3]?.text).toBe('卷八检查完成。');

    store.dispose();
  });

  it('v0.5.1 Fix 1B: busy hydrateAgentHistory preserves SQLite canonical order without duplicating or mis-sorting stale stream-* bubbles', () => {
    const hydrated = persistedItemsToChatMessages([
      {
        id: 'run-45_msg_user_1',
        projectId: 'proj-c',
        agentId: 'ag-c',
        runId: 'run-45',
        role: 'user',
        turn: 1,
        text: 'Start project',
        createdAt: 20_000
      },
      {
        id: 'run-45_msg_assistant_18',
        projectId: 'proj-c',
        agentId: 'ag-c',
        runId: 'run-45',
        role: 'assistant',
        turn: 18,
        text: 'Completed step 18.',
        createdAt: 20_500
      },
      {
        id: 'run-45_msg_assistant_25',
        projectId: 'proj-c',
        agentId: 'ag-c',
        runId: 'run-45',
        role: 'assistant',
        turn: 25,
        text: 'Completed step 25.',
        createdAt: 20_300 // Even if clock skewed slightly earlier, SQLite seq_order MUST remain intact!
      }
    ]);

    const liveExisting = [
      // Duplicate optimistic user message -> must be dropped
      {
        id: 'user-opt-1',
        projectId: 'proj-c',
        agentId: 'ag-c',
        runId: 'run-45',
        role: 'user' as const,
        kind: 'chat' as const,
        turn: 1,
        text: 'Start project',
        createdAt: 19_999
      },
      // Stale live streaming bubble for already-persisted turn 18 with older createdAt -> MUST NOT duplicate or jump ahead!
      {
        id: 'stream-ag-c-run-45-18',
        projectId: 'proj-c',
        agentId: 'ag-c',
        runId: 'run-45',
        role: 'assistant' as const,
        kind: 'chat' as const,
        turn: 18,
        text: 'Completed step 18.',
        streaming: true,
        createdAt: 20_100
      },
      // Genuinely unpersisted in-flight turn 26 -> MUST append strictly at the tail!
      {
        id: 'stream-ag-c-run-45-26',
        projectId: 'proj-c',
        agentId: 'ag-c',
        runId: 'run-45',
        role: 'assistant' as const,
        kind: 'chat' as const,
        turn: 26,
        thinking: 'Working on turn 26...',
        text: '',
        streaming: true,
        createdAt: 20_050 // Older timestamp must STILL stay at the chronological tail!
      }
    ];

    const merged = mergeHydratedWithLiveMessages(hydrated, liveExisting);
    expect(merged.map((m) => m.id)).toEqual([
      'run-45_msg_user_1',
      'run-45_msg_assistant_18',
      'run-45_msg_assistant_25',
      'stream-ag-c-run-45-26'
    ]);
  });

  it('v0.5.1 Fix 2: coalesces repeated per-file diff cards and auto-collapses ToolTimelineBlock & ThinkingBlock cleanly', () => {
    // 1. Diff coalescing per (projectId, agentId, filePath)
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const agent = store.getSnapshot().agents[0]!;
    const initialDiffCountForAgent = store
      .getSnapshot()
      .diffs.filter((d) => d.agentId === agent.agentId).length;

    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId: 'run-diff-1',
        seq: 601,
        timestamp: 30_000,
        payload: {
          type: 'tool.finished',
          callId: 'edit-1',
          toolName: 'edit_file',
          ok: true,
          outputPreview: 'First edit',
          filePath: 'py/fetch_sources.py',
          diffPreview: '@@ -1 +1 @@\n-old\n+new1',
          durationMs: 25
        }
      })
    );
    store.applyEnvelope(
      createEventEnvelope({
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId: 'run-diff-1',
        seq: 602,
        timestamp: 30_500,
        payload: {
          type: 'tool.finished',
          callId: 'edit-2',
          toolName: 'edit_file',
          ok: true,
          outputPreview: 'Second edit to same file',
          filePath: 'py/fetch_sources.py',
          diffPreview: '@@ -1 +1,2 @@\n-new1\n+new2\n+new3',
          durationMs: 30
        }
      })
    );

    const agentFileDiffs = store
      .getSnapshot()
      .diffs.filter(
        (d) => d.agentId === agent.agentId && d.filePath === 'py/fetch_sources.py'
      );
    expect(agentFileDiffs).toHaveLength(1);
    expect(agentFileDiffs[0]?.summary).toBe('Second edit to same file');
    expect(agentFileDiffs[0]?.additions).toBe(2);
    expect(
      store.getSnapshot().diffs.filter((d) => d.agentId === agent.agentId).length
    ).toBe(initialDiffCountForAgent + 1);

    // Direct helper also keeps distinct agents separate
    const coalesced = coalesceAgentDiffCards(
      [
        {
          id: 'd1',
          projectId: 'p1',
          agentId: 'a1',
          agentLabel: 'A1',
          filePath: 'src/a.ts',
          toolName: 'edit_file',
          summary: 'v1',
          diffPreview: '+a',
          additions: 1,
          deletions: 0,
          timestamp: 1
        },
        {
          id: 'd2',
          projectId: 'p1',
          agentId: 'a2',
          agentLabel: 'A2',
          filePath: 'src/a.ts',
          toolName: 'edit_file',
          summary: 'other agent',
          diffPreview: '+b',
          additions: 1,
          deletions: 0,
          timestamp: 2
        }
      ],
      {
        id: 'd3',
        projectId: 'p1',
        agentId: 'a1',
        agentLabel: 'A1',
        filePath: 'src/a.ts',
        toolName: 'edit_file',
        summary: 'v2',
        diffPreview: '+a\n+c',
        additions: 2,
        deletions: 0,
        timestamp: 3
      }
    );
    expect(coalesced).toHaveLength(2);
    expect(coalesced.find((d) => d.agentId === 'a1')?.summary).toBe('v2');
    expect(coalesced.find((d) => d.agentId === 'a2')?.summary).toBe('other agent');

    // 2. ToolTimelineBlock auto-collapses immediately when !hasRunning (even on failed exit code while streaming!)
    expect(
      shouldToolTimelineAutoOpen([
        {
          callId: 'c1',
          toolName: 'run_shell',
          args: { command: 'grep -c foo bar' },
          status: 'running',
          startedAt: 1
        }
      ])
    ).toBe(true);
    expect(
      shouldToolTimelineAutoOpen([
        {
          callId: 'c1',
          toolName: 'run_shell',
          args: { command: 'grep -c foo bar' },
          status: 'failed',
          ok: false,
          startedAt: 1,
          finishedAt: 2
        }
      ])
    ).toBe(false);

    // 3. ThinkingBlock auto-collapses once toolSteps or text start, unless defaultExpanded
    expect(
      shouldThinkingBlockAutoOpen({
        streaming: true,
        hasText: false,
        hasToolSteps: false,
        isActivelyThinking: true
      })
    ).toBe(true);
    expect(
      shouldThinkingBlockAutoOpen({
        streaming: true,
        hasText: false,
        hasToolSteps: true,
        isActivelyThinking: false
      })
    ).toBe(false);
    expect(
      shouldThinkingBlockAutoOpen({
        streaming: true,
        hasText: true,
        hasToolSteps: false,
        isActivelyThinking: false
      })
    ).toBe(false);
    expect(
      shouldThinkingBlockAutoOpen({
        defaultExpanded: true,
        streaming: false,
        hasText: true,
        hasToolSteps: true
      })
    ).toBe(true);

    store.dispose();
  });

  it('v0.5.2 sticky composer action dock: prioritizes active agent, paginates queue, surfaces cross-project approvals in chat & draft without blocking draft input', async () => {
    const projectAlpha: ProjectWorkspace = {
      projectId: 'proj-alpha',
      name: 'Alpha App',
      workspaceRoot: '/ws/alpha',
      createdAt: 100
    };
    const projectBeta: ProjectWorkspace = {
      projectId: 'proj-beta',
      name: 'Beta Service',
      workspaceRoot: '/ws/beta',
      createdAt: 200
    };
    const agentAlpha: AgentInstanceSummary = {
      agentId: 'ag-alpha',
      projectId: 'proj-alpha',
      displayName: 'Alpha Lead',
      engineType: 'native',
      modelId: 'deepseek-flash',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 101
    };
    const agentAlphaPeer: AgentInstanceSummary = {
      agentId: 'ag-alpha-peer',
      projectId: 'proj-alpha',
      displayName: 'Alpha Reviewer',
      engineType: 'native',
      modelId: 'deepseek-flash',
      isolationMode: 'shared_tree',
      lifecycleState: 'AWAITING_APPROVAL',
      createdAt: 102
    };
    const agentBeta: AgentInstanceSummary = {
      agentId: 'ag-beta',
      projectId: 'proj-beta',
      displayName: 'Beta Runner',
      engineType: 'native',
      modelId: 'deepseek-flash',
      isolationMode: 'shared_tree',
      lifecycleState: 'AWAITING_APPROVAL',
      createdAt: 201
    };
    const allAgents = [agentAlpha, agentAlphaPeer, agentBeta];
    const projects = [projectAlpha, projectBeta];

    const approvals = [
      {
        projectId: 'proj-beta',
        agentId: 'ag-beta',
        runId: 'run-b1',
        callId: 'call-b1',
        toolName: 'run_shell',
        args: { command: 'pnpm test' },
        status: 'pending' as const,
        requestedAt: 1_000
      },
      {
        projectId: 'proj-alpha',
        agentId: 'ag-alpha-peer',
        runId: 'run-a2',
        callId: 'call-a2',
        toolName: 'edit_file',
        args: { path: 'src/index.ts' },
        status: 'pending' as const,
        requestedAt: 1_100
      },
      {
        projectId: 'proj-alpha',
        agentId: 'ag-alpha',
        runId: 'run-a1',
        callId: 'call-a1',
        toolName: 'run_shell',
        args: { command: 'git status' },
        status: 'pending' as const,
        requestedAt: 1_500
      },
      {
        projectId: 'proj-beta',
        agentId: 'ag-beta',
        runId: 'run-b0',
        callId: 'call-b0',
        toolName: 'run_shell',
        args: { command: 'echo done' },
        status: 'approved' as const,
        requestedAt: 500
      }
    ];

    // 1. Sorting prioritizes activeAgent first (even with newer requestedAt), then background FIFO, excluding resolved
    const sortedForAlpha = sortPendingApprovalsForDock(approvals, agentAlpha.agentId);
    expect(sortedForAlpha.map((a) => a.callId)).toEqual(['call-a1', 'call-b1', 'call-a2']);

    // When in draft mode (activeAgentId = null), all pending approvals across all projects stay visible in FIFO order
    const sortedForDraft = sortPendingApprovalsForDock(approvals, null);
    expect(sortedForDraft.map((a) => a.callId)).toEqual(['call-b1', 'call-a2', 'call-a1']);

    // 2. Queue selection clamps safely when approvals arrive or resolve
    expect(resolveDockedApprovalSelection([], 0)).toEqual({ current: null, index: 0, total: 0 });
    expect(resolveDockedApprovalSelection(sortedForAlpha, -3)).toEqual({
      current: sortedForAlpha[0],
      index: 0,
      total: 3
    });
    expect(resolveDockedApprovalSelection(sortedForAlpha, 99)).toEqual({
      current: sortedForAlpha[2],
      index: 2,
      total: 3
    });
    expect(resolveDockedApprovalSelection(sortedForAlpha.slice(0, 1), 2)).toEqual({
      current: sortedForAlpha[0],
      index: 0,
      total: 1
    });

    // 3. Cross-agent requester attribution resolves agent + project across workspace
    expect(
      resolveApprovalRequesterMeta(sortedForAlpha[0]!, agentAlpha, allAgents, projects)
    ).toEqual({
      isCrossAgent: false,
      agentName: 'Alpha Lead'
    });
    expect(
      resolveApprovalRequesterMeta(sortedForAlpha[1]!, agentAlpha, allAgents, projects)
    ).toEqual({
      isCrossAgent: true,
      agentName: 'Beta Runner',
      projectName: 'Beta Service'
    });
    expect(
      resolveApprovalRequesterMeta(sortedForAlpha[2]!, agentAlpha, allAgents, projects)
    ).toEqual({
      isCrossAgent: true,
      agentName: 'Alpha Reviewer'
    });
    expect(
      resolveApprovalRequesterMeta(sortedForDraft[0]!, null, allAgents, projects)
    ).toEqual({
      isCrossAgent: true,
      agentName: 'Beta Runner',
      projectName: 'Beta Service'
    });

    // 4. ApprovalCardsList renders ONE compact card at a time with queue pager (1 / 3), never stacking 3 tall cards
    const activeDockHtml = renderToStaticMarkup(
      createElement(ApprovalCardsList, {
        locale: 'zh-CN',
        approvals,
        activeAgent: agentAlpha,
        allAgents,
        projects,
        resolvedPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
        onSelectAgent: () => {},
        onResolveApproval: () => {}
      })
    );
    expect(activeDockHtml.match(/data-testid="approval-dock-card"/g)).toHaveLength(1);
    expect(activeDockHtml).toContain('data-testid="approval-queue-pager"');
    expect(activeDockHtml).toContain('1 / 3');
    expect(activeDockHtml).toContain('data-cross-agent="false"');
    expect(activeDockHtml).toContain('git status');
    expect(activeDockHtml).not.toContain('pnpm test');

    // Cross-project background card in draft mode shows project + agent badge & switch button
    const crossDockHtml = renderToStaticMarkup(
      createElement(ApprovalCardsList, {
        locale: 'zh-CN',
        approvals: [approvals[0]!],
        activeAgent: null,
        allAgents,
        projects,
        resolvedPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
        onSelectAgent: () => {},
        onResolveApproval: () => {}
      })
    );
    expect(crossDockHtml).toContain('data-cross-agent="true"');
    expect(crossDockHtml).toContain('Beta Service · Beta Runner');
    expect(crossDockHtml).toContain('data-testid="approval-switch-agent"');
    expect(crossDockHtml).toContain('data-testid="approval-allow-once"');
    expect(crossDockHtml).toContain('data-testid="approval-allow-session"');
    expect(crossDockHtml).toContain('data-testid="approval-decline"');

    // Blocked command hides session-wide allow button while retaining allow-once & decline
    const blockedDockHtml = renderToStaticMarkup(
      createElement(ApprovalCardsList, {
        locale: 'zh-CN',
        approvals: [
          {
            ...approvals[0]!,
            callId: 'call-danger',
            args: { command: 'rm -rf /tmp/build' }
          }
        ],
        activeAgent: agentAlpha,
        allAgents,
        projects,
        resolvedPolicy: {
          ...DEFAULT_EXECUTION_PERMISSION_POLICY,
          deniedCommandPatterns: ['rm -rf']
        },
        onSelectAgent: () => {},
        onResolveApproval: () => {}
      })
    );
    expect(blockedDockHtml).toContain('data-testid="approval-allow-once"');
    expect(blockedDockHtml).not.toContain('data-testid="approval-allow-session"');
    expect(blockedDockHtml).toContain('data-testid="approval-decline"');

    // 5. ChatStage docks PendingChoicesList + ApprovalCardsList OUTSIDE scrollContainerRef (between scroll end and composer)
    const enabledModels: ProviderModelConfigItem[] = [
      {
        modelId: 'deepseek-flash',
        displayName: 'DeepSeek Flash',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        enabled: true,
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        trustDomain: 'public_cloud'
      }
    ];
    const noop = () => {};
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const chatHtml = renderToStaticMarkup(
        createElement(ChatStage, {
          locale: 'zh-CN',
          activeAgent: agentAlpha,
          projects,
          allAgents,
          projectAgents: [agentAlpha, agentAlphaPeer],
          enabledModels,
          enabledBridges: [],
          models: [],
          sendShortcut: 'enter',
          reasoningEffort: 'default',
          permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
          messages: [
            {
              id: 'm1',
              projectId: 'proj-alpha',
              agentId: 'ag-alpha',
              role: 'user',
              turn: 1,
              text: 'Check status',
              createdAt: 1_000
            }
          ],
          diffs: [],
          approvals: sortedForAlpha,
          pendingChoices: [
            {
              projectId: 'proj-alpha',
              agentId: 'ag-alpha',
              runId: 'run-a1',
              callId: 'choice-1',
              question: 'Which build profile?',
              options: [
                { id: 'dev', label: 'Dev' },
                { id: 'prod', label: 'Prod' }
              ],
              allowMultiple: false,
              allowCustomInput: false,
              requestedAt: 1_600
            }
          ],
          onSubmitChoice: noop,
          onSendPrompt: noop,
          onOpenCitation: noop,
          onResolveApproval: noop,
          onSelectAgent: noop,
          onOpenSettings: noop,
          onOpenInspector: noop,
          onNewStandaloneChat: noop,
          onUpdateAgentConfig: async () => {}
        })
      );
      const scrollEndPos = chatHtml.indexOf('data-chat-scroll-end="true"');
      const dockPos = chatHtml.indexOf('data-testid="composer-action-dock"');
      const choiceDockPos = chatHtml.indexOf('data-testid="choice-dock"');
      const approvalDockPos = chatHtml.indexOf('data-testid="approval-dock"');
      const composerTextareaPos = chatHtml.indexOf('<textarea');
      expect(scrollEndPos).toBeGreaterThan(-1);
      expect(dockPos).toBeGreaterThan(scrollEndPos);
      expect(choiceDockPos).toBeGreaterThan(dockPos);
      expect(approvalDockPos).toBeGreaterThan(dockPos);
      expect(composerTextareaPos).toBeGreaterThan(approvalDockPos);

      // In New-Chat Draft mode, background agent approval still docks above composer WITHOUT blocking draft input
      const draftHtml = renderToStaticMarkup(
        createElement(ChatStage, {
          locale: 'zh-CN',
          activeAgent: null,
          newChatDraft: {
            projectId: null,
            baseBranch: null,
            engineType: 'native',
            modelId: 'deepseek-flash',
            reasoningEffort: 'default',
            isolationMode: 'shared_tree',
            permissionMode: 'auto',
            swarmMode: false
          },
          projects,
          allAgents,
          projectAgents: [],
          enabledModels,
          enabledBridges: [],
          models: [],
          sendShortcut: 'enter',
          reasoningEffort: 'default',
          permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
          messages: [],
          diffs: [],
          approvals: [approvals[0]!],
          onSendPrompt: noop,
          onOpenCitation: noop,
          onResolveApproval: noop,
          onSelectAgent: noop,
          onOpenSettings: noop,
          onOpenInspector: noop,
          onNewStandaloneChat: noop,
          onUpdateAgentConfig: async () => {}
        })
      );
      expect(draftHtml).toContain('data-testid="composer-action-dock"');
      expect(draftHtml).toContain('<textarea');
      expect(draftHtml.indexOf('data-testid="composer-action-dock"')).toBeLessThan(
        draftHtml.indexOf('<textarea')
      );
      expect(draftHtml).toContain('Beta Service · Beta Runner');
      expect(draftHtml).not.toContain('直接输入新指令可插话改向');
    } finally {
      consoleErrorSpy.mockRestore();
    }

    // 6. WorkbenchStore end-to-end: approving a background cross-project agent keeps current agent/draft intact
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const snap0 = store.getSnapshot();
    const initialActiveAgentId = snap0.activeAgentId;
    const backgroundAgent =
      snap0.agents.find((a) => a.agentId !== initialActiveAgentId) ?? snap0.agents[0]!;
    expect(backgroundAgent.agentId).not.toBe(initialActiveAgentId);

    // Switch to New-Chat Draft while background agent requests approval
    store.startNewChatDraft(null);
    expect(store.getSnapshot().activeAgentId).toBe('');
    expect(store.getSnapshot().newChatDraft).not.toBeNull();

    store.ingestEnvelope(
      createEventEnvelope({
        seq: 9_901,
        projectId: backgroundAgent.projectId,
        agentId: backgroundAgent.agentId,
        runId: 'run-bg-approval',
        payload: {
          type: 'tool.approval_required',
          callId: 'call-bg-1',
          toolName: 'run_shell',
          args: { command: 'ls -la' }
        }
      })
    );

    const dockedInDraft = sortPendingApprovalsForDock(
      store.getSnapshot().approvals,
      store.getSnapshot().activeAgentId || null
    );
    const bgApproval = dockedInDraft.find(
      (a) => a.agentId === backgroundAgent.agentId && a.callId === 'call-bg-1'
    );
    expect(bgApproval).toBeDefined();

    // 1-click approve from sticky dock resolves background agent without leaving draft mode
    await store.resolveToolApproval(
      resolveInteractionScopedKey(bgApproval!),
      true,
      undefined,
      false
    );
    const afterResolve = store.getSnapshot();
    expect(afterResolve.newChatDraft).not.toBeNull();
    expect(afterResolve.activeAgentId).toBe('');
    expect(
      afterResolve.approvals.find((a) => a.callId === 'call-bg-1')?.status
    ).toBe('approved');
    expect(
      afterResolve.agents.find((a) => a.agentId === backgroundAgent.agentId)?.lifecycleState
    ).toBe('WORKING');

    // Clicking "switch to agent" jumps directly to that agent and closes draft mode
    store.selectAgent(backgroundAgent.agentId);
    expect(store.getSnapshot().activeAgentId).toBe(backgroundAgent.agentId);
    expect(store.getSnapshot().newChatDraft).toBeNull();

    store.dispose();
  });

  it('v0.6.0 workspace snapshot: persists 4-layer state with quota fallback, restores exact agent/draft/tabs/scroll, and manages unread & archive', async () => {
    const backing = new Map<string, string>();
    const memoryStorage: StorageLike = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        backing.set(k, v);
      }
    };

    const sampleSnapshot: WorkspaceSnapshotV1 = {
      version: 1,
      savedAt: 1_700_000_000_000,
      activeProjectId: 'proj-beta',
      activeAgentId: 'ag-beta',
      activeMainView: 'chat',
      newChatDraft: null,
      sidebarOpen: false,
      collapsedProjects: ['proj-alpha', 'proj-deleted'],
      pinnedProjectIds: ['proj-beta'],
      unreadAgentIds: ['ag-alpha', 'ag-beta', 'ag-deleted'],
      inspectorOpen: true,
      rightPanelTab: 'artifact',
      workbenchTabsByAgent: {
        'ag-beta': [
          {
            id: 'tab-file-1',
            kind: 'files',
            title: 'App.tsx',
            filePath: 'src/App.tsx',
            scrollLine: 42,
            createdAt: 10
          },
          {
            id: 'tab-art-1',
            kind: 'artifact',
            title: 'Landing Page',
            artifactLang: 'html',
            artifactCode: '<h1>Hello</h1>',
            createdAt: 20
          }
        ],
        'ag-deleted': [
          { id: 'tab-dead', kind: 'diff', title: 'Diff', createdAt: 1 }
        ]
      },
      activeWorkbenchTabIdByAgent: {
        'ag-beta': 'tab-art-1',
        'ag-deleted': 'tab-dead'
      },
      draftsByKey: {
        'agent:ag-beta': 'finish snapshot tests',
        'draft:standalone': 'standalone note',
        'agent:ag-deleted': 'orphan draft'
      },
      unsentAttachmentsByKey: {
        'agent:ag-beta': {
          files: [
            {
              id: 'f-1',
              fileName: 'spec.md',
              format: 'markdown',
              textContent: '# Spec'
            }
          ]
        }
      },
      scrollTopByAgent: {
        'ag-beta': 640,
        'ag-deleted': 200
      }
    };

    expect(writeWorkspaceSnapshot(sampleSnapshot, memoryStorage)).toBe(true);
    const loaded = readWorkspaceSnapshot(memoryStorage);
    expect(loaded).not.toBeNull();
    expect(loaded?.activeAgentId).toBe('ag-beta');
    expect(loaded?.workbenchTabsByAgent['ag-beta']?.[0]?.scrollLine).toBe(42);
    expect(loaded?.workbenchTabsByAgent['ag-beta']?.[1]?.artifactLang).toBe('html');
    expect(loaded?.scrollTopByAgent['ag-beta']).toBe(640);

    // QuotaExceededError fallback strips heavy attachments instead of dropping drafts/tabs/scroll
    let quotaThrows = 0;
    const tightStorage: StorageLike = {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        if (quotaThrows === 0) {
          quotaThrows += 1;
          throw new Error('QuotaExceededError');
        }
        backing.set(k, v);
      }
    };
    expect(writeWorkspaceSnapshot(sampleSnapshot, tightStorage)).toBe(true);
    expect(readWorkspaceSnapshot(tightStorage)?.draftsByKey['agent:ag-beta']).toBe(
      'finish snapshot tests'
    );

    // resolveRestoredSessionTarget restores exact secondary-project agent & prunes deleted IDs
    const liveProjects: ProjectWorkspace[] = [
      { projectId: 'proj-alpha', name: 'Alpha', workspaceRoot: '/ws/a', createdAt: 1 },
      { projectId: 'proj-beta', name: 'Beta', workspaceRoot: '/ws/b', createdAt: 2 }
    ];
    const liveAgents: AgentInstanceSummary[] = [
      {
        agentId: 'ag-alpha',
        projectId: 'proj-alpha',
        displayName: 'Alpha Agent',
        engineType: 'native',
        modelId: 'deepseek-flash',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 10
      },
      {
        agentId: 'ag-beta',
        projectId: 'proj-beta',
        displayName: 'Beta Agent',
        engineType: 'native',
        modelId: 'deepseek-flash',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 20
      }
    ];

    const restored = resolveRestoredSessionTarget(
      sampleSnapshot,
      liveProjects,
      liveAgents,
      GENERAL_PROJECT_ID
    );
    expect(restored.activeProjectId).toBe('proj-beta');
    expect(restored.activeAgentId).toBe('ag-beta');
    expect(restored.inspectorOpen).toBe(true);
    expect(restored.rightPanelTab).toBe('artifact');
    expect(restored.sidebarOpen).toBe(false);
    expect(restored.collapsedProjects).toEqual(['proj-alpha']);
    expect(restored.pinnedProjectIds).toEqual(['proj-beta']);
    expect(restored.unreadAgentIds).toEqual(['ag-alpha']); // Focused ag-beta cleared, ag-deleted pruned
    expect(restored.workbenchTabsByAgent['ag-deleted']).toBeUndefined();
    expect(restored.draftsByKey['agent:ag-deleted']).toBeUndefined();
    expect(restored.draftsByKey['draft:standalone']).toBe('standalone note');
    expect(restored.scrollTopByAgent).toEqual({ 'ag-beta': 640 });

    // Store unread dot, scroll persistence, plan updates, and archive flow
    const storeStorageMap = new Map<string, string>();
    const storeStorage: StorageLike = {
      getItem: (k) => storeStorageMap.get(k) ?? null,
      setItem: (k, v) => {
        storeStorageMap.set(k, v);
      }
    };
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
      snapshotStorage: storeStorage,
      snapshotDebounceMs: 0
    });
    const initialSnap = store.getSnapshot();
    const activeId = initialSnap.activeAgentId;
    const otherAgent = initialSnap.agents.find((a) => a.agentId !== activeId)!;

    // Background run.finished marks unfocused agent unread
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 5_001,
        projectId: otherAgent.projectId,
        agentId: otherAgent.agentId,
        runId: 'run-unread',
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50 }
        }
      })
    );
    expect(store.getSnapshot().unreadAgentIds).toContain(otherAgent.agentId);

    // Selecting that agent clears unread badge
    store.selectAgent(otherAgent.agentId);
    expect(store.getSnapshot().unreadAgentIds).not.toContain(otherAgent.agentId);

    // Scroll position + artifact tab persist directly to snapshot storage
    store.setAgentScrollTop(otherAgent.agentId, 480);
    store.openArtifactPreview(otherAgent.agentId, {
      lang: 'svg',
      code: '<svg viewBox="0 0 10 10"></svg>',
      title: 'Icon'
    });
    const persistedAfter = readWorkspaceSnapshot(storeStorage);
    expect(persistedAfter?.scrollTopByAgent[otherAgent.agentId]).toBe(480);
    expect(
      persistedAfter?.workbenchTabsByAgent[otherAgent.agentId]?.some(
        (t) => t.kind === 'artifact' && t.artifactLang === 'svg'
      )
    ).toBe(true);

    // plan.updated populates activePlanByAgent and approveAgentPlan clears awaitingApproval
    const incomingPlan: AgentPlanSnapshot = {
      agentId: otherAgent.agentId,
      title: 'Refactor auth flow',
      awaitingApproval: true,
      updatedAt: 1234,
      steps: [
        { id: 's1', title: 'Audit tokens', status: 'completed' },
        { id: 's2', title: 'Update refresh handler', status: 'in_progress' },
        { id: 's3', title: 'Add regression tests', status: 'pending' }
      ]
    };
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 5_002,
        projectId: otherAgent.projectId,
        agentId: otherAgent.agentId,
        runId: 'run-plan',
        payload: { type: 'plan.updated', plan: incomingPlan }
      })
    );
    expect(store.getSnapshot().activePlanByAgent[otherAgent.agentId]?.title).toBe(
      'Refactor auth flow'
    );

    // Archiving active agent sets archivedAt and switches away
    await store.archiveAgent(otherAgent.agentId, true);
    expect(
      store.getSnapshot().agents.find((a) => a.agentId === otherAgent.agentId)?.archivedAt
    ).toBeTypeOf('number');
    expect(store.getSnapshot().activeAgentId).not.toBe(otherAgent.agentId);

    store.dispose();
  });

  it('v0.6.0 CommandPalette, Composer slash/unified-@/multi-file, PlanStepsBar, Artifact preview & v0.6.0 RPC methods', async () => {
    // 1. Slash command filtering
    expect(filterSlashCommands('/', 'zh-CN').map((c) => c.id)).toEqual([
      'plan',
      'swarm',
      'compact',
      'learn',
      'clear'
    ]);
    expect(filterSlashCommands('/co', 'en').map((c) => c.command)).toEqual(['/compact']);
    expect(filterSlashCommands('/plan build', 'en')).toEqual([]);

    // 2. Unified @ mentions: peer agents (unarchived, non-self) followed by workspace files
    const projects: ProjectWorkspace[] = [
      { projectId: 'p1', name: 'Fugue', workspaceRoot: '/ws/fugue', createdAt: 1 }
    ];
    const agents: AgentInstanceSummary[] = [
      {
        agentId: 'a-self',
        projectId: 'p1',
        displayName: 'Lead',
        engineType: 'native',
        modelId: 'deepseek-flash',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 1
      },
      {
        agentId: 'a-rev',
        projectId: 'p1',
        displayName: 'CodeReviewer',
        engineType: 'native',
        modelId: 'deepseek-flash',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 2
      },
      {
        agentId: 'a-old',
        projectId: 'p1',
        displayName: 'ArchivedHelper',
        engineType: 'native',
        modelId: 'deepseek-flash',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        archivedAt: 999,
        createdAt: 3
      }
    ];
    const files = flattenWorkspaceTreeEntries([
      { name: 'src', path: 'src', type: 'directory', children: [{ name: 'reviewer.ts', path: 'src/reviewer.ts', type: 'file' }] }
    ]);
    const unified = buildUnifiedMentionCandidates({
      peerAgents: agents,
      workspaceEntries: files,
      query: 'rev',
      activeAgentId: 'a-self',
      projects
    });
    expect(unified.map((u) => `${u.kind}:${u.insertText}`)).toEqual([
      'agent:CodeReviewer',
      'file:src/reviewer.ts'
    ]);

    // 3. Multi-file attachment classifier
    expect(classifyAttachmentFile({ name: 'shot.png', type: 'image/png', size: 1024 })).toEqual({
      ok: true,
      kind: 'image',
      mimeType: 'image/png'
    });
    expect(classifyAttachmentFile({ name: 'index.ts', type: '', size: 2048 })).toEqual({
      ok: true,
      kind: 'text',
      format: 'text'
    });
    expect(classifyAttachmentFile({ name: 'spec.pdf', type: 'application/pdf', size: 10_000 })).toEqual({
      ok: true,
      kind: 'binary_doc',
      format: 'pdf'
    });
    expect(
      classifyAttachmentFile({ name: 'big.png', type: 'image/png', size: MAX_RAW_IMAGE_INGEST_BYTES + 1 })
    ).toEqual({ ok: false, reason: 'too_large' });
    expect(classifyAttachmentFile({ name: 'run.exe', type: 'application/octet-stream', size: 100 })).toEqual({
      ok: false,
      reason: 'unsupported_type'
    });

    // 4. CommandPalette builder + highlight segments + SSR render
    const sampleHits: SessionSearchHit[] = [
      {
        messageId: 'm-99',
        projectId: 'p1',
        projectName: 'Fugue',
        agentId: 'a-rev',
        agentName: 'CodeReviewer',
        role: 'assistant',
        snippet: 'Fixed checkpoint rewind restoreFiles logic',
        createdAt: 500
      }
    ];
    expect(splitSnippetHighlight('Fixed checkpoint rewind', 'Checkpoint')).toEqual([
      { text: 'Fixed ', match: false },
      { text: 'checkpoint', match: true },
      { text: ' rewind', match: false }
    ]);
    const paletteItems = buildCommandPaletteItems({
      query: 'review',
      locale: 'zh-CN',
      projects,
      agents,
      activeAgent: agents[0]!,
      enabledModels: [],
      workspaceTree: [{ name: 'reviewer.ts', path: 'src/reviewer.ts', type: 'file' }],
      themePreference: 'dark',
      messageHits: sampleHits
    });
    expect(paletteItems.some((i) => i.group === 'agents' && i.agentId === 'a-rev')).toBe(true);
    expect(paletteItems.some((i) => i.group === 'files' && i.filePath === 'src/reviewer.ts')).toBe(true);
    expect(paletteItems.some((i) => i.group === 'messages' && i.hit.messageId === 'm-99')).toBe(true);

    const noop = () => {};
    const paletteHtml = renderToStaticMarkup(
      createElement(CommandPalette, {
        open: true,
        locale: 'zh-CN',
        projects,
        agents,
        activeAgent: agents[0]!,
        enabledModels: [],
        themePreference: 'dark',
        onClose: noop,
        onSearchMessages: async () => sampleHits,
        onSelectAgent: noop,
        onSelectProject: noop,
        onOpenFile: noop,
        onSwitchModel: noop,
        onNewChat: noop,
        onToggleTheme: noop,
        onCheckUpdates: noop,
        onToggleArchiveActive: noop,
        onOpenSkills: noop,
        onOpenSettings: noop
      })
    );
    expect(paletteHtml).toContain('data-testid="command-palette"');
    expect(paletteHtml).toContain('CodeReviewer');

    // 5. PlanStepsBar summary + SSR render & MarkdownContent artifact preview button
    const plan: AgentPlanSnapshot = {
      agentId: 'a-self',
      title: 'Implement v0.6.0',
      awaitingApproval: true,
      updatedAt: 100,
      steps: [
        { id: '1', title: 'Step A', status: 'completed' },
        { id: '2', title: 'Step B', status: 'in_progress' },
        { id: '3', title: 'Step C', status: 'pending' }
      ]
    };
    expect(summarizePlanProgress(plan)).toEqual({
      total: 3,
      completed: 1,
      activeStep: plan.steps[1],
      allDone: false
    });
    const planHtml = renderToStaticMarkup(
      createElement(PlanStepsBar, {
        locale: 'zh-CN',
        plan,
        onApprovePlan: noop
      })
    );
    expect(planHtml).toContain('data-testid="plan-steps-bar"');
    expect(planHtml).toContain('1/3');
    expect(planHtml).toContain('data-testid="plan-approve-btn"');
    expect(planHtml).toContain('同意执行方案');

    expect(resolvePreviewableArtifactLang('HTML')).toBe('html');
    expect(resolvePreviewableArtifactLang('svg')).toBe('svg');
    expect(resolvePreviewableArtifactLang('mermaid')).toBe('mermaid');
    expect(resolvePreviewableArtifactLang('typescript')).toBeNull();

    const mdHtml = renderToStaticMarkup(
      createElement(MarkdownContent, {
        text: '```html\n<div>Hi</div>\n```\n\n```ts\nconst x = 1;\n```',
        onPreviewArtifact: noop,
        previewArtifactLabel: '在画布中预览 ↗'
      })
    );
    expect(mdHtml.match(/data-testid="artifact-preview-btn"/g)).toHaveLength(1);
    expect(mdHtml).toContain('在画布中预览 ↗');

    // 6. DaemonGatewayClient v0.6.0 RPC method dispatch verification
    const calledMethods: string[] = [];
    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55999',
      daemonToken: 't'.repeat(64),
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string };
        calledMethods.push(body.method);
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });
    await client.compactSession({ projectId: 'p1', agentId: 'a1' });
    await client.searchSessionMessages({ query: 'hello' });
    await client.extractFileAttachment({ fileName: 'a.pdf', contentBase64: 'AA==' });
    await client.gitDiscardWorkspace({ projectId: 'p1', filePath: 'a.ts' });
    await client.gitCommitWorkspace({ projectId: 'p1', message: 'feat: test' });
    await client.gitGenerateCommitMessage({ projectId: 'p1' });
    await client.listSkills({});
    await client.upsertSkill({ name: 'Test', scope: 'global', content: '# Test' });
    await client.toggleSkill({ id: 'global:test', enabled: true });
    await client.deleteSkill({ id: 'global:test' });
    await client.importExternalSkills({});
    await client.updateMemory({ scope: 'global', content: '# Mem' });
    expect(calledMethods).toEqual([
      'session.compact',
      'session.searchMessages',
      'session.extractFileAttachment',
      'workspace.gitDiscard',
      'workspace.gitCommit',
      'workspace.gitGenerateCommitMessage',
      'skills.list',
      'skills.upsert',
      'skills.toggle',
      'skills.delete',
      'skills.importExternal',
      'memory.update'
    ]);
  });

  it('v0.6.1 approval-steering composer: keeps composer enabled & submittable while approval card is docked, shows steering hint, and supersedes pending approval on sendPrompt', async () => {
    const project: ProjectWorkspace = {
      projectId: 'proj-steer',
      name: 'SteerApp',
      workspaceRoot: '/ws/steer',
      createdAt: 100
    };
    const awaitingAgent: AgentInstanceSummary = {
      agentId: 'ag-steer',
      projectId: 'proj-steer',
      displayName: 'Deployer',
      engineType: 'native',
      modelId: 'deepseek-flash',
      isolationMode: 'shared_tree',
      lifecycleState: 'AWAITING_APPROVAL',
      createdAt: 101
    };
    const enabledModels: ProviderModelConfigItem[] = [
      {
        modelId: 'deepseek-flash',
        displayName: 'DeepSeek Flash',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        enabled: true,
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        trustDomain: 'public_cloud'
      }
    ];
    const pendingApproval = {
      projectId: 'proj-steer',
      agentId: 'ag-steer',
      runId: 'run-steer-1',
      callId: 'call-steer-1',
      toolName: 'run_shell',
      args: { command: 'sudo systemctl restart nginx' },
      status: 'pending' as const,
      requestedAt: 1_000
    };

    const noop = () => {};
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // zh-CN: steering placeholder + enabled submit button while pending approval is docked
      const zhHtml = renderToStaticMarkup(
        createElement(ChatStage, {
          locale: 'zh-CN',
          activeAgent: awaitingAgent,
          projects: [project],
          allAgents: [awaitingAgent],
          projectAgents: [awaitingAgent],
          enabledModels,
          enabledBridges: [],
          models: [],
          sendShortcut: 'enter',
          reasoningEffort: 'default',
          permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
          messages: [],
          diffs: [],
          approvals: [pendingApproval],
          persistedDraftsByKey: { 'agent:ag-steer': '别重启服务了，直接检查日志' },
          onSendPrompt: noop,
          onOpenCitation: noop,
          onResolveApproval: noop,
          onSelectAgent: noop,
          onOpenSettings: noop,
          onOpenInspector: noop,
          onNewStandaloneChat: noop,
          onUpdateAgentConfig: async () => {}
        })
      );
      expect(zhHtml).toContain('data-testid="approval-dock-card"');
      expect(zhHtml).toContain('直接输入新指令可插话改向，或处理上方确认…');
      const submitBtnMatch = zhHtml.match(
        /<button[^>]*data-testid="composer-submit-btn"[^>]*>/
      );
      expect(submitBtnMatch).not.toBeNull();
      expect(submitBtnMatch?.[0]).not.toMatch(/\sdisabled(?:=|\s|>)/);

      // en: inviting English steering placeholder
      const enHtml = renderToStaticMarkup(
        createElement(ChatStage, {
          locale: 'en',
          activeAgent: awaitingAgent,
          projects: [project],
          allAgents: [awaitingAgent],
          projectAgents: [awaitingAgent],
          enabledModels,
          enabledBridges: [],
          models: [],
          sendShortcut: 'enter',
          reasoningEffort: 'default',
          permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
          messages: [],
          diffs: [],
          approvals: [pendingApproval],
          persistedDraftsByKey: { 'agent:ag-steer': 'Skip restart, check logs instead' },
          onSendPrompt: noop,
          onOpenCitation: noop,
          onResolveApproval: noop,
          onSelectAgent: noop,
          onOpenSettings: noop,
          onOpenInspector: noop,
          onNewStandaloneChat: noop,
          onUpdateAgentConfig: async () => {}
        })
      );
      expect(enHtml).toContain(
        'Type a new instruction to steer directly, or resolve the confirmation above…'
      );
      const enSubmitBtn = enHtml.match(
        /<button[^>]*data-testid="composer-submit-btn"[^>]*>/
      );
      expect(enSubmitBtn?.[0]).not.toMatch(/\sdisabled(?:=|\s|>)/);
    } finally {
      consoleErrorSpy.mockRestore();
    }

    // WorkbenchStore.sendPrompt during AWAITING_APPROVAL delivers steering prompt & supersedes pending approval
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const targetAgent = store.getSnapshot().agents[0]!;
    store.selectAgent(targetAgent.agentId);
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 8_801,
        projectId: targetAgent.projectId,
        agentId: targetAgent.agentId,
        runId: 'run-await-steer',
        payload: {
          type: 'tool.approval_required',
          callId: 'call-await-1',
          toolName: 'run_shell',
          args: { command: 'sudo reboot' }
        }
      })
    );
    expect(
      store.getSnapshot().agents.find((a) => a.agentId === targetAgent.agentId)?.lifecycleState
    ).toBe('AWAITING_APPROVAL');
    expect(
      store.getSnapshot().approvals.some(
        (a) => a.agentId === targetAgent.agentId && a.callId === 'call-await-1' && a.status === 'pending'
      )
    ).toBe(true);

    await store.sendPrompt('不要重启，直接看日志就好', { agentId: targetAgent.agentId });
    const afterSteer = store.getSnapshot();
    expect(
      afterSteer.agents.find((a) => a.agentId === targetAgent.agentId)?.lifecycleState
    ).toBe('WORKING');
    expect(
      afterSteer.approvals.find((a) => a.callId === 'call-await-1')?.status
    ).toBe('rejected');
    expect(
      afterSteer.messages.some(
        (m) => m.agentId === targetAgent.agentId && m.role === 'user' && m.text === '不要重启，直接看日志就好'
      )
    ).toBe(true);

    store.dispose();
  });

  it('v0.6.2 cold-start replay guard: seeds project cursors from project.list, blocks stale historical ui.open_url and fake unread dots, while allowing fresh live ui.open_url', async () => {
    const encoder = new TextEncoder();
    const openedUrls: string[] = [];
    let capturedCursorHeader: string | null = null;

    const liveClient = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55262',
      daemonToken: 'c'.repeat(64),
      clientId: 'fugue_v062_test',
      defaultRpcTimeoutMs: 5_000,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes('/events')) {
          const headers = new Headers(init?.headers);
          capturedCursorHeader = headers.get('x-fugue-project-cursors');
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(encoder.encode(': subscribed scope=all\n\n'));
              }
            }),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
          );
        }

        const req = JSON.parse(String(init?.body)) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        let result: unknown = null;
        switch (req.method) {
          case 'gateway.ping':
            result = { ok: true, status: 'ready', timestamp: Date.now() };
            break;
          case 'project.list':
            result = [
              {
                projectId: 'proj-main',
                name: 'Main',
                workspaceRoot: '/ws/main',
                lastEventSeq: 68_792,
                createdAt: 100
              },
              {
                projectId: GENERAL_PROJECT_ID,
                name: 'Standalone',
                workspaceRoot: '/ws/general',
                lastEventSeq: 1_931,
                createdAt: 50
              }
            ];
            break;
          case 'agent.list': {
            const pid = String(req.params?.projectId ?? '');
            if (pid === 'proj-main') {
              result = [
                {
                  agentId: 'ag-main',
                  projectId: 'proj-main',
                  displayName: 'Main Agent',
                  engineType: 'native',
                  modelId: 'deepseek-flash',
                  isolationMode: 'shared_tree',
                  lifecycleState: 'WAITING',
                  createdAt: 101
                }
              ];
            } else if (pid === GENERAL_PROJECT_ID) {
              result = [
                {
                  agentId: 'ag-general',
                  projectId: GENERAL_PROJECT_ID,
                  displayName: 'Old YouTube Chat',
                  engineType: 'native',
                  modelId: 'deepseek-flash',
                  isolationMode: 'shared_tree',
                  lifecycleState: 'WAITING',
                  createdAt: 51
                }
              ];
            } else {
              result = [];
            }
            break;
          }
          case 'session.getHistory':
            result = {
              projectId: req.params?.projectId,
              agentId: req.params?.agentId,
              latestSeq: 68_792,
              messages: [],
              inspectorTurns: [],
              pendingApprovals: [],
              pendingChoices: []
            };
            break;
          case 'collab.listGroups':
          case 'collab.listMembers':
          case 'collab.listTasks':
          case 'collab.listBoardMessages':
          case 'kb.listCollections':
          case 'kb.listDocuments':
            result = [];
            break;
          case 'model.listProfiles':
          case 'model.listConfigured':
            result = { models: [] };
            break;
          case 'provider.listCredentials':
            result = { credentials: [], accounts: [] };
            break;
          case 'bridge.listStatus':
            result = { bridges: [] };
            break;
          case 'permissions.getPolicy':
            result = { policy: DEFAULT_EXECUTION_PERMISSION_POLICY };
            break;
          case 'preferences.get':
            result = {
              preferences: {
                customInstructions: '',
                defaultExpandThinking: false,
                desktopNotifications: true
              }
            };
            break;
          case 'mcp.listServers':
            result = { servers: [], statuses: [] };
            break;
          case 'swarm.getSession':
            result = { swarm: null };
            break;
          case 'workspace.gitDiff':
            result = { isGitRepo: false, files: [] };
            break;
          default:
            result = null;
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      }
    });
    await (
      store as unknown as {
        hydrateLiveSession: (
          client: DaemonGatewayClient,
          conn: { port: number; baseUrl: string; daemonToken: string },
          source: 'env'
        ) => Promise<void>;
      }
    ).hydrateLiveSession(
      liveClient,
      { port: 55262, baseUrl: 'http://127.0.0.1:55262', daemonToken: 'c'.repeat(64) },
      'env'
    );

    // Wait a tick for subscribeAllEvents fetch call
    await new Promise((resolve) => setTimeout(resolve, 15));

    // 1. Project cursors seeded from project.list (including __general__) BEFORE SSE connect
    expect(capturedCursorHeader).not.toBeNull();
    const parsedCursors = JSON.parse(capturedCursorHeader!) as Record<string, number>;
    expect(parsedCursors['proj-main']).toBe(68_792);
    expect(parsedCursors[GENERAL_PROJECT_ID]).toBe(1_931);

    const yesterdayTs = Date.now() - 24 * 60 * 60 * 1_000;

    // 2. Historical ui.open_url replay (seeded project seq<=cursor AND unseeded project with stale timestamp) -> 0 opens
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 1_931,
        projectId: GENERAL_PROJECT_ID,
        agentId: 'ag-general',
        runId: 'run-old-yt',
        timestamp: yesterdayTs,
        payload: {
          type: 'ui.open_url',
          url: 'https://www.youtube.com/',
          target: 'external_browser'
        }
      })
    );
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 42,
        projectId: 'proj-unseeded-legacy',
        agentId: 'ag-general',
        runId: 'run-old-yt-2',
        timestamp: yesterdayTs,
        payload: {
          type: 'ui.open_url',
          url: 'https://www.youtube.com/',
          target: 'external_browser'
        }
      })
    );
    expect(openedUrls).toEqual([]);

    // 3. Historical unfocused run.finished / tool.approval_required does NOT trigger fake unread dots
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 43,
        projectId: 'proj-unseeded-legacy',
        agentId: 'ag-general',
        runId: 'run-old-finish',
        timestamp: yesterdayTs,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
        }
      })
    );
    expect(store.getSnapshot().unreadAgentIds).not.toContain('ag-general');

    // 4. Fresh live ui.open_url emitted after bootstrap opens external browser exactly once
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 1_932,
        projectId: GENERAL_PROJECT_ID,
        agentId: 'ag-general',
        runId: 'run-live-fresh',
        timestamp: Date.now() + 50,
        payload: {
          type: 'ui.open_url',
          url: 'https://docs.fugue.dev/',
          target: 'external_browser'
        }
      })
    );
    expect(openedUrls).toEqual(['https://docs.fugue.dev/']);

    store.dispose();
  });

  it('v0.6.3 unclipped ChoiceCard & direct composer reply: keeps footer pinned with scrollable options, unlocks composer during pendingChoices, and routes sendPrompt to submitUserChoice', async () => {
    const sampleChoice = {
      projectId: 'proj-choice',
      agentId: 'ag-choice',
      runId: 'run-choice-v063',
      callId: 'call-choice-1',
      question: '请选择视频光影风格',
      options: [
        { id: 'opt-1', label: '清晨柔和光', description: '低对比度自然日光' },
        { id: 'opt-2', label: '正午高反差', description: '明亮锐利阴影' },
        { id: 'opt-3', label: '黄金黄昏光', description: '温暖金色逆光氛围' },
        { id: 'opt-4', label: '赛博霓虹夜', description: '冷暖双色霓虹高光' }
      ],
      allowMultiple: false,
      allowCustomInput: true,
      requestedAt: 1_000
    };

    const noop = () => {};

    // 1. PendingChoicesList + ChoiceCard: zero max-h-[300px] shrink trap; options scroll internally; custom input + Skip/Confirm footer pinned with shrink-0
    const singleChoiceHtml = renderToStaticMarkup(
      createElement(PendingChoicesList, {
        locale: 'zh-CN',
        choices: [sampleChoice],
        onSubmitChoice: noop
      })
    );
    expect(singleChoiceHtml).toContain('data-testid="choice-dock"');
    expect(singleChoiceHtml).not.toContain('max-h-[300px]');
    expect(singleChoiceHtml).toContain('data-testid="choice-card"');
    expect(singleChoiceHtml).toContain('max-h-[min(480px,56vh)]');
    expect(singleChoiceHtml).toContain('shrink-0');
    expect(singleChoiceHtml).toContain('data-testid="choice-card-options"');
    expect(singleChoiceHtml).toContain('min-h-0 flex-1 flex-col gap-1 overflow-y-auto');
    expect(singleChoiceHtml).toContain('data-testid="choice-card-footer"');
    expect(singleChoiceHtml).toContain('data-testid="choice-skip-btn"');
    expect(singleChoiceHtml).toContain('data-testid="choice-confirm-btn"');

    // Multiple queued choices paginate 1-at-a-time cleanly instead of stacking
    const multiChoiceHtml = renderToStaticMarkup(
      createElement(PendingChoicesList, {
        locale: 'zh-CN',
        choices: [
          sampleChoice,
          { ...sampleChoice, callId: 'call-choice-2', question: '第二个问题' }
        ],
        onSubmitChoice: noop
      })
    );
    expect(multiChoiceHtml.match(/data-testid="choice-card"/g)).toHaveLength(1);
    expect(multiChoiceHtml).toContain('data-testid="choice-queue-pager"');
    expect(multiChoiceHtml).toContain('1 / 2');

    // 2. ChatStage + ChatComposer stays unlocked & submittable while pendingChoices is active
    const project: ProjectWorkspace = {
      projectId: 'proj-choice',
      name: 'Studio',
      workspaceRoot: '/ws/studio',
      createdAt: 100
    };
    const workingAgent: AgentInstanceSummary = {
      agentId: 'ag-choice',
      projectId: 'proj-choice',
      displayName: 'Director',
      engineType: 'native',
      modelId: 'deepseek-flash',
      isolationMode: 'shared_tree',
      lifecycleState: 'WORKING',
      createdAt: 101
    };
    const enabledModels: ProviderModelConfigItem[] = [
      {
        modelId: 'deepseek-flash',
        displayName: 'DeepSeek Flash',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        enabled: true,
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        trustDomain: 'public_cloud'
      }
    ];
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const zhHtml = renderToStaticMarkup(
        createElement(ChatStage, {
          locale: 'zh-CN',
          activeAgent: workingAgent,
          projects: [project],
          allAgents: [workingAgent],
          projectAgents: [workingAgent],
          enabledModels,
          enabledBridges: [],
          models: [],
          sendShortcut: 'enter',
          reasoningEffort: 'default',
          permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
          messages: [],
          diffs: [],
          approvals: [],
          pendingChoices: [sampleChoice],
          persistedDraftsByKey: { 'agent:ag-choice': '选第3个，另外加一下黄昏光影' },
          onSubmitChoice: noop,
          onSendPrompt: noop,
          onOpenCitation: noop,
          onResolveApproval: noop,
          onSelectAgent: noop,
          onOpenSettings: noop,
          onOpenInspector: noop,
          onNewStandaloneChat: noop,
          onUpdateAgentConfig: async () => {}
        })
      );
      expect(zhHtml).toContain('直接在下方输入你的回答或新指令，或在上方点选…');
      const zhSubmit = zhHtml.match(/<button[^>]*data-testid="composer-submit-btn"[^>]*>/);
      expect(zhSubmit).not.toBeNull();
      expect(zhSubmit?.[0]).not.toMatch(/\sdisabled(?:=|\s|>)/);

      const enHtml = renderToStaticMarkup(
        createElement(ChatStage, {
          locale: 'en',
          activeAgent: workingAgent,
          projects: [project],
          allAgents: [workingAgent],
          projectAgents: [workingAgent],
          enabledModels,
          enabledBridges: [],
          models: [],
          sendShortcut: 'enter',
          reasoningEffort: 'default',
          permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
          messages: [],
          diffs: [],
          approvals: [],
          pendingChoices: [sampleChoice],
          persistedDraftsByKey: { 'agent:ag-choice': 'Pick option 3 with warm sunset lighting' },
          onSubmitChoice: noop,
          onSendPrompt: noop,
          onOpenCitation: noop,
          onResolveApproval: noop,
          onSelectAgent: noop,
          onOpenSettings: noop,
          onOpenInspector: noop,
          onNewStandaloneChat: noop,
          onUpdateAgentConfig: async () => {}
        })
      );
      expect(enHtml).toContain(
        'Type your answer or instruction directly here, or pick an option above…'
      );
      const enSubmit = enHtml.match(/<button[^>]*data-testid="composer-submit-btn"[^>]*>/);
      expect(enSubmit).not.toBeNull();
      expect(enSubmit?.[0]).not.toMatch(/\sdisabled(?:=|\s|>)/);
    } finally {
      consoleErrorSpy.mockRestore();
    }

    // 3. WorkbenchStore.sendPrompt routes plain-text composer submission directly to submitUserChoice
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const targetAgent = store.getSnapshot().agents[0]!;
    store.selectAgent(targetAgent.agentId);
    const msgCountBefore = store
      .getSnapshot()
      .messages.filter((m) => m.agentId === targetAgent.agentId).length;

    store.ingestEnvelope(
      createEventEnvelope({
        seq: 9_950,
        projectId: targetAgent.projectId,
        agentId: targetAgent.agentId,
        runId: 'run-direct-choice',
        payload: {
          type: 'interaction.choice_requested',
          callId: 'call-direct-c1',
          question: '选择构图方式',
          options: [
            { id: 'o1', label: '居中构图' },
            { id: 'o2', label: '三分法构图' }
          ],
          allowMultiple: false,
          allowCustomInput: true
        }
      })
    );
    expect(store.getSnapshot().pendingChoicesByAgent[targetAgent.agentId]).toHaveLength(1);

    await store.sendPrompt('选第2个，另外加一下黄昏光影', { agentId: targetAgent.agentId });
    const afterReply = store.getSnapshot();
    expect(afterReply.pendingChoicesByAgent[targetAgent.agentId]).toBeUndefined();
    const resolvedEntry = Object.values(afterReply.resolvedChoicesByCallId).find(
      (item) => item.callId === 'call-direct-c1'
    );
    expect(resolvedEntry).toBeDefined();
    expect(resolvedEntry?.selectedOptionIds).toEqual([]);
    expect(resolvedEntry?.customText).toBe('选第2个，另外加一下黄昏光影');
    // Answered the active tool call directly without spawning a duplicate user turn bubble
    expect(
      afterReply.messages.filter((m) => m.agentId === targetAgent.agentId).length
    ).toBe(msgCountBefore);

    store.dispose();
  });

  it('v0.7.0 dispatches all 13 acp.* and cloud.* JSON-RPC methods from DaemonGatewayClient', async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const fetchMock: FetchFn = async (_input, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        id: number;
        method: string;
        params?: unknown;
      };
      calls.push({ method: req.method, params: req.params });
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { ok: true, method: req.method }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55300',
      daemonToken: 't'.repeat(64),
      fetchImpl: fetchMock
    });

    await client.listAcpAgents();
    await client.configureAcpAgent({ id: 'claude-code', enabled: true, probeNow: true });
    await client.removeCustomAcpAgent({ id: 'my-agent' });
    await client.getCloudStatus();
    await client.requestCloudEmailCode({ email: 'dev@example.invalid' });
    await client.verifyCloudEmail({ email: 'dev@example.invalid', code: '123456' });
    await client.startCloudOAuth({ provider: 'github' });
    await client.completeCloudOAuth({ provider: 'github', code: 'oauth-code', state: 'st-1' });
    await client.logoutCloud();
    await client.deleteCloudAccount();
    await client.unlockCloudSync({ passphrase: 'demo-passphrase-value' });
    await client.syncCloudNow();
    await client.setCloudHostRelay({ enabled: true, deviceName: 'Studio Mac' });
    await client.proxyRemoteRpc({
      targetDeviceId: 'dev-home-mac',
      method: 'session.send',
      params: { prompt: 'hello' }
    });

    expect(calls.map((c) => c.method)).toEqual([
      'acp.listAgents',
      'acp.configureAgent',
      'acp.removeCustomAgent',
      'cloud.getStatus',
      'cloud.requestEmailCode',
      'cloud.verifyEmail',
      'cloud.startOAuth',
      'cloud.completeOAuth',
      'cloud.logout',
      'cloud.deleteAccount',
      'cloud.unlockSync',
      'cloud.syncNow',
      'cloud.setHostRelay',
      'cloud.proxyRemoteRpc'
    ]);
    expect(calls[1]?.params).toEqual({ id: 'claude-code', enabled: true, probeNow: true });
    expect(calls[13]?.params).toEqual({
      targetDeviceId: 'dev-home-mac',
      method: 'session.send',
      params: { prompt: 'hello' }
    });
  });

  it('v0.7.0 wires ACP agents, Cloud E2EE sync state, remote host proxy routing, and ACP snapshot persistence in WorkbenchStore', async () => {
    const emptyDataset = {
      ...createDemoWorkbenchSnapshot(),
      configuredModels: [],
      bridgeStatuses: []
    };
    const store = new WorkbenchStore(emptyDataset);
    expect(store.hasAnyActiveModel()).toBe(false);

    // 1. Enabling an ACP agent unlocks active models & supports custom ACP removal
    const configured = await store.configureAcpAgent({
      id: 'claude-code',
      presetId: 'claude-code',
      enabled: true,
      probeNow: true
    });
    expect(configured.engineType).toBe('acp:claude-code');
    expect(configured.enabled).toBe(true);
    expect(configured.available).toBe(true);
    expect(store.hasAnyActiveModel()).toBe(true);

    const custom = await store.configureAcpAgent({
      id: 'my-cli',
      presetId: 'custom',
      displayName: 'My CLI',
      command: 'my-cli',
      args: ['--acp'],
      enabled: true,
      probeNow: true
    });
    expect(custom.engineType).toBe('acp:custom:my-cli');
    expect(store.getSnapshot().acpAgents.some((a) => a.id === 'my-cli')).toBe(true);
    expect(await store.removeCustomAcpAgent('my-cli')).toBe(true);
    expect(store.getSnapshot().acpAgents.some((a) => a.id === 'my-cli')).toBe(false);

    // 2. Fallback event flips quotaExhausted on matching ACP agent
    const agent = store.getSnapshot().agents[0]!;
    store.ingestEnvelope(
      createEventEnvelope({
        seq: 8_801,
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId: 'run-acp-quota',
        payload: {
          type: 'bridge.fallback',
          fromEngine: 'acp:claude-code',
          toModelId: 'deepseek-flash',
          reason: 'quota_exhausted',
          detail: 'Claude Pro quota reached'
        }
      })
    );
    expect(
      store.getSnapshot().acpAgents.find((a) => a.engineType === 'acp:claude-code')?.quotaExhausted
    ).toBe(true);

    // 3. Cloud auth -> E2EE unlock -> host relay toggle -> logout lifecycle
    const loggedIn = await store.verifyCloudEmail({
      email: 'alice@example.invalid',
      code: '123456',
      displayName: 'Alice'
    });
    expect(loggedIn.loggedIn).toBe(true);
    expect(loggedIn.user?.displayName).toBe('Alice');

    const unlocked = await store.unlockCloudSync('correct-horse-battery');
    expect(unlocked.status.e2eeUnlocked).toBe(true);
    expect(unlocked.syncedDomains).toContain('providers_and_models');

    const relayOn = await store.setCloudHostRelay({ enabled: true, deviceName: 'Office Studio' });
    expect(relayOn.hostRelayEnabled).toBe(true);
    expect(relayOn.deviceName).toBe('Office Studio');

    const loggedOut = await store.logoutCloud();
    expect(loggedOut.loggedIn).toBe(false);
    expect(loggedOut.e2eeUnlocked).toBe(false);

    // Re-login and permanently delete account -> auto signs out & clears session
    await store.verifyCloudEmail({ email: 'alice@example.invalid', code: '654321' });
    const deletedAccount = await store.deleteCloudAccount();
    expect(deletedAccount.loggedIn).toBe(false);
    expect(deletedAccount.e2eeUnlocked).toBe(false);
    expect(store.getSnapshot().cloudStatus.loggedIn).toBe(false);

    // 4. Workspace snapshot preserves acp:* draft engine types across restarts
    const memMap = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => memMap.get(k) ?? null,
      setItem: (k, v) => {
        memMap.set(k, v);
      }
    };
    const acpSnapshot: WorkspaceSnapshotV1 = {
      version: 1,
      savedAt: Date.now(),
      activeProjectId: '',
      activeAgentId: '',
      activeMainView: 'chat',
      newChatDraft: {
        projectId: null,
        baseBranch: null,
        isolationMode: 'shared_tree',
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4-5',
        reasoningEffort: 'default'
      },
      sidebarOpen: true,
      collapsedProjects: [],
      pinnedProjectIds: [],
      unreadAgentIds: [],
      inspectorOpen: false,
      rightPanelTab: 'inspector',
      workbenchTabsByAgent: {},
      activeWorkbenchTabIdByAgent: {},
      draftsByKey: {},
      unsentAttachmentsByKey: {},
      scrollTopByAgent: {}
    };
    expect(writeWorkspaceSnapshot(acpSnapshot, storage)).toBe(true);
    const restoredSnapshot = readWorkspaceSnapshot(storage);
    expect(restoredSnapshot?.newChatDraft?.engineType).toBe('acp:claude-code');

    // 5. Remote Host-Node target routes sendPrompt over cloud.proxyRemoteRpc cleanly
    const proxiedCalls: Array<{ targetDeviceId: string; method: string; params?: unknown }> = [];
    const proxyClient = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55301',
      daemonToken: 'p'.repeat(64),
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: { targetDeviceId: string; method: string; params?: unknown };
        };
        if (req.method === 'cloud.proxyRemoteRpc' && req.params) {
          proxiedCalls.push(req.params);
          const result =
            req.params.method === 'agent.createStandaloneChat'
              ? { result: { agentId: 'remote-ag-42' } }
              : { result: { accepted: true, runId: 'remote-run-1' } };
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: req.id, result }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });
    const internalStore = store as unknown as {
      client?: DaemonGatewayClient;
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
    };
    internalStore.client = proxyClient;
    internalStore.setState((prev) => ({ ...prev, connectionMode: 'live' }));
    store.setRemoteExecutionTarget(`agent:${agent.agentId}`, {
      deviceId: 'dev-home-mac',
      deviceName: 'Home Mac Studio',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet-4-5',
      displayName: 'Claude Code'
    });
    await store.sendPrompt('Run full repo tests remotely', { agentId: agent.agentId });
    expect(proxiedCalls.map((c) => `${c.targetDeviceId}:${c.method}`)).toEqual([
      'dev-home-mac:agent.createStandaloneChat',
      'dev-home-mac:session.send',
      'dev-home-mac:session.getHistory'
    ]);
    expect(proxiedCalls[1]?.params).toEqual(
      expect.objectContaining({
        projectId: GENERAL_PROJECT_ID,
        agentId: 'remote-ag-42',
        prompt: 'Run full repo tests remotely'
      })
    );
    const lastLocalMsg = store
      .getSnapshot()
      .messages.filter((m) => m.agentId === agent.agentId)
      .at(-1);
    expect(lastLocalMsg?.text).toContain('Home Mac Studio · Claude Code');

    store.dispose();
  });

  it('v0.7.0 builds 3-bucket human-centric grouped model selector options and formats all acp:* engine labels', () => {
    const defaultCaps = {
      supportsInteractiveApproval: true,
      supportsSessionHistory: true,
      supportsMidRunModelSwitch: true,
      supportsTokenUsage: true
    };
    const acpAgents: AcpAgentDescriptor[] = [
      {
        engineType: 'acp:claude-code',
        presetId: 'claude-code',
        id: 'claude-code',
        displayName: 'Claude Code',
        enabled: true,
        available: true,
        command: 'npx',
        args: ['-y', '@zed-industries/claude-code-acp'],
        defaultModel: 'claude-sonnet-4-5',
        capabilities: defaultCaps
      },
      {
        engineType: 'acp:codex',
        presetId: 'codex',
        id: 'codex',
        displayName: 'Codex',
        enabled: true,
        available: true,
        quotaExhausted: true,
        command: 'npx',
        args: ['-y', '@zed-industries/codex-acp'],
        defaultModel: 'gpt-5.3-codex',
        capabilities: defaultCaps
      },
      {
        engineType: 'acp:gemini',
        presetId: 'gemini',
        id: 'gemini',
        displayName: 'Gemini CLI',
        enabled: false,
        available: false,
        command: 'gemini',
        args: ['--experimental-acp'],
        capabilities: defaultCaps
      }
    ];
    const cloudStatus: CloudConnectionStatus = {
      loggedIn: true,
      serverUrl: 'https://fugue-cloud.ravokitor.com',
      deviceId: 'dev-laptop',
      deviceName: 'Travel Laptop',
      hostRelayEnabled: false,
      relayConnected: true,
      e2eeUnlocked: true,
      availableOAuthProviders: ['github', 'google', 'apple'],
      devices: [
        {
          deviceId: 'dev-laptop',
          name: 'Travel Laptop',
          platform: 'macos',
          isHostNode: true,
          online: true,
          lastSeenAt: Date.now(),
          activeRunCount: 0,
          engines: [
            { engineType: 'acp:claude-code', displayName: 'Claude Code', available: true }
          ]
        },
        {
          deviceId: 'dev-home-mac',
          name: 'Home Mac Studio',
          platform: 'macos',
          isHostNode: true,
          online: true,
          lastSeenAt: Date.now(),
          activeRunCount: 1,
          engines: [
            {
              engineType: 'acp:claude-code',
              displayName: 'Claude Code',
              modelId: 'claude-sonnet-4-5',
              available: true
            }
          ]
        },
        {
          deviceId: 'dev-offline-win',
          name: 'Offline Windows',
          platform: 'windows',
          isHostNode: true,
          online: false,
          lastSeenAt: Date.now() - 60_000,
          activeRunCount: 0,
          engines: [
            { engineType: 'acp:codex', displayName: 'Codex', available: true }
          ]
        }
      ]
    };
    const enabledModels: ProviderModelConfigItem[] = [
      {
        modelId: 'deepseek-flash',
        displayName: 'DeepSeek Flash',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        enabled: true,
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        trustDomain: 'public_cloud'
      }
    ];

    const opts = buildGroupedModelSelectorOptions({
      locale: 'zh-CN',
      acpAgents,
      // Legacy bridge:codex must be deduped because acp:codex is already enabled
      enabledBridges: [
        {
          engineType: 'bridge:codex',
          enabled: true,
          available: true,
          model: 'gpt-6.3-astra',
          quotaExhausted: false
        }
      ],
      enabledModels,
      models: [],
      cloudStatus,
      effectiveEngineType: 'native',
      effectiveModelId: 'deepseek-flash'
    });

    // Exact 3-bucket ordering with legacy codex deduplicated, self/offline devices excluded
    expect(opts.map((o) => o.group)).toEqual([
      '本机智能体',
      '本机智能体',
      '我的其他在线设备',
      '直连模型'
    ]);
    expect(opts[0]?.value).toBe(buildEngineModelKey('acp:claude-code', 'claude-sonnet-4-5'));
    expect(opts[0]?.badge).toBe('订阅');
    expect(opts[1]?.value).toBe(buildEngineModelKey('acp:codex', 'gpt-5.3-codex'));
    expect(opts[1]?.badge).toBe('配额已满 · 已自动切换模型');
    expect(opts[1]?.badgeTone).toBe('amber');
    expect(opts[2]?.value).toBe(
      buildRemoteEngineKey('dev-home-mac', 'acp:claude-code', 'claude-sonnet-4-5')
    );
    expect(opts[2]?.label).toBe('Home Mac Studio · Claude Code');
    expect(opts[3]?.value).toBe(buildEngineModelKey('native', 'deepseek-flash'));

    // Remote key round-trip parser
    expect(parseRemoteEngineKey(opts[2]!.value)).toEqual({
      deviceId: 'dev-home-mac',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet-4-5'
    });
    expect(parseRemoteEngineKey('native::deepseek-flash')).toBeNull();

    // Thinking capability & engine label formatting for all ACP variants
    expect(resolveActiveThinkingCapability('acp:codex', 'gpt-5.3-codex', [], []).mode).toBe(
      'effort_levels'
    );
    expect(
      resolveActiveThinkingCapability('acp:claude-code', 'claude-sonnet-4-5', [], []).mode
    ).toBe('none');
    expect(formatEngineLabel('acp:claude-code', 'zh-CN')).toBe('Claude Code');
    expect(formatEngineLabel('acp:codex', 'en')).toBe('Codex');
    expect(formatEngineLabel('acp:gemini', 'zh-CN')).toBe('Gemini');
    expect(formatEngineLabel('acp:dsh', 'en')).toBe('DSH');
    expect(formatEngineLabel('acp:opencode', 'zh-CN')).toBe('OpenCode');
    expect(formatEngineLabel('acp:custom:my-agent', 'en')).toBe('my-agent');
  });

  it('v0.8.0 dispatches cloud.revokeDevice, prunes remote targets, encodes pure-SVG LAN QR codes, and exposes full 8-platform i18n copy', async () => {
    // 1. DaemonGatewayClient dispatches cloud.revokeDevice
    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55310',
      daemonToken: 'r'.repeat(64),
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: unknown;
        };
        rpcCalls.push({ method: req.method, params: req.params });
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              ok: true,
              status: {
                loggedIn: true,
                serverUrl: 'https://fugue-cloud.ravokitor.com',
                deviceId: 'dev-self',
                deviceName: 'Studio Mac',
                hostRelayEnabled: true,
                relayConnected: true,
                e2eeUnlocked: true,
                availableOAuthProviders: ['email', 'github', 'google', 'apple'],
                devices: [],
                syncCursorSeq: 42,
                clockOffsetMs: 12,
                pendingOutboxCount: 0
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });

    const revokedRes = await client.revokeCloudDevice({ targetDeviceId: 'dev-harmony-phone' });
    expect(revokedRes.ok).toBe(true);
    expect(rpcCalls).toEqual([
      { method: 'cloud.revokeDevice', params: { targetDeviceId: 'dev-harmony-phone' } }
    ]);

    // 2. WorkbenchStore.revokeCloudDevice removes revoked device & cleans remoteTargetByKey
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const internalStore = store as unknown as {
      setState: (
        updater: (
          prev: ReturnType<WorkbenchStore['getSnapshot']>
        ) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
    };
    const now = Date.now();
    internalStore.setState((prev) => ({
      ...prev,
      cloudStatus: {
        ...prev.cloudStatus,
        loggedIn: true,
        deviceId: 'dev-self',
        deviceName: 'Work Mac',
        e2eeUnlocked: true,
        syncCursorSeq: 88,
        pendingOutboxCount: 2,
        devices: [
          {
            deviceId: 'dev-self',
            name: 'Work Mac',
            platform: 'macos',
            isHostNode: true,
            online: true,
            lastSeenAt: now,
            activeRunCount: 0,
            engines: []
          },
          {
            deviceId: 'dev-harmony-phone',
            name: 'Mate 70',
            platform: 'harmonyos',
            isHostNode: false,
            online: false,
            lastSeenAt: now - 300_000,
            activeRunCount: 0,
            engines: []
          }
        ]
      }
    }));
    store.setRemoteExecutionTarget('draft:standalone', {
      deviceId: 'dev-harmony-phone',
      deviceName: 'Mate 70',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet-4-5',
      displayName: 'Claude Code'
    });

    const afterRevoke = await store.revokeCloudDevice('dev-harmony-phone');
    expect(afterRevoke.devices.map((d) => d.deviceId)).toEqual(['dev-self']);
    expect(store.getSnapshot().remoteTargetByKey['draft:standalone']).toBeUndefined();
    store.dispose();

    // 3. Zero-dependency ISO/IEC 18004 pure-SVG QR encoder handles fugue://lan?... payloads
    const lanPayload = `fugue://lan?host=203.0.113.10&port=55321&token=${'a'.repeat(64)}&name=Studio%20Mac`;
    const matrix = encodeQrMatrix(lanPayload);
    expect(matrix).not.toBeNull();
    expect(matrix!.size).toBe(17 + matrix!.version * 4);
    // Verify top-left, top-right, bottom-left 7x7 finder center modules & fixed dark module
    const at = (r: number, c: number) => matrix!.modules[r * matrix!.size + c];
    expect(at(0, 0)).toBe(1);
    expect(at(3, 3)).toBe(1);
    expect(at(1, 1)).toBe(0);
    expect(at(3, matrix!.size - 4)).toBe(1);
    expect(at(matrix!.size - 4, 3)).toBe(1);
    expect(at(matrix!.size - 8, 8)).toBe(1);
    // Timing pattern alternates starting dark at (6, 8)
    expect(at(6, 8)).toBe(1);
    expect(at(6, 9)).toBe(0);
    expect(at(8, 6)).toBe(1);
    expect(at(9, 6)).toBe(0);
    expect(buildQrSvgPath(matrix!).length).toBeGreaterThan(200);

    const svgMarkup = renderToStaticMarkup(
      createElement(QrCodeSvg, { value: lanPayload, ariaLabel: 'LAN QR' })
    );
    expect(svgMarkup).toContain('data-testid="lan-pairing-qr-svg"');
    expect(svgMarkup).toContain('fill="#ffffff"');
    expect(svgMarkup).toContain('fill="#111111"');
    // Oversized payloads return null cleanly instead of throwing
    expect(encodeQrMatrix('x'.repeat(600))).toBeNull();

    // 4. EN & zh-CN accountSync i18n covers all 8 platforms & delta sync labels
    const zhSync = getMessages('zh-CN').accountSync;
    const enSync = getMessages('en').accountSync;
    for (const platform of ALL_CLOUD_DEVICE_PLATFORMS) {
      expect(zhSync.platforms[platform]).toBeTruthy();
      expect(enSync.platforms[platform]).toBeTruthy();
    }
    expect(zhSync.deltaLiveCursor(42)).toContain('#42');
    expect(zhSync.deltaOutboxPending(3)).toContain('3');
    expect(enSync.deltaLiveCursor(42)).toContain('#42');
    expect(enSync.deltaOutboxPending(3)).toContain('3');
    expect(zhSync.cloudQrPairingTitle).toBe('扫码关联移动设备');
    expect(enSync.cloudQrPairingTitle).toBeTruthy();

    // 5. cloud.createPairToken client RPC & WorkbenchStore demo fallback + QR encoding
    const pairRpcCalls: string[] = [];
    const pairClient = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55311',
      daemonToken: 'q'.repeat(64),
      fetchImpl: async (_input, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
        pairRpcCalls.push(req.method);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              token: 'pair-tok-1',
              qrPayload:
                'fugue://pair?server=https%3A%2F%2Fcloud.fugue.app&token=pair-tok-1&deviceId=dev-self',
              expiresAt: '2026-12-17T20:00:00.000Z'
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    });
    const pairRes = await pairClient.createCloudPairToken();
    expect(pairRpcCalls).toEqual(['cloud.createPairToken']);
    expect(pairRes.token).toBe('pair-tok-1');
    expect(pairRes.qrPayload).toContain('fugue://pair?');

    const pairStore = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const demoPair = await pairStore.createCloudPairToken();
    expect(demoPair.qrPayload).toContain('fugue://pair?');
    expect(demoPair.token.length).toBeGreaterThan(0);
    expect(encodeQrMatrix(demoPair.qrPayload)).not.toBeNull();
    const cloudQrMarkup = renderToStaticMarkup(
      createElement(QrCodeSvg, {
        value: demoPair.qrPayload,
        sizePx: 124,
        ariaLabel: 'Cloud QR',
        testId: 'cloud-pairing-qr-svg'
      })
    );
    expect(cloudQrMarkup).toContain('data-testid="cloud-pairing-qr-svg"');
    pairStore.dispose();
  });
});
