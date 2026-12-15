import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GENERAL_PROJECT_ID,
  WorkbenchStore,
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
  baseUrl: string;
  requests: CapturedUpstreamRequest[];
  chatRequests: CapturedUpstreamRequest[];
  setChatHandler(handler: UpstreamChatHandler): void;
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

async function startMockUpstreamServer(): Promise<MockUpstreamServer> {
  const requests: CapturedUpstreamRequest[] = [];
  const chatRequests: CapturedUpstreamRequest[] = [];
  let chatCallIndex = 0;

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

      if (captured.method === 'GET' && captured.url.endsWith('/models')) {
        await modelsHandler(captured, res);
        return;
      }
      if (captured.method === 'POST' && captured.url.endsWith('/chat/completions')) {
        chatRequests.push(captured);
        const idx = chatCallIndex++;
        await chatHandler(captured, idx, res);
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
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    chatRequests,
    setChatHandler(handler) {
      chatHandler = handler;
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
  }
);
