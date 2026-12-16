import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ContextOverflowError,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ChatFileAttachment,
  type EventEnvelope,
  type InferenceRequest,
  type ModelProfile,
  type ModelProviderAdapter,
  type ProviderStreamChunk,
  type SandboxedTool,
  type SessionGoalAnchor,
  type ThinkingContentBlock,
  type Tier0AnchorStore,
  type ToolExecutionContext,
  type ToolExecutionResult,
  type ToolResultContentBlock,
  type TraceRecorder
} from '@fugue/protocol';
import {
  buildStructuredToolClueStub,
  canonicalizeJson,
  computeToolFingerprint,
  DEFAULT_IMAGE_BLOCK_TOKENS,
  DoomLoopDetector,
  DynamicTokenEstimator,
  NativeRuntimeKernel,
  persistContentAddressedArtifact,
  projectMultimodalMessagesForModel,
  readArtifactById,
  repairOrphanToolCalls,
  SessionProjectionCache,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type AgentRunInput,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions
} from './index.js';

const testModel: ModelProfile = {
  id: 'mock-reasoner-1m',
  displayName: 'Mock Reasoner 1M',
  provider: 'anthropic',
  dialect: 'anthropic-messages',
  maxContextWindow: 1_000_000,
  effectiveContextLimit: 512_000,
  maxOutputTokens: 16_384,
  capabilities: {
    tools: true,
    thinking: true,
    vision: false,
    promptCaching: true
  }
};

class InMemoryTraceRecorder implements TraceRecorder {
  readonly events: EventEnvelope[] = [];
  readonly rawRecords: Record<string, unknown>[] = [];

  async appendEvent(envelope: EventEnvelope): Promise<void> {
    this.events.push(envelope);
  }

  async appendRawRecord(record: Record<string, unknown>): Promise<void> {
    this.rawRecords.push(record);
  }
}

class InMemoryAnchorStore implements Tier0AnchorStore {
  readonly goals = new Map<string, SessionGoalAnchor>();
  readonly stateCards = new Map<string, AnchoredStateCard>();
  projectRules?: string;

  constructor(projectRules?: string) {
    this.projectRules = projectRules;
  }

  async loadGoalAnchor(projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined> {
    return this.goals.get(`${projectId}:${sessionId}`);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    this.goals.set(`${projectId}:${anchor.sessionId}`, anchor);
  }

  async loadProjectRules(_workspaceRoot: string): Promise<string | undefined> {
    return this.projectRules;
  }

  async loadStateCard(projectId: string, sessionId: string): Promise<AnchoredStateCard | undefined> {
    return this.stateCards.get(`${projectId}:${sessionId}`);
  }

  async saveStateCard(projectId: string, sessionId: string, card: AnchoredStateCard): Promise<void> {
    this.stateCards.set(`${projectId}:${sessionId}`, card);
  }
}

type ScriptedTurnHandler = (
  request: InferenceRequest,
  callCount: number
) => AsyncIterable<ProviderStreamChunk>;

class ScriptedMockProvider implements ModelProviderAdapter {
  readonly family: ModelProfile['provider'] = 'anthropic';
  readonly requests: InferenceRequest[] = [];
  private callIndex = 0;

  constructor(private readonly turns: ScriptedTurnHandler[]) {}

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    this.requests.push(request);
    const handler = this.turns[this.callIndex];
    const currentCall = this.callIndex;
    this.callIndex += 1;

    if (!handler) {
      throw new Error(`Unexpected provider call #${currentCall + 1} (no scripted turn left)`);
    }

    for await (const chunk of handler(request, currentCall)) {
      yield chunk;
    }
  }
}

function chunksOf(chunks: readonly ProviderStreamChunk[]): ScriptedTurnHandler {
  return async function* () {
    for (const chunk of chunks) {
      yield chunk;
    }
  };
}

function createRunInput(overrides: Partial<AgentRunInput> = {}): AgentRunInput {
  return {
    projectId: 'proj_core_test',
    agentId: 'agent_kernel_1',
    runId: 'run_test_001',
    workspaceRoot: '/workspace/demo-repo',
    model: testModel,
    userPrompt: 'Inspect the repository and apply the requested change.',
    ...overrides
  };
}

async function collectEvents(
  kernel: NativeRuntimeKernel,
  input: AgentRunInput
): Promise<EventEnvelope[]> {
  const out: EventEnvelope[] = [];
  for await (const env of kernel.runTurnLoop(input)) {
    out.push(env);
  }
  return out;
}

function createKernelFixture(params: {
  turns: ScriptedTurnHandler[];
  tools?: SandboxedTool[];
  options?: RuntimeKernelOptions;
  projectRules?: string;
}): {
  kernel: NativeRuntimeKernel;
  provider: ScriptedMockProvider;
  trace: InMemoryTraceRecorder;
  anchors: InMemoryAnchorStore;
} {
  const provider = new ScriptedMockProvider(params.turns);
  const trace = new InMemoryTraceRecorder();
  const anchors = new InMemoryAnchorStore(params.projectRules);
  const deps: RuntimeKernelDependencies = {
    provider,
    tools: params.tools ?? [],
    trace,
    anchors
  };
  const kernel = new NativeRuntimeKernel(deps, params.options);
  return { kernel, provider, trace, anchors };
}

function getToolResultBlocks(message: CanonicalMessage | undefined): ToolResultContentBlock[] {
  if (!message) {
    return [];
  }
  return message.blocks.filter(
    (block): block is ToolResultContentBlock => block.type === 'tool_result'
  );
}

describe('DynamicTokenEstimator', () => {
  it('starts with alpha = 1.05 and differentiates ASCII prose, code symbols, and CJK text', () => {
    const estimator = new DynamicTokenEstimator();
    expect(estimator.alpha).toBe(1.05);
    expect(estimator.estimateRaw('')).toBe(0);

    const proseRaw = estimator.estimateRaw('hello world from fugue runtime');
    const codeRaw = estimator.estimateRaw('const x = { a: [1, 2], b: () => ({}) };');
    const cjkRaw = estimator.estimateRaw('透明无黑盒多智能体协作运行时内核架构');

    expect(proseRaw).toBeGreaterThan(0);
    expect(codeRaw).toBeGreaterThan(proseRaw);
    expect(cjkRaw).toBeGreaterThan(10);
  });

  it('applies exact EMA formula alpha = 0.7 * (actual / raw) + 0.3 * prevAlpha and converges within 3%', () => {
    const estimator = new DynamicTokenEstimator();
    const raw = 1_000;
    const trueRatio = 1.32;
    const actual = Math.round(raw * trueRatio);

    const alpha1 = estimator.calibrate(raw, actual);
    expect(alpha1).toBeCloseTo(0.7 * (actual / raw) + 0.3 * 1.05, 8);

    // Over subsequent turns with consistent tokenizer ratio, estimate converges tightly (< 3% error)
    for (let i = 0; i < 4; i += 1) {
      estimator.calibrate(raw, actual);
    }
    const calibrated = Math.ceil(raw * estimator.alpha);
    const relativeError = Math.abs(calibrated - actual) / actual;
    expect(relativeError).toBeLessThan(0.03);
  });

  it('ignores non-positive/non-finite calibration inputs without corrupting alpha', () => {
    const estimator = new DynamicTokenEstimator();
    const before = estimator.alpha;
    expect(estimator.calibrate(0, 500)).toBe(before);
    expect(estimator.calibrate(500, 0)).toBe(before);
    expect(estimator.calibrate(-10, 500)).toBe(before);
    expect(estimator.calibrate(Number.NaN, 500)).toBe(before);
  });

  it('estimates full messages including systemPrompt, tools, and mixed content blocks', () => {
    const estimator = new DynamicTokenEstimator();
    const messages: CanonicalMessage[] = [
      {
        id: 'm1',
        role: 'user',
        turnIndex: 0,
        blocks: [{ type: 'text', text: 'Please inspect src/index.ts' }],
        createdAt: 1
      },
      {
        id: 'm2',
        role: 'assistant',
        turnIndex: 1,
        blocks: [
          { type: 'thinking', thinking: 'Checking file first' },
          { type: 'tool_call', callId: 'c1', toolName: 'read_file', args: { path: 'src/index.ts' } }
        ],
        createdAt: 2
      },
      {
        id: 'm3',
        role: 'tool',
        turnIndex: 1,
        blocks: [
          {
            type: 'tool_result',
            callId: 'c1',
            toolName: 'read_file',
            content: 'export const ready = true;',
            isError: false
          }
        ],
        createdAt: 3
      }
    ];
    const tools = [
      {
        name: 'read_file',
        description: 'Reads a workspace file safely.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        defaultPermission: 'auto_allow' as const,
        readOnly: true
      }
    ];

    const rawOnlyMessages = estimator.estimateMessagesRaw(messages);
    const rawWithPromptAndTools = estimator.estimateMessagesRaw(
      messages,
      'You are Fugue.',
      tools
    );
    expect(rawWithPromptAndTools).toBeGreaterThan(rawOnlyMessages);

    const calibratedBefore = estimator.estimateMessages(messages, 'You are Fugue.', tools);
    expect(calibratedBefore).toBe(Math.ceil(rawWithPromptAndTools * 1.05));

    estimator.calibrate(100, 200);
    const calibratedAfter = estimator.estimateMessages(messages, 'You are Fugue.', tools);
    expect(calibratedAfter).toBeGreaterThan(calibratedBefore);
  });
});

describe('DoomLoopDetector', () => {
  it('produces identical SHA-256 fingerprints regardless of nested object key order', () => {
    const argsA = { b: 2, a: { z: true, y: [1, { k2: 'v2', k1: 'v1' }] } };
    const argsB = { a: { y: [1, { k1: 'v1', k2: 'v2' }], z: true }, b: 2 };

    expect(canonicalizeJson(argsA)).toBe(canonicalizeJson(argsB));
    expect(computeToolFingerprint('edit_file', argsA)).toBe(
      computeToolFingerprint('edit_file', argsB)
    );
    expect(computeToolFingerprint('edit_file', argsA)).not.toBe(
      computeToolFingerprint('read_file', argsA)
    );
  });

  it('returns ok on 1st/2nd failure, inject_reminder on 3rd, and pause on 4th', () => {
    const detector = new DoomLoopDetector();
    const args1 = { path: 'src/app.ts', line: 10 };
    const argsReordered = { line: 10, path: 'src/app.ts' };

    expect(detector.observe('edit_file', args1, true)).toBe('ok');
    expect(detector.observe('edit_file', argsReordered, true)).toBe('ok');
    expect(detector.observe('edit_file', args1, true)).toBe('inject_reminder');
    expect(detector.observe('edit_file', argsReordered, true)).toBe('pause');
    expect(detector.observe('edit_file', args1, true)).toBe('pause');
  });

  it('resets consecutive failure chain on success and enforces sliding window K = 8', () => {
    const detector = new DoomLoopDetector();
    const target = { cmd: 'pnpm test' };

    expect(detector.observe('run_shell', target, true)).toBe('ok');
    expect(detector.observe('run_shell', target, true)).toBe('ok');
    // Success breaks the failure streak
    expect(detector.observe('run_shell', target, false)).toBe('ok');
    expect(detector.observe('run_shell', target, true)).toBe('ok');

    // Push old failure out of sliding window K = 8 with unrelated calls
    detector.reset();
    expect(detector.observe('run_shell', target, true)).toBe('ok');
    expect(detector.observe('run_shell', target, true)).toBe('ok');
    for (let i = 0; i < 7; i += 1) {
      expect(detector.observe('read_file', { path: `file_${i}.ts` }, false)).toBe('ok');
    }
    expect(detector.getWindowSnapshot().length).toBe(8);
    // Earlier failures were evicted from K = 8 window, so this is count 1 -> ok
    expect(detector.observe('run_shell', target, true)).toBe('ok');
  });
});

describe('NativeRuntimeKernel', () => {
  it('completes a multi-step tool-calling loop with monotonic seq, trace persistence, and lossless thinking metadata', async () => {
    const observedCtx: ToolExecutionContext[] = [];
    const readTool: SandboxedTool = {
      definition: {
        name: 'read_file',
        description: 'Reads a file.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(args, ctx): Promise<ToolExecutionResult> {
        observedCtx.push(ctx);
        return {
          ok: true,
          output: `contents of ${String(args['path'] ?? '')}: export const version = 2;`
        };
      }
    };

    const { kernel, provider, trace, anchors } = createKernelFixture({
      projectRules: 'Keep workspace clean.',
      tools: [readTool],
      options: {
        resolveArtifactDir: (run) => path.join(run.workspaceRoot, '.custom-artifacts', run.runId),
        resolveSnapshotDir: (run) => path.join(run.workspaceRoot, '.custom-snapshots', run.runId)
      },
      turns: [
        chunksOf([
          {
            type: 'request_snapshot',
            url: 'https://api.example.test/v1/messages',
            headers: { 'x-api-key': '***' },
            body: { model: testModel.id }
          },
          { type: 'thinking_delta', delta: 'Let me inspect ' },
          {
            type: 'thinking_delta',
            delta: 'src/version.ts first.',
            providerOpaqueMeta: {
              signature: 'anth_sig_999',
              thoughtSignature: 'gem_ts_777'
            }
          },
          { type: 'text_delta', delta: 'Reading version file.' },
          { type: 'tool_call_start', index: 0, callId: 'call_read_1', toolName: 'read_file' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{"pa' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: 'th":"src/version.ts"}' },
          { type: 'tool_call_end', index: 0 },
          {
            type: 'usage',
            usage: {
              inputTokens: 400,
              cacheReadTokens: 100,
              cacheWriteTokens: 50,
              outputTokens: 60,
              reasoningTokens: 20
            }
          },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        chunksOf([
          { type: 'text_delta', delta: 'The current version is 2.' },
          {
            type: 'usage',
            usage: {
              inputTokens: 520,
              cacheReadTokens: 350,
              cacheWriteTokens: 0,
              outputTokens: 30
            }
          },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const events = await collectEvents(kernel, createRunInput());

    // Monotonic seq starting at 1 and persisted 1:1 into trace
    expect(events.length).toBe(trace.events.length);
    for (let i = 0; i < events.length; i += 1) {
      expect(events[i]?.seq).toBe(i + 1);
    }
    expect(trace.rawRecords.length).toBe(1);

    // Custom artifactDir & snapshotDir derivation verified
    expect(observedCtx[0]?.artifactDir).toBe('/workspace/demo-repo/.custom-artifacts/run_test_001');
    expect(observedCtx[0]?.snapshotDir).toBe('/workspace/demo-repo/.custom-snapshots/run_test_001');

    // Tier-0 goal anchor saved
    expect(anchors.goals.get('proj_core_test:run_test_001')?.initialObjectiveVerbatim).toContain(
      'Inspect the repository'
    );

    // ThinkingContentBlock.providerOpaqueMeta preserved losslessly in Turn 2 request history
    const turn2Req = provider.requests[1];
    expect(turn2Req).toBeDefined();
    if (!turn2Req) {
      throw new Error('Expected Turn 2 request');
    }
    const assistantMsg = turn2Req.messages.find((m) => m.role === 'assistant');
    expect(assistantMsg).toBeDefined();
    const thinkingBlock = assistantMsg?.blocks.find(
      (b): b is ThinkingContentBlock => b.type === 'thinking'
    );
    expect(thinkingBlock).toEqual({
      type: 'thinking',
      thinking: 'Let me inspect src/version.ts first.',
      originProvider: 'anthropic',
      originModelId: 'mock-reasoner-1m',
      providerOpaqueMeta: {
        signature: 'anth_sig_999',
        thoughtSignature: 'gem_ts_777'
      }
    });

    // Cumulative token usage & calibration updated between Turn 1 and Turn 2
    const llmRequests = events.filter((e) => e.payload.type === 'turn.llm_request');
    expect(llmRequests.length).toBe(2);
    const req1 = llmRequests[0]?.payload;
    const req2 = llmRequests[1]?.payload;
    if (req1?.type === 'turn.llm_request' && req2?.type === 'turn.llm_request') {
      expect(req1.calibrationFactor).toBe(1.05);
      expect(req2.calibrationFactor).not.toBe(1.05);
    }

    const terminal = events[events.length - 1]?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
      expect(terminal.totalUsage.inputTokens).toBe(920);
      expect(terminal.totalUsage.cacheReadTokens).toBe(450);
      expect(terminal.totalUsage.outputTokens).toBe(90);
      expect(terminal.totalUsage.reasoningTokens).toBe(20);
    }
  });

  it('executes multiple readOnly tools concurrently via Promise.all', async () => {
    let activeCount = 0;
    let maxConcurrency = 0;
    let arrived = 0;
    let releaseBarrier: (() => void) | undefined;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const makeReadTool = (name: string): SandboxedTool => ({
      definition: {
        name,
        description: `Read-only tool ${name}`,
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        activeCount += 1;
        maxConcurrency = Math.max(maxConcurrency, activeCount);
        arrived += 1;
        if (arrived === 3) {
          releaseBarrier?.();
        }
        // Only resolves if all 3 tools are executing concurrently!
        await barrier;
        activeCount -= 1;
        return { ok: true, output: `ok:${name}` };
      }
    });

    const { kernel, provider } = createKernelFixture({
      tools: [makeReadTool('read_a'), makeReadTool('read_b'), makeReadTool('read_c')],
      turns: [
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'c1', toolName: 'read_a' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
          { type: 'tool_call_start', index: 1, callId: 'c2', toolName: 'read_b' },
          { type: 'tool_call_args_delta', index: 1, argsDelta: '{}' },
          { type: 'tool_call_start', index: 2, callId: 'c3', toolName: 'read_c' },
          { type: 'tool_call_args_delta', index: 2, argsDelta: '{}' },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        chunksOf([
          { type: 'text_delta', delta: 'All 3 reads completed.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const events = await collectEvents(kernel, createRunInput());
    expect(maxConcurrency).toBe(3);

    // Results preserve model-declared call order
    const turn2 = provider.requests[1];
    const toolMsg = turn2?.messages.find((m) => m.role === 'tool');
    const results = getToolResultBlocks(toolMsg);
    expect(results.map((r) => r.callId)).toEqual(['c1', 'c2', 'c3']);
    expect(events[events.length - 1]?.payload.type).toBe('run.finished');
  });

  it('executes mixed read/write batches strictly serially in declared order', async () => {
    const executionLog: string[] = [];

    const makeDelayedTool = (name: string, readOnly: boolean, delayMs: number): SandboxedTool => ({
      definition: {
        name,
        description: `Tool ${name}`,
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly
      },
      async execute(): Promise<ToolExecutionResult> {
        executionLog.push(`${name}:start`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        executionLog.push(`${name}:end`);
        return { ok: true, output: `done:${name}` };
      }
    });

    const { kernel } = createKernelFixture({
      tools: [
        makeDelayedTool('read_first', true, 25),
        makeDelayedTool('write_second', false, 15),
        makeDelayedTool('read_third', true, 5)
      ],
      turns: [
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 's1', toolName: 'read_first' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
          { type: 'tool_call_start', index: 1, callId: 's2', toolName: 'write_second' },
          { type: 'tool_call_args_delta', index: 1, argsDelta: '{}' },
          { type: 'tool_call_start', index: 2, callId: 's3', toolName: 'read_third' },
          { type: 'tool_call_args_delta', index: 2, argsDelta: '{}' },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        chunksOf([
          { type: 'text_delta', delta: 'Serial batch done.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    await collectEvents(kernel, createRunInput());
    expect(executionLog).toEqual([
      'read_first:start',
      'read_first:end',
      'write_second:start',
      'write_second:end',
      'read_third:start',
      'read_third:end'
    ]);
  });

  it('self-heals malformed streaming tool-call JSON via TOOL_ARG_SCHEMA_ERROR without crashing', async () => {
    const executedArgs: Record<string, unknown>[] = [];
    const editTool: SandboxedTool = {
      definition: {
        name: 'edit_file',
        description: 'Edits a file.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute(args): Promise<ToolExecutionResult> {
        executedArgs.push(args);
        return { ok: true, output: 'Edited successfully.' };
      }
    };

    const { kernel, provider } = createKernelFixture({
      tools: [editTool],
      turns: [
        // Turn 1: malformed unescaped JSON fragment
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'bad_json_1', toolName: 'edit_file' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{"path": "src/a.ts", "text": "broken' },
          { type: 'tool_call_end', index: 0 },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        // Turn 2: model repairs JSON and retries
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'good_json_2', toolName: 'edit_file' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{"path": "src/a.ts", "text": "fixed"}' },
          { type: 'tool_call_end', index: 0 },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        // Turn 3: final answer
        chunksOf([
          { type: 'text_delta', delta: 'Fixed and applied.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const events = await collectEvents(kernel, createRunInput());

    // Tool was NOT executed on malformed call, only on repaired call
    expect(executedArgs).toEqual([{ path: 'src/a.ts', text: 'fixed' }]);

    // Turn 2 received isError=true TOOL_ARG_SCHEMA_ERROR tool_result
    const turn2ToolMsg = provider.requests[1]?.messages.find((m) => m.role === 'tool');
    const results = getToolResultBlocks(turn2ToolMsg);
    expect(results.length).toBe(1);
    expect(results[0]?.isError).toBe(true);
    expect(results[0]?.content).toContain('TOOL_ARG_SCHEMA_ERROR');

    const finalEvent = events[events.length - 1]?.payload;
    expect(finalEvent?.type).toBe('run.finished');
    if (finalEvent?.type === 'run.finished') {
      expect(finalEvent.status).toBe('completed');
    }
  });

  it('enforces ask_user approval gate for both rejection with user feedback and approval', async () => {
    const executedCommands: string[] = [];
    const approvalLog: Array<{ callId: string; toolName: string; args: Record<string, unknown> }> = [];

    const shellTool: SandboxedTool = {
      definition: {
        name: 'run_shell',
        description: 'Runs shell command.',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
        defaultPermission: 'ask_user',
        readOnly: false
      },
      async execute(args): Promise<ToolExecutionResult> {
        const cmd = String(args['command'] ?? '');
        executedCommands.push(cmd);
        return { ok: true, output: `ran:${cmd}` };
      }
    };

    const { kernel, provider } = createKernelFixture({
      tools: [shellTool],
      options: {
        approvalHandler: async (req) => {
          approvalLog.push({ callId: req.callId, toolName: req.toolName, args: req.args });
          if (req.callId === 'call_rm') {
            return { approved: false, feedback: 'Do not delete files; run git status instead.' };
          }
          return { approved: true };
        }
      },
      turns: [
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'call_rm', toolName: 'run_shell' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{"command":"rm -rf dist"}' },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'call_status', toolName: 'run_shell' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{"command":"git status"}' },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        chunksOf([
          { type: 'text_delta', delta: 'Ran git status safely.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const events = await collectEvents(kernel, createRunInput());

    // Approval required emitted twice
    const approvalEvents = events.filter((e) => e.payload.type === 'tool.approval_required');
    expect(approvalEvents.length).toBe(2);
    expect(approvalLog.map((a) => a.callId)).toEqual(['call_rm', 'call_status']);

    // Denied command never executed; approved command executed
    expect(executedCommands).toEqual(['git status']);

    // Rejection feedback flowed back into Turn 2 tool_result
    const turn2ToolMsg = provider.requests[1]?.messages.find((m) => m.role === 'tool');
    const results = getToolResultBlocks(turn2ToolMsg);
    expect(results[0]?.isError).toBe(true);
    expect(results[0]?.content).toContain('Do not delete files; run git status instead.');

    const terminal = events[events.length - 1]?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
    }
  });

  it('injects corrective reminder on 3rd identical failure and emits run.paused (doom_loop) on 4th', async () => {
    const failingTool: SandboxedTool = {
      definition: {
        name: 'edit_file',
        description: 'Failing edit tool for doom-loop test.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: false, output: 'TARGET_NOT_FOUND: target snippet does not match file' };
      }
    };

    const makeFailingTurn = (callId: string, argsJson: string): ScriptedTurnHandler =>
      chunksOf([
        { type: 'tool_call_start', index: 0, callId, toolName: 'edit_file' },
        { type: 'tool_call_args_delta', index: 0, argsDelta: argsJson },
        { type: 'done', stopReason: 'tool_calls' }
      ]);

    const { kernel, provider } = createKernelFixture({
      tools: [failingTool],
      turns: [
        makeFailingTurn('fail_1', '{"path":"src/x.ts","target":"foo"}'),
        // Reordered keys produce same canonical SHA-256 fingerprint
        makeFailingTurn('fail_2', '{"target":"foo","path":"src/x.ts"}'),
        makeFailingTurn('fail_3', '{"path":"src/x.ts","target":"foo"}'),
        makeFailingTurn('fail_4', '{"target":"foo","path":"src/x.ts"}'),
        // Turn 5 MUST NEVER be called because Turn 4 pauses the run
        chunksOf([{ type: 'text_delta', delta: 'Should not reach turn 5' }, { type: 'done', stopReason: 'end_turn' }])
      ]
    });

    const events = await collectEvents(kernel, createRunInput());

    // Exactly 4 provider calls were made (paused before Turn 5)
    expect(provider.requests.length).toBe(4);

    // Turn 4 request contains the 3rd-failure corrective system reminder injected into tool_result
    const turn4Req = provider.requests[3];
    const toolMsgs = turn4Req?.messages.filter((m) => m.role === 'tool') ?? [];
    const thirdToolMsg = toolMsgs[2];
    const thirdResults = getToolResultBlocks(thirdToolMsg);
    expect(thirdResults[0]?.content).toContain('DOOM LOOP WARNING');

    // Terminal event is run.paused with reason 'doom_loop'
    const lastEvent = events[events.length - 1]?.payload;
    expect(lastEvent?.type).toBe('run.paused');
    if (lastEvent?.type === 'run.paused') {
      expect(lastEvent.reason).toBe('doom_loop');
      expect(lastEvent.detail).toContain('edit_file');
    }
  });

  it('reactively heals ContextOverflowError via Tier-3 emergency contraction and completes seamlessly', async () => {
    const bigReadTool: SandboxedTool = {
      definition: {
        name: 'read_file',
        description: 'Returns large content.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: 'X'.repeat(5_000) };
      }
    };

    const { kernel } = createKernelFixture({
      tools: [bigReadTool],
      turns: [
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'big_1', toolName: 'read_file' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        // Turn 2 first attempt throws ContextOverflowError
        async function* () {
          throw new ContextOverflowError('context_length_exceeded', 413, '{"error":"too large"}');
        },
        // Turn 2 retried after Tier-3 healing succeeds
        chunksOf([
          { type: 'text_delta', delta: 'Recovered after overflow healing.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const events = await collectEvents(kernel, createRunInput());
    const healedEvents = events.filter((e) => e.payload.type === 'context.healed');
    expect(healedEvents.length).toBe(1);

    const terminal = events[events.length - 1]?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
    }
  });

  it('preserves trailing empty-delta providerOpaqueMeta, enforces deny policy, and archives cold Tier-1 outputs', async () => {
    let deniedExecuted = false;
    const denyTool: SandboxedTool = {
      definition: {
        name: 'dangerous_tool',
        description: 'Denied by policy.',
        inputSchema: { type: 'object' },
        defaultPermission: 'deny',
        readOnly: false
      },
      async execute(): Promise<ToolExecutionResult> {
        deniedExecuted = true;
        return { ok: true, output: 'should never run' };
      }
    };

    const verboseReadTool: SandboxedTool = {
      definition: {
        name: 'verbose_read',
        description: 'Returns large cold-archivable text.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(): Promise<ToolExecutionResult> {
        return { ok: true, output: `HEAD_MARKER ${'A'.repeat(4_000)} TAIL_MARKER` };
      }
    };

    const tempArtifactDir = mkdtempSync(path.join(tmpdir(), 'fugue-core-tier1-'));
    try {
      const { kernel, provider } = createKernelFixture({
        tools: [denyTool, verboseReadTool],
        options: {
          artifactDir: tempArtifactDir,
          tier1HotTurns: 1,
          tier1ArchiveCharThreshold: 1_000
        },
        turns: [
          // Turn 1: thinking delta with separate trailing metadata-only chunk + large read
          chunksOf([
            { type: 'thinking_delta', delta: 'Checking opaque signature.' },
            {
              type: 'thinking_delta',
              delta: '',
              providerOpaqueMeta: {
                signature: 'trailing_sig_42',
                redactedPayload: 'opaque_blob_abc'
              }
            },
            { type: 'tool_call_start', index: 0, callId: 'c_verbose', toolName: 'verbose_read' },
            { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
            { type: 'done', stopReason: 'tool_calls' }
          ]),
          // Turn 2: call denied tool (and triggers Tier-1 archival of Turn 1 cold output!)
          chunksOf([
            { type: 'tool_call_start', index: 0, callId: 'c_deny', toolName: 'dangerous_tool' },
            { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
            { type: 'done', stopReason: 'tool_calls' }
          ]),
          // Turn 3: complete
          chunksOf([
            { type: 'text_delta', delta: 'Handled policy denial cleanly.' },
            { type: 'done', stopReason: 'end_turn' }
          ])
        ]
      });

      const events = await collectEvents(kernel, createRunInput());

      expect(deniedExecuted).toBe(false);

      // Tier-1 archive fired for Turn 1's large output when entering Turn 2 (hotTurns = 1)
      const archivedEvents = events.filter((e) => e.payload.type === 'context.archived');
      expect(archivedEvents.length).toBe(1);
      const archivedPayload = archivedEvents[0]?.payload;
      if (archivedPayload?.type === 'context.archived') {
        expect(archivedPayload.archivedCallIds).toEqual(['c_verbose']);
        expect(archivedPayload.reclaimedChars).toBeGreaterThan(2_000);
      }

      // Turn 2 request still has Turn 1 thinking block with trailing signature + redactedPayload
      const turn2Req = provider.requests[1];
      const turn1Assistant = turn2Req?.messages.find(
        (m) => m.role === 'assistant' && m.turnIndex === 1
      );
      const thinking = turn1Assistant?.blocks.find(
        (b): b is ThinkingContentBlock => b.type === 'thinking'
      );
      expect(thinking?.providerOpaqueMeta).toEqual({
        signature: 'trailing_sig_42',
        redactedPayload: 'opaque_blob_abc'
      });

      // Turn 3 request received PERMISSION_DENIED tool_result
      const turn3Req = provider.requests[2];
      const turn2ToolMsg = turn3Req?.messages.find((m) => m.role === 'tool' && m.turnIndex === 2);
      const results = getToolResultBlocks(turn2ToolMsg);
      expect(results[0]?.isError).toBe(true);
      expect(results[0]?.content).toContain('PERMISSION_DENIED');
    } finally {
      rmSync(tempArtifactDir, { recursive: true, force: true });
    }
  });

  it('streams interaction.choice_requested live without deadlock and emits ui.open_url inline', async () => {
    let resolveChoice!: (answer: { selectedOptionIds: string[]; customText?: string }) => void;
    const choiceTool: SandboxedTool = {
      definition: {
        name: 'ask_user_choice',
        description: 'Prompts user to pick an option.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(_args, ctx): Promise<ToolExecutionResult> {
        const answer = await ctx.askUserChoice!({
          question: 'Pick a target framework',
          options: [
            { id: 'react', label: 'React' },
            { id: 'vue', label: 'Vue' }
          ],
          allowCustomInput: true
        });
        return {
          ok: true,
          output: JSON.stringify(answer)
        };
      }
    };

    const openUrlTool: SandboxedTool = {
      definition: {
        name: 'open_url',
        description: 'Opens a URL in preview panel.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(_args, ctx): Promise<ToolExecutionResult> {
        await ctx.emitUiAction?.({
          url: 'https://example.com/docs',
          target: 'preview_panel',
          title: 'Docs'
        });
        return { ok: true, output: 'opened' };
      }
    };

    const { kernel, provider } = createKernelFixture({
      tools: [choiceTool, openUrlTool],
      options: {
        userChoiceHandler: () =>
          new Promise((resolve) => {
            resolveChoice = resolve;
          })
      },
      turns: [
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'c_choice', toolName: 'ask_user_choice' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
          { type: 'tool_call_start', index: 1, callId: 'c_open', toolName: 'open_url' },
          { type: 'tool_call_args_delta', index: 1, argsDelta: '{}' },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        chunksOf([
          { type: 'text_delta', delta: 'Selected React and opened docs.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const events: EventEnvelope[] = [];
    for await (const env of kernel.runTurnLoop(createRunInput())) {
      events.push(env);
      if (env.payload.type === 'interaction.choice_requested') {
        expect(env.payload.callId).toBe('c_choice');
        expect(env.payload.question).toBe('Pick a target framework');
        // Resolving inside the stream loop proves no generator deadlock exists!
        resolveChoice({ selectedOptionIds: ['react'] });
      }
    }

    const types = events.map((e) => e.payload.type);
    const reqIdx = types.indexOf('interaction.choice_requested');
    const resIdx = types.indexOf('interaction.choice_resolved');
    const openIdx = types.indexOf('ui.open_url');
    expect(reqIdx).toBeGreaterThan(-1);
    expect(resIdx).toBeGreaterThan(reqIdx);
    expect(openIdx).toBeGreaterThan(resIdx);

    const openEvent = events[openIdx]?.payload;
    if (openEvent?.type === 'ui.open_url') {
      expect(openEvent.url).toBe('https://example.com/docs');
      expect(openEvent.target).toBe('preview_panel');
    }

    const turn2ToolMsg = provider.requests[1]?.messages.find((m) => m.role === 'tool');
    const toolResults = getToolResultBlocks(turn2ToolMsg);
    expect(toolResults[0]?.content).toContain('"react"');
  });

  it('refuses unreadable artifact stubs when disk write or budget verification fails (P1-19)', async () => {
    const tempBase = mkdtempSync(path.join(tmpdir(), 'fugue-core-p119-'));
    try {
      // 1. Oversize payload exceeding maxBytes is rejected before writing
      const oversizeRes = persistContentAddressedArtifact({
        artifactDir: tempBase,
        content: 'X'.repeat(5_000),
        maxBytes: 2_048
      });
      expect(oversizeRes.persisted).toBe(false);
      expect(oversizeRes.reason).toContain('payload_exceeds_budget');

      // 2. Unwritable artifactDir (a regular file blocks mkdirSync) reports persisted: false
      const blockerFile = path.join(tempBase, 'not-a-directory');
      writeFileSync(blockerFile, 'occupied', 'utf8');
      const blockedDir = path.join(blockerFile, 'nested');
      const blockedClue = buildStructuredToolClueStub({
        block: {
          type: 'tool_result',
          callId: 'c_blocked',
          toolName: 'read_file',
          content: `INLINE_PAYLOAD_${'Z'.repeat(3_500)}`,
          isError: false
        },
        artifactDir: blockedDir
      });
      expect(blockedClue.persisted).toBe(false);
      expect(blockedClue.warning).toContain('skipped');

      // 3. Kernel keeps inline canonical output intact when cold archival cannot persist & verify
      const verboseTool: SandboxedTool = {
        definition: {
          name: 'big_reader',
          description: 'Produces large output.',
          inputSchema: { type: 'object' },
          defaultPermission: 'auto_allow',
          readOnly: true
        },
        async execute(): Promise<ToolExecutionResult> {
          return { ok: true, output: `KEEP_INLINE_MARKER_${'Q'.repeat(2_500)}` };
        }
      };

      const { kernel, provider, trace } = createKernelFixture({
        tools: [verboseTool],
        options: {
          artifactDir: blockedDir,
          tier1HotTurns: 1,
          tier1ArchiveCharThreshold: 1_000
        },
        turns: [
          chunksOf([
            { type: 'tool_call_start', index: 0, callId: 'c_keep', toolName: 'big_reader' },
            { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
            { type: 'done', stopReason: 'tool_calls' }
          ]),
          chunksOf([
            { type: 'tool_call_start', index: 0, callId: 'c_keep_2', toolName: 'big_reader' },
            { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
            { type: 'done', stopReason: 'tool_calls' }
          ]),
          chunksOf([
            { type: 'text_delta', delta: 'Done.' },
            { type: 'done', stopReason: 'end_turn' }
          ])
        ]
      });

      const events = await collectEvents(kernel, createRunInput());
      expect(events.filter((e) => e.payload.type === 'context.archived')).toHaveLength(0);
      expect(trace.rawRecords.some((r) => r.type === 'artifact_archive_warning')).toBe(true);

      // Turn 3 still receives verbatim inline text rather than an unreadable [Tool Clue] stub
      const turn3ToolMsg = provider.requests[2]?.messages.find(
        (m) => m.role === 'tool' && m.turnIndex === 1
      );
      const turn3Results = getToolResultBlocks(turn3ToolMsg);
      expect(turn3Results[0]?.content).toContain('KEEP_INLINE_MARKER_');
      expect(turn3Results[0]?.content).not.toContain('[Tool Clue |');

      // 4. Writable directory passes write + readback verification
      const validDir = path.join(tempBase, 'valid-artifacts');
      const okRes = persistContentAddressedArtifact({
        artifactDir: validDir,
        content: 'VERIFIED_ARTIFACT_CONTENT'
      });
      expect(okRes.persisted).toBe(true);
      expect(readArtifactById([validDir], okRes.artifactId)?.content).toBe('VERIFIED_ARTIFACT_CONTENT');
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it('estimates image blocks cleanly and preserves or stubs multimodal blocks per model capability (UX-03)', async () => {
    const estimator = new DynamicTokenEstimator({ initialAlpha: 1.0 });
    const hugeBase64 = 'A'.repeat(200_000);
    const imgMsg: CanonicalMessage = {
      id: 'u_img_1',
      role: 'user',
      turnIndex: 1,
      blocks: [
        { type: 'text', text: 'Inspect this screenshot.' },
        {
          type: 'image',
          mimeType: 'image/png',
          dataBase64: hugeBase64,
          fileName: 'ui.png',
          width: 1280,
          height: 720
        }
      ],
      createdAt: 1
    };

    const rawTokens = estimator.estimateMessagesRaw([imgMsg]);
    expect(rawTokens).toBeGreaterThanOrEqual(DEFAULT_IMAGE_BLOCK_TOKENS);
    // Must NEVER count 200KB base64 bytes as ~50K text tokens!
    expect(rawTokens).toBeLessThan(DEFAULT_IMAGE_BLOCK_TOKENS + 50);

    const visionModel: ModelProfile = {
      ...testModel,
      id: 'vision-pro',
      capabilities: { ...testModel.capabilities, vision: true }
    };

    // Vision model keeps image block losslessly through NativeRuntimeKernel
    const { kernel, provider } = createKernelFixture({
      turns: [
        chunksOf([
          { type: 'text_delta', delta: 'I see the screenshot.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });
    const events = await collectEvents(
      kernel,
      createRunInput({
        model: visionModel,
        userPrompt: 'What is in ui.png?',
        attachments: [
          {
            mimeType: 'image/png',
            dataBase64: 'iVBORw0KGgo=',
            fileName: 'ui.png',
            width: 320,
            height: 200
          }
        ]
      })
    );
    const userEvt = events.find((e) => e.payload.type === 'message.user');
    expect(userEvt?.payload.type === 'message.user' && userEvt.payload.attachments?.length).toBe(1);
    const sentUserMsg = provider.requests[0]?.messages.find((m) => m.role === 'user');
    expect(sentUserMsg?.blocks.some((b) => b.type === 'image' && b.dataBase64 === 'iVBORw0KGgo=')).toBe(
      true
    );

    // Non-vision model stubs image cleanly without mutating original canonical message
    const nonVisionProjected = projectMultimodalMessagesForModel({
      messages: [imgMsg],
      model: testModel,
      tokenEstimator: estimator
    });
    expect(nonVisionProjected.stubbedImageCount).toBe(1);
    expect(nonVisionProjected.messages[0]?.blocks.some((b) => b.type === 'image')).toBe(false);
    expect(
      nonVisionProjected.messages[0]?.blocks.some(
        (b) => b.type === 'text' && b.text.includes('does not support vision')
      )
    ).toBe(true);
    // Original canonical ledger remains untouched
    expect(imgMsg.blocks[1]?.type).toBe('image');

    // Tight vision window stubs older turn image while preserving the latest turn image
    const tightVisionModel: ModelProfile = {
      ...visionModel,
      maxContextWindow: 2_500,
      effectiveContextLimit: 2_200,
      maxOutputTokens: 1_024
    };
    const imgMsg2: CanonicalMessage = {
      id: 'u_img_2',
      role: 'user',
      turnIndex: 2,
      blocks: [
        { type: 'text', text: 'Latest screenshot' },
        { type: 'image', mimeType: 'image/jpeg', dataBase64: 'LATEST_IMG', fileName: 'latest.jpg' }
      ],
      createdAt: 2
    };
    const tightProjected = projectMultimodalMessagesForModel({
      messages: [imgMsg, imgMsg2],
      model: tightVisionModel,
      tokenEstimator: estimator
    });
    expect(tightProjected.stubbedImageCount).toBe(1);
    expect(tightProjected.messages[0]?.blocks.some((b) => b.type === 'image')).toBe(false);
    expect(
      tightProjected.messages[1]?.blocks.some(
        (b) => b.type === 'image' && b.dataBase64 === 'LATEST_IMG'
      )
    ).toBe(true);
  });

  it('never executes partial tool calls on abnormal stream termination and preserves partial text (P1-14)', async () => {
    let toolExecuted = false;
    const writeTool: SandboxedTool = {
      definition: {
        name: 'write_file',
        description: 'Writes a file.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute(): Promise<ToolExecutionResult> {
        toolExecuted = true;
        return { ok: true, output: 'written' };
      }
    };

    const persistedSnapshots: CanonicalMessage[][] = [];
    const { kernel } = createKernelFixture({
      tools: [writeTool],
      turns: [
        chunksOf([
          { type: 'text_delta', delta: 'Partial explanation before disconnect.' },
          { type: 'tool_call_start', index: 0, callId: 'c_partial', toolName: 'write_file' },
          { type: 'tool_call_args_delta', index: 0, argsDelta: '{"path":"a.ts"' },
          {
            type: 'done',
            stopReason: 'interrupted',
            error: 'Upstream SSE stream ended unexpectedly before [DONE].'
          }
        ])
      ]
    });

    const events = await collectEvents(
      kernel,
      createRunInput({
        onMessagesUpdated: (msgs) => {
          persistedSnapshots.push([...msgs]);
        }
      })
    );

    expect(toolExecuted).toBe(false);
    expect(events.some((e) => e.payload.type === 'tool.started')).toBe(false);

    const terminal = events.at(-1)?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('failed');
      expect(terminal.error).toContain('ended unexpectedly');
    }

    const finalMessages = persistedSnapshots.at(-1) ?? [];
    const assistantMsg = finalMessages.find((m) => m.role === 'assistant');
    expect(assistantMsg).toBeDefined();
    expect(
      assistantMsg?.blocks.some(
        (b) => b.type === 'text' && b.text.includes('Partial explanation before disconnect.')
      )
    ).toBe(true);
    // Partial unconfirmed tool call must NOT be persisted into canonical history
    expect(assistantMsg?.blocks.some((b) => b.type === 'tool_call')).toBe(false);
  });

  it('forwards workspaceRoot into auto-mode shell permission evaluation and remembers all non-readonly segment keys (v0.5.1)', async () => {
    const executedCommands: string[] = [];
    const approvalCalls: string[] = [];

    const mockShellTool: SandboxedTool = {
      definition: {
        name: 'run_shell',
        description: 'Runs shell commands.',
        inputSchema: { type: 'object' },
        defaultPermission: 'ask_user',
        readOnly: false
      },
      async execute(args): Promise<ToolExecutionResult> {
        const cmd = String(args['command'] ?? '');
        executedCommands.push(cmd);
        return { ok: true, output: `ok:${cmd}` };
      }
    };

    const sessionAllowRules = new Set<string>();
    const persistedRuleSnapshots: string[][] = [];
    const { kernel } = createKernelFixture({
      tools: [mockShellTool],
      options: {
        permissionPolicy: {
          mode: 'auto',
          workspaceWritePolicy: 'auto',
          allowSafeReadOnlyShell: true,
          allowedCommandPrefixes: [],
          deniedCommandPatterns: ['rm -rf /', 'sudo ']
        },
        sessionAllowRules,
        onSessionAllowRulesChanged: (rules) => {
          persistedRuleSnapshots.push([...rules]);
        },
        approvalHandler: async (req) => {
          approvalCalls.push(String(req.args['command'] ?? ''));
          return { approved: true, rememberForSession: true };
        }
      },
      turns: [
        // Turn 1: workspace-scoped python3 chain -> auto-allowed WITHOUT approval!
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'c_auto', toolName: 'run_shell' },
          {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              command: 'cd /workspace/demo-repo && python3 py/fetch.py && head -5 README.md'
            })
          },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        // Turn 2: multi-segment ask-gated command -> prompts ONCE and remembers BOTH non-readonly prefixes (skipping cd)
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'c_multi_1', toolName: 'run_shell' },
          {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              command: 'cd /workspace/demo-repo && git push origin feat && brew upgrade jq'
            })
          },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        // Turn 3: follow-up reusing remembered prefixes alongside auto-allowed sleep -> zero re-prompt!
        chunksOf([
          { type: 'tool_call_start', index: 0, callId: 'c_multi_2', toolName: 'run_shell' },
          {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              command: 'cd /workspace/demo-repo && sleep 1 && brew upgrade foo && git push origin feat'
            })
          },
          { type: 'done', stopReason: 'tool_calls' }
        ]),
        chunksOf([
          { type: 'text_delta', delta: 'All checks passed.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const events = await collectEvents(kernel, createRunInput());
    const terminal = events.at(-1)?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
    }

    expect(executedCommands).toHaveLength(3);
    // Only Turn 2 prompted; Turn 1 was auto-allowed and Turn 3 reused both remembered keys!
    expect(approvalCalls).toEqual([
      'cd /workspace/demo-repo && git push origin feat && brew upgrade jq'
    ]);
    expect(sessionAllowRules.has('run_shell:git push')).toBe(true);
    expect(sessionAllowRules.has('run_shell:brew upgrade')).toBe(true);
    expect(sessionAllowRules.has('run_shell:cd')).toBe(false);
    expect(persistedRuleSnapshots).toHaveLength(1);
    expect(persistedRuleSnapshots[0]).toContain('run_shell:git push');
    expect(persistedRuleSnapshots[0]).toContain('run_shell:brew upgrade');
  });

  it('repairOrphanToolCalls heals mid-history, tail, and partial orphan tool_calls non-destructively and idempotently', () => {
    const midHistoryInput: CanonicalMessage[] = [
      {
        id: 'u1',
        role: 'user',
        turnIndex: 1,
        createdAt: 100,
        blocks: [{ type: 'text', text: 'Run build' }]
      },
      {
        id: 'a1',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 200,
        blocks: [
          {
            type: 'tool_call',
            callId: 'call_mid_1',
            toolName: 'run_shell',
            args: { command: 'pnpm test' }
          }
        ]
      },
      {
        id: 'u2',
        role: 'user',
        turnIndex: 2,
        createdAt: 300,
        blocks: [{ type: 'text', text: '继续' }]
      }
    ];

    const midRepaired = repairOrphanToolCalls(midHistoryInput);
    expect(midHistoryInput).toHaveLength(3);
    expect(midRepaired.repairedCount).toBe(1);
    expect(midRepaired.repairedCallIds).toEqual(['call_mid_1']);
    expect(midRepaired.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    const syntheticMidTool = midRepaired.messages[2];
    expect(syntheticMidTool?.id).toBe('a1_repaired_tool');
    expect(getToolResultBlocks(syntheticMidTool)).toEqual([
      {
        type: 'tool_result',
        callId: 'call_mid_1',
        toolName: 'run_shell',
        content: TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
        isError: true
      }
    ]);

    // Idempotent on already-repaired history
    const idempotentPass = repairOrphanToolCalls(midRepaired.messages);
    expect(idempotentPass.repairedCount).toBe(0);
    expect(idempotentPass.repairedCallIds).toEqual([]);
    expect(idempotentPass.messages).toEqual(midRepaired.messages);

    // Tail orphan (app exited before user sent anything else)
    const tailInput: CanonicalMessage[] = [
      midHistoryInput[0]!,
      {
        id: 'a_tail',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 250,
        blocks: [
          {
            type: 'tool_call',
            callId: 'call_tail_1',
            toolName: 'read_file',
            args: { path: 'README.md' }
          }
        ]
      }
    ];
    const tailRepaired = repairOrphanToolCalls(tailInput);
    expect(tailRepaired.repairedCount).toBe(1);
    expect(tailRepaired.repairedCallIds).toEqual(['call_tail_1']);
    expect(tailRepaired.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool']);
    expect(getToolResultBlocks(tailRepaired.messages[2])[0]?.callId).toBe('call_tail_1');

    // Partial parallel execution (1 of 2 tool_calls completed before crash)
    const partialToolMsg: CanonicalMessage = {
      id: 't_partial',
      role: 'tool',
      turnIndex: 1,
      createdAt: 220,
      blocks: [
        {
          type: 'tool_result',
          callId: 'call_ok_1',
          toolName: 'read_file',
          content: 'ok',
          isError: false
        }
      ]
    };
    const partialInput: CanonicalMessage[] = [
      midHistoryInput[0]!,
      {
        id: 'a_partial',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 200,
        blocks: [
          { type: 'tool_call', callId: 'call_ok_1', toolName: 'read_file', args: { path: 'a.ts' } },
          {
            type: 'tool_call',
            callId: 'call_missing_2',
            toolName: 'run_shell',
            args: { command: 'ls' }
          }
        ]
      },
      partialToolMsg,
      midHistoryInput[2]!
    ];
    const partialRepaired = repairOrphanToolCalls(partialInput);
    expect(partialToolMsg.blocks).toHaveLength(1);
    expect(partialRepaired.repairedCount).toBe(1);
    expect(partialRepaired.repairedCallIds).toEqual(['call_missing_2']);
    expect(partialRepaired.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'user'
    ]);
    const repairedToolBlocks = getToolResultBlocks(partialRepaired.messages[2]);
    expect(repairedToolBlocks).toHaveLength(2);
    expect(repairedToolBlocks[0]?.callId).toBe('call_ok_1');
    expect(repairedToolBlocks[1]).toEqual({
      type: 'tool_result',
      callId: 'call_missing_2',
      toolName: 'run_shell',
      content: TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
      isError: true
    });
  });

  it('NativeRuntimeKernel repairs orphaned tool_calls in initialMessages before inference and persists healed ledger', async () => {
    const persistedSnapshots: CanonicalMessage[][] = [];
    const { kernel, provider } = createKernelFixture({
      turns: [
        chunksOf([
          { type: 'text_delta', delta: 'Recovered cleanly after app restart.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const corruptedHistory: CanonicalMessage[] = [
      {
        id: 'u_orig',
        role: 'user',
        turnIndex: 123,
        createdAt: 1000,
        blocks: [{ type: 'text', text: 'Run verification script' }]
      },
      {
        id: 'a_orphan_246',
        role: 'assistant',
        turnIndex: 123,
        createdAt: 2000,
        blocks: [
          {
            type: 'tool_call',
            callId: 'call_interrupted_246',
            toolName: 'run_shell',
            args: { command: 'pnpm test' }
          }
        ]
      },
      {
        id: 'u_retry_247',
        role: 'user',
        turnIndex: 124,
        createdAt: 3000,
        blocks: [{ type: 'text', text: '继续' }]
      }
    ];

    const events = await collectEvents(
      kernel,
      createRunInput({
        userPrompt: '继续',
        initialMessages: corruptedHistory,
        onMessagesUpdated: (snapshot) => {
          persistedSnapshots.push([...snapshot]);
        }
      })
    );

    const terminal = events.at(-1)?.payload;
    expect(terminal?.type).toBe('run.finished');
    if (terminal?.type === 'run.finished') {
      expect(terminal.status).toBe('completed');
    }

    // Provider received repaired tool_result immediately after a_orphan_246 before user turns
    expect(provider.requests).toHaveLength(1);
    const sentMessages = provider.requests[0]!.messages;
    expect(sentMessages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user', 'user']);
    const sentSyntheticTool = getToolResultBlocks(sentMessages[2]);
    expect(sentSyntheticTool).toEqual([
      {
        type: 'tool_result',
        callId: 'call_interrupted_246',
        toolName: 'run_shell',
        content: TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
        isError: true
      }
    ]);

    // Persisted ledger also carries the healed synthetic tool message
    const finalPersisted = persistedSnapshots.at(-1);
    expect(finalPersisted?.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'user',
      'user',
      'assistant'
    ]);
    expect(getToolResultBlocks(finalPersisted?.[2])[0]?.callId).toBe('call_interrupted_246');
  });

  it('compactSessionNow refreshes AnchoredStateCard on demand without losing canonical history and primes same-bucket projectionCache', async () => {
    const projectionCache = new SessionProjectionCache();
    const { kernel, provider, anchors } = createKernelFixture({
      turns: [
        // Turn 1: merger LLM call for manual compactSessionNow
        chunksOf([
          {
            type: 'text_delta',
            delta: JSON.stringify({
              slot1_goalAndHardConstraintsRef: ['Ship v0.6.0 safely'],
              slot2_architecturalConsensus: ['Keep protocol backward-compatible'],
              slot3_modifiedFilesLedger: [],
              slot4_ruledOutHypothesesAndFixes: [],
              slot5_keyUserDirectivesVerbatim: ['Focus on checkpoint safety'],
              slot6_currentActiveFocus: 'Focus on checkpoint safety',
              slot7_pendingNextSteps: ['Run full remote suite']
            })
          },
          { type: 'done', stopReason: 'end_turn' }
        ]),
        // Turn 2: next runTurnLoop turn on SAME model uses compacted projection
        chunksOf([
          { type: 'text_delta', delta: 'Continuing from compacted state.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ],
      options: { projectionCache }
    });

    // Empty session skips LLM call cleanly
    const emptyRes = await kernel.compactSessionNow({
      projectId: 'proj_core_test',
      agentId: 'agent_compact',
      runId: 'run_empty',
      sessionId: 'sess_compact',
      workspaceRoot: '/workspace/demo-repo',
      model: testModel,
      messages: []
    });
    expect(emptyRes.compacted).toBe(false);
    expect(provider.requests).toHaveLength(0);

    const canonicalHistory: CanonicalMessage[] = [
      {
        id: 'c_u1',
        role: 'user',
        turnIndex: 1,
        createdAt: 100,
        blocks: [{ type: 'text', text: 'Design shadow git checkpoints for rewind.' }]
      },
      {
        id: 'c_a1',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 200,
        blocks: [{ type: 'text', text: 'Proposed isolated GIT_DIR under dataDir/checkpoints.' }]
      },
      {
        id: 'c_u2',
        role: 'user',
        turnIndex: 2,
        createdAt: 300,
        blocks: [{ type: 'text', text: 'Now review protocol types.' }]
      },
      {
        id: 'c_a2',
        role: 'assistant',
        turnIndex: 2,
        createdAt: 400,
        blocks: [{ type: 'text', text: 'All protocol types aligned.' }]
      }
    ];

    const compactRes = await kernel.compactSessionNow({
      projectId: 'proj_core_test',
      agentId: 'agent_compact',
      runId: 'run_compact_1',
      sessionId: 'sess_compact',
      workspaceRoot: '/workspace/demo-repo',
      model: testModel,
      messages: canonicalHistory,
      compactFocus: 'Focus on checkpoint safety'
    });

    expect(compactRes.compacted).toBe(true);
    expect(compactRes.stateCard.compactionGeneration).toBe(1);
    expect(compactRes.stateCard.slot6_currentActiveFocus).toBe('Focus on checkpoint safety');
    // Original canonicalHistory array is untouched
    expect(canonicalHistory).toHaveLength(4);
    expect(canonicalHistory[0]?.id).toBe('c_u1');
    const persistedCard = await anchors.loadStateCard('proj_core_test', 'sess_compact');
    expect(persistedCard?.compactionGeneration).toBe(1);

    // Next turn on SAME model immediately leverages compacted projection without dropping canonical ledger
    let latestPersisted: CanonicalMessage[] = [];
    const events = await collectEvents(
      kernel,
      createRunInput({
        agentId: 'agent_compact',
        sessionId: 'sess_compact',
        runId: 'run_after_compact',
        userPrompt: 'Proceed to step 2',
        initialMessages: canonicalHistory,
        onMessagesUpdated: (msgs) => {
          latestPersisted = [...msgs];
        }
      })
    );
    const llmReq = events.find((e) => e.payload.type === 'turn.llm_request');
    expect(
      llmReq?.payload.type === 'turn.llm_request' && llmReq.payload.projection?.isCompactedProjection
    ).toBe(true);
    // Canonical ledger still contains the earliest message verbatim
    expect(latestPersisted.some((m) => m.id === 'c_u1')).toBe(true);
  });

  it('forwards fileAttachments into canonical user blocks and message.user events', async () => {
    const { kernel, provider } = createKernelFixture({
      turns: [
        chunksOf([
          { type: 'text_delta', delta: 'Reviewed attached specification.' },
          { type: 'done', stopReason: 'end_turn' }
        ])
      ]
    });

    const attachment: ChatFileAttachment = {
      id: 'file_1',
      fileName: 'design.md',
      mimeType: 'text/markdown',
      format: 'markdown',
      textContent: '# Canopy Design\nKeep UI flat.'
    };

    const events = await collectEvents(
      kernel,
      createRunInput({
        userPrompt: 'Summarize the attached file.',
        fileAttachments: [attachment]
      })
    );

    const userEvent = events.find((e) => e.payload.type === 'message.user');
    expect(userEvent?.payload.type).toBe('message.user');
    if (userEvent?.payload.type === 'message.user') {
      expect(userEvent.payload.fileAttachments).toEqual([attachment]);
    }

    const sentUserBlocks = provider.requests[0]?.messages[0]?.blocks ?? [];
    const blockTexts = sentUserBlocks
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    expect(blockTexts).toContain('Summarize the attached file.');
    expect(blockTexts).toContain('<attached_file name="design.md" format="markdown"');
    expect(blockTexts).toContain('# Canopy Design');
  });
});
