import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatImageAttachment, SwarmSessionSnapshot } from '@fugue/protocol';
import {
  MarkdownContent,
  hasRichMarkdownOrMath,
  parseMarkdownBlocks,
  renderKatexHtml
} from './components/MarkdownContent';
import {
  SwarmHiveGraph,
  buildSwarmHiveStepSnapshot,
  computeSwarmHiveHexPoints
} from './components/SwarmHiveGraph';
import {
  AUTO_CHECK_INTERVAL_MS,
  GENERAL_PROJECT_ID,
  WorkbenchStore,
  browserTabBoundsFast,
  isDesktopShell,
  isElectronShell,
  pickKbFile,
  ptyAttachOrSpawn,
  syncNativeMenuLocale,
  type FugueDesktopApi,
  type UpdaterClient,
  type WorkbenchState
} from './index';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..', '..', '..');
const BUILT_DAEMON_ENTRY = path.resolve(REPO_ROOT, 'packages/orchestrator/dist/daemon-main.js');
const BUNDLED_DAEMON_ENTRY = path.resolve(REPO_ROOT, 'apps/desktop/resources/daemon.mjs');
const BUILT_ELECTRON_MAIN = path.resolve(REPO_ROOT, 'apps/desktop/dist-electron/main.cjs');
const BUILT_ELECTRON_PRELOAD = path.resolve(REPO_ROOT, 'apps/desktop/dist-electron/preload.cjs');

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
  embeddingsRequests: CapturedUpstreamRequest[];
  setChatHandler(handler: UpstreamChatHandler): void;
  setAnthropicHandler(handler: UpstreamChatHandler): void;
  setEmbeddingsHandler(
    handler: (req: CapturedUpstreamRequest, res: ServerResponse) => void | Promise<void>
  ): void;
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
  const embeddingsRequests: CapturedUpstreamRequest[] = [];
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

  let embeddingsHandler: (req: CapturedUpstreamRequest, res: ServerResponse) => void | Promise<void> = (
    req,
    res
  ) => {
    const rawInput = req.body?.input;
    const inputs = Array.isArray(rawInput) ? rawInput.map((item) => String(item)) : [String(rawInput ?? '')];
    const data = inputs.map((text, index) => {
      const vec = new Array<number>(16).fill(0);
      for (let i = 0; i < text.length; i += 1) {
        vec[i % 16] = (vec[i % 16] ?? 0) + ((text.charCodeAt(i) % 31) + 1) / 31;
      }
      const norm = Math.hypot(...vec) || 1;
      return {
        object: 'embedding',
        index,
        embedding: vec.map((v) => v / norm)
      };
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        object: 'list',
        model: String(req.body?.model ?? 'text-embedding-3-small'),
        data
      })
    );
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
      if (captured.method === 'POST' && captured.url.split('?')[0]?.endsWith('/embeddings')) {
        embeddingsRequests.push(captured);
        await embeddingsHandler(captured, res);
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
    embeddingsRequests,
    setChatHandler(handler) {
      chatHandler = handler;
    },
    setAnthropicHandler(handler) {
      anthropicHandler = handler;
    },
    setEmbeddingsHandler(handler) {
      embeddingsHandler = handler;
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

async function spawnRealDaemon(
  dataDir: string,
  entryPath = resolveDaemonScriptPath(),
  extraEnv: Record<string, string> = {}
): Promise<SpawnedDaemonHandle> {
  const token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [entryPath], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? tmpdir(),
      FUGUE_DATA_DIR: dataDir,
      FUGUE_DAEMON_TOKEN: token,
      FUGUE_DAEMON_PORT: '0',
      FUGUE_ALLOWED_ORIGINS: 'fugue://app,tauri://localhost,http://127.0.0.1:5173',
      ...extraEnv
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
  options?: {
    onRestartDaemon?: () => Promise<SpawnedDaemonHandle>;
    onOpenExternalUrl?: (url: string) => void;
  }
): Promise<WorkbenchStore> {
  let current = daemon;
  (globalThis as unknown as { window?: unknown }).window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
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
        if (cmd === 'open_external_url') {
          if (typeof args?.url === 'string') {
            options?.onOpenExternalUrl?.(args.url);
          }
          return undefined;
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

    // Persisted file on disk was healed too (keyed by P1-16 composite provider/baseUrl/modelId key)
    const onDisk = JSON.parse(
      await readFile(path.join(dataDir, 'runtime-settings.json'), 'utf8')
    ) as { configuredModels: Record<string, { modelId?: string; effectiveContextLimit: number }> };
    const diskModels = Object.values(onDisk.configuredModels);
    expect(diskModels.find((m) => m.modelId === 'deepseek-flash')?.effectiveContextLimit).toBe(512_000);
    expect(diskModels.find((m) => m.modelId === 'deepseek-v4-pro')?.effectiveContextLimit).toBe(96_000);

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

  it('E2E-09: keeps standalone __general__ chat clean (mounts only general-purpose tools, zero workspace/collab/empty-KB tools, model identity injected, no greeting Goal Anchor)', async () => {
    const { dataDir, upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;

    await store.sendPrompt('你好');
    await waitForTurnComplete(store, agentId, 2);

    expect(upstream.chatRequests).toHaveLength(1);
    const body = upstream.chatRequests[0]!.body!;
    const rawTools =
      (body.tools as Array<{ function?: { name?: string }; name?: string }> | undefined) ?? [];
    const toolNames = rawTools
      .map((t) => t.function?.name ?? t.name ?? '')
      .filter((name) => name.length > 0)
      .sort();
    expect(toolNames).toEqual([
      'ask_user_choice',
      'list_peer_agents',
      'open_url',
      'read_peer_context',
      'record_learned_rule',
      'send_peer_message',
      'update_plan',
      'web_fetch',
      'web_search'
    ]);
    for (const forbidden of [
      'read_file',
      'write_file',
      'edit_file',
      'list_dir',
      'find_files',
      'search_files',
      'run_shell',
      'knowledge_search',
      'swarm_spawn_worker'
    ]) {
      expect(toolNames).not.toContain(forbidden);
    }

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

    // Phase A (auto mode): redline #4 (`git clean`) triggers approval;
    // rememberForSession allows subsequent `git clean -f b.tmp` without prompting again
    execFileSync('git', ['init'], { cwd: workspaceDir, stdio: 'ignore' });
    await writeFile(path.join(workspaceDir, 'a.tmp'), 'tmp-a\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'b.tmp'), 'tmp-b\n', 'utf8');
    let phase = 'remember';
    let phaseTurn = 0;
    upstream.setChatHandler((_req, _idx, res) => {
      if (phase === 'remember') {
        if (phaseTurn === 0) {
          phaseTurn += 1;
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_clean_a', name: 'run_shell', args: { command: 'git clean -f a.tmp' } }]
            })
          );
          return;
        }
        if (phaseTurn === 1) {
          phaseTurn += 1;
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_clean_b', name: 'run_shell', args: { command: 'git clean -f b.tmp' } }]
            })
          );
          return;
        }
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['Both git clean commands succeeded.'] })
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

    await store2.sendPrompt('Clean a.tmp then b.tmp');
    const approvalA = await waitForState(
      store2,
      (s) =>
        s.approvals.some(
          (a) => a.agentId === agent.agentId && a.callId === 'call_clean_a' && a.status === 'pending'
        ),
      'Approval required for git clean -f a.tmp'
    );
    expect(approvalA.approvals.find((a) => a.callId === 'call_clean_a')?.toolName).toBe('run_shell');

    // Approve with rememberForSession = true -> git clean -f b.tmp must NOT ask again!
    await store2.resolveToolApproval('call_clean_a', true, undefined, true);
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        s.messages.some(
          (m) => m.agentId === agent.agentId && m.text.includes('Both git clean commands succeeded.')
        ),
      'Both git clean commands completed'
    );
    expect(store2.getSnapshot().approvals.some((a) => a.callId === 'call_clean_b')).toBe(false);
    expect(existsSync(path.join(workspaceDir, 'a.tmp'))).toBe(false);
    expect(existsSync(path.join(workspaceDir, 'b.tmp'))).toBe(false);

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

  it('E2E-18: renders Rivlin-Ericksen inline & multi-line display KaTeX math with zero errors while preserving currency and code fences verbatim', () => {
    const userPrompt = [
      '设不可压缩二阶流体的密度为 $\\rho > 0$，满足 $\\alpha_1 + \\alpha_2 = 0$，其柯西应力张量为：',
      '$$\\mathbf{T} = -p\\mathbf{I} + \\mu\\mathbf{A}_1 + \\alpha_1\\mathbf{A}_2 + \\alpha_2\\mathbf{A}_1^2 \\tag{1}$$',
      '求刚体旋转速度场 $\\mathbf{v} = \\boldsymbol{\\Omega} \\times \\mathbf{r}$ 下的压力梯度 $\\frac{\\partial p}{\\partial r}$。'
    ].join('\n\n');

    const assistantDerivation = [
      '### 1. 速度梯度矩阵与 Rivlin-Ericksen 张量',
      '对于角速度 $\\boldsymbol{\\Omega} = (0, 0, \\Omega)^T$ 的刚体旋转，速度梯度张量 $L = \\nabla \\mathbf{v}$ 为反对称矩阵：',
      '$$',
      'L = \\begin{pmatrix}',
      '0 & -\\Omega & 0 \\\\',
      '\\Omega & 0 & 0 \\\\',
      '0 & 0 & 0',
      '\\end{pmatrix}',
      '$$',
      '因为 $L + L^T = \\mathbf{0}$，所以 $\\mathbf{A}_1 = L + L^T = \\mathbf{0}$ 且 $\\mathbf{A}_2 = \\mathbf{0}$。',
      '\\[',
      '\\frac{\\partial p}{\\partial r} = \\rho \\Omega^2 r',
      '\\]',
      '注意预算示例 $100 以及区间 $10 to $20（US$10-$20）和转义 \\$50 不得误判为公式，行内代码 `$x^2$` 保持原样：',
      '```latex',
      '$$\\mathbf{T}_{raw} = \\alpha_1 \\mathbf{A}_2$$',
      '```'
    ].join('\n');

    // 1. User-bubble detection triggers on LaTeX math but NOT on plain currency prose
    expect(hasRichMarkdownOrMath(userPrompt)).toBe(true);
    expect(hasRichMarkdownOrMath('其中 $\\rho > 0$ 且 $\\alpha_1 + \\alpha_2 = 0$')).toBe(true);
    expect(hasRichMarkdownOrMath('Budget is $100 today and $10 to $20 per item (US$10-$20).')).toBe(false);

    // 2. Block parser extracts display math cleanly and keeps fenced latex code intact
    const userBlocks = parseMarkdownBlocks(userPrompt);
    expect(userBlocks.some((b) => b.type === 'math' && b.tex.includes('\\mathbf{T}'))).toBe(true);

    const blocks = parseMarkdownBlocks(assistantDerivation);
    const mathBlocks = blocks.filter((b) => b.type === 'math');
    expect(mathBlocks).toHaveLength(2);
    expect(mathBlocks[0]?.type === 'math' && mathBlocks[0].tex).toContain('\\begin{pmatrix}');
    expect(mathBlocks[1]?.type === 'math' && mathBlocks[1].tex).toContain('\\frac{\\partial p}{\\partial r}');
    const codeBlocks = blocks.filter((b) => b.type === 'code');
    expect(codeBlocks).toHaveLength(1);
    expect(codeBlocks[0]?.type === 'code' && codeBlocks[0].code).toContain('\\mathbf{T}_{raw}');

    // 3. Direct KaTeX HTML verification (zero katex-error)
    const inlineHtml = renderKatexHtml('\\rho > 0,\\; \\alpha_1 + \\alpha_2 = 0', false);
    expect(inlineHtml).toContain('class="katex"');
    expect(inlineHtml).not.toContain('katex-error');

    const matrixHtml = renderKatexHtml(
      'L = \\begin{pmatrix} 0 & -\\Omega & 0 \\\\ \\Omega & 0 & 0 \\\\ 0 & 0 & 0 \\end{pmatrix}',
      true
    );
    expect(matrixHtml).toContain('class="katex-display"');
    expect(matrixHtml).not.toContain('katex-error');

    // 4. Full React SSR render verifies BOTH user-bubble compact MarkdownContent and full assistant output
    const userHtml = renderToStaticMarkup(createElement(MarkdownContent, { text: userPrompt, compact: true }));
    expect(userHtml).toContain('md-prose-compact');
    expect(userHtml).toContain('fg-math-display');
    expect(userHtml).toContain('fg-math-inline');
    expect(userHtml).toContain('katex-display');
    expect(userHtml).not.toContain('katex-error');

    const assistantHtml = renderToStaticMarkup(createElement(MarkdownContent, { text: assistantDerivation }));
    expect(assistantHtml).toContain('fg-math-display');
    expect(assistantHtml).toContain('fg-math-inline');
    expect(assistantHtml).toContain('katex-display');
    expect(assistantHtml).not.toContain('katex-error');
    // Currency and inline/fenced code preserved verbatim
    expect(assistantHtml).toContain('$100');
    expect(assistantHtml).toContain('$10 to $20');
    expect(assistantHtml).toContain('US$10-$20');
    expect(assistantHtml).toContain('<code class="md-inline-code">$x^2$</code>');
    expect(assistantHtml).toContain('\\mathbf{T}_{raw}');
  });

  it('E2E-19: runs smart standalone general-purpose tools (ask_user_choice live suspend/resume + open_url preview/external + replay dedup)', async () => {
    const dataDir = await makeTempDir('fugue-live-e2e19-');
    const upstream = await startMockUpstreamServer();
    cleanups.push(() => upstream.close());

    const daemon = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon.stopGracefully();
    });

    const openedExternalUrls: string[] = [];
    const store = await connectLiveStore(daemon, {
      onOpenExternalUrl: (url) => {
        openedExternalUrls.push(url);
      }
    });
    cleanups.push(() => store.dispose());
    await enableDeepSeekFlash(store, upstream);

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;

    upstream.setChatHandler((req, idx, res) => {
      if (idx === 0) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['用户没有指定视频平台，先发起交互式选择卡片'],
            toolCalls: [
              {
                callId: 'call_choice_platform',
                name: 'ask_user_choice',
                args: {
                  question: '你想在哪个平台观看《星际穿越》4K 深度解析？',
                  options: [
                    { id: 'bilibili', label: 'B站 · 4K 深度解析', description: '弹幕氛围好，支持中英双语字幕' },
                    { id: 'youtube', label: 'YouTube · 4K HDR', description: '原片画质最高' },
                    { id: 'iqiyi', label: '爱奇艺 · 杜比视界', description: '正版高码率片源' }
                  ],
                  allowMultiple: false,
                  allowCustomInput: true
                }
              }
            ]
          })
        );
        return;
      }

      if (idx === 1) {
        const serialized = JSON.stringify(req.body?.messages ?? []);
        expect(serialized).toContain('bilibili');
        expect(serialized).toContain('B站 · 4K 深度解析');
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['用户选择了 B站，同时在右侧预览面板打开并弹出外部备份链接'],
            toolCalls: [
              {
                callId: 'call_open_preview',
                name: 'open_url',
                args: {
                  url: 'https://www.bilibili.com/video/BV1interstellar4k',
                  target: 'preview_panel',
                  title: '《星际穿越》4K 深度解析'
                }
              },
              {
                callId: 'call_open_external',
                name: 'open_url',
                args: {
                  url: 'https://www.youtube.com/watch?v=interstellar4k',
                  target: 'external_browser',
                  title: 'YouTube 4K Backup'
                }
              }
            ]
          })
        );
        return;
      }

      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['已为你选定 B站 并在右侧预览面板打开《星际穿越》4K 深度解析。']
        })
      );
    });

    await store.sendPrompt('帮我找《星际穿越》4K 深度解析并打开播放');

    // Wait while turn is SUSPENDED waiting for human choice via live SSE interaction.choice_requested
    await waitForState(
      store,
      (s) => (s.pendingChoicesByAgent[agentId]?.length ?? 0) === 1,
      'pending ask_user_choice received live'
    );
    expect(store.getSnapshot().approvals).toHaveLength(0);
    expect(store.getSnapshot().pendingChoicesByAgent[agentId]?.[0]?.callId).toBe('call_choice_platform');

    // Resolve choice via real session.answerChoice RPC -> model resumes cleanly
    await store.submitUserChoice(agentId, 'call_choice_platform', {
      selectedOptionIds: ['bilibili']
    });

    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentId] &&
        s.messages.some(
          (m) => m.agentId === agentId && m.role === 'assistant' && m.text.includes('已为你选定 B站')
        ),
      'E2E-19 standalone choice + open_url complete'
    );

    const snap = store.getSnapshot();
    expect(snap.pendingChoicesByAgent[agentId]).toBeUndefined();
    const resolvedChoice = Object.values(snap.resolvedChoicesByCallId).find(
      (c) => c.callId === 'call_choice_platform'
    );
    expect(resolvedChoice).toMatchObject({
      callId: 'call_choice_platform',
      selectedOptionIds: ['bilibili'],
      selectedLabels: ['B站 · 4K 深度解析']
    });
    expect(snap.previewUrlByAgent[agentId]).toBe('https://www.bilibili.com/video/BV1interstellar4k');
    expect(snap.inspectorOpen).toBe(true);
    expect(snap.rightPanelTab).toBe('preview');
    expect(openedExternalUrls).toEqual(['https://www.youtube.com/watch?v=interstellar4k']);

    // Reconnect a brand-new WorkbenchStore against the same daemon -> history/SSE replay must NEVER re-open external URLs!
    store.dispose();
    const replayedUrls: string[] = [];
    const store2 = await connectLiveStore(daemon, {
      onOpenExternalUrl: (url) => {
        replayedUrls.push(url);
      }
    });
    cleanups.push(() => store2.dispose());
    store2.selectAgent(agentId);
    await new Promise((r) => setTimeout(r, 250));
    expect(replayedUrls).toEqual([]);
  });

  it('E2E-20: orchestrates a live /swarm session with heterogeneous models, peer @mention board comms, reactive wait/wake, and swarm.* RPCs', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    // Enable second OpenAI-compat model (`deepseek-v4-pro`) and cross-provider Anthropic model (`claude-sonnet-e2e`)
    await store.updateModelConfig({
      modelId: 'deepseek-v4-pro',
      displayName: 'DeepSeek-V4-Pro',
      provider: 'openai-compat',
      providerId: 'deepseek',
      dialect: 'deepseek-reasoning',
      enabled: true,
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 32_768,
      trustDomain: 'public_cloud',
      baseUrl: upstream.baseUrl
    });
    const anthDemoKey = ['sk', 'ant', 'demo', 'e2e20', 'key'].join('-');
    await store.setProviderCredential('anthropic', anthDemoKey, upstream.rootUrl, 'anthropic');
    await store.updateModelConfig({
      modelId: 'claude-sonnet-e2e',
      displayName: 'Claude Sonnet E2E',
      provider: 'anthropic',
      providerId: 'anthropic',
      dialect: 'anthropic-messages',
      enabled: true,
      maxContextWindow: 200_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 8_192,
      trustDomain: 'public_cloud',
      baseUrl: upstream.rootUrl
    });

    const workspaceDir = await makeTempDir('fugue-live-e2e20-swarm-');
    await writeFile(path.join(workspaceDir, 'README.md'), '# Swarm E2E Workspace\n', 'utf8');
    const project = await store.registerProject('swarm-e2e-repo', workspaceDir);
    const coordinator = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Swarm Coordinator',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    let coordinatorStep = 0;
    let coderPostedDone = false;
    let coderWaitedOnce = false;
    let researcherStep = 0;

    // OpenAI-compat handler serves Coordinator (`deepseek-flash`) and Worker 2 `coder` (`deepseek-v4-pro`)
    upstream.setChatHandler((req, _idx, res) => {
      const model = String(req.body?.model ?? '');
      const serialized = JSON.stringify(req.body?.messages ?? []);

      if (model === 'deepseek-v4-pro') {
        // Worker 2 (`coder`): wait for @researcher if handoff hasn't arrived yet; once arrived, post [done] to @coordinator
        if (coderPostedDone) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              text: ['已将最终实现结果同步给 @coordinator。'],
              inputTokens: 420,
              outputTokens: 35
            })
          );
          return;
        }
        if (serialized.includes('协议审计通过')) {
          coderPostedDone = true;
          writeSseChunks(
            res,
            makeChatSsePayload({
              thinking: ['收到 @researcher 审计结论，立即落地并向 @coordinator 汇报 [done]'],
              toolCalls: [
                {
                  callId: 'call_coder_post_done',
                  name: 'swarm_post_board',
                  args: {
                    content: '@coordinator [done] 全部实现已验证完成，测试全绿。',
                    mentions: ['coordinator']
                  }
                }
              ],
              inputTokens: 520,
              outputTokens: 60
            })
          );
          return;
        }
        if (!coderWaitedOnce) {
          coderWaitedOnce = true;
          writeSseChunks(
            res,
            makeChatSsePayload({
              thinking: ['等待 @researcher 在公告板发布审计结论'],
              toolCalls: [
                {
                  callId: 'call_coder_wait',
                  name: 'swarm_wait_board',
                  args: { sinceSeq: 2, mentionsOnly: true }
                }
              ],
              inputTokens: 360,
              outputTokens: 40
            })
          );
          return;
        }
        writeSseChunks(
          res,
          makeChatSsePayload({
            text: ['已进入零 Token 休眠，等待 @researcher 交接。'],
            inputTokens: 380,
            outputTokens: 30
          })
        );
        return;
      }

      // Coordinator (`deepseek-flash`)
      if (serialized.includes('全部实现已验证完成')) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            text: ['蜂群协作已圆满完成：已汇总 @researcher 审计结论与 @coder 落地结果。'],
            inputTokens: 840,
            outputTokens: 70
          })
        );
        return;
      }

      coordinatorStep += 1;
      if (coordinatorStep === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['创建 2 位异构模型专家并行的蜂群任务'],
            toolCalls: [
              {
                callId: 'call_spawn_researcher',
                name: 'swarm_spawn_worker',
                args: {
                  name: 'researcher',
                  roleDirective: '负责协议安全审计，完成后在公告板 @coder 交接。',
                  brief: '请立即完成协议审计，并通过 swarm_post_board 向 @coder 发送交接结论。',
                  modelId: 'claude-sonnet-e2e',
                  title: 'v0.3.0 蜂群架构联调',
                  goal: '跨模型并发完成协议审计与代码落地验证'
                }
              },
              {
                callId: 'call_spawn_coder',
                name: 'swarm_spawn_worker',
                args: {
                  name: 'coder',
                  roleDirective: '等待 @researcher 交接后完成实现，并向 @coordinator 汇报 [done]。',
                  brief: '收到 @researcher 结论后，在公告板向 @coordinator 汇报 [done]。',
                  modelId: 'deepseek-v4-pro'
                }
              }
            ],
            inputTokens: 610,
            outputTokens: 90
          })
        );
        return;
      }

      if (coordinatorStep === 2) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            thinking: ['两位专家已就位，注册零 Token 响应式等待'],
            toolCalls: [
              {
                callId: 'call_coord_wait',
                name: 'swarm_wait_board',
                args: { sinceSeq: 2, mentionsOnly: true }
              }
            ],
            inputTokens: 660,
            outputTokens: 45
          })
        );
        return;
      }

      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['已委派 @researcher (Claude) 与 @coder (DeepSeek) 并发执行，等待汇总。'],
          inputTokens: 700,
          outputTokens: 50
        })
      );
    });

    // Anthropic handler serves Worker 1 `researcher` (`claude-sonnet-e2e`)
    upstream.setAnthropicHandler((_req, _idx, res) => {
      researcherStep += 1;
      if (researcherStep === 1) {
        writeAnthropicSse(res, {
          thinking: '完成协议边界审查，立即在公告板通知 @coder',
          thinkingSignature: 'sig_e2e20_researcher',
          toolCalls: [
            {
              callId: 'call_researcher_post',
              name: 'swarm_post_board',
              args: {
                content: '@coder 协议审计通过，边界无漏洞，可以落地实现。',
                mentions: ['coder']
              }
            }
          ],
          inputTokens: 480,
          outputTokens: 65
        });
        return;
      }
      writeAnthropicSse(res, {
        text: '协议审计结论已发布至公告板并交接给 @coder。',
        inputTokens: 510,
        outputTokens: 40
      });
    });

    // Trigger Swarm directly via `/swarm ` slash prefix!
    await store.sendPrompt('/swarm 并发完成架构审计与代码落地');

    // Wait for Coordinator to wake reactively after @coder's [done] post and produce final summary!
    await waitForState(
      store,
      (s) =>
        s.messages.some(
          (m) =>
            m.agentId === coordinator.agentId &&
            m.role === 'assistant' &&
            m.text.includes('蜂群协作已圆满完成')
        ),
      'E2E-20 swarm reactive wakeup & completion',
      15_000
    );

    // 1. Live swarm.updated SSE populated swarmSessionsByAgent + auto-opened 'swarm' tab
    const liveSwarm = store.getSnapshot().swarmSessionsByAgent[coordinator.agentId];
    expect(liveSwarm).toBeDefined();
    expect(liveSwarm?.title).toBe('v0.3.0 蜂群架构联调');
    expect(liveSwarm?.workers).toHaveLength(2);
    expect(liveSwarm?.workers.map((w) => [w.name, w.modelId])).toEqual([
      ['researcher', 'claude-sonnet-e2e'],
      ['coder', 'deepseek-v4-pro']
    ]);
    expect(liveSwarm?.boardMessages.length).toBeGreaterThanOrEqual(4);
    expect(liveSwarm?.boardMessages.some((m) => m.content.includes('@coder 协议审计通过'))).toBe(true);
    expect(liveSwarm?.boardMessages.some((m) => m.content.includes('@coordinator [done]'))).toBe(true);
    expect(store.getSnapshot().inspectorOpen).toBe(true);
    expect(store.getSnapshot().rightPanelTab).toBe('swarm');

    // 2. swarm.getSession RPC matches live snapshot
    const fetchedSwarm = await store.refreshSwarmSession(coordinator.agentId);
    expect(fetchedSwarm?.swarmId).toBe(liveSwarm?.swarmId);
    expect(fetchedSwarm?.workers).toHaveLength(2);

    // 3. swarm.getWorkerMessages RPC returns researcher's real transcript
    const researcherWorker = liveSwarm!.workers.find((w) => w.name === 'researcher')!;
    const researcherMessages = await store.loadSwarmWorkerMessages(
      researcherWorker.agentId,
      project.projectId
    );
    expect(researcherMessages.length).toBeGreaterThanOrEqual(2);
    expect(researcherMessages.some((m) => m.text.includes('协议审计结论已发布'))).toBe(true);

    // 4. swarm.stopAll RPC cleanly stops the swarm and updates SSE snapshot
    await store.stopSwarm(coordinator.agentId);
    await waitForState(
      store,
      (s) => s.swarmSessionsByAgent[coordinator.agentId]?.status === 'stopped',
      'E2E-20 swarm stopped'
    );
    expect(store.getSnapshot().swarmSessionsByAgent[coordinator.agentId]?.status).toBe('stopped');
  });

  it('E2E-21: persists clamped swarmMaxWorkers (3..8) across restart, exposes hardware system.resourceStatus, and auto-creates default global KB collection on 0-collection import', async () => {
    const { dataDir, daemon, store } = await setupLiveEnv();

    // 1. Live hardware resource profile via authenticated system.resourceStatus RPC
    const statusRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e21-resource-status',
        method: 'system.resourceStatus',
        params: {}
      })
    });
    expect(statusRes.ok).toBe(true);
    const statusJson = (await statusRes.json()) as {
      result?: {
        status?: {
          profile?: {
            cpuCores: number;
            totalMemGb: number;
            freeMemGb: number;
            maxConcurrentRuns: number;
            maxConcurrentHeavyTools: number;
            tier: string;
          };
          activeRuns: number;
          activeHeavyTools: number;
        };
      };
      error?: unknown;
    };
    expect(statusJson.error).toBeUndefined();
    const hwStatus = statusJson.result?.status;
    expect(hwStatus).toBeDefined();
    expect(hwStatus!.profile!.cpuCores).toBeGreaterThanOrEqual(1);
    expect(hwStatus!.profile!.totalMemGb).toBeGreaterThan(0);
    expect(hwStatus!.profile!.maxConcurrentRuns).toBeGreaterThanOrEqual(1);
    expect(hwStatus!.profile!.maxConcurrentHeavyTools).toBeGreaterThanOrEqual(1);
    expect(['constrained', 'balanced', 'high_capacity']).toContain(hwStatus!.profile!.tier);

    // 2. swarmMaxWorkers clamping (1 -> 3, 99 -> 8) and persistence (7)
    await store.updateGeneralPreferences({ swarmMaxWorkers: 1 });
    expect(store.getSnapshot().generalPreferences.swarmMaxWorkers).toBe(3);

    await store.updateGeneralPreferences({ swarmMaxWorkers: 99 });
    expect(store.getSnapshot().generalPreferences.swarmMaxWorkers).toBe(8);

    await store.updateGeneralPreferences({ swarmMaxWorkers: 7 });
    expect(store.getSnapshot().generalPreferences.swarmMaxWorkers).toBe(7);

    // 3. Zero-dead-end KB import: with 0 collections, ingestKbDocument auto-creates default global collection!
    expect(store.getSnapshot().kbCollections).toHaveLength(0);
    const ingested = await store.ingestKbDocument({
      collectionId: '',
      scope: 'global',
      lineageId: 'doc-v031-arch',
      title: 'Fugue v0.3.1 Architecture Notes',
      version: '1.0.0',
      effectiveFrom: '2026-12-16',
      accessTier: 'internal',
      sourceUri: 'local://architecture-notes.md',
      content: '# Fugue v0.3.1\n\nClean Flat UI Discipline and adaptive concurrency architecture.'
    });
    expect(ingested.docId).toBeTruthy();
    expect(ingested.collectionId).toBeTruthy();
    const snapAfterKb = store.getSnapshot();
    expect(snapAfterKb.kbCollections).toHaveLength(1);
    expect(snapAfterKb.kbCollections[0]?.scope).toBe('global');
    expect(snapAfterKb.kbCollections[0]?.collectionId).toBe(ingested.collectionId);
    expect(snapAfterKb.kbDocuments.some((d) => d.docId === ingested.docId)).toBe(true);

    // 4. Restart daemon gracefully and verify swarmMaxWorkers=7 & auto-created KB persist cleanly!
    store.dispose();
    await daemon.stopGracefully();

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());

    expect(store2.getSnapshot().generalPreferences.swarmMaxWorkers).toBe(7);
    expect(store2.getSnapshot().kbCollections).toHaveLength(1);
    expect(store2.getSnapshot().kbCollections[0]?.collectionId).toBe(ingested.collectionId);
    expect(store2.getSnapshot().kbDocuments.some((d) => d.docId === ingested.docId)).toBe(true);
  });

  it('E2E-22: drives Codex dynamic multi-tab workbench (multi-terminal/browser/files, new-tab morph, ui.open_url auto-browser) and anti-lag SSE delta coalescing', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-live-e2e22-tabs-');
    await writeFile(path.join(workspaceDir, 'README.md'), '# Codex Tabs\n', 'utf8');
    const project = await store.registerProject('codex-tabs-repo', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Multi-Tab Worker',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    // 1. Open new-tab launcher & morph it in-place to a Files tab
    const launcherTab = store.openWorkbenchTab(agent.agentId, { kind: 'new-tab' });
    expect(launcherTab.kind).toBe('new-tab');
    expect(store.getSnapshot().activeWorkbenchTabIdByAgent[agent.agentId]).toBe(launcherTab.id);

    store.updateWorkbenchTab(agent.agentId, launcherTab.id, {
      kind: 'files',
      title: 'README.md',
      filePath: 'README.md'
    });
    const morphed = (store.getSnapshot().workbenchTabsByAgent[agent.agentId] ?? []).find(
      (t) => t.id === launcherTab.id
    );
    expect(morphed).toMatchObject({
      id: launcherTab.id,
      kind: 'files',
      title: 'README.md',
      filePath: 'README.md'
    });

    // 2. Open multiple simultaneous Terminal tabs and Browser tabs
    const termA = store.openWorkbenchTab(agent.agentId, {
      kind: 'terminal',
      title: '终端 1',
      reuseSingleton: false
    });
    const termB = store.openWorkbenchTab(agent.agentId, {
      kind: 'terminal',
      title: '终端 2',
      reuseSingleton: false
    });
    const webA = store.openWorkbenchTab(agent.agentId, {
      kind: 'browser',
      title: 'example.com',
      url: 'https://example.com/alpha',
      reuseSingleton: false
    });
    expect(termA.id).not.toBe(termB.id);
    expect(store.getSnapshot().workbenchTabsByAgent[agent.agentId]?.length).toBeGreaterThanOrEqual(4);
    expect(store.getSnapshot().activeWorkbenchTabIdByAgent[agent.agentId]).toBe(webA.id);

    store.selectWorkbenchTab(agent.agentId, termA.id);
    expect(store.getSnapshot().activeWorkbenchTabIdByAgent[agent.agentId]).toBe(termA.id);
    store.closeWorkbenchTab(agent.agentId, termB.id);
    expect(
      (store.getSnapshot().workbenchTabsByAgent[agent.agentId] ?? []).some((t) => t.id === termB.id)
    ).toBe(false);

    // 3. Live ui.open_url (preview_panel) auto-opens/focuses a 'browser' tab + 40 rapid streaming deltas coalesce cleanly!
    const rapidChunks = Array.from({ length: 40 }, (_, i) => `seg-${String(i).padStart(2, '0')} `);
    rapidChunks.push('COALESCE_END_MARKER');
    const expectedFinalText = rapidChunks.join('');

    upstream.setChatHandler((_req, idx, res) => {
      if (idx === 0) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [
              {
                callId: 'call_e2e22_preview',
                name: 'open_url',
                args: {
                  url: 'http://127.0.0.1:5173/codex-preview',
                  target: 'preview_panel',
                  title: 'Codex Preview'
                }
              }
            ]
          })
        );
        return;
      }
      writeSseChunks(res, makeChatSsePayload({ text: rapidChunks }));
    });

    let notifyCount = 0;
    const unsub = store.subscribe(() => {
      notifyCount += 1;
    });
    cleanups.push(unsub);

    await store.sendPrompt('打开预览并快速流式输出 40 段文本');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        s.messages.some(
          (m) => m.agentId === agent.agentId && m.role === 'assistant' && m.text.includes('COALESCE_END_MARKER')
        ),
      'E2E-22 auto-browser + coalesced streaming complete'
    );

    const finalSnap = store.getSnapshot();
    const assistantMsg = finalSnap.messages.find(
      (m) => m.agentId === agent.agentId && m.role === 'assistant' && m.text.includes('COALESCE_END_MARKER')
    );
    expect(assistantMsg?.text).toBe(expectedFinalText);
    // Coalescing must avoid 1:1 synchronous React re-render per token chunk
    expect(notifyCount).toBeLessThan(35);

    const tabsAfter = finalSnap.workbenchTabsByAgent[agent.agentId] ?? [];
    const activeTabAfter = tabsAfter.find((t) => t.id === finalSnap.activeWorkbenchTabIdByAgent[agent.agentId]);
    expect(finalSnap.inspectorOpen).toBe(true);
    expect(activeTabAfter?.kind).toBe('browser');
    expect(activeTabAfter?.url).toBe('http://127.0.0.1:5173/codex-preview');
  });

  it('E2E-23: maintains a single global SSE stream across 12 rapid project switches, immediately evicts prior clientId sockets, keeps concurrent RPCs responsive, and persists zero message.delta rows in SQLite event_log', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const dirA = await makeTempDir('fugue-e2e23-projA-');
    const dirB = await makeTempDir('fugue-e2e23-projB-');
    const dirC = await makeTempDir('fugue-e2e23-projC-');
    const projA = await store.registerProject('alpha-sse', dirA);
    const projB = await store.registerProject('beta-sse', dirB);
    const projC = await store.registerProject('gamma-sse', dirC);

    const agentA = await store.createAgent({
      projectId: projA.projectId,
      displayName: 'Alpha Streamer',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });
    const agentB = await store.createAgent({
      projectId: projB.projectId,
      displayName: 'Beta Peer',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });
    const agentC = await store.createAgent({
      projectId: projC.projectId,
      displayName: 'Gamma Peer',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });

    // 1. Verify server-side clientId eviction: opening a 2nd GET /events with the same clientId
    //    immediately closes/destroys the 1st socket so WKWebView's 6-connection pool can NEVER fill up!
    const evictCtrl1 = new AbortController();
    const evictCtrl2 = new AbortController();
    cleanups.push(() => {
      evictCtrl1.abort();
      evictCtrl2.abort();
    });

    const sseRes1 = await fetch(`${daemon.baseUrl}/events?scope=all&clientId=e2e23-evict-probe`, {
      headers: { Authorization: `Bearer ${daemon.token}`, Accept: 'text/event-stream' },
      signal: evictCtrl1.signal
    });
    expect(sseRes1.ok).toBe(true);
    const reader1 = sseRes1.body!.getReader();
    const firstChunk = await reader1.read();
    expect(firstChunk.done).toBe(false);

    // Open 2nd stream with identical clientId -> 1st reader MUST terminate immediately!
    const sseRes2 = await fetch(`${daemon.baseUrl}/events?scope=all&clientId=e2e23-evict-probe`, {
      headers: { Authorization: `Bearer ${daemon.token}`, Accept: 'text/event-stream' },
      signal: evictCtrl2.signal
    });
    expect(sseRes2.ok).toBe(true);
    const reader2 = sseRes2.body!.getReader();
    await reader2.read();

    const evictedResult = await Promise.race([
      reader1
        .read()
        .then((r) => (r.done ? 'closed' : 'unexpected_data'))
        .catch(() => 'closed'),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 2_000))
    ]);
    expect(evictedResult).toBe('closed');
    await reader1.cancel().catch(() => undefined);
    await reader2.cancel().catch(() => undefined);
    evictCtrl1.abort();
    evictCtrl2.abort();

    // 2. Stream 25 thinking + text deltas on agentA while rapidly switching across all 3 projects 12 times
    //    and executing concurrent POST /rpc calls!
    const deltaChunks = Array.from({ length: 25 }, (_, i) => `delta-${i} `);
    upstream.setChatHandler((_req, _idx, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      let i = 0;
      const timer = setInterval(() => {
        if (i < deltaChunks.length) {
          const ch = deltaChunks[i]!;
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: i < 12 ? { reasoning_content: ch } : { content: ch },
                  finish_reason: null
                }
              ]
            })}\n\n`
          );
          i += 1;
          return;
        }
        clearInterval(timer);
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: 'E2E23_STREAM_DONE' }, finish_reason: null }]
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
      }, 15);
    });

    store.selectAgent(agentA.agentId);
    await store.sendPrompt('Stream deltas while switching projects rapidly');

    const cycleAgents = [agentB.agentId, agentC.agentId, agentA.agentId];
    for (let step = 0; step < 12; step += 1) {
      store.selectAgent(cycleAgents[step % cycleAgents.length]!);
      const pingRes = await fetch(`${daemon.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${daemon.token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `e2e23-ping-${step}`,
          method: 'gateway.ping',
          params: {}
        })
      });
      expect(pingRes.ok).toBe(true);
    }

    store.selectAgent(agentA.agentId);
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentA.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentA.agentId] &&
        s.messages.some(
          (m) =>
            m.agentId === agentA.agentId &&
            m.role === 'assistant' &&
            m.text.includes('E2E23_STREAM_DONE')
        ),
      'E2E-23 streamed completion across 12 project switches'
    );
    expect(store.getSnapshot().streamStatus).toBe('connected');

    // 3. Assert SQLite event_log contains ZERO ephemeral `message.delta` rows (preventing 38 MB DB/WAL bloat)!
    const db = new DatabaseSync(path.join(dataDir, 'orchestrator.sqlite'), { readOnly: true });
    try {
      const deltaRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM event_log WHERE event_type = 'message.delta'")
        .get() as { cnt: number };
      const durableRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM event_log WHERE event_type = 'run.finished'")
        .get() as { cnt: number };
      expect(deltaRow.cnt).toBe(0);
      expect(durableRow.cnt).toBeGreaterThanOrEqual(1);
    } finally {
      db.close();
    }
  });

  it('E2E-24: supports live mid-run user steering without 409 or duplicate user bubbles, and clears WORKING instantaneously on optimistic Stop', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;

    // Part A: Live mid-run user steering while Turn 1 is still streaming!
    let releaseFirstResponse!: () => void;
    const firstResponseGate = new Promise<void>((resolve) => {
      releaseFirstResponse = resolve;
    });
    let firstStreamStarted!: () => void;
    const firstStreamStartedPromise = new Promise<void>((resolve) => {
      firstStreamStarted = resolve;
    });

    let holdAbortedStreamRes: ServerResponse | undefined;
    let secondStreamStarted!: () => void;
    const secondStreamStartedPromise = new Promise<void>((resolve) => {
      secondStreamStarted = resolve;
    });

    upstream.setChatHandler(async (req, idx, res) => {
      if (idx === 0) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { reasoning_content: '正在分析初始问题…' }, finish_reason: null }]
          })}\n\n`
        );
        firstStreamStarted();
        await firstResponseGate;
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: '第一阶段分析完成。' }, finish_reason: null }]
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (idx === 1) {
        // Automatic steering follow-up turn MUST contain the mid-run user steering message!
        const serialized = JSON.stringify(req.body?.messages ?? []);
        expect(serialized).toContain('请顺便补充边界收敛性说明');
        writeSseChunks(
          res,
          makeChatSsePayload({
            text: ['已收到你的插话引导：边界收敛性在 r -> 0 时满足 O(r^4)。']
          })
        );
        return;
      }

      // Part B: Held stream to verify instant optimistic Stop!
      holdAbortedStreamRes = res;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { reasoning_content: '长耗时推导开始…' }, finish_reason: null }]
        })}\n\n`
      );
      secondStreamStarted();
    });
    cleanups.push(() => {
      try {
        holdAbortedStreamRes?.end();
      } catch {
        // Ignore already-closed test socket
      }
    });

    await store.sendPrompt('推导二阶流体压力分布');
    await firstStreamStartedPromise;
    await waitForState(
      store,
      (s) => s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WORKING',
      'E2E-24 run 1 entered WORKING'
    );

    // Send live mid-run steering prompt WITHOUT calling abortActiveRun first!
    await store.sendPrompt('请顺便补充边界收敛性说明');
    releaseFirstResponse();

    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentId] &&
        s.messages.some(
          (m) =>
            m.agentId === agentId &&
            m.role === 'assistant' &&
            m.text.includes('已收到你的插话引导')
        ),
      'E2E-24 mid-run steering turn completed'
    );

    // Verify ZERO duplicate user bubbles for the steering message!
    const steerUserMsgs = store
      .getSnapshot()
      .messages.filter(
        (m) => m.agentId === agentId && m.role === 'user' && m.text === '请顺便补充边界收敛性说明'
      );
    expect(steerUserMsgs).toHaveLength(1);

    // Part B: Instant Optimistic Stop clears WORKING synchronously (<16ms, before RPC resolves)!
    await store.sendPrompt('开始一个很长的推导任务');
    await secondStreamStartedPromise;
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WORKING' &&
        Boolean(s.agentActivityById[agentId]),
      'E2E-24 run 2 entered WORKING'
    );

    const abortPromise = store.abortActiveRun(agentId);
    // Synchronous optimistic check immediately after calling abortActiveRun (before awaiting RPC!)
    const immediateSnap = store.getSnapshot();
    expect(immediateSnap.agents.find((a) => a.agentId === agentId)?.lifecycleState).toBe('WAITING');
    expect(immediateSnap.agentActivityById[agentId]).toBeUndefined();
    await abortPromise;
    expect(store.getSnapshot().agents.find((a) => a.agentId === agentId)?.lifecycleState).toBe('WAITING');
  });

  it('E2E-25: encrypts provider vault with AES-256-GCM (seamless v1->v2 migration), ingests real .docx & FlateDecode .pdf via kb.ingestFile, hot-swaps embedding config, and persists across restart', async () => {
    const buildZipBytes = (files: ReadonlyArray<{ name: string; content: string }>): Uint8Array => {
      const localParts: Buffer[] = [];
      const centralParts: Buffer[] = [];
      let offset = 0;

      for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const rawBuf = Buffer.from(file.content, 'utf8');
        const compressed = deflateRawSync(rawBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0, 6);
        localHeader.writeUInt16LE(8, 8);
        localHeader.writeUInt32LE(compressed.length, 18);
        localHeader.writeUInt32LE(rawBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);
        localParts.push(localHeader, nameBuf, compressed);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0, 8);
        centralHeader.writeUInt16LE(8, 10);
        centralHeader.writeUInt32LE(compressed.length, 20);
        centralHeader.writeUInt32LE(rawBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt32LE(offset, 42);
        centralParts.push(centralHeader, nameBuf);

        offset += localHeader.length + nameBuf.length + compressed.length;
      }

      const centralDir = Buffer.concat(centralParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(centralDir.length, 12);
      eocd.writeUInt32LE(offset, 16);

      const full = Buffer.concat([...localParts, centralDir, eocd]);
      return new Uint8Array(full.buffer, full.byteOffset, full.byteLength);
    };

    const dataDir = await makeTempDir('fugue-live-e2e25-data-');
    const docsDir = await makeTempDir('fugue-live-e2e25-docs-');
    const upstream = await startMockUpstreamServer();
    cleanups.push(() => upstream.close());

    // Part A: Start daemon WITHOUT FUGUE_VAULT_KEY -> save plain-text v1 credential
    const daemonV1 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemonV1.stopGracefully();
    });
    const storeV1 = await connectLiveStore(daemonV1);
    cleanups.push(() => storeV1.dispose());
    await enableDeepSeekFlash(storeV1, upstream);

    const vaultPath = path.join(dataDir, 'provider-credentials.json');
    expect(existsSync(vaultPath)).toBe(true);
    const v1Raw = await readFile(vaultPath, 'utf8');
    expect(v1Raw).toContain(VALID_DS_KEY);

    storeV1.dispose();
    expect(await daemonV1.stopGracefully()).toBe(0);

    // Restart daemon WITH 64-char hex FUGUE_VAULT_KEY -> automatic lossless v1 -> v2 AES-256-GCM migration!
    const vaultKeyHex = randomBytes(32).toString('hex');
    const daemonV2 = await spawnRealDaemon(dataDir, resolveDaemonScriptPath(), {
      FUGUE_VAULT_KEY: vaultKeyHex
    });
    cleanups.push(async () => {
      await daemonV2.stopGracefully();
    });

    const v2Raw = await readFile(vaultPath, 'utf8');
    expect(v2Raw).not.toContain(VALID_DS_KEY);
    const v2Parsed = JSON.parse(v2Raw) as {
      version?: number;
      algorithm?: string;
      iv?: string;
      tag?: string;
      ciphertext?: string;
    };
    expect(v2Parsed.version).toBe(2);
    expect(v2Parsed.algorithm).toBe('aes-256-gcm');
    expect(typeof v2Parsed.iv).toBe('string');
    expect(typeof v2Parsed.tag).toBe('string');
    expect(typeof v2Parsed.ciphertext).toBe('string');

    const storeV2 = await connectLiveStore(daemonV2);
    cleanups.push(() => storeV2.dispose());
    const deepseekCred = storeV2
      .getSnapshot()
      .providerAccounts.find((c) => c.providerId === 'deepseek');
    expect(deepseekCred?.configured).toBe(true);

    // Part B: Generate real ZIP .docx & FlateDecode .pdf and ingest via store.ingestKbFile (kb.ingestFile RPC)
    const docxBytes = buildZipBytes([
      {
        name: 'word/document.xml',
        content: `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Navier-Stokes Vortex Boundary Specification</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Axisymmetric laminar shear stress calibration constant K-9942 applies under v0.4.0.</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`
      }
    ]);
    const docxPath = path.join(docsDir, 'fluid-spec.docx');
    await writeFile(docxPath, docxBytes);

    const pdfStreamText = [
      'BT',
      '/F1 12 Tf',
      '72 720 Td',
      '(Quantum Lattice Acoustic Impedance Calibration Z-7718) Tj',
      'ET'
    ].join('\n');
    const compressedPdfStream = deflateSync(Buffer.from(pdfStreamText, 'latin1'));
    const pdfBytes = Buffer.concat([
      Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Page >>\nendobj\n2 0 obj\n<< /Filter /FlateDecode /Length ', 'latin1'),
      Buffer.from(String(compressedPdfStream.length), 'latin1'),
      Buffer.from(' >>\nstream\n', 'latin1'),
      compressedPdfStream,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
    ]);
    const pdfPath = path.join(docsDir, 'acoustic-cal.pdf');
    await writeFile(pdfPath, pdfBytes);

    // Part C: Hot-swap Embedding provider to OpenAI-compat reusing migrated DeepSeek vault credential!
    const embedUpdated = await storeV2.updateKbEmbeddingConfig({
      mode: 'openai-compat',
      baseUrl: upstream.baseUrl,
      model: 'text-embedding-3-small',
      credentialProviderId: 'deepseek',
      dimensions: 16
    });
    expect(embedUpdated.config.mode).toBe('openai-compat');
    expect(embedUpdated.status.activeMode).toBe('openai-compat');
    expect(embedUpdated.status.configured).toBe(true);

    // SEC-03: Raw filePath outside any registered project workspace MUST be rejected!
    await expect(
      storeV2.ingestKbFile({
        collectionId: '',
        scope: 'global',
        filePath: docxPath,
        fileName: 'fluid-spec.docx',
        lineageId: 'e2e25-docx-blocked',
        title: 'Blocked Raw Path DOCX',
        version: '1.0.0',
        effectiveFrom: '2026-12-16',
        accessTier: 'internal'
      })
    ).rejects.toThrow(/SEC_SANDBOX_VIOLATION|outside|no project workspace/i);

    // Desktop file picker transfers verified file bytes via contentBase64
    const docxRes = await storeV2.ingestKbFile({
      collectionId: '',
      scope: 'global',
      contentBase64: Buffer.from(docxBytes).toString('base64'),
      fileName: 'fluid-spec.docx',
      lineageId: 'e2e25-docx',
      title: 'Fluid Spec DOCX',
      version: '1.0.0',
      effectiveFrom: '2026-12-16',
      accessTier: 'internal'
    });
    expect(docxRes.status).toBe('ingested');
    expect(docxRes.format).toBe('docx');
    expect(docxRes.extractedChars).toBeGreaterThan(30);
    expect(docxRes.chunkCount).toBeGreaterThanOrEqual(1);

    const pdfRes = await storeV2.ingestKbFile({
      collectionId: docxRes.doc.collectionId,
      scope: 'global',
      contentBase64: Buffer.from(pdfBytes).toString('base64'),
      fileName: 'acoustic-cal.pdf',
      lineageId: 'e2e25-pdf',
      title: 'Acoustic Calibration PDF',
      version: '1.0.0',
      effectiveFrom: '2026-12-16',
      accessTier: 'internal'
    });
    expect(pdfRes.status).toBe('ingested');
    expect(pdfRes.format).toBe('pdf');
    expect(pdfRes.pageCount).toBe(1);
    expect(pdfRes.warning).toBeUndefined();
    expect(pdfRes.extractedChars).toBeGreaterThan(20);

    // Upstream /embeddings received authenticated calls using the decrypted v2 vault credential!
    expect(upstream.embeddingsRequests.length).toBeGreaterThanOrEqual(2);
    expect(
      upstream.embeddingsRequests.some((r) => r.authorization === `Bearer ${VALID_DS_KEY}`)
    ).toBe(true);

    // Live kb.search over cached contiguous Float32Array vector index retrieves both DOCX & PDF!
    const runKbSearch = async (daemon: SpawnedDaemonHandle, query: string) => {
      const res = await fetch(`${daemon.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${daemon.token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `e2e25-search-${Math.random().toString(36).slice(2)}`,
          method: 'kb.search',
          params: {
            projectId: GENERAL_PROJECT_ID,
            query,
            scope: 'global',
            allowedTiers: ['public', 'internal'],
            topK: 5
          }
        })
      });
      const json = (await res.json()) as {
        result?: Array<{ content: string; citation?: { docId?: string } }>;
        error?: unknown;
      };
      expect(json.error).toBeUndefined();
      return Array.isArray(json.result) ? json.result : [];
    };

    const docxHits = await runKbSearch(daemonV2, 'K-9942 laminar shear stress');
    expect(docxHits.some((h) => h.citation?.docId === docxRes.doc.docId)).toBe(true);
    const pdfHits = await runKbSearch(daemonV2, 'Z-7718 Acoustic Impedance');
    expect(pdfHits.some((h) => h.citation?.docId === pdfRes.doc.docId)).toBe(true);

    // Restart daemon again with same FUGUE_VAULT_KEY -> verify embedding config & KB docs persist cleanly!
    storeV2.dispose();
    expect(await daemonV2.stopGracefully()).toBe(0);

    const daemonV3 = await spawnRealDaemon(dataDir, resolveDaemonScriptPath(), {
      FUGUE_VAULT_KEY: vaultKeyHex
    });
    cleanups.push(async () => {
      await daemonV3.stopGracefully();
    });
    const storeV3 = await connectLiveStore(daemonV3);
    cleanups.push(() => storeV3.dispose());

    const reloadedEmbed = await storeV3.refreshKbEmbeddingConfig();
    expect(reloadedEmbed.config.mode).toBe('openai-compat');
    expect(reloadedEmbed.config.model).toBe('text-embedding-3-small');
    expect(reloadedEmbed.config.credentialProviderId).toBe('deepseek');
    expect(reloadedEmbed.status.activeMode).toBe('openai-compat');
    expect(storeV3.getSnapshot().kbDocuments.some((d) => d.docId === docxRes.doc.docId)).toBe(true);
    expect(storeV3.getSnapshot().kbDocuments.some((d) => d.docId === pdfRes.doc.docId)).toBe(true);
  });

  it('E2E-26: verifies SwarmHiveGraph timeline/topology determinism, in-place menu check-updates UX without opening Settings, and Electron desktop-bridge wrappers', async () => {
    // Part A: SwarmHiveGraph timeline scrubber & hexagonal topology determinism
    const swarmSession: SwarmSessionSnapshot = {
      swarmId: 'swarm-e2e26',
      groupId: 'grp-e2e26',
      projectId: 'proj-e2e26',
      coordinatorAgentId: 'ag-coord',
      title: 'v0.4.0 Electron 迁移蜂群',
      goal: '完成 Electron 壳层、Vault 加密与蜂巢图联调',
      status: 'active',
      maxWorkers: 4,
      createdAt: 1_765_840_000_000,
      updatedAt: 1_765_840_050_000,
      workers: [
        {
          agentId: 'ag-res',
          name: 'researcher',
          modelId: 'claude-sonnet-4-6',
          state: 'done',
          roleDirective: '安全协议审查',
          workspaceMode: 'inherit',
          tokensUsed: 1200,
          turnsCompleted: 2,
          lastBoardSeq: 2
        },
        {
          agentId: 'ag-cod',
          name: 'coder',
          modelId: 'deepseek-v4-pro',
          state: 'working',
          roleDirective: 'Electron 主进程落地',
          workspaceMode: 'inherit',
          tokensUsed: 2100,
          turnsCompleted: 3,
          lastBoardSeq: 3
        },
        {
          agentId: 'ag-ver',
          name: 'verifier',
          modelId: 'gemini-3-pro',
          state: 'waiting',
          roleDirective: '独立端到端验证',
          workspaceMode: 'inherit',
          tokensUsed: 950,
          turnsCompleted: 1,
          lastBoardSeq: 4
        }
      ],
      boardMessages: [
        {
          seq: 1,
          authorAgentId: 'ag-coord',
          authorName: 'coordinator',
          content: '@researcher 请审查 AES-256-GCM Vault 边界',
          mentions: ['researcher'],
          timestamp: 1_765_840_005_000
        },
        {
          seq: 2,
          authorAgentId: 'ag-res',
          authorName: 'researcher',
          content: '@coder [done] 协议边界安全无缺陷，可落地实现',
          mentions: ['coder'],
          timestamp: 1_765_840_020_000
        },
        {
          seq: 3,
          authorAgentId: 'ag-cod',
          authorName: 'coder',
          content: '@verifier 已完成主进程模块，请运行 E2E',
          mentions: ['verifier'],
          timestamp: 1_765_840_035_000
        },
        {
          seq: 4,
          authorAgentId: 'ag-ver',
          authorName: 'verifier',
          content: '@coordinator [done] 全部端到端与视觉验证通过',
          mentions: ['coordinator'],
          timestamp: 1_765_840_045_000
        }
      ]
    };

    const step1 = buildSwarmHiveStepSnapshot(swarmSession, 1);
    expect(step1.isLive).toBe(false);
    expect(step1.nodes).toHaveLength(4);
    expect(step1.activeSenderId).toBe('ag-res');
    expect(step1.activeRecipientIds).toEqual(['ag-cod']);
    expect(step1.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ fromId: 'ag-res', toId: 'ag-cod' })])
    );
    expect(step1.doneWorkerCount).toBe(1);

    const stepLive = buildSwarmHiveStepSnapshot(swarmSession, 99);
    expect(stepLive.isLive).toBe(true);
    expect(stepLive.stepIndex).toBe(3);
    expect(stepLive.activeSenderId).toBe('ag-ver');
    expect(stepLive.activeRecipientIds).toEqual(['coordinator']);

    const hexPts = computeSwarmHiveHexPoints(210, 165, 44).split(' ');
    expect(hexPts).toHaveLength(6);

    const html = renderToStaticMarkup(
      createElement(SwarmHiveGraph, {
        session: swarmSession,
        locale: 'zh-CN',
        onSelectWorker: () => {}
      })
    );
    expect(html).toContain('<svg');
    expect(html).toContain('<polygon');
    expect(html).toContain('已完成');
    expect(html).toContain('刚发送');
    expect(html).toContain('等待中');

    // Part B: Electron window.fugueDesktop bridge wrappers + in-place menu check-updates UX
    const setMenuLocaleSpy = vi.fn(async (_locale: string) => {});
    const pickKbFileSpy = vi.fn(async () => ({
      path: '/tmp/sample-spec.pdf',
      fileName: 'sample-spec.pdf',
      sizeBytes: 4096,
      isBinary: true
    }));

    const prevWindow = (globalThis as { window?: unknown }).window;
    const mockBridge: FugueDesktopApi = {
      runtime: 'electron',
      platform: 'darwin',
      getDaemonConnection: async () => ({ port: 50999, daemonToken: 't', baseUrl: 'http://127.0.0.1:50999' }),
      restartDaemon: async () => ({ port: 50999, daemonToken: 't', baseUrl: 'http://127.0.0.1:50999' }),
      getAppVersion: async () => '0.4.0',
      getDataDirPath: async () => '/tmp/fugue',
      revealDataDir: async () => {},
      openExternalUrl: async () => {},
      pickWorkspaceDirectory: async () => '/tmp/workspace',
      pickKbFile: pickKbFileSpy,
      setMenuLocale: setMenuLocaleSpy,
      onMenuAction: () => () => {},
      checkForUpdate: async () => null,
      downloadUpdate: async () => {},
      installAndRestart: async () => {},
      onUpdateProgress: () => () => {},
      browserTabOpen: async () => {},
      browserTabBounds: async () => {},
      browserTabNavigate: async () => {},
      browserTabAction: async () => {},
      browserTabClose: async () => {},
      browserHideAll: async () => {},
      onBrowserUrlChanged: () => () => {},
      onBrowserTitleChanged: () => () => {},
      ptySpawn: async () => {},
      ptyWrite: async () => {},
      ptyResize: async () => {},
      ptyKill: async () => {},
      onPtyOutput: () => () => {},
      onPtyExit: () => () => {}
    };

    try {
      (globalThis as { window?: unknown }).window = { fugueDesktop: mockBridge };
      expect(isElectronShell()).toBe(true);
      expect(isDesktopShell()).toBe(true);

      await syncNativeMenuLocale('zh-CN');
      expect(setMenuLocaleSpy).toHaveBeenCalledWith('zh-CN');

      const picked = await pickKbFile();
      expect(picked).toMatchObject({
        path: '/tmp/sample-spec.pdf',
        fileName: 'sample-spec.pdf',
        isBinary: true
      });
      expect(pickKbFileSpy).toHaveBeenCalledTimes(1);

      // In-place menu check -> up-to-date notice WITHOUT opening Settings!
      let availableUpdate: { version: string; currentVersion: string } | null = null;
      let downloadCalls = 0;
      const updater: UpdaterClient = {
        supported: true,
        getAppVersion: async () => '0.4.0',
        checkForUpdate: async () => availableUpdate,
        downloadUpdate: async (onProgress) => {
          downloadCalls += 1;
          onProgress?.({ downloaded: 512, total: 1024, percent: 50 });
          onProgress?.({ downloaded: 1024, total: 1024, percent: 100 });
        },
        installAndRestart: async () => {}
      };

      const store = new WorkbenchStore(undefined, { updaterClient: updater });
      cleanups.push(() => store.dispose());

      await store.checkForUpdate({ silent: false, source: 'menu' });
      const snapUpToDate = store.getSnapshot();
      expect(snapUpToDate.updateState.status).toBe('up-to-date');
      expect(snapUpToDate.updateState.checkSource).toBe('menu');
      expect(snapUpToDate.updateNotice?.kind).toBe('up-to-date');
      expect(snapUpToDate.updateNotice?.version).toBe('0.4.0');

      store.dismissUpdateNotice();
      expect(store.getSnapshot().updateNotice).toBeNull();

      // In-place menu check when update exists -> auto-downloads silently to 'ready' without navigating to Settings!
      availableUpdate = { version: '0.4.1', currentVersion: '0.4.0' };
      await store.checkForUpdate({ silent: false, source: 'menu' });
      const snapReady = store.getSnapshot();
      expect(downloadCalls).toBe(1);
      expect(snapReady.updateState.status).toBe('ready');
      expect(snapReady.updateState.latestVersion).toBe('0.4.1');
      expect(snapReady.updateState.checkSource).toBe('menu');
      expect(snapReady.updateNotice).toBeNull();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('E2E-27: validates built Electron main/preload bundles and bundled daemon.mjs sidecar with FUGUE_VAULT_KEY & strict fugue://app Origin enforcement', async () => {
    // Part A: Ensure Electron bundles exist (building if needed) and verify syntax + key security markers
    if (!existsSync(BUILT_ELECTRON_MAIN) || !existsSync(BUILT_ELECTRON_PRELOAD)) {
      execFileSync(
        process.execPath,
        [path.resolve(REPO_ROOT, 'apps/desktop/scripts/build-electron.mjs')],
        {
          cwd: path.resolve(REPO_ROOT, 'apps/desktop'),
          stdio: 'pipe'
        }
      );
    }
    expect(existsSync(BUILT_ELECTRON_MAIN)).toBe(true);
    expect(existsSync(BUILT_ELECTRON_PRELOAD)).toBe(true);

    const [mainStat, preloadStat] = await Promise.all([
      stat(BUILT_ELECTRON_MAIN),
      stat(BUILT_ELECTRON_PRELOAD)
    ]);
    expect(mainStat.size).toBeGreaterThan(4_000);
    expect(preloadStat.size).toBeGreaterThan(1_000);

    // Syntax-check both compiled CommonJS bundles with Node 22
    execFileSync(process.execPath, ['--check', BUILT_ELECTRON_MAIN], { stdio: 'pipe' });
    execFileSync(process.execPath, ['--check', BUILT_ELECTRON_PRELOAD], { stdio: 'pipe' });

    const [mainCode, preloadCode] = await Promise.all([
      readFile(BUILT_ELECTRON_MAIN, 'utf8'),
      readFile(BUILT_ELECTRON_PRELOAD, 'utf8')
    ]);
    expect(mainCode).toContain('ELECTRON_RUN_AS_NODE');
    expect(mainCode).toContain('registerSchemesAsPrivileged');
    expect(mainCode).toContain('FUGUE_VAULT_KEY');
    expect(preloadCode).toContain('exposeInMainWorld');
    expect(preloadCode).toContain('fugueDesktop');

    // Part B: Bundled daemon.mjs sidecar handshake with FUGUE_VAULT_KEY & strict Origin: fugue://app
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

    const dataDir = await makeTempDir('fugue-e2e27-sidecar-');
    const vaultKeyHex = randomBytes(32).toString('hex');
    const daemon = await spawnRealDaemon(dataDir, BUNDLED_DAEMON_ENTRY, {
      FUGUE_VAULT_KEY: vaultKeyHex,
      FUGUE_ALLOWED_ORIGINS: 'fugue://app'
    });
    cleanups.push(async () => {
      await daemon.stopGracefully();
    });

    // Allowed Origin: fugue://app -> 200 OK
    const allowedPing = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`,
        Origin: 'fugue://app'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e27-ping-ok',
        method: 'gateway.ping',
        params: {}
      })
    });
    expect(allowedPing.status).toBe(200);
    const allowedJson = (await allowedPing.json()) as { result?: unknown; error?: unknown };
    expect(allowedJson.error).toBeUndefined();

    // Disallowed foreign Origin -> 403 Forbidden (CSWSH / cross-origin RPC protection)
    const evilPing = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`,
        Origin: 'https://evil.example'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e27-ping-evil',
        method: 'gateway.ping',
        params: {}
      })
    });
    expect(evilPing.status).toBe(403);

    // Multiplexed SSE endpoint accepts Origin: fugue://app
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${daemon.baseUrl}/events?scope=all&clientId=e2e27_electron`, {
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: 'fugue://app'
      },
      signal: sseAbort.signal
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type') ?? '').toContain('text/event-stream');
    sseAbort.abort();

    // Saving a provider credential writes AES-256-GCM v2 ciphertext on disk
    const credRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`,
        Origin: 'fugue://app'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e27-cred',
        method: 'provider.setCredential',
        params: {
          provider: 'openai-compat',
          providerId: 'deepseek',
          apiKey: VALID_DS_KEY,
          baseUrl: 'https://api.deepseek.com/v1'
        }
      })
    });
    expect(credRes.status).toBe(200);
    const credJson = (await credRes.json()) as { error?: unknown };
    expect(credJson.error).toBeUndefined();

    const vaultFile = await readFile(path.join(dataDir, 'provider-credentials.json'), 'utf8');
    expect(vaultFile).not.toContain(VALID_DS_KEY);
    expect(JSON.parse(vaultFile)).toMatchObject({ version: 2, algorithm: 'aes-256-gcm' });

    const exitCode = await daemon.stopGracefully();
    expect(exitCode).toBe(0);
    const walPath = path.join(dataDir, 'orchestrator.sqlite-wal');
    if (existsSync(walPath)) {
      expect((await stat(walPath)).size).toBe(0);
    }
  });

  it('E2E-28: rewinds a live multi-turn chat to Turn 2 WITHOUT reload using the live store message ID, restores composer draft + focus nonce, and cleanly resends edited Turn 2', async () => {
    const { upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    await store.createStandaloneChat();
    const agentId = store.getSnapshot().activeAgentId;
    expect(agentId).toBeTruthy();

    let editedRequestMessages: unknown[] | null = null;
    upstream.setChatHandler((req, idx, res) => {
      if (idx === 0) {
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['Turn 1 stable answer: keep me intact.'] })
        );
        return;
      }
      if (idx === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['Turn 2 draft answer: doomed to be rewound.'] })
        );
        return;
      }
      editedRequestMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
      writeSseChunks(
        res,
        makeChatSsePayload({ text: ['Turn 2 edited answer: clean fresh context.'] })
      );
    });

    // Send Turn 1 and wait for completion
    await store.sendPrompt('First turn question about architecture');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentId] &&
        (s.messagesByAgent[agentId] ?? []).some(
          (m) => m.role === 'assistant' && m.text.includes('Turn 1 stable answer')
        ),
      'E2E-28 Turn 1 complete'
    );

    // Send Turn 2 (to be rewound) and wait for completion
    const turn2OriginalPrompt = 'Second turn typo question to undo';
    await store.sendPrompt(turn2OriginalPrompt);
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentId] &&
        (s.messagesByAgent[agentId] ?? []).some(
          (m) => m.role === 'assistant' && m.text.includes('Turn 2 draft answer')
        ),
      'E2E-28 Turn 2 complete'
    );

    // NO reload! Grab the ACTUAL live Turn 2 user message ID straight from store.getSnapshot().messagesByAgent[agentId]
    const liveBeforeRewind = store.getSnapshot().messagesByAgent[agentId] ?? [];
    expect(liveBeforeRewind).toHaveLength(4);
    const turn2UserMsg = liveBeforeRewind.find(
      (m) => m.role === 'user' && m.text === turn2OriginalPrompt
    );
    expect(turn2UserMsg).toBeDefined();

    const prevFocusNonce = store.getSnapshot().composerFocusNonce;
    const rewindRes = await store.rewindToMessage(agentId, turn2UserMsg!.id);
    expect(rewindRes).not.toBeNull();
    expect(rewindRes!.removedCount).toBe(2);
    expect(rewindRes!.rewoundText).toBe(turn2OriginalPrompt);

    // Verify immediate store state: Turn 2 user + reply gone, draft restored, focus nonce bumped
    const afterRewindSnap = store.getSnapshot();
    const afterRewindMsgs = afterRewindSnap.messagesByAgent[agentId] ?? [];
    expect(afterRewindMsgs).toHaveLength(2);
    expect(afterRewindMsgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(afterRewindMsgs[0]?.text).toBe('First turn question about architecture');
    expect(afterRewindMsgs[1]?.text).toContain('Turn 1 stable answer');
    expect(afterRewindSnap.draftsByKey[`agent:${agentId}`]).toBe(turn2OriginalPrompt);
    expect(afterRewindSnap.composerFocusNonce).toBe(prevFocusNonce + 1);
    expect(afterRewindSnap.pendingComposerInsert).toMatchObject({
      agentId,
      text: turn2OriginalPrompt,
      mode: 'replace'
    });

    // Verify daemon SQLite history (session.getHistory) also reflects the exact truncation
    const historyAfterRewindRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e28-history-after-rewind',
        method: 'session.getHistory',
        params: { projectId: GENERAL_PROJECT_ID, agentId }
      })
    });
    expect(historyAfterRewindRes.ok).toBe(true);
    const historyAfterRewindJson = (await historyAfterRewindRes.json()) as {
      result?: { messages?: Array<{ role: string; text: string }> };
      error?: unknown;
    };
    expect(historyAfterRewindJson.error).toBeUndefined();
    expect(historyAfterRewindJson.result?.messages).toHaveLength(2);
    expect(
      historyAfterRewindJson.result?.messages?.some((m) => m.text.includes('doomed to be rewound'))
    ).toBe(false);

    // Resend edited Turn 2 and assert zero orphaned context reaches upstream
    await store.sendPrompt('Second turn edited cleanly');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentId] &&
        (s.messagesByAgent[agentId] ?? []).some(
          (m) => m.role === 'assistant' && m.text.includes('Turn 2 edited answer')
        ),
      'E2E-28 Edited Turn 2 complete'
    );

    expect(editedRequestMessages).not.toBeNull();
    const serializedEditedReq = JSON.stringify(editedRequestMessages);
    expect(serializedEditedReq).toContain('First turn question about architecture');
    expect(serializedEditedReq).toContain('Turn 1 stable answer');
    expect(serializedEditedReq).toContain('Second turn edited cleanly');
    expect(serializedEditedReq).not.toContain(turn2OriginalPrompt);
    expect(serializedEditedReq).not.toContain('doomed to be rewound');

    const finalMsgs = store.getSnapshot().messagesByAgent[agentId] ?? [];
    expect(finalMsgs).toHaveLength(4);
    expect(finalMsgs.map((m) => m.text)).toEqual([
      'First turn question about architecture',
      'Turn 1 stable answer: keep me intact.',
      'Second turn edited cleanly',
      'Turn 2 edited answer: clean fresh context.'
    ]);
  });

  it('E2E-29: forks an agent mid-conversation via live streamed reply ID and executes live cross-agent list_peer_agents, read_peer_context & send_peer_message waking an idle peer', async () => {
    const { upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    // Create Agent Alpha and run 2 turns live
    await store.createStandaloneChat();
    const agentAId = store.getSnapshot().activeAgentId;
    expect(agentAId).toBeTruthy();
    await store.renameAgent(agentAId, 'Agent Alpha');

    let phase: 'seed-alpha' | 'seed-beta' | 'peer-live' = 'seed-alpha';
    let seedAlphaIdx = 0;
    let alphaPeerTurn = 0;
    let observedAlphaToolResults: string[] = [];
    let observedBetaPeerPrompt = '';
    let agentBId = '';

    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const serialized = JSON.stringify(msgs);

      if (phase === 'seed-alpha') {
        seedAlphaIdx += 1;
        if (seedAlphaIdx === 1) {
          writeSseChunks(res, makeChatSsePayload({ text: ['Alpha Reply 1 baseline.'] }));
        } else {
          writeSseChunks(res, makeChatSsePayload({ text: ['Alpha Reply 2 diverge.'] }));
        }
        return;
      }

      if (phase === 'seed-beta') {
        writeSseChunks(res, makeChatSsePayload({ text: ['Stored BETA-7742 safely.'] }));
        return;
      }

      // Live peer-to-peer phase: distinguish Agent Beta's awakened turn vs Agent Alpha's tool loop
      const lastUserMsg = [...msgs].reverse().find((m) => m.role === 'user');
      const lastUserText =
        typeof lastUserMsg?.content === 'string'
          ? lastUserMsg.content
          : JSON.stringify(lastUserMsg?.content ?? '');

      if (lastUserText.includes('Please verify BETA token')) {
        observedBetaPeerPrompt = lastUserText;
        writeSseChunks(
          res,
          makeChatSsePayload({
            text: ['Agent Beta live reply: token BETA-7742 confirmed healthy!']
          })
        );
        return;
      }

      // Otherwise this is Agent Alpha's run
      for (const m of msgs) {
        if (m.role === 'tool') {
          observedAlphaToolResults.push(
            typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
          );
        }
      }

      alphaPeerTurn += 1;
      if (alphaPeerTurn === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [
              { callId: 'call_peer_list', name: 'list_peer_agents', args: {} },
              {
                callId: 'call_peer_read',
                name: 'read_peer_context',
                args: { targetAgentId: agentBId, limit: 4 }
              }
            ]
          })
        );
        return;
      }
      if (alphaPeerTurn === 2) {
        expect(serialized).toContain(agentBId);
        expect(serialized).toContain('BETA-7742');
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [
              {
                callId: 'call_peer_send',
                name: 'send_peer_message',
                args: {
                  targetAgentId: agentBId,
                  message: 'Please verify BETA token'
                }
              }
            ]
          })
        );
        return;
      }
      expect(serialized).toContain('Agent Beta live reply: token BETA-7742 confirmed healthy!');
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['Peer check finished: Beta confirmed BETA-7742 healthy.']
        })
      );
    });

    await store.sendPrompt('Alpha Turn 1 baseline');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentAId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentAId] &&
        (s.messagesByAgent[agentAId] ?? []).some((m) => m.text.includes('Alpha Reply 1 baseline')),
      'E2E-29 Alpha Turn 1 complete'
    );

    await store.sendPrompt('Alpha Turn 2 diverge');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentAId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentAId] &&
        (s.messagesByAgent[agentAId] ?? []).some((m) => m.text.includes('Alpha Reply 2 diverge')),
      'E2E-29 Alpha Turn 2 complete'
    );

    // Part A: Fork mid-conversation using the LIVE streamed Turn 1 reply ID (no reload!)
    const turn1LiveReply = (store.getSnapshot().messagesByAgent[agentAId] ?? []).find(
      (m) => m.role === 'assistant' && m.text.includes('Alpha Reply 1 baseline')
    );
    expect(turn1LiveReply).toBeDefined();

    const forked = await store.forkAgent(agentAId, {
      upToMessageId: turn1LiveReply!.id,
      displayName: 'Alpha Fork'
    });
    expect(forked).not.toBeNull();
    expect(forked!.agentId).not.toBe(agentAId);
    expect(forked!.displayName).toBe('Alpha Fork');
    expect(store.getSnapshot().activeAgentId).toBe(forked!.agentId);

    const forkedMsgs = store.getSnapshot().messagesByAgent[forked!.agentId] ?? [];
    expect(forkedMsgs).toHaveLength(2);
    expect(forkedMsgs[0]?.text).toBe('Alpha Turn 1 baseline');
    expect(forkedMsgs[1]?.text).toContain('Alpha Reply 1 baseline');
    expect(forkedMsgs.some((m) => m.text.includes('Alpha Turn 2 diverge'))).toBe(false);

    // Source agent remains 100% independent with all 4 messages intact
    expect(store.getSnapshot().messagesByAgent[agentAId] ?? []).toHaveLength(4);

    // Part B: Create independent Agent Beta, seed context, leave it idle, then wake it from Agent Alpha via peer tools
    phase = 'seed-beta';
    await store.createStandaloneChat();
    agentBId = store.getSnapshot().activeAgentId;
    expect(agentBId).toBeTruthy();
    expect(agentBId).not.toBe(agentAId);
    await store.renameAgent(agentBId, 'Agent Beta');

    await store.sendPrompt('Remember secret token BETA-7742');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentBId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentBId] &&
        (s.messagesByAgent[agentBId] ?? []).some((m) => m.text.includes('Stored BETA-7742 safely')),
      'E2E-29 Beta seed complete'
    );

    // Switch back to Agent Alpha and execute live peer discovery + context read + peer message round-trip
    phase = 'peer-live';
    store.selectAgent(agentAId);
    await store.sendPrompt('Inspect peers and ask Agent Beta to verify token');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentAId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentAId] &&
        (s.messagesByAgent[agentAId] ?? []).some(
          (m) => m.role === 'assistant' && m.text.includes('Peer check finished: Beta confirmed BETA-7742 healthy')
        ),
      'E2E-29 Alpha peer round-trip complete'
    );

    // Verify Agent Beta received the formatted Chinese peer handoff header
    expect(observedBetaPeerPrompt).toContain(`[来自协作 Agent「Agent Alpha」(${agentAId}) 的消息]`);
    expect(observedBetaPeerPrompt).toContain('Please verify BETA token');
    expect(
      observedAlphaToolResults.some((out) =>
        out.includes('Agent Beta live reply: token BETA-7742 confirmed healthy!')
      )
    ).toBe(true);

    // Verify Agent Beta's persisted daemon history recorded the live woken turn & reply
    const betaHistoryRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e29-beta-history',
        method: 'session.getHistory',
        params: { projectId: GENERAL_PROJECT_ID, agentId: agentBId }
      })
    });
    expect(betaHistoryRes.ok).toBe(true);
    const betaHistoryJson = (await betaHistoryRes.json()) as {
      result?: { messages?: Array<{ role: string; text: string }> };
      error?: unknown;
    };
    expect(betaHistoryJson.error).toBeUndefined();
    const betaPersisted = betaHistoryJson.result?.messages ?? [];
    expect(betaPersisted).toHaveLength(4);
    expect(betaPersisted[2]?.text).toContain(`[来自协作 Agent「Agent Alpha」(${agentAId}) 的消息]`);
    expect(betaPersisted[3]?.text).toContain('Agent Beta live reply: token BETA-7742 confirmed healthy!');
  });

  it('E2E-30: routes live browser resize via fire-and-forget browserTabBoundsFast with zero browserHideAll, wires Electron IPC fast-path, and persists pinnedAgentIds sorting', async () => {
    // Part A: Fire-and-forget browserTabBoundsFast sync path (zero Promise overhead, zero browserHideAll)
    const fastBoundsSpy = vi.fn();
    const asyncBoundsSpy = vi.fn(async () => {});
    const hideAllSpy = vi.fn(async () => {});

    const memoryStorage = new Map<string, string>();
    const mockLocalStorage = {
      getItem: (k: string) => (memoryStorage.has(k) ? memoryStorage.get(k)! : null),
      setItem: (k: string, v: string) => {
        memoryStorage.set(k, String(v));
      },
      removeItem: (k: string) => {
        memoryStorage.delete(k);
      },
      clear: () => {
        memoryStorage.clear();
      }
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;

    const mockBridge: FugueDesktopApi = {
      runtime: 'electron',
      platform: 'darwin',
      getDaemonConnection: async () => ({
        port: 50998,
        daemonToken: 't',
        baseUrl: 'http://127.0.0.1:50998'
      }),
      restartDaemon: async () => ({
        port: 50998,
        daemonToken: 't',
        baseUrl: 'http://127.0.0.1:50998'
      }),
      getAppVersion: async () => '0.4.1',
      getDataDirPath: async () => '/tmp/fugue',
      revealDataDir: async () => {},
      openExternalUrl: async () => {},
      pickWorkspaceDirectory: async () => '/tmp/workspace',
      pickKbFile: async () => null,
      setMenuLocale: async () => {},
      onMenuAction: () => () => {},
      checkForUpdate: async () => null,
      downloadUpdate: async () => {},
      installAndRestart: async () => {},
      onUpdateProgress: () => () => {},
      browserTabOpen: async () => {},
      browserTabBounds: asyncBoundsSpy,
      browserTabBoundsFast: fastBoundsSpy,
      browserTabNavigate: async () => {},
      browserTabAction: async () => {},
      browserTabClose: async () => {},
      browserHideAll: hideAllSpy,
      onBrowserUrlChanged: () => () => {},
      onBrowserTitleChanged: () => () => {},
      ptySpawn: async () => {},
      ptyWrite: async () => {},
      ptyResize: async () => {},
      ptyKill: async () => {},
      onPtyOutput: () => () => {},
      onPtyExit: () => () => {}
    };

    try {
      (globalThis as { window?: unknown }).window = {
        fugueDesktop: mockBridge,
        localStorage: mockLocalStorage
      };
      (globalThis as { localStorage?: unknown }).localStorage = mockLocalStorage;

      for (let i = 0; i < 10; i += 1) {
        const width = 520 + i * 12;
        const ret = browserTabBoundsFast({
          tabId: 'tab-live-browser',
          x: 1440 - width + 0.4,
          y: 78.2,
          width: width + 0.3,
          height: 822.1,
          visible: true
        });
        expect(ret).toBeUndefined();
      }

      expect(fastBoundsSpy).toHaveBeenCalledTimes(10);
      expect(asyncBoundsSpy).not.toHaveBeenCalled();
      expect(hideAllSpy).not.toHaveBeenCalled();
      expect(fastBoundsSpy).toHaveBeenLastCalledWith({
        tabId: 'tab-live-browser',
        x: 812,
        y: 78,
        width: 628,
        height: 822,
        visible: true
      });

      // Fallback when browserTabBoundsFast is absent on a legacy bridge
      const legacyBridge: Partial<FugueDesktopApi> = { browserTabBounds: asyncBoundsSpy };
      browserTabBoundsFast(
        { tabId: 'tab-fallback', x: 800, y: 80, width: 600, height: 800, visible: true },
        { desktopBridge: legacyBridge }
      );
      expect(asyncBoundsSpy).toHaveBeenCalledTimes(1);
      expect(hideAllSpy).not.toHaveBeenCalled();

      // Part B: pinnedAgentIds persistence & pinned-first sorting across store reload
      const store1 = new WorkbenchStore();
      cleanups.push(() => store1.dispose());
      await store1.createStandaloneChat();
      const firstId = store1.getSnapshot().activeAgentId;
      await store1.createStandaloneChat();
      const secondId = store1.getSnapshot().activeAgentId;
      await store1.createStandaloneChat();
      const thirdId = store1.getSnapshot().activeAgentId;

      const beforeOrder = store1.getStandaloneChats().map((a) => a.agentId);
      const bottomId = beforeOrder[beforeOrder.length - 1]!;
      expect([firstId, secondId, thirdId]).toContain(bottomId);

      expect(store1.togglePinAgent(bottomId)).toBe(true);
      expect(store1.isAgentPinned(bottomId)).toBe(true);
      expect(store1.getStandaloneChats()[0]?.agentId).toBe(bottomId);

      // Persisted in localStorage and rehydrated on a brand-new WorkbenchStore
      const rawPinned = memoryStorage.get('fugue.pref.pinnedAgentIds');
      expect(rawPinned).toBeDefined();
      expect(JSON.parse(rawPinned!)).toEqual([bottomId]);

      const store2 = new WorkbenchStore();
      cleanups.push(() => store2.dispose());
      expect(store2.getSnapshot().pinnedAgentIds).toEqual([bottomId]);
      expect(store2.isAgentPinned(bottomId)).toBe(true);

      // Unpin restores cleanly
      expect(store1.togglePinAgent(bottomId)).toBe(false);
      expect(store1.isAgentPinned(bottomId)).toBe(false);
      expect(JSON.parse(memoryStorage.get('fugue.pref.pinnedAgentIds')!)).toEqual([]);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevLocalStorage === undefined) {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      } else {
        (globalThis as { localStorage?: unknown }).localStorage = prevLocalStorage;
      }
    }

    // Part C: Compiled Electron main.cjs & preload.cjs wire fire-and-forget 'browser:bounds-fast'
    if (!existsSync(BUILT_ELECTRON_MAIN) || !existsSync(BUILT_ELECTRON_PRELOAD)) {
      execFileSync(
        process.execPath,
        [path.resolve(REPO_ROOT, 'apps/desktop/scripts/build-electron.mjs')],
        {
          cwd: path.resolve(REPO_ROOT, 'apps/desktop'),
          stdio: 'pipe'
        }
      );
    }
    const [mainCode, preloadCode] = await Promise.all([
      readFile(BUILT_ELECTRON_MAIN, 'utf8'),
      readFile(BUILT_ELECTRON_PRELOAD, 'utf8')
    ]);
    expect(mainCode).toContain('browser:bounds-fast');
    expect(preloadCode).toContain('browser:bounds-fast');
    expect(preloadCode).toContain('browserTabBoundsFast');
  });

  it('E2E-31: enforces SEC-01 child env scrubbing in daemon.mjs, SEC-03 sensitive-file KB rejection, and P0-02 locked-vault non-destructive write block across restarts', async () => {
    if (!existsSync(BUNDLED_DAEMON_ENTRY)) {
      execFileSync(
        process.execPath,
        [path.resolve(REPO_ROOT, 'apps/desktop/scripts/bundle-daemon.mjs')],
        { cwd: path.resolve(REPO_ROOT, 'apps/desktop'), stdio: 'pipe' }
      );
    }

    const dataDir = await makeTempDir('fugue-e2e31-sec-');
    const workspaceDir = await makeTempDir('fugue-e2e31-ws-');
    await writeFile(path.join(workspaceDir, '.env'), 'SECRET_TOKEN=do_not_ingest\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'README.md'), '# SEC-01 Workspace\n', 'utf8');

    const upstream = await startMockUpstreamServer();
    cleanups.push(() => upstream.close());

    const vaultKeyHex = randomBytes(32).toString('hex');
    const devTokenMarker = ['ghp', 'safe', 'dev', 'marker', '2026'].join('_');
    const daemon1 = await spawnRealDaemon(dataDir, BUNDLED_DAEMON_ENTRY, {
      FUGUE_VAULT_KEY: vaultKeyHex,
      ELECTRON_RUN_AS_NODE: '1',
      GITHUB_TOKEN: devTokenMarker
    });
    cleanups.push(async () => {
      await daemon1.stopGracefully();
    });

    const store1 = await connectLiveStore(daemon1);
    cleanups.push(() => store1.dispose());
    expect(store1.getSnapshot().vaultState).toBe('uninitialized');

    await enableDeepSeekFlash(store1, upstream);
    expect(store1.getSnapshot().vaultState).toBe('ready');
    await store1.updatePermissionPolicy({ mode: 'full_auto' });

    const project = await store1.registerProject('SecRepo', workspaceDir);
    const agent = await store1.createAgent({
      projectId: project.projectId,
      displayName: 'Env Auditor',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'full_auto'
    });

    // SEC-01: Verify run_shell child env has FUGUE_VAULT_KEY, FUGUE_DAEMON_TOKEN, ELECTRON_RUN_AS_NODE stripped while preserving GITHUB_TOKEN!
    let shellToolOutput = '';
    const envProbeCmd = `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ vk: process.env.FUGUE_VAULT_KEY || '', dt: process.env.FUGUE_DAEMON_TOKEN || '', ern: process.env.ELECTRON_RUN_AS_NODE || '', gh: process.env.GITHUB_TOKEN || '' }))"`;
    upstream.setChatHandler((req, idx, res) => {
      if (idx === 0) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [{ callId: 'call_env_probe', name: 'run_shell', args: { command: envProbeCmd } }]
          })
        );
        return;
      }
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const toolMsg = msgs.find((m) => m.role === 'tool');
      shellToolOutput =
        typeof toolMsg?.content === 'string' ? toolMsg.content : JSON.stringify(toolMsg?.content ?? '');
      writeSseChunks(res, makeChatSsePayload({ text: ['Env audit complete.'] }));
    });

    await store1.sendPrompt('Inspect shell env');
    await waitForState(
      store1,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) => m.text.includes('Env audit complete')),
      'E2E-31 env probe complete'
    );

    expect(shellToolOutput).toContain(devTokenMarker);
    expect(shellToolOutput).not.toContain(vaultKeyHex);
    expect(shellToolOutput).not.toContain(daemon1.token);
    expect(shellToolOutput).toContain('"vk":""');
    expect(shellToolOutput).toContain('"dt":""');
    expect(shellToolOutput).toContain('"ern":""');
    expect(shellToolOutput).toContain(`"gh":"${devTokenMarker}"`);

    // SEC-03: Even inside a registered workspace, ingesting `.env` via raw filePath is hard-blocked!
    await expect(
      store1.ingestKbFile({
        collectionId: '',
        scope: 'global',
        filePath: path.join(workspaceDir, '.env'),
        fileName: '.env',
        lineageId: 'e2e31-env-blocked',
        title: 'Blocked Env',
        version: '1.0.0',
        effectiveFrom: '2026-12-16',
        accessTier: 'internal'
      })
    ).rejects.toThrow(/SEC_BLOCKED_FILE|sensitive/i);

    // Capture exact v2 ciphertext bytes before restarting WITHOUT FUGUE_VAULT_KEY
    store1.dispose();
    expect(await daemon1.stopGracefully()).toBe(0);
    const credPath = path.join(dataDir, 'provider-credentials.json');
    const v2BytesBefore = await readFile(credPath, 'utf8');
    expect(JSON.parse(v2BytesBefore)).toMatchObject({ version: 2, algorithm: 'aes-256-gcm' });

    // P0-02: Restart daemon.mjs WITHOUT FUGUE_VAULT_KEY -> locked state, write blocked, ciphertext untouched!
    const daemonLocked = await spawnRealDaemon(dataDir, BUNDLED_DAEMON_ENTRY);
    cleanups.push(async () => {
      await daemonLocked.stopGracefully();
    });

    const storeLocked = await connectLiveStore(daemonLocked);
    cleanups.push(() => storeLocked.dispose());
    expect(storeLocked.getSnapshot().vaultState).toBe('locked');

    const blockedWriteRes = await fetch(`${daemonLocked.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemonLocked.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e31-locked-write',
        method: 'provider.setCredential',
        params: {
          provider: 'openai-compat',
          providerId: 'deepseek',
          apiKey: OTHER_LEGACY_KEY,
          baseUrl: upstream.baseUrl
        }
      })
    });
    const blockedWriteJson = (await blockedWriteRes.json()) as {
      error?: { message?: string };
    };
    expect(blockedWriteJson.error).toBeDefined();
    expect(blockedWriteJson.error?.message ?? '').toMatch(/VAULT_LOCKED/i);

    // Original disk ciphertext bytes remain 100% untouched!
    expect(await readFile(credPath, 'utf8')).toBe(v2BytesBefore);

    storeLocked.dispose();
    expect(await daemonLocked.stopGracefully()).toBe(0);

    // Reopen WITH original FUGUE_VAULT_KEY -> vault ready & credentials intact!
    const daemonRecovered = await spawnRealDaemon(dataDir, BUNDLED_DAEMON_ENTRY, {
      FUGUE_VAULT_KEY: vaultKeyHex
    });
    cleanups.push(async () => {
      await daemonRecovered.stopGracefully();
    });
    const storeRecovered = await connectLiveStore(daemonRecovered);
    cleanups.push(() => storeRecovered.dispose());
    expect(storeRecovered.getSnapshot().vaultState).toBe('ready');
    expect(
      storeRecovered.getSnapshot().providerAccounts.find((a) => a.providerId === 'deepseek')?.configured
    ).toBe(true);
  });

  it('E2E-32: guards dirty git_worktree deletion (prompt/keep/discard) and preserves legacy event_log-only runs across 1,001-delta startup pruning and 2 daemon restarts', async () => {
    // Part A (P0-01): Real git_worktree dirty protection (modified + untracked files)
    const { store } = await setupLiveEnv();
    const repoDir = await makeTempDir('fugue-e2e32-git-');
    await writeFile(path.join(repoDir, 'README.md'), '# Initial Repo\n', 'utf8');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: repoDir, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Fugue E2E'], { cwd: repoDir, stdio: 'pipe' });
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'chore: initial commit'], { cwd: repoDir, stdio: 'pipe' });

    const project = await store.registerProject('Worktree Guard Repo', repoDir);
    const wtAgent1 = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Dirty WT Keep',
      engineType: 'native',
      modelId: 'deepseek-flash',
      isolationMode: 'git_worktree',
      baseBranch: 'main'
    });
    expect(wtAgent1.worktreePath).toBeTruthy();
    expect(existsSync(wtAgent1.worktreePath!)).toBe(true);

    // Dirty the worktree with BOTH a tracked modification and an untracked file
    await writeFile(path.join(wtAgent1.worktreePath!, 'README.md'), '# Uncommitted edit\n', 'utf8');
    await writeFile(
      path.join(wtAgent1.worktreePath!, 'untracked-notes.txt'),
      'precious local draft\n',
      'utf8'
    );

    const safety = await store.inspectDeleteAgentSafety(wtAgent1.agentId);
    expect(safety).not.toBeNull();
    expect(safety!.hasWorktree).toBe(true);
    expect(safety!.safeToDelete).toBe(false);
    expect(safety!.dirtyFiles).toContain('README.md');
    expect(safety!.untrackedFiles).toContain('untracked-notes.txt');

    // Omitted / 'prompt' worktreeAction MUST block deletion and preserve everything
    await expect(store.deleteAgent(wtAgent1.agentId)).rejects.toThrow(/WORKTREE_DIRTY/i);
    expect(store.getSnapshot().agents.some((a) => a.agentId === wtAgent1.agentId)).toBe(true);
    expect(existsSync(path.join(wtAgent1.worktreePath!, 'untracked-notes.txt'))).toBe(true);

    // worktreeAction === 'keep': deletes agent in Fugue while preserving local worktree & files on disk!
    await store.deleteAgent(wtAgent1.agentId, 'keep');
    expect(store.getSnapshot().agents.some((a) => a.agentId === wtAgent1.agentId)).toBe(false);
    expect(existsSync(wtAgent1.worktreePath!)).toBe(true);
    expect(await readFile(path.join(wtAgent1.worktreePath!, 'untracked-notes.txt'), 'utf8')).toContain(
      'precious local draft'
    );

    // worktreeAction === 'discard': deletes agent AND force-removes dirty worktree from disk!
    const wtAgent2 = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Dirty WT Discard',
      engineType: 'native',
      modelId: 'deepseek-flash',
      isolationMode: 'git_worktree',
      baseBranch: 'main'
    });
    expect(wtAgent2.worktreePath).toBeTruthy();
    await writeFile(path.join(wtAgent2.worktreePath!, 'temp-discard.txt'), 'throwaway\n', 'utf8');

    await store.deleteAgent(wtAgent2.agentId, 'discard');
    expect(store.getSnapshot().agents.some((a) => a.agentId === wtAgent2.agentId)).toBe(false);
    expect(existsSync(wtAgent2.worktreePath!)).toBe(false);

    // Part B (P0-05): Legacy event_log-only reply + 1,001 message.delta rows across 2 projects & 2 restarts
    const legacyDataDir = await makeTempDir('fugue-e2e32-legacy-');
    const dirA = await makeTempDir('fugue-e2e32-projA-');
    const dirB = await makeTempDir('fugue-e2e32-projB-');

    const bootDaemon = await spawnRealDaemon(legacyDataDir);
    const bootStore = await connectLiveStore(bootDaemon);
    const projA = await bootStore.registerProject('Legacy A', dirA);
    const agentA = await bootStore.createAgent({
      projectId: projA.projectId,
      displayName: 'Legacy Agent A',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });
    const projB = await bootStore.registerProject('Legacy B', dirB);
    const agentB = await bootStore.createAgent({
      projectId: projB.projectId,
      displayName: 'Legacy Agent B',
      engineType: 'native',
      modelId: 'deepseek-flash'
    });
    bootStore.dispose();
    expect(await bootDaemon.stopGracefully()).toBe(0);

    // Directly seed legacy SQLite rows: 1 un-migrated delta reply in Project A + 1,000 deltas in Project B (= 1,001 total)
    const db = new DatabaseSync(path.join(legacyDataDir, 'orchestrator.sqlite'));
    try {
      db.exec('BEGIN');
      db.prepare('DELETE FROM session_messages WHERE agent_id = ?').run(agentA.agentId);
      const insertEvent = db.prepare(
        `INSERT INTO event_log (project_id, seq, agent_id, group_id, run_id, event_type, payload_json, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`
      );
      const now = Date.now();
      insertEvent.run(
        projA.projectId,
        1,
        agentA.agentId,
        'run_legacy_a',
        'run.started',
        JSON.stringify({ type: 'run.started', modelId: 'deepseek-flash', workspaceRoot: dirA }),
        now
      );
      insertEvent.run(
        projA.projectId,
        2,
        agentA.agentId,
        'run_legacy_a',
        'message.user',
        JSON.stringify({ type: 'message.user', turn: 1, messageId: 'legacy_u1', text: 'Legacy prompt A' }),
        now + 1
      );
      insertEvent.run(
        projA.projectId,
        3,
        agentA.agentId,
        'run_legacy_a',
        'message.delta',
        JSON.stringify({
          type: 'message.delta',
          turn: 1,
          channel: 'text',
          delta: 'Legacy assistant answer ALPHA-505 preserved!'
        }),
        now + 2
      );
      insertEvent.run(
        projA.projectId,
        4,
        agentA.agentId,
        'run_legacy_a',
        'run.finished',
        JSON.stringify({
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
        }),
        now + 3
      );
      db.prepare('UPDATE projects SET last_event_seq = 4 WHERE project_id = ?').run(projA.projectId);

      for (let seq = 1; seq <= 1_000; seq += 1) {
        insertEvent.run(
          projB.projectId,
          seq,
          agentB.agentId,
          'run_legacy_b',
          'message.delta',
          JSON.stringify({ type: 'message.delta', turn: 1, channel: 'text', delta: 'x' }),
          now + 10 + seq
        );
      }
      db.prepare('UPDATE projects SET last_event_seq = 1000 WHERE project_id = ?').run(projB.projectId);
      db.exec('COMMIT');
    } finally {
      db.close();
    }

    const checkLegacyHistory = async (daemonHandle: SpawnedDaemonHandle) => {
      const res = await fetch(`${daemonHandle.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${daemonHandle.token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `legacy-hist-${Math.random().toString(36).slice(2)}`,
          method: 'session.getHistory',
          params: { projectId: projA.projectId, agentId: agentA.agentId }
        })
      });
      const json = (await res.json()) as {
        result?: { messages?: Array<{ role: string; text: string }> };
        error?: unknown;
      };
      expect(json.error).toBeUndefined();
      return json.result?.messages ?? [];
    };

    // Startup #1: migration runs BEFORE >1,000 delta pruning -> Project A reply preserved!
    const daemonRestart1 = await spawnRealDaemon(legacyDataDir);
    const msgsAfterRestart1 = await checkLegacyHistory(daemonRestart1);
    expect(msgsAfterRestart1.some((m) => m.text.includes('Legacy assistant answer ALPHA-505 preserved!'))).toBe(
      true
    );
    expect(await daemonRestart1.stopGracefully()).toBe(0);

    // Startup #2: second consecutive startup -> Project A reply still 100% preserved!
    const daemonRestart2 = await spawnRealDaemon(legacyDataDir);
    cleanups.push(async () => {
      await daemonRestart2.stopGracefully();
    });
    const msgsAfterRestart2 = await checkLegacyHistory(daemonRestart2);
    expect(msgsAfterRestart2.some((m) => m.text.includes('Legacy assistant answer ALPHA-505 preserved!'))).toBe(
      true
    );
  });

  it('E2E-33: replays missed global SSE scope=all events via X-Fugue-Project-Cursors, gates cross-project peer tools with approval, and correlates concurrent peer replies without mixing', async () => {
    const { upstream, daemon, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const dirP1 = await makeTempDir('fugue-e2e33-p1-');
    const dirP2 = await makeTempDir('fugue-e2e33-p2-');
    const proj1 = await store.registerProject('Peer Project One', dirP1);
    const proj2 = await store.registerProject('Peer Project Two', dirP2);

    const agentA1 = await store.createAgent({
      projectId: proj1.projectId,
      displayName: 'Alpha P1',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });
    const agentA2 = await store.createAgent({
      projectId: proj1.projectId,
      displayName: 'Gamma P1',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });
    const agentTarget = await store.createAgent({
      projectId: proj1.projectId,
      displayName: 'Target P1',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });
    const agentB1 = await store.createAgent({
      projectId: proj2.projectId,
      displayName: 'Beta P2',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });

    // Part A (ARCH-01 / P1-13): Global SSE offline gap replay via X-Fugue-Project-Cursors
    upstream.setChatHandler((_req, _idx, res) => {
      writeSseChunks(res, makeChatSsePayload({ text: ['Offline replay verification reply.'] }));
    });

    // Establish initial cursor for proj1 via RPC (or initial run)
    store.selectAgent(agentA2.agentId);
    await store.sendPrompt('Baseline before SSE disconnect');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentA2.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentA2.agentId] &&
        (s.messagesByAgent[agentA2.agentId] ?? []).some((m) =>
          m.text.includes('Offline replay verification reply')
        ),
      'E2E-33 baseline complete'
    );

    const cursorRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e33-seq',
        method: 'session.getHistory',
        params: { projectId: proj1.projectId, agentId: agentA2.agentId }
      })
    });
    const cursorJson = (await cursorRes.json()) as { result?: { latestSeq?: number } };
    const cursorBeforeOffline = cursorJson.result?.latestSeq ?? 0;
    expect(cursorBeforeOffline).toBeGreaterThan(0);

    // Run a full turn while our test SSE client is completely disconnected
    await store.sendPrompt('Turn occurring completely offline');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentA2.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentA2.agentId] &&
        (s.messagesByAgent[agentA2.agentId] ?? []).filter((m) => m.role === 'assistant').length >= 2,
      'E2E-33 offline turn complete'
    );

    // Reconnect global SSE scope=all passing X-Fugue-Project-Cursors and assert missed events replay!
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${daemon.baseUrl}/events?scope=all&clientId=e2e33_replay_probe`, {
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: 'fugue://app',
        'X-Fugue-Project-Cursors': JSON.stringify({ [proj1.projectId]: cursorBeforeOffline })
      },
      signal: sseAbort.signal
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const replayed: Array<{ projectId: string; seq: number; type: string }> = [];
    let buf = '';
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop() ?? '';
      for (const blk of blocks) {
        const dataLine = blk
          .split('\n')
          .find((l) => l.startsWith('data:'));
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine.slice(5).trim()) as {
            projectId: string;
            seq: number;
            payload?: { type?: string };
          };
          replayed.push({
            projectId: parsed.projectId,
            seq: parsed.seq,
            type: parsed.payload?.type ?? ''
          });
        } catch {}
      }
      if (replayed.some((e) => e.type === 'run.finished')) {
        break;
      }
    }
    sseAbort.abort();
    await reader.cancel().catch(() => {});

    expect(replayed.length).toBeGreaterThanOrEqual(3);
    expect(replayed.every((e) => e.projectId === proj1.projectId && e.seq > cursorBeforeOffline)).toBe(true);
    expect(replayed.map((e) => e.type)).toEqual(
      expect.arrayContaining(['run.started', 'message.user', 'run.finished'])
    );
    const uniqueSeqs = new Set(replayed.map((e) => `${e.projectId}:${e.seq}`));
    expect(uniqueSeqs.size).toBe(replayed.length);

    // Part B (P0-04): Cross-project send_peer_message triggers approval in 'auto' mode; same-project runs directly!
    let crossStep = 0;
    let sameStep = 0;
    let sawCrossApproval = false;
    upstream.setChatHandler(async (req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const serialized = JSON.stringify(msgs);
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
      const lastUserText =
        typeof lastUser?.content === 'string'
          ? lastUser.content
          : JSON.stringify(lastUser?.content ?? '');

      if (lastUserText.includes('CROSS-PROJECT-PING')) {
        writeSseChunks(res, makeChatSsePayload({ text: ['Beta P2 approved reply: CROSS-PONG!'] }));
        return;
      }
      if (lastUserText.includes('SAME-PROJECT-PING')) {
        writeSseChunks(res, makeChatSsePayload({ text: ['Target P1 direct reply: SAME-PONG!'] }));
        return;
      }
      if (lastUserText.includes('CONCURRENT-PING-ONE')) {
        await new Promise((r) => setTimeout(r, 150));
        writeSseChunks(res, makeChatSsePayload({ text: ['CORRELATED-REPLY-ONE'] }));
        return;
      }
      if (lastUserText.includes('CONCURRENT-PING-TWO')) {
        await new Promise((r) => setTimeout(r, 20));
        writeSseChunks(res, makeChatSsePayload({ text: ['CORRELATED-REPLY-TWO'] }));
        return;
      }

      if (lastUserText.includes('Ask cross-project Beta')) {
        crossStep += 1;
        if (crossStep === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_cross_peer',
                  name: 'send_peer_message',
                  args: { targetAgentId: agentB1.agentId, message: 'CROSS-PROJECT-PING' }
                }
              ]
            })
          );
          return;
        }
        expect(serialized).toContain('CROSS-PONG!');
        writeSseChunks(res, makeChatSsePayload({ text: ['Cross-project handoff succeeded: CROSS-PONG!'] }));
        return;
      }

      if (lastUserText.includes('Ask same-project Target')) {
        sameStep += 1;
        if (sameStep === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_same_peer',
                  name: 'send_peer_message',
                  args: { targetAgentId: agentTarget.agentId, message: 'SAME-PROJECT-PING' }
                }
              ]
            })
          );
          return;
        }
        expect(serialized).toContain('SAME-PONG!');
        writeSseChunks(res, makeChatSsePayload({ text: ['Same-project direct succeeded: SAME-PONG!'] }));
        return;
      }

      if (lastUserText.includes('Run concurrent sender ONE')) {
        const lastMsg = msgs[msgs.length - 1];
        if (lastMsg?.role !== 'tool') {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_conc_1',
                  name: 'send_peer_message',
                  args: { targetAgentId: agentTarget.agentId, message: 'CONCURRENT-PING-ONE' }
                }
              ]
            })
          );
          return;
        }
        const toolOut = String(lastMsg.content ?? '');
        writeSseChunks(res, makeChatSsePayload({ text: [`SENDER_ONE_GOT=${toolOut}`] }));
        return;
      }

      if (lastUserText.includes('Run concurrent sender TWO')) {
        const lastMsg = msgs[msgs.length - 1];
        if (lastMsg?.role !== 'tool') {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_conc_2',
                  name: 'send_peer_message',
                  args: { targetAgentId: agentTarget.agentId, message: 'CONCURRENT-PING-TWO' }
                }
              ]
            })
          );
          return;
        }
        const toolOut = String(lastMsg.content ?? '');
        writeSseChunks(res, makeChatSsePayload({ text: [`SENDER_TWO_GOT=${toolOut}`] }));
        return;
      }

      writeSseChunks(res, makeChatSsePayload({ text: ['Fallback ok.'] }));
    });

    // Cross-project peer call must pause for interactive approval!
    store.selectAgent(agentA1.agentId);
    await store.sendPrompt('Ask cross-project Beta');
    const approvalSnap = await waitForState(
      store,
      (s) => s.approvals.some((a) => a.agentId === agentA1.agentId && a.status === 'pending'),
      'E2E-33 cross-project peer approval required'
    );
    const pendingApproval = approvalSnap.approvals.find(
      (a) => a.agentId === agentA1.agentId && a.status === 'pending'
    )!;
    sawCrossApproval = true;
    expect(sawCrossApproval).toBe(true);
    await store.resolveToolApproval(pendingApproval.callId, true, undefined, true);

    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentA1.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentA1.agentId] &&
        (s.messagesByAgent[agentA1.agentId] ?? []).some((m) =>
          m.text.includes('Cross-project handoff succeeded: CROSS-PONG!')
        ),
      'E2E-33 cross-project handoff complete'
    );

    // Same-project peer call runs directly with ZERO approval prompts!
    await store.sendPrompt('Ask same-project Target');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentA1.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentA1.agentId] &&
        (s.messagesByAgent[agentA1.agentId] ?? []).some((m) =>
          m.text.includes('Same-project direct succeeded: SAME-PONG!')
        ),
      'E2E-33 same-project direct peer complete'
    );
    expect(store.getSnapshot().approvals.filter((a) => a.status === 'pending')).toHaveLength(0);

    // Part C (Contracts L400): Two concurrent senders messaging the SAME Target P1 receive strictly correlated replies!
    await Promise.all([
      store.sendPrompt('Run concurrent sender ONE', {
        agentId: agentA1.agentId,
        projectId: proj1.projectId
      }),
      store.sendPrompt('Run concurrent sender TWO', {
        agentId: agentA2.agentId,
        projectId: proj1.projectId
      })
    ]);

    await waitForState(
      store,
      (s) =>
        (s.messagesByAgent[agentA1.agentId] ?? []).some((m) => m.text.includes('SENDER_ONE_GOT=')) &&
        (s.messagesByAgent[agentA2.agentId] ?? []).some((m) => m.text.includes('SENDER_TWO_GOT=')),
      'E2E-33 concurrent peer correlation complete',
      15_000
    );

    const sender1Reply = (store.getSnapshot().messagesByAgent[agentA1.agentId] ?? []).find((m) =>
      m.text.includes('SENDER_ONE_GOT=')
    )!.text;
    const sender2Reply = (store.getSnapshot().messagesByAgent[agentA2.agentId] ?? []).find((m) =>
      m.text.includes('SENDER_TWO_GOT=')
    )!.text;

    expect(sender1Reply).toContain('CORRELATED-REPLY-ONE');
    expect(sender1Reply).not.toContain('CORRELATED-REPLY-TWO');
    expect(sender2Reply).toContain('CORRELATED-REPLY-TWO');
    expect(sender2Reply).not.toContain('CORRELATED-REPLY-ONE');
  });

  it('E2E-34: round-trips multimodal PNG attachments, forks merged multi-tool bubbles with final answer, recovers unsent draft on rewind + persists pre-init failures, and stops swarm cleanly', async () => {
    const { dataDir, upstream, daemon, store } = await setupLiveEnv();

    // Configure vision-capable gpt-4o on mock OpenAI-compat upstream
    upstream.setModelsHandler((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'gpt-4o',
              name: 'GPT-4o Vision',
              context_window: 128_000,
              max_output_tokens: 16_384
            }
          ]
        })
      );
    });
    await store.fetchProviderModels('openai-compat', VALID_DS_KEY, upstream.baseUrl, 'openai');
    await store.updateModelConfig({
      modelId: 'gpt-4o',
      displayName: 'GPT-4o Vision',
      provider: 'openai-compat',
      providerId: 'openai',
      dialect: 'openai-standard',
      enabled: true,
      maxContextWindow: 128_000,
      effectiveContextLimit: 110_000,
      maxOutputTokens: 16_384,
      trustDomain: 'public_cloud',
      baseUrl: upstream.baseUrl
    });

    const workspaceDir = await makeTempDir('fugue-e2e34-ws-');
    await writeFile(path.join(workspaceDir, 'hello.txt'), 'world\n', 'utf8');
    const project = await store.registerProject('Vision Fork Repo', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Vision & Fork Agent',
      engineType: 'native',
      modelId: 'gpt-4o'
    });

    // Part A (UX-03): Multimodal 1x1 PNG attachment round-trip -> upstream image_url -> persisted session.getHistory
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const attachment: ChatImageAttachment = {
      id: 'att-png-1',
      mimeType: 'image/png',
      dataBase64: pngBase64,
      fileName: 'pixel.png',
      width: 1,
      height: 1
    };

    let sawVisionDataUrl = false;
    let toolRunTurn = 0;
    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const serialized = JSON.stringify(msgs);
      const lastUserMsg = [...msgs].reverse().find((m) => m.role === 'user');
      const lastUserStr =
        typeof lastUserMsg?.content === 'string'
          ? lastUserMsg.content
          : JSON.stringify(lastUserMsg?.content ?? '');
      if (serialized.includes(`data:image/png;base64,${pngBase64}`)) {
        sawVisionDataUrl = true;
      }
      if (lastUserStr.includes('Inspect pasted screenshot')) {
        writeSseChunks(res, makeChatSsePayload({ text: ['Vision check ok: saw 1x1 PNG pixel.'] }));
        return;
      }
      if (lastUserStr.includes('List files and summarize')) {
        toolRunTurn += 1;
        if (toolRunTurn === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              thinking: ['Listing workspace root'],
              toolCalls: [{ callId: 'call_e2e34_ls', name: 'list_dir', args: { path: '.' } }]
            })
          );
          return;
        }
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['FINAL_MERGED_ANSWER: hello.txt verified cleanly.'] })
        );
        return;
      }
      if (lastUserStr.includes('/swarm stop-barrier test')) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [
              {
                callId: 'call_e2e34_sw',
                name: 'swarm_spawn_worker',
                args: {
                  name: 'worker1',
                  roleDirective: 'Test stopAll barrier',
                  brief: 'Report ready to @coordinator',
                  modelId: 'gpt-4o',
                  title: 'Stop Barrier Swarm',
                  goal: 'Verify stopAll barrier'
                }
              }
            ]
          })
        );
        return;
      }
      writeSseChunks(res, makeChatSsePayload({ text: ['Turn acknowledged.'] }));
    });

    await store.sendPrompt('Inspect pasted screenshot', { attachments: [attachment] });
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) => m.text.includes('Vision check ok')),
      'E2E-34 multimodal vision turn complete'
    );
    expect(sawVisionDataUrl).toBe(true);

    const histVisionRes = await fetch(`${daemon.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e34-vision-hist',
        method: 'session.getHistory',
        params: { projectId: project.projectId, agentId: agent.agentId }
      })
    });
    const histVisionJson = (await histVisionRes.json()) as {
      result?: { messages?: Array<{ role: string; attachments?: ChatImageAttachment[] }> };
    };
    const persistedUserMsg = histVisionJson.result?.messages?.find((m) => m.role === 'user');
    expect(persistedUserMsg?.attachments).toHaveLength(1);
    expect(persistedUserMsg?.attachments?.[0]).toMatchObject({
      mimeType: 'image/png',
      dataBase64: pngBase64
    });

    // Part B (P1-08): Merged multi-tool bubble fork retains FINAL_MERGED_ANSWER!
    await store.sendPrompt('List files and summarize');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('FINAL_MERGED_ANSWER: hello.txt verified cleanly.')
        ),
      'E2E-34 merged multi-tool turn complete'
    );
    const mergedBubble = (store.getSnapshot().messagesByAgent[agent.agentId] ?? []).find(
      (m) => m.role === 'assistant' && m.text.includes('FINAL_MERGED_ANSWER')
    )!;
    expect(mergedBubble).toBeDefined();

    // Fork using mergedBubble.lastMessageId ?? mergedBubble.id
    const forkedAgent = await store.forkAgent(agent.agentId, {
      upToMessageId: mergedBubble.lastMessageId ?? mergedBubble.id,
      displayName: 'Merged Bubble Fork'
    });
    expect(forkedAgent).not.toBeNull();
    expect(
      (store.getSnapshot().messagesByAgent[forkedAgent!.agentId] ?? []).some((m) =>
        m.text.includes('FINAL_MERGED_ANSWER: hello.txt verified cleanly.')
      )
    ).toBe(true);

    // Part C (P1-09): Rewind stashes unsent draft into previousDraftByAgent + restorePreviousDraft works + pre-init failure persists user prompt across restart!
    store.selectAgent(agent.agentId);
    const turn2User = (store.getSnapshot().messagesByAgent[agent.agentId] ?? []).find(
      (m) => m.role === 'user' && m.text === 'List files and summarize'
    )!;
    expect(turn2User).toBeDefined();

    store.setComposerDraft(`agent:${agent.agentId}`, 'My unsent draft before rewind!');
    await store.rewindToMessage(agent.agentId, turn2User.id);
    expect(store.getSnapshot().draftsByKey[`agent:${agent.agentId}`]).toBe('List files and summarize');
    expect(store.getSnapshot().previousDraftByAgent[agent.agentId]).toBe(
      'My unsent draft before rewind!'
    );

    store.restorePreviousDraft(agent.agentId);
    expect(store.getSnapshot().draftsByKey[`agent:${agent.agentId}`]).toBe(
      'My unsent draft before rewind!'
    );
    expect(store.getSnapshot().previousDraftByAgent[agent.agentId]).toBeUndefined();

    // Part D (P1-12): Swarm stopAll barrier cleanly transitions active swarm to 'stopped'
    const swarmCoord = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Swarm Stop Barrier Coord',
      engineType: 'native',
      modelId: 'gpt-4o'
    });
    store.selectAgent(swarmCoord.agentId);
    await store.sendPrompt('/swarm stop-barrier test', { swarmMode: true });
    await waitForState(
      store,
      (s) => Boolean(s.swarmSessionsByAgent[swarmCoord.agentId]),
      'E2E-34 swarm started'
    );
    await store.stopSwarm(swarmCoord.agentId);
    await waitForState(
      store,
      (s) => s.swarmSessionsByAgent[swarmCoord.agentId]?.status === 'stopped',
      'E2E-34 swarm stopped cleanly'
    );

    // Trigger a pre-init missing-credential failure after rewind and verify the user prompt persists across daemon restart!
    await store.clearProviderCredential('openai-compat', 'openai');
    store.selectAgent(agent.agentId);
    await store.sendPrompt('Prompt persisted before missing-key init error');
    await waitForState(
      store,
      (s) =>
        (s.messagesByAgent[agent.agentId] ?? []).some(
          (m) => m.kind === 'error' || m.errorCode === 'missing_key'
        ),
      'E2E-34 missing-key failure recorded'
    );

    store.dispose();
    expect(await daemon.stopGracefully()).toBe(0);

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const histAfterRestartRes = await fetch(`${daemon2.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${daemon2.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'e2e34-post-init-fail',
        method: 'session.getHistory',
        params: { projectId: project.projectId, agentId: agent.agentId }
      })
    });
    const histAfterRestartJson = (await histAfterRestartRes.json()) as {
      result?: { messages?: Array<{ role: string; text: string }> };
    };
    expect(
      histAfterRestartJson.result?.messages?.some(
        (m) => m.role === 'user' && m.text === 'Prompt persisted before missing-key init error'
      )
    ).toBe(true);
  });

  it('E2E-35: verifies idempotent ptyAttachOrSpawn ring-buffer reattach, deleteAgent native browser/PTY cleanup (ARCH-02), and Vite split vendor chunks (P2-24)', async () => {
    const alivePtyRing = new Map<string, string>();
    const closedBrowserTabIds: string[] = [];
    const killedPtyIds: string[] = [];
    const killedPtyPrefixes: string[] = [];

    const mockBridge: FugueDesktopApi = {
      runtime: 'electron',
      platform: 'darwin',
      getDaemonConnection: async () => ({
        port: 50997,
        daemonToken: 't',
        baseUrl: 'http://127.0.0.1:50997'
      }),
      restartDaemon: async () => ({
        port: 50997,
        daemonToken: 't',
        baseUrl: 'http://127.0.0.1:50997'
      }),
      getAppVersion: async () => '0.5.0',
      getDataDirPath: async () => '/tmp/fugue',
      revealDataDir: async () => {},
      openExternalUrl: async () => {},
      pickWorkspaceDirectory: async () => '/tmp/workspace',
      pickKbFile: async () => null,
      setMenuLocale: async () => {},
      onMenuAction: () => () => {},
      checkForUpdate: async () => null,
      downloadUpdate: async () => {},
      installAndRestart: async () => {},
      onUpdateProgress: () => () => {},
      browserTabOpen: async () => {},
      browserTabBounds: async () => {},
      browserTabBoundsFast: () => {},
      browserTabNavigate: async () => {},
      browserTabAction: async () => {},
      browserTabClose: async (tabId) => {
        closedBrowserTabIds.push(tabId);
      },
      browserCloseTabs: async (tabIds) => {
        closedBrowserTabIds.push(...tabIds);
      },
      browserHideAll: async () => {},
      onBrowserUrlChanged: () => () => {},
      onBrowserTitleChanged: () => () => {},
      ptySpawn: async (params) => {
        if (alivePtyRing.has(params.sessionId) && !params.forceRestart) {
          return {
            attached: true,
            bufferedOutput: alivePtyRing.get(params.sessionId)!,
            exitedCode: null
          };
        }
        alivePtyRing.set(params.sessionId, '$ pnpm dev\r\nlistening on :5173\r\n');
        return { attached: false, bufferedOutput: '', exitedCode: null };
      },
      ptyWrite: async () => {},
      ptyResize: async () => {},
      ptyKill: async (sessionId) => {
        killedPtyIds.push(sessionId);
        alivePtyRing.delete(sessionId);
      },
      ptyKillSessions: async (sessionIds) => {
        killedPtyIds.push(...sessionIds);
        for (const id of sessionIds) alivePtyRing.delete(id);
      },
      ptyKillPrefix: async (prefix) => {
        killedPtyPrefixes.push(prefix);
      },
      onPtyOutput: () => () => {},
      onPtyExit: () => () => {}
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = { fugueDesktop: mockBridge };

      // Part A (UX-01 / P1-10): First spawn creates PTY; second attach replays 64KB ring buffer without killing!
      const firstSpawn = await ptyAttachOrSpawn({
        sessionId: 'pty-agent-demo-1',
        cwd: '/tmp/workspace'
      });
      expect(firstSpawn).toEqual({ attached: false, bufferedOutput: '', exitedCode: null });

      const reattach = await ptyAttachOrSpawn({
        sessionId: 'pty-agent-demo-1',
        cwd: '/tmp/workspace'
      });
      expect(reattach.attached).toBe(true);
      expect(reattach.bufferedOutput).toContain('listening on :5173');
      expect(reattach.exitedCode).toBeNull();
      expect(killedPtyIds).toHaveLength(0);

      // Part B (ARCH-02): Deleting a project agent destroys all its open Browser tabs & PTY sessions!
      const store = new WorkbenchStore();
      cleanups.push(() => store.dispose());
      const demoProj = await store.registerProject('Cleanup Demo', '/tmp/cleanup-demo');
      const targetAgent = await store.createAgent({
        projectId: demoProj.projectId,
        displayName: 'Cleanup Agent',
        engineType: 'native',
        modelId: 'deepseek-flash'
      });
      const targetAgentId = targetAgent.agentId;
      const browserTab = store.openWorkbenchTab(targetAgentId, {
        kind: 'browser',
        url: 'http://localhost:5173',
        title: 'Local Dev'
      });
      const termTab = store.openWorkbenchTab(targetAgentId, {
        kind: 'terminal',
        ptySessionId: `pty-${targetAgentId}-shell`,
        title: 'Shell'
      });
      expect(termTab.ptySessionId).toBe(`pty-${targetAgentId}-shell`);

      await store.deleteAgent(targetAgentId);
      expect(closedBrowserTabIds).toContain(browserTab.id);
      expect(killedPtyIds).toContain(`pty-${targetAgentId}-shell`);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }

    // Part C (P2-24): Verify Vite build splits dedicated vendor chunks cleanly
    const viteConfigCode = await readFile(
      path.resolve(REPO_ROOT, 'apps/desktop/vite.config.ts'),
      'utf8'
    );
    expect(viteConfigCode).toContain('manualChunks');
    const distAssetsDir = path.resolve(REPO_ROOT, 'apps/desktop/dist/assets');
    if (existsSync(distAssetsDir)) {
      const assetFiles = await readdir(distAssetsDir);
      expect(assetFiles.some((f) => f.includes('vendor-katex') && f.endsWith('.js'))).toBe(true);
      expect(assetFiles.some((f) => f.includes('vendor-xterm') && f.endsWith('.js'))).toBe(true);
      expect(assetFiles.some((f) => f.includes('vendor-icons') && f.endsWith('.js'))).toBe(true);
      expect(assetFiles.some((f) => f.includes('vendor-radix') && f.endsWith('.js'))).toBe(true);
    }
  });

  it('E2E-36: runs Chang\'an auto-mode workspace/tmp commands with 0 approvals, prompts on rm, and keeps peer approval alive undisturbed when sender detaches', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-e2e36-changan-');
    await mkdir(path.join(workspaceDir, 'data', 'source'), { recursive: true });
    await mkdir(path.join(workspaceDir, 'py'), { recursive: true });
    await writeFile(
      path.join(workspaceDir, 'data', 'source', 'changanzhi_juan08.txt'),
      '卷八\n长安志测试第一行\n朱雀大街\n东市\n西市\n大明宫\n',
      'utf8'
    );
    await writeFile(
      path.join(workspaceDir, 'py', 'fetch_sources.py'),
      'from pathlib import Path\nPath("data/source/fetched.txt").write_text("ok-changan", encoding="utf-8")\nprint("FETCH_SOURCES_OK")\n',
      'utf8'
    );
    await writeFile(path.join(workspaceDir, 'temp-delete-me.txt'), 'to be deleted after approval\n', 'utf8');
    execFileSync('git', ['init'], { cwd: workspaceDir, stdio: 'ignore' });

    const project = await store.registerProject('Changan', workspaceDir);
    const agentA = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Dispatcher A',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });
    const agentB = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Worker B',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });

    const cmd1 = `cd ${JSON.stringify(workspaceDir)} && wc -c data/source/*.txt && echo "=== JUAN08 ===" && sed -n '1,5p' data/source/changanzhi_juan08.txt`;
    const cmd2 = `cd ${JSON.stringify(workspaceDir)} && python3 py/fetch_sources.py && ls -l data/source && head -5 data/source/changanzhi_juan08.txt`;
    const tmpProbeDir = `/tmp/fugue-e2e36-${Date.now()}`;
    cleanups.push(async () => {
      await rm(tmpProbeDir, { recursive: true, force: true }).catch(() => {});
    });
    const cmd3 = `cd /tmp && mkdir -p ${tmpProbeDir} && curl -s -m 10 "${upstream.baseUrl}/models" | head -c 80`;
    const cmd4 = `cd ${JSON.stringify(workspaceDir)} && python3 - <<'EOF'\nimport json\nprint(json.dumps({"heredoc": "a | b && $(safe)"}))\nEOF\nfor f in data/source/changanzhi_juan0*.txt; do echo "=== $f ==="; grep -E "朱雀|大明宫" "$f" | head -5; done`;
    const cmd5 = `cd ${JSON.stringify(workspaceDir)} && sed -i.bak 's/朱雀大街/朱雀门大街/' data/source/changanzhi_juan08.txt`;

    let sawUnexpectedApproval = false;
    let watchAutoPhase = true;
    const unsubWatch = store.subscribe(() => {
      if (watchAutoPhase && store.getSnapshot().approvals.some((a) => a.status === 'pending')) {
        sawUnexpectedApproval = true;
      }
    });
    cleanups.push(unsubWatch);

    let changanStep = 0;
    let peerDispatchStep = 0;
    let workerRmStep = 0;

    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const serialized = JSON.stringify(msgs);
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
      const lastUserText =
        typeof lastUser?.content === 'string'
          ? lastUser.content
          : JSON.stringify(lastUser?.content ?? '');

      // Part A: Chang'an workspace + /tmp commands under auto mode (0 approvals!)
      if (lastUserText.includes('Run Changan pipeline')) {
        changanStep += 1;
        if (changanStep === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_changan_1', name: 'run_shell', args: { command: cmd1 } }]
            })
          );
          return;
        }
        if (changanStep === 2) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_changan_2', name: 'run_shell', args: { command: cmd2 } }]
            })
          );
          return;
        }
        if (changanStep === 3) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_changan_3', name: 'run_shell', args: { command: cmd3 } }]
            })
          );
          return;
        }
        if (changanStep === 4) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_changan_4', name: 'run_shell', args: { command: cmd4 } }]
            })
          );
          return;
        }
        if (changanStep === 5) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [{ callId: 'call_changan_5', name: 'run_shell', args: { command: cmd5 } }]
            })
          );
          return;
        }
        expect(serialized).toContain('=== JUAN08 ===');
        expect(serialized).toContain('FETCH_SOURCES_OK');
        expect(serialized).toContain('deepseek-flash');
        expect(serialized).toContain('a | b && $(safe)');
        expect(serialized).toContain('大明宫');
        writeSseChunks(res, makeChatSsePayload({ text: ['CHANGAN_AUTO_PIPELINE_OK'] }));
        return;
      }

      // Part B: Agent A hands off rm task to Agent B via send_peer_message
      if (lastUserText.includes('Delegate cleanup to Worker B')) {
        peerDispatchStep += 1;
        if (peerDispatchStep === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_peer_handoff_rm',
                  name: 'send_peer_message',
                  args: {
                    targetAgentId: agentB.agentId,
                    message: 'Please remove temp-delete-me.txt now.',
                    waitForReply: true
                  }
                }
              ]
            })
          );
          return;
        }
        writeSseChunks(res, makeChatSsePayload({ text: ['Dispatcher A done.'] }));
        return;
      }

      if (lastUserText.includes('Please remove temp-delete-me.txt now.')) {
        workerRmStep += 1;
        if (workerRmStep === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_changan_rm',
                  name: 'run_shell',
                  args: { command: 'git clean -f temp-delete-me.txt' }
                }
              ]
            })
          );
          return;
        }
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['Cleanup completed safely after human approval!'] })
        );
        return;
      }

      writeSseChunks(res, makeChatSsePayload({ text: ['ok'] }));
    });

    // Execute Part A on Worker B under auto mode -> ZERO approvals!
    store.selectAgent(agentB.agentId);
    await store.sendPrompt('Run Changan pipeline');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentB.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentB.agentId] &&
        (s.messagesByAgent[agentB.agentId] ?? []).some((m) =>
          m.text.includes('CHANGAN_AUTO_PIPELINE_OK')
        ),
      'E2E-36 Changan auto pipeline complete'
    );
    expect(sawUnexpectedApproval).toBe(false);
    expect(existsSync(path.join(workspaceDir, 'data', 'source', 'fetched.txt'))).toBe(true);
    expect(existsSync(tmpProbeDir)).toBe(true);
    expect(
      await readFile(path.join(workspaceDir, 'data', 'source', 'changanzhi_juan08.txt'), 'utf8')
    ).toContain('朱雀门大街');

    // Execute Part B: Agent A calls send_peer_message -> Agent B pauses on rm approval ->
    // Sender Agent A detaches/aborts -> Agent B MUST stay AWAITING_APPROVAL undisturbed!
    watchAutoPhase = false;
    store.selectAgent(agentA.agentId);
    await store.sendPrompt('Delegate cleanup to Worker B');

    await waitForState(
      store,
      (s) =>
        s.approvals.some(
          (a) =>
            a.agentId === agentB.agentId &&
            a.callId === 'call_changan_rm' &&
            a.status === 'pending'
        ),
      'E2E-36 Worker B paused on rm approval'
    );

    // Detach/abort Sender Agent A while human has not yet clicked Approve on Worker B!
    await store.abortActiveRun(agentA.agentId);
    await new Promise((r) => setTimeout(r, 300));

    // Assert Worker B was NEVER aborted and its pending approval card is STILL alive!
    const snapAfterSenderDetach = store.getSnapshot();
    expect(
      snapAfterSenderDetach.agents.find((a) => a.agentId === agentB.agentId)?.lifecycleState
    ).toBe('AWAITING_APPROVAL');
    expect(
      snapAfterSenderDetach.approvals.some(
        (a) =>
          a.agentId === agentB.agentId &&
          a.callId === 'call_changan_rm' &&
          a.status === 'pending'
      )
    ).toBe(true);
    expect(existsSync(path.join(workspaceDir, 'temp-delete-me.txt'))).toBe(true);

    // Human clicks Approve -> Worker B completes cleanly and deletes temp-delete-me.txt!
    store.selectAgent(agentB.agentId);
    await store.resolveToolApproval('call_changan_rm', true, undefined, false);
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentB.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentB.agentId] &&
        (s.messagesByAgent[agentB.agentId] ?? []).some((m) =>
          m.text.includes('Cleanup completed safely after human approval!')
        ),
      'E2E-36 Worker B completed after approval'
    );
    expect(existsSync(path.join(workspaceDir, 'temp-delete-me.txt'))).toBe(false);
  });

  it('E2E-37: enforces strict monotonic chronological message ordering across text->tool->edit turns and coalesces repeated file diffs per agent', async () => {
    const { daemon, upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-e2e37-chrono-');
    await mkdir(path.join(workspaceDir, 'py'), { recursive: true });
    const project = await store.registerProject('ChronoProject', workspaceDir);
    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Chrono Builder',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });

    let step = 0;
    upstream.setChatHandler((_req, _idx, res) => {
      step += 1;
      if (step === 1) {
        // Turn 1: visible text + first file write
        writeSseChunks(
          res,
          makeChatSsePayload({
            text: ['收到交接，开始构建长安场景脚本。'],
            toolCalls: [
              {
                callId: 'call_scene_v1',
                name: 'write_file',
                args: { path: 'py/scene.py', content: 'STAGE = "v1"\n' }
              }
            ]
          })
        );
        return;
      }
      if (step === 2) {
        // Turn 2: subsequent tool call WITHOUT prior thinking/text -> must push a NEW tail bubble
        // below the visible Turn 1 text bubble, and coalesce diff card for py/scene.py!
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [
              {
                callId: 'call_scene_v2',
                name: 'write_file',
                args: { path: 'py/scene.py', content: 'STAGE = "v2"\nREADY = True\n', overwrite: true }
              }
            ]
          })
        );
        return;
      }
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['长安场景脚本已更新至 v2。']
        })
      );
    });

    store.selectAgent(agent.agentId);
    await store.sendPrompt('Build and refine py/scene.py');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('长安场景脚本已更新至 v2。')
        ),
      'E2E-37 multi-turn chronological build complete'
    );

    const snap = store.getSnapshot();
    const agentMsgs = (snap.messagesByAgent[agent.agentId] ?? []).filter(
      (m) => m.role === 'user' || m.role === 'assistant'
    );
    expect(agentMsgs[0]?.role).toBe('user');
    expect(agentMsgs[0]?.text).toContain('Build and refine py/scene.py');

    const firstTextIdx = agentMsgs.findIndex((m) => m.text.includes('收到交接，开始构建长安场景脚本。'));
    const secondToolIdx = agentMsgs.findIndex((m) =>
      (m.toolSteps ?? []).some((t) => t.callId === 'call_scene_v2')
    );
    const finalTextIdx = agentMsgs.findIndex((m) => m.text.includes('长安场景脚本已更新至 v2。'));

    expect(firstTextIdx).toBeGreaterThan(0);
    // Turn 2 tool step MUST sit strictly AFTER Turn 1 visible text bubble (never hoisted into/above it!)
    expect(secondToolIdx).toBeGreaterThan(firstTextIdx);
    expect(finalTextIdx).toBeGreaterThanOrEqual(secondToolIdx);
    expect(
      (agentMsgs[firstTextIdx]?.toolSteps ?? []).some((t) => t.callId === 'call_scene_v2')
    ).toBe(false);

    // Repeated write_file edits to py/scene.py MUST coalesce into 1 diff card for this agent
    const sceneDiffs = snap.diffs.filter(
      (d) =>
        d.projectId === project.projectId &&
        d.agentId === agent.agentId &&
        d.filePath === 'py/scene.py'
    );
    expect(sceneDiffs).toHaveLength(1);
    expect(sceneDiffs[0]?.diffPreview ?? '').toContain('READY = True');
    expect(await readFile(path.join(workspaceDir, 'py', 'scene.py'), 'utf8')).toContain('READY = True');

    // Connecting a fresh WorkbenchStore hydrates canonical SQLite history with zero duplicate stream-* bubbles
    store.dispose();
    const store2 = await connectLiveStore(daemon);
    cleanups.push(() => store2.dispose());
    store2.selectAgent(agent.agentId);
    await waitForState(
      store2,
      (s) =>
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('长安场景脚本已更新至 v2。')
        ),
      'E2E-37 fresh store hydrated canonical chronological history'
    );
    const hydratedMsgs = (store2.getSnapshot().messagesByAgent[agent.agentId] ?? []).filter(
      (m) => m.role === 'user' || m.role === 'assistant'
    );
    expect(hydratedMsgs.some((m) => m.id.startsWith('stream-'))).toBe(false);
    const hFirstIdx = hydratedMsgs.findIndex((m) => m.text.includes('收到交接，开始构建长安场景脚本。'));
    const hFinalIdx = hydratedMsgs.findIndex((m) => m.text.includes('长安场景脚本已更新至 v2。'));
    expect(hFirstIdx).toBeGreaterThan(0);
    expect(hFinalIdx).toBeGreaterThan(hFirstIdx);
  });

  it('E2E-38: heals mid-tool-call orphan tool_calls in SQLite after abrupt app update restart and auto-resumes WORKING agent without HTTP 400 or fake user bubbles', async () => {
    const { dataDir, daemon: daemon1, upstream, store: store1 } = await setupLiveEnv();
    await enableDeepSeekFlash(store1, upstream);

    const workspaceDir = await makeTempDir('fugue-e2e38-restart-');
    const project = await store1.registerProject('ChanganRestart', workspaceDir);
    const agent = await store1.createAgent({
      projectId: project.projectId,
      displayName: 'UpdateSurvivor',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });

    // Phase 1: Start a run that emits assistant text + a long-running workspace python3 sleep tool call.
    upstream.setChatHandler((_req, _idx, res) => {
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['正在执行长耗时分析脚本...'],
          toolCalls: [
            {
              callId: 'call_interrupted_shell',
              name: 'run_shell',
              args: { command: 'python3 -c "import time; time.sleep(4)"' }
            }
          ]
        })
      );
    });

    store1.selectAgent(agent.agentId);
    await store1.sendPrompt('执行长安志长耗时分析任务');

    // Wait until assistant tool_call is persisted in SQLite and tool is actively running (no tool_result yet!)
    await waitForState(
      store1,
      (s) =>
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          (m.toolSteps ?? []).some(
            (t) => t.callId === 'call_interrupted_shell' && t.status === 'running'
          )
        ),
      'E2E-38 tool call actively running before abrupt update restart'
    );

    // Simulate abrupt in-app update quit mid-tool-call (SIGKILL daemon1 before tool_result can ever be written)
    const daemon1Exited = new Promise<void>((resolve) => {
      if (daemon1.child.exitCode !== null || daemon1.child.signalCode !== null) {
        resolve();
        return;
      }
      daemon1.child.once('exit', () => resolve());
    });
    daemon1.child.kill('SIGKILL');
    await daemon1Exited;
    store1.dispose();

    // Phase 2: Switch upstream to strict OpenAI/DeepSeek tool-call pairing enforcement!
    let sawStrictPairingError = false;
    let sawHealedToolResult = false;
    let resumeCalls = 0;

    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
        tool_call_id?: string;
        tool_calls?: Array<{ id?: string }>;
      }>;

      // Enforce exact OpenAI/DeepSeek invariant: every assistant tool_calls MUST be immediately followed by
      // role:'tool' messages matching every tool_call_id!
      for (let i = 0; i < msgs.length; i += 1) {
        const msg = msgs[i];
        if (msg?.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          const expectedIds = new Set(
            msg.tool_calls.map((tc) => tc.id).filter((id): id is string => typeof id === 'string')
          );
          const foundIds = new Set<string>();
          let j = i + 1;
          while (j < msgs.length && msgs[j]?.role === 'tool') {
            const toolMsg = msgs[j]!;
            if (typeof toolMsg.tool_call_id === 'string') {
              foundIds.add(toolMsg.tool_call_id);
              if (
                toolMsg.tool_call_id === 'call_interrupted_shell' &&
                String(toolMsg.content ?? '').includes('TOOL_INTERRUPTED_BY_APP_RESTART')
              ) {
                sawHealedToolResult = true;
              }
            }
            j += 1;
          }
          for (const id of expectedIds) {
            if (!foundIds.has(id)) {
              sawStrictPairingError = true;
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  error: {
                    message:
                      "An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.",
                    type: 'invalid_request_error'
                  }
                })
              );
              return;
            }
          }
        }
      }

      resumeCalls += 1;
      if (resumeCalls === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            text: ['重启自愈成功，已无缝续跑并完成长安分析任务！']
          })
        );
        return;
      }
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['收到继续指令，一切状态正常！']
        })
      );
    });

    // Spawn daemon2 on the EXACT same FUGUE_DATA_DIR -> startup heals SQLite & auto-resumes UpdateSurvivor!
    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());
    store2.selectAgent(agent.agentId);

    // Without sending ANY prompt, UpdateSurvivor MUST automatically resume and complete cleanly!
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('重启自愈成功，已无缝续跑并完成长安分析任务！')
        ),
      'E2E-38 UpdateSurvivor auto-resumed and completed after restart',
      15_000
    );

    expect(sawStrictPairingError).toBe(false);
    expect(sawHealedToolResult).toBe(true);
    expect(resumeCalls).toBe(1);

    // Verify ZERO fake visible user bubbles were injected by auto-resume!
    const msgsAfterResume = (store2.getSnapshot().messagesByAgent[agent.agentId] ?? []).filter(
      (m) => m.role === 'user' || m.role === 'assistant'
    );
    const userMsgs = msgsAfterResume.filter((m) => m.role === 'user');
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0]?.text).toContain('执行长安志长耗时分析任务');

    const preCrashIdx = msgsAfterResume.findIndex((m) => m.text.includes('正在执行长耗时分析脚本...'));
    const resumedIdx = msgsAfterResume.findIndex((m) =>
      m.text.includes('重启自愈成功，已无缝续跑并完成长安分析任务！')
    );
    expect(preCrashIdx).toBeGreaterThan(0);
    expect(resumedIdx).toBeGreaterThan(preCrashIdx);

    // Manual follow-up "继续" prompt also succeeds cleanly with zero HTTP 400!
    await store2.sendPrompt('继续');
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('收到继续指令，一切状态正常！')
        ),
      'E2E-38 manual follow-up after auto-resume succeeded'
    );
    expect(sawStrictPairingError).toBe(false);
  });

  it('E2E-39: exercises v0.6.0 Full Canopy end-to-end (Skills & Memory, fileAttachments, update_plan, session.searchMessages, session.compact, shadow-Git checkpoint file restore, and agent archive)', async () => {
    const { daemon, upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    const workspaceDir = await makeTempDir('fugue-e2e39-canopy-');
    await writeFile(path.join(workspaceDir, 'app.ts'), 'export const version = "v1";\n', 'utf8');

    const project = await store.registerProject('CanopyProject', workspaceDir);

    // 1. Skills & Memory Center (global + project)
    const upsertedSkill = await store.upsertSkill({
      scope: 'project',
      projectId: project.projectId,
      name: 'Canopy Style Rules',
      description: 'Keep Canopy flat and crisp.',
      content: '---\nname: Canopy Style Rules\ndescription: Keep Canopy flat and crisp.\n---\nAlways prefer flat UI hairlines.\n',
      enabled: true
    });
    expect(upsertedSkill?.name).toBe('Canopy Style Rules');

    const memRes = await store.updateMemory({
      scope: 'project',
      projectId: project.projectId,
      content: '- Never nest cards inside cards.\n'
    });
    expect(memRes?.ok).toBe(true);

    const loadedSkills = await store.loadSkills(project.projectId);
    expect(loadedSkills?.skills.some((s) => s.name === 'Canopy Style Rules' && s.enabled)).toBe(true);
    expect(loadedSkills?.projectMemory ?? '').toContain('Never nest cards inside cards');

    const agent = await store.createAgent({
      projectId: project.projectId,
      displayName: 'Canopy Builder',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });

    // 2. Prompt with ChatFileAttachment -> model calls update_plan + write_file (mutating app.ts)
    let sawSkillInSystem = false;
    let sawAttachedFile = false;
    let step = 0;

    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const serialized = JSON.stringify(msgs);
      if (serialized.includes('Canopy Style Rules') && serialized.includes('Never nest cards inside cards')) {
        sawSkillInSystem = true;
      }
      if (serialized.includes('canopy-spec.md') && serialized.includes('CANOPY_ATTACHED_CONTENT_99')) {
        sawAttachedFile = true;
      }
      step += 1;
      if (step === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [
              {
                callId: 'call_canopy_plan',
                name: 'update_plan',
                args: {
                  title: 'Canopy Release Plan',
                  awaitingApproval: true,
                  steps: [
                    { id: 's1', title: 'Update app.ts', status: 'in_progress' },
                    { id: 's2', title: 'Verify restore', status: 'pending' }
                  ]
                }
              },
              {
                callId: 'call_canopy_write',
                name: 'write_file',
                args: {
                  path: 'app.ts',
                  content: 'export const version = "v2-mutated";\n',
                  overwrite: true
                }
              }
            ]
          })
        );
        return;
      }
      if (step === 2) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            text: ['CANOPY_UNIQUE_SEARCH_TOKEN_777 updated app.ts and published execution plan.']
          })
        );
        return;
      }
      // Compaction summary or follow-up response
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: [
            JSON.stringify({
              slot1_verifiedFacts: ['app.ts updated to v2-mutated'],
              slot2_activeObjective: 'Keep canopy architecture clean',
              slot3_modifiedFilesLedger: ['app.ts'],
              slot4_ruledOutHypothesesAndFixes: [],
              slot5_nextPendingActions: ['Verify restore']
            })
          ]
        })
      );
    });

    store.selectAgent(agent.agentId);
    await store.sendPrompt('Execute canopy spec and update app.ts', {
      fileAttachments: [
        {
          id: 'file_canopy_spec',
          fileName: 'canopy-spec.md',
          mimeType: 'text/markdown',
          format: 'markdown',
          textContent: 'CANOPY_ATTACHED_CONTENT_99: keep hairlines minimal.',
          sizeBytes: 51
        }
      ]
    });

    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('CANOPY_UNIQUE_SEARCH_TOKEN_777')
        ),
      'E2E-39 Canopy plan + write turn complete'
    );

    expect(sawSkillInSystem).toBe(true);
    expect(sawAttachedFile).toBe(true);
    expect(await readFile(path.join(workspaceDir, 'app.ts'), 'utf8')).toContain('v2-mutated');

    // Verify plan.updated arrived in WorkbenchStore
    const activePlan = store.getSnapshot().activePlanByAgent[agent.agentId];
    expect(activePlan?.title).toBe('Canopy Release Plan');
    expect(activePlan?.awaitingApproval).toBe(true);
    expect(activePlan?.steps).toHaveLength(2);

    // 3. Full-text search across session_messages
    const hits = await store.searchSessionMessages({ query: 'CANOPY_UNIQUE_SEARCH_TOKEN_777' });
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]?.agentId).toBe(agent.agentId);
    expect(hits[0]?.snippet).toContain('CANOPY_UNIQUE_SEARCH_TOKEN_777');

    // 4. Explicit manual session.compact
    const compactRes = await store.compactSession(agent.agentId, 'keep canopy architecture');
    expect(compactRes?.ok).toBe(true);

    // 5. Shadow-Git checkpoint file restore on rewind (without touching any real .git)
    // Reconnect fresh store to verify persisted hasCheckpoint + activePlan hydration too!
    store.dispose();
    const store2 = await connectLiveStore(daemon);
    cleanups.push(() => store2.dispose());
    store2.selectAgent(agent.agentId);
    await waitForState(
      store2,
      (s) =>
        (s.messagesByAgent[agent.agentId] ?? []).some(
          (m) => m.role === 'user' && m.hasCheckpoint === true
        ),
      'E2E-39 fresh store hydrated persisted user message with hasCheckpoint=true'
    );
    expect(store2.getSnapshot().activePlanByAgent[agent.agentId]?.title).toBe('Canopy Release Plan');

    const checkpointUserMsg = (store2.getSnapshot().messagesByAgent[agent.agentId] ?? []).find(
      (m) => m.role === 'user' && m.hasCheckpoint === true
    );
    expect(checkpointUserMsg).toBeDefined();

    const rewindRes = await store2.rewindToMessage(agent.agentId, checkpointUserMsg!.id, '', {
      restoreFiles: true
    });
    expect(rewindRes?.filesRestored).toBe(true);
    expect(await readFile(path.join(workspaceDir, 'app.ts'), 'utf8')).toBe(
      'export const version = "v1";\n'
    );

    // 6. Agent archive persistence across reconnect
    await store2.archiveAgent(agent.agentId, true);
    expect(
      store2.getSnapshot().agents.find((a) => a.agentId === agent.agentId)?.archivedAt
    ).toBeTypeOf('number');

    store2.dispose();
    const store3 = await connectLiveStore(daemon);
    cleanups.push(() => store3.dispose());
    expect(
      store3.getSnapshot().agents.find((a) => a.agentId === agent.agentId)?.archivedAt
    ).toBeTypeOf('number');
  });

  it('E2E-40: enforces v0.6.1 Zero-Nag Risk-Based Smart-Auto, persists rememberForSession in SQLite across daemon restart, and auto-cancels pending approval on live steering', async () => {
    const { dataDir, daemon: daemon1, upstream, store: store1 } = await setupLiveEnv();
    await enableDeepSeekFlash(store1, upstream);

    const workspaceDir = await makeTempDir('fugue-e2e40-smart-auto-');
    await mkdir(path.join(workspaceDir, 'py', '__pycache__'), { recursive: true });
    await writeFile(path.join(workspaceDir, 'py', '__pycache__', 'stale.pyc'), 'cached', 'utf8');
    await writeFile(path.join(workspaceDir, 'run.sh'), '#!/bin/sh\necho smart-auto\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'README.md'), '# Smart Auto Repo\n', 'utf8');
    execFileSync('git', ['init'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Fugue Test'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@fugue.local'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['add', 'README.md'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: workspaceDir, stdio: 'ignore' });
    await writeFile(path.join(workspaceDir, 'untracked-a.tmp'), 'a\n', 'utf8');
    await writeFile(path.join(workspaceDir, 'untracked-b.tmp'), 'b\n', 'utf8');

    const project = await store1.registerProject('SmartAutoProject', workspaceDir);
    const agent = await store1.createAgent({
      projectId: project.projectId,
      displayName: 'Autonomous Dev',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });

    // Part A: Zero-Nag Smart-Auto executes tar, sleep+$(...), workspace rm -rf + chmod +x, and local git commit with 0 approvals!
    let watchZeroApproval = true;
    let sawUnexpectedApproval = false;
    const unsub1 = store1.subscribe(() => {
      if (watchZeroApproval && store1.getSnapshot().approvals.some((a) => a.status === 'pending')) {
        sawUnexpectedApproval = true;
      }
    });
    cleanups.push(unsub1);

    let autoStep = 0;
    let cleanStepA = 0;
    let cleanStepB = 0;
    let steerStep = 0;

    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const serialized = JSON.stringify(msgs);
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
      const lastUserText =
        typeof lastUser?.content === 'string'
          ? lastUser.content
          : JSON.stringify(lastUser?.content ?? '');

      if (lastUserText.includes('Run autonomous workspace workflow')) {
        autoStep += 1;
        if (autoStep === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_sa_tar_subshell',
                  name: 'run_shell',
                  args: {
                    command: `cd ${JSON.stringify(workspaceDir)} && tar czf - README.md | wc -c && sleep 0.05 && echo $(echo SMART_AUTO_SUBSHELL_OK)`
                  }
                }
              ]
            })
          );
          return;
        }
        if (autoStep === 2) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_sa_rm_chmod_commit',
                  name: 'run_shell',
                  args: {
                    command: `cd ${JSON.stringify(workspaceDir)} && rm -rf py/__pycache__ && chmod +x run.sh && git add run.sh && git commit -m "feat: add executable run.sh"`
                  }
                }
              ]
            })
          );
          return;
        }
        expect(serialized).toContain('SMART_AUTO_SUBSHELL_OK');
        writeSseChunks(res, makeChatSsePayload({ text: ['ZERO_NAG_SMART_AUTO_OK'] }));
        return;
      }

      if (lastUserText.includes('Clean untracked-a')) {
        cleanStepA += 1;
        if (cleanStepA === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_persist_clean_a',
                  name: 'run_shell',
                  args: { command: 'git clean -f untracked-a.tmp' }
                }
              ]
            })
          );
          return;
        }
        writeSseChunks(res, makeChatSsePayload({ text: ['CLEAN_A_DONE'] }));
        return;
      }

      if (lastUserText.includes('Clean untracked-b after restart')) {
        cleanStepB += 1;
        if (cleanStepB === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_persist_clean_b',
                  name: 'run_shell',
                  args: { command: 'git clean -f untracked-b.tmp' }
                }
              ]
            })
          );
          return;
        }
        writeSseChunks(res, makeChatSsePayload({ text: ['CLEAN_B_PERSISTED_RULE_OK'] }));
        return;
      }

      if (lastUserText.includes('Run destructive reset')) {
        steerStep += 1;
        if (steerStep === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_superseded_reset',
                  name: 'run_shell',
                  args: { command: 'git reset --hard HEAD' }
                }
              ]
            })
          );
          return;
        }
        expect(serialized).toContain('不要 reset，改用安全方案继续');
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['已收到改向指令，安全方案完成！'] })
        );
        return;
      }

      if (lastUserText.includes('不要 reset，改用安全方案继续')) {
        writeSseChunks(
          res,
          makeChatSsePayload({ text: ['已收到改向指令，安全方案完成！'] })
        );
        return;
      }

      writeSseChunks(res, makeChatSsePayload({ text: ['ok'] }));
    });

    store1.selectAgent(agent.agentId);
    await store1.sendPrompt('Run autonomous workspace workflow');
    await waitForState(
      store1,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('ZERO_NAG_SMART_AUTO_OK')
        ),
      'E2E-40 Zero-Nag Smart-Auto workflow complete'
    );
    expect(sawUnexpectedApproval).toBe(false);
    expect(existsSync(path.join(workspaceDir, 'py', '__pycache__'))).toBe(false);
    expect(((await stat(path.join(workspaceDir, 'run.sh'))).mode & 0o111) !== 0).toBe(true);

    // Part B: Redline `git clean` prompts -> rememberForSession=true -> survives FULL daemon restart!
    watchZeroApproval = false;
    await store1.sendPrompt('Clean untracked-a');
    await waitForState(
      store1,
      (s) =>
        s.approvals.some(
          (a) =>
            a.agentId === agent.agentId &&
            a.callId === 'call_persist_clean_a' &&
            a.status === 'pending'
        ),
      'E2E-40 git clean prompts before rememberForSession'
    );
    await store1.resolveToolApproval('call_persist_clean_a', true, undefined, true);
    await waitForState(
      store1,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) => m.text.includes('CLEAN_A_DONE')),
      'E2E-40 git clean A completed'
    );
    expect(existsSync(path.join(workspaceDir, 'untracked-a.tmp'))).toBe(false);

    // Restart daemon completely on the EXACT same dataDir
    store1.dispose();
    await daemon1.stopGracefully();

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });
    const store2 = await connectLiveStore(daemon2);
    cleanups.push(() => store2.dispose());
    store2.selectAgent(agent.agentId);

    let sawPostRestartCleanPrompt = false;
    let watchingPostRestartClean = true;
    const unsub2 = store2.subscribe(() => {
      if (
        watchingPostRestartClean &&
        store2.getSnapshot().approvals.some((a) => a.callId === 'call_persist_clean_b')
      ) {
        sawPostRestartCleanPrompt = true;
      }
    });
    cleanups.push(unsub2);

    await store2.sendPrompt('Clean untracked-b after restart');
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('CLEAN_B_PERSISTED_RULE_OK')
        ),
      'E2E-40 git clean B ran with 0 approvals after full daemon restart'
    );
    expect(sawPostRestartCleanPrompt).toBe(false);
    expect(existsSync(path.join(workspaceDir, 'untracked-b.tmp'))).toBe(false);

    // Part C: Live Steering while AWAITING_APPROVAL auto-cancels pending approval & pivots cleanly!
    watchingPostRestartClean = false;
    await store2.sendPrompt('Run destructive reset');
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'AWAITING_APPROVAL' &&
        s.approvals.some(
          (a) =>
            a.agentId === agent.agentId &&
            a.callId === 'call_superseded_reset' &&
            a.status === 'pending'
        ),
      'E2E-40 agent paused in AWAITING_APPROVAL on git reset --hard'
    );

    // User types steering prompt directly WITHOUT clicking Approve/Decline!
    await store2.sendPrompt('不要 reset，改用安全方案继续');
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === agent.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agent.agentId] &&
        !s.approvals.some((a) => a.callId === 'call_superseded_reset' && a.status === 'pending') &&
        (s.messagesByAgent[agent.agentId] ?? []).some((m) =>
          m.text.includes('已收到改向指令，安全方案完成！')
        ),
      'E2E-40 live steering auto-cancelled pending approval and pivoted cleanly'
    );
    expect(
      store2.getSnapshot().approvals.some((a) => a.agentId === agent.agentId && a.status === 'pending')
    ).toBe(false);
  });

  it('E2E-41: prevents cold-start cross-project SSE replay from re-opening historical __general__ ui.open_url (YouTube) while still delivering fresh post-boot live events', async () => {
    const dataDir = await makeTempDir('fugue-live-e2e41-');
    const upstream = await startMockUpstreamServer();
    cleanups.push(() => upstream.close());

    const daemon1 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon1.stopGracefully();
    });

    const openedSession1: string[] = [];
    const store1 = await connectLiveStore(daemon1, {
      onOpenExternalUrl: (url) => {
        openedSession1.push(url);
      }
    });
    cleanups.push(() => store1.dispose());
    await enableDeepSeekFlash(store1, upstream);

    // 1. Standalone __general__ chat emits external_browser ui.open_url("https://www.youtube.com/")
    await store1.createStandaloneChat({ modelId: 'deepseek-flash' });
    const standaloneAgentId = store1.getSnapshot().activeAgentId;
    expect(standaloneAgentId).toBeTruthy();

    // 2. Also register a real workspace project so cold start restores/hydrates ProjA (leaving __general__ inactive!)
    const workspaceDir = await makeTempDir('fugue-e2e41-proja-');
    const projA = await store1.registerProject('ProjA', workspaceDir);
    const agentA = await store1.createAgent({
      projectId: projA.projectId,
      displayName: 'Builder A',
      engineType: 'native',
      modelId: 'deepseek-flash',
      permissionMode: 'auto'
    });

    let ytTurn = 0;
    let freshTurn = 0;
    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
      const lastUserText =
        typeof lastUser?.content === 'string'
          ? lastUser.content
          : JSON.stringify(lastUser?.content ?? '');

      if (lastUserText.includes('打开 YouTube')) {
        ytTurn += 1;
        if (ytTurn === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_open_yt_historical',
                  name: 'open_url',
                  args: {
                    url: 'https://www.youtube.com/',
                    target: 'external_browser',
                    title: 'YouTube'
                  }
                }
              ]
            })
          );
          return;
        }
        writeSseChunks(res, makeChatSsePayload({ text: ['已在外部浏览器打开 YouTube。'] }));
        return;
      }

      if (lastUserText.includes('Work in ProjA')) {
        writeSseChunks(res, makeChatSsePayload({ text: ['ProjA work complete.'] }));
        return;
      }

      if (lastUserText.includes('打开重启后的新链接')) {
        freshTurn += 1;
        if (freshTurn === 1) {
          writeSseChunks(
            res,
            makeChatSsePayload({
              toolCalls: [
                {
                  callId: 'call_open_fresh_post_boot',
                  name: 'open_url',
                  args: {
                    url: 'https://example.com/fresh-after-boot',
                    target: 'external_browser',
                    title: 'Fresh Post Boot'
                  }
                }
              ]
            })
          );
          return;
        }
        writeSseChunks(res, makeChatSsePayload({ text: ['已打开重启后的新链接。'] }));
        return;
      }

      writeSseChunks(res, makeChatSsePayload({ text: ['ok'] }));
    });

    store1.selectAgent(standaloneAgentId);
    await store1.sendPrompt('打开 YouTube');
    await waitForState(
      store1,
      (s) =>
        s.agents.find((a) => a.agentId === standaloneAgentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[standaloneAgentId] &&
        (s.messagesByAgent[standaloneAgentId] ?? []).some((m) =>
          m.text.includes('已在外部浏览器打开 YouTube。')
        ),
      'E2E-41 historical YouTube open_url completed'
    );
    expect(openedSession1).toEqual(['https://www.youtube.com/']);

    store1.selectAgent(agentA.agentId);
    await store1.sendPrompt('Work in ProjA');
    await waitForState(
      store1,
      (s) =>
        s.agents.find((a) => a.agentId === agentA.agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentA.agentId] &&
        (s.messagesByAgent[agentA.agentId] ?? []).some((m) =>
          m.text.includes('ProjA work complete.')
        ),
      'E2E-41 ProjA turn complete'
    );

    // 3. Full daemon restart + fresh WorkbenchStore (ProjA active, __general__ unmentioned in cursors!)
    store1.dispose();
    await daemon1.stopGracefully();

    const daemon2 = await spawnRealDaemon(dataDir);
    cleanups.push(async () => {
      await daemon2.stopGracefully();
    });

    const openedOnColdStart: string[] = [];
    const store2 = await connectLiveStore(daemon2, {
      onOpenExternalUrl: (url) => {
        openedOnColdStart.push(url);
      }
    });
    cleanups.push(() => store2.dispose());

    // Wait generously after SSE connects — historical YouTube MUST NEVER re-open and MUST NOT fake-unread!
    await new Promise((r) => setTimeout(r, 350));
    expect(openedOnColdStart).toEqual([]);
    expect(store2.getSnapshot().unreadAgentIds).not.toContain(standaloneAgentId);

    // 4. Fresh live ui.open_url emitted AFTER boot on __general__ STILL fires cleanly!
    store2.selectAgent(standaloneAgentId);
    await store2.sendPrompt('打开重启后的新链接');
    await waitForState(
      store2,
      (s) =>
        s.agents.find((a) => a.agentId === standaloneAgentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[standaloneAgentId] &&
        (s.messagesByAgent[standaloneAgentId] ?? []).some((m) =>
          m.text.includes('已打开重启后的新链接。')
        ),
      'E2E-41 fresh post-boot open_url completed'
    );
    expect(openedOnColdStart).toEqual(['https://example.com/fresh-after-boot']);
  });

  it('E2E-42: resolves a live pending ask_user_choice directly via main composer sendPrompt inside the same active run without deadlock', async () => {
    const { upstream, store } = await setupLiveEnv();
    await enableDeepSeekFlash(store, upstream);

    await store.createStandaloneChat({ modelId: 'deepseek-flash' });
    const agentId = store.getSnapshot().activeAgentId;
    expect(agentId).toBeTruthy();

    let sawCustomTextInToolResult = false;
    let step = 0;
    upstream.setChatHandler((req, _idx, res) => {
      const msgs = (Array.isArray(req.body?.messages) ? req.body.messages : []) as Array<{
        role?: string;
        content?: unknown;
      }>;
      const serialized = JSON.stringify(msgs);
      step += 1;
      if (step === 1) {
        writeSseChunks(
          res,
          makeChatSsePayload({
            toolCalls: [
              {
                callId: 'call_choice_lighting',
                name: 'ask_user_choice',
                args: {
                  question: '请选择长安夜景风格方案',
                  options: [
                    { id: 'opt1', label: '方案一：盛唐灯会' },
                    { id: 'opt2', label: '方案二：素月清辉' },
                    { id: 'opt3', label: '方案三：写实古风' },
                    { id: 'opt4', label: '方案四：水墨长卷' }
                  ],
                  allowMultiple: false,
                  allowCustomInput: true
                }
              }
            ]
          })
        );
        return;
      }
      if (serialized.includes('选第3个，另外加一下黄昏光影')) {
        sawCustomTextInToolResult = true;
      }
      writeSseChunks(
        res,
        makeChatSsePayload({
          text: ['已按方案三并加入黄昏光影继续渲染！']
        })
      );
    });

    await store.sendPrompt('帮我渲染长安全景');
    await waitForState(
      store,
      (s) =>
        (s.pendingChoicesByAgent[agentId]?.length ?? 0) === 1 &&
        s.pendingChoicesByAgent[agentId]?.[0]?.callId === 'call_choice_lighting',
      'E2E-42 pending ask_user_choice received live'
    );

    // User types directly into the unlocked main composer WITHOUT clicking Confirm on ChoiceCard!
    await store.sendPrompt('选第3个，另外加一下黄昏光影');
    await waitForState(
      store,
      (s) =>
        s.agents.find((a) => a.agentId === agentId)?.lifecycleState === 'WAITING' &&
        !s.agentActivityById[agentId] &&
        (s.pendingChoicesByAgent[agentId]?.length ?? 0) === 0 &&
        (s.messagesByAgent[agentId] ?? []).some((m) =>
          m.text.includes('已按方案三并加入黄昏光影继续渲染！')
        ),
      'E2E-42 choice resolved via main composer sendPrompt and active run completed'
    );

    expect(sawCustomTextInToolResult).toBe(true);
    expect(step).toBe(2);
    expect(store.getSnapshot().pendingChoicesByAgent[agentId]).toBeUndefined();
  });
  }
);
