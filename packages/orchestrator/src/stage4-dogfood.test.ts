import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BridgeDispatchParams } from '@consumagent/bridges';
import {
  createEventEnvelope,
  type EventEnvelope,
  type InferenceRequest,
  type JsonRpcResponse,
  type ModelProviderAdapter,
  type ProviderStreamChunk
} from '@consumagent/protocol';
import { ModelRegistry } from '@consumagent/providers';
import {
  AgentSessionHost,
  LocalProviderVault,
  LocalWorkspaceOrchestrator,
  startLocalDaemonFromEnv,
  type AgentSessionHostOptions,
  type SessionBridge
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
    getConfiguredReasoningEffort: () => 'auto',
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
    expect(await host.listBridgeStatuses()).toMatchObject([{ available: true, quotaExhausted: true }]);

    now += 499;
    const second = await run('second');
    expect(second.events[0]?.payload).toMatchObject({ type: 'bridge.fallback', reason: 'quota_exhausted' });
    expect(second.events.every((event) => event.runId === 'second')).toBe(true);
    expect(second.messages.filter((message) => message.role === 'user')).toHaveLength(2);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);

    host.resetBridgeFallback('bridge:codex');
    expect(reset).toHaveBeenCalledOnce();
    expect(await host.listBridgeStatuses()).toMatchObject([{ quotaExhausted: false }]);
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
      expect(result.events.map((env) => env.payload.type)).toEqual(['run.started', 'run.finished']);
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
    const generic = new LocalProviderVault({ dataDir, env: { CONSUMAGENT_API_KEY: 'demo-generic' } });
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
    expect(() => new LocalProviderVault({ dataDir, filePath })).toThrow('Invalid provider credentials file.');
  });
});

describe('Stage 4 desktop RPCs', () => {
  it('serves masked status, probes bridges independently and applies credential changes to live turns', async () => {
    const dataDir = await tempDir();
    const workspace = await tempDir();
    const { bridge } = codex({ exhausted: true });
    const daemon = await startLocalDaemonFromEnv({ CONSUMAGENT_DATA_DIR: dataDir }, {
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
            engineType: 'bridge:codex', available: true, binaryOrEndpoint: 'codex',
            model: 'gpt-6.3-astra', reasoningEffort: 'auto', quotaExhausted: true
          },
          {
            engineType: 'bridge:opencode', available: false, binaryOrEndpoint: 'https://opencode.example',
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
});
