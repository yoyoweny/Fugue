import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HashEmbeddingProvider,
  KnowledgeIngestionPipeline,
  SqliteKnowledgeStore,
  SqliteTemporalKnowledgeEngine
} from '@fugue/knowledge';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  type AcpConfigureAgentRpcResult,
  type AcpListAgentsRpcResult,
  type AcpRemoveCustomAgentRpcResult,
  type AgentInstanceSummary,
  type CloudCompleteOAuthRpcResult,
  type CloudGetStatusRpcResult,
  type CloudProxyRemoteRpcResult,
  type CloudRelayFrame,
  type CloudRequestEmailCodeRpcResult,
  type CloudSetHostRelayRpcResult,
  type CloudSyncDomain,
  type CloudUnlockSyncRpcResult,
  type CloudVerifyEmailRpcResult,
  type E2eeEncryptedEnvelope,
  type EventEnvelope,
  FileLeaseAcquireParams,
  FileLeaseCoordinator,
  FileLeaseHandle,
  InferenceRequest,
  JsonRpcResponse,
  ModelProfile,
  ModelProviderAdapter,
  MemoryUpdateRpcResult,
  ProviderStreamChunk,
  SessionAbortRpcResult,
  SessionApproveToolRpcResult,
  SessionCompactRpcResult,
  SessionExtractFileAttachmentRpcResult,
  SessionGetHistoryRpcResult,
  SessionRewindToMessageRpcResult,
  SessionSearchMessagesRpcResult,
  SessionSendRpcResult,
  SkillsImportExternalRpcResult,
  SkillsListRpcResult,
  SkillsToggleRpcResult,
  SkillsUpsertRpcResult,
  ToolExecutionContext,
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult
} from '@fugue/protocol';
import { createCoreToolSet, createGeneralPurposeTools } from '@fugue/tools';
import { FileTier0AnchorStore, JsonlTraceRecorder } from '@fugue/trace';
import {
  AgentSessionHost,
  CrossProjectIsolationError,
  FileLeaseAbortedError,
  InMemoryFileLeaseCoordinator,
  LocalDaemonGateway,
  LocalWorkspaceOrchestrator,
  WorkspaceCheckpointManager,
  createNodeIpcBrowserBridgeDriver,
  startLocalDaemonFromEnv,
  type AgentWakeupEvent,
  type RelayWebSocketLike,
  type RunningLocalDaemon,
  type SessionBridge
} from './index.js';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];
const daemonsToShutdown: RunningLocalDaemon[] = [];
const hostsToClose: AgentSessionHost[] = [];
const gatewaysToStop: LocalDaemonGateway[] = [];
const orchestratorsToClose: LocalWorkspaceOrchestrator[] = [];
const kbStoresToClose: SqliteKnowledgeStore[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeModelProfile(overrides: Partial<ModelProfile> & { id: string }): ModelProfile {
  return {
    displayName: overrides.displayName ?? overrides.id,
    provider: overrides.provider ?? 'openai-compat',
    dialect: overrides.dialect ?? 'openai-standard',
    maxContextWindow: overrides.maxContextWindow ?? 128_000,
    effectiveContextLimit: overrides.effectiveContextLimit ?? 64_000,
    maxOutputTokens: overrides.maxOutputTokens ?? 4_096,
    capabilities: overrides.capabilities ?? {
      tools: true,
      thinking: false,
      vision: false,
      promptCaching: true
    },
    ...overrides
  };
}

function textChunks(text: string): ProviderStreamChunk[] {
  return [
    { type: 'text_delta', delta: text },
    {
      type: 'usage',
      usage: { inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 24 }
    },
    { type: 'done', stopReason: 'end_turn' }
  ];
}

function toolCallChunks(
  calls: Array<{ callId: string; toolName: string; args: Record<string, unknown> }>
): ProviderStreamChunk[] {
  const chunks: ProviderStreamChunk[] = [];
  calls.forEach((call, index) => {
    chunks.push({
      type: 'tool_call_start',
      index,
      callId: call.callId,
      toolName: call.toolName
    });
    chunks.push({
      type: 'tool_call_args_delta',
      index,
      argsDelta: JSON.stringify(call.args)
    });
    chunks.push({ type: 'tool_call_end', index });
  });
  chunks.push({
    type: 'usage',
    usage: { inputTokens: 150, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 32 }
  });
  chunks.push({ type: 'done', stopReason: 'tool_calls' });
  return chunks;
}

function createScriptedProvider(
  respond: (req: InferenceRequest, callIndex: number) => ProviderStreamChunk[] | Promise<ProviderStreamChunk[]>
): { adapter: ModelProviderAdapter; requests: InferenceRequest[] } {
  const requests: InferenceRequest[] = [];
  let callIndex = 0;
  const adapter: ModelProviderAdapter = {
    family: 'openai-compat',
    async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
      const idx = callIndex;
      callIndex += 1;
      requests.push(request);
      const chunks = await respond(request, idx);
      for (const chunk of chunks) {
        yield chunk;
      }
    }
  };
  return { adapter, requests };
}

function extractLastToolResultText(request: InferenceRequest, toolName: string): string | undefined {
  for (let i = request.messages.length - 1; i >= 0; i -= 1) {
    const msg = request.messages[i];
    if (!msg) {
      continue;
    }
    for (const block of msg.blocks) {
      if (block.type === 'tool_result' && block.toolName === toolName) {
        return block.content;
      }
    }
  }
  return undefined;
}

function flattenSegments(request: InferenceRequest): string {
  return (request.systemSegments ?? []).map((s) => s.content).join('\n\n');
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

afterEach(async () => {
  while (daemonsToShutdown.length > 0) {
    const daemon = daemonsToShutdown.pop();
    if (daemon) {
      await daemon.shutdown().catch(() => undefined);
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
  while (kbStoresToClose.length > 0) {
    const store = kbStoresToClose.pop();
    if (store) {
      store.close();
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

describe('Stage 3 cross-layer end-to-end closure (Layer 2 <-> Layer 3)', () => {
  it('runs real NativeRuntimeKernel for 10 agents (8 dynamic team + 2 zero-noise solo chat) with reactive wakeup & cross-project isolation', async () => {
    const root = await makeTempDir('ca-stage3-e2e-team-');
    const dirA = join(root, 'proj-a');
    const dirB = join(root, 'proj-b');
    const anchorsDir = join(root, 'anchors');
    const tracesDir = join(root, 'traces');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });

    const wakeups: AgentWakeupEvent[] = [];
    const orch = new LocalWorkspaceOrchestrator({
      onWakeup: (ev) => {
        wakeups.push(ev);
      }
    });
    orchestratorsToClose.push(orch);

    const projA = await orch.registerProject('Commerce App', dirA);
    const projB = await orch.registerProject('Separate App', dirB);

    const agentsA: AgentInstanceSummary[] = [];
    for (let i = 1; i <= 10; i += 1) {
      agentsA.push(
        await orch.createAgent({
          agentId: `agent_${i}`,
          projectId: projA.projectId,
          displayName: `Agent-${i}`,
          modelId: 'cloud-coder'
        })
      );
    }
    const agentB = await orch.createAgent({
      agentId: 'agent_b1',
      projectId: projB.projectId,
      displayName: 'Beta-Solo',
      modelId: 'cloud-coder'
    });

    const cloudModel = makeModelProfile({ id: 'cloud-coder', trustDomain: 'public_cloud' });
    const anchors = new FileTier0AnchorStore({ baseDir: anchorsDir });
    const trace = new JsonlTraceRecorder({ baseDir: tracesDir });

    const requestsByAgent = new Map<string, InferenceRequest[]>();
    const makeTrackedProvider = (
      agentId: string,
      handler: (req: InferenceRequest, idx: number) => ProviderStreamChunk[]
    ): ModelProviderAdapter => {
      const { adapter, requests } = createScriptedProvider(handler);
      requestsByAgent.set(agentId, requests);
      return adapter;
    };

    const providerByAgent = new Map<string, ModelProviderAdapter>();

    // Agent-3 (Lead) dynamically lists project agents, forms an 8-member group, assigns a task, and @mentions designer
    providerByAgent.set(
      'agent_3',
      makeTrackedProvider('agent_3', (req, idx) => {
        if (idx === 0) {
          return toolCallChunks([
            { callId: 'c_list', toolName: 'workspace_list_agents', args: {} }
          ]);
        }
        if (idx === 1) {
          return toolCallChunks([
            {
              callId: 'c_form',
              toolName: 'collab_form_or_update_group',
              args: {
                name: '电商核心重构 8 人组',
                sharedGoal: '并行交付结账重构，保留 9/10 号作为独立闲聊会话',
                leadAgentId: 'agent_3',
                members: [
                  {
                    agentId: 'agent_3',
                    memberAlias: 'lead',
                    roleDirective: '项目负责人：对齐需求、拆解任务与验收，不亲自写业务代码'
                  },
                  {
                    agentId: 'agent_4',
                    memberAlias: 'designer',
                    roleDirective: '交互与视觉规范负责人',
                    focusScope: 'docs/design/'
                  },
                  { agentId: 'agent_1', memberAlias: 'fe-1', roleDirective: '前端 1 号：结账页' },
                  { agentId: 'agent_2', memberAlias: 'fe-2', roleDirective: '前端 2 号：订单页' },
                  { agentId: 'agent_5', memberAlias: 'be-1', roleDirective: '后端 1 号：鉴权服务' },
                  { agentId: 'agent_6', memberAlias: 'be-2', roleDirective: '后端 2 号：订单服务' },
                  { agentId: 'agent_7', memberAlias: 'be-3', roleDirective: '后端 3 号：支付服务' },
                  { agentId: 'agent_8', memberAlias: 'be-4', roleDirective: '后端 4 号：库存服务' }
                ]
              }
            }
          ]);
        }
        if (idx === 2) {
          const formOutput = extractLastToolResultText(req, 'collab_form_or_update_group');
          const parsed = JSON.parse(formOutput ?? '{}') as { group?: { groupId?: string } };
          const groupId = parsed.group?.groupId ?? '';
          return toolCallChunks([
            {
              callId: 'c_task',
              toolName: 'collab_assign_task',
              args: {
                groupId,
                title: '输出结账页交互规范',
                briefContext: '定义移动端与桌面端结账组件契约',
                acceptanceCriteria: '设计规范文档评审通过',
                assigneeAgentId: '@designer'
              }
            },
            {
              callId: 'c_post',
              toolName: 'collab_post_board',
              args: {
                groupId,
                mentions: ['designer', 'agent_9'],
                content: '@designer 请立即启动设计规范产出（组外 @agent_9 不应被打扰）'
              }
            }
          ]);
        }
        return textChunks('已组建 8 人项目组并唤醒 @designer 启动设计规范。');
      })
    );

    // Agent-4 (Designer) gets reactively auto-woken via AgentSessionHost
    providerByAgent.set(
      'agent_4',
      makeTrackedProvider('agent_4', () => textChunks('收到任务与唤醒，开始输出结账页设计规范！'))
    );

    // Independent solo chat agents (Agent-9, Agent-10) and Project B agent
    for (const soloId of ['agent_9', 'agent_10', 'agent_b1']) {
      providerByAgent.set(
        soloId,
        makeTrackedProvider(soloId, () => textChunks(`Solo reply from ${soloId}`))
      );
    }

    const sessionHost = new AgentSessionHost({
      orchestrator: orch,
      anchors,
      trace,
      modelRegistry: { [cloudModel.id]: cloudModel },
      provider: (agent) => {
        const adapter = providerByAgent.get(agent.agentId);
        if (!adapter) {
          throw new Error(`Unexpected model call for agent ${agent.agentId}`);
        }
        return adapter;
      },
      autoStartOnWakeup: true
    });
    hostsToClose.push(sessionHost);

    // 1. Lead executes natural-language team formation & delegation through real NativeRuntimeKernel
    const leadSummary = await sessionHost.runAgent({
      projectId: projA.projectId,
      agentId: 'agent_3',
      prompt: '你做负责人拉上 1..8 号组 8 人开发组，留 9、10 号继续独立闲聊，并先唤醒设计开工。'
    });
    expect(leadSummary.finalLifecycleState).toBe('WAITING');

    // 2. Wait for @designer (agent_4) reactive wakeup run to complete
    await sessionHost.waitForAgentIdle('agent_4');
    const designerReqs = requestsByAgent.get('agent_4') ?? [];
    expect(designerReqs.length).toBeGreaterThanOrEqual(1);
    const designerSystemText = flattenSegments(designerReqs[0]!);
    expect(designerSystemText).toContain('Active Collaboration Group Snapshot');
    expect(designerSystemText).toContain('电商核心重构 8 人组');
    expect(designerSystemText).toContain('交互与视觉规范负责人');
    expect(await anchors.loadCollabGroupSnapshot(projA.projectId, 'agent_4')).toContain(
      '电商核心重构 8 人组'
    );

    // 3. Assert neither solo agent (agent_9 / agent_10) received any wakeup
    expect(wakeups.some((w) => w.targetAgentId === 'agent_9' || w.targetAgentId === 'agent_10')).toBe(
      false
    );
    expect(requestsByAgent.get('agent_9') ?? []).toHaveLength(0);
    expect(requestsByAgent.get('agent_10') ?? []).toHaveLength(0);

    // 4. Now chat directly with standalone solo agents 9 & 10 -> verify ZERO collab snapshot in real InferenceRequest.systemSegments!
    await sessionHost.runAgent({
      projectId: projA.projectId,
      agentId: 'agent_9',
      prompt: '随便聊聊今天的天气'
    });
    await sessionHost.runAgent({
      projectId: projA.projectId,
      agentId: 'agent_10',
      prompt: '帮我查个算法概念'
    });

    for (const soloId of ['agent_9', 'agent_10']) {
      const soloReqs = requestsByAgent.get(soloId) ?? [];
      expect(soloReqs).toHaveLength(1);
      const systemText = flattenSegments(soloReqs[0]!);
      expect(systemText).not.toContain('Active Collaboration Group Snapshot');
      expect(systemText).not.toContain('电商核心重构 8 人组');
      expect(systemText).not.toContain('Group Roster');
      expect(await anchors.loadCollabGroupSnapshot(projA.projectId, soloId)).toBeUndefined();
    }

    // 5. Cross-project isolation enforced at AgentSessionHost boundary
    await expect(
      sessionHost.runAgent({
        projectId: projA.projectId,
        agentId: agentB.agentId,
        prompt: 'Attempt cross-project execution'
      })
    ).rejects.toThrow(CrossProjectIsolationError);

    // Project B agent runs cleanly inside Project B with zero Project A leakage
    await sessionHost.runAgent({
      projectId: projB.projectId,
      agentId: agentB.agentId,
      prompt: 'Hello from Project B'
    });
    const betaReqs = requestsByAgent.get('agent_b1') ?? [];
    expect(betaReqs).toHaveLength(1);
    expect(flattenSegments(betaReqs[0]!)).not.toContain('电商核心重构 8 人组');
  });

  it('enforces ModelTrustDomain -> KB clearance ACL in real NativeRuntimeKernel + SqliteTemporalKnowledgeEngine', async () => {
    const root = await makeTempDir('ca-stage3-e2e-kb-');
    const projDir = join(root, 'workspace');
    await mkdir(projDir, { recursive: true });

    const kbStore = new SqliteKnowledgeStore({ dbPath: ':memory:' });
    kbStoresToClose.push(kbStore);
    const embedder = new HashEmbeddingProvider({ dimensions: 128 });
    const pipeline = new KnowledgeIngestionPipeline({ store: kbStore, embedder });
    const kbEngine = new SqliteTemporalKnowledgeEngine({ store: kbStore, embedder });

    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);
    const project = await orch.registerProject('ACL Project', projDir);

    // Create project KB collection and ingest 1 internal doc + 1 confidential doc
    kbStore.createCollection({
      collectionId: 'col_proj_sec',
      name: 'Engineering & Executive Policies',
      scope: 'project',
      projectId: project.projectId,
      defaultTier: 'internal',
      embeddingModel: embedder.modelId,
      embeddingDim: embedder.dimensions
    });

    await pipeline.ingestDocument({
      collectionId: 'col_proj_sec',
      lineageId: 'ENG-2026-01',
      title: 'Engineering Latency SLA',
      version: 'v1.0',
      effectiveFrom: '2026-01-01',
      accessTier: 'internal',
      sourceUri: 'docs/eng-sla.md',
      content: [
        '# Engineering Latency SLA',
        '',
        'All payment gateway endpoints must keep p99 latency under 120ms (code SLA-LAT-120).'
      ].join('\n')
    });

    await pipeline.ingestDocument({
      collectionId: 'col_proj_sec',
      lineageId: 'CONF-2026-99',
      title: 'Executive Secret Titan Roadmap',
      version: 'v1.0',
      effectiveFrom: '2026-02-01',
      accessTier: 'confidential',
      sourceUri: 'docs/secret-titan.md',
      content: [
        '# Executive Secret Titan Roadmap',
        '',
        'Confidential project codename PROJECT-TITAN-REDACTED is strictly for private local models.'
      ].join('\n')
    });

    const publicCloudModel = makeModelProfile({
      id: 'public-cloud-llm',
      trustDomain: 'public_cloud'
    });
    const privateLocalModel = makeModelProfile({
      id: 'private-local-llm',
      trustDomain: 'private_local'
    });

    const cloudAgent = await orch.createAgent({
      agentId: 'agent_cloud',
      projectId: project.projectId,
      displayName: 'Cloud-Assistant',
      modelId: publicCloudModel.id
    });
    const localAgent = await orch.createAgent({
      agentId: 'agent_local',
      projectId: project.projectId,
      displayName: 'Local-Confidential-Assistant',
      modelId: privateLocalModel.id
    });

    const cloudProvider = createScriptedProvider((_req, idx) => {
      if (idx === 0) {
        return toolCallChunks([
          {
            callId: 'kb_c1',
            toolName: 'kb_search',
            args: { query: 'PROJECT-TITAN-REDACTED' }
          },
          {
            callId: 'kb_c1_lineage',
            toolName: 'kb_search',
            args: { query: 'PROJECT-TITAN-REDACTED', lineageId: 'CONF-2026-99' }
          },
          {
            callId: 'kb_c2',
            toolName: 'kb_search',
            args: { query: 'SLA-LAT-120' }
          }
        ]);
      }
      return textChunks('Cloud search completed.');
    });

    const localProvider = createScriptedProvider((_req, idx) => {
      if (idx === 0) {
        return toolCallChunks([
          {
            callId: 'kb_l1',
            toolName: 'kb_search',
            args: { query: 'PROJECT-TITAN-REDACTED' }
          }
        ]);
      }
      return textChunks('Private local search completed.');
    });

    const sessionHost = new AgentSessionHost({
      orchestrator: orch,
      knowledge: kbEngine,
      modelRegistry: {
        [publicCloudModel.id]: publicCloudModel,
        [privateLocalModel.id]: privateLocalModel
      },
      provider: (agent) =>
        agent.agentId === cloudAgent.agentId ? cloudProvider.adapter : localProvider.adapter
    });
    hostsToClose.push(sessionHost);

    // 1. Public cloud model MUST NOT see confidential catalog entries or search chunks
    const cloudSummary = await sessionHost.runAgent({
      projectId: project.projectId,
      agentId: cloudAgent.agentId,
      prompt: 'Check PROJECT-TITAN-REDACTED and SLA-LAT-120'
    });

    const cloudSystemText = flattenSegments(cloudProvider.requests[0]!);
    expect(cloudSystemText).toContain('Engineering Latency SLA');
    expect(cloudSystemText).not.toContain('Executive Secret Titan Roadmap');
    expect(cloudSystemText).not.toContain('CONF-2026-99');

    const cloudToolResults = cloudSummary.messages.flatMap((m) =>
      m.blocks.filter((b) => b.type === 'tool_result')
    );
    const cloudSecretResult = cloudToolResults.find((b) => b.callId === 'kb_c1');
    const cloudLineageResult = cloudToolResults.find((b) => b.callId === 'kb_c1_lineage');
    const cloudInternalResult = cloudToolResults.find((b) => b.callId === 'kb_c2');
    expect(cloudSecretResult?.content).not.toContain('CONF-2026-99');
    expect(cloudSecretResult?.content).not.toContain('Executive Secret Titan Roadmap');
    expect(cloudSecretResult?.content).not.toContain('PROJECT-TITAN-REDACTED is strictly');
    expect(cloudLineageResult?.content).toContain('No matching knowledge chunks found');
    expect(cloudInternalResult?.content).toContain('SLA-LAT-120');
    expect(cloudInternalResult?.content).toContain('[[cite:');

    // 2. Private local model AUTOMATICALLY mounts confidential KB catalog and retrieves confidential chunk
    const localSummary = await sessionHost.runAgent({
      projectId: project.projectId,
      agentId: localAgent.agentId,
      prompt: 'Look up PROJECT-TITAN-REDACTED'
    });

    const localSystemText = flattenSegments(localProvider.requests[0]!);
    expect(localSystemText).toContain('Engineering Latency SLA');
    expect(localSystemText).toContain('Executive Secret Titan Roadmap');
    expect(localSystemText).toContain('CONF-2026-99');

    const localToolResults = localSummary.messages.flatMap((m) =>
      m.blocks.filter((b) => b.type === 'tool_result')
    );
    const localSecretResult = localToolResults.find((b) => b.callId === 'kb_l1');
    expect(localSecretResult?.content).toContain('PROJECT-TITAN-REDACTED');
    expect(localSecretResult?.content).toContain('[[cite:');

    // 3. Explicit agent clearance override takes precedence over trustDomain
    sessionHost.setAgentClearanceOverride(localAgent.agentId, ['public']);
    expect(
      sessionHost.resolveAllowedTiersForAgent(project.projectId, localAgent.agentId, privateLocalModel)
    ).toEqual(['public']);
  });

  it('serializes concurrent shared-tree file mutations via InMemoryFileLeaseCoordinator with FIFO ordering, AbortSignal, and OCC protection', async () => {
    const workspaceRoot = await makeTempDir('ca-stage3-e2e-lease-');
    const sharedFilePath = join(workspaceRoot, 'shared.ts');
    await writeFile(sharedFilePath, 'export const count = 1;\nexport const mode = "init";\n', 'utf8');
    const canonicalSharedPath = await realpath(sharedFilePath);

    // Part A: Direct FIFO queue, idempotent release(), active lease introspection & AbortSignal test
    const lease = new InMemoryFileLeaseCoordinator();
    const order: string[] = [];

    const h1 = await lease.acquire({
      projectId: 'proj_1',
      agentId: 'agent_1',
      canonicalPath: canonicalSharedPath
    });
    order.push('acquired:1');

    expect(lease.isLocked('proj_1', canonicalSharedPath)).toBe(true);
    expect(lease.getActiveLease('proj_1', canonicalSharedPath)?.agentId).toBe('agent_1');

    // Parallel lease in another project must NOT block
    const otherProjHandle = await lease.acquire({
      projectId: 'proj_2',
      agentId: 'agent_other',
      canonicalPath: canonicalSharedPath
    });
    expect(lease.listActiveLeases()).toHaveLength(2);
    otherProjHandle.release();

    // Queue agent_2 (will abort), agent_3, and agent_4 in FIFO order
    const abort2 = new AbortController();
    const p2 = lease.acquire({
      projectId: 'proj_1',
      agentId: 'agent_2',
      canonicalPath: canonicalSharedPath,
      signal: abort2.signal
    });
    const p3 = lease.acquire({
      projectId: 'proj_1',
      agentId: 'agent_3',
      canonicalPath: canonicalSharedPath
    });
    const p4 = lease.acquire({
      projectId: 'proj_1',
      agentId: 'agent_4',
      canonicalPath: canonicalSharedPath
    });

    expect(lease.getWaiterCount('proj_1', canonicalSharedPath)).toBe(3);

    abort2.abort(new Error('user cancelled wait'));
    await expect(p2).rejects.toThrow(FileLeaseAbortedError);
    expect(lease.getWaiterCount('proj_1', canonicalSharedPath)).toBe(2);

    // Release h1 twice (idempotency check) -> grants strictly to agent_3 next
    h1.release();
    const h3 = await p3;
    order.push(`acquired:${h3.agentId}`);
    h1.release(); // Second release on h1 MUST NOT disrupt h3!
    expect(lease.getActiveLease('proj_1', canonicalSharedPath)?.agentId).toBe('agent_3');

    h3.release();
    const h4 = await p4;
    order.push(`acquired:${h4.agentId}`);
    h4.release();

    expect(order).toEqual(['acquired:1', 'acquired:agent_3', 'acquired:agent_4']);
    expect(lease.isLocked('proj_1', canonicalSharedPath)).toBe(false);
    expect(lease.listActiveLeases()).toHaveLength(0);

    // Part B: Real createCoreToolSet() concurrent edit_file serialized through InMemoryFileLeaseCoordinator
    const tools = createCoreToolSet();
    const readTool = tools.find((t) => t.definition.name === 'read_file')!;
    const editTool = tools.find((t) => t.definition.name === 'edit_file')!;

    let activeWriters = 0;
    let maxObservedConcurrency = 0;
    const timeline: string[] = [];

    const instrumentedLease: FileLeaseCoordinator = {
      acquire: (params: FileLeaseAcquireParams): Promise<FileLeaseHandle> => lease.acquire(params),
      withLease: async <T>(params: FileLeaseAcquireParams, fn: () => Promise<T>): Promise<T> =>
        lease.withLease(params, async () => {
          activeWriters += 1;
          maxObservedConcurrency = Math.max(maxObservedConcurrency, activeWriters);
          timeline.push(`enter:${params.agentId}`);
          try {
            // Brief yield inside critical section so a concurrent caller overlaps if locking failed
            await new Promise((r) => setTimeout(r, 20));
            return await fn();
          } finally {
            timeline.push(`exit:${params.agentId}`);
            activeWriters -= 1;
          }
        })
    };

    const makeCtx = (agentId: string, tracker: Map<string, string>): ToolExecutionContext => ({
      projectId: 'proj_shared',
      agentId,
      runId: `run_${agentId}`,
      workspaceRoot,
      artifactDir: join(workspaceRoot, '.trace', 'artifacts'),
      snapshotDir: join(workspaceRoot, '.trace', 'snapshots'),
      fileHashTracker: tracker,
      fileLease: instrumentedLease
    });

    const trackerA = new Map<string, string>();
    const trackerB = new Map<string, string>();
    const ctxA = makeCtx('agent_A', trackerA);
    const ctxB = makeCtx('agent_B', trackerB);

    // Both agents read initial version -> both hold the exact same initial SHA-256
    expect((await readTool.execute({ path: 'shared.ts' }, ctxA)).ok).toBe(true);
    expect((await readTool.execute({ path: 'shared.ts' }, ctxB)).ok).toBe(true);

    // Both agents fire edit_file concurrently on shared.ts
    const [editA, editB] = await Promise.all([
      editTool.execute(
        {
          path: 'shared.ts',
          target: 'export const count = 1;',
          replacement: 'export const count = 2;'
        },
        ctxA
      ),
      editTool.execute(
        {
          path: 'shared.ts',
          target: 'export const mode = "init";',
          replacement: 'export const mode = "updated";'
        },
        ctxB
      )
    ]);

    // Strictly serialized inside the lease (zero concurrent overlap!)
    expect(maxObservedConcurrency).toBe(1);
    expect(timeline).toHaveLength(4);
    expect(timeline[0]?.startsWith('enter:')).toBe(true);
    expect(timeline[1]).toBe(timeline[0]?.replace('enter:', 'exit:'));
    expect(timeline[2]?.startsWith('enter:')).toBe(true);
    expect(timeline[3]).toBe(timeline[2]?.replace('enter:', 'exit:'));
    expect(timeline[0]).not.toBe(timeline[2]);

    // Exactly one edit committed while the second saw STALE_FILE_STATE via OCC instead of silent overwrite
    expect(Number(editA.ok) + Number(editB.ok)).toBe(1);
    const failedIsA = !editA.ok;
    const failedOutcome = failedIsA ? editA : editB;
    const failedCtx = failedIsA ? ctxA : ctxB;
    const retryArgs = failedIsA
      ? {
          path: 'shared.ts',
          target: 'export const count = 1;',
          replacement: 'export const count = 2;'
        }
      : {
          path: 'shared.ts',
          target: 'export const mode = "init";',
          replacement: 'export const mode = "updated";'
        };
    expect(failedOutcome.output).toContain('STALE_FILE_STATE');

    // The losing agent refreshes via read_file and cleanly applies its edit on top of the winner's commit
    expect((await readTool.execute({ path: 'shared.ts' }, failedCtx)).ok).toBe(true);
    const retryRes = await editTool.execute(retryArgs, failedCtx);
    expect(retryRes.ok).toBe(true);

    const finalContent = await readFile(sharedFilePath, 'utf8');
    expect(finalContent).toContain('export const count = 2;');
    expect(finalContent).toContain('export const mode = "updated";');
  });

  it('drives real NativeRuntimeKernel via LocalDaemonGateway (session.send / session.approveTool / session.abort) and replays gap-free SSE from lastSeenSeq', async () => {
    const root = await makeTempDir('ca-stage3-e2e-gw-');
    const workspaceDir = join(root, 'app-repo');
    await mkdir(workspaceDir, { recursive: true });

    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);

    const model = makeModelProfile({ id: 'gw-test-model', trustDomain: 'public_cloud' });
    let runCounter = 0;

    const { adapter } = createScriptedProvider((_req, idx) => {
      // Run 1: Turn 0 triggers run_shell (ask_user -> approved via RPC); Turn 1 finishes normally.
      if (runCounter === 1 && idx === 0) {
        return toolCallChunks([
          {
            callId: 'call_shell_approve',
            toolName: 'run_shell',
            args: { command: 'echo stage3-approved-ok' }
          }
        ]);
      }
      if (runCounter === 1 && idx === 1) {
        return textChunks('Command approved and executed successfully.');
      }
      // Run 2: Triggers run_shell (ask_user -> aborted via session.abort RPC).
      return toolCallChunks([
        {
          callId: 'call_shell_abort',
          toolName: 'run_shell',
          args: { command: 'echo should-not-run' }
        }
      ]);
    });

    const sessionHost = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [model.id]: model },
      baseTools: () => createCoreToolSet(),
      provider: () => {
        runCounter += 1;
        return adapter;
      }
    });
    hostsToClose.push(sessionHost);

    const gateway = new LocalDaemonGateway(orch, {
      sessionHost,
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
      expect(res.status).toBe(200);
      const body = (await res.json()) as JsonRpcResponse<T>;
      if (!('result' in body)) {
        throw new Error(`RPC ${method} failed: ${JSON.stringify(body.error)}`);
      }
      return body.result;
    };

    const project = await callRpc<{ projectId: string }>(1, 'project.register', {
      name: 'Gateway E2E Project',
      workspaceRoot: workspaceDir
    });
    const agent = await callRpc<{ agentId: string }>(2, 'agent.create', {
      projectId: project.projectId,
      displayName: 'E2E-Runner',
      modelId: model.id
    });

    // Record a pre-run baseline event at seq = 1
    const preEvent = orch.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'pre_run',
      payload: { type: 'message.delta', turn: 0, channel: 'text', delta: 'baseline' }
    });
    expect(preEvent.seq).toBe(1);

    // Connect live SSE stream #1 starting from lastSeenSeq = 0
    const liveAbort = new AbortController();
    const liveRes = await fetch(
      `${started.baseUrl}/events?projectId=${project.projectId}&lastSeenSeq=0`,
      {
        headers: {
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        signal: liveAbort.signal
      }
    );
    expect(liveRes.status).toBe(200);
    const liveReader = liveRes.body!.getReader();
    const decoder = new TextDecoder();
    let liveBuffer = '';
    const liveEvents: ParsedSseEvent[] = [];

    const waitForEvent = async (
      predicate: (ev: ParsedSseEvent) => boolean
    ): Promise<ParsedSseEvent> => {
      while (true) {
        const hit = liveEvents.find(predicate);
        if (hit) {
          return hit;
        }
        const { value, done } = await liveReader.read();
        if (done) {
          throw new Error('SSE stream ended before expected event arrived.');
        }
        liveBuffer += decoder.decode(value, { stream: true });
        const parsed = parseSseFrames(liveBuffer);
        liveBuffer = parsed.rest;
        liveEvents.push(...parsed.events);
      }
    };

    // 1. Trigger Run 1 via POST /rpc session.send
    const sendResult = await callRpc<SessionSendRpcResult>(3, 'session.send', {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Run echo command with approval'
    });
    expect(sendResult.accepted).toBe(true);
    expect(sendResult.runId.length).toBeGreaterThan(0);

    // 2. Wait for tool.approval_required over live SSE
    const approvalEvent = await waitForEvent(
      (ev) => ev.data.runId === sendResult.runId && ev.data.payload.type === 'tool.approval_required'
    );
    expect(orch.store.getAgent(agent.agentId)?.lifecycleState).toBe('AWAITING_APPROVAL');
    expect(approvalEvent.data.payload.type).toBe('tool.approval_required');
    const approvalCallId =
      approvalEvent.data.payload.type === 'tool.approval_required'
        ? approvalEvent.data.payload.callId
        : '';
    expect(approvalCallId).toBe('call_shell_approve');

    // 3. Approve the tool via POST /rpc session.approveTool
    const approveResult = await callRpc<SessionApproveToolRpcResult>(4, 'session.approveTool', {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: sendResult.runId,
      callId: approvalCallId,
      approved: true
    });
    expect(approveResult).toEqual({
      ok: true,
      callId: 'call_shell_approve',
      approved: true
    });

    // 4. Wait for run.finished (completed) on live SSE
    const finishedEvent = await waitForEvent(
      (ev) => ev.data.runId === sendResult.runId && ev.data.payload.type === 'run.finished'
    );
    expect(finishedEvent.data.payload.type).toBe('run.finished');
    if (finishedEvent.data.payload.type === 'run.finished') {
      expect(finishedEvent.data.payload.status).toBe('completed');
    }
    await sessionHost.waitForAgentIdle(agent.agentId);
    expect(orch.store.getAgent(agent.agentId)?.lifecycleState).toBe('WAITING');

    // 5. Reconnect with a fresh SSE client from lastSeenSeq=1 -> assert gap-free catch-up replay!
    const latestSeqAfterRun1 = orch.getLatestEventSeq(project.projectId);
    expect(latestSeqAfterRun1).toBeGreaterThan(1);

    const replayAbort = new AbortController();
    const replayRes = await fetch(
      `${started.baseUrl}/events?projectId=${project.projectId}&lastSeenSeq=1`,
      {
        headers: {
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        signal: replayAbort.signal
      }
    );
    expect(replayRes.status).toBe(200);
    const replayReader = replayRes.body!.getReader();
    let replayBuffer = '';
    const replayed: ParsedSseEvent[] = [];
    const expectedReplayCount = latestSeqAfterRun1 - 1;

    while (replayed.length < expectedReplayCount) {
      const { value, done } = await replayReader.read();
      if (done) {
        break;
      }
      replayBuffer += decoder.decode(value, { stream: true });
      const parsed = parseSseFrames(replayBuffer);
      replayBuffer = parsed.rest;
      replayed.push(...parsed.events);
    }

    await replayReader.cancel().catch(() => {});
    replayAbort.abort();

    // Strictly monotonic contiguous seqs 2..latestSeq with zero gaps
    const expectedSeqs = Array.from({ length: expectedReplayCount }, (_, i) => i + 2);
    expect(replayed.map((e) => e.id)).toEqual(expectedSeqs);

    const replayedTypes = replayed.map((e) => e.data.payload.type);
    expect(replayedTypes).toContain('run.started');
    expect(replayedTypes).toContain('tool.approval_required');
    expect(replayedTypes).toContain('tool.started');
    expect(replayedTypes).toContain('tool.finished');
    expect(replayedTypes).toContain('run.finished');

    const toolFinished = replayed.find((e) => e.data.payload.type === 'tool.finished');
    expect(
      toolFinished?.data.payload.type === 'tool.finished'
        ? toolFinished.data.payload.outputPreview
        : ''
    ).toContain('stage3-approved-ok');

    // 6. Trigger Run 2 and abort it cleanly while awaiting approval via POST /rpc session.abort
    const sendResult2 = await callRpc<SessionSendRpcResult>(5, 'session.send', {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Run a shell command that will be aborted'
    });
    expect(sendResult2.accepted).toBe(true);

    await waitForEvent(
      (ev) => ev.data.runId === sendResult2.runId && ev.data.payload.type === 'tool.approval_required'
    );
    expect(sessionHost.listPendingApprovals({ agentId: agent.agentId })).toHaveLength(1);

    const abortResult = await callRpc<SessionAbortRpcResult>(6, 'session.abort', {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: sendResult2.runId
    });
    expect(abortResult).toEqual({ ok: true, aborted: true });

    const abortedFinished = await waitForEvent(
      (ev) => ev.data.runId === sendResult2.runId && ev.data.payload.type === 'run.finished'
    );
    expect(abortedFinished.data.payload.type).toBe('run.finished');
    if (abortedFinished.data.payload.type === 'run.finished') {
      expect(abortedFinished.data.payload.status).toBe('aborted');
    }

    await sessionHost.waitForAgentIdle(agent.agentId);
    expect(orch.store.getAgent(agent.agentId)?.lifecycleState).toBe('WAITING');
    expect(sessionHost.listPendingApprovals({ agentId: agent.agentId })).toHaveLength(0);

    await liveReader.cancel().catch(() => {});
    liveAbort.abort();
  });

  it(
    'v0.6.0 E2E: captures shadow-Git workspace checkpoints without touching real .git, restores files on rewind, and serves Interactive Git RPCs',
    async () => {
    const root = await makeTempDir('ca-v060-checkpoint-git-');
    const dataDir = join(root, 'data');
    const repoDir = join(root, 'repo');
    await mkdir(dataDir, { recursive: true });
    await mkdir(join(repoDir, 'src'), { recursive: true });

    const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
    await execFileAsync('git', ['init'], { cwd: repoDir, env: gitEnv });
    await execFileAsync('git', ['config', 'user.name', 'Test Engineer'], { cwd: repoDir, env: gitEnv });
    await execFileAsync('git', ['config', 'user.email', 'engineer@fugue.local'], { cwd: repoDir, env: gitEnv });

    await writeFile(join(repoDir, 'src', 'app.ts'), 'export const version = "v1";\n', 'utf8');
    await writeFile(join(repoDir, 'src', 'legacy.ts'), 'export const legacy = true;\n', 'utf8');
    await execFileAsync('git', ['add', '-A'], { cwd: repoDir, env: gitEnv });
    await execFileAsync('git', ['commit', '-m', 'chore: initial commit'], { cwd: repoDir, env: gitEnv });
    const { stdout: initialHeadRaw } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      env: gitEnv
    });
    const initialHead = initialHeadRaw.trim();

    const model = makeModelProfile({ id: 'gpt-4.1' });
    let turnCall = 0;
    const { adapter } = createScriptedProvider((_req) => {
      turnCall += 1;
      if (turnCall === 1) {
        return toolCallChunks([
          {
            callId: 'call_write_app',
            toolName: 'write_file',
            args: {
              path: 'src/app.ts',
              content: 'export const version = "v2-mutated";\n',
              overwrite: true
            }
          },
          {
            callId: 'call_write_extra',
            toolName: 'write_file',
            args: { path: 'src/generated.ts', content: 'export const extra = 42;\n' }
          }
        ]);
      }
      if (turnCall === 2) {
        return textChunks('Updated app.ts and created generated.ts.');
      }
      return textChunks('feat(src): finalize interactive git commit');
    });

    const orch = new LocalWorkspaceOrchestrator({ dbPath: join(dataDir, 'orchestrator.sqlite') });
    orchestratorsToClose.push(orch);
    const checkpointManager = new WorkspaceCheckpointManager({ dataDir });
    const host = new AgentSessionHost({
      orchestrator: orch,
      checkpointManager,
      modelRegistry: { [model.id]: model },
      provider: adapter,
      baseTools: () => createCoreToolSet(),
      getPermissionPolicy: () => DEFAULT_EXECUTION_PERMISSION_POLICY
    });
    hostsToClose.push(host);

    const gateway = new LocalDaemonGateway(orch, {
      sessionHost: host,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    gatewaysToStop.push(gateway);

    const rpc = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${started.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      const frame = (await res.json()) as JsonRpcResponse<T>;
      if ('error' in frame) {
        throw new Error(`RPC ${method} failed: ${frame.error.message}`);
      }
      return frame.result;
    };

    const project = await orch.registerProject('CheckpointRepo', repoDir);
    const agent = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Checkpoint-Engineer',
      modelId: model.id
    });

    const runSummary = await host.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      clientMessageId: 'user_msg_cp_1',
      prompt: 'Mutate app.ts and add generated.ts'
    });
    expect(runSummary.finalLifecycleState).toBe('WAITING');
    // Also simulate a deleted tracked file during the turn
    await rm(join(repoDir, 'src', 'legacy.ts'), { force: true });

    // Real user .git HEAD must remain completely untouched by shadow-Git checkpoints
    const { stdout: headAfterTurn } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      env: gitEnv
    });
    expect(headAfterTurn.trim()).toBe(initialHead);
    expect(await readFile(join(repoDir, 'src', 'app.ts'), 'utf8')).toContain('v2-mutated');

    const historyBeforeRewind = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
      projectId: project.projectId,
      agentId: agent.agentId
    });
    const firstUserItem = historyBeforeRewind.messages.find((m) => m.id === 'user_msg_cp_1');
    expect(firstUserItem?.hasCheckpoint).toBe(true);

    // Rewind with `restoreFiles: true` -> restores app.ts ("v1"), resurrects deleted legacy.ts, removes generated.ts!
    const rewindRes = await rpc<SessionRewindToMessageRpcResult>('session.rewindToMessage', {
      projectId: project.projectId,
      agentId: agent.agentId,
      messageId: 'user_msg_cp_1',
      restoreFiles: true
    });
    expect(rewindRes.filesRestored).toBe(true);
    expect(rewindRes.restoredFileCount).toBe(3);
    expect(rewindRes.rewoundText).toBe('Mutate app.ts and add generated.ts');
    expect(await readFile(join(repoDir, 'src', 'app.ts'), 'utf8')).toBe(
      'export const version = "v1";\n'
    );
    expect(await readFile(join(repoDir, 'src', 'legacy.ts'), 'utf8')).toBe(
      'export const legacy = true;\n'
    );
    await expect(stat(join(repoDir, 'src', 'generated.ts'))).rejects.toThrow();

    // Verify Interactive Git RPCs: gitDiscard, gitGenerateCommitMessage, gitCommit
    await writeFile(join(repoDir, 'src', 'discard-me.ts'), 'temp\n', 'utf8');
    await writeFile(join(repoDir, 'src', 'app.ts'), 'export const version = "v3-commit";\n', 'utf8');

    const discardRes = await rpc<WorkspaceGitDiscardRpcResult>('workspace.gitDiscard', {
      projectId: project.projectId,
      filePath: 'src/discard-me.ts'
    });
    expect(discardRes.ok).toBe(true);
    expect(discardRes.discardedPaths).toEqual(['src/discard-me.ts']);
    await expect(stat(join(repoDir, 'src', 'discard-me.ts'))).rejects.toThrow();

    const genMsgRes = await rpc<WorkspaceGitGenerateCommitMessageRpcResult>(
      'workspace.gitGenerateCommitMessage',
      { projectId: project.projectId }
    );
    expect(genMsgRes.message.length).toBeGreaterThan(5);

    const commitRes = await rpc<WorkspaceGitCommitRpcResult>('workspace.gitCommit', {
      projectId: project.projectId,
      message: genMsgRes.message
    });
    expect(commitRes.ok).toBe(true);
    expect(commitRes.commitHash).toBeDefined();
    const { stdout: cleanStatus } = await execFileAsync('git', ['status', '--porcelain'], {
      cwd: repoDir,
      env: gitEnv
    });
    expect(cleanStatus.trim()).toBe('');
    },
    20_000
  );

  it(
    'v0.6.0 E2E: integrates Skills & Memory Center, external skill/rule/MCP import, update_plan, record_learned_rule, fileAttachments, session.compact, archive + searchMessages, IPC BrowserBridgeDriver, and pre-restart approval resume',
    async () => {
    const root = await makeTempDir('ca-v060-full-canopy-');
    const dataDir = join(root, 'fugue-data');
    const workspaceRoot = join(root, 'workspace');
    const fakeHomeDir = join(root, 'fake-home');
    await mkdir(dataDir, { recursive: true });
    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(join(fakeHomeDir, '.claude', 'skills', 'api-design'), { recursive: true });
    await writeFile(
      join(fakeHomeDir, '.claude', 'skills', 'api-design', 'SKILL.md'),
      '---\nname: "API Design"\ndescription: "REST & RPC contract conventions"\n---\n\nAlways validate inputs strictly.\n',
      'utf8'
    );
    await writeFile(
      join(fakeHomeDir, '.claude', 'CLAUDE.md'),
      '- Prefer flat monochrome UI components without nested cards.\n',
      'utf8'
    );
    await writeFile(
      join(fakeHomeDir, '.claude', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'local-docs': { command: 'node', args: ['docs-mcp.js'] }
        }
      }),
      'utf8'
    );

    // Wire in-memory loopback Node IPC channel for createNodeIpcBrowserBridgeDriver
    const ipcListeners = new Set<(msg: unknown) => void>();
    const ipcBrowser = createNodeIpcBrowserBridgeDriver({
      subscribe: (listener) => {
        ipcListeners.add(listener);
        return () => ipcListeners.delete(listener);
      },
      send: (rawReq) => {
        const req = rawReq as {
          type: string;
          requestId: string;
          method: string;
          params: Record<string, unknown>;
        };
        if (req.type !== 'fugue:browser-rpc:request') return;
        queueMicrotask(() => {
          const response = {
            type: 'fugue:browser-rpc:response',
            requestId: req.requestId,
            ok: true,
            result:
              req.method === 'open'
                ? { tabId: 'tab-1', url: String(req.params.url), title: 'Local Dev Preview' }
                : req.method === 'inspect'
                  ? {
                      tabId: 'tab-1',
                      url: 'http://127.0.0.1:4173',
                      title: 'Local Dev Preview',
                      domSummary: '<main><h1>Canopy Ready</h1></main>',
                      consoleErrors: ['Warning: hydration mismatch']
                    }
                  : { tabId: 'tab-1', url: 'http://127.0.0.1:4173', executed: true }
          };
          for (const fn of ipcListeners) {
            fn(response);
          }
        });
      }
    });
    expect(ipcBrowser).toBeDefined();

    const seenSystemPrompts: string[] = [];
    const seenUserBlocks: string[] = [];
    let callNum = 0;
    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        callNum += 1;
        seenSystemPrompts.push(flattenSegments(req) || req.systemPrompt || '');
        const lastMsg = req.messages[req.messages.length - 1];
        if (lastMsg) {
          seenUserBlocks.push(
            lastMsg.blocks
              .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
              .map((b) => b.text)
              .join('\n')
          );
        }

        // Handle `/plan` + `update_plan` + `record_learned_rule` + `browser_open` + `browser_inspect`
        const hasTools = req.tools.length > 0;
        const lastHasToolResult = lastMsg?.role === 'tool';
        if (hasTools && !lastHasToolResult && lastMsg?.role === 'user') {
          const promptText = seenUserBlocks[seenUserBlocks.length - 1] ?? '';
          if (promptText.includes('/plan')) {
            for (const c of toolCallChunks([
              {
                callId: `plan_${callNum}`,
                toolName: 'update_plan',
                args: {
                  title: 'Canopy Rollout Plan',
                  awaitingApproval: true,
                  steps: [
                    { id: 's1', title: 'Inspect architecture attachment', status: 'completed' },
                    { id: 's2', title: 'Distill permanent memory rule', status: 'pending' }
                  ]
                }
              }
            ])) {
              yield c;
            }
            return;
          }
          if (promptText.includes('/learn')) {
            for (const c of toolCallChunks([
              {
                callId: `learn_${callNum}`,
                toolName: 'record_learned_rule',
                args: {
                  scope: 'project',
                  category: 'architecture',
                  rule: 'Always isolate shadow-Git checkpoints outside the user workspace .git directory.'
                }
              },
              {
                callId: `br_open_${callNum}`,
                toolName: 'browser_open',
                args: { url: 'http://127.0.0.1:4173' }
              },
              {
                callId: `br_insp_${callNum}`,
                toolName: 'browser_inspect',
                args: {}
              }
            ])) {
              yield c;
            }
            return;
          }
        }

        for (const c of textChunks(`Canopy response #${callNum}: UniqueSearchTokenAlpha verified.`)) {
          yield c;
        }
      }
    };

    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DATA_DIR: dataDir,
        FUGUE_DAEMON_PORT: '0',
        FUGUE_DAEMON_TOKEN: randomBytes(24).toString('hex')
      },
      {
        emitBeaconToStdout: false,
        provider,
        browserDriver: ipcBrowser!.driver,
        skillsHomeDir: fakeHomeDir,
        autoResumeOnStartup: false
      }
    );

    const rpc = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
      const res = await fetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      const frame = (await res.json()) as JsonRpcResponse<T>;
      if ('error' in frame) {
        throw new Error(`RPC ${method} failed: ${frame.error.message}`);
      }
      return frame.result;
    };

    try {
      const project = await daemon.orchestrator.registerProject('CanopyProject', workspaceRoot);
      const agent = await daemon.orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Canopy-Architect',
        modelId: 'gpt-4.1'
      });

      // 1. Skills & Memory CRUD + 1-click External Import (Claude skill + CLAUDE.md rule + MCP server)
      const upserted = await rpc<SkillsUpsertRpcResult>('skills.upsert', {
        name: 'Strict Type Guard',
        description: 'Enforce strict noUncheckedIndexedAccess guards',
        scope: 'project',
        projectId: project.projectId,
        content: 'Check array bounds before indexing.'
      });
      expect(upserted.skill.scope).toBe('project');
      expect(upserted.skill.enabled).toBe(true);

      const imported = await rpc<SkillsImportExternalRpcResult>('skills.importExternal', {
        sources: ['claude'],
        targetScope: 'global'
      });
      expect(imported.importedSkills).toBe(1);
      expect(imported.importedRules).toBe(1);
      expect(imported.importedMcpServers).toBe(1);

      const toggled = await rpc<SkillsToggleRpcResult>('skills.toggle', {
        id: 'global:api-design',
        enabled: false
      });
      expect(toggled.skill.enabled).toBe(false);

      await rpc<MemoryUpdateRpcResult>('memory.update', {
        scope: 'global',
        appendRule: 'Never create nested cards inside cards.'
      });

      const listed = await rpc<SkillsListRpcResult>('skills.list', {
        projectId: project.projectId
      });
      expect(listed.skills.map((s) => s.slug)).toEqual(['api-design', 'strict-type-guard']);
      expect(listed.globalMemory).toContain('Never create nested cards inside cards.');

      // 2. `session.extractFileAttachment` + `/plan` turn with `fileAttachments` + `plan.updated`
      const extracted = await rpc<SessionExtractFileAttachmentRpcResult>(
        'session.extractFileAttachment',
        {
          fileName: 'spec.md',
          contentText: '# Canopy Spec\nShadow checkpoints & flat UI.\n'
        }
      );
      expect(extracted.attachment.format).toBe('markdown');

      const planEvents: EventEnvelope[] = [];
      const unsub = daemon.orchestrator.onEvent((ev) => {
        if (ev.payload.type === 'plan.updated') {
          planEvents.push(ev);
        }
      });

      const sendPlan = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: '/plan Review attached spec and propose steps',
        fileAttachments: [extracted.attachment]
      });
      await daemon.sessionHost.waitForRun(sendPlan.runId);

      // System prompt received active project skill + global MEMORY.md (while disabled skill was excluded)
      expect(seenSystemPrompts[0]).toContain('Strict Type Guard');
      expect(seenSystemPrompts[0]).toContain('Never create nested cards inside cards.');
      expect(seenSystemPrompts[0]).not.toContain('REST & RPC contract conventions');
      // Outbound LLM saw `<attached_file ...>`, while persisted chat bubble keeps clean user text + fileAttachments chip!
      expect(seenUserBlocks[0]).toContain('<attached_file name="spec.md"');

      const histAfterPlan = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      });
      expect(histAfterPlan.activePlan?.title).toBe('Canopy Rollout Plan');
      expect(histAfterPlan.activePlan?.awaitingApproval).toBe(true);
      const userBubble = histAfterPlan.messages.find((m) => m.role === 'user');
      expect(userBubble?.text).toBe('/plan Review attached spec and propose steps');
      expect(userBubble?.text).not.toContain('<attached_file');
      expect(userBubble?.fileAttachments?.[0]?.fileName).toBe('spec.md');

      // 3. `/learn` follow-up automatically clears `awaitingApproval` on activePlan, distills rule to project MEMORY.md, and exercises IPC Browser tools!
      const sendLearn = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: '/learn Approved — distill checkpoint isolation rule and inspect preview'
      });
      await daemon.sessionHost.waitForRun(sendLearn.runId);
      unsub();

      expect(planEvents.some((ev) => ev.payload.type === 'plan.updated' && !ev.payload.plan.awaitingApproval)).toBe(
        true
      );
      const listedAfterLearn = await rpc<SkillsListRpcResult>('skills.list', {
        projectId: project.projectId
      });
      expect(listedAfterLearn.projectMemory).toContain('shadow-Git checkpoints');

      // 4. Explicit manual compaction (`session.compact`)
      const compactRes = await rpc<SessionCompactRpcResult>('session.compact', {
        projectId: project.projectId,
        agentId: agent.agentId,
        focus: 'Preserve Canopy architecture decisions'
      });
      expect(compactRes.ok).toBe(true);
      expect(compactRes.beforeTokens).toBeGreaterThan(0);

      // 5. Full-text `session.searchMessages` + Agent Archive filtering (`agent.updateConfig({ archived: true })`)
      const searchActive = await rpc<SessionSearchMessagesRpcResult>('session.searchMessages', {
        query: 'UniqueSearchTokenAlpha'
      });
      expect(searchActive.hits.length).toBeGreaterThanOrEqual(1);
      expect(searchActive.hits[0]?.agentId).toBe(agent.agentId);

      const archivedAgent = await rpc<AgentInstanceSummary>('agent.updateConfig', {
        agentId: agent.agentId,
        archived: true
      });
      expect(typeof archivedAgent.archivedAt).toBe('number');

      const searchHiddenWhenArchived = await rpc<SessionSearchMessagesRpcResult>(
        'session.searchMessages',
        { query: 'UniqueSearchTokenAlpha' }
      );
      expect(searchHiddenWhenArchived.hits).toHaveLength(0);

      const searchIncludedWhenFlagged = await rpc<SessionSearchMessagesRpcResult>(
        'session.searchMessages',
        { query: 'UniqueSearchTokenAlpha', includeArchived: true }
      );
      expect(searchIncludedWhenFlagged.hits.length).toBeGreaterThanOrEqual(1);

      // 6. Pre-restart persisted SQLite `tool.approval_required` (no in-memory waiter) resolves & auto-resumes!
      daemon.orchestrator.recordEvent({
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: 'run_pre_restart_approval',
        payload: {
          type: 'tool.approval_required',
          callId: 'call_persisted_pre_restart',
          toolName: 'run_shell',
          args: { command: 'echo resumed-after-restart' }
        }
      });
      const histWithPending = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      });
      expect(
        histWithPending.pendingApprovals.some((a) => a.callId === 'call_persisted_pre_restart')
      ).toBe(true);

      let resolvePostApprovalRun!: (runId: string) => void;
      const postApprovalRunDone = new Promise<string>((resolve) => {
        resolvePostApprovalRun = resolve;
      });
      const unsubResume = daemon.orchestrator.onEvent((ev) => {
        if (
          ev.agentId === agent.agentId &&
          ev.payload.type === 'run.finished' &&
          ev.payload.status === 'completed'
        ) {
          resolvePostApprovalRun(ev.runId);
        }
      });

      const approvePersisted = await rpc<SessionApproveToolRpcResult>('session.approveTool', {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: 'run_pre_restart_approval',
        callId: 'call_persisted_pre_restart',
        approved: true
      });
      expect(approvePersisted).toEqual({
        ok: true,
        callId: 'call_persisted_pre_restart',
        approved: true
      });
      const resumedRunId = await postApprovalRunDone;
      unsubResume();
      await daemon.sessionHost.waitForRun(resumedRunId);

      const histAfterApproval = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      });
      expect(histAfterApproval.pendingApprovals).toHaveLength(0);
    } finally {
      ipcBrowser?.dispose();
      await daemon.shutdown();
    }
    },
    20_000
  );

  it(
    'v0.6.1 E2E: persists rememberForSession allow rules in SQLite across daemon restarts and auto-cancels pending approvals on live user steering without deadlock',
    async () => {
      const root = await makeTempDir('ca-v061-allow-rules-steer-');
      const dataDir = join(root, 'data');
      const workspaceRoot = join(root, 'workspace');
      const dbPath = join(dataDir, 'orchestrator.sqlite');
      await mkdir(dataDir, { recursive: true });
      await mkdir(workspaceRoot, { recursive: true });

      const model = makeModelProfile({ id: 'gpt-4.1' });
      const seenRequests: InferenceRequest[] = [];
      let turnIndex = 0;

      const { adapter } = createScriptedProvider((req) => {
        seenRequests.push(req);
        turnIndex += 1;
        // Run 1 (before restart): requests `run_shell` (`mkdir -p cache-a`), pauses for approval in `ask` mode
        if (turnIndex === 1) {
          return toolCallChunks([
            {
              callId: 'call_mkdir_1',
              toolName: 'run_shell',
              args: { command: 'mkdir -p cache-a' }
            }
          ]);
        }
        if (turnIndex === 2) {
          return textChunks('Created cache-a after session-remembered approval.');
        }
        // Run 2 (after daemon restart): requests `run_shell` (`mkdir -p cache-b`), must auto-run via persisted SQLite rule!
        if (turnIndex === 3) {
          return toolCallChunks([
            {
              callId: 'call_mkdir_2',
              toolName: 'run_shell',
              args: { command: 'mkdir -p cache-b' }
            }
          ]);
        }
        if (turnIndex === 4) {
          return textChunks('Created cache-b with zero approval prompt after restart.');
        }
        // Run 3: requests `write_file` (`draft.txt`), pauses in `AWAITING_APPROVAL`, then user steers directly!
        if (turnIndex === 5) {
          return toolCallChunks([
            {
              callId: 'call_write_draft',
              toolName: 'write_file',
              args: { path: 'draft.txt', content: 'do not write this\n' }
            }
          ]);
        }
        return textChunks('Pivoted cleanly to steered user instruction without writing draft.txt.');
      });

      const makeRpcCaller =
        (baseUrl: string, token: string) =>
        async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
          const res = await fetch(`${baseUrl}/rpc`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
          });
          const frame = (await res.json()) as JsonRpcResponse<T>;
          if ('error' in frame) {
            throw new Error(`RPC ${method} failed: ${frame.error.message}`);
          }
          return frame.result;
        };

      const waitUntil = async (predicate: () => boolean, timeoutMs = 4_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate()) {
          if (Date.now() > deadline) {
            throw new Error('Timed out waiting for test condition.');
          }
          await new Promise((r) => setTimeout(r, 15));
        }
      };

      // --- Instance 1 (Before Daemon Restart) ---
      const orch1 = new LocalWorkspaceOrchestrator({ dbPath });
      const host1 = new AgentSessionHost({
        orchestrator: orch1,
        modelRegistry: { [model.id]: model },
        provider: adapter,
        baseTools: () => createCoreToolSet(),
        getPermissionPolicy: () => ({ ...DEFAULT_EXECUTION_PERMISSION_POLICY, mode: 'ask' })
      });
      const gateway1 = new LocalDaemonGateway(orch1, {
        sessionHost: host1,
        sseHeartbeatMs: 0
      });
      const started1 = await gateway1.start();
      const rpc1 = makeRpcCaller(started1.baseUrl, started1.token);

      const project = await orch1.registerProject('AllowRuleSteerRepo', workspaceRoot);
      const agent = await orch1.createAgent({
        projectId: project.projectId,
        displayName: 'Steerable-Engineer',
        modelId: model.id,
        permissionMode: 'ask'
      });

      const run1 = await rpc1<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Create cache-a directory'
      });
      const run1Done = host1.waitForRun(run1.runId);

      await waitUntil(
        () => host1.listPendingApprovals({ agentId: agent.agentId }).length === 1
      );

      const approved1 = await rpc1<SessionApproveToolRpcResult>('session.approveTool', {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: run1.runId,
        callId: 'call_mkdir_1',
        approved: true,
        rememberForSession: true
      });
      expect(approved1.ok).toBe(true);
      expect(orch1.store.getAgentSessionAllowRules(agent.agentId)).toContain('run_shell:mkdir');

      await run1Done;
      expect((await stat(join(workspaceRoot, 'cache-a'))).isDirectory()).toBe(true);

      await gateway1.stop();
      host1.close();
      orch1.close();

      // --- Instance 2 (After Full SQLite Daemon Restart) ---
      const orch2 = new LocalWorkspaceOrchestrator({ dbPath });
      orchestratorsToClose.push(orch2);
      const host2 = new AgentSessionHost({
        orchestrator: orch2,
        modelRegistry: { [model.id]: model },
        provider: adapter,
        baseTools: () => createCoreToolSet(),
        getPermissionPolicy: () => ({ ...DEFAULT_EXECUTION_PERMISSION_POLICY, mode: 'ask' })
      });
      hostsToClose.push(host2);
      const gateway2 = new LocalDaemonGateway(orch2, {
        sessionHost: host2,
        sseHeartbeatMs: 0
      });
      const started2 = await gateway2.start();
      gatewaysToStop.push(gateway2);
      const rpc2 = makeRpcCaller(started2.baseUrl, started2.token);

      // Saved `run_shell:mkdir` rule is preloaded from SQLite and allows Run 2 without pausing!
      expect(host2.getAgentSessionAllowRules(agent.agentId)).toContain('run_shell:mkdir');
      const run2ApprovalEvents: EventEnvelope[] = [];
      let run2Finished = false;
      const unsubRun2 = orch2.onEvent((ev) => {
        if (ev.agentId === agent.agentId && ev.payload.type === 'tool.approval_required') {
          run2ApprovalEvents.push(ev);
        }
        if (ev.agentId === agent.agentId && ev.payload.type === 'run.finished') {
          run2Finished = true;
        }
      });

      const run2 = await rpc2<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Create cache-b directory'
      });
      await host2.waitForRun(run2.runId);
      await waitUntil(() => run2Finished && !host2.isAgentRunning(agent.agentId));
      unsubRun2();
      expect(run2ApprovalEvents).toHaveLength(0);
      expect(orch2.store.getAgent(agent.agentId)?.lifecycleState).toBe('WAITING');
      expect((await stat(join(workspaceRoot, 'cache-b'))).isDirectory()).toBe(true);

      // --- Run 3: Live Steering Auto-Cancels Pending Approval ---
      const resolvedApprovalEvents: EventEnvelope[] = [];
      const unsubSteer = orch2.onEvent((ev) => {
        if (ev.agentId === agent.agentId && ev.payload.type === 'tool.approval_resolved') {
          resolvedApprovalEvents.push(ev);
        }
      });

      const run3 = await rpc2<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Write draft.txt'
      });
      const run3Done = host2.waitForRun(run3.runId);

      await waitUntil(
        () =>
          host2.listPendingApprovals({ agentId: agent.agentId }).length === 1 &&
          orch2.store.getAgent(agent.agentId)?.lifecycleState === 'AWAITING_APPROVAL'
      );

      // User submits a steering prompt directly in the composer without clicking Approve/Reject!
      const steerPrompt = 'Skip writing draft.txt and summarize cache folders instead';
      const steerRes = await rpc2<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: steerPrompt
      });
      expect(steerRes.accepted).toBe(true);
      expect(steerRes.queued).toBe(true);

      // Pending approval dock clears immediately and `tool.approval_resolved` is recorded!
      expect(host2.listPendingApprovals({ agentId: agent.agentId })).toHaveLength(0);
      const histMidSteer = await rpc2<SessionGetHistoryRpcResult>('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      });
      expect(histMidSteer.pendingApprovals).toHaveLength(0);

      const run3Summary = await run3Done;
      unsubSteer();
      expect(run3Summary?.finalLifecycleState).toBe('WAITING');
      await expect(stat(join(workspaceRoot, 'draft.txt'))).rejects.toThrow();

      const supersededEv = resolvedApprovalEvents.find(
        (ev) => ev.payload.type === 'tool.approval_resolved' && ev.payload.callId === 'call_write_draft'
      );
      expect(supersededEv?.payload.type === 'tool.approval_resolved' && supersededEv.payload.approved).toBe(
        false
      );
      expect(
        supersededEv?.payload.type === 'tool.approval_resolved' ? supersededEv.payload.feedback : ''
      ).toContain(`Superseded by new user instruction: ${steerPrompt}`);

      // Verify the final LLM turn received BOTH the denied tool_result and the steered user message!
      const finalReq = seenRequests[seenRequests.length - 1]!;
      const allTurnTexts = finalReq.messages.flatMap((m) =>
        m.blocks.map((b) =>
          b.type === 'text' ? b.text : b.type === 'tool_result' ? b.content : ''
        )
      );
      expect(allTurnTexts.some((t) => t.includes(`Superseded by new user instruction: ${steerPrompt}`))).toBe(
        true
      );
      expect(allTurnTexts).toContain(steerPrompt);
    },
    20_000
  );

  it(
    'v0.6.3 E2E: calling session.send while ask_user_choice is pending resolves the live (and pre-restart) choice with customText immediately without deadlock',
    async () => {
      const root = await makeTempDir('ca-v063-choice-steer-');
      const dataDir = join(root, 'data');
      const workspaceRoot = join(root, 'workspace');
      await mkdir(dataDir, { recursive: true });
      await mkdir(workspaceRoot, { recursive: true });

      const model = makeModelProfile({ id: 'gpt-4.1' });
      const seenRequests: InferenceRequest[] = [];
      let turnIndex = 0;

      const { adapter } = createScriptedProvider((req) => {
        seenRequests.push(req);
        turnIndex += 1;
        if (turnIndex === 1) {
          return toolCallChunks([
            {
              callId: 'call_choice_lighting',
              toolName: 'ask_user_choice',
              args: {
                question: 'Which lighting mood should we render?',
                options: [
                  { id: 'dawn', label: 'Dawn' },
                  { id: 'dusk', label: 'Dusk' }
                ],
                allowCustomInput: true
              }
            }
          ]);
        }
        return textChunks(`Applied user choice on turn ${turnIndex}.`);
      });

      const orch = new LocalWorkspaceOrchestrator({ dbPath: join(dataDir, 'orchestrator.sqlite') });
      orchestratorsToClose.push(orch);
      const host = new AgentSessionHost({
        orchestrator: orch,
        modelRegistry: { [model.id]: model },
        provider: adapter,
        baseTools: () => createCoreToolSet(),
        generalTools: () => createGeneralPurposeTools(),
        getPermissionPolicy: () => DEFAULT_EXECUTION_PERMISSION_POLICY
      });
      hostsToClose.push(host);
      const gateway = new LocalDaemonGateway(orch, {
        sessionHost: host,
        sseHeartbeatMs: 0
      });
      const started = await gateway.start();
      gatewaysToStop.push(gateway);

      const rpc = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
        const res = await fetch(`${started.baseUrl}/rpc`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${started.token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
        });
        const frame = (await res.json()) as JsonRpcResponse<T>;
        if ('error' in frame) {
          throw new Error(`RPC ${method} failed: ${frame.error.message}`);
        }
        return frame.result;
      };

      const waitUntil = async (predicate: () => boolean, timeoutMs = 4_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate()) {
          if (Date.now() > deadline) {
            throw new Error('Timed out waiting for choice test condition.');
          }
          await new Promise((r) => setTimeout(r, 15));
        }
      };

      const project = await orch.registerProject('ChoiceSteerRepo', workspaceRoot);
      const agent = await orch.createAgent({
        projectId: project.projectId,
        displayName: 'Choice-Director',
        modelId: model.id
      });

      const resolvedChoiceEvents: EventEnvelope[] = [];
      const unsub = orch.onEvent((ev) => {
        if (ev.agentId === agent.agentId && ev.payload.type === 'interaction.choice_resolved') {
          resolvedChoiceEvents.push(ev);
        }
      });

      // 1. Live active run waiting on `ask_user_choice`
      const run1 = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Ask me about lighting mood'
      });
      const run1Done = host.waitForRun(run1.runId);

      await waitUntil(
        () =>
          host.listPendingChoices({ agentId: agent.agentId }).length === 1 &&
          orch.store.getAgent(agent.agentId)?.lifecycleState === 'AWAITING_APPROVAL'
      );

      // Direct `session.send` resolves the waiting choice with `{ selectedOptionIds: [], customText }`!
      const directReply = 'Use Dusk with warm golden rim lighting';
      const steerRes = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: directReply
      });
      expect(steerRes.accepted).toBe(true);
      expect(steerRes.queued).toBe(true);
      expect(host.listPendingChoices({ agentId: agent.agentId })).toHaveLength(0);

      const run1Summary = await run1Done;
      expect(run1Summary?.finalLifecycleState).toBe('WAITING');

      const liveResolved = resolvedChoiceEvents.find(
        (ev) =>
          ev.payload.type === 'interaction.choice_resolved' &&
          ev.payload.callId === 'call_choice_lighting'
      );
      expect(
        liveResolved?.payload.type === 'interaction.choice_resolved'
          ? liveResolved.payload
          : undefined
      ).toMatchObject({
        type: 'interaction.choice_resolved',
        callId: 'call_choice_lighting',
        selectedOptionIds: [],
        customText: directReply
      });

      const secondTurnReq = seenRequests[1]!;
      const toolResultTexts = secondTurnReq.messages.flatMap((m) =>
        m.blocks.map((b) => (b.type === 'tool_result' ? b.content : ''))
      );
      expect(toolResultTexts.some((t) => t.includes(directReply))).toBe(true);

      // 2. Pre-restart persisted `interaction.choice_requested` in SQLite (no active run) also clears on `session.send`
      orch.recordEvent({
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: 'run_pre_restart_choice',
        payload: {
          type: 'interaction.choice_requested',
          callId: 'call_persisted_choice_1',
          question: 'Pick export format',
          options: [{ id: 'png', label: 'PNG' }]
        }
      });
      const histBefore = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      });
      expect(histBefore.pendingChoices?.some((c) => c.callId === 'call_persisted_choice_1')).toBe(
        true
      );

      let run2Finished = false;
      const unsubRun2 = orch.onEvent((ev) => {
        if (ev.agentId === agent.agentId && ev.payload.type === 'run.finished') {
          run2Finished = true;
        }
      });
      const run2 = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Export lossless WebP instead'
      });
      await host.waitForRun(run2.runId);
      await waitUntil(() => run2Finished && !host.isAgentRunning(agent.agentId));
      unsubRun2();
      unsub();

      const histAfter = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      });
      expect(histAfter.pendingChoices ?? []).toHaveLength(0);
    },
    20_000
  );

  it(
    'v0.7.0 Universal ACP orchestration: zero-cold-probe opt-in, lossless native -> acp:claude-code -> acp:codex -> native context handoff, and Cross-Vendor Swarm',
    async () => {
      const dataDir = await makeTempDir('fugue-v070-acp-data-');
      const workspaceRoot = await makeTempDir('fugue-v070-acp-ws-');

      await execFileAsync('git', ['init'], { cwd: workspaceRoot });
      await execFileAsync('git', ['config', 'user.email', 'test@example.test'], {
        cwd: workspaceRoot
      });
      await execFileAsync('git', ['config', 'user.name', 'Fugue Test'], { cwd: workspaceRoot });
      await writeFile(join(workspaceRoot, 'README.md'), '# v0.7.0 Cross-Vendor Repo\n', 'utf8');
      await execFileAsync('git', ['add', '.'], { cwd: workspaceRoot });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: workspaceRoot });

      let availabilityProbes = 0;
      const dispatchedByEngine = new Map<
        string,
        Array<{
          prompt: string;
          workspaceRoot: string;
          fromEngine?: string;
          toEngine?: string;
          summaryMarkdown?: string;
        }>
      >();

      const makeMockAcpBridge = (engineType: string): SessionBridge => ({
        engineType: engineType as SessionBridge['engineType'],
        capabilities: {
          supportsInteractiveApproval: true,
          supportsSessionHistory: false,
          supportsMidRunModelSwitch: false,
          supportsTokenUsage: true
        },
        async isAvailable(): Promise<boolean> {
          availabilityProbes += 1;
          return true;
        },
        async *dispatchPrompt(params): AsyncIterable<EventEnvelope> {
          const list = dispatchedByEngine.get(engineType) ?? [];
          list.push({
            prompt: params.prompt,
            workspaceRoot: params.workspaceRoot,
            ...(params.contextHandoff
              ? {
                  fromEngine: params.contextHandoff.fromEngine,
                  toEngine: params.contextHandoff.toEngine,
                  summaryMarkdown: params.contextHandoff.summaryMarkdown
                }
              : {})
          });
          dispatchedByEngine.set(engineType, list);

          const ts = Date.now();
          let seq = 1;
          yield {
            seq: seq++,
            timestamp: ts,
            projectId: params.projectId,
            agentId: params.agentId,
            runId: params.runId,
            payload: {
              type: 'run.started',
              modelId: params.model ?? engineType,
              workspaceRoot: params.workspaceRoot
            }
          };

          if (engineType === 'acp:claude-code') {
            yield {
              seq: seq++,
              timestamp: ts,
              projectId: params.projectId,
              agentId: params.agentId,
              runId: params.runId,
              payload: {
                type: 'plan.updated',
                plan: {
                  agentId: params.agentId,
                  title: 'Claude Code ACP plan',
                  updatedAt: ts,
                  steps: [{ id: 's1', title: 'Add jti replay filter', status: 'completed' }]
                }
              }
            };
          }

          const replyText =
            engineType === 'acp:claude-code'
              ? 'Added jti replay bloom filter in Claude Code.'
              : engineType === 'acp:codex'
                ? 'Implemented 6 concurrent refresh tests in Codex.'
                : `Handled by ${engineType}.`;

          yield {
            seq: seq++,
            timestamp: ts,
            projectId: params.projectId,
            agentId: params.agentId,
            runId: params.runId,
            payload: {
              type: 'message.delta',
              turn: 0,
              channel: 'text',
              delta: replyText
            }
          };
          yield {
            seq: seq++,
            timestamp: ts,
            projectId: params.projectId,
            agentId: params.agentId,
            runId: params.runId,
            payload: {
              type: 'run.finished',
              status: 'completed',
              totalUsage: {
                inputTokens: 90,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 28
              }
            }
          };
        }
      });

      const nativeRequests: InferenceRequest[] = [];
      let swarmCoordinatorSpawned = false;
      const { adapter: nativeProvider } = createScriptedProvider((req) => {
        nativeRequests.push(req);
        const lastMsg = req.messages[req.messages.length - 1];
        const lastText =
          lastMsg?.blocks
            .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? b.content : ''))
            .join('\n') ?? '';

        const hasSpawnTool = (req.tools ?? []).some((t) => t.name === 'swarm_spawn_worker');
        if (hasSpawnTool && !swarmCoordinatorSpawned && lastText.includes('Coordinate cross-vendor')) {
          swarmCoordinatorSpawned = true;
          return toolCallChunks([
            {
              callId: 'call_spawn_claude_acp',
              toolName: 'swarm_spawn_worker',
              args: {
                name: 'claude-reviewer',
                roleDirective: 'Security reviewer via Claude Code ACP',
                brief: 'Review token rotation grace window in isolated worktree.',
                engineType: 'acp:claude-code',
                workspaceMode: 'worktree'
              }
            },
            {
              callId: 'call_spawn_native_coder',
              toolName: 'swarm_spawn_worker',
              args: {
                name: 'native-coder',
                roleDirective: 'Native TypeScript implementer',
                brief: 'Implement token rotation types in isolated worktree.',
                engineType: 'native',
                workspaceMode: 'worktree'
              }
            }
          ]);
        }

        if (lastText.includes('Implement token rotation types')) {
          return textChunks('Native worker implemented token rotation types.');
        }

        if (lastText.includes('Design an auth token rotation')) {
          return textChunks('Drafted token rotation state machine v1.');
        }

        return textChunks('Synthesized final summary across Native, Claude Code, and Codex.');
      });

      const daemon = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDir,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          provider: nativeProvider,
          acpBridgeFactory: (cfg) => makeMockAcpBridge(cfg.engineType)
        }
      );
      daemonsToShutdown.push(daemon);

      const rpc = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
        const res = await fetch(`${daemon.started.baseUrl}/rpc`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${daemon.started.token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) })
        });
        const frame = (await res.json()) as JsonRpcResponse<T>;
        if ('error' in frame) {
          throw new Error(`RPC ${method} failed: ${frame.error.message}`);
        }
        return frame.result;
      };

      // 1. Zero cold-start probing on fresh daemon boot
      expect(availabilityProbes).toBe(0);
      const initialAcp = await rpc<AcpListAgentsRpcResult>('acp.listAgents');
      expect(initialAcp.agents.map((a) => a.id)).toEqual([
        'claude-code',
        'codex',
        'gemini',
        'dsh',
        'opencode'
      ]);
      expect(initialAcp.agents.every((a) => !a.enabled && !a.available)).toBe(true);
      expect(availabilityProbes).toBe(0);

      // 2. Opt-in built-in ACP presets + custom ACP agent + removal
      const claudeCfg = await rpc<AcpConfigureAgentRpcResult>('acp.configureAgent', {
        id: 'claude-code',
        enabled: true,
        fallbackModelId: 'gpt-4.1'
      });
      expect(claudeCfg.agent.enabled).toBe(true);
      expect(claudeCfg.agent.available).toBe(true);
      expect(claudeCfg.agent.engineType).toBe('acp:claude-code');
      expect(claudeCfg.agent.fallbackModelId).toBe('gpt-4.1');

      const codexCfg = await rpc<AcpConfigureAgentRpcResult>('acp.configureAgent', {
        id: 'codex',
        enabled: true
      });
      expect(codexCfg.agent.enabled).toBe(true);
      expect(codexCfg.agent.available).toBe(true);
      expect(codexCfg.agent.engineType).toBe('acp:codex');

      const customCfg = await rpc<AcpConfigureAgentRpcResult>('acp.configureAgent', {
        id: 'my-local-harness',
        presetId: 'custom',
        displayName: 'My Local ACP Harness',
        command: 'my-acp-bin',
        args: ['--acp'],
        enabled: true
      });
      expect(customCfg.agent.engineType).toBe('acp:custom:my-local-harness');
      expect(customCfg.agent.available).toBe(true);

      const removedCustom = await rpc<AcpRemoveCustomAgentRpcResult>('acp.removeCustomAgent', {
        id: 'my-local-harness'
      });
      expect(removedCustom).toEqual({ ok: true, id: 'my-local-harness' });

      // 3. Lossless Cross-Vendor Mid-Chat Engine Switch: native -> acp:claude-code -> acp:codex -> native
      const project = await daemon.orchestrator.registerProject('CrossVendorRepo', workspaceRoot);
      const chatAgent = await rpc<AgentInstanceSummary>('agent.create', {
        projectId: project.projectId,
        displayName: 'Polyglot-Architect',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });

      const turn1 = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: chatAgent.agentId,
        prompt: 'Design an auth token rotation state machine with 15-minute grace window.'
      });
      await daemon.sessionHost.waitForRun(turn1.runId);

      // Switch mid-chat to Claude Code ACP
      const updatedClaude = await rpc<AgentInstanceSummary>('agent.updateConfig', {
        agentId: chatAgent.agentId,
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      expect(updatedClaude.engineType).toBe('acp:claude-code');

      const turn2 = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: chatAgent.agentId,
        prompt: 'Add replay-attack detection to the grace window.'
      });
      await daemon.sessionHost.waitForRun(turn2.runId);

      const claudeDispatches = dispatchedByEngine.get('acp:claude-code') ?? [];
      expect(claudeDispatches).toHaveLength(1);
      expect(claudeDispatches[0]?.fromEngine).toBe('native');
      expect(claudeDispatches[0]?.toEngine).toBe('acp:claude-code');
      expect(claudeDispatches[0]?.summaryMarkdown).toContain('auth token rotation state machine');
      expect(claudeDispatches[0]?.summaryMarkdown).toContain(
        'Drafted token rotation state machine v1.'
      );

      // Switch mid-chat to Codex ACP
      await rpc<AgentInstanceSummary>('agent.updateConfig', {
        agentId: chatAgent.agentId,
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });

      const turn3 = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: chatAgent.agentId,
        prompt: 'Write unit test cases for concurrent refresh.'
      });
      await daemon.sessionHost.waitForRun(turn3.runId);

      const codexDispatches = dispatchedByEngine.get('acp:codex') ?? [];
      expect(codexDispatches).toHaveLength(1);
      expect(codexDispatches[0]?.fromEngine).toBe('acp:claude-code');
      expect(codexDispatches[0]?.toEngine).toBe('acp:codex');
      expect(codexDispatches[0]?.summaryMarkdown).toContain(
        'Added jti replay bloom filter in Claude Code.'
      );

      // Switch back to Native API and verify full 3-vendor canonical history + ACP plan persistence
      await rpc<AgentInstanceSummary>('agent.updateConfig', {
        agentId: chatAgent.agentId,
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const reqCountBeforeTurn4 = nativeRequests.length;
      const turn4 = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: chatAgent.agentId,
        prompt: 'Summarize all three stages.'
      });
      await daemon.sessionHost.waitForRun(turn4.runId);

      const turn4Req = nativeRequests[reqCountBeforeTurn4]!;
      const allTurn4Texts = turn4Req.messages
        .flatMap((m) => m.blocks.map((b) => (b.type === 'text' ? b.text : '')))
        .join('\n');
      expect(allTurn4Texts).toContain('Drafted token rotation state machine v1.');
      expect(allTurn4Texts).toContain('Added jti replay bloom filter in Claude Code.');
      expect(allTurn4Texts).toContain('Implemented 6 concurrent refresh tests in Codex.');

      const historyAfterHandoff = await rpc<SessionGetHistoryRpcResult>('session.getHistory', {
        projectId: project.projectId,
        agentId: chatAgent.agentId
      });
      expect(historyAfterHandoff.activePlan?.title).toBe('Claude Code ACP plan');

      // 4. Cross-Vendor Swarm: coordinator spawns ACP + Native workers in isolated git worktrees
      const coordinator = await rpc<AgentInstanceSummary>('agent.create', {
        projectId: project.projectId,
        displayName: 'Swarm-Lead',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const swarmRun = await rpc<SessionSendRpcResult>('session.send', {
        projectId: project.projectId,
        agentId: coordinator.agentId,
        prompt: 'Coordinate cross-vendor review and implementation.',
        swarmMode: true
      });
      await daemon.sessionHost.waitForRun(swarmRun.runId);

      const waitUntil = async (predicate: () => boolean, timeoutMs = 8_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate()) {
          if (Date.now() > deadline) {
            throw new Error('Timed out waiting for Cross-Vendor Swarm workers to finish.');
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      };

      await waitUntil(() => {
        const snap = daemon.swarmEngine.getSessionForAgent(
          project.projectId,
          coordinator.agentId
        );
        if (!snap || snap.workers.length < 2) {
          return false;
        }
        return (
          (dispatchedByEngine.get('acp:claude-code')?.length ?? 0) >= 2 &&
          snap.workers.every((w) => w.state === 'waiting' || w.state === 'done')
        );
      });

      const swarmSnap = daemon.swarmEngine.getSessionForAgent(
        project.projectId,
        coordinator.agentId
      )!;
      expect(swarmSnap.workers).toHaveLength(2);
      const claudeWorker = swarmSnap.workers.find((w) => w.name === 'claude-reviewer')!;
      const nativeWorker = swarmSnap.workers.find((w) => w.name === 'native-coder')!;
      expect(
        daemon.orchestrator.store.getAgent(claudeWorker.agentId)?.engineType
      ).toBe('acp:claude-code');
      expect(daemon.orchestrator.store.getAgent(nativeWorker.agentId)?.engineType).toBe('native');

      const claudeSwarmDispatch = dispatchedByEngine.get('acp:claude-code')?.[1];
      expect(claudeSwarmDispatch?.workspaceRoot).toBeTruthy();
      expect(claudeSwarmDispatch?.workspaceRoot).not.toBe(workspaceRoot);
    },
    25_000
  );

  it(
    'v0.7.0 CloudConnector: vault-encrypted auth session, 4-domain Zero-Knowledge E2EE sync, and Host-Node WebSocket remote RPC + live event relay',
    async () => {
      const dataDirA = await makeTempDir('fugue-v070-cloud-a-');
      const dataDirB = await makeTempDir('fugue-v070-cloud-b-');
      const wsRootA = await makeTempDir('fugue-v070-host-ws-');

      // In-memory mock Fugue Cloud HTTP + /v1/relay WebSocket hub
      const cloudSyncEnvelopes = new Map<CloudSyncDomain, E2eeEncryptedEnvelope>();
      const connectedRelayPeers = new Map<
        string,
        {
          deviceId: string;
          name: string;
          platform: 'macos' | 'windows' | 'linux';
          isHostNode: boolean;
          activeRunCount: number;
          engines: Array<{
            engineType: string;
            displayName: string;
            modelId?: string;
            available: boolean;
          }>;
          deliverToClient: (rawJson: string) => void;
        }
      >();
      const rawRelayFramesOnWire: string[] = [];

      const broadcastPresence = (): void => {
        const devices = Array.from(connectedRelayPeers.values()).map((p) => ({
          deviceId: p.deviceId,
          name: p.name,
          platform: p.platform,
          isHostNode: p.isHostNode,
          online: true,
          lastSeenAt: Date.now(),
          activeRunCount: p.activeRunCount,
          engines: p.engines
        }));
        const presenceFrame = JSON.stringify({
          type: 'relay.presence',
          devices
        });
        for (const peer of connectedRelayPeers.values()) {
          peer.deliverToClient(presenceFrame);
        }
      };

      const mockCloudFetch = async (
        input: string | URL,
        init?: RequestInit
      ): Promise<{
        ok: boolean;
        status: number;
        json: () => Promise<unknown>;
        text: () => Promise<string>;
      }> => {
        const url = new URL(typeof input === 'string' ? input : input.toString());
        const body =
          typeof init?.body === 'string' && init.body.length > 0
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};

        const reply = (status: number, payload: unknown) => ({
          ok: status >= 200 && status < 300,
          status,
          json: async () => payload,
          text: async () => JSON.stringify(payload)
        });

        if (url.pathname === '/v1/auth/email/request-code' && init?.method === 'POST') {
          return reply(200, { ok: true, expiresInSec: 600, devCodeHint: '424242' });
        }

        if (
          (url.pathname === '/v1/auth/email/verify' ||
            url.pathname === '/v1/auth/oauth/complete') &&
          init?.method === 'POST'
        ) {
          return reply(200, {
            accessToken: `cloud-access-token-${String(body.deviceId ?? 'dev')}`,
            refreshToken: `cloud-refresh-token-${String(body.deviceId ?? 'dev')}`,
            expiresAt: Date.now() + 3600_000,
            user: {
              userId: 'usr_v070_architect',
              email: 'architect@example.test',
              displayName: 'Studio Architect',
              providers: ['email', 'github'],
              createdAt: Date.now()
            }
          });
        }

        if (url.pathname === '/v1/auth/logout' && init?.method === 'POST') {
          return reply(200, { ok: true });
        }

        if (url.pathname === '/v1/devices' && init?.method === 'GET') {
          const devices = Array.from(connectedRelayPeers.values()).map((p) => ({
            deviceId: p.deviceId,
            name: p.name,
            platform: p.platform,
            isHostNode: p.isHostNode,
            online: true,
            lastSeenAt: Date.now(),
            activeRunCount: p.activeRunCount,
            engines: p.engines
          }));
          return reply(200, { devices });
        }

        if (url.pathname === '/v1/sync' && init?.method === 'GET') {
          const items: Partial<Record<CloudSyncDomain, E2eeEncryptedEnvelope>> = {};
          for (const [domain, env] of cloudSyncEnvelopes.entries()) {
            items[domain] = env;
          }
          return reply(200, { items });
        }

        if (url.pathname === '/v1/sync' && init?.method === 'POST') {
          const domain = body.domain as CloudSyncDomain;
          const envelope = body.envelope as E2eeEncryptedEnvelope;
          const existing = cloudSyncEnvelopes.get(domain);
          const expectedRevision =
            typeof body.expectedRevision === 'number' ? body.expectedRevision : 0;
          if (existing && existing.revision !== expectedRevision) {
            return reply(200, {
              ok: false,
              domain,
              revision: existing.revision,
              conflictEnvelope: existing
            });
          }
          cloudSyncEnvelopes.set(domain, envelope);
          return reply(200, {
            ok: true,
            domain,
            revision: envelope.revision
          });
        }

        return reply(404, { error: `Unhandled mock Cloud route: ${url.pathname}` });
      };

      const mockWebSocketFactory = (wsUrl: string): RelayWebSocketLike => {
        const parsed = new URL(wsUrl);
        const initialDeviceId = parsed.searchParams.get('deviceId') ?? 'unknown';
        const listeners = {
          open: [] as Array<(ev: { data?: unknown }) => void>,
          message: [] as Array<(ev: { data?: unknown }) => void>,
          close: [] as Array<(ev: { data?: unknown }) => void>,
          error: [] as Array<(ev: { data?: unknown }) => void>
        };
        let state = 0;

        const deliverToClient = (rawJson: string): void => {
          if (state !== 1) return;
          for (const fn of listeners.message) {
            fn({ data: rawJson });
          }
          socket.onmessage?.({ data: rawJson });
        };

        const socket: RelayWebSocketLike = {
          get readyState() {
            return state;
          },
          addEventListener(type, listener) {
            listeners[type].push(listener);
          },
          send(rawJson: string) {
            rawRelayFramesOnWire.push(rawJson);
            const frame = JSON.parse(rawJson) as CloudRelayFrame;
            if (frame.type === 'relay.hello') {
              connectedRelayPeers.set(frame.deviceId, {
                deviceId: frame.deviceId,
                name: frame.name,
                platform:
                  frame.platform === 'windows' || frame.platform === 'linux'
                    ? frame.platform
                    : 'macos',
                isHostNode: frame.isHostNode,
                activeRunCount: frame.activeRunCount,
                engines: frame.engines,
                deliverToClient
              });
              broadcastPresence();
              return;
            }
            if (frame.type === 'relay.rpc_request' || frame.type === 'relay.rpc_response') {
              const target = connectedRelayPeers.get(frame.targetDeviceId);
              target?.deliverToClient(rawJson);
              return;
            }
            if (frame.type === 'relay.event') {
              for (const [peerId, peer] of connectedRelayPeers.entries()) {
                if (peerId !== frame.sourceDeviceId) {
                  peer.deliverToClient(rawJson);
                }
              }
            }
          },
          close() {
            if (state === 3) return;
            state = 3;
            connectedRelayPeers.delete(initialDeviceId);
            broadcastPresence();
            for (const fn of listeners.close) {
              fn({});
            }
            socket.onclose?.({});
          }
        };

        queueMicrotask(() => {
          if (state === 0) {
            state = 1;
            for (const fn of listeners.open) {
              fn({});
            }
            socket.onopen?.({});
          }
        });

        return socket;
      };

      const { adapter: providerA } = createScriptedProvider((req) => {
        const last = req.messages[req.messages.length - 1];
        const promptText =
          last?.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('') ?? '';
        return textChunks(`HostNode-A executed: ${promptText}`);
      });
      const { adapter: providerB } = createScriptedProvider(() =>
        textChunks('Secondary-B local response')
      );

      const receivedRemoteEventsOnB: Array<{ sourceDeviceId: string; envelope: EventEnvelope }> =
        [];

      const daemonA = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDirA,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          provider: providerA,
          cloudServerUrl: 'https://cloud.example.test',
          cloudFetchImpl: mockCloudFetch,
          cloudWebSocketFactory: mockWebSocketFactory,
          acpBridgeFactory: (cfg) => ({
            engineType: cfg.engineType,
            async isAvailable() {
              return true;
            },
            async *dispatchPrompt() {
              // Unused in relay test
            }
          })
        }
      );
      daemonsToShutdown.push(daemonA);

      const daemonB = await startLocalDaemonFromEnv(
        {
          FUGUE_DATA_DIR: dataDirB,
          FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
        },
        {
          emitBeaconToStdout: false,
          sseHeartbeatMs: 0,
          autoResumeOnStartup: false,
          provider: providerB,
          cloudServerUrl: 'https://cloud.example.test',
          cloudFetchImpl: mockCloudFetch,
          cloudWebSocketFactory: mockWebSocketFactory,
          onRemoteRelayEvent: (sourceDeviceId, envelope) => {
            receivedRemoteEventsOnB.push({ sourceDeviceId, envelope });
          }
        }
      );
      daemonsToShutdown.push(daemonB);

      const makeRpcCaller =
        (d: RunningLocalDaemon) =>
        async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
          const res = await fetch(`${d.started.baseUrl}/rpc`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${d.started.token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) })
          });
          const frame = (await res.json()) as JsonRpcResponse<T>;
          if ('error' in frame) {
            throw new Error(`RPC ${method} failed: ${frame.error.message}`);
          }
          return frame.result;
        };

      const rpcA = makeRpcCaller(daemonA);
      const rpcB = makeRpcCaller(daemonB);

      // 1. Device A signs in via email code; auth tokens are AES-256-GCM encrypted in LocalProviderVault
      const codeRes = await rpcA<CloudRequestEmailCodeRpcResult>('cloud.requestEmailCode', {
        email: 'architect@example.test',
        serverUrl: 'https://cloud.example.test'
      });
      expect(codeRes.ok).toBe(true);
      expect(codeRes.devCodeHint).toBe('424242');

      const verifyRes = await rpcA<CloudVerifyEmailRpcResult>('cloud.verifyEmail', {
        email: 'architect@example.test',
        code: '424242',
        serverUrl: 'https://cloud.example.test'
      });
      expect(verifyRes.status.loggedIn).toBe(true);
      expect(verifyRes.status.user?.email).toBe('architect@example.test');
      const deviceAId = verifyRes.status.deviceId;

      const vaultFileBytesA = await readFile(join(dataDirA, 'provider-credentials.json'), 'utf8');
      expect(JSON.parse(vaultFileBytesA)).toMatchObject({ version: 2 });
      expect(vaultFileBytesA).not.toContain('cloud-access-token-');
      expect(daemonA.providerVault.getCloudSession()?.user.userId).toBe('usr_v070_architect');

      // 2. Populate all 4 sync domains on Device A and push E2EE envelopes
      await daemonA.providerVault.setCredential({
        provider: 'openai-compat',
        providerId: 'openai',
        apiKey: 'test-provider-credential-alpha'
      });
      await rpcA('model.updateConfig', {
        modelId: 'gpt-5.4',
        displayName: 'GPT-5.4 Flagship',
        provider: 'openai-compat',
        providerId: 'openai',
        dialect: 'openai-standard',
        enabled: true,
        maxContextWindow: 272_000,
        effectiveContextLimit: 180_000,
        maxOutputTokens: 16_384,
        trustDomain: 'public_cloud'
      });
      await rpcA<SkillsUpsertRpcResult>('skills.upsert', {
        name: 'Release Audit Checklist',
        description: 'v0.7.0 E2EE verification skill',
        scope: 'global',
        enabled: true,
        content: 'Always verify PBKDF2-SHA256 210k + AES-256-GCM auth tags.'
      });
      await rpcA<MemoryUpdateRpcResult>('memory.update', {
        scope: 'global',
        content: 'Prefer zero-box flat Monochrome Studio UI.'
      });
      await rpcA('preferences.update', {
        customInstructions: 'Keep engineering answers concise and evidence-backed.',
        swarmMaxWorkers: 6
      });

      const standaloneAgent = await rpcA<AgentInstanceSummary>('chat.createStandalone', {
        displayName: 'Synced Standalone Thread',
        modelId: 'gpt-5.4'
      });
      const standaloneRun = await rpcA<SessionSendRpcResult>('session.send', {
        projectId: standaloneAgent.projectId,
        agentId: standaloneAgent.agentId,
        prompt: 'Draft the v0.7.0 mobile sync checklist'
      });
      await daemonA.sessionHost.waitForRun(standaloneRun.runId);

      const unlockA = await rpcA<CloudUnlockSyncRpcResult>('cloud.unlockSync', {
        passphrase: 'correct-horse-sync-pass'
      });
      expect(unlockA.status.e2eeUnlocked).toBe(true);
      expect(unlockA.syncedDomains).toEqual([
        'providers_and_models',
        'skills_and_memory',
        'preferences',
        'standalone_sessions'
      ]);

      // Verify Zero-Knowledge server opacity: server holds only AES-256-GCM ciphertext
      expect(cloudSyncEnvelopes.size).toBe(4);
      const serializedServerStore = JSON.stringify(Array.from(cloudSyncEnvelopes.entries()));
      expect(serializedServerStore).not.toContain('test-provider-credential-alpha');
      expect(serializedServerStore).not.toContain('Release Audit Checklist');
      expect(serializedServerStore).not.toContain('Monochrome Studio');
      expect(serializedServerStore).not.toContain('mobile sync checklist');

      // 3. Device B signs in, rejects wrong passphrase, then unlocks & pulls all 4 domains
      const oauthB = await rpcB<CloudCompleteOAuthRpcResult>('cloud.completeOAuth', {
        provider: 'github',
        code: 'oauth_test_code_1',
        serverUrl: 'https://cloud.example.test'
      });
      expect(oauthB.status.loggedIn).toBe(true);

      await expect(
        rpcB<CloudUnlockSyncRpcResult>('cloud.unlockSync', {
          passphrase: 'wrong-passphrase-attempt'
        })
      ).rejects.toThrow(/E2EE_PASSPHRASE_MISMATCH/);
      const statusBAfterFail = await rpcB<CloudGetStatusRpcResult>('cloud.getStatus');
      expect(statusBAfterFail.status.e2eeUnlocked).toBe(false);

      const unlockB = await rpcB<CloudUnlockSyncRpcResult>('cloud.unlockSync', {
        passphrase: 'correct-horse-sync-pass'
      });
      expect(unlockB.status.e2eeUnlocked).toBe(true);
      expect(unlockB.status.keyFingerprint).toBe(unlockA.status.keyFingerprint);

      // Verify all 4 domains materialized cleanly on Device B
      expect(
        daemonB.providerVault.resolveRawCredential('openai-compat', 'openai')?.apiKey
      ).toBe('test-provider-credential-alpha');

      const skillsOnB = await rpcB<SkillsListRpcResult>('skills.list', { scope: 'global' });
      expect(skillsOnB.skills.some((s) => s.name === 'Release Audit Checklist')).toBe(true);
      expect(skillsOnB.globalMemory).toContain('Monochrome Studio');

      expect(daemonB.runtimeSettings.getGeneralPreferences().customInstructions).toBe(
        'Keep engineering answers concise and evidence-backed.'
      );
      expect(daemonB.runtimeSettings.getGeneralPreferences().swarmMaxWorkers).toBe(6);

      const syncedMessagesOnB = daemonB.orchestrator.store.listAgentMessages(
        standaloneAgent.agentId
      );
      expect(syncedMessagesOnB.length).toBeGreaterThanOrEqual(2);
      const syncedTranscriptOnB = syncedMessagesOnB
        .flatMap((m) => m.blocks.map((b) => (b.type === 'text' ? b.text : '')))
        .join('\n');
      expect(syncedTranscriptOnB).toContain('Draft the v0.7.0 mobile sync checklist');
      expect(syncedTranscriptOnB).toContain('HostNode-A executed:');

      // 4. Enable Host-Node relay on Device A & drive Device A remotely from Device B over E2EE WebSocket relay
      await rpcA<AcpConfigureAgentRpcResult>('acp.configureAgent', {
        id: 'claude-code',
        enabled: true
      });
      const relayA = await rpcA<CloudSetHostRelayRpcResult>('cloud.setHostRelay', {
        enabled: true,
        deviceName: 'Studio Mac Mini'
      });
      expect(relayA.status.hostRelayEnabled).toBe(true);
      expect(relayA.status.relayConnected).toBe(true);

      const statusBWithPresence = await rpcB<CloudGetStatusRpcResult>('cloud.getStatus');
      const seenHostOnB = statusBWithPresence.status.devices.find((d) => d.deviceId === deviceAId);
      expect(seenHostOnB?.name).toBe('Studio Mac Mini');
      expect(seenHostOnB?.isHostNode).toBe(true);
      expect(seenHostOnB?.engines.some((e) => e.engineType === 'acp:claude-code')).toBe(true);

      // Blocked cloud.* loop guard over remote relay
      await expect(
        rpcB<CloudProxyRemoteRpcResult>('cloud.proxyRemoteRpc', {
          targetDeviceId: deviceAId,
          method: 'cloud.logout'
        })
      ).rejects.toThrow(/restricted from remote relay execution/);

      // Remote project agent execution + live encrypted EventEnvelope streaming
      const hostProject = await daemonA.orchestrator.registerProject('HostOnlyRepo', wsRootA);
      const hostAgent = await rpcA<AgentInstanceSummary>('agent.create', {
        projectId: hostProject.projectId,
        displayName: 'Desktop-Host-Agent',
        engineType: 'native',
        modelId: 'gpt-5.4'
      });

      rawRelayFramesOnWire.length = 0;
      const remoteSendRes = await rpcB<CloudProxyRemoteRpcResult>('cloud.proxyRemoteRpc', {
        targetDeviceId: deviceAId,
        method: 'session.send',
        params: {
          projectId: hostProject.projectId,
          agentId: hostAgent.agentId,
          prompt: 'Execute remote integration check from secondary laptop'
        }
      });
      const remoteRun = remoteSendRes.result as SessionSendRpcResult;
      expect(remoteRun.accepted).toBe(true);
      await daemonA.sessionHost.waitForRun(remoteRun.runId);

      const waitUntil = async (predicate: () => boolean, timeoutMs = 4_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate()) {
          if (Date.now() > deadline) {
            throw new Error('Timed out waiting for live E2EE relay events on Device B.');
          }
          await new Promise((r) => setTimeout(r, 15));
        }
      };

      await waitUntil(() =>
        receivedRemoteEventsOnB.some(
          (item) =>
            item.sourceDeviceId === deviceAId &&
            item.envelope.agentId === hostAgent.agentId &&
            item.envelope.payload.type === 'run.finished'
        )
      );

      const deltaEventsOnB = receivedRemoteEventsOnB
        .filter((item) => item.envelope.agentId === hostAgent.agentId)
        .map((item) =>
          item.envelope.payload.type === 'message.delta' ? item.envelope.payload.delta : ''
        )
        .join('');
      expect(deltaEventsOnB).toContain(
        'HostNode-A executed: Execute remote integration check from secondary laptop'
      );

      // Relay wire frames carry only E2EE ciphertext — zero plaintext prompt or assistant output!
      const allWireText = rawRelayFramesOnWire.join('\n');
      expect(allWireText).not.toContain('Execute remote integration check from secondary laptop');
    },
    30_000
  );
});
