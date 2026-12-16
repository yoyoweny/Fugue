import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BridgeDispatchParams, ExternalRuntimeBridge } from '@fugue/bridges';
import type { IngestDocumentResult, KnowledgeSectionContent } from '@fugue/knowledge';
import {
  createEventEnvelope,
  type BoardMessage,
  type DaemonHandshakeBeacon,
  type EventEnvelope,
  type InferenceRequest,
  type JsonRpcResponse,
  type KnowledgeChunkHit,
  type KnowledgeCollection,
  type KnowledgeDocumentMeta,
  type ModelListProfilesRpcResult,
  type ModelProfile,
  type ModelProviderAdapter,
  type ProviderStreamChunk,
  type SessionAbortRpcResult,
  type SessionSendRpcResult
} from '@fugue/protocol';
import { ModelRegistry } from '@fugue/providers';
import {
  AgentSessionHost,
  LocalDaemonGateway,
  LocalWorkspaceOrchestrator,
  startLocalDaemonFromEnv,
  type RunningLocalDaemon
} from './index.js';

const tempDirs: string[] = [];
const daemonsToStop: RunningLocalDaemon[] = [];
const gatewaysToStop: LocalDaemonGateway[] = [];
const hostsToClose: AgentSessionHost[] = [];
const orchestratorsToClose: LocalWorkspaceOrchestrator[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface ParsedSseEvent {
  id: number;
  event: string;
  data: EventEnvelope;
}

function parseSseFrames(buffer: string): { events: ParsedSseEvent[]; rest: string } {
  const events: ParsedSseEvent[] = [];
  const chunks = buffer.split('\n\n');
  const rest = chunks.pop() ?? '';

  for (const chunk of chunks) {
    const lines = chunk.split('\n').filter((line) => line.trim().length > 0 && !line.startsWith(':'));
    if (lines.length === 0) {
      continue;
    }
    let id = 0;
    let event = '';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('id:')) {
        id = Number.parseInt(line.slice(3).trim(), 10);
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      events.push({
        id,
        event,
        data: JSON.parse(dataLines.join('\n')) as EventEnvelope
      });
    }
  }

  return { events, rest };
}

function createScriptedNativeProvider(
  respond: (req: InferenceRequest, callIndex: number) => ProviderStreamChunk[]
): ModelProviderAdapter {
  let idx = 0;
  return {
    family: 'openai-compat',
    async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
      const current = idx;
      idx += 1;
      for (const chunk of respond(request, current)) {
        yield chunk;
      }
    }
  };
}

function createMockBridge(
  engineType: 'bridge:opencode' | 'bridge:codex',
  options?: {
    replyPrefix?: string;
    holdUntilAborted?: boolean;
    onDispatch?: (params: BridgeDispatchParams) => void;
  }
): ExternalRuntimeBridge {
  return {
    engineType,
    capabilities: {
      supportsInteractiveApproval: false,
      supportsSessionHistory: true,
      supportsMidRunModelSwitch: false,
      supportsTokenUsage: true
    },
    async isAvailable(): Promise<boolean> {
      return true;
    },
    async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
      options?.onDispatch?.(params);
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T): EventEnvelope<T> => {
        seq += 1;
        return createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          groupId: params.groupId,
          runId: params.runId,
          seq,
          payload
        });
      };

      yield next({
        type: 'run.started',
        modelId: engineType,
        workspaceRoot: params.workspaceRoot
      });

      if (options?.holdUntilAborted) {
        await new Promise<void>((resolve) => {
          if (params.signal?.aborted) {
            resolve();
            return;
          }
          params.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        yield next({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: {
            inputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0
          }
        });
        return;
      }

      const deltaText = `${options?.replyPrefix ?? engineType}: handled "${params.prompt.slice(0, 48)}"`;
      yield next({
        type: 'message.delta',
        turn: 1,
        channel: 'text',
        delta: deltaText
      });

      yield next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: {
          inputTokens: 64,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 20
        }
      });
    }
  };
}

afterEach(async () => {
  while (daemonsToStop.length > 0) {
    const daemon = daemonsToStop.pop();
    if (daemon) {
      await daemon.shutdown();
    }
  }
  while (gatewaysToStop.length > 0) {
    const gw = gatewaysToStop.pop();
    if (gw) {
      await gw.stop();
    }
  }
  while (hostsToClose.length > 0) {
    const host = hostsToClose.pop();
    if (host) {
      host.close();
    }
  }
  while (orchestratorsToClose.length > 0) {
    const orch = orchestratorsToClose.pop();
    if (orch) {
      orch.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Stage 4 hybrid external bridge orchestration, desktop RPCs, and Sidecar daemon', () => {
  it('orchestrates native + bridge:opencode + bridge:codex agents concurrently inside one CollabGroup with live SSE streaming and abort support', async () => {
    const root = await makeTempDir('ca-stage4-hybrid-');
    const workspaceDir = join(root, 'repo');
    await mkdir(workspaceDir, { recursive: true });

    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);

    const modelRegistry = new ModelRegistry();
    const project = await orch.registerProject('Hybrid Team Repo', workspaceDir);

    const nativeLead = await orch.createAgent({
      agentId: 'agent_lead',
      projectId: project.projectId,
      displayName: 'Lead-Native',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });
    const openCodeAgent = await orch.createAgent({
      agentId: 'agent_opencode',
      projectId: project.projectId,
      displayName: 'FE-OpenCode',
      engineType: 'bridge:opencode',
      modelId: 'opencode-default'
    });
    const codexAgent = await orch.createAgent({
      agentId: 'agent_codex',
      projectId: project.projectId,
      displayName: 'BE-Codex',
      engineType: 'bridge:codex',
      modelId: 'codex-default'
    });

    const group = await orch.formOrUpdateCollabGroup({
      projectId: project.projectId,
      name: 'Hybrid Squad',
      sharedGoal: 'Co-deliver web UI and API across native + OpenCode + Codex runtimes',
      leadAgentId: nativeLead.agentId,
      members: [
        { agentId: nativeLead.agentId, memberAlias: 'lead', roleDirective: 'Coordinate work' },
        { agentId: openCodeAgent.agentId, memberAlias: 'opencode', roleDirective: 'Frontend via OpenCode' },
        { agentId: codexAgent.agentId, memberAlias: 'codex', roleDirective: 'Backend via Codex CLI' }
      ]
    });

    const openCodeDispatches: BridgeDispatchParams[] = [];
    const codexDispatches: BridgeDispatchParams[] = [];

    const openCodeBridge = createMockBridge('bridge:opencode', {
      replyPrefix: 'OpenCode',
      onDispatch: (p) => openCodeDispatches.push(p)
    });
    const codexBridge = createMockBridge('bridge:codex', {
      replyPrefix: 'Codex',
      onDispatch: (p) => codexDispatches.push(p)
    });

    const nativeProvider = createScriptedNativeProvider((_req, idx) => {
      if (idx === 0) {
        return [
          {
            type: 'tool_call_start',
            index: 0,
            callId: 'call_wake_bridges',
            toolName: 'collab_post_board'
          },
          {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              groupId: group.groupId,
              mentions: ['opencode', 'codex'],
              content: '@opencode build checkout UI and @codex build order endpoint in parallel.'
            })
          },
          { type: 'tool_call_end', index: 0 },
          {
            type: 'usage',
            usage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 30 }
          },
          { type: 'done', stopReason: 'tool_calls' }
        ];
      }
      return [
        { type: 'text_delta', delta: 'Dispatched @opencode and @codex in parallel.' },
        {
          type: 'usage',
          usage: { inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 }
        },
        { type: 'done', stopReason: 'end_turn' }
      ];
    });

    const sessionHost = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry,
      provider: nativeProvider,
      bridges: {
        'bridge:opencode': openCodeBridge,
        'bridge:codex': codexBridge
      },
      autoStartOnWakeup: true
    });
    hostsToClose.push(sessionHost);

    const gateway = new LocalDaemonGateway(orch, {
      sessionHost,
      modelRegistry,
      sseHeartbeatMs: 0
    });
    gatewaysToStop.push(gateway);
    const started = await gateway.start();

    const callRpc = async <T>(id: number, method: string, params?: Record<string, unknown>): Promise<T> => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
      });
      const json = (await res.json()) as JsonRpcResponse<T>;
      if (!('result' in json)) {
        throw new Error(`RPC ${method} failed: ${JSON.stringify(json.error)}`);
      }
      return json.result;
    };

    // Open live SSE stream to observe interleaved events across all 3 engines
    const sseAbort = new AbortController();
    const sseRes = await fetch(
      `${started.baseUrl}/events?projectId=${project.projectId}&lastSeenSeq=0`,
      {
        headers: {
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        signal: sseAbort.signal
      }
    );
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    const sseEvents: ParsedSseEvent[] = [];

    const readUntil = async (predicate: () => boolean): Promise<void> => {
      while (!predicate()) {
        const { value, done } = await reader.read();
        if (done) {
          throw new Error('SSE stream ended prematurely.');
        }
        sseBuf += decoder.decode(value, { stream: true });
        const parsed = parseSseFrames(sseBuf);
        sseBuf = parsed.rest;
        sseEvents.push(...parsed.events);
      }
    };

    // Kick off Native Lead via session.send -> wakes both bridged teammates concurrently
    const sendRes = await callRpc<SessionSendRpcResult>(1, 'session.send', {
      projectId: project.projectId,
      agentId: nativeLead.agentId,
      prompt: 'Coordinate OpenCode and Codex teammates.'
    });
    expect(sendRes.accepted).toBe(true);

    // Wait until all 3 agents emit run.finished over SSE
    await readUntil(() => {
      const finishedAgents = new Set(
        sseEvents
          .filter((e) => e.data.payload.type === 'run.finished')
          .map((e) => e.data.agentId)
      );
      return (
        finishedAgents.has(nativeLead.agentId) &&
        finishedAgents.has(openCodeAgent.agentId) &&
        finishedAgents.has(codexAgent.agentId)
      );
    });

    await Promise.all([
      sessionHost.waitForAgentIdle(nativeLead.agentId),
      sessionHost.waitForAgentIdle(openCodeAgent.agentId),
      sessionHost.waitForAgentIdle(codexAgent.agentId)
    ]);

    // Verify exact BridgeDispatchParams forwarded to both bridges
    expect(openCodeDispatches).toHaveLength(1);
    expect(openCodeDispatches[0]?.projectId).toBe(project.projectId);
    expect(openCodeDispatches[0]?.agentId).toBe(openCodeAgent.agentId);
    expect(openCodeDispatches[0]?.groupId).toBe(group.groupId);
    expect(openCodeDispatches[0]?.workspaceRoot).toBe(project.workspaceRoot);

    expect(codexDispatches).toHaveLength(1);
    expect(codexDispatches[0]?.projectId).toBe(project.projectId);
    expect(codexDispatches[0]?.agentId).toBe(codexAgent.agentId);
    expect(codexDispatches[0]?.groupId).toBe(group.groupId);

    // Verify monotonic contiguous SSE seqs and mixed engine events
    const seqs = sseEvents.map((e) => e.id);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect(
      sseEvents.some(
        (e) =>
          e.data.agentId === openCodeAgent.agentId &&
          e.data.payload.type === 'message.delta' &&
          e.data.payload.delta.includes('OpenCode:')
      )
    ).toBe(true);
    expect(
      sseEvents.some(
        (e) =>
          e.data.agentId === codexAgent.agentId &&
          e.data.payload.type === 'message.delta' &&
          e.data.payload.delta.includes('Codex:')
      )
    ).toBe(true);

    // All agents cleanly returned to WAITING
    expect(orch.store.getAgent(nativeLead.agentId)?.lifecycleState).toBe('WAITING');
    expect(orch.store.getAgent(openCodeAgent.agentId)?.lifecycleState).toBe('WAITING');
    expect(orch.store.getAgent(codexAgent.agentId)?.lifecycleState).toBe('WAITING');

    // Test aborting an active bridged agent via session.abort RPC
    sessionHost.registerBridge(
      createMockBridge('bridge:codex', {
        holdUntilAborted: true
      })
    );

    const abortRun = await callRpc<SessionSendRpcResult>(2, 'session.send', {
      projectId: project.projectId,
      agentId: codexAgent.agentId,
      prompt: 'Long running external codex task'
    });
    expect(abortRun.accepted).toBe(true);

    await readUntil(() =>
      sseEvents.some(
        (e) => e.data.runId === abortRun.runId && e.data.payload.type === 'run.started'
      )
    );
    expect(orch.store.getAgent(codexAgent.agentId)?.lifecycleState).toBe('WORKING');

    const abortResult = await callRpc<SessionAbortRpcResult>(3, 'session.abort', {
      projectId: project.projectId,
      agentId: codexAgent.agentId,
      runId: abortRun.runId
    });
    expect(abortResult).toEqual({ ok: true, aborted: true });

    await readUntil(() =>
      sseEvents.some(
        (e) =>
          e.data.runId === abortRun.runId &&
          e.data.payload.type === 'run.finished' &&
          e.data.payload.status === 'aborted'
      )
    );
    await sessionHost.waitForAgentIdle(codexAgent.agentId);
    expect(orch.store.getAgent(codexAgent.agentId)?.lifecycleState).toBe('WAITING');

    await reader.cancel().catch(() => {});
    sseAbort.abort();
  });

  it('serves collab.listBoardMessages (cursor-safe), model.listProfiles/model.updateSweetSpot, and full 8-RPC KB lifecycle via Sidecar startLocalDaemonFromEnv', async () => {
    const root = await makeTempDir('ca-stage4-sidecar-');
    const dataDir = join(root, 'daemon-data');
    const workspaceDir = join(root, 'workspace');
    await mkdir(workspaceDir, { recursive: true });

    const preSharedToken = randomBytes(32).toString('hex');
    const capturedBeacons: string[] = [];

    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DAEMON_TOKEN: preSharedToken,
        FUGUE_DAEMON_PORT: '0',
        FUGUE_ALLOWED_ORIGINS: 'tauri://localhost,http://127.0.0.1:5173',
        FUGUE_DATA_DIR: dataDir
      },
      {
        emitBeaconToStdout: false,
        beaconWriter: (line) => capturedBeacons.push(line),
        sseHeartbeatMs: 0
      }
    );
    daemonsToStop.push(daemon);

    // Verify Sidecar beacon & persistent SQLite files inside FUGUE_DATA_DIR
    expect(daemon.started.token).toBe(preSharedToken);
    expect(daemon.started.port).toBeGreaterThan(0);
    expect(capturedBeacons).toHaveLength(1);
    expect(JSON.parse(capturedBeacons[0]!) as DaemonHandshakeBeacon).toEqual({
      port: daemon.started.port,
      status: 'ready'
    });
    expect((await stat(join(dataDir, 'orchestrator.sqlite'))).isFile()).toBe(true);
    expect((await stat(join(dataDir, 'knowledge.sqlite'))).isFile()).toBe(true);

    const rawRpc = async <T>(
      id: number,
      method: string,
      params?: Record<string, unknown>
    ): Promise<JsonRpcResponse<T>> => {
      const res = await fetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${preSharedToken}`,
          Origin: 'http://127.0.0.1:5173'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
      });
      expect(res.status).toBe(200);
      return (await res.json()) as JsonRpcResponse<T>;
    };

    const callRpc = async <T>(
      id: number,
      method: string,
      params?: Record<string, unknown>
    ): Promise<T> => {
      const json = await rawRpc<T>(id, method, params);
      if (!('result' in json)) {
        throw new Error(`RPC ${method} failed: ${JSON.stringify(json.error)}`);
      }
      return json.result;
    };

    // 1. collab.listBoardMessages: read-only pagination without modifying agent_board_cursors
    const project = await callRpc<{ projectId: string }>(1, 'project.register', {
      name: 'Desktop Workbench Proj',
      workspaceRoot: workspaceDir
    });
    const lead = await callRpc<{ agentId: string }>(2, 'agent.create', {
      projectId: project.projectId,
      displayName: 'Lead',
      modelId: 'gpt-4.1'
    });
    const dev = await callRpc<{ agentId: string }>(3, 'agent.create', {
      projectId: project.projectId,
      displayName: 'Dev',
      modelId: 'gpt-4.1'
    });
    const group = await callRpc<{ groupId: string }>(4, 'collab.formOrUpdateGroup', {
      projectId: project.projectId,
      name: 'Board History Group',
      sharedGoal: 'Verify read-only board history',
      leadAgentId: lead.agentId,
      members: [
        { agentId: lead.agentId, memberAlias: 'lead', roleDirective: 'Lead' },
        { agentId: dev.agentId, memberAlias: 'dev', roleDirective: 'Dev' }
      ]
    });

    await callRpc(5, 'collab.postBoard', {
      groupId: group.groupId,
      authorAgentId: lead.agentId,
      content: 'Msg 1: Kickoff'
    });
    await callRpc(6, 'collab.postBoard', {
      groupId: group.groupId,
      authorAgentId: dev.agentId,
      content: 'Msg 2: Spec review'
    });
    await callRpc(7, 'collab.postBoard', {
      groupId: group.groupId,
      authorAgentId: lead.agentId,
      content: 'Msg 3: Approved'
    });

    const allBoardMsgs = await callRpc<BoardMessage[]>(8, 'collab.listBoardMessages', {
      groupId: group.groupId
    });
    expect(allBoardMsgs).toHaveLength(3);
    expect(allBoardMsgs.map((m) => m.content)).toEqual([
      'Msg 1: Kickoff',
      'Msg 2: Spec review',
      'Msg 3: Approved'
    ]);

    const slicedBoardMsgs = await callRpc<BoardMessage[]>(9, 'collab.listBoardMessages', {
      groupId: group.groupId,
      afterSeq: allBoardMsgs[0]!.msgSeq,
      limit: 1
    });
    expect(slicedBoardMsgs).toHaveLength(1);
    expect(slicedBoardMsgs[0]?.content).toBe('Msg 2: Spec review');

    // Cursor for dev must remain 0 (read-only query never mutates cursors!)
    expect(daemon.store.getAgentBoardCursor(group.groupId, dev.agentId)).toBe(0);

    // 2. model.listProfiles & model.updateSweetSpot (valid + out-of-window rejection)
    const listedModels = await callRpc<ModelListProfilesRpcResult>(10, 'model.listProfiles');
    expect(listedModels.models.length).toBeGreaterThanOrEqual(5);
    const gpt41 = listedModels.models.find((m) => m.id === 'gpt-4.1');
    expect(gpt41).toBeDefined();

    const updatedProfile = await callRpc<ModelProfile>(11, 'model.updateSweetSpot', {
      modelId: 'gpt-4.1',
      effectiveContextLimit: 512_000
    });
    expect(updatedProfile.effectiveContextLimit).toBe(512_000);

    // Exceeding physical maxContextWindow MUST be rejected cleanly by validateSweetSpotConfig
    const overflowResp = await rawRpc<ModelProfile>(12, 'model.updateSweetSpot', {
      modelId: 'gpt-4.1',
      effectiveContextLimit: 5_000_000
    });
    expect('error' in overflowResp).toBe(true);
    if ('error' in overflowResp) {
      expect(overflowResp.error.code).toBe(-32000);
      expect(overflowResp.error.message).toContain('effectiveContextLimit');
    }
    // Previous valid value must stay intact after rejected update
    expect(daemon.modelRegistry.get('gpt-4.1')?.effectiveContextLimit).toBe(512_000);

    // 3. Full 8-RPC Desktop Knowledge Base Management & Temporal Retrieval Suite
    // 3.1 kb.createCollection
    const createdCol = await callRpc<KnowledgeCollection>(13, 'kb.createCollection', {
      name: 'Release Governance Docs',
      scope: 'project',
      projectId: project.projectId,
      defaultTier: 'internal'
    });
    expect(createdCol.name).toBe('Release Governance Docs');
    expect(createdCol.scope).toBe('project');
    expect(createdCol.projectId).toBe(project.projectId);

    // 3.2 kb.listCollections
    const listedCols = await callRpc<KnowledgeCollection[]>(14, 'kb.listCollections', {
      scope: 'project',
      projectId: project.projectId
    });
    expect(listedCols.map((c) => c.collectionId)).toEqual([createdCol.collectionId]);

    // 3.3 kb.ingestDocument (v1.0 then v2.0 superseding v1.0 in the same lineage)
    const ingestV1 = await callRpc<IngestDocumentResult>(15, 'kb.ingestDocument', {
      collectionId: createdCol.collectionId,
      lineageId: 'POL-DEPLOY-01',
      title: 'Production Canary Rollout Policy',
      version: 'v1.0',
      effectiveFrom: '2025-01-01',
      accessTier: 'internal',
      sourceUri: 'policies/canary-v1.md',
      content: [
        '# Production Canary Rollout Policy',
        '',
        '## Traffic Gate',
        'Canary rollout requires 10 percent traffic for 30 minutes under rule CANARY-GATE-V1.'
      ].join('\n')
    });
    expect(ingestV1.status).toBe('ingested');

    const ingestV2 = await callRpc<IngestDocumentResult>(16, 'kb.ingestDocument', {
      collectionId: createdCol.collectionId,
      lineageId: 'POL-DEPLOY-01',
      title: 'Production Canary Rollout Policy',
      version: 'v2.0',
      effectiveFrom: '2026-06-01',
      accessTier: 'internal',
      sourceUri: 'policies/canary-v2.md',
      changeSummary: 'Tightened initial canary exposure to 5% for 60 minutes.',
      content: [
        '# Production Canary Rollout Policy',
        '',
        '## Traffic Gate',
        'Canary rollout requires 5 percent traffic for 60 minutes under rule CANARY-GATE-V2.'
      ].join('\n')
    });
    expect(ingestV2.status).toBe('ingested');
    expect(ingestV2.supersededDocId).toBe(ingestV1.doc.docId);

    // 3.4 kb.listDocuments (unfiltered vs active-only)
    const allDocs = await callRpc<KnowledgeDocumentMeta[]>(17, 'kb.listDocuments', {
      collectionId: createdCol.collectionId
    });
    expect(allDocs).toHaveLength(2);

    const activeDocs = await callRpc<KnowledgeDocumentMeta[]>(18, 'kb.listDocuments', {
      collectionId: createdCol.collectionId,
      status: 'active'
    });
    expect(activeDocs).toHaveLength(1);
    expect(activeDocs[0]?.version).toBe('v2.0');

    // 3.5 kb.search (current active version vs historical asOfDate lookup)
    const activeHits = await callRpc<KnowledgeChunkHit[]>(19, 'kb.search', {
      projectId: project.projectId,
      query: 'CANARY-GATE-V2 traffic',
      allowedTiers: ['public', 'internal'],
      lineageId: 'POL-DEPLOY-01'
    });
    expect(activeHits.length).toBeGreaterThanOrEqual(1);
    expect(activeHits[0]?.citation.version).toBe('v2.0');
    expect(activeHits[0]?.content).toContain('CANARY-GATE-V2');

    const historicalHits = await callRpc<KnowledgeChunkHit[]>(20, 'kb.search', {
      projectId: project.projectId,
      query: 'CANARY-GATE-V1 traffic',
      allowedTiers: ['public', 'internal'],
      lineageId: 'POL-DEPLOY-01',
      asOfDate: '2025-06-15'
    });
    expect(historicalHits.length).toBeGreaterThanOrEqual(1);
    expect(historicalHits[0]?.citation.version).toBe('v1.0');
    expect(historicalHits[0]?.content).toContain('CANARY-GATE-V1');

    // 3.6 kb.history
    const historyDocs = await callRpc<KnowledgeDocumentMeta[]>(21, 'kb.history', {
      lineageId: 'POL-DEPLOY-01',
      projectId: project.projectId,
      allowedTiers: ['public', 'internal']
    });
    expect(historyDocs.map((d) => `${d.version}:${d.status}`)).toEqual([
      'v1.0:superseded',
      'v2.0:active'
    ]);

    // 3.7 kb.readSection
    const topCitation = activeHits[0]!.citation;
    const section = await callRpc<KnowledgeSectionContent | null>(22, 'kb.readSection', {
      docId: topCitation.docId,
      sectionId: topCitation.sectionId,
      projectId: project.projectId,
      allowedTiers: ['public', 'internal']
    });
    expect(section).not.toBeNull();
    expect(section?.content).toContain('CANARY-GATE-V2');

    // 3.8 kb.deleteDocument
    const deleteRes = await callRpc<{ ok: boolean; docId: string; deleted: boolean }>(
      23,
      'kb.deleteDocument',
      { docId: ingestV2.doc.docId }
    );
    expect(deleteRes).toEqual({
      ok: true,
      docId: ingestV2.doc.docId,
      deleted: true
    });

    const activeAfterDelete = await callRpc<KnowledgeDocumentMeta[]>(24, 'kb.listDocuments', {
      collectionId: createdCol.collectionId,
      status: 'active'
    });
    expect(activeAfterDelete).toHaveLength(0);
  });
});
