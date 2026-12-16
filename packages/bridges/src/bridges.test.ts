import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventEnvelope } from '@fugue/protocol';
import {
  classifyBridgeFailureReason,
  CODEX_BRIDGE_CAPABILITIES,
  CodexBridge,
  createExternalBridge,
  DEFAULT_CODEX_MODEL,
  MACOS_CHATGPT_CODEX_BINARY_PATH,
  OPENCODE_BRIDGE_CAPABILITIES,
  OpenCodeBridge,
  resolveCodexBinaryPath,
  sanitizeBridgeChildEnv,
  selectDynamicReasoningEffort,
  type BridgeDispatchParams,
  type BridgeFetchLike,
  type BridgeFetchRequestInit,
  type ExternalBridgeEngineType,
  type SpawnLike
} from './index.js';

interface MockChildHandle {
  child: ChildProcess;
  stdout: PassThrough;
  stderr: PassThrough;
  emitClose: (code: number | null, signal?: NodeJS.Signals | null) => void;
  emitError: (err: Error) => void;
}

function createMockChildProcess(pid = 42424): MockChildHandle {
  const emitter = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  const mock = Object.assign(emitter, {
    pid,
    stdout,
    stderr,
    stdin: null,
    stdio: [null, stdout, stderr, null, null],
    killed: false,
    kill: () => {
      mock.killed = true;
      return true;
    }
  });

  return {
    child: mock as unknown as ChildProcess,
    stdout,
    stderr,
    emitClose: (code: number | null, signal: NodeJS.Signals | null = null) => {
      stdout.end();
      stderr.end();
      emitter.emit('close', code, signal);
    },
    emitError: (err: Error) => {
      emitter.emit('error', err);
    }
  };
}

function createByteFragmentedSseResponse(fullPayload: string, byteChunkSize: number): Response {
  const bytes = new TextEncoder().encode(fullPayload);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += byteChunkSize) {
        controller.enqueue(bytes.subarray(offset, offset + byteChunkSize));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  });
}

async function collectEnvelopes(stream: AsyncIterable<EventEnvelope>): Promise<EventEnvelope[]> {
  const events: EventEnvelope[] = [];
  for await (const env of stream) {
    events.push(env);
  }
  return events;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('@fugue/bridges OpenCodeBridge', () => {
  it('probes health via public HTTP endpoint with optional auth and returns false on error', async () => {
    const captured: Array<{ url: string; init?: BridgeFetchRequestInit }> = [];
    const okBridge = new OpenCodeBridge({
      baseUrl: 'http://127.0.0.1:4096/',
      healthPath: '/global/health',
      apiKey: 'demo-opencode-token-001',
      authHeaders: { 'X-Client': 'fugue' },
      fetchImpl: async (url, init) => {
        captured.push({ url, init });
        return new Response(JSON.stringify({ healthy: true }), { status: 200 });
      }
    });

    await expect(okBridge.isAvailable()).resolves.toBe(true);
    expect(captured[0]?.url).toBe('http://127.0.0.1:4096/global/health');
    expect(captured[0]?.init?.headers?.Authorization).toBe('Bearer demo-opencode-token-001');
    expect(captured[0]?.init?.headers?.['X-Client']).toBe('fugue');

    const downBridge = new OpenCodeBridge({
      fetchImpl: async () => new Response('Unavailable', { status: 503 })
    });
    await expect(downBridge.isAvailable()).resolves.toBe(false);

    const netFailBridge = new OpenCodeBridge({
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      }
    });
    await expect(netFailBridge.isAvailable()).resolves.toBe(false);
  });

  it('normalizes fragmented SSE events with groupId, initialSeq offset, tool events, usage, and malformed-frame resilience', async () => {
    const capturedRequests: Array<{ url: string; init?: BridgeFetchRequestInit }> = [];

    const ssePayload = [
      ': keep-alive\n\n',
      'data: {not-valid-json-frame\n\n',
      'event: message.part.updated\n',
      'data: {"type":"message.part.updated","properties":{"part":{"type":"reasoning","text":""},"delta":"正在检查项目结构"}}\n\n',
      'event: message.part.updated\n',
      'data: {"type":"message.part.updated","properties":{"part":{"type":"tool","callID":"oc_call_1","tool":"edit_file","state":{"status":"running","input":{"path":"src/app.ts"}}}}}\n\n',
      'event: message.part.updated\n',
      'data: {"type":"message.part.updated","properties":{"part":{"type":"tool","callID":"oc_call_1","tool":"edit_file","state":{"status":"completed","output":"Applied 1 edit","filePath":"src/app.ts","diffPreview":"-old\\n+new","time":{"start":1000,"end":1045}}}}}\n\n',
      'event: message.part.updated\n',
      'data: {"type":"message.part.updated","properties":{"part":{"type":"text","text":""},"delta":"已完成修改。"}} \n\n',
      'event: message.part.updated\n',
      'data: {"type":"message.part.updated","properties":{"part":{"type":"step-finish","reason":"end_turn","tokens":{"input":900,"output":120,"cache":{"read":600,"write":50},"reasoning":40}}}}\n\n',
      'data: {"type":"session.idle"}\n\n'
    ].join('');

    const fetchImpl: BridgeFetchLike = async (url, init) => {
      capturedRequests.push({ url, init });
      return createByteFragmentedSseResponse(ssePayload, 13);
    };

    const bridge = new OpenCodeBridge({
      baseUrl: 'http://127.0.0.1:4096',
      modelId: 'opencode/claude-sonnet',
      fetchImpl
    });

    const params: BridgeDispatchParams = {
      projectId: 'proj_bridge',
      agentId: 'agent_oc_1',
      groupId: 'grp_hybrid',
      runId: 'run_oc_001',
      initialSeq: 40,
      workspaceRoot: '/workspace/demo-proj',
      prompt: 'Fix src/app.ts'
    };

    const events = await collectEnvelopes(bridge.dispatchPrompt(params));

    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]?.url).toBe('http://127.0.0.1:4096/session/prompt');
    expect(capturedRequests[0]?.init?.headers?.['x-opencode-directory']).toBe(
      '/workspace/demo-proj'
    );

    // Every envelope preserves projectId, agentId, groupId, runId and strictly increments from initialSeq + 1 = 41
    expect(events.length).toBe(7);
    for (let i = 0; i < events.length; i += 1) {
      const env = events[i]!;
      expect(env.projectId).toBe('proj_bridge');
      expect(env.agentId).toBe('agent_oc_1');
      expect(env.groupId).toBe('grp_hybrid');
      expect(env.runId).toBe('run_oc_001');
      expect(env.seq).toBe(41 + i);
    }

    expect(events.map((e) => e.payload.type)).toEqual([
      'run.started',
      'message.delta',
      'tool.started',
      'tool.finished',
      'message.delta',
      'turn.llm_response',
      'run.finished'
    ]);

    expect(events[0]?.payload).toEqual({
      type: 'run.started',
      modelId: 'opencode/claude-sonnet',
      workspaceRoot: '/workspace/demo-proj'
    });
    expect(events[1]?.payload).toEqual({
      type: 'message.delta',
      turn: 1,
      channel: 'thinking',
      delta: '正在检查项目结构'
    });
    expect(events[2]?.payload).toEqual({
      type: 'tool.started',
      callId: 'oc_call_1',
      toolName: 'edit_file',
      args: { path: 'src/app.ts' }
    });
    expect(events[3]?.payload).toEqual({
      type: 'tool.finished',
      callId: 'oc_call_1',
      toolName: 'edit_file',
      ok: true,
      outputPreview: 'Applied 1 edit',
      durationMs: 45,
      filePath: 'src/app.ts',
      diffPreview: '-old\n+new'
    });
    expect(events[4]?.payload).toEqual({
      type: 'message.delta',
      turn: 1,
      channel: 'text',
      delta: '已完成修改。'
    });

    const llmResp = events[5]?.payload;
    expect(llmResp?.type).toBe('turn.llm_response');
    if (llmResp?.type === 'turn.llm_response') {
      expect(llmResp.usage).toEqual({
        inputTokens: 900,
        cacheReadTokens: 600,
        cacheWriteTokens: 50,
        outputTokens: 120,
        reasoningTokens: 40
      });
    }

    expect(events[6]?.payload).toEqual({
      type: 'run.finished',
      status: 'completed',
      totalUsage: {
        inputTokens: 900,
        cacheReadTokens: 600,
        cacheWriteTokens: 50,
        outputTokens: 120,
        reasoningTokens: 40
      }
    });
  });

  it('maps HTTP errors to failed run.finished and honors AbortSignal cancellation mid-stream', async () => {
    const errorBridge = new OpenCodeBridge({
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: 'Session unavailable' } }), {
          status: 502,
          headers: { 'content-type': 'application/json' }
        })
    });

    const errEvents = await collectEnvelopes(
      errorBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_err',
        workspaceRoot: '/workspace/demo',
        prompt: 'hello'
      })
    );
    expect(errEvents.map((e) => e.payload.type)).toEqual(['run.started', 'run.finished']);
    const finishErr = errEvents[1]?.payload;
    expect(finishErr?.type).toBe('run.finished');
    if (finishErr?.type === 'run.finished') {
      expect(finishErr.status).toBe('failed');
      expect(finishErr.error).toContain('HTTP 502');
      expect(finishErr.error).toContain('Session unavailable');
    }

    // Streaming abort cancellation test
    const abortController = new AbortController();
    const hangingBridge = new OpenCodeBridge({
      fetchImpl: async () => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"type":"message.delta","delta":"partial"}\n\n')
            );
            setTimeout(() => {
              abortController.abort();
            }, 15);
          }
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        });
      }
    });

    const abortedEvents = await collectEnvelopes(
      hangingBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_abort',
        workspaceRoot: '/workspace/demo',
        prompt: 'long task',
        signal: abortController.signal
      })
    );
    const last = abortedEvents[abortedEvents.length - 1]?.payload;
    expect(last?.type).toBe('run.finished');
    if (last?.type === 'run.finished') {
      expect(last.status).toBe('aborted');
    }

    // Non-streaming application/json fallback
    const jsonBridge = new OpenCodeBridge({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            text: 'Single-shot JSON reply',
            usage: { input_tokens: 100, output_tokens: 25 }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });
    const jsonEvents = await collectEnvelopes(
      jsonBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_json',
        workspaceRoot: '/workspace/demo',
        prompt: 'quick check'
      })
    );
    expect(jsonEvents.map((e) => e.payload.type)).toEqual([
      'run.started',
      'message.delta',
      'turn.llm_response',
      'run.finished'
    ]);
  });

  it('forwards configured model and reasoningEffort on default turns and exposes session accessors', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: BridgeFetchLike = async (_url, init) => {
      capturedBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
      return new Response(
        JSON.stringify({ text: 'ok', usage: { input_tokens: 10, output_tokens: 5 } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const configuredBridge = new OpenCodeBridge({
      baseUrl: 'http://127.0.0.1:4096',
      model: 'opencode/claude-sonnet-4-5',
      reasoningEffort: 'high',
      fetchImpl
    });
    expect(configuredBridge.getBaseUrl()).toBe('http://127.0.0.1:4096');
    expect(configuredBridge.getConfiguredReasoningEffort()).toBe('high');

    // Turn 1: per-run reasoningEffort: 'default' defers to bridge's configured 'high' and forwards configured model
    await collectEnvelopes(
      configuredBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_cfg_1',
        workspaceRoot: '/workspace/demo',
        prompt: 'Analyze repo',
        reasoningEffort: 'default'
      })
    );
    expect(capturedBodies[0]?.model).toBe('opencode/claude-sonnet-4-5');
    expect(capturedBodies[0]?.reasoningEffort).toBe('high');

    // Turn 2: explicit per-run overrides win over bridge defaults
    await collectEnvelopes(
      configuredBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_cfg_2',
        workspaceRoot: '/workspace/demo',
        prompt: 'Quick check',
        model: 'opencode/gpt-5',
        reasoningEffort: 'low'
      })
    );
    expect(capturedBodies[1]?.model).toBe('opencode/gpt-5');
    expect(capturedBodies[1]?.reasoningEffort).toBe('low');

    // Turn 3: unconfigured default bridge omits placeholder model and 'default' effort from POST payload
    const plainBridge = new OpenCodeBridge({ fetchImpl });
    expect(plainBridge.getConfiguredReasoningEffort()).toBe('default');
    await collectEnvelopes(
      plainBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_cfg_3',
        workspaceRoot: '/workspace/demo',
        prompt: 'Plain check',
        reasoningEffort: 'default'
      })
    );
    expect(capturedBodies[2]?.model).toBeUndefined();
    expect(capturedBodies[2]?.reasoningEffort).toBeUndefined();
  });
});

describe('@fugue/bridges CodexBridge', () => {
  it('auto-detects macOS ChatGPT.app Codex binary with correct priority and exposes query accessors', () => {
    // 1. Explicit binaryPath always wins
    expect(
      resolveCodexBinaryPath({
        binaryPath: '/custom/bin/codex',
        env: { FUGUE_CODEX_BIN: '/env/bin/codex' },
        platform: 'darwin',
        existsSyncImpl: () => true
      })
    ).toBe('/custom/bin/codex');

    // 2. FUGUE_CODEX_BIN overrides auto-detection
    expect(
      resolveCodexBinaryPath({
        env: { FUGUE_CODEX_BIN: '/env/bin/codex' },
        platform: 'darwin',
        existsSyncImpl: () => true
      })
    ).toBe('/env/bin/codex');

    // 3. macOS Finder launch auto-detects ChatGPT.app bundled Codex CLI when present
    const macBridge = new CodexBridge({
      env: { FUGUE_CODEX_BIN: '' },
      platform: 'darwin',
      existsSyncImpl: (filePath) => filePath === MACOS_CHATGPT_CODEX_BINARY_PATH
    });
    expect(macBridge.getResolvedBinaryPath()).toBe(MACOS_CHATGPT_CODEX_BINARY_PATH);
    expect(macBridge.getConfiguredModel()).toBe(DEFAULT_CODEX_MODEL);
    expect(macBridge.getConfiguredReasoningEffort()).toBe('default');

    // 4. Falls back to 'codex' on non-darwin or when ChatGPT.app binary is absent
    const linuxBridge = new CodexBridge({
      env: { FUGUE_CODEX_BIN: '' },
      platform: 'linux',
      existsSyncImpl: () => true
    });
    expect(linuxBridge.getResolvedBinaryPath()).toBe('codex');

    const macMissingBridge = new CodexBridge({
      env: { FUGUE_CODEX_BIN: '' },
      platform: 'darwin',
      existsSyncImpl: () => false
    });
    expect(macMissingBridge.getResolvedBinaryPath()).toBe('codex');
  });

  it('selects dynamic reasoning effort (medium / high / max) based on prompt complexity', () => {
    expect(selectDynamicReasoningEffort('Fix typo in README.md')).toBe('medium');
    expect(selectDynamicReasoningEffort('把变量名 foo 重命名为 bar')).toBe('medium');
    expect(selectDynamicReasoningEffort('给 src/index.ts 补个导出')).toBe('medium');

    expect(
      selectDynamicReasoningEffort('Implement AnthropicAdapter with prompt caching and SSE tests')
    ).toBe('high');
    expect(selectDynamicReasoningEffort('新增文件搜索工具并补全单元测试')).toBe('high');

    expect(
      selectDynamicReasoningEffort('设计多 Agent 并发死锁排查与跨层协议全面重构方案')
    ).toBe('max');
    expect(
      selectDynamicReasoningEffort(
        'Perform a deep security audit and major refactor of the distributed deadlock handler'
      )
    ).toBe('max');
  });

  it('supports injectable availabilityCheck and default --version CLI probe', async () => {
    const customBridge = new CodexBridge({
      availabilityCheck: async () => true
    });
    await expect(customBridge.isAvailable()).resolves.toBe(true);

    const probeBridge = new CodexBridge({
      binaryPath: 'codex-custom',
      spawnImpl: (cmd, args) => {
        expect(cmd).toBe('codex-custom');
        expect(args).toEqual(['--version']);
        const handle = createMockChildProcess(11111);
        queueMicrotask(() => handle.emitClose(0));
        return handle.child;
      }
    });
    await expect(probeBridge.isAvailable()).resolves.toBe(true);

    const missingBridge = new CodexBridge({
      spawnImpl: () => {
        const handle = createMockChildProcess(11112);
        queueMicrotask(() => handle.emitError(new Error('spawn codex ENOENT')));
        return handle.child;
      }
    });
    await expect(missingBridge.isAvailable()).resolves.toBe(false);
  });

  it('parses Codex JSONL streams with non-interactive detached spawn, groupId/initialSeq, and malformed line tolerance', async () => {
    const spawnCalls: Array<{ command: string; args: readonly string[]; options: SpawnOptions }> =
      [];

    const spawnImpl: SpawnLike = (command, args, options) => {
      spawnCalls.push({ command, args, options });
      const handle = createMockChildProcess(22222);

      queueMicrotask(() => {
        const payload = [
          '2026-12-14T14:10:00Z WARN codex_core::config: falling back to workspace defaults',
          'Not a JSON banner line from CLI',
          JSON.stringify({ type: 'thread.started', thread_id: 'thr_01' }),
          JSON.stringify({ type: 'turn.started' }),
          JSON.stringify({
            type: 'item.started',
            item: { id: 'cmd_1', type: 'command_execution', command: 'pnpm test' }
          }),
          JSON.stringify({
            type: 'item.completed',
            item: {
              id: 'cmd_1',
              type: 'command_execution',
              command: 'pnpm test',
              exit_code: 0,
              aggregated_output: 'All tests passed'
            }
          }),
          JSON.stringify({
            type: 'item.completed',
            item: {
              id: 'fc_1',
              type: 'file_change',
              status: 'completed',
              changes: [{ path: 'src/fix.ts', kind: 'update' }],
              diff: '-a\n+b'
            }
          }),
          '{broken json line without closing brace',
          JSON.stringify({
            type: 'item.completed',
            item: { id: 'r_1', type: 'reasoning', text: '验证单元测试通过。' }
          }),
          JSON.stringify({
            type: 'item.completed',
            item: { id: 'm_1', type: 'agent_message', text: '已修复并验证完成。' }
          }),
          JSON.stringify({
            type: 'turn.completed',
            usage: {
              input_tokens: 15080,
              cached_input_tokens: 11008,
              cache_write_input_tokens: 120,
              output_tokens: 55,
              reasoning_output_tokens: 18
            }
          })
        ].join('\n');

        // Split into small Buffer slices to verify UTF-8 & line boundary assembly
        const bytes = Buffer.from(payload, 'utf8');
        for (let i = 0; i < bytes.length; i += 19) {
          handle.stdout.write(bytes.subarray(i, i + 19));
        }
        handle.emitClose(0);
      });

      return handle.child;
    };

    const bridge = new CodexBridge({
      binaryPath: 'codex',
      extraArgs: ['--skip-git-repo-check'],
      env: {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        ALL_PROXY: 'socks5://127.0.0.1:7891'
      },
      spawnImpl
    });

    const events = await collectEnvelopes(
      bridge.dispatchPrompt({
        projectId: 'proj_codex',
        agentId: 'agent_codex_1',
        groupId: 'grp_backend',
        runId: 'run_cx_01',
        initialSeq: 10,
        workspaceRoot: '/workspace/demo-codex',
        prompt: 'Run tests and patch src/fix.ts'
      })
    );

    // 1. Verify spawn invocation, managed flags, cwd, detached process group, and preserved proxy + non-interactive env
    expect(spawnCalls).toHaveLength(1);
    const call = spawnCalls[0]!;
    expect(call.command).toBe('codex');
    expect(call.args).toEqual([
      'exec',
      '--json',
      '-m',
      'gpt-6.3-astra',
      '-c',
      'approval_policy="never"',
      '-s',
      'workspace-write',
      '--ephemeral',
      '--skip-git-repo-check',
      'Run tests and patch src/fix.ts'
    ]);
    expect(call.options.cwd).toBe('/workspace/demo-codex');
    expect(call.options.detached).toBe(process.platform !== 'win32');
    expect(call.options.env?.CI).toBe('true');
    expect(call.options.env?.GIT_TERMINAL_PROMPT).toBe('0');
    expect(call.options.env?.npm_config_yes).toBe('true');
    expect(call.options.env?.FORCE_COLOR).toBe('0');
    expect(call.options.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(call.options.env?.ALL_PROXY).toBe('socks5://127.0.0.1:7891');

    // 2. Verify EventEnvelope scoping & monotonic seq starting at 11
    for (let i = 0; i < events.length; i += 1) {
      const env = events[i]!;
      expect(env.projectId).toBe('proj_codex');
      expect(env.agentId).toBe('agent_codex_1');
      expect(env.groupId).toBe('grp_backend');
      expect(env.runId).toBe('run_cx_01');
      expect(env.seq).toBe(11 + i);
    }

    expect(events.map((e) => e.payload.type)).toEqual([
      'run.started',
      'tool.started',
      'tool.finished',
      'tool.started',
      'tool.finished',
      'message.delta',
      'message.delta',
      'turn.llm_response',
      'run.finished'
    ]);

    const fileFinish = events[4]?.payload;
    expect(fileFinish?.type).toBe('tool.finished');
    if (fileFinish?.type === 'tool.finished') {
      expect(fileFinish.toolName).toBe('file_change');
      expect(fileFinish.filePath).toBe('src/fix.ts');
      expect(fileFinish.diffPreview).toBe('-a\n+b');
      expect(fileFinish.ok).toBe(true);
    }

    expect(events[5]?.payload).toEqual({
      type: 'message.delta',
      turn: 1,
      channel: 'thinking',
      delta: '验证单元测试通过。'
    });
    expect(events[6]?.payload).toEqual({
      type: 'message.delta',
      turn: 1,
      channel: 'text',
      delta: '已修复并验证完成。'
    });

    expect(events[8]?.payload).toEqual({
      type: 'run.finished',
      status: 'completed',
      totalUsage: {
        inputTokens: 15080,
        cacheReadTokens: 11008,
        cacheWriteTokens: 120,
        outputTokens: 55,
        reasoningTokens: 18
      }
    });
  });

  it('classifies quota exhaustion, rate limits, and unavailability, and tracks isQuotaExhausted() / resetQuotaStatus()', async () => {
    expect(classifyBridgeFailureReason("You've hit your weekly usage limit. Try again in 2 days.")).toBe(
      'quota_exhausted'
    );
    expect(classifyBridgeFailureReason('Error 429: insufficient_quota exceeded')).toBe(
      'quota_exhausted'
    );
    expect(classifyBridgeFailureReason('Usage limit reached for gpt-6.3-astra')).toBe(
      'quota_exhausted'
    );
    expect(classifyBridgeFailureReason('HTTP 429 Too Many Requests: rate limit exceeded')).toBe(
      'rate_limited'
    );
    expect(classifyBridgeFailureReason('spawn codex ENOENT')).toBe('unavailable');
    expect(classifyBridgeFailureReason('401 Unauthorized: user not logged in')).toBe('unavailable');
    expect(classifyBridgeFailureReason('SyntaxError: unexpected token')).toBe('error');

    let invocationCount = 0;
    const bridge = new CodexBridge({
      binaryPath: 'codex',
      reasoningEffort: 'default',
      spawnImpl: () => {
        invocationCount += 1;
        const handle = createMockChildProcess(88800 + invocationCount);
        queueMicrotask(() => {
          if (invocationCount === 1) {
            handle.stdout.write(
              `${JSON.stringify({
                type: 'turn.failed',
                error: { message: 'Weekly usage limit reached. Try again in 3 days.' }
              })}\n`
            );
            handle.emitClose(1);
          } else {
            handle.stdout.write(
              `${JSON.stringify({
                type: 'item.completed',
                item: { id: 'm1', type: 'agent_message', text: 'Recovered after reset' }
              })}\n`
            );
            handle.emitClose(0);
          }
        });
        return handle.child;
      }
    });

    expect(bridge.isQuotaExhausted()).toBe(false);

    // 1st run hits weekly quota exhaustion -> sets isQuotaExhausted() & prefixes [BRIDGE_FALLBACK:quota_exhausted]
    const firstEvents = await collectEnvelopes(
      bridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_quota_1',
        workspaceRoot: '/workspace/demo',
        prompt: 'Fix typo in README.md'
      })
    );
    expect(bridge.isQuotaExhausted()).toBe(true);
    const firstFinish = firstEvents[firstEvents.length - 1]?.payload;
    expect(firstFinish?.type).toBe('run.finished');
    if (firstFinish?.type === 'run.finished') {
      expect(firstFinish.status).toBe('failed');
      expect(firstFinish.error).toMatch(/^\[BRIDGE_FALLBACK:quota_exhausted\] /);
    }

    // 2nd run while exhausted short-circuits without spawning a doomed subprocess
    const blockedEvents = await collectEnvelopes(
      bridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_quota_2',
        workspaceRoot: '/workspace/demo',
        prompt: 'Another task'
      })
    );
    expect(invocationCount).toBe(1);
    const blockedFinish = blockedEvents[blockedEvents.length - 1]?.payload;
    expect(blockedFinish?.type).toBe('run.finished');
    if (blockedFinish?.type === 'run.finished') {
      expect(blockedFinish.status).toBe('failed');
      expect(blockedFinish.error).toMatch(/^\[BRIDGE_FALLBACK:quota_exhausted\] /);
    }

    // After resetQuotaStatus(), bridge resumes normal execution
    bridge.resetQuotaStatus();
    expect(bridge.isQuotaExhausted()).toBe(false);

    const recoveredEvents = await collectEnvelopes(
      bridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_quota_3',
        workspaceRoot: '/workspace/demo',
        prompt: 'Fix typo in README.md'
      })
    );
    expect(invocationCount).toBe(2);
    expect(bridge.isQuotaExhausted()).toBe(false);
    expect(recoveredEvents[recoveredEvents.length - 1]?.payload).toMatchObject({
      type: 'run.finished',
      status: 'completed'
    });
  });

  it('kills entire POSIX process group (-pid, SIGKILL) on AbortSignal and timeout, and maps non-zero exit codes to failed', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true as const);
    const abortController = new AbortController();

    const abortBridge = new CodexBridge({
      spawnImpl: () => {
        const handle = createMockChildProcess(55555);
        setTimeout(() => {
          abortController.abort();
        }, 15);
        return handle.child;
      }
    });

    const abortedEvents = await collectEnvelopes(
      abortBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_cx_abort',
        workspaceRoot: '/workspace/demo',
        prompt: 'sleep forever',
        signal: abortController.signal
      })
    );

    if (process.platform !== 'win32') {
      expect(killSpy).toHaveBeenCalledWith(-55555, 'SIGKILL');
    }

    const abortLast = abortedEvents[abortedEvents.length - 1]?.payload;
    expect(abortLast?.type).toBe('run.finished');
    if (abortLast?.type === 'run.finished') {
      expect(abortLast.status).toBe('aborted');
    }

    // Non-zero exit code with stderr diagnostics
    const failBridge = new CodexBridge({
      spawnImpl: () => {
        const handle = createMockChildProcess(55556);
        queueMicrotask(() => {
          handle.stderr.write('Authentication required: run codex login');
          handle.emitClose(2);
        });
        return handle.child;
      }
    });

    const failEvents = await collectEnvelopes(
      failBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_cx_fail',
        workspaceRoot: '/workspace/demo',
        prompt: 'hello'
      })
    );
    const failLast = failEvents[failEvents.length - 1]?.payload;
    expect(failLast?.type).toBe('run.finished');
    if (failLast?.type === 'run.finished') {
      expect(failLast.status).toBe('failed');
      expect(failLast.error).toMatch(/^\[BRIDGE_FALLBACK:unavailable\] /);
      expect(failLast.error).toContain('exited with code 2');
      expect(failLast.error).toContain('Authentication required');
    }

    // Timeout triggers process-group termination and emits failed run.finished
    const killedPids: Array<number | undefined> = [];
    const timeoutBridge = new CodexBridge({
      timeoutMs: 25,
      killProcessGroupImpl: (pid) => {
        killedPids.push(pid);
      },
      spawnImpl: () => createMockChildProcess(77777).child
    });

    const timeoutEvents = await collectEnvelopes(
      timeoutBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_cx_timeout',
        workspaceRoot: '/workspace/demo',
        prompt: 'hang forever'
      })
    );
    expect(killedPids).toEqual([77777]);
    const timeoutLast = timeoutEvents[timeoutEvents.length - 1]?.payload;
    expect(timeoutLast?.type).toBe('run.finished');
    if (timeoutLast?.type === 'run.finished') {
      expect(timeoutLast.status).toBe('failed');
      expect(timeoutLast.error).toContain('timed out');
    }
  });

  it('supports per-turn dynamic model and reasoningEffort overrides on dispatchPrompt', async () => {
    const capturedArgs: Array<readonly string[]> = [];

    const spawnImpl: SpawnLike = (_cmd, args) => {
      capturedArgs.push(args);
      const handle = createMockChildProcess(66000 + capturedArgs.length);
      queueMicrotask(() => {
        handle.stdout.write(
          `${JSON.stringify({
            type: 'item.completed',
            item: { id: 'm_override', type: 'agent_message', text: 'Done.' }
          })}\n`
        );
        handle.emitClose(0);
      });
      return handle.child;
    };

    // Instance defaults to reasoningEffort: 'default' and model: 'gpt-6.3-astra'
    const defaultBridge = new CodexBridge({
      binaryPath: 'codex',
      reasoningEffort: 'default',
      spawnImpl
    });

    // Turn 1: override reasoningEffort to 'max' and model to 'gpt-6.3-pro' on a trivial typo prompt
    const turn1Events = await collectEnvelopes(
      defaultBridge.dispatchPrompt({
        projectId: 'proj_dyn',
        agentId: 'agent_dyn',
        runId: 'run_dyn_1',
        workspaceRoot: '/workspace/demo',
        prompt: 'Fix typo in README.md',
        model: 'gpt-6.3-pro',
        reasoningEffort: 'max'
      })
    );

    expect(turn1Events[0]?.payload).toEqual({
      type: 'run.started',
      modelId: 'gpt-6.3-pro',
      workspaceRoot: '/workspace/demo'
    });
    const turn1Args = capturedArgs[0] ?? [];
    expect(turn1Args).toContain('-m');
    expect(turn1Args[turn1Args.indexOf('-m') + 1]).toBe('gpt-6.3-pro');
    expect(turn1Args).toContain('model_reasoning_effort="max"');

    // Turn 2: per-run 'default' defers to instance's configured 'low' reasoning effort
    const fixedLowBridge = new CodexBridge({
      binaryPath: 'codex',
      reasoningEffort: 'low',
      spawnImpl
    });
    await collectEnvelopes(
      fixedLowBridge.dispatchPrompt({
        projectId: 'proj_dyn',
        agentId: 'agent_dyn',
        runId: 'run_dyn_2',
        workspaceRoot: '/workspace/demo',
        prompt: 'Implement new streaming RPC endpoint with unit tests',
        reasoningEffort: 'default'
      })
    );
    const turn2Args = capturedArgs[1] ?? [];
    expect(turn2Args).toContain('model_reasoning_effort="low"');
    expect(turn2Args[turn2Args.indexOf('-m') + 1]).toBe(DEFAULT_CODEX_MODEL);

    // Turn 3: when both bridge and per-run effort are 'default', omit model_reasoning_effort
    await collectEnvelopes(
      defaultBridge.dispatchPrompt({
        projectId: 'proj_dyn',
        agentId: 'agent_dyn',
        runId: 'run_dyn_3',
        workspaceRoot: '/workspace/demo',
        prompt: 'Summarize recent changes',
        reasoningEffort: 'default'
      })
    );
    const turn3Args = capturedArgs[2] ?? [];
    expect(turn3Args.some((arg) => arg.startsWith('model_reasoning_effort='))).toBe(false);
    expect(turn3Args[turn3Args.indexOf('-m') + 1]).toBe(DEFAULT_CODEX_MODEL);
  });
});

describe('@fugue/bridges createExternalBridge factory', () => {
  it('routes engineType to OpenCodeBridge or CodexBridge via positional and object inputs', () => {
    const oc1 = createExternalBridge('bridge:opencode', { baseUrl: 'http://127.0.0.1:4096' });
    expect(oc1).toBeInstanceOf(OpenCodeBridge);
    expect(oc1.engineType).toBe('bridge:opencode');

    const cx1 = createExternalBridge('bridge:codex', { binaryPath: 'codex' });
    expect(cx1).toBeInstanceOf(CodexBridge);
    expect(cx1.engineType).toBe('bridge:codex');

    const dynamicType: ExternalBridgeEngineType = 'bridge:opencode';
    const oc2 = createExternalBridge(dynamicType);
    expect(oc2).toBeInstanceOf(OpenCodeBridge);

    const cx2 = createExternalBridge({ engineType: 'bridge:codex', modelId: 'codex-o3' });
    expect(cx2).toBeInstanceOf(CodexBridge);
  });

  it('declares honest BridgeRuntimeCapabilities, maps permissionMode safely, and strips FUGUE_*/ELECTRON_* child env (P1-17, SEC-01)', async () => {
    const capturedSpawns: Array<{ args: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
    const spawnImpl: SpawnLike = (_cmd, args, opts) => {
      capturedSpawns.push({ args, env: opts.env });
      const handle = createMockChildProcess(55001);
      queueMicrotask(() => {
        handle.stdout.write(`${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } })}\n`);
        handle.stdout.end();
        handle.emitClose(0, null);
      });
      return handle.child;
    };

    const prevVault = process.env.FUGUE_VAULT_KEY;
    const prevDaemon = process.env.FUGUE_DAEMON_TOKEN;
    const prevElectron = process.env.ELECTRON_RUN_AS_NODE;
    process.env.FUGUE_VAULT_KEY = 'fixture-secret-vault';
    process.env.FUGUE_DAEMON_TOKEN = 'fixture-secret-daemon';
    process.env.ELECTRON_RUN_AS_NODE = '1';

    try {
      const codex = new CodexBridge({
        binaryPath: 'codex',
        spawnImpl,
        env: {
          HTTPS_PROXY: 'http://127.0.0.1:7890',
          FUGUE_INJECTED_TEST: 'must-strip',
          ELECTRON_CUSTOM_FLAG: 'must-strip'
        }
      });

      expect(codex.capabilities).toEqual(CODEX_BRIDGE_CAPABILITIES);
      expect(codex.capabilities.supportsInteractiveApproval).toBe(false);

      // permissionMode: 'ask' -> read-only sandbox + on-request approval (never silent workspace-write/never!)
      for await (const _env of codex.dispatchPrompt({
        projectId: 'proj_p',
        agentId: 'agent_p',
        runId: 'run_ask',
        workspaceRoot: '/workspace/demo',
        prompt: 'Inspect repo',
        permissionMode: 'ask'
      })) {
        // drain
      }

      const askSpawn = capturedSpawns[0]!;
      expect(askSpawn.args).toContain('approval_policy="on-request"');
      expect(askSpawn.args[askSpawn.args.indexOf('-s') + 1]).toBe('read-only');
      // SEC-01: FUGUE_* and ELECTRON_* stripped while proxy preserved
      expect(askSpawn.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
      expect(askSpawn.env?.FUGUE_VAULT_KEY).toBeUndefined();
      expect(askSpawn.env?.FUGUE_DAEMON_TOKEN).toBeUndefined();
      expect(askSpawn.env?.FUGUE_INJECTED_TEST).toBeUndefined();
      expect(askSpawn.env?.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect(askSpawn.env?.ELECTRON_CUSTOM_FLAG).toBeUndefined();

      // permissionMode: 'full_auto' -> danger-full-access + never
      for await (const _env of codex.dispatchPrompt({
        projectId: 'proj_p',
        agentId: 'agent_p',
        runId: 'run_full',
        workspaceRoot: '/workspace/demo',
        prompt: 'Fix build',
        permissionMode: 'full_auto'
      })) {
        // drain
      }
      const fullSpawn = capturedSpawns[1]!;
      expect(fullSpawn.args).toContain('approval_policy="never"');
      expect(fullSpawn.args[fullSpawn.args.indexOf('-s') + 1]).toBe('danger-full-access');
    } finally {
      if (prevVault === undefined) delete process.env.FUGUE_VAULT_KEY;
      else process.env.FUGUE_VAULT_KEY = prevVault;
      if (prevDaemon === undefined) delete process.env.FUGUE_DAEMON_TOKEN;
      else process.env.FUGUE_DAEMON_TOKEN = prevDaemon;
      if (prevElectron === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = prevElectron;
    }

    // OpenCodeBridge capabilities & permissionMode mapping
    const sentBodies: Array<Record<string, unknown>> = [];
    const oc = new OpenCodeBridge({
      baseUrl: 'http://127.0.0.1:4096',
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return new Response(
          'data: {"type":"message.delta","channel":"text","delta":"ok"}\n\ndata: [DONE]\n\n',
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' }
          }
        );
      }
    });
    expect(oc.capabilities).toEqual(OPENCODE_BRIDGE_CAPABILITIES);
    expect(oc.capabilities.supportsInteractiveApproval).toBe(false);

    for await (const _env of oc.dispatchPrompt({
      projectId: 'proj_oc',
      agentId: 'agent_oc',
      runId: 'run_oc_ask',
      workspaceRoot: '/workspace/demo',
      prompt: 'Audit files',
      permissionMode: 'ask'
    })) {
      // drain
    }
    expect(sentBodies[0]?.permissionMode).toBe('ask');
    expect(sentBodies[0]?.approvalPolicy).toBe('read_only');
    expect(sentBodies[0]?.allowMutations).toBe(false);

    const sanitized = sanitizeBridgeChildEnv({
      PATH: '/usr/bin',
      FUGUE_VAULT_KEY: 'fixture-x',
      ELECTRON_RUN_AS_NODE: '1'
    });
    expect(sanitized.PATH).toBe('/usr/bin');
    expect(sanitized.FUGUE_VAULT_KEY).toBeUndefined();
    expect(sanitized.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});
