import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

const execFileAsync = promisify(execFile);
import type { BridgeDispatchParams } from '@fugue/bridges';
import {
  createEventEnvelope,
  type EventEnvelope,
  type InferenceRequest,
  type JsonRpcResponse,
  type ModelProviderAdapter,
  type ProviderStreamChunk
} from '@fugue/protocol';
import { ModelRegistry } from '@fugue/providers';
import {
  AgentSessionHost,
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalProviderVault,
  LocalWorkspaceOrchestrator,
  startLocalDaemonFromEnv,
  type AgentSessionHostOptions,
  type BridgedAgentEngineType,
  type SessionBridge,
  type StoredBridgeConfig
} from './index.js';

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ca-stage4-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const quota = '[BRIDGE_FALLBACK:quota_exhausted]';
const totalUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
const savedKey = 'sk-demo-1234-5678-9012';
const baseUrl = 'https://provider.example/v1';

function codex(options: {
  error?: string;
  text?: string;
  throws?: boolean;
  aborted?: boolean;
  exhausted?: boolean;
  available?: boolean;
} = {}) {
  let exhausted = options.exhausted ?? false;
  const dispatch = vi.fn();
  const reset = vi.fn(() => { exhausted = false; });
  const bridge: SessionBridge = {
    engineType: 'bridge:codex',
    isAvailable: async () => options.available ?? true,
    isQuotaExhausted: () => exhausted,
    resetQuotaStatus: reset,
    getConfiguredModel: () => 'gpt-6.3-astra',
    getConfiguredReasoningEffort: () => 'default',
    getResolvedBinaryPath: () => 'codex',
    async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
      dispatch(params.prompt);
      let seq = params.initialSeq ?? 0;
      const event = (payload: EventEnvelope['payload']) => createEventEnvelope({
        projectId: params.projectId, agentId: params.agentId, runId: params.runId,
        groupId: params.groupId, seq: ++seq, payload
      });
      yield event({ type: 'run.started', workspaceRoot: params.workspaceRoot, modelId: 'codex' });
      if (options.text) {
        yield event({ type: 'message.delta', channel: 'text', turn: 1, delta: options.text });
      }
      if (options.throws) throw new Error(options.error);
      yield event({
        type: 'run.finished',
        status: options.aborted ? 'aborted' : 'failed',
        error: options.error ?? quota,
        totalUsage
      });
    }
  };
  return { bridge, dispatch, reset };
}

async function setup(
  bridge?: SessionBridge,
  overrides: Partial<AgentSessionHostOptions> = {}
) {
  const workspace = await tempDir();
  const orchestrator = new LocalWorkspaceOrchestrator();
  cleanup.push(() => orchestrator.close());
  const { projectId } = await orchestrator.registerProject('Dogfood', workspace);
  const { agentId } = await orchestrator.createAgent({
    projectId, engineType: 'bridge:codex', displayName: 'Codex', modelId: 'codex-default'
  });
  const requests: InferenceRequest[] = [];
  const trace: EventEnvelope[] = [];
  const provider: ModelProviderAdapter = {
    family: 'openai-compat',
    async *streamInference(request): AsyncIterable<ProviderStreamChunk> {
      requests.push(request);
      yield { type: 'text_delta', delta: 'Native reply' };
      yield { type: 'done', stopReason: 'end_turn' };
    }
  };
  const host = new AgentSessionHost({
    orchestrator,
    modelRegistry: new ModelRegistry(),
    fallbackModelId: 'gpt-4.1',
    bridges: { 'bridge:codex': bridge },
    provider,
    trace: { async appendEvent(event) { trace.push(event); } },
    ...overrides
  });
  cleanup.push(() => host.close());
  const run = (runId: string) => host.runAgent({ projectId, agentId, prompt: 'Continue', runId });
  return { host, run, requests, trace, orchestrator, projectId, agentId };
}

describe('Stage 4 bridge recovery', () => {
  it('recovers once, bypasses the bridge during cooldown, then retries on reset and expiry', async () => {
    let now = 100;
    const { bridge, dispatch, reset } = codex();
    const { host, run, requests, trace, orchestrator, projectId } = await setup(bridge, {
      now: () => now, bridgeCooldownMs: 500
    });

    const first = await run('first');
    expect(first.runId).toBe('first');
    expect(first.events[1]).toMatchObject({
      runId: 'first',
      payload: {
        type: 'bridge.fallback', reason: 'quota_exhausted', detail: quota,
        fromEngine: 'bridge:codex', toModelId: 'gpt-4.1'
      }
    });
    expect(first.events.filter((event) => event.payload.type === 'run.finished')).toMatchObject([
      { runId: 'first_fallback', payload: { status: 'completed' } }
    ]);
    expect(first.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(first.messages[0]?.blocks).toEqual([{ type: 'text', text: 'Continue' }]);
    expect(first.messages[1]?.blocks).toContainEqual({ type: 'text', text: 'Native reply' });
    expect(trace).toContainEqual(first.events[1]);
    expect(await host.listBridgeStatuses()).toMatchObject([
      { engineType: 'bridge:codex', enabled: true, available: true, quotaExhausted: true },
      { engineType: 'bridge:opencode', enabled: false, available: false }
    ]);

    now += 499;
    const second = await run('second');
    expect(second.events[0]?.payload).toMatchObject({ type: 'bridge.fallback', reason: 'quota_exhausted' });
    expect(second.events.every((event) => event.runId === 'second')).toBe(true);
    expect(second.messages.filter((message) => message.role === 'user')).toHaveLength(2);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);

    host.resetBridgeFallback('bridge:codex');
    expect(reset).toHaveBeenCalledOnce();
    expect(await host.listBridgeStatuses()).toMatchObject([
      { engineType: 'bridge:codex', enabled: true, quotaExhausted: false },
      { engineType: 'bridge:opencode', enabled: false, available: false }
    ]);
    await run('third');
    expect(dispatch).toHaveBeenCalledTimes(2);
    now += 500;
    await run('fourth');
    expect(dispatch).toHaveBeenCalledTimes(3);
    const log = orchestrator.listEventsSince(projectId, 0);
    expect(log.map((event) => event.seq)).toEqual(log.map((_, index) => index + 1));
    expect(trace.map((event) => event.seq)).toEqual(log.map((event) => event.seq));
  });

  it('uses the original run ID when missing, offline, or already exhausted', async () => {
    const offline = codex({ available: false });
    const exhausted = codex({ exhausted: true });
    for (const bridge of [undefined, offline.bridge, exhausted.bridge]) {
      const { run } = await setup(bridge);
      const result = await run('preflight');
      expect(result.events[0]?.payload).toMatchObject({
        type: 'bridge.fallback',
        reason: bridge === exhausted.bridge ? 'quota_exhausted' : 'unavailable'
      });
      expect(result.events.at(-1)).toMatchObject({
        runId: 'preflight', payload: { type: 'run.finished', status: 'completed' }
      });
    }
    expect(offline.dispatch).not.toHaveBeenCalled();
    expect(exhausted.dispatch).not.toHaveBeenCalled();
  });

  it('recovers from thrown rate limits before substantive output without applying a quota cooldown', async () => {
    const { bridge, dispatch } = codex({ text: '  ', throws: true, error: 'HTTP 429' });
    const { run } = await setup(bridge);
    const result = await run('limited');
    expect(result.events.map((env) => env.payload)).toContainEqual(
      expect.objectContaining({ type: 'bridge.fallback', reason: 'rate_limited' })
    );
    expect(result.messages).toHaveLength(2);
    await run('again');
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('keeps partial output, ordinary failures, and aborted runs on the original bridge', async () => {
    for (const options of [{ text: 'Partial' }, { error: 'Invalid input' }, { aborted: true }]) {
      const { run, requests } = await setup(codex(options).bridge);
      const result = await run('original');
      expect(requests).toHaveLength(0);
      expect(result.events.at(-1)?.payload).toMatchObject({
        type: 'run.finished', status: options.aborted ? 'aborted' : 'failed'
      });
      if (options.text) expect(result.messages.at(-1)?.role).toBe('assistant');
    }
  });

  it('retains the failure when disabled or unable to resolve a native profile or provider', async () => {
    for (const overrides of [
      { enableBridgeFallbackToNative: false },
      { fallbackModelId: 'missing' },
      { provider: () => { throw new Error('No credential'); } }
    ]) {
      const { run } = await setup(codex().bridge, overrides);
      const result = await run('original');
      expect(result.events.map((env) => env.payload.type)).toEqual([
        'run.started',
        'message.user',
        'run.finished'
      ]);
      expect(result.events.at(-1)?.payload).toMatchObject({ status: 'failed', error: quota });
    }
  });

  it('honors session.abort during the availability probe', async () => {
    const { bridge, dispatch } = codex();
    let release!: (available: boolean) => void;
    const probe = new Promise<boolean>((resolve) => { release = resolve; });
    let entered!: () => void;
    const probing = new Promise<void>((resolve) => { entered = resolve; });
    bridge.isAvailable = () => { entered(); return probe; };
    const { host, run, agentId, projectId, requests } = await setup(bridge);
    const result = run('cancel');
    await probing;
    expect(await host.abortAgent({ projectId, agentId, runId: 'cancel' })).toEqual({ ok: true, aborted: true });
    expect((await result).events.map((env) => env.payload)).toMatchObject([
      { type: 'run.finished', status: 'aborted' }
    ]);
    release(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });
});

describe('LocalProviderVault', () => {
  it('atomically replaces private credentials and restores env or none after clear', async () => {
    const dataDir = await tempDir();
    const env = { OPENAI_API_KEY: 'demo-env-key-1111', GOOGLE_API_KEY: 'tiny' };
    const vault = new LocalProviderVault({ dataDir, env });
    const file = join(dataDir, 'provider-credentials.json');
    expect(vault.listStatuses()).toMatchObject([
      { provider: 'openai-compat', configured: true, source: 'env' },
      { provider: 'anthropic', configured: false, source: 'none' },
      { provider: 'gemini', configured: true, source: 'env', maskedHint: '***' }
    ]);
    expect(await vault.resolveAuth('gemini')?.auth.resolveHeaders()).toEqual({ 'x-goog-api-key': 'tiny' });
    const status = await vault.setCredential({ provider: 'openai-compat', apiKey: savedKey, baseUrl });
    expect(status).toEqual({
      provider: 'openai-compat', configured: true, source: 'vault', maskedHint: 'sk-***9012', baseUrl
    });
    const first = await stat(file);
    expect(first.mode & 0o777).toBe(0o600);

    const anthropicKey = 'demo-anth-key-4321';
    const geminiKey = 'gem-demo-key-9999';
    await Promise.all([
      vault.setCredential({ provider: 'anthropic', apiKey: anthropicKey }),
      vault.setCredential({ provider: 'gemini', apiKey: geminiKey })
    ]);
    expect(await readdir(dataDir)).toEqual(['provider-credentials.json']);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, 'utf8')).not.toContain(env.OPENAI_API_KEY);
    const loaded = new LocalProviderVault({ dataDir, env });
    expect(loaded.resolveAuth('openai-compat')?.baseUrl).toBe(baseUrl);
    expect(await loaded.resolveAuth('openai-compat')?.auth.resolveHeaders()).toEqual({
      Authorization: `Bearer ${savedKey}`
    });
    expect(await loaded.resolveAuth('anthropic')?.auth.resolveHeaders()).toEqual({ 'x-api-key': anthropicKey });
    expect(await loaded.resolveAuth('gemini')?.auth.resolveHeaders()).toEqual({ 'x-goog-api-key': geminiKey });
    const statuses = JSON.stringify(loaded.listStatuses());
    for (const key of [savedKey, anthropicKey, geminiKey, env.OPENAI_API_KEY]) {
      expect(statuses).not.toContain(key);
    }

    expect(await loaded.clearCredential('openai-compat')).toEqual({ ok: true, provider: 'openai-compat' });
    await loaded.clearCredential('anthropic');
    const cleared = new LocalProviderVault({ dataDir, env });
    expect(await cleared.resolveAuth('openai-compat')?.auth.resolveHeaders()).toEqual({
      Authorization: `Bearer ${env.OPENAI_API_KEY}`
    });
    expect(cleared.resolveAuth('openai-compat')?.baseUrl).toBeUndefined();
    expect(cleared.resolveAuth('anthropic')).toBeUndefined();
    expect(await readFile(file, 'utf8')).not.toContain(savedKey);
  });

  it('uses dialect-specific environment keys before generic OpenAI credentials', async () => {
    const dataDir = await tempDir();
    const registry = new ModelRegistry();
    const env = {
      OPENAI_API_KEY: 'demo-openai', DEEPSEEK_API_KEY: 'demo-deepseek',
      DASHSCOPE_API_KEY: 'demo-qwen', ZHIPU_API_KEY: 'demo-glm', MINIMAX_API_KEY: 'demo-minimax'
    };
    const vault = new LocalProviderVault({ dataDir, env });
    for (const [id, key] of Object.entries({
      'gpt-4.1': env.OPENAI_API_KEY, 'deepseek-chat': env.DEEPSEEK_API_KEY,
      'qwen-max': env.DASHSCOPE_API_KEY, 'glm-4.5': env.ZHIPU_API_KEY, 'MiniMax-M1': env.MINIMAX_API_KEY
    })) {
      const model = registry.get(id);
      if (!model) throw new Error('Missing test profile');
      expect(await vault.resolveAuthForModel(model)?.auth.resolveHeaders()).toEqual({
        Authorization: `Bearer ${key}`
      });
    }
    const generic = new LocalProviderVault({ dataDir, env: { FUGUE_API_KEY: 'demo-generic' } });
    expect(generic.resolveAuth('openai-compat')?.source).toBe('env');
    expect(generic.resolveAuth('anthropic')).toBeUndefined();
  });

  it('keeps the previous state on write failure, cleans up, and rejects corrupt files safely', async () => {
    const dataDir = await tempDir();
    const filePath = join(dataDir, 'custom.json');
    const vault = new LocalProviderVault({ dataDir, filePath, env: {} });
    await mkdir(filePath);
    await expect(vault.setCredential({ provider: 'gemini', apiKey: savedKey })).rejects.toThrow();
    expect(vault.resolveAuth('gemini')).toBeUndefined();
    expect(await readdir(dataDir)).toEqual(['custom.json']);
    await rm(filePath, { recursive: true });
    await vault.setCredential({ provider: 'gemini', apiKey: savedKey });
    expect(vault.resolveAuth('gemini')?.source).toBe('vault');
    await writeFile(filePath, savedKey);
    const recovered = new LocalProviderVault({ dataDir, filePath, env: {} });
    expect(recovered.resolveAuth('gemini')).toBeUndefined();
    const filesAfterRecover = await readdir(dataDir);
    const backupName = filesAfterRecover.find((name) => name.includes('.corrupt.') && name.endsWith('.bak'));
    expect(backupName).toBeDefined();
    if (backupName) {
      expect((await stat(join(dataDir, backupName))).mode & 0o777).toBe(0o600);
    }
  });
});

describe('Stage 4 desktop RPCs', () => {
  it('serves masked status, probes bridges independently and applies credential changes to live turns', async () => {
    const dataDir = await tempDir();
    const workspace = await tempDir();
    const { bridge } = codex({ exhausted: true });
    const daemon = await startLocalDaemonFromEnv({ FUGUE_DATA_DIR: dataDir }, {
      emitBeaconToStdout: false,
      bridges: {
        'bridge:codex': bridge,
        'bridge:opencode': {
          engineType: 'bridge:opencode',
          getBaseUrl: () => 'https://opencode.example',
          async isAvailable() { throw new Error('Probe failed'); },
          dispatchPrompt: bridge.dispatchPrompt
        }
      }
    });
    cleanup.push(() => daemon.shutdown());

    const rpcFetch = globalThis.fetch;
    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
      const response = await rpcFetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      expect(response.status).toBe(200);
      const raw = await response.text();
      expect(raw).not.toContain(savedKey);
      expect(raw).not.toContain('demo-rotated-8888');
      return JSON.parse(raw) as JsonRpcResponse;
    };

    expect(await rpc('project.register', { name: 'Unsafe', workspaceRoot: dataDir })).toHaveProperty('error');
    expect(await rpc('bridge.listStatus')).toMatchObject({
      result: {
        bridges: [
          {
            engineType: 'bridge:codex', enabled: true, available: true, binaryOrEndpoint: 'codex',
            model: 'gpt-6.3-astra', reasoningEffort: 'default', quotaExhausted: true
          },
          {
            engineType: 'bridge:opencode', enabled: true, available: false, binaryOrEndpoint: 'https://opencode.example',
            quotaExhausted: false, detail: expect.any(String)
          }
        ]
      }
    });

    const provider = 'openai-compat';
    for (const invalid of [
      { provider: 'invalid', apiKey: savedKey },
      { provider, apiKey: '   ' },
      { provider, apiKey: savedKey, baseUrl: 42 },
      { provider, apiKey: savedKey, baseUrl: 'file:///invalid' },
      { provider, apiKey: savedKey, baseUrl: `https://provider.example/?key=${savedKey}` }
    ]) {
      expect(await rpc('provider.setCredential', invalid)).toHaveProperty('error');
    }
    expect(await rpc('provider.clearCredential', { provider: 'invalid' })).toHaveProperty('error');
    expect(daemon.providerVault.resolveAuth(provider)).toBeUndefined();

    const { projectId } = await daemon.orchestrator.registerProject('Live credentials', workspace);
    const { agentId } = await daemon.orchestrator.createAgent({
      projectId, modelId: 'gpt-4.1', displayName: 'Native'
    });
    const inference = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    );
    for (const apiKey of [savedKey, 'demo-rotated-8888']) {
      const status = {
        provider, configured: true, source: 'vault', baseUrl,
        maskedHint: apiKey === savedKey ? 'sk-***9012' : '***8888'
      };
      expect(await rpc('provider.setCredential', { provider, apiKey, baseUrl })).toMatchObject({ result: status });
      expect(await rpc('provider.listCredentials')).toMatchObject({
        result: { credentials: [status, { source: 'none' }, { source: 'none' }] }
      });
      const result = await daemon.sessionHost.runAgent({ projectId, agentId, prompt: 'Hello' });
      expect(result.events.at(-1)?.payload).toMatchObject({ type: 'run.finished', status: 'completed' });
      expect(inference).toHaveBeenLastCalledWith(`${baseUrl}/chat/completions`, expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${apiKey}` })
      }));
      expect(JSON.stringify(result.events)).not.toContain(apiKey);
    }

    expect(await rpc('provider.clearCredential', { provider })).toMatchObject({ result: { ok: true, provider } });
    expect(await rpc('provider.listCredentials')).toMatchObject({
      result: { credentials: [{ provider, configured: false, source: 'none' }, { source: 'none' }, { source: 'none' }] }
    });
    await expect(daemon.sessionHost.runAgent({ projectId, agentId, prompt: 'Again' })).rejects.toThrow('No API key');
    expect(inference).toHaveBeenCalledTimes(2);
  });

  it('supports runtime agent.updateConfig, session.send reasoningEffort passthrough, and FK-safe agent.delete', async () => {
    const dataDir = await tempDir();
    const workspace = await tempDir();
    const receivedDispatches: Array<
      BridgeDispatchParams & { model?: string; reasoningEffort?: string }
    > = [];

    const codexBridge: SessionBridge = {
      engineType: 'bridge:codex',
      isAvailable: async () => true,
      isQuotaExhausted: () => false,
      getConfiguredModel: () => 'gpt-6.3-astra',
      getConfiguredReasoningEffort: () => 'default',
      getResolvedBinaryPath: () => 'codex',
      async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
        receivedDispatches.push(
          params as BridgeDispatchParams & { model?: string; reasoningEffort?: string }
        );
        let seq = params.initialSeq ?? 0;
        const next = (payload: EventEnvelope['payload']) =>
          createEventEnvelope({
            projectId: params.projectId,
            agentId: params.agentId,
            groupId: params.groupId,
            runId: params.runId,
            seq: ++seq,
            payload
          });
        yield next({
          type: 'run.started',
          modelId: 'gpt-6.3-astra',
          workspaceRoot: params.workspaceRoot
        });
        yield next({
          type: 'message.delta',
          turn: 1,
          channel: 'text',
          delta: 'Codex handled updated config'
        });
        yield next({ type: 'run.finished', status: 'completed', totalUsage });
      }
    };

    const daemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir },
      {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0,
        bridges: { 'bridge:codex': codexBridge }
      }
    );
    cleanup.push(() => daemon.shutdown());

    const rpc = async <T = unknown>(
      method: string,
      params: Record<string, unknown> = {}
    ): Promise<JsonRpcResponse<T>> => {
      const response = await fetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      expect(response.status).toBe(200);
      return (await response.json()) as JsonRpcResponse<T>;
    };

    const { projectId } = await daemon.orchestrator.registerProject('Fugue v1 UX', workspace);
    const nativeAgent = await daemon.orchestrator.createAgent({
      projectId,
      displayName: 'New Chat',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });
    const peerAgent = await daemon.orchestrator.createAgent({
      projectId,
      displayName: 'Peer',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });

    // 1. agent.updateConfig rejects invalid fields
    expect(
      await rpc('agent.updateConfig', { agentId: nativeAgent.agentId, displayName: '   ' })
    ).toHaveProperty('error');
    expect(
      await rpc('agent.updateConfig', { agentId: nativeAgent.agentId, reasoningEffort: 'turbo' })
    ).toHaveProperty('error');
    expect(
      await rpc('agent.updateConfig', { agentId: 'nonexistent', displayName: 'Renamed' })
    ).toHaveProperty('error');

    // 1b. Switching a non-Git workspace to git_worktree is cleanly rejected (no fake worktree state)
    expect(
      await rpc('agent.updateConfig', {
        agentId: nativeAgent.agentId,
        isolationMode: 'git_worktree'
      })
    ).toHaveProperty('error');

    // Initialize workspace as a real Git repository so switching to git_worktree provisions a real worktree
    const gitInit = (args: string[]) =>
      execFileAsync('git', args, {
        cwd: workspace,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com'
        }
      });
    await gitInit(['init', '-b', 'main']);
    await writeFile(join(workspace, 'README.md'), '# Fugue v1 UX\n', 'utf8');
    await gitInit(['add', 'README.md']);
    await gitInit(['commit', '-m', 'init']);

    // 2. Rename, switch native -> bridge:codex, change model to gpt-6.3-astra & set reasoningEffort='high'
    const updatedRes = await rpc<{
      agentId: string;
      displayName: string;
      engineType: string;
      modelId: string;
      isolationMode: string;
      worktreePath?: string;
      worktreeBranch?: string;
    }>('agent.updateConfig', {
      agentId: nativeAgent.agentId,
      displayName: 'Codex Architect',
      engineType: 'bridge:codex',
      modelId: 'gpt-6.3-astra',
      isolationMode: 'git_worktree',
      reasoningEffort: 'high'
    });
    expect(updatedRes).toMatchObject({
      result: {
        agentId: nativeAgent.agentId,
        displayName: 'Codex Architect',
        engineType: 'bridge:codex',
        modelId: 'gpt-6.3-astra',
        isolationMode: 'git_worktree',
        worktreePath: expect.any(String),
        worktreeBranch: expect.stringMatching(/^ca\//)
      }
    });
    expect(daemon.sessionHost.getAgentReasoningEffort(nativeAgent.agentId)).toBe('high');

    // 3. session.send inherits agent reasoningEffort ('high') & forwards model ('gpt-6.3-astra')
    const firstSend = await rpc<{ accepted: boolean; runId: string }>('session.send', {
      projectId,
      agentId: nativeAgent.agentId,
      prompt: 'Audit architecture'
    });
    expect(firstSend).toMatchObject({ result: { accepted: true } });
    await daemon.sessionHost.waitForAgentIdle(nativeAgent.agentId);
    expect(receivedDispatches).toHaveLength(1);
    expect(receivedDispatches[0]?.model).toBe('gpt-6.3-astra');
    expect(receivedDispatches[0]?.reasoningEffort).toBe('high');

    // 4. Per-turn session.send reasoningEffort override ('max') forwards 'max' without overwriting default 'high'
    const secondSend = await rpc<{ accepted: boolean; runId: string }>('session.send', {
      projectId,
      agentId: nativeAgent.agentId,
      prompt: 'Deep concurrency review',
      reasoningEffort: 'max'
    });
    expect(secondSend).toMatchObject({ result: { accepted: true } });
    await daemon.sessionHost.waitForAgentIdle(nativeAgent.agentId);
    expect(receivedDispatches).toHaveLength(2);
    expect(receivedDispatches[1]?.model).toBe('gpt-6.3-astra');
    expect(receivedDispatches[1]?.reasoningEffort).toBe('max');
    expect(daemon.sessionHost.getAgentReasoningEffort(nativeAgent.agentId)).toBe('high');

    // 5. Enroll agent as group lead, assign blackboard task, post board message & advance cursor, then delete via agent.delete
    const group = await daemon.orchestrator.formOrUpdateCollabGroup({
      projectId,
      name: 'V1 UX Squad',
      sharedGoal: 'Verify graceful FK cleanup on agent deletion',
      leadAgentId: nativeAgent.agentId,
      members: [
        { agentId: nativeAgent.agentId, memberAlias: 'lead', roleDirective: 'Lead' },
        { agentId: peerAgent.agentId, memberAlias: 'peer', roleDirective: 'Peer' }
      ]
    });
    const task = await daemon.orchestrator.createTask({
      groupId: group.groupId,
      title: 'Polish composer',
      briefContext: 'Inline model & reasoning switcher',
      acceptanceCriteria: 'Works cleanly',
      assigneeAgentId: nativeAgent.agentId
    });
    await daemon.orchestrator.postBoardMessage({
      groupId: group.groupId,
      authorAgentId: nativeAgent.agentId,
      content: 'Starting composer refactor.'
    });
    await daemon.orchestrator.readUnreadBoardMessages(group.groupId, nativeAgent.agentId);

    const deleteRes = await rpc<{ ok: boolean; agentId: string }>('agent.delete', {
      agentId: nativeAgent.agentId
    });
    expect(deleteRes).toMatchObject({ result: { ok: true, agentId: nativeAgent.agentId } });

    // Verify all FK references were gracefully nulled/cascaded and memory state cleared
    expect(daemon.store.getAgent(nativeAgent.agentId)).toBeUndefined();
    expect(daemon.store.getCollabGroup(group.groupId)?.leadAgentId).toBeUndefined();
    expect(daemon.store.getTask(task.taskId)?.assigneeAgentId).toBeUndefined();
    expect(daemon.store.listCollabGroupMembers(group.groupId).map((m) => m.agentId)).toEqual([
      peerAgent.agentId
    ]);
    expect(daemon.store.listGroupBoardMessages(group.groupId)[0]?.authorAgentId).toBeUndefined();
    expect(daemon.sessionHost.getAgentReasoningEffort(nativeAgent.agentId)).toBeUndefined();
    expect(daemon.sessionHost.getAgentMessages(nativeAgent.agentId)).toEqual([]);

    // Deleting an already-deleted / unknown agent returns { ok: false, agentId } cleanly
    const repeatDelete = await rpc<{ ok: boolean; agentId: string }>('agent.delete', {
      agentId: nativeAgent.agentId
    });
    expect(repeatDelete).toMatchObject({ result: { ok: false, agentId: nativeAgent.agentId } });
  });

  it('enforces zero cold-start bridge probing, opt-in bridge.configure, per-model config persistence, provider.fetchModels, and hidden __general__ standalone chat', async () => {
    const dataDir = await tempDir();
    const userProjectDir = await tempDir();

    const probeSpy = vi.fn(async () => true);
    const bridgeFactorySpy = vi.fn(
      (engineType: BridgedAgentEngineType, cfg: StoredBridgeConfig): SessionBridge => ({
        engineType,
        isAvailable: probeSpy,
        isQuotaExhausted: () => false,
        getResolvedBinaryPath: () => cfg.binaryPath ?? 'codex',
        getConfiguredModel: () => cfg.model ?? 'gpt-6.3-astra',
        getConfiguredReasoningEffort: () => cfg.reasoningEffort ?? 'default',
        dispatchPrompt: codex().bridge.dispatchPrompt
      })
    );

    const fetchModelsSpy = vi.fn(async (opts: { provider: 'openai-compat' | 'anthropic' | 'gemini'; apiKey: string; baseUrl?: string }) => ({
      provider: opts.provider,
      source: 'remote' as const,
      models: [
        {
          id: 'custom-remote-coder-v1',
          displayName: 'Custom Remote Coder v1',
          provider: opts.provider,
          dialect: 'openai-standard' as const,
          maxContextWindow: 256_000,
          effectiveContextLimit: 192_000,
          maxOutputTokens: 16_384
        }
      ]
    }));

    const daemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir },
      {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0,
        bridgeFactory: bridgeFactorySpy,
        fetchProviderModelsImpl: fetchModelsSpy
      }
    );
    cleanup.push(() => daemon.shutdown());

    const rpc = async <T = unknown>(
      method: string,
      params: Record<string, unknown> = {}
    ): Promise<JsonRpcResponse<T>> => {
      const response = await fetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      expect(response.status).toBe(200);
      const raw = await response.text();
      expect(raw).not.toContain(savedKey);
      return JSON.parse(raw) as JsonRpcResponse<T>;
    };

    // 1. Trust baseline: ZERO cold-start probing at startup and on bridge.listStatus!
    expect(bridgeFactorySpy).not.toHaveBeenCalled();
    expect(probeSpy).not.toHaveBeenCalled();
    expect(await rpc('bridge.listStatus')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        bridges: [
          { engineType: 'bridge:codex', enabled: false, available: false },
          { engineType: 'bridge:opencode', enabled: false, available: false }
        ]
      }
    });
    expect(bridgeFactorySpy).not.toHaveBeenCalled();
    expect(probeSpy).not.toHaveBeenCalled();

    // 1b. Cold-start SSE subscription against hidden __general__ MUST succeed (HTTP 200, never 404)
    const sseAbort = new AbortController();
    const sseRes = await fetch(
      `${daemon.started.baseUrl}/events?projectId=${encodeURIComponent(GENERAL_WORKSPACE_PROJECT_ID)}&lastSeenSeq=0`,
      {
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          Origin: 'tauri://localhost'
        },
        signal: sseAbort.signal
      }
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    sseAbort.abort();
    await sseRes.body?.cancel().catch(() => {});

    // 2. Explicit opt-in via bridge.configure triggers instantiation and single probe
    const enabledRes = await rpc('bridge.configure', {
      engineType: 'bridge:codex',
      enabled: true,
      binaryPath: '/opt/custom/codex',
      model: 'gpt-6.3-astra',
      reasoningEffort: 'high',
      fallbackModelId: 'gpt-4.1',
      probeNow: true
    });
    expect(enabledRes).toMatchObject({
      result: {
        engineType: 'bridge:codex',
        enabled: true,
        available: true,
        binaryOrEndpoint: '/opt/custom/codex',
        model: 'gpt-6.3-astra',
        reasoningEffort: 'high',
        fallbackModelId: 'gpt-4.1',
        quotaExhausted: false
      }
    });
    expect(bridgeFactorySpy).toHaveBeenCalledTimes(1);
    expect(probeSpy).toHaveBeenCalledTimes(1);

    // Settings file persisted with strict 0o600 permissions
    const settingsFile = join(dataDir, 'runtime-settings.json');
    expect((await stat(settingsFile)).mode & 0o777).toBe(0o600);

    // Disabling restores enabled: false without probing again
    const disabledRes = await rpc('bridge.configure', {
      engineType: 'bridge:codex',
      enabled: false
    });
    expect(disabledRes).toMatchObject({
      result: { engineType: 'bridge:codex', enabled: false, available: false }
    });
    expect(probeSpy).toHaveBeenCalledTimes(1);
    expect(await rpc('bridge.listStatus')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        bridges: [
          { engineType: 'bridge:codex', enabled: false, available: false },
          { engineType: 'bridge:opencode', enabled: false, available: false }
        ]
      }
    });
    expect(probeSpy).toHaveBeenCalledTimes(1);

    // 3. provider.fetchModels resolves vault key + model.updateConfig / model.listConfigured persist custom models
    await rpc('provider.setCredential', { provider: 'openai-compat', apiKey: savedKey, baseUrl });
    const fetched = await rpc('provider.fetchModels', { provider: 'openai-compat' });
    expect(fetchModelsSpy).toHaveBeenCalledWith({
      provider: 'openai-compat',
      providerId: 'custom',
      apiKey: savedKey,
      baseUrl
    });
    expect(fetched).toMatchObject({
      result: {
        provider: 'openai-compat',
        source: 'remote',
        models: [{ id: 'custom-remote-coder-v1' }]
      }
    });

    const configuredModel = await rpc('model.updateConfig', {
      modelId: 'custom-remote-coder-v1',
      displayName: 'Custom Remote Coder v1',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      enabled: true,
      maxContextWindow: 256_000,
      effectiveContextLimit: 192_000,
      maxOutputTokens: 16_384,
      trustDomain: 'private_local',
      baseUrl
    });
    expect(configuredModel).toMatchObject({
      result: {
        modelId: 'custom-remote-coder-v1',
        enabled: true,
        effectiveContextLimit: 192_000,
        trustDomain: 'private_local',
        baseUrl
      }
    });

    // Rejects invalid sweet spot exceeding maxContextWindow
    expect(
      await rpc('model.updateConfig', {
        modelId: 'custom-remote-coder-v1',
        effectiveContextLimit: 500_000
      })
    ).toHaveProperty('error');

    expect(await rpc('model.listConfigured')).toMatchObject({
      result: {
        models: [
          {
            modelId: 'custom-remote-coder-v1',
            enabled: true,
            effectiveContextLimit: 192_000
          }
        ]
      }
    });
    expect(daemon.modelRegistry.get('custom-remote-coder-v1')?.effectiveContextLimit).toBe(192_000);

    // 4. Standalone zero-friction chat (chat.createStandalone) uses hidden __general__ workspace
    const standalone = await rpc<{ agentId: string; projectId: string; displayName: string; modelId: string }>(
      'chat.createStandalone',
      { displayName: 'Quick Question', reasoningEffort: 'medium' }
    );
    expect(standalone).toMatchObject({
      result: {
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Quick Question',
        modelId: 'custom-remote-coder-v1'
      }
    });

    // project.list MUST hide __general__, while agent.list({ projectId: '__general__' }) returns standalone chats
    expect(await rpc('project.list')).toMatchObject({ result: [] });
    expect(await rpc('agent.list', { projectId: GENERAL_WORKSPACE_PROJECT_ID })).toMatchObject({
      result: [{ projectId: GENERAL_WORKSPACE_PROJECT_ID, displayName: 'Quick Question' }]
    });

    // Registering a real user project still keeps __general__ hidden from project.list
    const realProj = await rpc<{ projectId: string }>('project.register', {
      name: 'Real Repo',
      workspaceRoot: userProjectDir
    });
    expect('result' in realProj).toBe(true);
    expect(await rpc('project.list')).toMatchObject({
      result: [{ name: 'Real Repo' }]
    });

    // Provider credential updates remain allowed even with __general__ workspace inside <dataDir>/general-workspace
    expect(
      await rpc('provider.setCredential', { provider: 'openai-compat', apiKey: savedKey, baseUrl })
    ).toMatchObject({ result: { provider: 'openai-compat', configured: true, source: 'vault' } });

    // Persisted model configuration survives daemon restart
    await daemon.shutdown();
    const restarted = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir },
      { emitBeaconToStdout: false, sseHeartbeatMs: 0, bridgeFactory: bridgeFactorySpy }
    );
    cleanup.push(() => restarted.shutdown());
    expect(restarted.runtimeSettings.getConfiguredModel('custom-remote-coder-v1')?.effectiveContextLimit).toBe(
      192_000
    );
    expect(restarted.modelRegistry.get('custom-remote-coder-v1')?.trustDomain).toBe('private_local');
    // Still zero probes on restart since codex was disabled
    expect(probeSpy).toHaveBeenCalledTimes(1);
  });

  it('supports project.inspectGit (Git repo vs plain dir), baseBranch worktree creation, and native reasoningEffort forwarding', async () => {
    const dataDir = await tempDir();
    const gitRepoDir = await tempDir();
    const plainDir = await tempDir();

    // Initialize a real temporary git repo with main + feat/login branches
    const git = (args: string[]) =>
      execFileAsync('git', args, {
        cwd: gitRepoDir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com'
        }
      });
    await git(['init', '-b', 'main']);
    await writeFile(join(gitRepoDir, 'README.md'), '# Demo Repo\n', 'utf8');
    await git(['add', 'README.md']);
    await git(['commit', '-m', 'init']);
    await git(['checkout', '-b', 'feat/login']);
    await git(['checkout', 'main']);

    const capturedNativeRequests: InferenceRequest[] = [];
    const mockNativeProvider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        capturedNativeRequests.push(request);
        yield { type: 'text_delta', delta: 'native reasoning ack' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const daemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir },
      {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0,
        provider: mockNativeProvider
      }
    );
    cleanup.push(() => daemon.shutdown());

    const rpc = async <T = unknown>(
      method: string,
      params: Record<string, unknown> = {}
    ): Promise<JsonRpcResponse<T>> => {
      const response = await fetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      expect(response.status).toBe(200);
      return (await response.json()) as JsonRpcResponse<T>;
    };

    const gitProjRes = await rpc<{ projectId: string }>('project.register', {
      name: 'Git Repo',
      workspaceRoot: gitRepoDir
    });
    const plainProjRes = await rpc<{ projectId: string }>('project.register', {
      name: 'Plain Folder',
      workspaceRoot: plainDir
    });
    expect('result' in gitProjRes && 'result' in plainProjRes).toBe(true);
    if (!('result' in gitProjRes) || !('result' in plainProjRes)) return;

    const gitInspect = await rpc<{
      projectId: string;
      isGitRepo: boolean;
      currentBranch?: string;
      branches: string[];
      hasChanges?: boolean;
    }>('project.inspectGit', { projectId: gitProjRes.result.projectId });
    expect(gitInspect).toMatchObject({
      result: {
        projectId: gitProjRes.result.projectId,
        isGitRepo: true,
        currentBranch: 'main',
        hasChanges: false
      }
    });
    if ('result' in gitInspect) {
      expect(gitInspect.result.branches).toEqual(expect.arrayContaining(['main', 'feat/login']));
    }

    const plainInspect = await rpc<{
      projectId: string;
      isGitRepo: boolean;
      branches: string[];
    }>('project.inspectGit', { projectId: plainProjRes.result.projectId });
    expect(plainInspect).toMatchObject({
      result: {
        projectId: plainProjRes.result.projectId,
        isGitRepo: false,
        branches: []
      }
    });

    // Create a native reasoning agent (o3) with baseBranch='feat/login', git_worktree, and reasoningEffort='high'
    const createdAgentRes = await rpc<{
      agentId: string;
      baseBranch?: string;
      worktreeBranch?: string;
      worktreePath?: string;
    }>('agent.create', {
      projectId: gitProjRes.result.projectId,
      displayName: '登录架构',
      engineType: 'native',
      modelId: 'o3',
      isolationMode: 'git_worktree',
      baseBranch: 'feat/login',
      reasoningEffort: 'high'
    });
    expect(createdAgentRes).toMatchObject({
      result: {
        baseBranch: 'feat/login',
        worktreeBranch: expect.stringMatching(/^ca\//),
        worktreePath: expect.any(String)
      }
    });
    if (!('result' in createdAgentRes)) return;

    // Send a native prompt and verify reasoningEffort='high' reaches NativeRuntimeKernel -> Provider
    await rpc('session.send', {
      projectId: gitProjRes.result.projectId,
      agentId: createdAgentRes.result.agentId,
      prompt: 'Review auth flow'
    });
    await daemon.sessionHost.waitForAgentIdle(createdAgentRes.result.agentId);
    expect(capturedNativeRequests[0]?.reasoningEffort).toBe('high');

    // Legacy 'auto' normalizes cleanly to 'default' and defers to the agent's stored 'high' effort
    await rpc('session.send', {
      projectId: gitProjRes.result.projectId,
      agentId: createdAgentRes.result.agentId,
      prompt: 'Follow up with legacy auto value',
      reasoningEffort: 'auto'
    });
    await daemon.sessionHost.waitForAgentIdle(createdAgentRes.result.agentId);
    expect(capturedNativeRequests[1]?.reasoningEffort).toBe('high');

    // Resetting effort explicitly via agent.updateConfig('default') clears the stored 'high'
    await rpc('agent.updateConfig', {
      agentId: createdAgentRes.result.agentId,
      reasoningEffort: 'default'
    });
    await rpc('session.send', {
      projectId: gitProjRes.result.projectId,
      agentId: createdAgentRes.result.agentId,
      prompt: 'Now using model default effort',
      reasoningEffort: 'auto'
    });
    await daemon.sessionHost.waitForAgentIdle(createdAgentRes.result.agentId);
    expect(capturedNativeRequests[2]?.reasoningEffort).toBe('default');

    // Persisted thinkingSupport override on model.updateConfig survives restart
    const overrideRes = await rpc<{ thinkingSupport?: string; supportedReasoningEfforts?: string[] }>(
      'model.updateConfig',
      {
        modelId: 'custom-proxy-reasoner',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        enabled: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'high']
      }
    );
    expect(overrideRes).toMatchObject({
      result: {
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'high']
      }
    });
    expect(daemon.modelRegistry.get('custom-proxy-reasoner')?.capabilities.thinkingSupport).toBe(
      'effort_levels'
    );
    expect(
      daemon.modelRegistry.get('custom-proxy-reasoner')?.capabilities.supportedReasoningEfforts
    ).toEqual(['low', 'high']);

    // Re-fetching provider models automatically backfills remote effort tiers onto already-enabled saved models
    const backfillDaemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: await tempDir() },
      {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0,
        fetchProviderModelsImpl: async () => ({
          provider: 'openai-compat',
          source: 'remote',
          models: [
            {
              id: 'deepseek-flash',
              displayName: 'DeepSeek-V4.1-Flash',
              provider: 'openai-compat',
              dialect: 'deepseek-reasoning',
              maxContextWindow: 1_000_000,
              effectiveContextLimit: 256_000,
              maxOutputTokens: 393_216,
              thinkingSupport: 'effort_levels',
              supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
              defaultReasoningEffort: 'high'
            }
          ]
        })
      }
    );
    cleanup.push(() => backfillDaemon.shutdown());
    const backfillRpc = async <T = unknown>(
      method: string,
      params: Record<string, unknown> = {}
    ): Promise<JsonRpcResponse<T>> => {
      const response = await fetch(`${backfillDaemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${backfillDaemon.started.token}`,
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      return (await response.json()) as JsonRpcResponse<T>;
    };
    await backfillRpc('provider.setCredential', {
      provider: 'openai-compat',
      apiKey: 'demo-ds-backfill-key',
      baseUrl: 'https://api.deepseek.com'
    });
    // Simulate a legacy saved model before remote effort metadata existed
    await backfillRpc('model.updateConfig', {
      modelId: 'deepseek-flash',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      enabled: true,
      thinkingSupport: 'none'
    });
    expect(
      backfillDaemon.runtimeSettings.getConfiguredModel('deepseek-flash')?.thinkingSupport
    ).toBe('none');

    // Clicking "Fetch Models" backfills live server effort metadata while preserving enabled: true
    await backfillRpc('provider.fetchModels', { provider: 'openai-compat' });
    const refreshed = backfillDaemon.runtimeSettings.getConfiguredModel('deepseek-flash');
    expect(refreshed?.enabled).toBe(true);
    expect(refreshed?.thinkingSupport).toBe('effort_levels');
    expect(refreshed?.supportedReasoningEfforts).toEqual(['none', 'low', 'high', 'max']);
    expect(refreshed?.defaultReasoningEffort).toBe('high');
    expect(refreshed?.maxContextWindow).toBe(1_000_000);
    expect(refreshed?.effectiveContextLimit).toBe(512_000);
    expect(
      backfillDaemon.modelRegistry.get('deepseek-flash')?.capabilities.supportedReasoningEfforts
    ).toEqual(['none', 'low', 'high', 'max']);
  });

  it('emits a run.finished failure event on pre-flight missing API key and auto-saves verified keys on provider.fetchModels', async () => {
    const dataDir = await tempDir();
    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DATA_DIR: dataDir,
        FUGUE_DAEMON_PORT: '0',
        FUGUE_ALLOWED_ORIGINS: 'tauri://localhost'
      },
      {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0,
        fetchProviderModelsImpl: async () => ({
          provider: 'openai-compat',
          source: 'remote',
          models: [
            {
              id: 'deepseek-flash',
              displayName: 'DeepSeek-V4.1-Flash',
              provider: 'openai-compat',
              dialect: 'deepseek-reasoning',
              maxContextWindow: 1_000_000,
              effectiveContextLimit: 256_000,
              maxOutputTokens: 393_216,
              thinkingSupport: 'effort_levels',
              supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
              defaultReasoningEffort: 'high'
            }
          ]
        })
      }
    );
    cleanup.push(() => daemon.shutdown());

    const rpc = async <T = unknown>(
      method: string,
      params: Record<string, unknown> = {}
    ): Promise<JsonRpcResponse<T>> => {
      const response = await fetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      return (await response.json()) as JsonRpcResponse<T>;
    };

    // 1. Enable a model WITHOUT saving any API key, then send a message -> must emit run.finished(failed)
    await rpc('model.updateConfig', {
      modelId: 'deepseek-flash',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      enabled: true
    });
    const chatRes = await rpc<{ agentId: string; projectId: string }>('chat.createStandalone', {
      displayName: '你好',
      modelId: 'deepseek-flash'
    });
    expect('result' in chatRes).toBe(true);
    if (!('result' in chatRes)) return;

    const sendRes = await rpc<{ runId: string; accepted: boolean }>('session.send', {
      projectId: chatRes.result.projectId,
      agentId: chatRes.result.agentId,
      prompt: '你好'
    });
    expect('result' in sendRes && sendRes.result.accepted).toBe(true);
    if ('result' in sendRes) {
      await daemon.sessionHost.waitForRun(sendRes.result.runId).catch(() => {});
    }

    const events = daemon.orchestrator.listEventsSince(chatRes.result.projectId, 0);
    const failedEvent = events.find(
      (ev) => ev.payload.type === 'run.finished' && ev.payload.status === 'failed'
    );
    expect(failedEvent).toBeDefined();
    if (failedEvent?.payload.type === 'run.finished') {
      expect(failedEvent.payload.error).toContain('No API key configured');
    }
    const agentAfter = daemon.orchestrator.store.getAgent(chatRes.result.agentId);
    expect(agentAfter?.lifecycleState).toBe('WAITING');

    // 2. Calling provider.fetchModels with an explicit apiKey auto-persists verified credentials
    expect(daemon.providerVault.resolveRawCredential('openai-compat')).toBeUndefined();
    const fetchRes = await rpc('provider.fetchModels', {
      provider: 'openai-compat',
      apiKey: 'demo-verified-key-9999',
      baseUrl: 'https://api.deepseek.com/v1'
    });
    expect('result' in fetchRes).toBe(true);
    const savedCred = daemon.providerVault.resolveRawCredential('openai-compat');
    expect(savedCred?.apiKey).toBe('demo-verified-key-9999');
    expect(savedCred?.baseUrl).toBe('https://api.deepseek.com/v1');
  });

  it('isolates per-providerId credentials across OpenAI and DeepSeek without leaking keys or baseUrls', async () => {
    const dataDir = await tempDir();
    const workspace = await tempDir();
    const openAiKey = 'sk-openai-isolated-1111';
    const deepSeekKey = 'sk-deepseek-isolated-2222';
    const openAiBaseUrl = 'https://api.openai.com/v1';
    const deepSeekBaseUrl = 'https://api.deepseek.com/v1';

    const daemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir },
      {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0
      }
    );
    cleanup.push(() => daemon.shutdown());

    const rpcFetch = globalThis.fetch;
    const rpc = async <T = unknown>(
      method: string,
      params: Record<string, unknown> = {}
    ): Promise<JsonRpcResponse<T>> => {
      const response = await rpcFetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      expect(response.status).toBe(200);
      const raw = await response.text();
      expect(raw).not.toContain(openAiKey);
      expect(raw).not.toContain(deepSeekKey);
      return JSON.parse(raw) as JsonRpcResponse<T>;
    };

    // Configure deepseek-flash model with providerId='deepseek' and verify persistence
    const dsModelRes = await rpc('model.updateConfig', {
      modelId: 'deepseek-flash',
      displayName: 'DeepSeek-V4.1-Flash',
      provider: 'openai-compat',
      providerId: 'deepseek',
      dialect: 'deepseek-reasoning',
      enabled: true,
      maxContextWindow: 1_000_000,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 64_000
    });
    expect(dsModelRes).toMatchObject({
      result: {
        modelId: 'deepseek-flash',
        provider: 'openai-compat',
        providerId: 'deepseek'
      }
    });
    expect(await rpc('model.listConfigured')).toMatchObject({
      result: {
        models: [
          expect.objectContaining({
            modelId: 'deepseek-flash',
            provider: 'openai-compat',
            providerId: 'deepseek'
          })
        ]
      }
    });

    const { projectId } = await daemon.orchestrator.registerProject('Provider Isolation', workspace);
    const { agentId: dsAgentId } = await daemon.orchestrator.createAgent({
      projectId,
      modelId: 'deepseek-flash',
      displayName: 'DeepSeek Agent'
    });
    const { agentId: openaiAgentId } = await daemon.orchestrator.createAgent({
      projectId,
      modelId: 'gpt-4.1',
      displayName: 'OpenAI Agent'
    });

    const inference = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        'data: {"choices":[{"delta":{"content":"Isolated OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } }
      )
    );

    // 1. Save OpenAI and DeepSeek credentials simultaneously; BOTH remain intact in listCredentials().accounts
    expect(
      await rpc('provider.setCredential', {
        provider: 'openai-compat',
        providerId: 'openai',
        apiKey: openAiKey,
        baseUrl: openAiBaseUrl
      })
    ).toMatchObject({
      result: {
        provider: 'openai-compat',
        providerId: 'openai',
        configured: true,
        source: 'vault',
        maskedHint: 'sk-***1111',
        baseUrl: openAiBaseUrl
      }
    });

    expect(
      await rpc('provider.setCredential', {
        provider: 'openai-compat',
        providerId: 'deepseek',
        apiKey: deepSeekKey,
        baseUrl: deepSeekBaseUrl
      })
    ).toMatchObject({
      result: {
        provider: 'openai-compat',
        providerId: 'deepseek',
        configured: true,
        source: 'vault',
        maskedHint: 'sk-***2222',
        baseUrl: deepSeekBaseUrl
      }
    });

    const credsRes = await rpc<{
      credentials: Array<{ provider: string; configured: boolean }>;
      accounts?: Array<{
        provider: string;
        providerId?: string;
        configured: boolean;
        source: string;
        maskedHint?: string;
        baseUrl?: string;
      }>;
    }>('provider.listCredentials');
    expect('result' in credsRes).toBe(true);
    if ('result' in credsRes) {
      expect(credsRes.result.accounts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            provider: 'openai-compat',
            providerId: 'openai',
            configured: true,
            source: 'vault',
            maskedHint: 'sk-***1111',
            baseUrl: openAiBaseUrl
          }),
          expect.objectContaining({
            provider: 'openai-compat',
            providerId: 'deepseek',
            configured: true,
            source: 'vault',
            maskedHint: 'sk-***2222',
            baseUrl: deepSeekBaseUrl
          })
        ])
      );
    }

    // 2. Running deepseek-flash ALWAYS resolves DeepSeek's key & baseUrl, NEVER OpenAI's
    const dsRun = await daemon.sessionHost.runAgent({
      projectId,
      agentId: dsAgentId,
      prompt: 'Ping DeepSeek'
    });
    expect(dsRun.events.at(-1)?.payload).toMatchObject({ type: 'run.finished', status: 'completed' });
    expect(inference).toHaveBeenLastCalledWith(
      `${deepSeekBaseUrl}/chat/completions`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${deepSeekKey}` })
      })
    );

    // And gpt-4.1 resolves OpenAI's key & baseUrl independently
    const oaiRun = await daemon.sessionHost.runAgent({
      projectId,
      agentId: openaiAgentId,
      prompt: 'Ping OpenAI'
    });
    expect(oaiRun.events.at(-1)?.payload).toMatchObject({ type: 'run.finished', status: 'completed' });
    expect(inference).toHaveBeenLastCalledWith(
      `${openAiBaseUrl}/chat/completions`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${openAiKey}` })
      })
    );

    // 3. Clearing DeepSeek leaves OpenAI intact; deepseek-flash fails cleanly instead of leaking OpenAI's key
    expect(
      await rpc('provider.clearCredential', { provider: 'openai-compat', providerId: 'deepseek' })
    ).toMatchObject({
      result: { ok: true, provider: 'openai-compat', providerId: 'deepseek' }
    });

    await expect(
      daemon.sessionHost.runAgent({
        projectId,
        agentId: dsAgentId,
        prompt: 'Should not leak OpenAI key'
      })
    ).rejects.toThrow('No API key configured for DeepSeek');
    expect(inference).toHaveBeenCalledTimes(2);

    // 4. Even when ONLY an OpenAI key is saved in the legacy 'openai-compat' slot (no providerId),
    // deepseek-flash still fails cleanly with "No API key configured for DeepSeek" and NEVER hits api.openai.com
    await rpc('provider.clearCredential', { provider: 'openai-compat', providerId: 'openai' });
    await rpc('provider.setCredential', {
      provider: 'openai-compat',
      apiKey: openAiKey,
      baseUrl: openAiBaseUrl
    });

    await expect(
      daemon.sessionHost.runAgent({
        projectId,
        agentId: dsAgentId,
        prompt: 'Should not leak legacy OpenAI key'
      })
    ).rejects.toThrow('No API key configured for DeepSeek');
    expect(inference).toHaveBeenCalledTimes(2);

    // Verify legacy OpenAI slot still works for gpt-4.1
    const legacyOaiRun = await daemon.sessionHost.runAgent({
      projectId,
      agentId: openaiAgentId,
      prompt: 'Legacy OpenAI still works'
    });
    expect(legacyOaiRun.events.at(-1)?.payload).toMatchObject({
      type: 'run.finished',
      status: 'completed'
    });
    expect(inference).toHaveBeenLastCalledWith(
      `${openAiBaseUrl}/chat/completions`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${openAiKey}` })
      })
    );
    expect(inference).toHaveBeenCalledTimes(3);

    // 5. Daemon restart restores persisted providerId onto ModelRegistry and retains isolation
    await daemon.shutdown();
    const restarted = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir },
      { emitBeaconToStdout: false, sseHeartbeatMs: 0 }
    );
    cleanup.push(() => restarted.shutdown());
    expect(restarted.runtimeSettings.getConfiguredModel('deepseek-flash')?.providerId).toBe(
      'deepseek'
    );
    expect(restarted.modelRegistry.get('deepseek-flash')?.providerId).toBe('deepseek');
    await expect(
      restarted.sessionHost.runAgent({
        projectId,
        agentId: dsAgentId,
        prompt: 'Still isolated after restart'
      })
    ).rejects.toThrow('No API key configured for DeepSeek');
    expect(inference).toHaveBeenCalledTimes(3);
  });
});
