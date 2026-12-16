import { describe, expect, it } from 'vitest';
import {
  createEventEnvelope,
  type EventEnvelope,
  type PostToolVerificationHook
} from '@fugue/protocol';
import {
  CliUsageError,
  createHeadlessRuntime,
  createLiveRuntime,
  createMockRuntimeDependencies,
  formatEventLine,
  formatSystemSegmentsSummary,
  getCandidateApiKeyEnvVars,
  getCliBanner,
  parseCliArgs,
  resolveApiKeyFromEnv,
  runCli
} from './index.js';

describe('@fugue/cli headless entrypoint', () => {
  it('parses --workspace, --prompt, --mock, --model, --base-url, --api-key-env, --sweet-spot, --trace-dir, and --auto-approve', () => {
    const parsed = parseCliArgs(
      [
        '--workspace',
        '/workspace/sample',
        '--prompt',
        'Audit modules',
        '--mock',
        '--model=deepseek-reasoner',
        '--base-url',
        'https://gateway.example.test/v1',
        '--api-key-env=MY_CUSTOM_KEY',
        '--sweet-spot',
        '65536',
        '--trace-dir',
        '/workspace/sample/.custom-trace',
        '--compact-focus',
        'Keep SQLite WAL invariants',
        '--auto-approve'
      ],
      '/workspace/default'
    );

    expect(parsed).toEqual({
      workspace: '/workspace/sample',
      prompt: 'Audit modules',
      mock: true,
      modelId: 'deepseek-reasoner',
      baseUrl: 'https://gateway.example.test/v1',
      apiKeyEnv: 'MY_CUSTOM_KEY',
      sweetSpot: 65_536,
      traceDir: '/workspace/sample/.custom-trace',
      compactFocus: 'Keep SQLite WAL invariants',
      autoApprove: true,
      help: false
    });
  });

  it('rejects unknown flags, missing flag values, and invalid --sweet-spot with CliUsageError', () => {
    expect(() => parseCliArgs(['--unknown-flag'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--workspace'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--prompt'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--sweet-spot', 'not-a-number'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--sweet-spot=0'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--base-url'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--api-key-env'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--trace-dir'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--compact-focus'])).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--compact-focus='])).toThrow(CliUsageError);
  });

  it('formats context.compacted token reduction and systemSegments cacheability summaries clearly', () => {
    const compactedEnv = createEventEnvelope({
      projectId: 'p1',
      agentId: 'a1',
      runId: 'r1',
      seq: 12,
      payload: {
        type: 'context.compacted',
        beforeTokens: 20_000,
        afterTokens: 6_000,
        stateCard: {
          compactionGeneration: 3,
          slot1_goalAndHardConstraintsRef: ['Ship Stage 2'],
          slot2_architecturalConsensus: [],
          slot3_modifiedFilesLedger: [
            { path: 'packages/core/src/kernel.ts', symbolsChanged: ['NativeRuntimeKernel'], changeSummary: 'Wired Tier-2' }
          ],
          slot4_ruledOutHypothesesAndFixes: [
            { issue: 'Split pair', failedAttempt: 'Naive slice', rootCauseOrResolution: 'Atomic groups' }
          ],
          slot5_keyUserDirectivesVerbatim: [],
          slot6_currentActiveFocus: 'Testing CLI formatting',
          slot7_pendingNextSteps: []
        }
      }
    });

    const line = formatEventLine(compactedEnv);
    expect(line).toContain('context.compacted gen=3');
    expect(line).toContain('tokens=20000->6000');
    expect(line).toContain('saved=14000, -70%');
    expect(line).toContain('ledgerFiles=1');
    expect(line).toContain('ruledOut=1');

    const segSummary = formatSystemSegmentsSummary([
      { id: 'global_static', content: 'static', cacheable: true },
      { id: 'tier0_anchors', content: 'anchors', cacheable: true },
      { id: 'tier2_state_card', content: 'card', cacheable: true },
      { id: 'dynamic_tail', content: 'tail', cacheable: false }
    ]);
    expect(segSummary).toBe(
      'systemSegments=[global_static(cacheable,6c), tier0_anchors(cacheable,7c), tier2_state_card(cacheable,4c), dynamic_tail(volatile,4c)]'
    );
  });

  it('strictly binds vendor API keys per provider dialect and refuses cross-provider fallback (P0-03)', () => {
    expect(
      getCandidateApiKeyEnvVars({ provider: 'openai-compat', dialect: 'deepseek-reasoning' })
    ).toEqual(['DEEPSEEK_API_KEY']);
    expect(
      getCandidateApiKeyEnvVars({ provider: 'openai-compat', dialect: 'qwen-compatible' })
    ).toEqual(['QWEN_API_KEY', 'DASHSCOPE_API_KEY']);
    expect(
      getCandidateApiKeyEnvVars({ provider: 'openai-compat', dialect: 'glm-compatible' })
    ).toEqual(['GLM_API_KEY', 'ZHIPU_API_KEY']);
    expect(
      getCandidateApiKeyEnvVars({ provider: 'openai-compat', dialect: 'minimax-compatible' })
    ).toEqual(['MINIMAX_API_KEY']);
    expect(
      getCandidateApiKeyEnvVars({ provider: 'anthropic', dialect: 'anthropic-messages' })
    ).toEqual(['ANTHROPIC_API_KEY']);
    expect(
      getCandidateApiKeyEnvVars({ provider: 'gemini', dialect: 'gemini-native' })
    ).toEqual(['GEMINI_API_KEY', 'GOOGLE_API_KEY']);
    expect(
      getCandidateApiKeyEnvVars({ provider: 'openai-compat', dialect: 'openai-standard' })
    ).toEqual(['OPENAI_API_KEY']);

    const resolved = resolveApiKeyFromEnv(
      { provider: 'openai-compat', dialect: 'deepseek-reasoning' },
      { env: { DEEPSEEK_API_KEY: 'test-env-deepseek-token' } }
    );
    expect(resolved).toEqual({
      apiKey: 'test-env-deepseek-token',
      envVarName: 'DEEPSEEK_API_KEY'
    });

    // Having only OPENAI_API_KEY MUST NOT leak to DeepSeek, Anthropic, Gemini, or Qwen
    for (const target of [
      { provider: 'openai-compat' as const, dialect: 'deepseek-reasoning' as const, expectedVar: /DEEPSEEK_API_KEY/ },
      { provider: 'anthropic' as const, dialect: 'anthropic-messages' as const, expectedVar: /ANTHROPIC_API_KEY/ },
      { provider: 'gemini' as const, dialect: 'gemini-native' as const, expectedVar: /GEMINI_API_KEY/ },
      { provider: 'openai-compat' as const, dialect: 'qwen-compatible' as const, expectedVar: /QWEN_API_KEY/ }
    ]) {
      expect(() =>
        resolveApiKeyFromEnv(target, { env: { OPENAI_API_KEY: 'fixture-openai-must-not-leak' } })
      ).toThrow(target.expectedVar);
    }

    // createLiveRuntime also fails before any outbound request when matching provider key is absent
    expect(() =>
      createLiveRuntime({
        workspaceRoot: '/workspace/strict-binding',
        modelId: 'deepseek-chat',
        env: { OPENAI_API_KEY: 'fixture-openai-must-not-leak' }
      })
    ).toThrow(/DEEPSEEK_API_KEY/);

    const explicit = resolveApiKeyFromEnv(
      { provider: 'openai-compat', dialect: 'deepseek-reasoning' },
      { apiKeyEnv: 'CUSTOM_GW_KEY', env: { CUSTOM_GW_KEY: 'test-env-custom-token' } }
    );
    expect(explicit).toEqual({
      apiKey: 'test-env-custom-token',
      envVarName: 'CUSTOM_GW_KEY'
    });

    expect(() =>
      resolveApiKeyFromEnv(
        { provider: 'openai-compat', dialect: 'openai-standard' },
        { env: {} }
      )
    ).toThrow(/OPENAI_API_KEY/);
  });

  it('runs --mock offline end-to-end multi-step tool streaming demo with token & event output', async () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    const exitCode = await runCli(
      ['--mock', '--workspace', '/workspace/demo-project', '--prompt', 'Summarize packages'],
      {
        stdout: (chunk) => stdoutChunks.push(chunk),
        stderr: (chunk) => stderrChunks.push(chunk)
      }
    );

    expect(exitCode).toBe(0);
    expect(stderrChunks.join('')).toBe('');

    const output = stdoutChunks.join('');
    expect(output).toContain(getCliBanner());
    expect(output).toContain('run.started');
    expect(output).toContain('turn.llm_request turn=1');
    expect(output).toContain('turn.llm_response turn=1');
    expect(output).toContain('tool.started callId=mock_call_list_1');
    expect(output).toContain('tool.started callId=mock_call_manifest_2');
    expect(output).toContain('tool.approval_required callId=mock_call_write_3');
    expect(output).toContain('run.finished status=completed');
    expect(output).toContain('totalTokens(in=1390');
  });

  it('exposes createHeadlessRuntime factory compatible with custom protocol dependencies', async () => {
    const bundle = createMockRuntimeDependencies({ workspaceRoot: '/workspace/factory-test' });
    const runtime = createHeadlessRuntime(bundle.deps);

    const events: EventEnvelope[] = [];
    for await (const env of runtime.runTurnLoop({
      projectId: 'p1',
      agentId: 'a1',
      runId: 'r1',
      workspaceRoot: '/workspace/factory-test',
      model: bundle.model,
      userPrompt: 'Test factory'
    })) {
      events.push(env);
    }

    expect(events.length).toBeGreaterThan(5);
    expect(events.length).toBe(bundle.recordedEvents.length);
    const terminal = events[events.length - 1]?.payload;
    expect(terminal?.type).toBe('run.finished');
  });

  it('routes OpenAICompatAdapter, AnthropicAdapter, and GeminiAdapter by model.provider and forwards verificationHooks', () => {
    const dummyHook: PostToolVerificationHook = {
      name: 'lint-check',
      shouldRun: () => false,
      run: async () => ({ hookName: 'lint-check', ok: true, diagnostics: '', durationMs: 1 })
    };

    const openaiBundle = createLiveRuntime({
      workspaceRoot: '/workspace/provider-routing',
      modelId: 'gpt-4.1',
      env: { OPENAI_API_KEY: 'test-openai-routing-token' },
      verificationHooks: [dummyHook]
    });
    expect(openaiBundle.deps.provider.family).toBe('openai-compat');
    expect(openaiBundle.apiKeyEnvUsed).toBe('OPENAI_API_KEY');
    expect(openaiBundle.deps.verificationHooks).toEqual([dummyHook]);

    const anthropicBundle = createLiveRuntime({
      workspaceRoot: '/workspace/provider-routing',
      modelId: 'claude-sonnet-4-5',
      env: { ANTHROPIC_API_KEY: 'test-anthropic-routing-token' }
    });
    expect(anthropicBundle.deps.provider.family).toBe('anthropic');
    expect(anthropicBundle.apiKeyEnvUsed).toBe('ANTHROPIC_API_KEY');

    const geminiBundle = createLiveRuntime({
      workspaceRoot: '/workspace/provider-routing',
      modelId: 'gemini-2.5-pro',
      env: { GEMINI_API_KEY: 'test-gemini-routing-token' }
    });
    expect(geminiBundle.deps.provider.family).toBe('gemini');
    expect(geminiBundle.apiKeyEnvUsed).toBe('GEMINI_API_KEY');

    const userWithImages = createEventEnvelope({
      projectId: 'p1',
      agentId: 'a1',
      runId: 'r1',
      seq: 2,
      payload: {
        type: 'message.user',
        turn: 1,
        messageId: 'u_img_1',
        text: 'Check UI',
        attachments: [{ mimeType: 'image/png', dataBase64: 'AAA=' }]
      }
    });
    expect(formatEventLine(userWithImages)).toContain('attachments=1');
  });
});
