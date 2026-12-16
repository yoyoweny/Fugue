import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  archiveColdToolOutputs,
  NativeRuntimeKernel,
  SessionProjectionCache,
  TOOL_CLUE_STUB_PREFIX
} from '@fugue/core';
import {
  AgentSessionHost,
  createPeerTools,
  createRecallSessionHistoryTool,
  isBlockedSensitiveKbPath,
  LocalProviderVault,
  LocalWorkspaceOrchestrator,
  OrchestratorStore,
  sanitizeChildProcessEnv
} from '@fugue/orchestrator';
import type {
  CanonicalMessage,
  InferenceRequest,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  ToolExecutionContext
} from '@fugue/protocol';
import {
  assertPathInSandbox,
  createEditFileTool,
  SandboxViolationError
} from '@fugue/tools';
import { FileTier0AnchorStore, JsonlTraceRecorder } from '@fugue/trace';

export type EvalSuiteCategory =
  | 'multi_file_engineering'
  | 'multi_compaction_fidelity'
  | 'temporal_kb_anti_hallucination'
  | 'ad_hoc_group_collaboration'
  | 'security_boundary_regression'
  | 'persistence_latency_benchmark';

export interface EvalScenario {
  id: string;
  category: EvalSuiteCategory;
  description: string;
}

export interface EvalCaseResult {
  scenarioId: string;
  category: EvalSuiteCategory;
  passed: boolean;
  durationMs: number;
  assertionsChecked: number;
  details: Record<string, unknown>;
}

export interface LatencyBenchmarkStats {
  messageCount: number;
  warmupIterations: number;
  measuredIterations: number;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  samplesMs: number[];
}

export interface EvalSuiteSummary {
  passed: boolean;
  totalCases: number;
  passedCases: number;
  totalDurationMs: number;
  results: EvalCaseResult[];
  sqliteTailLatency: LatencyBenchmarkStats;
}

export const BUILTIN_EVAL_SCENARIOS: readonly EvalScenario[] = [
  {
    id: 'eval-01-big-small-big-projection-and-recall',
    category: 'multi_compaction_fidelity',
    description:
      'Verifies lossless Big->Small->Big window-scoped context projection and content-addressed [Tool Clue] cold artifact recall.'
  },
  {
    id: 'eval-02-edit-file-three-tier-corpus',
    category: 'multi_file_engineering',
    description:
      'Verifies edit_file L1 exact, L2 CRLF/indentation normalized, ambiguity guard, OCC stale-file protection, and L3 closest-region diagnostics.'
  },
  {
    id: 'eval-03-security-boundary-regressions',
    category: 'security_boundary_regression',
    description:
      'Verifies workspace sandbox traversal/symlink defense, child env secret scrubbing, locked/corrupt v2 vault write blocks, KB path blocks, and cross-project peer isolation.'
  },
  {
    id: 'eval-04-sqlite-5000-msg-tail-latency',
    category: 'persistence_latency_benchmark',
    description:
      'Benchmarks O(1) incremental SQLite tail message update latency in a 5,000-message session (target P95 <= 5 ms).'
  }
];

export function computePercentile(
  samplesMs: readonly number[],
  percentile: number
): number {
  if (samplesMs.length === 0) {
    return 0;
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const clamped = Math.min(100, Math.max(0, percentile));
  const rank = Math.ceil((clamped / 100) * sorted.length) - 1;
  const idx = Math.min(sorted.length - 1, Math.max(0, rank));
  return Number(sorted[idx]!.toFixed(4));
}

async function withTempEvalDir<T>(prefix: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function buildEvalModelProfile(
  id: string,
  effectiveContextLimit: number,
  maxOutputTokens = 2_048
): ModelProfile {
  return {
    id,
    displayName: id,
    provider: 'openai-compat',
    providerId: 'openai',
    dialect: 'openai-standard',
    maxContextWindow: Math.max(effectiveContextLimit, 256_000),
    effectiveContextLimit,
    maxOutputTokens,
    capabilities: {
      tools: true,
      thinking: false,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'none'
    },
    trustDomain: 'private_local'
  };
}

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

    const cachedSmallProjection = projectionCache.get('sess-eval-1', smallModel.effectiveContextLimit);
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

/**
 * Suite (b): `edit_file` 3-tier fuzzy match corpus + ambiguity & OCC stale-state protection.
 */
export async function runEditFileFuzzyCorpusEval(): Promise<EvalCaseResult> {
  const startedAt = performance.now();
  return withTempEvalDir('fugue-eval-edit-', async (rootDir) => {
    const workspaceDir = join(rootDir, 'workspace');
    const artifactDir = join(rootDir, 'artifacts');
    const snapshotDir = join(rootDir, 'snapshots');
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(artifactDir, { recursive: true });
    await mkdir(snapshotDir, { recursive: true });

    const editTool = createEditFileTool();
    const fileHashTracker = new Map<string, string>();
    const makeCtx = (runId: string, withTracker = false): ToolExecutionContext => ({
      projectId: 'proj-edit-eval',
      agentId: 'agent-edit-eval',
      runId,
      workspaceRoot: workspaceDir,
      artifactDir,
      snapshotDir,
      ...(withTracker ? { fileHashTracker } : {})
    });

    let assertions = 0;

    // Case 1: Tier 1 (L1_EXACT) exact unique match
    const file1 = join(workspaceDir, 'math.ts');
    await writeFile(
      file1,
      ['export function add(a: number, b: number): number {', '  return a - b;', '}', ''].join('\n'),
      'utf8'
    );
    const res1 = await editTool.execute(
      {
        path: 'math.ts',
        target: '  return a - b;',
        replacement: '  return a + b;'
      },
      makeCtx('run-1')
    );
    if (!res1.ok || !(await readFile(file1, 'utf8')).includes('return a + b;')) {
      throw new Error(`L1_EXACT edit failed: ${res1.output}`);
    }
    assertions += 1;

    // Case 2: Tier 2a (L2_NORMALIZED CRLF) LF target matching CRLF file while preserving CRLF
    const file2 = join(workspaceDir, 'crlf.ts');
    await writeFile(
      file2,
      ['export class Clock {', '  now(): number {', '    return 0;', '  }', '}'].join('\r\n') +
        '\r\n',
      'utf8'
    );
    const res2 = await editTool.execute(
      {
        path: 'crlf.ts',
        target: '  now(): number {\n    return 0;\n  }',
        replacement: '  now(): number {\n    return Date.now();\n  }'
      },
      makeCtx('run-2')
    );
    const updated2 = await readFile(file2, 'utf8');
    if (!res2.ok || !updated2.includes('return Date.now();\r\n')) {
      throw new Error(`L2_NORMALIZED CRLF edit failed: ${res2.output}`);
    }
    assertions += 1;

    // Case 3: Tier 2b (L2_NORMALIZED Indentation shift) 0-indent target matching 6-space nested block
    const file3 = join(workspaceDir, 'nested.ts');
    await writeFile(
      file3,
      [
        'export function outer() {',
        '  if (true) {',
        '    for (const item of [1]) {',
        '      const doubled = item * 1;',
        '      console.log(doubled);',
        '    }',
        '  }',
        '}',
        ''
      ].join('\n'),
      'utf8'
    );
    const res3 = await editTool.execute(
      {
        path: 'nested.ts',
        target: 'const doubled = item * 1;\nconsole.log(doubled);',
        replacement: 'const doubled = item * 2;\nconsole.info(doubled);'
      },
      makeCtx('run-3')
    );
    const updated3 = await readFile(file3, 'utf8');
    if (
      !res3.ok ||
      !updated3.includes('      const doubled = item * 2;\n      console.info(doubled);')
    ) {
      throw new Error(`L2_NORMALIZED indentation edit failed: ${res3.output}`);
    }
    assertions += 1;

    // Case 4: Ambiguous duplicate target rejection without file mutation
    const file4 = join(workspaceDir, 'dup.ts');
    const dupOriginal = [
      'function first() {',
      '  return 42;',
      '}',
      'function second() {',
      '  return 42;',
      '}',
      ''
    ].join('\n');
    await writeFile(file4, dupOriginal, 'utf8');
    const res4 = await editTool.execute(
      {
        path: 'dup.ts',
        target: '  return 42;',
        replacement: '  return 99;'
      },
      makeCtx('run-4')
    );
    if (
      res4.ok ||
      !res4.output.includes('AMBIGUOUS_MATCH') ||
      (await readFile(file4, 'utf8')) !== dupOriginal
    ) {
      throw new Error(`Expected AMBIGUOUS_MATCH rejection without file mutation, got: ${res4.output}`);
    }
    assertions += 1;

    // Case 5: Tier 3 closest-region similarity diagnostic + OCC STALE_FILE_STATE guard
    const res5 = await editTool.execute(
      {
        path: 'nested.ts',
        target: 'const doubled = item * 999;\nconsole.info(doubled);',
        replacement: 'const doubled = item * 3;'
      },
      makeCtx('run-5')
    );
    if (
      res5.ok ||
      !res5.output.includes('TARGET_NOT_FOUND') ||
      !res5.output.includes('Closest matching region')
    ) {
      throw new Error(`Expected Tier-3 closest-region diagnostic, got: ${res5.output}`);
    }
    assertions += 1;

    const canonicalFile1 = await assertPathInSandbox(workspaceDir, 'math.ts', 'read');
    fileHashTracker.set(canonicalFile1, '0'.repeat(64));
    const resOcc = await editTool.execute(
      {
        path: 'math.ts',
        target: '  return a + b;',
        replacement: '  return a * b;'
      },
      makeCtx('run-occ', true)
    );
    if (resOcc.ok || !resOcc.output.includes('STALE_FILE_STATE')) {
      throw new Error(`Expected OCC STALE_FILE_STATE rejection, got: ${resOcc.output}`);
    }
    assertions += 1;

    return {
      scenarioId: 'eval-02-edit-file-three-tier-corpus',
      category: 'multi_file_engineering',
      passed: true,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      assertionsChecked: assertions,
      details: {
        corpusCasesVerified: 6
      }
    };
  });
}

/**
 * Suite (c): Security boundary regression suite (`SEC-01`, `SEC-03`, `P0-02`, `P0-04`, sandbox).
 */
export async function runSecurityBoundaryRegressionEval(): Promise<EvalCaseResult> {
  const startedAt = performance.now();
  return withTempEvalDir('fugue-eval-sec-', async (rootDir) => {
    const workspaceA = join(rootDir, 'proj-a');
    const workspaceB = join(rootDir, 'proj-b');
    const outsideDir = join(rootDir, 'outside');
    const vaultDir = join(rootDir, 'vault-data');
    await mkdir(join(workspaceA, '.git', 'hooks'), { recursive: true });
    await mkdir(workspaceB, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await mkdir(vaultDir, { recursive: true });

    let assertions = 0;

    // 1. Sandbox traversal, symlink escape, and .git/hooks write block
    const outsideSecret = join(outsideDir, 'secret.txt');
    await writeFile(outsideSecret, 'outside-secret', 'utf8');
    await symlink(outsideSecret, join(workspaceA, 'escape-link.txt'));

    let blockedTraversal = false;
    try {
      await assertPathInSandbox(workspaceA, '../outside/secret.txt', 'read');
    } catch (err) {
      blockedTraversal = err instanceof SandboxViolationError;
    }
    if (!blockedTraversal) {
      throw new Error('Sandbox failed to block ../ path traversal.');
    }
    assertions += 1;

    let blockedSymlink = false;
    try {
      await assertPathInSandbox(workspaceA, 'escape-link.txt', 'read');
    } catch (err) {
      blockedSymlink = err instanceof SandboxViolationError;
    }
    if (!blockedSymlink) {
      throw new Error('Sandbox failed to block symlink escape outside workspaceRoot.');
    }
    assertions += 1;

    let blockedGitHookWrite = false;
    try {
      await assertPathInSandbox(workspaceA, '.git/hooks/pre-commit', 'write');
    } catch (err) {
      blockedGitHookWrite = err instanceof SandboxViolationError;
    }
    if (!blockedGitHookWrite) {
      throw new Error('Sandbox failed to block write to .git/hooks/pre-commit.');
    }
    assertions += 1;

    // 2. SEC-01: Child process environment scrubbing
    const scrubbedEnv = sanitizeChildProcessEnv({
      PATH: '/usr/bin:/bin',
      GITHUB_TOKEN: 'gh-dev-token-allowed',
      FUGUE_VAULT_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      FUGUE_DAEMON_TOKEN: 'daemon-secret-token-should-never-leak',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1'
    });
    if (
      'FUGUE_VAULT_KEY' in scrubbedEnv ||
      'FUGUE_DAEMON_TOKEN' in scrubbedEnv ||
      'ELECTRON_RUN_AS_NODE' in scrubbedEnv ||
      'ELECTRON_NO_ATTACH_CONSOLE' in scrubbedEnv ||
      scrubbedEnv.GITHUB_TOKEN !== 'gh-dev-token-allowed'
    ) {
      throw new Error(
        'SEC-01 regression: sanitizeChildProcessEnv leaked FUGUE_*/ELECTRON_* or dropped GITHUB_TOKEN.'
      );
    }
    assertions += 1;

    // 3. P0-02: Locked & corrupt AES-256-GCM v2 vault write lockout preserving original bytes
    const vaultKeyHex = randomBytes(32).toString('hex');
    const vaultPath = join(vaultDir, 'provider-credentials.json');
    const readyVault = new LocalProviderVault({
      dataDir: vaultDir,
      env: { FUGUE_VAULT_KEY: vaultKeyHex }
    });
    await readyVault.setCredential({
      provider: 'openai-compat',
      providerId: 'openai',
      apiKey: 'fixture-credential-alpha-0001'
    });
    if (readyVault.getVaultState() !== 'ready') {
      throw new Error(`Expected vault state "ready", got "${readyVault.getVaultState()}".`);
    }
    const originalEncryptedBytes = await readFile(vaultPath, 'utf8');

    const lockedVault = new LocalProviderVault({
      dataDir: vaultDir,
      env: {}
    });
    if (lockedVault.getVaultState() !== 'locked') {
      throw new Error(`Expected keyless v2 vault state "locked", got "${lockedVault.getVaultState()}".`);
    }
    let lockedWriteBlocked = false;
    try {
      await lockedVault.setCredential({
        provider: 'anthropic',
        providerId: 'anthropic',
        apiKey: 'fixture-credential-beta-0002'
      });
    } catch (err) {
      lockedWriteBlocked = err instanceof Error && err.message.includes('VAULT_LOCKED');
    }
    if (!lockedWriteBlocked || (await readFile(vaultPath, 'utf8')) !== originalEncryptedBytes) {
      throw new Error(
        'P0-02 regression: locked v2 vault did not block writes or mutated original ciphertext bytes!'
      );
    }
    assertions += 1;

    // Reopen with valid key -> original credential A must still decrypt intact!
    const unlockedAgain = new LocalProviderVault({
      dataDir: vaultDir,
      env: { FUGUE_VAULT_KEY: vaultKeyHex }
    });
    if (
      unlockedAgain.resolveRawCredential('openai-compat', 'openai')?.apiKey !==
      'fixture-credential-alpha-0001'
    ) {
      throw new Error(
        'P0-02 regression: original v2 vault credential failed to decrypt after locked write attempt.'
      );
    }
    assertions += 1;

    // Corrupt auth tag -> state === 'corrupt' & write blocked without touching disk bytes
    const parsedV2 = JSON.parse(originalEncryptedBytes) as {
      version: number;
      algorithm: string;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    const tamperedBytes = JSON.stringify({
      ...parsedV2,
      tag: Buffer.alloc(16, 0xff).toString('base64')
    });
    await writeFile(vaultPath, tamperedBytes, 'utf8');
    const corruptVault = new LocalProviderVault({
      dataDir: vaultDir,
      env: { FUGUE_VAULT_KEY: vaultKeyHex }
    });
    if (corruptVault.getVaultState() !== 'corrupt') {
      throw new Error(`Expected tampered v2 vault state "corrupt", got "${corruptVault.getVaultState()}".`);
    }
    let corruptWriteBlocked = false;
    try {
      await corruptVault.clearCredential('openai-compat', 'openai');
    } catch (err) {
      corruptWriteBlocked = err instanceof Error && err.message.includes('VAULT_CORRUPT');
    }
    if (!corruptWriteBlocked || (await readFile(vaultPath, 'utf8')) !== tamperedBytes) {
      throw new Error(
        'P0-02 regression: corrupt v2 vault did not block clearCredential or mutated disk bytes!'
      );
    }
    assertions += 1;

    // 4. SEC-03 sensitive KB filename blocklist & P0-04 default project-scoped peer isolation
    for (const blocked of [
      '.env',
      '.env.local',
      'provider-credentials.json',
      'vault-key.bin',
      'id_ed25519',
      'orchestrator.sqlite'
    ]) {
      if (!isBlockedSensitiveKbPath(blocked)) {
        throw new Error(`SEC-03 regression: expected "${blocked}" to be blocked by KB ingestion guard.`);
      }
    }
    assertions += 1;

    const store = new OrchestratorStore(join(rootDir, 'peer-isolation.sqlite'));
    const peerModel = buildEvalModelProfile('gpt-4.1', 128_000);
    let host: AgentSessionHost | undefined;
    try {
      const orchestrator = new LocalWorkspaceOrchestrator({ store });
      const projA = await orchestrator.registerProject('Project Alpha', workspaceA);
      const projB = await orchestrator.registerProject('Project Beta', workspaceB);
      const agentA1 = await orchestrator.createAgent({
        projectId: projA.projectId,
        displayName: 'Alpha-1',
        modelId: peerModel.id
      });
      const agentA2 = await orchestrator.createAgent({
        projectId: projA.projectId,
        displayName: 'Alpha-2',
        modelId: peerModel.id
      });
      const agentB1 = await orchestrator.createAgent({
        projectId: projB.projectId,
        displayName: 'Beta-1',
        modelId: peerModel.id
      });

      host = new AgentSessionHost({
        orchestrator,
        modelRegistry: { [peerModel.id]: peerModel },
        provider: {
          family: 'openai-compat',
          async *streamInference(): AsyncIterable<ProviderStreamChunk> {
            yield { type: 'text_delta', delta: 'ok' };
            yield { type: 'done', stopReason: 'end_turn' };
          }
        }
      });

      const peerTools = createPeerTools(orchestrator, host, {
        projectId: projA.projectId,
        agentId: agentA1.agentId,
        displayName: agentA1.displayName
      });
      const listTool = peerTools.find((t) => t.definition.name === 'list_peer_agents');
      if (!listTool) {
        throw new Error('Expected list_peer_agents tool.');
      }
      const listRes = await listTool.execute(
        {},
        {
          projectId: projA.projectId,
          agentId: agentA1.agentId,
          runId: 'run-peer-eval',
          workspaceRoot: workspaceA,
          artifactDir: join(rootDir, 'peer-arts'),
          snapshotDir: join(rootDir, 'peer-snaps')
        }
      );
      if (
        !listRes.ok ||
        !listRes.output.includes(agentA2.agentId) ||
        listRes.output.includes(agentB1.agentId)
      ) {
        throw new Error(
          `P0-04 regression: default list_peer_agents leaked cross-project peer or missed same-project peer: ${listRes.output}`
        );
      }
      assertions += 1;
    } finally {
      host?.close();
      store.close();
    }

    return {
      scenarioId: 'eval-03-security-boundary-regressions',
      category: 'security_boundary_regression',
      passed: true,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      assertionsChecked: assertions,
      details: {
        boundariesVerified: [
          'sandbox_traversal_and_symlink',
          'git_hooks_write_block',
          'sec01_child_env_scrubbing',
          'p002_vault_locked_corrupt_write_block',
          'sec03_kb_sensitive_file_block',
          'p004_default_same_project_peer_isolation'
        ]
      }
    };
  });
}

export interface SqliteTailBenchmarkOptions {
  messageCount?: number;
  warmupIterations?: number;
  measuredIterations?: number;
  maxP95Ms?: number;
}

/**
 * Suite (d): 5,000-message (~1 KiB each) O(1) SQLite tail update latency benchmark (`P2-22`).
 * Asserts `P95 <= 5 ms` on a real on-disk WAL SQLite database.
 */
export async function runSqliteTailUpdateLatencyBenchmark(
  options: SqliteTailBenchmarkOptions = {}
): Promise<{ result: EvalCaseResult; stats: LatencyBenchmarkStats }> {
  const startedAt = performance.now();
  const messageCount = options.messageCount ?? 5_000;
  const warmupIterations = options.warmupIterations ?? 5;
  const measuredIterations = options.measuredIterations ?? 25;
  const maxP95Ms = options.maxP95Ms ?? 5;

  return withTempEvalDir('fugue-eval-sqlite-bench-', async (rootDir) => {
    const workspaceDir = join(rootDir, 'workspace');
    await mkdir(workspaceDir, { recursive: true });
    const dbPath = join(rootDir, 'bench-5000.sqlite');
    const store = new OrchestratorStore(dbPath);

    try {
      const project = store.insertProject({
        projectId: 'proj-bench-5000',
        name: 'SQLite Tail Benchmark',
        workspaceRoot: workspaceDir,
        createdAt: 1_000
      });
      const agent = store.insertAgent({
        agentId: 'agent-bench-5000',
        projectId: project.projectId,
        displayName: 'Bench-Agent',
        engineType: 'native',
        modelId: 'gpt-4.1',
        lifecycleState: 'WAITING',
        isolationMode: 'shared_tree',
        createdAt: 1_000
      });

      const payload1KiB = 'x'.repeat(960);
      const messages: CanonicalMessage[] = Array.from(
        { length: messageCount },
        (_, idx): CanonicalMessage => ({
          id: `msg_${idx}`,
          role: idx % 2 === 0 ? 'user' : 'assistant',
          turnIndex: Math.floor(idx / 2) + 1,
          createdAt: 10_000 + idx,
          blocks: [
            {
              type: 'text',
              text: `Turn#${idx}:${payload1KiB}`
            }
          ]
        })
      );

      // Initial bulk seed of 5,000 messages (~5 MiB canonical JSON)
      store.replaceAgentMessages({
        projectId: project.projectId,
        agentId: agent.agentId,
        messages
      });
      if (store.listAgentMessages(agent.agentId).length !== messageCount) {
        throw new Error(`Expected ${messageCount} seeded messages.`);
      }

      const tailIndex = messageCount - 1;

      // Warmup iterations
      for (let w = 0; w < warmupIterations; w += 1) {
        const updatedTail: CanonicalMessage = {
          ...messages[tailIndex]!,
          blocks: [{ type: 'text', text: `Warmup#${w}:${payload1KiB}` }]
        };
        messages[tailIndex] = updatedTail;
        store.appendOrUpdateAgentMessages({
          projectId: project.projectId,
          agentId: agent.agentId,
          startIndex: tailIndex,
          messages: [updatedTail]
        });
      }

      // Measured iterations updating the single dirty tail message in-place
      const samplesMs: number[] = [];
      for (let i = 0; i < measuredIterations; i += 1) {
        const updatedTail: CanonicalMessage = {
          ...messages[tailIndex]!,
          blocks: [{ type: 'text', text: `Measured#${i}:${payload1KiB}` }]
        };
        messages[tailIndex] = updatedTail;
        const t0 = performance.now();
        store.appendOrUpdateAgentMessages({
          projectId: project.projectId,
          agentId: agent.agentId,
          startIndex: tailIndex,
          messages: [updatedTail]
        });
        const elapsedMs = performance.now() - t0;
        samplesMs.push(Number(elapsedMs.toFixed(4)));
      }

      const sorted = [...samplesMs].sort((a, b) => a - b);
      const stats: LatencyBenchmarkStats = {
        messageCount,
        warmupIterations,
        measuredIterations,
        minMs: sorted[0] ?? 0,
        medianMs: computePercentile(sorted, 50),
        p95Ms: computePercentile(sorted, 95),
        maxMs: sorted[sorted.length - 1] ?? 0,
        samplesMs
      };

      const reloaded = store.listAgentMessages(agent.agentId);
      const persistedCount = reloaded.length;
      const lastBlock = reloaded[tailIndex]?.blocks[0];
      const expectedTailPrefix = `Measured#${measuredIterations - 1}:`;
      if (
        persistedCount !== messageCount ||
        !lastBlock ||
        lastBlock.type !== 'text' ||
        !lastBlock.text.startsWith(expectedTailPrefix)
      ) {
        throw new Error('Tail message integrity check failed after incremental updates.');
      }

      if (stats.p95Ms > maxP95Ms) {
        throw new Error(
          `SQLite tail update P95 latency (${stats.p95Ms} ms) exceeded target budget (${maxP95Ms} ms).`
        );
      }

      const result: EvalCaseResult = {
        scenarioId: 'eval-04-sqlite-5000-msg-tail-latency',
        category: 'persistence_latency_benchmark',
        passed: true,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
        assertionsChecked: 3,
        details: {
          messageCount: stats.messageCount,
          minMs: stats.minMs,
          medianMs: stats.medianMs,
          p95Ms: stats.p95Ms,
          maxMs: stats.maxMs
        }
      };

      return { result, stats };
    } finally {
      store.close();
    }
  });
}

/**
 * Runs the complete Fugue v0.5.0 evaluation & latency regression suite.
 */
export async function runFugueEvaluationSuite(
  benchOptions?: SqliteTailBenchmarkOptions
): Promise<EvalSuiteSummary> {
  const t0 = performance.now();
  const r1 = await runContextProjectionAndRecallEval();
  const r2 = await runEditFileFuzzyCorpusEval();
  const r3 = await runSecurityBoundaryRegressionEval();
  const { result: r4, stats } = await runSqliteTailUpdateLatencyBenchmark(benchOptions);

  const results = [r1, r2, r3, r4];
  const passedCases = results.filter((r) => r.passed).length;

  return {
    passed: passedCases === results.length,
    totalCases: results.length,
    passedCases,
    totalDurationMs: Number((performance.now() - t0).toFixed(2)),
    results,
    sqliteTailLatency: stats
  };
}
