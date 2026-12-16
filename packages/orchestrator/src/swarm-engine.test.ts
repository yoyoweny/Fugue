import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type EventEnvelope,
  type InferenceRequest,
  type ModelProfile,
  type ModelProviderAdapter,
  type ProviderStreamChunk,
  type SandboxedTool
} from '@fugue/protocol';
import { createCoreToolSet, createGeneralPurposeTools } from '@fugue/tools';
import { LocalDaemonGateway } from './gateway.js';
import { GENERAL_WORKSPACE_PROJECT_ID, LocalWorkspaceOrchestrator } from './orchestrator.js';
import { AdaptiveResourceGovernor } from './resource-governor.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import { AgentSessionHost } from './session-host.js';
import { SwarmEngine } from './swarm-engine.js';

function makeModel(
  id: string,
  provider: ModelProfile['provider'],
  dialect: ModelProfile['dialect']
): ModelProfile {
  return {
    id,
    displayName: id,
    provider,
    dialect,
    maxContextWindow: 128_000,
    effectiveContextLimit: 64_000,
    maxOutputTokens: 8_192,
    capabilities: {
      tools: true,
      thinking: false,
      vision: false,
      promptCaching: true
    },
    trustDomain: 'public_cloud'
  };
}

function chunksOf(chunks: readonly ProviderStreamChunk[]): () => AsyncIterable<ProviderStreamChunk> {
  return async function* () {
    for (const chunk of chunks) {
      yield chunk;
    }
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5_000,
  intervalMs = 15
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

async function rpcCall<T = unknown>(
  baseUrl: string,
  token: string,
  method: string,
  params: Record<string, unknown>
): Promise<{ result?: T; error?: { code: number; message: string } }> {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Origin: 'tauri://localhost'
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${method}_${Date.now()}`,
      method,
      params
    })
  });
  return (await res.json()) as { result?: T; error?: { code: number; message: string } };
}

describe('SwarmEngine & v0.3.0 Interactive Choices / General Tools', () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('orchestrates a heterogeneous cross-provider swarm (Anthropic + Gemini + DeepSeek) with peer board comms, reactive wait/wake, and gateway RPCs', async () => {
    const workspaceRoot = makeTempDir('fugue-swarm-e2e-');
    const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orchestrator.close());

    const anthropicModel = makeModel('claude-sonnet-4-5', 'anthropic', 'anthropic-messages');
    const geminiModel = makeModel('gemini-2.5-pro', 'gemini', 'gemini-native');
    const deepseekModel = makeModel('deepseek-reasoner', 'openai-compat', 'deepseek-reasoning');

    const modelRegistry = new Map<string, ModelProfile>([
      [anthropicModel.id, anthropicModel],
      [geminiModel.id, geminiModel],
      [deepseekModel.id, deepseekModel]
    ]);

    const seenModelsByAgent = new Map<string, string[]>();
    const seenToolNamesByAgent = new Map<string, string[]>();
    let coordinatorTurn = 0;
    let researcherTurn = 0;
    let analystTurn = 0;

    let markCoordinatorParked!: () => void;
    const coordinatorParked = new Promise<void>((resolve) => {
      markCoordinatorParked = resolve;
    });
    let markAnalystParked!: () => void;
    const analystParked = new Promise<void>((resolve) => {
      markAnalystParked = resolve;
    });

    const providerResolver = (
      agent: { agentId: string; displayName: string },
      model: ModelProfile
    ): ModelProviderAdapter => ({
      family: model.provider,
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        const list = seenModelsByAgent.get(agent.agentId) ?? [];
        list.push(`${model.provider}:${model.id}`);
        seenModelsByAgent.set(agent.agentId, list);
        seenToolNamesByAgent.set(
          agent.agentId,
          req.tools.map((t) => t.name)
        );

        if (agent.displayName === 'Coordinator') {
          coordinatorTurn += 1;
          if (coordinatorTurn === 1) {
            // Spawn 2 heterogeneous workers on different providers
            yield* chunksOf([
              {
                type: 'tool_call_start',
                index: 0,
                callId: 'spawn_researcher',
                toolName: 'swarm_spawn_worker'
              },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({
                  name: 'researcher',
                  roleDirective: 'Gather protocol specs and hand off to @analyst.',
                  brief: 'Collect specs and tag @analyst once ready.',
                  modelId: 'gemini-2.5-pro',
                  title: 'Cross-Provider Audit',
                  goal: 'Audit protocol and synthesize findings'
                })
              },
              {
                type: 'tool_call_start',
                index: 1,
                callId: 'spawn_analyst',
                toolName: 'swarm_spawn_worker'
              },
              {
                type: 'tool_call_args_delta',
                index: 1,
                argsDelta: JSON.stringify({
                  name: 'analyst',
                  roleDirective: 'Synthesize researcher findings and report to @coordinator.',
                  brief: 'Wait for @researcher handoff, then report [done] to @coordinator.',
                  modelId: 'deepseek-reasoner'
                })
              },
              {
                type: 'usage',
                usage: { inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 40 }
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          if (coordinatorTurn === 2) {
            // Park cleanly using reactive zero-token swarm_wait_board
            yield* chunksOf([
              {
                type: 'tool_call_start',
                index: 0,
                callId: 'coord_wait',
                toolName: 'swarm_wait_board'
              },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({ sinceSeq: 2, mentionsOnly: true })
              },
              {
                type: 'usage',
                usage: { inputTokens: 140, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          if (coordinatorTurn === 3) {
            yield* chunksOf([
              { type: 'text_delta', delta: 'Workers spawned; waiting reactively for @analyst.' },
              {
                type: 'usage',
                usage: { inputTokens: 150, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 15 }
              },
              { type: 'done', stopReason: 'end_turn' }
            ])();
            return;
          }
          if (coordinatorTurn === 4) {
            // Woken by @analyst! Retire both workers.
            yield* chunksOf([
              {
                type: 'tool_call_start',
                index: 0,
                callId: 'retire_researcher',
                toolName: 'swarm_retire_worker'
              },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({ name: 'researcher', summary: 'Specs delivered.' })
              },
              {
                type: 'tool_call_start',
                index: 1,
                callId: 'retire_analyst',
                toolName: 'swarm_retire_worker'
              },
              {
                type: 'tool_call_args_delta',
                index: 1,
                argsDelta: JSON.stringify({ name: 'analyst', summary: 'Analysis complete.' })
              },
              {
                type: 'usage',
                usage: { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 30 }
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          yield* chunksOf([
            {
              type: 'text_delta',
              delta: 'Final synthesized Swarm report complete with Gemini + DeepSeek insights.'
            },
            {
              type: 'usage',
              usage: { inputTokens: 220, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 25 }
            },
            { type: 'done', stopReason: 'end_turn' }
          ])();
          return;
        }

        if (agent.displayName.includes('@researcher')) {
          researcherTurn += 1;
          if (researcherTurn === 1) {
            // Wait deterministically until both coordinator & analyst have parked on swarm_wait_board
            // so this test proves true reactive zero-token wakeup rather than incidental timing.
            await Promise.all([coordinatorParked, analystParked]);
            yield* chunksOf([
              {
                type: 'tool_call_start',
                index: 0,
                callId: 'res_post',
                toolName: 'swarm_post_board'
              },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({
                  content: '@analyst Collected protocol specs: 4 new v0.3.0 events verified.'
                })
              },
              {
                type: 'usage',
                usage: { inputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 30 }
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          yield* chunksOf([
            { type: 'text_delta', delta: 'Handed off specs to @analyst.' },
            {
              type: 'usage',
              usage: { inputTokens: 90, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
            },
            { type: 'done', stopReason: 'end_turn' }
          ])();
          return;
        }

        if (agent.displayName.includes('@analyst')) {
          analystTurn += 1;
          if (analystTurn === 1) {
            // First turn: wait for @researcher if not yet posted
            yield* chunksOf([
              {
                type: 'tool_call_start',
                index: 0,
                callId: 'ana_wait',
                toolName: 'swarm_wait_board'
              },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({ sinceSeq: 2, mentionsOnly: true })
              },
              {
                type: 'usage',
                usage: { inputTokens: 70, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          if (analystTurn === 2) {
            yield* chunksOf([
              { type: 'text_delta', delta: 'Parked awaiting @researcher.' },
              {
                type: 'usage',
                usage: { inputTokens: 75, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
              },
              { type: 'done', stopReason: 'end_turn' }
            ])();
            return;
          }
          if (analystTurn === 3) {
            // Woken by @researcher! Post final report to @coordinator.
            yield* chunksOf([
              {
                type: 'tool_call_start',
                index: 0,
                callId: 'ana_post',
                toolName: 'swarm_post_board'
              },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({
                  content: '@coordinator [done] Synthesized protocol audit from @researcher: all contracts green.'
                })
              },
              {
                type: 'usage',
                usage: { inputTokens: 110, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 35 }
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          yield* chunksOf([
            { type: 'text_delta', delta: 'Reported [done] to @coordinator.' },
            {
              type: 'usage',
              usage: { inputTokens: 115, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
            },
            { type: 'done', stopReason: 'end_turn' }
          ])();
        }
      }
    });

    const sessionHost = new AgentSessionHost({
      orchestrator,
      modelRegistry,
      provider: providerResolver,
      baseTools: () => createCoreToolSet(),
      generalTools: () => createGeneralPurposeTools()
    });
    cleanups.push(() => sessionHost.close());

    const swarmEngine = new SwarmEngine({
      orchestrator,
      sessionHost,
      stallTimeoutMs: 0
    });
    cleanups.push(() => swarmEngine.close());
    sessionHost.attachSwarmEngine(swarmEngine);

    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost,
      swarmEngine,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    const project = await orchestrator.registerProject('Swarm Demo', workspaceRoot);
    const coordinator = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Coordinator',
      modelId: anthropicModel.id
    });

    const swarmEvents: EventEnvelope[] = [];
    const unsubscribe = orchestrator.onEvent((env) => {
      if (env.payload.type === 'swarm.updated') {
        swarmEvents.push(env);
      } else if (env.payload.type === 'run.finished') {
        if (env.agentId === coordinator.agentId && coordinatorTurn === 3) {
          markCoordinatorParked();
        } else {
          const snap = swarmEngine.getSessionForAgent(project.projectId, coordinator.agentId);
          const analyst = snap?.workers.find((w) => w.name === 'analyst');
          if (analyst && env.agentId === analyst.agentId && analystTurn === 2) {
            markAnalystParked();
          }
        }
      }
    });
    cleanups.push(unsubscribe);

    const sendRes = await rpcCall<{ accepted: boolean }>(
      started.baseUrl,
      started.token,
      'session.send',
      {
        projectId: project.projectId,
        agentId: coordinator.agentId,
        prompt: 'Audit v0.3.0 contracts using specialized workers.',
        swarmMode: true
      }
    );
    expect(sendRes.result?.accepted).toBe(true);

    // Wait for coordinator to be woken reactively, retire both workers, and mark swarm completed!
    await waitForCondition(() => {
      const snap = swarmEngine.getSessionForAgent(project.projectId, coordinator.agentId);
      return snap?.status === 'completed' && !sessionHost.isAgentRunning(coordinator.agentId);
    });

    const snapshotRes = await rpcCall<{ swarm: ReturnType<SwarmEngine['getSessionForAgent']> }>(
      started.baseUrl,
      started.token,
      'swarm.getSession',
      {
        projectId: project.projectId,
        agentId: coordinator.agentId
      }
    );
    const snapshot = snapshotRes.result?.swarm;
    expect(snapshot).not.toBeNull();
    expect(snapshot?.status).toBe('completed');
    expect(snapshot?.title).toBe('Cross-Provider Audit');
    expect(snapshot?.workers).toHaveLength(2);

    const researcherWorker = snapshot?.workers.find((w) => w.name === 'researcher');
    const analystWorker = snapshot?.workers.find((w) => w.name === 'analyst');
    expect(researcherWorker?.modelId).toBe('gemini-2.5-pro');
    expect(researcherWorker?.state).toBe('done');
    expect(researcherWorker?.tokensUsed).toBeGreaterThan(0);
    expect(researcherWorker?.turnsCompleted).toBeGreaterThanOrEqual(1);

    expect(analystWorker?.modelId).toBe('deepseek-reasoner');
    expect(analystWorker?.state).toBe('done');
    expect(analystWorker?.tokensUsed).toBeGreaterThan(0);
    expect(analystWorker?.turnsCompleted).toBeGreaterThanOrEqual(2);

    // Verify all 3 heterogeneous providers were invoked
    expect(seenModelsByAgent.get(coordinator.agentId)).toContain('anthropic:claude-sonnet-4-5');
    expect(seenModelsByAgent.get(researcherWorker!.agentId)).toContain('gemini:gemini-2.5-pro');
    expect(seenModelsByAgent.get(analystWorker!.agentId)).toContain('openai-compat:deepseek-reasoner');

    // Verify worker tool boundary (4 worker-safe tools, NO spawn/retire!)
    const workerTools = seenToolNamesByAgent.get(researcherWorker!.agentId) ?? [];
    expect(workerTools).toContain('swarm_post_board');
    expect(workerTools).toContain('swarm_read_board');
    expect(workerTools).toContain('swarm_wait_board');
    expect(workerTools).toContain('swarm_status');
    expect(workerTools).not.toContain('swarm_spawn_worker');
    expect(workerTools).not.toContain('swarm_retire_worker');

    // Verify sequential board entries & live swarm.updated broadcasts
    expect(snapshot?.boardMessages.map((m) => m.seq)).toEqual(
      snapshot?.boardMessages.map((_, idx) => idx + 1)
    );
    expect(swarmEvents.length).toBeGreaterThanOrEqual(4);

    // Verify swarm.getWorkerMessages returns worker transcript & enforces cross-project isolation
    const workerMsgsRes = await rpcCall<{ workerAgentId: string; messages: Array<{ text: string }> }>(
      started.baseUrl,
      started.token,
      'swarm.getWorkerMessages',
      {
        projectId: project.projectId,
        workerAgentId: analystWorker!.agentId
      }
    );
    expect(workerMsgsRes.result?.workerAgentId).toBe(analystWorker!.agentId);
    expect(workerMsgsRes.result?.messages.some((m) => m.text.includes('Reported [done]'))).toBe(true);

    const otherDir = makeTempDir('fugue-swarm-other-');
    const otherProj = await orchestrator.registerProject('Other', otherDir);
    const crossProjErr = await rpcCall(
      started.baseUrl,
      started.token,
      'swarm.getSession',
      {
        projectId: otherProj.projectId,
        agentId: coordinator.agentId
      }
    );
    expect(crossProjErr.error?.message).toMatch(/Cross-project isolation/i);
  });

  it('triggers the zero-token stall watchdog when all swarm agents go idle while active workers remain', async () => {
    const workspaceRoot = makeTempDir('fugue-swarm-watchdog-');
    const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orchestrator.close());

    const model = makeModel('claude-sonnet-4-5', 'anthropic', 'anthropic-messages');
    let coordTurns = 0;

    const providerResolver = (
      agent: { displayName: string },
      _m: ModelProfile
    ): ModelProviderAdapter => ({
      family: 'anthropic',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        if (agent.displayName === 'Lead') {
          coordTurns += 1;
          if (coordTurns === 1) {
            yield* chunksOf([
              { type: 'tool_call_start', index: 0, callId: 'sp1', toolName: 'swarm_spawn_worker' },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({
                  name: 'quiet-worker',
                  roleDirective: 'Silent worker',
                  brief: 'Do work quietly.'
                })
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          if (coordTurns === 2) {
            // Coordinator finishes without waiting or retiring -> leaves swarm idle!
            yield* chunksOf([
              { type: 'text_delta', delta: 'Dispatched quiet-worker.' },
              { type: 'done', stopReason: 'end_turn' }
            ])();
            return;
          }
          // Turn 3: woken by [Swarm Watchdog]! Verify watchdog prompt and retire worker.
          const sawWatchdog = req.messages.some((m) =>
            m.blocks.some((b) => b.type === 'text' && b.text.includes('[Swarm Watchdog]'))
          );
          expect(sawWatchdog).toBe(true);
          if (coordTurns === 3) {
            yield* chunksOf([
              { type: 'tool_call_start', index: 0, callId: 'ret1', toolName: 'swarm_retire_worker' },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({ name: 'quiet-worker', summary: 'Cleaned up after watchdog.' })
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          yield* chunksOf([
            { type: 'text_delta', delta: 'Recovered from stall.' },
            { type: 'done', stopReason: 'end_turn' }
          ])();
          return;
        }

        // Worker completes silently without posting to board
        yield* chunksOf([
          { type: 'text_delta', delta: 'Done silently.' },
          { type: 'done', stopReason: 'end_turn' }
        ])();
      }
    });

    const sessionHost = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [model.id]: model },
      provider: providerResolver
    });
    cleanups.push(() => sessionHost.close());

    const swarmEngine = new SwarmEngine({
      orchestrator,
      sessionHost,
      stallTimeoutMs: 60
    });
    cleanups.push(() => swarmEngine.close());
    sessionHost.attachSwarmEngine(swarmEngine);

    const project = await orchestrator.registerProject('Watchdog Test', workspaceRoot);
    const lead = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Lead',
      modelId: model.id
    });

    await sessionHost.sendPrompt({
      projectId: project.projectId,
      agentId: lead.agentId,
      prompt: '/swarm Run quiet check'
    });

    await waitForCondition(() => {
      const snap = swarmEngine.getSessionForAgent(project.projectId, lead.agentId);
      return snap?.status === 'completed';
    });

    const snap = swarmEngine.getSessionForAgent(project.projectId, lead.agentId);
    expect(snap?.boardMessages.some((m) => m.authorName === 'watchdog')).toBe(true);
  });

  it('aborts active workers immediately via swarm.stopAll emergency brake and enforces maxWorkers', async () => {
    const workspaceRoot = makeTempDir('fugue-swarm-stop-');
    const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orchestrator.close());

    const model = makeModel('claude-sonnet-4-5', 'anthropic', 'anthropic-messages');
    let workerStartedResolve!: () => void;
    const workerStarted = new Promise<void>((resolve) => {
      workerStartedResolve = resolve;
    });
    let workerWasAborted = false;
    let sawMaxWorkerLimitError = false;
    let coordTurn = 0;

    const providerResolver = (
      agent: { displayName: string },
      _m: ModelProfile
    ): ModelProviderAdapter => ({
      family: 'anthropic',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        if (agent.displayName === 'Commander') {
          coordTurn += 1;
          if (coordTurn === 1) {
            yield* chunksOf([
              { type: 'tool_call_start', index: 0, callId: 'sp_a', toolName: 'swarm_spawn_worker' },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({
                  name: 'long-runner',
                  roleDirective: 'Long running worker',
                  brief: 'Run until aborted.'
                })
              },
              { type: 'tool_call_start', index: 1, callId: 'sp_b', toolName: 'swarm_spawn_worker' },
              {
                type: 'tool_call_args_delta',
                index: 1,
                argsDelta: JSON.stringify({
                  name: 'overflow-worker',
                  roleDirective: 'Exceeds maxWorkers=1',
                  brief: 'Should be rejected by maxWorkers limit.'
                })
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          const overflowResult = req.messages
            .filter((m) => m.role === 'tool')
            .flatMap((m) => m.blocks)
            .find((b) => b.type === 'tool_result' && b.callId === 'sp_b');
          if (
            overflowResult?.type === 'tool_result' &&
            overflowResult.isError &&
            overflowResult.content.includes('Swarm worker limit reached')
          ) {
            sawMaxWorkerLimitError = true;
          }
          yield* chunksOf([
            { type: 'text_delta', delta: 'Observed worker limit and started long-runner.' },
            { type: 'done', stopReason: 'end_turn' }
          ])();
          return;
        }

        // Long-running worker blocks until AbortSignal fires
        workerStartedResolve();
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) {
            workerWasAborted = true;
            resolve();
            return;
          }
          req.signal?.addEventListener(
            'abort',
            () => {
              workerWasAborted = true;
              resolve();
            },
            { once: true }
          );
        });
        yield { type: 'done', stopReason: 'end_turn' };
      }
    });

    const sessionHost = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [model.id]: model },
      provider: providerResolver
    });
    cleanups.push(() => sessionHost.close());

    const swarmEngine = new SwarmEngine({
      orchestrator,
      sessionHost,
      defaultMaxWorkers: 1,
      stallTimeoutMs: 0
    });
    cleanups.push(() => swarmEngine.close());
    sessionHost.attachSwarmEngine(swarmEngine);

    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost,
      swarmEngine,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    const project = await orchestrator.registerProject('Stop Test', workspaceRoot);
    const commander = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Commander',
      modelId: model.id
    });

    await sessionHost.sendPrompt({
      projectId: project.projectId,
      agentId: commander.agentId,
      prompt: 'Spawn workers',
      swarmMode: true
    });

    await workerStarted;
    await sessionHost.waitForAgentIdle(commander.agentId);

    // Verify maxWorkers=1 prevented the second worker from spawning and reported clear error
    const beforeStop = swarmEngine.getSessionForAgent(project.projectId, commander.agentId);
    expect(beforeStop?.workers).toHaveLength(1);
    expect(sawMaxWorkerLimitError).toBe(true);

    const stopRes = await rpcCall<{ ok: boolean; swarm: { status: string; workers: Array<{ state: string }> } }>(
      started.baseUrl,
      started.token,
      'swarm.stopAll',
      {
        projectId: project.projectId,
        coordinatorAgentId: commander.agentId
      }
    );
    expect(stopRes.result?.ok).toBe(true);
    expect(stopRes.result?.swarm.status).toBe('stopped');
    expect(stopRes.result?.swarm.workers[0]?.state).toBe('stopped');
    await waitForCondition(() => workerWasAborted);
    expect(workerWasAborted).toBe(true);
  });

  it('mounts general tools + MCP on standalone chats, suspends/resumes ask_user_choice via session.answerChoice, and emits ui.open_url', async () => {
    const generalRoot = makeTempDir('fugue-general-choice-');
    const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orchestrator.close());

    const model = makeModel('claude-sonnet-4-5', 'anthropic', 'anthropic-messages');
    const mockMcpTool: SandboxedTool = {
      definition: {
        name: 'mcp_demo__ping',
        description: 'Demo MCP ping tool.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute() {
        return { ok: true, output: 'pong' };
      }
    };

    let observedStandaloneTools: string[] = [];
    let turn = 0;

    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        turn += 1;
        if (turn === 1) {
          observedStandaloneTools = req.tools.map((t) => t.name);
          yield* chunksOf([
            {
              type: 'tool_call_start',
              index: 0,
              callId: 'choice_1',
              toolName: 'ask_user_choice'
            },
            {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({
                question: 'Which report format do you prefer?',
                options: [
                  { id: 'md', label: 'Markdown' },
                  { id: 'pdf', label: 'PDF' }
                ],
                allowCustomInput: true
              })
            },
            {
              type: 'tool_call_start',
              index: 1,
              callId: 'open_1',
              toolName: 'open_url'
            },
            {
              type: 'tool_call_args_delta',
              index: 1,
              argsDelta: JSON.stringify({
                url: 'https://example.com/report',
                target: 'preview_panel',
                title: 'Live Report'
              })
            },
            { type: 'done', stopReason: 'tool_calls' }
          ])();
          return;
        }

        const toolMsg = req.messages.find((m) => m.role === 'tool');
        const choiceResult = toolMsg?.blocks.find(
          (b) => b.type === 'tool_result' && b.callId === 'choice_1'
        );
        const pickedMarkdown =
          choiceResult?.type === 'tool_result' && choiceResult.content.includes('Markdown');
        yield* chunksOf([
          {
            type: 'text_delta',
            delta: pickedMarkdown ? 'Confirmed Markdown and opened preview.' : 'Unexpected choice.'
          },
          { type: 'done', stopReason: 'end_turn' }
        ])();
      }
    };

    const sessionHost = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [model.id]: model },
      provider,
      baseTools: () => createCoreToolSet(),
      generalTools: () => createGeneralPurposeTools(),
      getExtraTools: () => [mockMcpTool]
    });
    cleanups.push(() => sessionHost.close());

    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost,
      generalWorkspaceRoot: generalRoot,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    await orchestrator.ensureGeneralWorkspace(generalRoot);
    const chat = await orchestrator.createAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      displayName: 'Smart Chat',
      modelId: model.id
    });

    const recordedEvents: EventEnvelope[] = [];
    let requestedChoiceRunId: string | undefined;
    const unsub = orchestrator.onEvent((env) => {
      recordedEvents.push(env);
      if (env.payload.type === 'interaction.choice_requested') {
        requestedChoiceRunId = env.runId;
      }
    });
    cleanups.push(unsub);

    const sendRes = await rpcCall<{ runId: string; accepted: boolean }>(
      started.baseUrl,
      started.token,
      'session.send',
      {
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: chat.agentId,
        prompt: 'Prepare a report and open the preview.'
      }
    );
    expect(sendRes.result?.accepted).toBe(true);

    // Wait until interaction.choice_requested is live
    await waitForCondition(() => requestedChoiceRunId !== undefined);

    // Verify standalone chat got the 4 general tools + MCP tool, and ZERO workspace/collab tools!
    expect(observedStandaloneTools).toEqual(
      expect.arrayContaining([
        'web_search',
        'web_fetch',
        'open_url',
        'ask_user_choice',
        'mcp_demo__ping'
      ])
    );
    expect(observedStandaloneTools).not.toContain('read_file');
    expect(observedStandaloneTools).not.toContain('run_shell');
    expect(observedStandaloneTools).not.toContain('edit_file');
    expect(observedStandaloneTools).not.toContain('collab_post_board');

    // Verify session.getHistory exposes live pendingChoices while suspended
    const histWhilePending = await rpcCall<{
      pendingChoices?: Array<{ callId: string; question: string }>;
    }>(started.baseUrl, started.token, 'session.getHistory', {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: chat.agentId
    });
    expect(histWhilePending.result?.pendingChoices).toHaveLength(1);
    expect(histWhilePending.result?.pendingChoices?.[0]?.callId).toBe('choice_1');

    // Answer the choice via session.answerChoice RPC
    const ansRes = await rpcCall<{ ok: boolean; callId: string }>(
      started.baseUrl,
      started.token,
      'session.answerChoice',
      {
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: chat.agentId,
        runId: requestedChoiceRunId!,
        callId: 'choice_1',
        selectedOptionIds: ['md']
      }
    );
    expect(ansRes.result).toEqual({ ok: true, callId: 'choice_1' });

    await sessionHost.waitForAgentIdle(chat.agentId);

    const eventTypes = recordedEvents.map((e) => e.payload.type);
    expect(eventTypes).toContain('interaction.choice_requested');
    expect(eventTypes).toContain('interaction.choice_resolved');
    expect(eventTypes).toContain('ui.open_url');

    const openUrlEvent = recordedEvents.find((e) => e.payload.type === 'ui.open_url');
    expect(openUrlEvent?.payload).toMatchObject({
      type: 'ui.open_url',
      url: 'https://example.com/report',
      target: 'preview_panel',
      title: 'Live Report'
    });

    const finalMsgs = sessionHost.getAgentMessages(chat.agentId);
    const lastAssistant = finalMsgs.filter((m) => m.role === 'assistant').at(-1);
    const finalText = lastAssistant?.blocks.find((b) => b.type === 'text');
    expect(finalText?.type === 'text' ? finalText.text : '').toContain(
      'Confirmed Markdown and opened preview.'
    );
  });

  it('persists clamped swarmMaxWorkers (3..8) via preferences.update and throttles concurrent run_shell via AdaptiveResourceGovernor', async () => {
    const dataDir = makeTempDir('fugue-pref-gov-data-');
    const workspaceRoot = makeTempDir('fugue-pref-gov-ws-');
    const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orchestrator.close());

    const runtimeSettings = new RuntimeSettingsStore({ dataDir });
    const resourceGovernor = new AdaptiveResourceGovernor({
      probeHardware: () => ({
        cpuCores: 4,
        totalMemBytes: 8 * 1024 ** 3,
        freeMemBytes: 4 * 1024 ** 3,
        platform: 'darwin',
        arch: 'arm64'
      })
    });

    let activeShellCount = 0;
    let peakShellCount = 0;
    const mockShellTool: SandboxedTool = {
      definition: {
        name: 'run_shell',
        description: 'Mock heavy shell tool.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      async execute() {
        activeShellCount += 1;
        peakShellCount = Math.max(peakShellCount, activeShellCount);
        await new Promise((r) => setTimeout(r, 40));
        activeShellCount -= 1;
        return { ok: true, output: 'shell ok' };
      }
    };

    const model = makeModel('claude-sonnet-4-5', 'anthropic', 'anthropic-messages');
    let callCounter = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        if (req.messages.at(-1)?.role !== 'tool') {
          callCounter += 1;
          yield* chunksOf([
            { type: 'tool_call_start', index: 0, callId: `sh_${callCounter}`, toolName: 'run_shell' },
            { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' },
            { type: 'done', stopReason: 'tool_calls' }
          ])();
          return;
        }
        yield* chunksOf([
          { type: 'text_delta', delta: 'Shell completed.' },
          { type: 'done', stopReason: 'end_turn' }
        ])();
      }
    };

    const sessionHost = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [model.id]: model },
      provider,
      resourceGovernor,
      baseTools: () => [mockShellTool]
    });
    cleanups.push(() => sessionHost.close());

    const swarmEngine = new SwarmEngine({
      orchestrator,
      sessionHost,
      stallTimeoutMs: 0,
      getMaxWorkers: () => runtimeSettings.getGeneralPreferences().swarmMaxWorkers
    });
    cleanups.push(() => swarmEngine.close());
    sessionHost.attachSwarmEngine(swarmEngine);

    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost,
      swarmEngine,
      runtimeSettings,
      resourceGovernor,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    // 1. Default Swarm max workers is 5; updating via preferences.update clamps cleanly to 3..8 and persists
    expect(swarmEngine.resolveMaxWorkers()).toBe(5);

    const lowUpdate = await rpcCall<{ preferences: { swarmMaxWorkers?: number } }>(
      started.baseUrl,
      started.token,
      'preferences.update',
      { swarmMaxWorkers: 1 }
    );
    expect(lowUpdate.result?.preferences.swarmMaxWorkers).toBe(3);
    expect(swarmEngine.resolveMaxWorkers()).toBe(3);

    const highUpdate = await rpcCall<{ preferences: { swarmMaxWorkers?: number } }>(
      started.baseUrl,
      started.token,
      'preferences.update',
      { swarmMaxWorkers: 14 }
    );
    expect(highUpdate.result?.preferences.swarmMaxWorkers).toBe(8);
    expect(swarmEngine.resolveMaxWorkers()).toBe(8);

    const reloadedStore = new RuntimeSettingsStore({ dataDir });
    expect(reloadedStore.getGeneralPreferences().swarmMaxWorkers).toBe(8);

    // 2. system.resourceStatus exposes adaptive hardware profile
    const statusRes = await rpcCall<{
      status: { profile: { tier: string; maxConcurrentRuns: number; maxConcurrentHeavyTools: number } };
    }>(started.baseUrl, started.token, 'system.resourceStatus', {});
    expect(statusRes.result?.status.profile).toMatchObject({
      tier: 'constrained',
      maxConcurrentRuns: 3,
      maxConcurrentHeavyTools: 1
    });

    // 3. Two simultaneous agents calling run_shell are bounded strictly to peakShellCount === 1
    const project = await orchestrator.registerProject('Gov Project', workspaceRoot);
    const agentA = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Agent A',
      modelId: model.id
    });
    const agentB = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Agent B',
      modelId: model.id
    });

    await Promise.all([
      sessionHost.runAgent({ projectId: project.projectId, agentId: agentA.agentId, prompt: 'runA' }),
      sessionHost.runAgent({ projectId: project.projectId, agentId: agentB.agentId, prompt: 'runB' })
    ]);
    expect(peakShellCount).toBe(1);
    expect(resourceGovernor.getStatus().activeHeavyTools).toBe(0);
    expect(resourceGovernor.getStatus().activeRuns).toBe(0);
  });

  it('persists Swarm sessions + swarm_workers in SQLite across daemon restarts and auto-resumes interrupted active sessions', async () => {
    const tempRoot = makeTempDir('fugue-swarm-restart-');
    const workspaceRoot = makeTempDir('fugue-swarm-restart-ws-');
    const dbPath = path.join(tempRoot, 'orchestrator.sqlite');

    const model = makeModel('claude-sonnet-4-5', 'anthropic', 'anthropic-messages');
    let coordTurn = 0;
    let auditorTurn = 0;

    const providerResolver = (
      agent: { displayName: string },
      _m: ModelProfile
    ): ModelProviderAdapter => ({
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        if (agent.displayName === 'Restart Lead') {
          coordTurn += 1;
          if (coordTurn === 1) {
            yield* chunksOf([
              { type: 'tool_call_start', index: 0, callId: 'sp_auditor', toolName: 'swarm_spawn_worker' },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({
                  name: 'auditor',
                  roleDirective: 'Inspect SQLite persistence invariants.',
                  brief: 'Post your initial findings to the board.',
                  title: 'Restart Survival Audit',
                  goal: 'Verify swarm state persists cleanly across daemon restart'
                })
              },
              {
                type: 'usage',
                usage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 30 }
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          if (coordTurn === 3) {
            yield* chunksOf([
              { type: 'tool_call_start', index: 0, callId: 'ret_auditor', toolName: 'swarm_retire_worker' },
              {
                type: 'tool_call_args_delta',
                index: 0,
                argsDelta: JSON.stringify({
                  name: 'auditor',
                  summary: 'Verified SQLite swarm_workers survival and completed post-restart review.'
                })
              },
              { type: 'done', stopReason: 'tool_calls' }
            ])();
            return;
          }
          yield* chunksOf([
            { type: 'text_delta', delta: 'Dispatched @auditor; awaiting report.' },
            {
              type: 'usage',
              usage: { inputTokens: 110, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 15 }
            },
            { type: 'done', stopReason: 'end_turn' }
          ])();
          return;
        }

        auditorTurn += 1;
        if (auditorTurn === 1) {
          yield* chunksOf([
            { type: 'tool_call_start', index: 0, callId: 'aud_post', toolName: 'swarm_post_board' },
            {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({
                content: 'SQLite swarm_sessions checkpoint recorded before restart.'
              })
            },
            {
              type: 'usage',
              usage: { inputTokens: 90, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 25 }
            },
            { type: 'done', stopReason: 'tool_calls' }
          ])();
          return;
        }
        yield* chunksOf([
          { type: 'text_delta', delta: 'Checkpoint posted on board.' },
          {
            type: 'usage',
            usage: { inputTokens: 95, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 12 }
          },
          { type: 'done', stopReason: 'end_turn' }
        ])();
      }
    });

    // Session 1: Start Swarm and let worker post a board entry while session remains active
    const orch1 = new LocalWorkspaceOrchestrator({ dbPath });
    const host1 = new AgentSessionHost({
      orchestrator: orch1,
      modelRegistry: { [model.id]: model },
      provider: providerResolver
    });
    const swarm1 = new SwarmEngine({
      orchestrator: orch1,
      sessionHost: host1,
      stallTimeoutMs: 0
    });
    host1.attachSwarmEngine(swarm1);

    const project = await orch1.registerProject('Restart Swarm Project', workspaceRoot);
    const coordinator = await orch1.createAgent({
      projectId: project.projectId,
      displayName: 'Restart Lead',
      modelId: model.id
    });

    await host1.sendPrompt({
      projectId: project.projectId,
      agentId: coordinator.agentId,
      prompt: 'Launch restart persistence audit.',
      swarmMode: true
    });

    await waitForCondition(() => {
      const snap = swarm1.getSessionForAgent(project.projectId, coordinator.agentId);
      const auditor = snap?.workers.find((w) => w.name === 'auditor');
      return (
        snap !== null &&
        snap.boardMessages.length >= 2 &&
        auditor !== undefined &&
        auditor.turnsCompleted >= 1 &&
        !host1.isAgentRunning(coordinator.agentId) &&
        !host1.isAgentRunning(auditor.agentId)
      );
    });

    const beforeRestart = swarm1.getSessionForAgent(project.projectId, coordinator.agentId);
    expect(beforeRestart).not.toBeNull();
    expect(beforeRestart?.status).toBe('active');
    expect(beforeRestart?.title).toBe('Restart Survival Audit');
    expect(beforeRestart?.workers).toHaveLength(1);
    const workerBefore = beforeRestart!.workers[0]!;
    expect(workerBefore.tokensUsed).toBeGreaterThan(0);
    expect(swarm1.hasSwarmForAgent(coordinator.agentId)).toBe(true);

    // Simulate full daemon shutdown / restart
    swarm1.close();
    host1.close();
    orch1.close();

    // Session 2: Fresh orchestrator + sessionHost + SwarmEngine reading the same SQLite DB
    const orch2 = new LocalWorkspaceOrchestrator({ dbPath });
    cleanups.push(() => orch2.close());
    const host2 = new AgentSessionHost({
      orchestrator: orch2,
      modelRegistry: { [model.id]: model },
      provider: providerResolver
    });
    cleanups.push(() => host2.close());
    const swarm2 = new SwarmEngine({
      orchestrator: orch2,
      sessionHost: host2,
      stallTimeoutMs: 0
    });
    cleanups.push(() => swarm2.close());
    host2.attachSwarmEngine(swarm2);

    const afterRestart = swarm2.getSessionForAgent(project.projectId, coordinator.agentId);
    expect(afterRestart).not.toBeNull();
    expect(afterRestart?.swarmId).toBe(beforeRestart?.swarmId);
    expect(afterRestart?.groupId).toBe(beforeRestart?.groupId);
    expect(afterRestart?.title).toBe('Restart Survival Audit');
    expect(afterRestart?.goal).toBe('Verify swarm state persists cleanly across daemon restart');
    expect(afterRestart?.status).toBe('active');
    expect(afterRestart?.workers).toHaveLength(1);
    expect(afterRestart?.workers[0]).toMatchObject({
      agentId: workerBefore.agentId,
      name: 'auditor',
      state: 'waiting',
      tokensUsed: workerBefore.tokensUsed,
      turnsCompleted: workerBefore.turnsCompleted
    });
    expect(afterRestart?.boardMessages).toEqual(beforeRestart?.boardMessages);
    expect(orch2.store.listSwarmWorkers(beforeRestart!.swarmId)).toHaveLength(1);

    // Worker lookup also resolves the persisted active snapshot
    const viaWorker = swarm2.getSessionForAgent(project.projectId, workerBefore.agentId);
    expect(viaWorker?.swarmId).toBe(beforeRestart?.swarmId);
    expect(swarm2.hasSwarmForAgent(coordinator.agentId)).toBe(true);
    expect(swarm2.getActiveSwarmRoleForAgent(coordinator.agentId)).toBe('coordinator');
    expect(swarm2.getActiveSwarmRoleForAgent(workerBefore.agentId)).toBe('worker');

    // Auto-resume wakes @coordinator on the rehydrated active swarm and drives it to 'completed'!
    const resumed = await swarm2.autoResumeInterruptedSwarms();
    expect(resumed.resumedSwarmIds).toContain(beforeRestart!.swarmId);

    await waitForCondition(() => {
      const snap = swarm2.getSessionForAgent(project.projectId, coordinator.agentId);
      return snap?.status === 'completed' && !host2.isAgentRunning(coordinator.agentId);
    });

    const completedAfterResume = swarm2.getSessionForAgent(project.projectId, coordinator.agentId);
    expect(completedAfterResume?.status).toBe('completed');
    expect(completedAfterResume?.workers[0]?.state).toBe('done');
  });
});
