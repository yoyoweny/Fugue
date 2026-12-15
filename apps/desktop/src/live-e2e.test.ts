import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTO_CHECK_INTERVAL_MS,
  GENERAL_PROJECT_ID,
  WorkbenchStore,
  syncNativeMenuLocale,
  type UpdaterClient,
  type WorkbenchState
} from './index';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..', '..');
const BUILT_DAEMON_ENTRY = path.resolve(REPO_ROOT, 'packages/orchestrator/dist/daemon-main.js');
const BUNDLED_DAEMON_ENTRY = path.resolve(REPO_ROOT, 'apps/desktop/src-tauri/resources/daemon.mjs');

// Avoid triggering secret hygiene regex (sk-[A-Za-z0-9]{20,}) with static literals.
const VALID_DS_KEY = ['sk', 'demo', 'deepseek', 'live', '9001'].join('-');
const INVALID_DS_KEY = ['sk', 'bad0', 'deadbeef', '1234', '5678'].join('-');
const ECHOED_401_FRAGMENT = `${'sk'}-${'deadbeef'.repeat(4)}`;
const OTHER_LEGACY_KEY = ['sk', 'legacy', 'other', '0000', '7777'].join('-');

interface CapturedUpstreamRequest {
  method: string;
  url: string;
  authorization?: string;
  body?: Record<string, unknown>;
}

type UpstreamChatHandler = (
  req: CapturedUpstreamRequest,
  callIndex: number,
  res: ServerResponse
) => void | Promise<void>;

interface MockUpstreamServer {
  rootUrl: string;
  baseUrl: string;
  requests: CapturedUpstreamRequest[];
  chatRequests: CapturedUpstreamRequest[];
  anthropicRequests: CapturedUpstreamRequest[];
  setChatHandler(handler: UpstreamChatHandler): void;
  setAnthropicHandler(handler: UpstreamChatHandler): void;
  setModelsHandler(
    handler: (req: CapturedUpstreamRequest, res: ServerResponse) => void | Promise<void>
  ): void;
  close(): Promise<void>;
}

function writeSseChunks(res: ServerResponse, chunks: readonly string[]): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache'
  });
  for (const chunk of chunks) {
    res.write(chunk);
  }
  res.end();
}

function makeChatSsePayload(options: {
  thinking?: string[];
  text?: string[];
  toolCalls?: Array<{ callId: string; name: string; args: Record<string, unknown> }>;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}): string[] {
  const frames: string[] = [];
  for (const chunk of options.thinking ?? []) {
    frames.push(
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: { reasoning_content: chunk }, finish_reason: null }]
      })}\n\n`
    );
  }
  for (const chunk of options.text ?? []) {
    frames.push(
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }]
      })}\n\n`
    );
  }
  if (options.toolCalls && options.toolCalls.length > 0) {
    options.toolCalls.forEach((tc, index) => {
      frames.push(
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index,
                    id: tc.callId,
                    type: 'function',
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) }
                  }
                ]
              },
              finish_reason: null
            }
          ]
        })}\n\n`
      );
    });
    frames.push(
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
      })}\n\n`
    );
  } else {
    frames.push(
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
      })}\n\n`
    );
  }
  frames.push(
    `data: ${JSON.stringify({
      choices: [],
      usage: {
        prompt_tokens: options.inputTokens ?? 240,
        completion_tokens: options.outputTokens ?? 60,
        prompt_tokens_details: { cached_tokens: 120 },
        completion_tokens_details: { reasoning_tokens: options.reasoningTokens ?? 20 }
      }
    })}\n\n`
  );
  frames.push('data: [DONE]\n\n');
  return frames;
}

function readHttpBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function writeAnthropicSse(
  res: ServerResponse,
  options: {
    thinking?: string;
    thinkingSignature?: string;
    text?: string;
    toolCalls?: Array<{ callId: string; name: string; args: Record<string, unknown> }>;
    inputTokens?: number;
    outputTokens?: number;
  }
): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });
  const send = (event: string, data: Record<string, unknown>) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  send('message_start', {
    type: 'message_start',
    message: {
      id: 'msg_mock_1',
      type: 'message',
      role: 'assistant',
      usage: { input_tokens: options.inputTokens ?? 220, output_tokens: 0 }
    }
  });
  let idx = 0;
  if (options.thinking) {
    send('content_block_start', {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'thinking', thinking: '' }
    });
    send('content_block_delta', {
      type: 'content_block_delta',
      index: idx,
      delta: { type: 'thinking_delta', thinking: options.thinking }
    });
    if (options.thinkingSignature) {
      send('content_block_delta', {
        type: 'content_block_delta',
        index: idx,
        delta: { type: 'signature_delta', signature: options.thinkingSignature }
      });
    }
    send('content_block_stop', { type: 'content_block_stop', index: idx });
    idx += 1;
  }
  if (options.text) {
    send('content_block_start', {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'text', text: '' }
    });
    send('content_block_delta', {
      type: 'content_block_delta',
      index: idx,
      delta: { type: 'text_delta', text: options.text }
    });
    send('content_block_stop', { type: 'content_block_stop', index: idx });
    idx += 1;
  }
  if (options.toolCalls) {
    for (const tc of options.toolCalls) {
      send('content_block_start', {
        type: 'content_block_start',
        index: idx,
        content_block: { type: 'tool_use', id: tc.callId, name: tc.name, input: {} }
      });
      send('content_block_delta', {
        type: 'content_block_delta',
        index: idx,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(tc.args) }
      });
      send('content_block_stop', { type: 'content_block_stop', index: idx });
      idx += 1;
    }
  }
  send('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: options.toolCalls && options.toolCalls.length > 0 ? 'tool_use' : 'end_turn' },
    usage: { output_tokens: options.outputTokens ?? 45 }
  });
  send('message_stop', { type: 'message_stop' });
  res.end();
}

async function startMockUpstreamServer(): Promise<MockUpstreamServer> {
  const requests: CapturedUpstreamRequest[] = [];
  const chatRequests: CapturedUpstreamRequest[] = [];
  const anthropicRequests: CapturedUpstreamRequest[] = [];
  let chatCallIndex = 0;
  let anthropicCallIndex = 0;

  let modelsHandler: (req: CapturedUpstreamRequest, res: ServerResponse) => void | Promise<void> = (
    req,
    res
  ) => {
    if (req.authorization !== `Bearer ${VALID_DS_KEY}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message: `Incorrect API key provided: ${ECHOED_401_FRAGMENT}. You can find your API key in dashboard.`
          }
        })
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        object: 'list',
        data: [
          {
            id: 'deepseek-flash',
            object: 'model',
            owned_by: 'deepseek',
            name: 'DeepSeek-V4.1-Flash',
            context_window: 1_048_576,
            max_output_tokens: 393_216,
            effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' }
          },
          {
            id: 'deepseek-v4-pro',
            object: 'model',
            owned_by: 'deepseek',
            name: 'DeepSeek-V4-Pro',
            context_window: 1_048_576,
            max_output_tokens: 393_216,
            effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' }
          },
          {
            id: 'deepseek-128k-lite',
            object: 'model',
            owned_by: 'deepseek',
            name: 'DeepSeek 128K Lite',
            context_window: 128_000,
            max_output_tokens: 8_192
          },
          {
            id: 'text-embedding-3-small',
            object: 'model',
            owned_by: 'deepseek'
          }
        ]
      })
    );
  };

  let chatHandler: UpstreamChatHandler = (_req, idx, res) => {
    writeSseChunks(
      res,
      makeChatSsePayload({
        thinking: [`Thought for call #${idx + 1}.`],
        text: [`Reply for call #${idx + 1}.`]
      })
    );
  };

  let anthropicHandler: UpstreamChatHandler = (_req, idx, res) => {
    writeAnthropicSse(res, {
      thinking: `Anthropic thought #${idx + 1}`,
      thinkingSignature: `sig_anth_${idx + 1}`,
      text: `Anthropic reply #${idx + 1}`
    });
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const rawBody = req.method === 'POST' ? await readHttpBody(req) : '';
      let parsedBody: Record<string, unknown> | undefined;
      if (rawBody.trim().length > 0) {
        try {
          parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          parsedBody = undefined;
        }
      }
      const captured: CapturedUpstreamRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        authorization:
          typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
        body: parsedBody
      };
      requests.push(captured);

      if (captured.method === 'GET' && captured.url.split('?')[0]?.endsWith('/models')) {
        await modelsHandler(captured, res);
        return;
      }
      if (captured.method === 'POST' && captured.url.endsWith('/chat/completions')) {
        chatRequests.push(captured);
        const idx = chatCallIndex++;
        await chatHandler(captured, idx, res);
        return;
      }
      if (captured.method === 'POST' && captured.url.endsWith('/messages')) {
        anthropicRequests.push(captured);
        const idx = anthropicCallIndex++;
        await anthropicHandler(captured, idx, res);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Unhandled mock path ${captured.method} ${captured.url}` }));
    })();
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Unexpected mock server address'));
        return;
      }
      resolve((addr as AddressInfo).port);
    });
  });

  return {
    rootUrl: `http://127.0.0.1:${port}`,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    chatRequests,
    anthropicRequests,
    setChatHandler(handler) {
      chatHandler = handler;
    },
    setAnthropicHandler(handler) {
      anthropicHandler = handler;
    },
    setModelsHandler(handler) {
      modelsHandler = handler;
    },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  };
}

interface SpawnedDaemonHandle {
  child: ChildProcess;
  port: number;
  baseUrl: string;
  token: string;
  dataDir: string;
  stopGracefully(): Promise<number | null>;
}

function resolveDaemonScriptPath(): string {
  if (existsSync(BUILT_DAEMON_ENTRY)) {
    return BUILT_DAEMON_ENTRY;
  }
  if (existsSync(BUNDLED_DAEMON_ENTRY)) {
    return BUNDLED_DAEMON_ENTRY;
  }
  throw new Error(
    `Daemon entrypoint not found. Run pnpm build first (checked ${BUILT_DAEMON_ENTRY} and ${BUNDLED_DAEMON_ENTRY}).`
  );
}

async function spawnRealDaemon(dataDir: string, entryPath = resolveDaemonScriptPath()): Promise<SpawnedDaemonHandle> {
  const token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [entryPath], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? tmpdir(),
      FUGUE_DATA_DIR: dataDir,
      FUGUE_DAEMON_TOKEN: token,
      FUGUE_DAEMON_PORT: '0',
      FUGUE_ALLOWED_ORIGINS: 'tauri://localhost,http://127.0.0.1:5173'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderrBuf = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderrBuf += chunk;
  });

  const port = await new Promise<number>((resolve, reject) => {
    let stdoutBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for daemon handshake beacon. stderr=${stderrBuf}`));
    }, 10_000);

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Daemon exited before emitting beacon (code=${String(code)}, signal=${String(signal)}). stderr=${stderrBuf}`
        )
      );
    };

    child.once('exit', onExit);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
          continue;
        }
        try {
          const beacon = JSON.parse(trimmed) as { port?: number; status?: string };
          if (beacon.status === 'ready' && typeof beacon.port === 'number' && beacon.port > 0) {
            clearTimeout(timer);
            child.removeListener('exit', onExit);
            resolve(beacon.port);
            return;
          }
        } catch {
          // Ignore non-JSON stdout lines.
        }
      }
    });
  });

  let stopped = false;
  const stopGracefully = async (): Promise<number | null> => {
    if (stopped || child.exitCode !== null || child.signalCode !== null) {
      stopped = true;
      return child.exitCode;
    }
    stopped = true;
    const exitPromise = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });
    child.kill('SIGTERM');
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 4_000));
    const outcome = await Promise.race([exitPromise, timeout]);
    if (outcome === 'timeout') {
      child.kill('SIGKILL');
      return exitPromise;
    }
    return outcome;
  };

  return {
    child,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    dataDir,
    stopGracefully
  };
}

async function waitForState(
  store: WorkbenchStore,
  predicate: (state: WorkbenchState) => boolean,
  label: string,
  timeoutMs = 10_000
): Promise<WorkbenchState> {
  const initial = store.getSnapshot();
  if (predicate(initial)) {
    return initial;
  }
  return new Promise<WorkbenchState>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsub();
      const snap = store.getSnapshot();
      reject(
        new Error(
          `Timed out waiting for "${label}" after ${timeoutMs}ms. mode=${snap.connectionMode} stream=${snap.streamStatus} activeAgent=${snap.activeAgentId} messages=${JSON.stringify(
            snap.messages.map((m) => ({
              id: m.id,
              role: m.role,
              kind: m.kind,
              runId: m.runId,
              turn: m.turn,
              streaming: m.streaming,
              text: m.text.slice(0, 80)
            }))
          )}`
        )
      );
    }, timeoutMs);

    const unsub = store.subscribe(() => {
      const current = store.getSnapshot();
      if (!settled && predicate(current)) {
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(current);
      }
    });
  });
}

async function connectLiveStore(
  daemon: SpawnedDaemonHandle,
  options?: { onRestartDaemon?: () => Promise<SpawnedDaemonHandle> }
): Promise<WorkbenchStore> {
  let current = daemon;
  (globalThis as unknown as { window?: unknown }).window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string) => {
        if (cmd === 'get_daemon_connection') {
          return {
            port: current.port,
            daemonToken: current.token,
            baseUrl: current.baseUrl
          };
        }
        if (cmd === 'restart_daemon' && options?.onRestartDaemon) {
          current = await options.onRestartDaemon();
          return {
            port: current.port,
            daemonToken: current.token,
            baseUrl: current.baseUrl
          };
        }
        throw new Error(`Unexpected Tauri IPC command in live E2E test: ${cmd}`);
      }
    }
  };
  const store = new WorkbenchStore();
  // Tauri cold start must never flash demo projects before bootstrap() resolves.
  expect(store.getSnapshot().connectionMode).toBe('connecting');
  expect(store.getSnapshot().projects).toHaveLength(0);
  await store.bootstrap();
  expect(store.getSnapshot().connectionMode, store.getSnapshot().connectionNote).toBe('live');
  await waitForState(store, (s) => s.streamStatus === 'connected', 'SSE connected');
  return store;
}

async function waitForTurnComplete(
  store: WorkbenchStore,
  agentId: string,
  expectedMinMessages: number
): Promise<WorkbenchState> {
  return waitForState(
    store,
    (s) => {
      const agent = s.agents.find((a) => a.agentId === agentId);
      const msgs = s.messages.filter((m) => m.agentId === agentId);
      return (
        agent?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentId] &&
        msgs.length >= expectedMinMessages &&
        msgs.every((m) => !m.streaming)
      );
    },
    `turn complete (agent=${agentId}, minMessages=${expectedMinMessages})`
  );
}

describe(
  'Real-Flow Live E2E Regression Suite (WorkbenchStore <-> Real Loopback Daemon <-> Mock Upstream HTTP)',
  { timeout: 20_000 },
  () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    delete (globalThis as unknown as { window?: unknown }).window;
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    return dir;
  }

  async function setupLiveEnv() {
    const dataDir = await makeTempDir('fugue-live-e2e-data-');
    const upstream = await startMockUpstreamServer();
    cleanups.push(() => upstream.close());
    const daemon = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon.stopGracefully();
    });
    const store = await connectLiveStore(daemon);
    cleanups.push(() => store.dispose());
    return { dataDir, upstream, daemon, store };
  }

  async function enableDeepSeekFlash(store: WorkbenchStore, upstream: MockUpstreamServer) {
    const fetched = await store.fetchProviderModels(
      'openai-compat',
      VALID_DS_KEY,
      upstream.baseUrl,
      'deepseek'
    );
    expect(fetched.source).toBe('remote');
    const flash = fetched.models.find((m) => m.id === 'deepseek-flash');
    expect(flash).toBeDefined();
    await store.updateModelConfig({
      modelId: 'deepseek-flash',
      displayName: flash!.displayName,
      provider: 'openai-compat',
      providerId: 'deepseek',
      dialect: 'deepseek-reasoning',
      enabled: true,
      maxContextWindow: flash!.maxContextWindow,
      effectiveContextLimit: flash!.effectiveContextLimit,
      maxOutputTokens: flash!.maxOutputTokens,
      trustDomain: 'public_cloud',
      baseUrl: upstream.baseUrl,
      thinkingSupport: flash!.thinkingSupport,
      supportedReasoningEfforts: flash!.supportedReasoningEfforts,
      defaultReasoningEffort: flash!.defaultReasoningEffort
    });
  }

  it('E2E-01: streams 4 sequential multi-turn replies into 8 distinct alternating bubbles with isolated thinking/text and 4 inspector turns', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const scriptedReplies = [
      { thinking: ['分析问候意图'], text: ['你好！', '我是 DeepSeek-V4.1-Flash。'] },
      { thinking: ['核对系统提示中的模型标识'], text: ['你当前使用的是 DeepSeek-V4.1-Flash (deepseek-flash)。'] },
      { thinking: ['确认用户想看简明答复'], text: ['简短版：DeepSeek-V4.1-Flash。'] },
      { thinking: ['直接报出模型名称'], text: ['DeepSeek-V4.1-Flash（模型 ID：deepseek-flash）。'] }
    ];
    upstream.setChatHandler((_req, idx, res) => {
      const reply = scriptedReplies[idx] ?? { thinking: ['ok'], text: ['ok'] };
      writeSseChunks(
        res,
        makeChatSsePayload({
          thinking: reply.thinking,
          text: reply.text,
          inputTokens: 200 + idx * 50,
          outputTokens: 40 + idx * 10,
          reasoningTokens: 15 + idx * 5
        })
      );
    });

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;
    expect(agentId).toBeTruthy();

    const prompts = [
      '你好',
      '你现在是什么模型？',
      '？',
      '你直接告诉我我现在用的是什么模型就行'
    ];

    for (let i = 0; i < prompts.length; i += 1) {
      await store.sendPrompt(prompts[i]!);
      await waitForTurnComplete(store, agentId, (i + 1) * 2);
    }

    const snap = store.getSnapshot();
    const msgs = snap.messages.filter((m) => m.agentId === agentId);
    expect(msgs).toHaveLength(8);
    expect(msgs.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant'
    ]);

    const userMsgs = msgs.filter((m) => m.role === 'user');
    const asstMsgs = msgs.filter((m) => m.role === 'assistant');
    expect(userMsgs.map((m) => m.text)).toEqual(prompts);
    expect(asstMsgs.map((m) => m.text)).toEqual([
      '你好！我是 DeepSeek-V4.1-Flash。',
      '你当前使用的是 DeepSeek-V4.1-Flash (deepseek-flash)。',
      '简短版：DeepSeek-V4.1-Flash。',
      'DeepSeek-V4.1-Flash（模型 ID：deepseek-flash）。'
    ]);
    expect(asstMsgs.map((m) => m.thinking)).toEqual([
      '分析问候意图',
      '核对系统提示中的模型标识',
      '确认用户想看简明答复',
      '直接报出模型名称'
    ]);

    // Distinct runIds and strictly monotonic turns across all 4 assistant bubbles
    const runIds = new Set(asstMsgs.map((m) => m.runId));
    expect(runIds.size).toBe(4);
    expect([...runIds].every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    for (let i = 1; i < asstMsgs.length; i += 1) {
      expect(asstMsgs[i]!.turn).toBeGreaterThan(asstMsgs[i - 1]!.turn);
    }

    // 4 distinct inspector telemetry entries each matched with its own usage
    const turns = snap.inspectorTurns.filter((t) => t.agentId === agentId);
    expect(turns).toHaveLength(4);
    expect(new Set(turns.map((t) => t.id)).size).toBe(4);
    expect(turns.map((t) => t.usage?.inputTokens)).toEqual([200, 250, 300, 350]);
    expect(turns.map((t) => t.usage?.reasoningTokens)).toEqual([15, 20, 25, 30]);
  });

  it('E2E-02: handles multi-step tool call within Run 1 (turn 1 -> turn 2) followed by Run 2 (turn 3) with zero bubble collision', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-live-e2e-proj-');
    await writeFile(path.join(workspaceDir, 'hello.txt'), 'FUGUE_TOOL_TOKEN_42\n', 'utf8');

    const project = await store.registerProject('Tool Workspace', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Tool Runner',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    upstream.setChatHandler((req, idx, res) => {
      if (idx === 0) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['Reading hello.txt first'],
            toolCalls: [{ callId: 'call_read_hello', name: 'read_file', args: { path: 'hello.txt' } }],
            inputTokens: 300,
            outputTokens: 35
          })
        );
        return;
      }
      if (idx === 1) {
        const serialized = JSON.stringify(req.body?.messages ?? []);
        expect(serialized).toContain('FUGUE_TOOL_TOKEN_42');
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['Verified file content'],
            text: ['File contains FUGUE_TOOL_TOKEN_42.'],
            inputTokens: 420,
            outputTokens: 40
          })
        );
        return;
      }
      writeSseChunks(
        res,
        makeChatSsePayload({
          thinking: ['Second independent run'],
          text: ['Run 2 completed cleanly without colliding with Run 1.'],
          inputTokens: 510,
          outputTokens: 30
        })
      );
    });

    await store.sendPrompt('Read hello.txt and tell me its token.');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        s.messages.some(
          (m) => m.agentId === agent.agentId && m.role === 'assistant' && m.text.includes('FUGUE_TOOL_TOKEN_42')
        ),
      'Run 1 tool loop complete'
    );

    const countAfterRun1 = store.getSnapshot().messages.filter((m) => m.agentId === agent.agentId).length;
    await store.sendPrompt('Follow-up on Run 2');
    await waitForTurnComplete(store, agent.agentId, countAfterRun1 + 2);

    const snap = store.getSnapshot();
    const asstMsgs = snap.messages.filter((m) => m.agentId === agent.agentId && m.role === 'assistant');
    const run2Msg = asstMsgs.at(-1);
    const run1FinalMsg = asstMsgs.find((m) => m.text.includes('FUGUE_TOOL_TOKEN_42'));
    expect(run1FinalMsg).toBeDefined();
    expect(run2Msg?.text).toBe('Run 2 completed cleanly without colliding with Run 1.');
    expect(run1FinalMsg?.text).toBe('File contains FUGUE_TOOL_TOKEN_42.');
    expect(run2Msg?.runId).not.toBe(run1FinalMsg?.runId);
    expect(run2Msg!.turn).toBeGreaterThan(run1FinalMsg!.turn);

    const inspectorTurns = snap.inspectorTurns.filter((t) => t.agentId === agent.agentId);
    expect(inspectorTurns).toHaveLength(3);
    expect(inspectorTurns.map((t) => t.usage?.inputTokens)).toEqual([300, 420, 510]);
  });

  it('E2E-03: persists full history & LLM memory across SIGTERM daemon restart (WAL checkpointed) and fresh WorkbenchStore.bootstrap()', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (req.body?.messages as Array<{ role?: string; content?: string }>) ?? [];
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user')?.content ?? '';
      writeSseChunks(
        res,
        makeChatSsePayload({
          thinking: [`Thinking on: ${lastUser}`],
          text: [`Echo: ${lastUser}`]
        })
      );
    });

    // Chat A: 2 turns
    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const chatAId = store.getSnapshot().activeAgentId;
    await store.sendPrompt('你好');
    await waitForTurnComplete(store, chatAId, 2);
    await store.sendPrompt('记住暗号 ALPHA-99');
    await waitForTurnComplete(store, chatAId, 4);

    // Chat B: 1 turn
    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const chatBId = store.getSnapshot().activeAgentId;
    await store.sendPrompt('另一个独立会话');
    await waitForTurnComplete(store, chatBId, 2);

    // Gracefully shutdown first store & daemon via SIGTERM and verify WAL checkpoint/truncation
    store.dispose();
    const exitCode = await daemon.stopGracefully();
    expect(exitCode).toBe(0);

    const walPath = path.join(dataDir, 'orchestrator.sqlite-wal');
    if (existsSync(walPath)) {
      expect((await stat(walPath)).size).toBe(0);
    }

    // Spawn second daemon on the exact same FUGUE_DATA_DIR and bootstrap a brand new WorkbenchStore
    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());

    // Select Chat A -> hydrates full [U1, A1, U2, A2] chronologically with zero duplicates
    store2.selectAgent(chatAId);
    await waitForState(
      store2,
      (s) => s.messages.filter((m) => m.agentId === chatAId).length === 4,
      'Chat A hydrated after restart'
    );
    const hydratedA = store2.getSnapshot().messages.filter((m) => m.agentId === chatAId);
    expect(hydratedA.map((m) => [m.role, m.text])).toEqual([
      ['user', '你好'],
      ['assistant', 'Echo: 你好'],
      ['user', '记住暗号 ALPHA-99'],
      ['assistant', 'Echo: 记住暗号 ALPHA-99']
    ]);

    // Switch to Chat B and back to Chat A -> no loss or duplication
    store2.selectAgent(chatBId);
    await waitForState(
      store2,
      (s) => s.messages.filter((m) => m.agentId === chatBId).length === 2,
      'Chat B hydrated after restart'
    );
    store2.selectAgent(chatAId);
    expect(store2.getSnapshot().messages.filter((m) => m.agentId === chatAId)).toHaveLength(4);

    // Turn 3 in Chat A after restart must send full prior [U1, A1, U2, A2] to upstream LLM (zero amnesia)
    const callsBeforeTurn3 = upstream.chatRequests.length;
    await store2.sendPrompt('暗号是什么？');
    await waitForTurnComplete(store2, chatAId, 6);

    const turn3Req = upstream.chatRequests[callsBeforeTurn3];
    expect(turn3Req).toBeDefined();
    const sentMessages = (turn3Req?.body?.messages as Array<{ role: string; content: string }>) ?? [];
    expect(sentMessages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
      'assistant',
      'user'
    ]);
    expect(sentMessages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([
      '你好',
      '记住暗号 ALPHA-99',
      '暗号是什么？'
    ]);
    expect(store2.getSnapshot().messages.filter((m) => m.agentId === chatAId)).toHaveLength(6);
  });

  it('E2E-04: isolates failed HTTP 401 runs, scrubs echoed sk- fragments, marks account invalid, and avoids duplicate user turns on retryFailedMessage', async () => {
    const { dataDir, upstream, store } = await setupLiveEnv();

    // Save an invalid DeepSeek key directly and enable deepseek-flash
    await store.setProviderCredential('openai-compat', INVALID_DS_KEY, upstream.baseUrl, 'deepseek');
    await store.updateModelConfig({
      modelId: 'deepseek-flash',
      displayName: 'DeepSeek-V4.1-Flash',
      provider: 'openai-compat',
      providerId: 'deepseek',
      dialect: 'deepseek-reasoning',
      enabled: true,
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 393_216,
      trustDomain: 'public_cloud',
      baseUrl: upstream.baseUrl
    });

    upstream.setChatHandler((req, _idx, res) => {
      if (req.authorization !== `Bearer ${VALID_DS_KEY}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: `Incorrect API key provided: ${ECHOED_401_FRAGMENT}. Check your account.`
            }
          })
        );
        return;
      }
      writeSseChunks(res, makeChatSsePayload({ text: ['Recovered after fixing API key.'] }));
    });

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;

    await store.sendPrompt('你好');
    const failedSnap = await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some((m) => m.agentId === agentId && m.kind === 'error') &&
        s.providerAccounts.find((a) => a.providerId === 'deepseek')?.verificationStatus === 'invalid',
      'HTTP 401 failure card and invalid credential status'
    );

    const errMsg = failedSnap.messages.find((m) => m.agentId === agentId && m.kind === 'error');
    expect(errMsg?.errorCode).toBe('auth_rejected');
    expect(errMsg?.failedPrompt).toBe('你好');
    expect(errMsg?.text).not.toContain(ECHOED_401_FRAGMENT);
    expect(errMsg?.errorDetail).not.toContain(ECHOED_401_FRAGMENT);

    // Verify traces on disk also scrubbed the echoed sk- fragment
    const traceDir = path.join(dataDir, 'traces', GENERAL_PROJECT_ID, agentId);
    if (existsSync(traceDir)) {
      for (const file of await readdir(traceDir)) {
        const content = await readFile(path.join(traceDir, file), 'utf8');
        expect(content).not.toContain(ECHOED_401_FRAGMENT);
        expect(content).not.toContain(INVALID_DS_KEY);
      }
    }

    // Fix the credential and retry via retryFailedMessage
    await store.setProviderCredential('openai-compat', VALID_DS_KEY, upstream.baseUrl, 'deepseek');
    await store.retryFailedMessage(errMsg!.id, errMsg!.failedPrompt!);
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some(
          (m) => m.agentId === agentId && m.role === 'assistant' && m.text.includes('Recovered after fixing API key.')
        ),
      'Retry succeeded'
    );

    // Upstream call #2 must have ONLY ONE user message ([system, user("你好")]), NOT duplicate [user, user]!
    expect(upstream.chatRequests).toHaveLength(2);
    const retryMessages =
      (upstream.chatRequests[1]?.body?.messages as Array<{ role: string; content: string }>) ?? [];
    expect(retryMessages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(retryMessages[1]?.content).toBe('你好');

    // Error card was stripped cleanly from UI messages
    const finalMsgs = store.getSnapshot().messages.filter((m) => m.agentId === agentId);
    expect(finalMsgs.some((m) => m.kind === 'error')).toBe(false);
    expect(finalMsgs.map((m) => [m.role, m.text])).toEqual([
      ['user', '你好'],
      ['assistant', 'Recovered after fixing API key.']
    ]);
  });

  it('E2E-05: eliminates ghost OpenAI green dot on legacy vaults (duplicate auto-drop + unverified legacy) and updates baseUrl without re-entering API key', async () => {
    const upstream = await startMockUpstreamServer();
    cleanups.push(() => upstream.close());

    // Case A: Pre-v0.2.6 vault where legacy top-level "openai-compat" duplicates accounts.deepseek's key
    const dataDirA = await makeTempDir('fugue-live-e2e-vault-a-');
    await writeFile(
      path.join(dataDirA, 'provider-credentials.json'),
      JSON.stringify({
        'openai-compat': { apiKey: VALID_DS_KEY, baseUrl: 'https://api.openai.com/v1' },
        accounts: {
          deepseek: { provider: 'openai-compat', apiKey: VALID_DS_KEY, baseUrl: upstream.baseUrl }
        }
      }),
      { mode: 0o600 }
    );
    const daemonA = await spawnRealDaemon(dataDirA);
    cleanups.push(async () => {
      await daemonA.stopGracefully();
    });
    const storeA = await connectLiveStore(daemonA);
    cleanups.push(() => storeA.dispose());

    const accountsA = storeA.getSnapshot().providerAccounts;
    expect(accountsA.find((a) => a.providerId === 'openai')?.configured).toBe(false);
    expect(accountsA.find((a) => a.providerId === 'deepseek')?.configured).toBe(true);
    storeA.dispose();
    await daemonA.stopGracefully();

    // Case B: Distinct unverified legacy "openai-compat" key alongside accounts.deepseek
    const dataDirB = await makeTempDir('fugue-live-e2e-vault-b-');
    await writeFile(
      path.join(dataDirB, 'provider-credentials.json'),
      JSON.stringify({
        'openai-compat': { apiKey: OTHER_LEGACY_KEY, baseUrl: 'https://api.openai.com/v1' },
        accounts: {
          deepseek: { provider: 'openai-compat', apiKey: VALID_DS_KEY, baseUrl: 'https://api.deepseek.com/v1' }
        }
      }),
      { mode: 0o600 }
    );
    const daemonB = await spawnRealDaemon(dataDirB);
    cleanups.push(async () => {
      await daemonB.stopGracefully();
    });
    const storeB = await connectLiveStore(daemonB);
    cleanups.push(() => storeB.dispose());

    const openAiB = storeB.getSnapshot().providerAccounts.find((a) => a.providerId === 'openai');
    expect(openAiB?.isLegacy).toBe(true);
    expect(openAiB?.verificationStatus).toBe('unverified');
    expect(openAiB?.verificationStatus).not.toBe('verified');

    // Update DeepSeek baseUrl WITHOUT re-typing API key (bare origin normalized to /v1), then fetchModels verifies it
    const bareOrigin = upstream.baseUrl.replace(/\/v1$/, '');
    await storeB.updateProviderBaseUrl('openai-compat', bareOrigin, 'deepseek');
    const dsAfterUrl = storeB.getSnapshot().providerAccounts.find((a) => a.providerId === 'deepseek');
    expect(dsAfterUrl?.baseUrl).toBe(upstream.baseUrl);
    expect(dsAfterUrl?.configured).toBe(true);

    await storeB.fetchProviderModels('openai-compat', undefined, undefined, 'deepseek');
    const dsVerified = storeB.getSnapshot().providerAccounts.find((a) => a.providerId === 'deepseek');
    expect(dsVerified?.verificationStatus).toBe('verified');
  });

  it('E2E-06: auto-heals legacy 96K effectiveContextLimit on 1M models at startup while preserving customized limits and applying 128K->128K / 1M->512K defaults', async () => {
    const dataDir = await makeTempDir('fugue-live-e2e-ctx-');
    const upstream = await startMockUpstreamServer();
    cleanups.push(() => upstream.close());

    // Pre-seed real v0.2.6 stuck runtime-settings.json + one customized override
    await writeFile(
      path.join(dataDir, 'runtime-settings.json'),
      JSON.stringify(
        {
          version: 1,
          bridgeConfigs: {
            'bridge:codex': { enabled: false },
            'bridge:opencode': { enabled: false }
          },
          configuredModels: {
            'deepseek-flash': {
              modelId: 'deepseek-flash',
              displayName: 'DeepSeek-V4.1-Flash',
              provider: 'openai-compat',
              providerId: 'deepseek',
              dialect: 'deepseek-reasoning',
              enabled: true,
              maxContextWindow: 1_048_576,
              effectiveContextLimit: 96_000,
              maxOutputTokens: 393_216,
              trustDomain: 'public_cloud',
              baseUrl: upstream.baseUrl
            },
            'deepseek-v4-pro': {
              modelId: 'deepseek-v4-pro',
              displayName: 'DeepSeek-V4-Pro',
              provider: 'openai-compat',
              providerId: 'deepseek',
              dialect: 'deepseek-reasoning',
              enabled: true,
              maxContextWindow: 1_048_576,
              effectiveContextLimit: 96_000,
              effectiveContextLimitCustomized: true,
              maxOutputTokens: 393_216,
              trustDomain: 'public_cloud',
              baseUrl: upstream.baseUrl
            }
          }
        },
        null,
        2
      ),
      { mode: 0o600 }
    );

    const daemon = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon.stopGracefully();
    });
    const store = await connectLiveStore(daemon);
    cleanups.push(() => store.dispose());

    const configured = store.getSnapshot().configuredModels;
    expect(configured.find((m) => m.modelId === 'deepseek-flash')?.effectiveContextLimit).toBe(512_000);
    expect(configured.find((m) => m.modelId === 'deepseek-v4-pro')?.effectiveContextLimit).toBe(96_000);

    // Persisted file on disk was healed too
    const onDisk = JSON.parse(
      await readFile(path.join(dataDir, 'runtime-settings.json'), 'utf8')
    ) as { configuredModels: Record<string, { effectiveContextLimit: number }> };
    expect(onDisk.configuredModels['deepseek-flash']?.effectiveContextLimit).toBe(512_000);
    expect(onDisk.configuredModels['deepseek-v4-pro']?.effectiveContextLimit).toBe(96_000);

    // Fresh discovery computes 128K->128K, 1M->512K, and filters non-chat embeddings
    const fetched = await store.fetchProviderModels(
      'openai-compat',
      VALID_DS_KEY,
      upstream.baseUrl,
      'deepseek'
    );
    expect(fetched.models.find((m) => m.id === 'deepseek-128k-lite')?.effectiveContextLimit).toBe(128_000);
    expect(fetched.models.find((m) => m.id === 'deepseek-flash')?.effectiveContextLimit).toBe(512_000);
    expect(fetched.models.some((m) => m.id === 'text-embedding-3-small')).toBe(false);
  });

  it('E2E-07: forwards exact reasoningEffort tiers on the wire and persists model.removeConfig, project.rename, and project.delete across reload', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    // Also configure deepseek-v4-pro then remove it
    await store.updateModelConfig({
      modelId: 'deepseek-v4-pro',
      displayName: 'DeepSeek-V4-Pro',
      provider: 'openai-compat',
      providerId: 'deepseek',
      dialect: 'deepseek-reasoning',
      enabled: true,
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 393_216,
      trustDomain: 'public_cloud',
      baseUrl: upstream.baseUrl
    });
    expect(store.getSnapshot().configuredModels.some((m) => m.modelId === 'deepseek-v4-pro')).toBe(true);
    await store.removeModelConfig('deepseek-v4-pro');
    expect(store.getSnapshot().configuredModels.some((m) => m.modelId === 'deepseek-v4-pro')).toBe(false);

    // Test reasoningEffort wire payloads: default -> none -> low -> high -> max
    await store.createStandaloneChat({ modelId: 'deepseek-flash', reasoningEffort: 'default' });
    const agentId = store.getSnapshot().activeAgentId;
    const levels = ['default', 'none', 'low', 'high', 'max'] as const;
    for (let i = 0; i < levels.length; i += 1) {
      const level = levels[i]!;
      await store.updateAgentConfig(agentId, { reasoningEffort: level });
      await store.sendPrompt(`Check effort ${level}`);
      await waitForTurnComplete(store, agentId, (i + 1) * 2);
    }
    expect(upstream.chatRequests.map((r) => r.body?.reasoning_effort)).toEqual([
      undefined,
      'none',
      'low',
      'high',
      'max'
    ]);

    // Test project.rename & project.delete persistence across reload
    const dirKeep = await makeTempDir('fugue-live-e2e-keep-');
    const dirDrop = await makeTempDir('fugue-live-e2e-drop-');
    const projKeep = await store.registerProject('Old Name', dirKeep);
    const projDrop = await store.registerProject('Temp Drop', dirDrop);

    await store.renameProject(projKeep.projectId, 'Renamed Repo');
    expect(
      store.getSnapshot().projects.find((p) => p.projectId === projKeep.projectId)?.name
    ).toBe('Renamed Repo');

    await store.deleteProject(projDrop.projectId);
    expect(
      store.getSnapshot().projects.some((p) => p.projectId === projDrop.projectId)
    ).toBe(false);

    store.dispose();
    await daemon.stopGracefully();

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());

    expect(store2.getSnapshot().configuredModels.some((m) => m.modelId === 'deepseek-v4-pro')).toBe(false);
    expect(store2.getSnapshot().projects.map((p) => p.name)).toEqual(['Renamed Repo']);
  });

  it('E2E-08: purges deleted agent messages and event_log so restart + bootstrap produces zero ghost events', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const deletedAgentId = store.getSnapshot().activeAgentId;
    await store.sendPrompt('First message in deleted chat');
    await waitForTurnComplete(store, deletedAgentId, 2);
    await store.sendPrompt('Second message in deleted chat');
    await waitForTurnComplete(store, deletedAgentId, 4);

    await store.deleteAgent(deletedAgentId);
    expect(store.getSnapshot().agents.some((a) => a.agentId === deletedAgentId)).toBe(false);
    expect(store.getSnapshot().messages.some((m) => m.agentId === deletedAgentId)).toBe(false);

    store.dispose();
    await daemon.stopGracefully();

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());

    // Wait briefly to confirm SSE connect replays zero ghost events for deletedAgentId
    await new Promise((r) => setTimeout(r, 150));
    const snap2 = store2.getSnapshot();
    expect(snap2.agents.some((a) => a.agentId === deletedAgentId)).toBe(false);
    expect(snap2.messages.some((m) => m.agentId === deletedAgentId)).toBe(false);
    expect(snap2.inspectorTurns.some((t) => t.agentId === deletedAgentId)).toBe(false);
  });

  it('E2E-09: keeps standalone __general__ chat clean (zero workspace/collab/empty-KB tools, model identity injected, no greeting Goal Anchor)', async () => {
    const { dataDir, upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;

    await store.sendPrompt('你好');
    await waitForTurnComplete(store, agentId, 2);

    expect(upstream.chatRequests).toHaveLength(1);
    const body = upstream.chatRequests[0]!.body!;
    const tools = body.tools as unknown[] | undefined;
    expect(tools === undefined || tools.length === 0).toBe(true);

    const messages = (body.messages as Array<{ role: string; content: string }>) ?? [];
    const systemText = messages.find((m) => m.role === 'system')?.content ?? '';
    expect(systemText).toContain('Active Runtime Model: DeepSeek-V4.1-Flash (deepseek-flash)');
    expect(systemText).not.toContain('Session Goal Anchor');
    expect(systemText).not.toContain('Knowledge Catalog');
    expect(systemText).not.toContain('Active Collaboration Group');

    const anchorPath = path.join(
      dataDir,
      'anchors',
      GENERAL_PROJECT_ID,
      'anchors',
      agentId,
      'session-goal-anchor.json'
    );
    expect(existsSync(anchorPath)).toBe(false);
  });

  it('SIDECAR-01: spawns bundled single-file daemon.mjs, passes gateway.ping + standalone chat + history, and exits 0 with checkpointed WAL on SIGTERM', async () => {
    if (!existsSync(BUNDLED_DAEMON_ENTRY)) {
      execFileSync(
        process.execPath,
        [path.resolve(REPO_ROOT, 'apps/desktop/scripts/bundle-daemon.mjs')],
        {
          cwd: path.resolve(REPO_ROOT, 'apps/desktop'),
          stdio: 'pipe'
        }
      );
    }
    expect(existsSync(BUNDLED_DAEMON_ENTRY)).toBe(true);
    const bundleInfo = await stat(BUNDLED_DAEMON_ENTRY);
    expect(bundleInfo.size).toBeGreaterThan(10_000);

    const dataDir = await makeTempDir('fugue-sidecar-smoke-');
    const daemon = await spawnRealDaemon(dataDir, BUNDLED_DAEMON_ENTRY);
    cleanups.push(async () => {
      await daemon.stopGracefully();
    });

    // Direct authenticated RPC probe (gateway.ping) against bundled sidecar
    const pingRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'sidecar-ping-1',
        method: 'gateway.ping',
        params: {}
      })
    });
    expect(pingRes.ok).toBe(true);
    const pingJson = (await pingRes.json()) as { result?: { status?: string; ok?: boolean }; error?: unknown };
    expect(pingJson.error).toBeUndefined();
    expect(pingJson.result).toBeDefined();

    // Connect real WorkbenchStore via Tauri IPC and exercise standalone chat + history
    const store = await connectLiveStore(daemon);
    cleanups.push(() => store.dispose());
    await store.createStandaloneChat();
    const agentId = store.getSnapshot().activeAgentId;
    expect(agentId).toBeTruthy();

    const historyRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'sidecar-history-1',
        method: 'session.getHistory',
        params: { projectId: GENERAL_PROJECT_ID, agentId }
      })
    });
    expect(historyRes.ok).toBe(true);
    const historyJson = (await historyRes.json()) as { result?: { messages?: unknown[] }; error?: unknown };
    expect(historyJson.error).toBeUndefined();
    expect(Array.isArray(historyJson.result?.messages)).toBe(true);

    store.dispose();
    const exitCode = await daemon.stopGracefully();
    expect(exitCode).toBe(0);

    const dbPath = path.join(dataDir, 'orchestrator.sqlite');
    expect(existsSync(dbPath)).toBe(true);
    const walPath = path.join(dataDir, 'orchestrator.sqlite-wal');
    if (existsSync(walPath)) {
      const walStat = await stat(walPath);
      expect(walStat.size).toBe(0);
    }
  });

  it('E2E-10: explores a project with zero approvals (list_dir, find_files, read_file, safe read-only run_shell) and persists toolSteps across daemon restart', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-live-e2e-explore-');
    await mkdir(path.join(workspaceDir, 'src'), { recursive: true });
    await writeFile(
      path.join(workspaceDir, 'README.md'),
      '# Demo Project\nFugue E2E-10 Workspace Overview\n',
      'utf8'
    );
    await writeFile(
      path.join(workspaceDir, 'src', 'index.ts'),
      "export const FUGUE_EXPLORE_MARKER = 'v0.2.8-ready';\n",
      'utf8'
    );

    const project = await store.registerProject('dify', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Repo Explorer',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    let sawApproval = false;
    const unsubWatch = store.subscribe(() => {
      if (store.getSnapshot().approvals.length > 0) {
        sawApproval = true;
      }
    });
    cleanups.push(unsubWatch);

    const safeShellCmd = 'ls -la && echo "---" && cat README.md 2>/dev/null | head -50';
    upstream.setChatHandler((req, idx, res) => {
      if (idx === 0) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['先列出项目顶层目录'],
            toolCalls: [{ callId: 'call_exp_1', name: 'list_dir', args: { path: '.' } }]
          })
        );
        return;
      }
      if (idx === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['查找 TypeScript 源文件'],
            toolCalls: [{ callId: 'call_exp_2', name: 'find_files', args: { pattern: '*.ts' } }]
          })
        );
        return;
      }
      if (idx === 2) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['读取 README.md'],
            toolCalls: [{ callId: 'call_exp_3', name: 'read_file', args: { path: 'README.md' } }]
          })
        );
        return;
      }
      if (idx === 3) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['执行只读 shell 检查'],
            toolCalls: [{ callId: 'call_exp_4', name: 'run_shell', args: { command: safeShellCmd } }]
          })
        );
        return;
      }
      const serialized = JSON.stringify(req.body?.messages ?? []);
      expect(serialized).toContain('README.md');
      expect(serialized).toContain('src/index.ts');
      expect(serialized).toContain('Fugue E2E-10 Workspace Overview');
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['已完成项目快速熟悉：包含 README.md 和 src/index.ts。']
        })
      );
    });

    await store.sendPrompt('快速熟悉本项目');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        s.messages.some(
          (m) =>
            m.agentId === agent.agentId &&
            m.role === 'assistant' &&
            m.text.includes('已完成项目快速熟悉')
        ),
      'E2E-10 exploration complete'
    );

    expect(sawApproval).toBe(false);
    expect(store.getSnapshot().approvals).toHaveLength(0);
    expect(upstream.chatRequests).toHaveLength(5);

    const liveAsst = store
      .getSnapshot()
      .messages.find(
        (m) =>
          m.agentId === agent.agentId &&
          m.role === 'assistant' &&
          m.text.includes('已完成项目快速熟悉')
      );
    expect(liveAsst?.toolSteps).toBeDefined();
    expect(liveAsst!.toolSteps!.map((s) => s.toolName)).toEqual([
      'list_dir',
      'find_files',
      'read_file',
      'run_shell'
    ]);
    for (const step of liveAsst!.toolSteps!) {
      expect(step.status).toBe('completed');
      expect(step.ok).toBe(true);
      expect(step.outputPreview && step.outputPreview.length > 0).toBe(true);
    }

    // Restart daemon gracefully and verify toolSteps persist via session.getHistory
    unsubWatch();
    store.dispose();
    const exitCode = await daemon.stopGracefully();
    expect(exitCode).toBe(0);

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());

    store2.selectAgent(agent.agentId);
    const hydratedSnap = await waitForState(
      store2,
      (s) =>
        s.messages.some(
          (m) =>
            m.agentId === agent.agentId &&
            m.role === 'assistant' &&
            m.text.includes('已完成项目快速熟悉') &&
            (m.toolSteps?.length ?? 0) === 4
        ),
      'E2E-10 hydrated toolSteps after restart'
    );

    const hydratedAsst = hydratedSnap.messages.find(
      (m) =>
        m.agentId === agent.agentId &&
        m.role === 'assistant' &&
        m.text.includes('已完成项目快速熟悉')
    );
    expect(hydratedAsst?.toolSteps?.map((s) => s.toolName)).toEqual([
      'list_dir',
      'find_files',
      'read_file',
      'run_shell'
    ]);
    for (const step of hydratedAsst!.toolSteps!) {
      expect(step.status).toBe('completed');
      expect(step.ok).toBe(true);
      expect(step.outputPreview && step.outputPreview.length > 0).toBe(true);
    }
  });

  it('E2E-11: enforces execution permission modes, persists policy across restart, remembers session rules, protects denylist under full_auto, and gates write_file under ask', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-live-e2e-perms-');
    const project = await store.registerProject('Perms Repo', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Policy Agent',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    // Verify default permissionPolicy & persistence across daemon restart
    expect(store.getSnapshot().permissionPolicy.mode).toBe('auto');
    expect(store.getSnapshot().permissionPolicy.workspaceWritePolicy).toBe('auto');
    expect(store.getSnapshot().permissionPolicy.allowSafeReadOnlyShell).toBe(true);

    await store.updatePermissionPolicy({
      allowedCommandPrefixes: ['git status', 'pnpm test']
    });
    expect(store.getSnapshot().permissionPolicy.allowedCommandPrefixes).toEqual([
      'git status',
      'pnpm test'
    ]);

    store.dispose();
    const exitCode = await daemon.stopGracefully();
    expect(exitCode).toBe(0);

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());

    expect(store2.getSnapshot().permissionPolicy.mode).toBe('auto');
    expect(store2.getSnapshot().permissionPolicy.allowedCommandPrefixes).toEqual([
      'git status',
      'pnpm test'
    ]);
    store2.selectAgent(agent.agentId);

    // Phase A (auto mode): mutating run_shell triggers approval; rememberForSession allows subsequent `touch b.txt`
    let phase = 'remember';
    let phaseTurn = 0;
    upstream.setChatHandler((_req, _idx, res) => {
      if (phase === 'remember') {
        if (phaseTurn === 0) {
          phaseTurn += 1;
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_touch_a', name: 'run_shell', args: { command: 'touch a.txt' } }]
            })
          );
          return;
        }
        if (phaseTurn === 1) {
          phaseTurn += 1;
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_touch_b', name: 'run_shell', args: { command: 'touch b.txt' } }]
            })
          );
          return;
        }
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['Both touch commands succeeded.'] })
        );
        return;
      }

      if (phase === 'denylist') {
        if (phaseTurn === 0) {
          phaseTurn += 1;
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_sudo_ls', name: 'run_shell', args: { command: 'sudo ls' } }]
            })
          );
          return;
        }
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['Sudo command was blocked by approval rejection.'] })
        );
        return;
      }

      if (phase === 'ask_write') {
        if (phaseTurn === 0) {
          phaseTurn += 1;
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_write_asked',
                  name: 'write_file',
                  args: { path: 'asked.txt', content: 'approved-write' }
                }
              ]
            })
          );
          return;
        }
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['Wrote asked.txt after approval.'] })
        );
      }
    });

    await store2.sendPrompt('Create a.txt then b.txt');
    const approvalA = await waitForState(
      store2,
      (s) =>
        s.approvals.some(
          (a) => a.agentId === agent.agentId && a.callId === 'call_touch_a' && a.status === 'pending'
        ),
      'Approval required for touch a.txt'
    );
    expect(approvalA.approvals.find((a) => a.callId === 'call_touch_a')?.toolName).toBe('run_shell');

    // Approve with rememberForSession = true -> touch b.txt must NOT ask again!
    await store2.resolveToolApproval('call_touch_a', true, undefined, true);
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some(
          (m) => m.agentId === agent.agentId && m.text.includes('Both touch commands succeeded.')
        ),
      'Both touch commands completed'
    );
    expect(store2.getSnapshot().approvals.some((a) => a.callId === 'call_touch_b')).toBe(false);
    expect(existsSync(path.join(workspaceDir, 'a.txt'))).toBe(true);
    expect(existsSync(path.join(workspaceDir, 'b.txt'))).toBe(true);

    // Phase B (full_auto mode): denylisted `sudo ls` STILL requires approval
    await store2.updatePermissionPolicy({ mode: 'full_auto' });
    expect(store2.getSnapshot().permissionPolicy.mode).toBe('full_auto');
    phase = 'denylist';
    phaseTurn = 0;

    await store2.sendPrompt('Try sudo ls');
    await waitForState(
      store2,
      (s) =>
        s.approvals.some(
          (a) => a.agentId === agent.agentId && a.callId === 'call_sudo_ls' && a.status === 'pending'
        ),
      'Denylisted sudo ls still triggers approval under full_auto'
    );
    await store2.resolveToolApproval('call_sudo_ls', false, 'Denied by policy test', false);
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some(
          (m) =>
            m.agentId === agent.agentId &&
            m.text.includes('Sudo command was blocked by approval rejection.')
        ),
      'Denylisted sudo run finished after rejection'
    );

    // Phase C (per-agent permissionMode: 'ask'): write_file requires explicit approval
    await store2.updateAgentConfig(agent.agentId, { permissionMode: 'ask' });
    expect(
      store2.getSnapshot().agents.find((a) => a.agentId === agent.agentId)?.permissionMode
    ).toBe('ask');
    phase = 'ask_write';
    phaseTurn = 0;

    await store2.sendPrompt('Write asked.txt');
    await waitForState(
      store2,
      (s) =>
        s.approvals.some(
          (a) =>
            a.agentId === agent.agentId && a.callId === 'call_write_asked' && a.status === 'pending'
        ),
      'write_file triggers approval under per-agent ask mode'
    );
    await store2.resolveToolApproval('call_write_asked', true, undefined, false);
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some(
          (m) => m.agentId === agent.agentId && m.text.includes('Wrote asked.txt after approval.')
        ),
      'write_file succeeded after approval'
    );
    expect(existsSync(path.join(workspaceDir, 'asked.txt'))).toBe(true);
    expect(await readFile(path.join(workspaceDir, 'asked.txt'), 'utf8')).toBe('approved-write');
  });

  it('E2E-12: opens Project New-Agent Draft immediately on registerProject and selectProject for 0-agent projects (zero dead-end onboarding)', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const dirA = await makeTempDir('fugue-live-e2e-onboard-a-');
    const dirB = await makeTempDir('fugue-live-e2e-onboard-b-');

    const projA = await store.registerProject('dify', dirA);
    expect(store.getSnapshot().activeProjectId).toBe(projA.projectId);
    expect(store.getSnapshot().newChatDraft).not.toBeNull();
    expect(store.getSnapshot().newChatDraft?.projectId).toBe(projA.projectId);

    // Switching to standalone draft then selecting 0-agent projA re-opens projA draft immediately
    store.startNewChatDraft(null);
    expect(store.getSnapshot().newChatDraft?.projectId).toBeNull();

    store.selectProject(projA.projectId);
    expect(store.getSnapshot().activeProjectId).toBe(projA.projectId);
    expect(store.getSnapshot().newChatDraft).not.toBeNull();
    expect(store.getSnapshot().newChatDraft?.projectId).toBe(projA.projectId);

    // Registering a second project immediately opens its draft too
    const projB = await store.registerProject('second-repo', dirB);
    expect(store.getSnapshot().newChatDraft?.projectId).toBe(projB.projectId);

    // Creating an agent in projA clears draft; selecting projA activates that agent while selecting empty projB opens projB draft
    const agentA = await store.createAgent({
      projectId: projA.projectId,
      displayName: 'Alpha Worker',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });
    expect(store.getSnapshot().newChatDraft).toBeNull();
    expect(store.getSnapshot().activeAgentId).toBe(agentA.agentId);

    store.selectProject(projB.projectId);
    expect(store.getSnapshot().newChatDraft?.projectId).toBe(projB.projectId);

    store.selectProject(projA.projectId);
    expect(store.getSnapshot().newChatDraft).toBeNull();
    expect(store.getSnapshot().activeAgentId).toBe(agentA.agentId);
  });

  it('E2E-13: exercises Codex right workbench backend (Files + traversal block, Git Diff, Terminal, and zero-pollution Side Chat)', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-live-e2e-workbench-');
    await mkdir(path.join(workspaceDir, 'src'), { recursive: true });
    await writeFile(path.join(workspaceDir, 'README.md'), '# Workbench Repo\nInitial line.\n', 'utf8');
    await writeFile(
      path.join(workspaceDir, 'src', 'app.ts'),
      "export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n",
      'utf8'
    );

    execFileSync('git', ['init', '-b', 'main'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Fugue E2E'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: initial commit'], { cwd: workspaceDir, stdio: 'ignore' });

    // Create a real tracked modification + an untracked file for Git Diff inspection
    await writeFile(
      path.join(workspaceDir, 'src', 'app.ts'),
      "export function greet(name: string): string {\n  return `Welcome to Fugue, ${name}!`;\n}\nexport const READY = true;\n",
      'utf8'
    );
    await writeFile(path.join(workspaceDir, 'NOTES.txt'), 'untracked note\n', 'utf8');

    const project = await store.registerProject('workbench-repo', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Workbench Lead',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    // Run 1 main chat turn so parent session has real history before Side Chat
    upstream.setChatHandler((_req, idx, res) => {
      if (idx === 0) {
        writeSseChunks(res, makeChatSsePayload({ text: ['Main thread baseline reply.'] }));
        return;
      }
      writeSseChunks(
        res,
        makeChatSsePayload({
          thinking: ['Inspecting parent context in isolation'],
          text: ['Side-chat summary: `src/app.ts` updates `greet` and adds `READY = true`.']
        })
      );
    });

    await store.sendPrompt('Initialize baseline context.');
    await waitForTurnComplete(store, agent.agentId, 2);
    const parentMsgSnapshotBefore = store
      .getSnapshot()
      .messages.filter((m) => m.agentId === agent.agentId)
      .map((m) => [m.role, m.text]);

    // 1. Files tree + file reader + strict traversal rejection
    const tree = await store.loadWorkspaceTree(agent.agentId);
    expect(tree.some((entry) => entry.name === 'src' && entry.type === 'directory')).toBe(true);
    expect(tree.some((entry) => entry.name === 'README.md' && entry.type === 'file')).toBe(true);

    const fileResult = await store.readWorkspaceFile(agent.agentId, 'src/app.ts');
    expect(fileResult.binary).toBe(false);
    expect(fileResult.content).toContain('Welcome to Fugue');
    expect(fileResult.lineCount).toBeGreaterThanOrEqual(4);

    await expect(store.readWorkspaceFile(agent.agentId, '../etc/passwd')).rejects.toThrow();

    // 2. Git Diff inspection
    const diffRes = await store.refreshWorkspaceDiff(agent.agentId);
    expect(diffRes?.isGitRepo).toBe(true);
    expect(diffRes?.branch).toBe('main');
    const modifiedApp = diffRes?.files.find((f) => f.path === 'src/app.ts');
    expect(modifiedApp).toBeDefined();
    expect(modifiedApp?.status).toBe('modified');
    expect(modifiedApp?.additions).toBeGreaterThan(0);
    expect(modifiedApp?.deletions).toBeGreaterThan(0);
    expect(modifiedApp?.diff).toContain('Welcome to Fugue');
    expect(diffRes?.files.some((f) => f.path === 'NOTES.txt' && f.status === 'untracked')).toBe(true);

    // 3. Workspace Terminal command execution
    const cmdRes = await store.runWorkspaceCommand(agent.agentId, 'echo hello-workbench');
    expect(cmdRes.exitCode).toBe(0);
    expect(cmdRes.timedOut).toBe(false);
    expect(cmdRes.stdout.trim()).toBe('hello-workbench');

    // 4. Context-isolated Side Chat (must NOT pollute parent agent messages or event_log!)
    await store.sendSideChatPrompt(agent.agentId, '解释一下当前改动');
    const sideTurns = store.getSnapshot().sideChatByAgent[agent.agentId] ?? [];
    expect(sideTurns).toHaveLength(2);
    expect(sideTurns[0]?.role).toBe('user');
    expect(sideTurns[1]?.role).toBe('assistant');
    expect(sideTurns[1]?.text).toContain('Side-chat summary');

    // Verify parent messages are 100% untouched in UI AND persisted daemon history
    const parentMsgSnapshotAfter = store
      .getSnapshot()
      .messages.filter((m) => m.agentId === agent.agentId)
      .map((m) => [m.role, m.text]);
    expect(parentMsgSnapshotAfter).toEqual(parentMsgSnapshotBefore);

    // Verify upstream saw parent context in Side Chat system prompt without polluting parent
    const sideReqBody = upstream.chatRequests[1]?.body;
    const serializedSidePrompt = JSON.stringify(sideReqBody?.messages ?? []);
    expect(serializedSidePrompt).toContain('Main thread baseline reply.');
    expect(serializedSidePrompt).toContain('解释一下当前改动');
  });

  it('E2E-14: persists customInstructions into Segment-1 system prompt, persists MCP servers across restart, and throttles focus update checks', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    // 1. Update General Preferences + add an MCP server config
    await store.updateGeneralPreferences({
      customInstructions: 'Always answer in bullet points and cite file paths.',
      defaultExpandThinking: true,
      desktopNotifications: false
    });
    expect(store.getSnapshot().generalPreferences.customInstructions).toContain('Always answer in bullet points');
    expect(store.getSnapshot().generalPreferences.defaultExpandThinking).toBe(true);
    expect(store.getSnapshot().generalPreferences.desktopNotifications).toBe(false);

    const savedMcp = await store.upsertMcpServer({
      name: 'Local Docs MCP',
      transport: 'stdio',
      enabled: false,
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']
    });
    expect(savedMcp.id).toBeTruthy();
    expect(store.getSnapshot().mcpServers.some((s) => s.id === savedMcp.id && s.name === 'Local Docs MCP')).toBe(
      true
    );

    // 2. Restart daemon gracefully and confirm both preferences & MCP server persist cleanly
    store.dispose();
    const exitCode = await daemon.stopGracefully();
    expect(exitCode).toBe(0);

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());

    expect(store2.getSnapshot().generalPreferences).toEqual({
      customInstructions: 'Always answer in bullet points and cite file paths.',
      defaultExpandThinking: true,
      desktopNotifications: false
    });
    expect(store2.getSnapshot().mcpServers.some((s) => s.id === savedMcp.id)).toBe(true);

    // Remove MCP server and verify removal persists
    await store2.removeMcpServer(savedMcp.id);
    expect(store2.getSnapshot().mcpServers.some((s) => s.id === savedMcp.id)).toBe(false);

    // 3. Verify `## User Instructions` appears in Segment-1 system prompt on a real run
    await store2.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store2.getSnapshot().activeAgentId;
    await store2.sendPrompt('Confirm instructions');
    await waitForTurnComplete(store2, agentId, 2);

    const reqMessages =
      (upstream.chatRequests[0]?.body?.messages as Array<{ role: string; content: string }>) ?? [];
    const systemPrompt = reqMessages.find((m) => m.role === 'system')?.content ?? '';
    expect(systemPrompt).toContain('## User Instructions');
    expect(systemPrompt).toContain('Always answer in bullet points and cite file paths.');

    // 4. Verify focus update check throttling (checkForUpdateIfStale)
    let checkCalls = 0;
    const mockUpdater: UpdaterClient = {
      supported: true,
      async getAppVersion() {
        return '0.2.9';
      },
      async checkForUpdate() {
        checkCalls += 1;
        return null;
      },
      async downloadUpdate() {},
      async installAndRestart() {}
    };
    store2.setUpdaterClient(mockUpdater);

    // First stale check executes immediately because lastCheckedAt is undefined
    await store2.checkForUpdateIfStale(30 * 60 * 1000);
    expect(checkCalls).toBe(1);

    // Immediate second check within 30min window MUST be skipped
    await store2.checkForUpdateIfStale(30 * 60 * 1000);
    expect(checkCalls).toBe(1);

    // Check with minIntervalMs = 0 (stale) MUST re-check
    await store2.checkForUpdateIfStale(0);
    expect(checkCalls).toBe(2);
  });

  it('E2E-15: filters non-chat Gemini image/TTS models and tags capability provenance (catalog vs remote)', async () => {
    const { upstream, store } = await setupLiveEnv();

    // 1. DeepSeek upstream with explicit `effort` levels -> thinkingMetadataSource: 'remote'
    const dsFetched = await store.fetchProviderModels(
      'openai-compat',
      VALID_DS_KEY,
      upstream.baseUrl,
      'deepseek'
    );
    const dsFlash = dsFetched.models.find((m) => m.id === 'deepseek-flash');
    expect(dsFlash).toBeDefined();
    expect(dsFlash?.thinkingMetadataSource).toBe('remote');

    // 2. Mock Gemini /v1beta/models returning chat/reasoning + non-chat image/TTS models
    upstream.setModelsHandler((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-4-hydrogen',
              displayName: 'Gemini 4 Hydrogen',
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ['generateContent'],
              thinking: true
            },
            {
              name: 'models/gemini-2.5-flash',
              displayName: 'Gemini 2.5 Flash',
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ['generateContent'],
              thinking: true
            },
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ['generateContent'],
              thinking: true
            },
            {
              name: 'models/gemini-nano-banana-2.1',
              displayName: 'Nano Banana 2.1 Image',
              inputTokenLimit: 32_768,
              outputTokenLimit: 8_192,
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-3.1-flash-image',
              displayName: 'Gemini 3.1 Flash Image',
              inputTokenLimit: 32_768,
              outputTokenLimit: 8_192,
              supportedGenerationMethods: ['generateContent']
            },
            {
              name: 'models/gemini-3.8-flash-tts',
              displayName: 'Gemini 3.8 Flash TTS',
              inputTokenLimit: 32_768,
              outputTokenLimit: 8_192,
              supportedGenerationMethods: ['generateContent']
            }
          ]
        })
      );
    });

    const geminiKey = ['AIza', 'demo', 'gemini', 'live', 'e2e15'].join('-');
    const geminiFetched = await store.fetchProviderModels(
      'gemini',
      geminiKey,
      upstream.rootUrl,
      'gemini'
    );
    expect(geminiFetched.source).toBe('remote');

    const ids = geminiFetched.models.map((m) => m.id);
    expect(ids).toContain('gemini-4-hydrogen');
    expect(ids).toContain('gemini-2.5-flash');
    expect(ids).toContain('gemini-2.5-pro');
    expect(ids).not.toContain('gemini-nano-banana-2.1');
    expect(ids).not.toContain('gemini-3.1-flash-image');
    expect(ids).not.toContain('gemini-3.8-flash-tts');

    const gem25Flash = geminiFetched.models.find((m) => m.id === 'gemini-2.5-flash');
    expect(gem25Flash?.supportedReasoningEfforts).toEqual(['none', 'low', 'medium', 'high']);
    expect(gem25Flash?.thinkingMetadataSource).toBe('catalog');

    const gem25Pro = geminiFetched.models.find((m) => m.id === 'gemini-2.5-pro');
    expect(gem25Pro?.supportedReasoningEfforts).toEqual(['low', 'medium', 'high']);
    expect(gem25Pro?.thinkingMetadataSource).toBe('catalog');
  });

  it('E2E-16: supports lossless Big -> Small -> Big cross-provider switching, sanitizes foreign thinking/callIds, and recalls Topic A via recall_session_history', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    // Configure a second, small-context Anthropic model (`effectiveContextLimit: 4_000`)
    const anthKey = ['sk', 'ant', 'demo', 'e2e16', '0001'].join('-');
    await store.setProviderCredential('anthropic', anthKey, upstream.rootUrl, 'anthropic');
    await store.updateModelConfig({
      modelId: 'claude-small-e2e',
      displayName: 'Claude Small E2E',
      provider: 'anthropic',
      providerId: 'anthropic',
      dialect: 'anthropic-messages',
      enabled: true,
      maxContextWindow: 16_000,
      effectiveContextLimit: 4_000,
      maxOutputTokens: 1_024,
      trustDomain: 'public_cloud',
      baseUrl: upstream.rootUrl,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high'],
      defaultReasoningEffort: 'low'
    });

    const workspaceDir = await makeTempDir('fugue-live-e2e-lossless-');
    await writeFile(path.join(workspaceDir, 'topic-a.txt'), 'TOPIC_A_FILE_DATA_551\n', 'utf8');
    const project = await store.registerProject('lossless-repo', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Multi-Model Switcher',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    const topicAPadding = 'ALPHA_DETAIL_'.repeat(500);
    const topicBPadding = 'BETA_DETAIL_'.repeat(500);
    let dsTurn = 0;
    upstream.setChatHandler((req, _idx, res) => {
      const turn = dsTurn++;
      if (turn === 0) {
        // Big DeepSeek Turn 1a: emit foreign thinking + odd non-Anthropic callId
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['FOREIGN_DEEPSEEK_THOUGHT_DO_NOT_REPLAY_TO_CLAUDE'],
            toolCalls: [
              {
                callId: 'weird.call:id/with spaces/and/extra/length/012345678901234567890123456789',
                name: 'read_file',
                args: { path: 'topic-a.txt' }
              }
            ],
            inputTokens: 2_600,
            outputTokens: 60
          })
        );
        return;
      }
      if (turn === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['FOREIGN_DEEPSEEK_THOUGHT_T1B'],
            text: [`Recorded ALPHA_SECRET_MARKER_771 and file token. ${topicAPadding}`],
            inputTokens: 3_100,
            outputTokens: 120
          })
        );
        return;
      }
      if (turn === 2) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['FOREIGN_DEEPSEEK_THOUGHT_T2'],
            text: [`Logged BETA_CONTEXT_BLOCK_882 cleanly. ${topicBPadding}`],
            inputTokens: 4_800,
            outputTokens: 120
          })
        );
        return;
      }
      // Turn 4 (Back on Big DeepSeek!): verify lossless restoration & zero foreign Claude thinking!
      const serialized = JSON.stringify(req.body?.messages ?? []);
      expect(serialized).toContain('ALPHA_SECRET_MARKER_771');
      expect(serialized).toContain('BETA_CONTEXT_BLOCK_882');
      expect(serialized).toContain('GAMMA_SMALL_MODEL_REPLY_993');
      expect(serialized).not.toContain('FOREIGN_CLAUDE_THOUGHT_DO_NOT_REPLAY_TO_DEEPSEEK');
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['Restored full verbatim history across Big -> Small -> Big seamlessly.'],
          inputTokens: 5_200,
          outputTokens: 40
        })
      );
    });

    let anthStage = 0;
    upstream.setAnthropicHandler((req, _idx, res) => {
      const bodyStr = JSON.stringify(req.body ?? {});
      const hasTools = Array.isArray(req.body?.tools) && req.body.tools.length > 0;
      // Compaction / State-Card summarizer call NEVER passes tool definitions
      if (!hasTools) {
        writeAnthropicSse(res, {
          text: JSON.stringify({
            sessionGoal: 'Track Topic A and Topic B across model switches',
            completedSteps: ['Inspected topic-a.txt and recorded Topic A/B'],
            activeFocus: 'Switching to small model with non-destructive projection',
            topicCue: 'ALPHA_SECRET_MARKER_771, BETA_CONTEXT_BLOCK_882',
            decisions: [],
            openQuestions: [],
            ruledOutHypotheses: [],
            modifiedFiles: []
          }),
          inputTokens: 1_200,
          outputTokens: 80
        });
        return;
      }

      // Verify cross-provider replay sanitization on every Anthropic turn!
      expect(bodyStr).not.toContain('FOREIGN_DEEPSEEK_THOUGHT_DO_NOT_REPLAY_TO_CLAUDE');
      expect(bodyStr).not.toContain('FOREIGN_DEEPSEEK_THOUGHT_T1B');
      expect(bodyStr).not.toContain('FOREIGN_DEEPSEEK_THOUGHT_T2');
      const messages = (req.body?.messages as Array<{ content?: Array<Record<string, unknown>> }>) ?? [];
      for (const m of messages) {
        for (const blk of m.content ?? []) {
          if (blk.type === 'tool_use' && typeof blk.id === 'string') {
            expect(blk.id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
          }
          if (blk.type === 'tool_result' && typeof blk.tool_use_id === 'string') {
            expect(blk.tool_use_id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
          }
        }
      }

      if (anthStage === 0) {
        anthStage += 1;
        writeAnthropicSse(res, {
          thinking: 'FOREIGN_CLAUDE_THOUGHT_DO_NOT_REPLAY_TO_DEEPSEEK',
          thinkingSignature: 'sig_claude_e2e16',
          toolCalls: [
            {
              callId: 'call_recall_topic_a',
              name: 'recall_session_history',
              args: { query: 'ALPHA_SECRET_MARKER_771' }
            }
          ],
          inputTokens: 1_900,
          outputTokens: 60
        });
        return;
      }

      // Second small-model turn: assert recall_session_history returned verbatim Topic A!
      expect(bodyStr).toContain('ALPHA_SECRET_MARKER_771');
      writeAnthropicSse(res, {
        thinking: 'FOREIGN_CLAUDE_THOUGHT_DO_NOT_REPLAY_TO_DEEPSEEK',
        thinkingSignature: 'sig_claude_e2e16_b',
        text: 'GAMMA_SMALL_MODEL_REPLY_993: Recalled ALPHA_SECRET_MARKER_771 cleanly.',
        inputTokens: 2_100,
        outputTokens: 55
      });
    });

    // Turn 1 & Turn 2 on Big DeepSeek (512K)
    await store.sendPrompt(`Topic A kickoff: remember ALPHA_SECRET_MARKER_771. ${topicAPadding}`);
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some((m) => m.agentId === agent.agentId && m.text.includes('ALPHA_SECRET_MARKER_771')),
      'Big model Turn 1 complete'
    );

    await store.sendPrompt(`Topic B update: remember BETA_CONTEXT_BLOCK_882. ${topicBPadding}`);
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some((m) => m.agentId === agent.agentId && m.text.includes('BETA_CONTEXT_BLOCK_882')),
      'Big model Turn 2 complete'
    );

    // Switch Big -> Small (Anthropic 4K): non-destructive projection + recall_session_history
    await store.updateAgentConfig(agent.agentId, { modelId: 'claude-small-e2e' });
    await store.sendPrompt('What was the Topic A secret marker?');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some((m) => m.agentId === agent.agentId && m.text.includes('GAMMA_SMALL_MODEL_REPLY_993')),
      'Small model Turn 3 + recall complete'
    );

    // Assert small model used a compacted projection without triggering any approval for recall_session_history
    expect(store.getSnapshot().approvals).toHaveLength(0);
    const smallTurns = store
      .getSnapshot()
      .inspectorTurns.filter((t) => t.agentId === agent.agentId && t.modelId === 'claude-small-e2e');
    expect(smallTurns.some((t) => t.projection?.isCompactedProjection === true)).toBe(true);

    // Switch BACK Small -> Big (DeepSeek 512K): verify full lossless restoration!
    await store.updateAgentConfig(agent.agentId, { modelId: 'deepseek-flash' });
    await store.sendPrompt('Confirm full verbatim history after switching back to big model.');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some(
          (m) =>
            m.agentId === agent.agentId &&
            m.text.includes('Restored full verbatim history across Big -> Small -> Big seamlessly.')
        ),
      'Big model Turn 4 lossless restoration complete'
    );
  });

  it('E2E-17: verifies 1h updater interval, syncNativeMenuLocale IPC calls, and immediate model-switch context projection status recalculation', async () => {
    // 1. Assert 1-hour periodic updater interval constant
    expect(AUTO_CHECK_INTERVAL_MS).toBe(60 * 60 * 1_000);

    // 2. Assert syncNativeMenuLocale invokes `set_menu_locale` cleanly for zh-CN & en-US
    const invokedMenus: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invokeStub = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      invokedMenus.push({ cmd, args });
      return undefined as T;
    };
    await syncNativeMenuLocale('zh-CN', { invokeTauri: invokeStub });
    await syncNativeMenuLocale('en-US', { invokeTauri: invokeStub });
    expect(invokedMenus).toEqual([
      { cmd: 'set_menu_locale', args: { locale: 'zh-CN' } },
      { cmd: 'set_menu_locale', args: { locale: 'en-US' } }
    ]);

    // 3. Verify getAgentContextProjectionStatus recalculates immediately upon model switch
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);
    await store.updateModelConfig({
      modelId: 'deepseek-tiny-4k',
      displayName: 'DeepSeek Tiny 4K',
      provider: 'openai-compat',
      providerId: 'deepseek',
      dialect: 'deepseek-reasoning',
      enabled: true,
      maxContextWindow: 8_192,
      effectiveContextLimit: 4_000,
      maxOutputTokens: 1_024,
      trustDomain: 'public_cloud',
      baseUrl: upstream.baseUrl
    });

    upstream.setChatHandler((_req, _idx, res) => {
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['Context baseline turn finished.'],
          inputTokens: 3_600,
          outputTokens: 40
        })
      );
    });

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;
    await store.sendPrompt(`Large prompt baseline ${'context_chunk '.repeat(1200)}`);
    await waitForTurnComplete(store, agentId, 2);

    const statusBefore = store.getAgentContextProjectionStatus(agentId);
    expect(statusBefore).not.toBeNull();
    expect(statusBefore?.targetModelId).toBe('deepseek-flash');
    expect(statusBefore?.isModelSwitched).toBe(false);
    expect(statusBefore?.exceedsModelThreshold).toBe(false);

    // Switch to tiny 4K model -> projection status recalculates IMMEDIATELY without needing another LLM call!
    await store.updateAgentConfig(agentId, { modelId: 'deepseek-tiny-4k' });
    const statusSmall = store.getAgentContextProjectionStatus(agentId);
    expect(statusSmall).not.toBeNull();
    expect(statusSmall?.targetModelId).toBe('deepseek-tiny-4k');
    expect(statusSmall?.isModelSwitched).toBe(true);
    expect(statusSmall?.effectiveContextLimit).toBe(4_000);
    expect(statusSmall?.exceedsModelThreshold).toBe(true);
    expect(statusSmall!.usagePercent).toBeGreaterThanOrEqual(75);

    // Switch back to 512K model -> immediately clears exceedsModelThreshold
    await store.updateAgentConfig(agentId, { modelId: 'deepseek-flash' });
    const statusBack = store.getAgentContextProjectionStatus(agentId);
    expect(statusBack?.targetModelId).toBe('deepseek-flash');
    expect(statusBack?.exceedsModelThreshold).toBe(false);
  });
  }
);
