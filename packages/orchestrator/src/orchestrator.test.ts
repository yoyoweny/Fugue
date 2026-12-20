import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentInstanceSummary,
  CanonicalMessage,
  DaemonHandshakeBeacon,
  EventEnvelope,
  InferenceRequest,
  JsonRpcResponse,
  KbGetEmbeddingConfigRpcResult,
  KbIngestFileRpcResult,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeCollection,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  SandboxedTool,
  SessionRewindToMessageRpcResult,
  ToolExecutionContext
} from '@fugue/protocol';
import { persistContentAddressedArtifact } from '@fugue/core';
import {
  AUTO_RESUME_PROMPT_PREFIX,
  AdaptiveResourceGovernor,
  AgentSessionHost,
  CrossProjectIsolationError,
  GitWorktreeManager,
  INTERRUPTED_TOOL_RESULT_CONTENT,
  LocalDaemonGateway,
  LocalProviderVault,
  LocalWorkspaceOrchestrator,
  MAX_AUTO_RESUME_AGE_MS,
  OrchestratorStore,
  StallWatchdog,
  WorktreeScopeError,
  assertWithinWorkspaceSandbox,
  buildWorktreeBranchName,
  computeHardwareResourceProfile,
  createCollaborationTools,
  DEFAULT_PEER_REPLY_TIMEOUT_MS,
  GENERAL_WORKSPACE_PROJECT_ID,
  reconcileReasoningEffortForModel,
  startLocalDaemonFromEnv,
  type AgentWakeupEvent
} from './index.js';
import { createRecallSessionHistoryTool } from './session-host.js';

const execFileAsync = promisify(execFile);

const tempDirsToCleanup: string[] = [];
const orchestratorsToClose: LocalWorkspaceOrchestrator[] = [];
const gatewaysToStop: LocalDaemonGateway[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirsToCleanup.push(dir);
  return dir;
}

function makeToolCtx(projectId: string, agentId: string, workspaceRoot: string): ToolExecutionContext {
  return {
    projectId,
    agentId,
    runId: 'test_run_001',
    workspaceRoot,
    artifactDir: join(workspaceRoot, '.trace', 'artifacts'),
    snapshotDir: join(workspaceRoot, '.trace', 'snapshots')
  };
}

async function runGitCmd(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C'
    }
  });
  return stdout.trim();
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
  while (gatewaysToStop.length > 0) {
    const gw = gatewaysToStop.pop();
    if (gw) {
      await gw.stop();
    }
  }
  while (orchestratorsToClose.length > 0) {
    const orch = orchestratorsToClose.pop();
    if (orch) {
      orch.close();
    }
  }
  while (tempDirsToCleanup.length > 0) {
    const dir = tempDirsToCleanup.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@fugue/orchestrator Layer 2 engine', () => {
  it('initializes all 8 SQLite WAL tables and enforces hard cross-project isolation', async () => {
    const root = await makeTempDir('ca-orch-iso-');
    const dbPath = join(root, 'state', 'orchestrator.sqlite');
    const dirA = join(root, 'project-a');
    const dirB = join(root, 'project-b');
    const symlinkA = join(root, 'project-a-link');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });
    await symlink(dirA, symlinkA);

    const store = new OrchestratorStore(dbPath);
    const wakeups: AgentWakeupEvent[] = [];
    const orch = new LocalWorkspaceOrchestrator({
      store,
      onWakeup: (ev) => {
        wakeups.push(ev);
      }
    });
    orchestratorsToClose.push(orch);

    // Verify SQLite WAL mode and all 14 architectural tables exist
    expect(store.getJournalMode().toLowerCase()).toBe('wal');
    expect(store.listTableNames()).toEqual([
      'agent_board_cursors',
      'agent_plans',
      'agents',
      'blackboard_tasks',
      'board_messages',
      'collab_group_members',
      'collab_groups',
      'event_log',
      'message_checkpoints',
      'projects',
      'session_engine_handles',
      'session_messages',
      'swarm_sessions',
      'swarm_workers'
    ]);

    // Symlink canonicalization via fs.realpath maps alias back to the exact same project
    const projA = await orch.registerProject('Project Alpha', dirA);
    const projAViaLink = await orch.registerProject('Project Alpha', symlinkA);
    const projB = await orch.registerProject('Project Beta', dirB);

    expect(projAViaLink.projectId).toBe(projA.projectId);
    expect(projA.workspaceRoot).toBe(await realpath(dirA));
    expect(projB.projectId).not.toBe(projA.projectId);

    const agentA = await orch.createAgent({
      projectId: projA.projectId,
      displayName: 'Alpha-Lead',
      modelId: 'claude-sonnet-4'
    });
    const agentB = await orch.createAgent({
      projectId: projB.projectId,
      displayName: 'Beta-Dev',
      modelId: 'claude-sonnet-4'
    });

    // Project A cannot enroll Project B's agent into a CollabGroup
    await expect(
      orch.formOrUpdateCollabGroup({
        projectId: projA.projectId,
        name: 'Illegal Cross-Project Team',
        sharedGoal: 'Should fail hard isolation',
        leadAgentId: agentA.agentId,
        members: [
          { agentId: agentA.agentId, memberAlias: 'lead', roleDirective: 'Lead project A' },
          { agentId: agentB.agentId, memberAlias: 'intruder', roleDirective: 'From project B' }
        ]
      })
    ).rejects.toThrow(CrossProjectIsolationError);

    // Create valid group in Project A
    const groupA = await orch.formOrUpdateCollabGroup({
      projectId: projA.projectId,
      name: 'Alpha Core Team',
      sharedGoal: 'Ship Alpha safely',
      leadAgentId: agentA.agentId,
      members: [{ agentId: agentA.agentId, memberAlias: 'lead', roleDirective: 'Lead project A' }]
    });

    // Project A cannot mention or wake Project B's agent
    await expect(
      orch.postBoardMessage({
        groupId: groupA.groupId,
        authorAgentId: agentA.agentId,
        mentions: [agentB.agentId],
        content: 'Trying to wake Project B agent'
      })
    ).rejects.toThrow(CrossProjectIsolationError);

    // Project B's agent cannot post into Project A's board
    await expect(
      orch.postBoardMessage({
        groupId: groupA.groupId,
        authorAgentId: agentB.agentId,
        content: 'Cross-project board injection'
      })
    ).rejects.toThrow(CrossProjectIsolationError);

    // Project A cannot assign Project B's agent to a task
    await expect(
      orch.createTask({
        groupId: groupA.groupId,
        title: 'Leaked Task',
        briefContext: 'Should reject cross-project assignee',
        acceptanceCriteria: 'Never created',
        assigneeAgentId: agentB.agentId
      })
    ).rejects.toThrow(CrossProjectIsolationError);

    expect(wakeups.filter((w) => w.targetAgentId === agentB.agentId)).toHaveLength(0);

    // Verify independent per-project monotonic event seqs
    const evA1 = orch.recordEvent({
      projectId: projA.projectId,
      agentId: agentA.agentId,
      runId: 'run_a',
      payload: { type: 'run.started', modelId: agentA.modelId, workspaceRoot: projA.workspaceRoot }
    });
    const evB1 = orch.recordEvent({
      projectId: projB.projectId,
      agentId: agentB.agentId,
      runId: 'run_b',
      payload: { type: 'run.started', modelId: agentB.modelId, workspaceRoot: projB.workspaceRoot }
    });
    expect(evA1.seq).toBe(1);
    expect(evB1.seq).toBe(1);
    expect(orch.listEventsSince(projA.projectId, 0).every((e) => e.projectId === projA.projectId)).toBe(true);
    expect(orch.listEventsSince(projB.projectId, 0).every((e) => e.projectId === projB.projectId)).toBe(true);
  });

  it('supports 10 agents where 8 form a dynamic team (1 lead + 1 design + 2 FE + 4 BE) and 2 stay completely isolated solo chat agents', async () => {
    const workspaceDir = await makeTempDir('ca-orch-10agents-');
    const wakeups: AgentWakeupEvent[] = [];
    const orch = new LocalWorkspaceOrchestrator({
      onWakeup: (ev) => {
        wakeups.push(ev);
      }
    });
    orchestratorsToClose.push(orch);

    const project = await orch.registerProject('E-Commerce Revamp', workspaceDir);

    // Create 10 independent solo agents inside the same project
    const agents: AgentInstanceSummary[] = [];
    for (let i = 1; i <= 10; i += 1) {
      agents.push(
        await orch.createAgent({
          agentId: `agent_${i}`,
          projectId: project.projectId,
          displayName: `Agent-${i}`,
          modelId: 'gemini-2.5-pro'
        })
      );
    }

    // Before grouping: every single agent is independent and has zero board/roster snapshot
    for (const agent of agents) {
      expect(await orch.buildGroupSnapshotForAgent(agent.agentId)).toBeUndefined();
    }

    // Use the actual SandboxedTool primitives bound to Agent-3 (chosen as Lead by the user)
    const leadTools = createCollaborationTools(orch, {
      projectId: project.projectId,
      agentId: 'agent_3'
    });
    expect(leadTools.map((t) => t.definition.name)).toEqual([
      'workspace_list_agents',
      'collab_form_or_update_group',
      'collab_assign_task',
      'collab_post_board'
    ]);

    const leadCtx = makeToolCtx(project.projectId, 'agent_3', project.workspaceRoot);

    const listTool = leadTools.find((t) => t.definition.name === 'workspace_list_agents')!;
    const listRes = await listTool.execute({}, leadCtx);
    expect(listRes.ok).toBe(true);
    const parsedList = JSON.parse(listRes.output) as { count: number };
    expect(parsedList.count).toBe(10);

    // Lead forms an 8-member CollabGroup (Agent-1..8), leaving Agent-9 & Agent-10 untouched
    const formGroupTool = leadTools.find((t) => t.definition.name === 'collab_form_or_update_group')!;
    const formRes = await formGroupTool.execute(
      {
        name: '电商改版 8 人项目组',
        sharedGoal: '重构结账与订单核心链路，设计、前端与后端高效并行交付',
        leadAgentId: 'agent_3',
        members: [
          {
            agentId: 'agent_3',
            memberAlias: 'lead',
            roleDirective: '担任项目负责人，负责需求对齐、架构拆解与验收，不亲自写业务代码'
          },
          {
            agentId: 'agent_4',
            memberAlias: 'designer',
            roleDirective: '负责 UI 视觉与交互设计规范产出',
            focusScope: 'docs/design/'
          },
          {
            agentId: 'agent_1',
            memberAlias: 'fe-1',
            roleDirective: '前端工程师 1 号，负责结账页与购物车视图',
            focusScope: 'apps/web/checkout/'
          },
          {
            agentId: 'agent_2',
            memberAlias: 'fe-2',
            roleDirective: '前端工程师 2 号，负责订单列表与售后视图',
            focusScope: 'apps/web/orders/'
          },
          {
            agentId: 'agent_5',
            memberAlias: 'be-auth',
            roleDirective: '后端工程师 1 号，负责身份鉴权服务',
            focusScope: 'services/auth/'
          },
          {
            agentId: 'agent_6',
            memberAlias: 'be-order',
            roleDirective: '后端工程师 2 号，负责订单核心服务',
            focusScope: 'services/order/'
          },
          {
            agentId: 'agent_7',
            memberAlias: 'be-pay',
            roleDirective: '后端工程师 3 号，负责支付网关与回调',
            focusScope: 'services/payment/'
          },
          {
            agentId: 'agent_8',
            memberAlias: 'be-inventory',
            roleDirective: '后端工程师 4 号，负责库存扣减与锁库服务',
            focusScope: 'services/inventory/'
          }
        ]
      },
      leadCtx
    );
    expect(formRes.ok).toBe(true);
    const { group } = JSON.parse(formRes.output) as { group: { groupId: string } };

    // Assert all 8 grouped agents get tailored Tier-0 snapshots with free-form roleDirective
    for (let i = 1; i <= 8; i += 1) {
      const snapshot = await orch.buildGroupSnapshotForAgent(`agent_${i}`);
      expect(snapshot).toBeDefined();
      expect(snapshot).toContain('电商改版 8 人项目组');
      expect(snapshot).toContain('Group Roster (8 members)');
    }
    const leadSnapshot = await orch.buildGroupSnapshotForAgent('agent_3');
    expect(leadSnapshot).toContain('不亲自写业务代码');

    // Assert the 2 solo chat agents (Agent-9 & Agent-10) remain 100% noise-free (undefined)
    expect(await orch.buildGroupSnapshotForAgent('agent_9')).toBeUndefined();
    expect(await orch.buildGroupSnapshotForAgent('agent_10')).toBeUndefined();

    // Also verify collab_assign_task tool works end-to-end for task creation and completion
    const assignTaskTool = leadTools.find((t) => t.definition.name === 'collab_assign_task')!;
    const createTaskToolRes = await assignTaskTool.execute(
      {
        groupId: group.groupId,
        title: '输出结账页设计规范',
        briefContext: '完成结账流交互稿与组件 Token 定义',
        contractRefs: ['docs/design/checkout-spec.md'],
        acceptanceCriteria: '设计稿评审通过',
        assigneeAgentId: '@designer'
      },
      leadCtx
    );
    expect(createTaskToolRes.ok).toBe(true);
    const createdByTool = JSON.parse(createTaskToolRes.output) as {
      task: { taskId: string; status: string; assigneeAgentId: string };
    };
    expect(createdByTool.task.status).toBe('ready');
    expect(createdByTool.task.assigneeAgentId).toBe('agent_4');

    const updateTaskToolRes = await assignTaskTool.execute(
      {
        groupId: group.groupId,
        taskId: createdByTool.task.taskId,
        status: 'completed',
        deliverableSummary: '结账流设计规范已归档'
      },
      leadCtx
    );
    expect(updateTaskToolRes.ok).toBe(true);

    // Even when board messages, tasks, and stray @agent_9 mentions happen in the 8-member group,
    // the 2 solo chat agents NEVER receive any wakeup and their snapshot remains undefined!
    wakeups.length = 0;
    const postBoardTool = leadTools.find((t) => t.definition.name === 'collab_post_board')!;
    const postRes = await postBoardTool.execute(
      {
        groupId: group.groupId,
        mentions: ['designer', 'agent_9', 'agent_10'],
        content: '请 @designer 先输出结账流设计规范（顺便提一句 @agent_9 不在组里不该被吵醒）'
      },
      leadCtx
    );
    expect(postRes.ok).toBe(true);

    // Only designer (agent_4) should be woken up!
    expect(wakeups.map((w) => w.targetAgentId)).toEqual(['agent_4']);
    expect(wakeups.some((w) => w.targetAgentId === 'agent_9' || w.targetAgentId === 'agent_10')).toBe(
      false
    );
    expect(await orch.buildGroupSnapshotForAgent('agent_9')).toBeUndefined();
    expect(await orch.buildGroupSnapshotForAgent('agent_10')).toBeUndefined();
  });

  it('auto-unlocks downstream Task DAG dependencies, wakes only @mentioned members, and tracks incremental board cursors', async () => {
    const workspaceDir = await makeTempDir('ca-orch-dag-');
    const wakeups: AgentWakeupEvent[] = [];
    const orch = new LocalWorkspaceOrchestrator({
      onWakeup: (ev) => {
        wakeups.push(ev);
      }
    });
    orchestratorsToClose.push(orch);

    const project = await orch.registerProject('DAG Demo', workspaceDir);
    const lead = await orch.createAgent({ projectId: project.projectId, displayName: 'Lead', modelId: 'gpt-5' });
    const designer = await orch.createAgent({ projectId: project.projectId, displayName: 'Designer', modelId: 'gpt-5' });
    const beAuth = await orch.createAgent({ projectId: project.projectId, displayName: 'BE-Auth', modelId: 'gpt-5' });
    const beOrder = await orch.createAgent({ projectId: project.projectId, displayName: 'BE-Order', modelId: 'gpt-5' });
    const fe1 = await orch.createAgent({ projectId: project.projectId, displayName: 'FE-1', modelId: 'gpt-5' });
    const fe2 = await orch.createAgent({ projectId: project.projectId, displayName: 'FE-2', modelId: 'gpt-5' });

    const group = await orch.formOrUpdateCollabGroup({
      projectId: project.projectId,
      name: 'Checkout Squad',
      sharedGoal: 'Deliver checkout pipeline',
      leadAgentId: lead.agentId,
      members: [
        { agentId: lead.agentId, memberAlias: 'lead', roleDirective: 'Coordinate delivery' },
        { agentId: designer.agentId, memberAlias: 'designer', roleDirective: 'UI spec' },
        { agentId: beAuth.agentId, memberAlias: 'be-auth', roleDirective: 'Auth endpoints' },
        { agentId: beOrder.agentId, memberAlias: 'be-order', roleDirective: 'Order endpoints' },
        { agentId: fe1.agentId, memberAlias: 'fe-1', roleDirective: 'Checkout UI' },
        { agentId: fe2.agentId, memberAlias: 'fe-2', roleDirective: 'Order history UI' }
      ]
    });

    // Diamond DAG: T1 -> (T2, T3) -> T4
    const t1 = await orch.createTask({
      groupId: group.groupId,
      title: 'T1: Checkout Design & API Contract',
      briefContext: 'Define OpenAPI schema and Figma tokens',
      contractRefs: ['docs/contracts/checkout-v1.yaml'],
      acceptanceCriteria: 'Contract committed and reviewed',
      assigneeAgentId: designer.agentId
    });
    const t2 = await orch.createTask({
      groupId: group.groupId,
      title: 'T2: Auth Token Verification Endpoint',
      briefContext: 'Implement JWT validation for checkout',
      acceptanceCriteria: 'Unit tests pass',
      assigneeAgentId: beAuth.agentId,
      dependsOn: [t1.taskId]
    });
    const t3 = await orch.createTask({
      groupId: group.groupId,
      title: 'T3: Order Creation Endpoint',
      briefContext: 'Implement idempotent order creation',
      acceptanceCriteria: 'Integration tests pass',
      assigneeAgentId: beOrder.agentId,
      dependsOn: [t1.taskId]
    });
    const t4 = await orch.createTask({
      groupId: group.groupId,
      title: 'T4: Checkout Frontend Integration',
      briefContext: 'Wire checkout form to Auth + Order APIs',
      acceptanceCriteria: 'E2E checkout flow passes',
      assigneeAgentId: fe1.agentId,
      dependsOn: [t2.taskId, t3.taskId]
    });

    expect(t1.status).toBe('ready');
    expect(t2.status).toBe('pending');
    expect(t3.status).toBe('pending');
    expect(t4.status).toBe('pending');
    // Only T1's assignee (designer) was woken initially
    expect(wakeups.map((w) => [w.reason, w.targetAgentId])).toEqual([
      ['task_assigned', designer.agentId]
    ]);

    wakeups.length = 0;

    // Completing T1 unlocks T2 and T3 simultaneously, leaving T4 pending
    const res1 = await orch.updateTaskStatus({
      taskId: t1.taskId,
      status: 'completed',
      actorAgentId: designer.agentId,
      deliverableSummary: 'Published checkout-v1.yaml'
    });
    expect(res1.unlockedTasks.map((t) => t.taskId).sort()).toEqual([t2.taskId, t3.taskId].sort());
    expect(wakeups.map((w) => [w.reason, w.targetAgentId]).sort()).toEqual(
      [
        ['task_unlocked', beAuth.agentId],
        ['task_unlocked', beOrder.agentId]
      ].sort()
    );
    expect(orch.store.getTask(t4.taskId)?.status).toBe('pending');

    wakeups.length = 0;

    // Completing T2 alone must NOT unlock T4 yet (T3 still incomplete)
    const res2 = await orch.updateTaskStatus({
      taskId: t2.taskId,
      status: 'completed',
      actorAgentId: beAuth.agentId
    });
    expect(res2.unlockedTasks).toHaveLength(0);
    expect(wakeups).toHaveLength(0);
    expect(orch.store.getTask(t4.taskId)?.status).toBe('pending');

    // Completing T3 completes all prerequisites of T4 -> unlocks T4 and wakes fe-1
    const res3 = await orch.updateTaskStatus({
      taskId: t3.taskId,
      status: 'completed',
      actorAgentId: beOrder.agentId
    });
    expect(res3.unlockedTasks.map((t) => t.taskId)).toEqual([t4.taskId]);
    expect(orch.store.getTask(t4.taskId)?.status).toBe('ready');
    expect(wakeups.map((w) => [w.reason, w.targetAgentId])).toEqual([
      ['task_unlocked', fe1.agentId]
    ]);

    // Targeted @mention wakeups & incremental board cursor tracking
    wakeups.length = 0;
    const post1 = await orch.postBoardMessage({
      groupId: group.groupId,
      authorAgentId: beOrder.agentId,
      content: 'Order API live at /v1/orders — @fe-1 ready for integration!'
    });
    // Self-mention / unmentioned peers (fe-2, lead, designer, be-auth) get ZERO wakeups
    expect(post1.resolvedMentionAgentIds).toEqual([fe1.agentId]);
    expect(wakeups.map((w) => [w.reason, w.targetAgentId])).toEqual([
      ['board_mention', fe1.agentId]
    ]);
    expect(wakeups.some((w) => w.targetAgentId === fe2.agentId)).toBe(false);

    const post2 = await orch.postBoardMessage({
      groupId: group.groupId,
      authorAgentId: lead.agentId,
      mentions: ['fe-1', 'be-order'],
      content: 'Please verify idempotency key header before merging.'
    });

    // Incremental read for fe-1 consumes [post1, post2] and advances cursor
    const firstBatch = await orch.readUnreadBoardMessages(group.groupId, fe1.agentId);
    expect(firstBatch.map((m) => m.msgSeq)).toEqual([post1.message.msgSeq, post2.message.msgSeq]);

    // Immediate re-read yields empty list
    expect(await orch.readUnreadBoardMessages(group.groupId, fe1.agentId)).toEqual([]);

    // Posting a 3rd message yields ONLY the new message on next cursor read
    const post3 = await orch.postBoardMessage({
      groupId: group.groupId,
      authorAgentId: designer.agentId,
      content: '@fe-1 Updated spacing tokens.'
    });
    const secondBatch = await orch.readUnreadBoardMessages(group.groupId, fe1.agentId);
    expect(secondBatch.map((m) => m.msgSeq)).toEqual([post3.message.msgSeq]);
  });

  it('detects stalled active groups via zero-token StallWatchdog and wakes only leadAgentId', async () => {
    const workspaceDir = await makeTempDir('ca-orch-watchdog-');
    const wakeups: AgentWakeupEvent[] = [];
    const orch = new LocalWorkspaceOrchestrator({
      onWakeup: (ev) => {
        wakeups.push(ev);
      }
    });
    orchestratorsToClose.push(orch);

    const project = await orch.registerProject('Watchdog Project', workspaceDir);
    const lead = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Lead',
      modelId: 'deepseek-reasoner',
      lifecycleState: 'WAITING'
    });
    const dev = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Dev',
      modelId: 'deepseek-reasoner',
      lifecycleState: 'WORKING'
    });
    const solo = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Solo-Chat',
      modelId: 'deepseek-reasoner',
      lifecycleState: 'WAITING'
    });

    const group = await orch.formOrUpdateCollabGroup({
      projectId: project.projectId,
      name: 'Backend Squad',
      sharedGoal: 'Ship API v2',
      leadAgentId: lead.agentId,
      members: [
        { agentId: lead.agentId, memberAlias: 'lead', roleDirective: 'Coordinate work' },
        { agentId: dev.agentId, memberAlias: 'be-1', roleDirective: 'Write endpoints' }
      ]
    });

    const task = await orch.createTask({
      groupId: group.groupId,
      title: 'Implement rate limiter',
      briefContext: 'Add token bucket middleware',
      acceptanceCriteria: 'Tests pass',
      assigneeAgentId: dev.agentId
    });
    wakeups.length = 0;

    let externalApprovalPending = false;
    const watchdog = new StallWatchdog(orch, {
      hasPendingApprovals: () => externalApprovalPending
    });

    // 1. Member is WORKING -> NOT stalled
    expect(await watchdog.checkStalledGroups()).toHaveLength(0);

    // 2. Member is AWAITING_APPROVAL -> NOT stalled
    await orch.updateAgentLifecycleState(dev.agentId, 'AWAITING_APPROVAL');
    expect(await watchdog.checkStalledGroups()).toHaveLength(0);

    // 3. All members WAITING, but external approval queue pending -> NOT stalled
    await orch.updateAgentLifecycleState(dev.agentId, 'WAITING');
    externalApprovalPending = true;
    expect(await watchdog.checkStalledGroups()).toHaveLength(0);

    // 4. All members WAITING, zero approvals pending, task still incomplete -> STALLED!
    externalApprovalPending = false;
    const pulses = await watchdog.checkStalledGroups();
    expect(pulses).toHaveLength(1);
    expect(pulses[0]?.groupId).toBe(group.groupId);
    expect(pulses[0]?.leadAgentId).toBe(lead.agentId);
    expect(pulses[0]?.incompleteTasks.map((t) => t.taskId)).toEqual([task.taskId]);
    expect(pulses[0]?.boardMessage.content).toContain(task.taskId);

    // Exclusively lead received the stall_watchdog wakeup; dev and solo got nothing
    expect(wakeups.map((w) => [w.reason, w.targetAgentId])).toEqual([
      ['stall_watchdog', lead.agentId]
    ]);
    expect(wakeups.some((w) => w.targetAgentId === dev.agentId || w.targetAgentId === solo.agentId)).toBe(
      false
    );

    // 5. Once all tasks complete, group is no longer stalled
    await orch.updateTaskStatus({ taskId: task.taskId, status: 'completed' });
    expect(await watchdog.checkStalledGroups()).toHaveLength(0);
  });

  it('manages isolated Git worktrees, runs in-memory merge-tree conflict preflight, and cleans up safely', async () => {
    const tempBase = await makeTempDir('ca-orch-git-');
    const repoDir = join(tempBase, 'repo');
    const worktreesDir = join(tempBase, 'worktrees');
    await mkdir(repoDir, { recursive: true });

    // Initialize a real temporary Git repository with local author config (CI/VPS safe)
    await runGitCmd(repoDir, ['init']);
    await runGitCmd(repoDir, ['config', 'user.name', 'Fugue Test']);
    await runGitCmd(repoDir, ['config', 'user.email', 'test@fugue.local']);
    await writeFile(join(repoDir, 'README.md'), '# Fugue Repo\n', 'utf8');
    await writeFile(join(repoDir, 'shared.ts'), 'export const VERSION = "1.0.0";\n', 'utf8');
    await runGitCmd(repoDir, ['add', '.']);
    await runGitCmd(repoDir, ['commit', '-m', 'initial commit']);

    // Verify sandbox helper blocks .git/hooks, .git/config, and parent traversal
    await expect(assertWithinWorkspaceSandbox(repoDir, '.git/hooks/pre-commit')).rejects.toThrow(
      WorktreeScopeError
    );
    await expect(assertWithinWorkspaceSandbox(repoDir, '.git/config')).rejects.toThrow(
      WorktreeScopeError
    );
    await expect(assertWithinWorkspaceSandbox(repoDir, '../escape.txt')).rejects.toThrow(
      WorktreeScopeError
    );

    const manager = new GitWorktreeManager({ worktreeBaseDir: worktreesDir });
    expect(buildWorktreeBranchName('proj_alpha42', 'fe-1')).toBe('ca/alpha42/fe-1');

    const wtFe = await manager.createWorktree({
      projectId: 'proj_alpha42',
      workspaceRoot: repoDir,
      alias: 'fe-1'
    });
    const wtBe = await manager.createWorktree({
      projectId: 'proj_alpha42',
      workspaceRoot: repoDir,
      alias: 'be-1'
    });

    expect(wtFe.branchName).toBe('ca/alpha42/fe-1');
    expect(wtBe.branchName).toBe('ca/alpha42/be-1');

    const listed = await manager.listWorktrees(repoDir);
    expect(listed.length).toBe(3);

    // 1. Clean (non-overlapping) edits across the two branches -> zero conflicts
    await writeFile(join(wtFe.worktreePath, 'frontend.ts'), 'export const ui = true;\n', 'utf8');
    await runGitCmd(wtFe.worktreePath, ['add', 'frontend.ts']);
    await runGitCmd(wtFe.worktreePath, ['commit', '-m', 'add frontend module']);

    await writeFile(join(wtBe.worktreePath, 'backend.ts'), 'export const api = true;\n', 'utf8');
    await runGitCmd(wtBe.worktreePath, ['add', 'backend.ts']);
    await runGitCmd(wtBe.worktreePath, ['commit', '-m', 'add backend module']);

    const cleanPreview = await manager.previewMergeConflicts({
      workspaceRoot: repoDir,
      targetRef: wtFe.branchName,
      sourceRef: wtBe.branchName
    });
    expect(cleanPreview.hasConflicts).toBe(false);
    expect(cleanPreview.conflictingFiles).toEqual([]);

    // 2. Conflicting edits to the same line of shared.ts -> detected purely in memory
    await writeFile(join(wtFe.worktreePath, 'shared.ts'), 'export const VERSION = "2.0.0-fe";\n', 'utf8');
    await runGitCmd(wtFe.worktreePath, ['add', 'shared.ts']);
    await runGitCmd(wtFe.worktreePath, ['commit', '-m', 'fe bumps shared version']);

    await writeFile(join(wtBe.worktreePath, 'shared.ts'), 'export const VERSION = "2.0.0-be";\n', 'utf8');
    await runGitCmd(wtBe.worktreePath, ['add', 'shared.ts']);
    await runGitCmd(wtBe.worktreePath, ['commit', '-m', 'be bumps shared version']);

    const conflictPreview = await manager.previewMergeConflicts({
      workspaceRoot: repoDir,
      targetRef: wtFe.branchName,
      sourceRef: wtBe.branchName
    });
    expect(conflictPreview.hasConflicts).toBe(true);
    expect(conflictPreview.conflictingFiles).toContain('shared.ts');

    // Main working tree must remain completely clean after in-memory merge-tree
    expect(await runGitCmd(repoDir, ['status', '--porcelain'])).toBe('');

    // Scope safety: refusing to remove main repo root or an unregistered directory
    await expect(
      manager.removeWorktree({ workspaceRoot: repoDir, worktreePath: repoDir })
    ).rejects.toThrow(WorktreeScopeError);
    await expect(
      manager.removeWorktree({ workspaceRoot: repoDir, worktreePath: join(tempBase, 'unrelated') })
    ).rejects.toThrow(WorktreeScopeError);

    // Cleanly remove worktrees and delete ca/* branches
    await manager.removeWorktree({
      workspaceRoot: repoDir,
      worktreePath: wtFe.worktreePath,
      branchName: wtFe.branchName,
      force: true,
      deleteBranch: true
    });
    await manager.removeWorktree({
      workspaceRoot: repoDir,
      worktreePath: wtBe.worktreePath,
      branchName: wtBe.branchName,
      force: true,
      deleteBranch: true
    });

    const afterCleanup = await manager.listWorktrees(repoDir);
    expect(afterCleanup.length).toBe(1);
  });

  it('enforces anti-CSWSH 403 auth/Origin checks, serves JSON-RPC 2.0, and replays SSE events from lastSeenSeq', async () => {
    const tempBase = await makeTempDir('ca-orch-gw-');
    const dirA = join(tempBase, 'proj-a');
    const dirB = join(tempBase, 'proj-b');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });

    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);

    const capturedBeacons: string[] = [];
    const gateway = new LocalDaemonGateway(orch, {
      sseHeartbeatMs: 0,
      beaconWriter: (line) => {
        capturedBeacons.push(line);
      }
    });
    gatewaysToStop.push(gateway);

    const started = await gateway.start();
    expect(started.host).toBe('127.0.0.1');
    expect(started.port).toBeGreaterThan(0);
    expect(started.token.length).toBe(64);
    expect(started.beacon).toEqual({ port: started.port, status: 'ready' });
    expect(capturedBeacons).toHaveLength(1);
    expect(JSON.parse(capturedBeacons[0]!) as DaemonHandshakeBeacon).toEqual({
      port: started.port,
      status: 'ready'
    });

    const rpcBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'gateway.ping' });

    // 1. Missing Bearer token -> HTTP 403
    const noTokenRes = await fetch(`${started.baseUrl}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rpcBody
    });
    expect(noTokenRes.status).toBe(403);

    // 2. Wrong Bearer token -> HTTP 403
    const badTokenRes = await fetch(`${started.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid-token-value'
      },
      body: rpcBody
    });
    expect(badTokenRes.status).toBe(403);

    // 3. Valid Bearer token but unauthorized Origin (CSWSH defense) -> HTTP 403
    const evilOriginRpc = await fetch(`${started.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.token}`,
        Origin: 'https://evil-attacker.example'
      },
      body: rpcBody
    });
    expect(evilOriginRpc.status).toBe(403);

    const nullOriginRpc = await fetch(`${started.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.token}`,
        Origin: 'null'
      },
      body: rpcBody
    });
    expect(nullOriginRpc.status).toBe(403);

    // 4. Valid Bearer token + allowed Origin on JSON-RPC 2.0 -> HTTP 200
    const pingRes = await fetch(`${started.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.token}`,
        Origin: 'tauri://localhost'
      },
      body: rpcBody
    });
    expect(pingRes.status).toBe(200);
    const pingJson = (await pingRes.json()) as JsonRpcResponse<{ ok: boolean; status: string }>;
    expect('result' in pingJson && pingJson.result.ok).toBe(true);

    // Register two projects via RPC
    const regProject = async (id: number, name: string, workspaceRoot: string) => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'project.register',
          params: { name, workspaceRoot }
        })
      });
      const data = (await res.json()) as JsonRpcResponse<{ projectId: string }>;
      if (!('result' in data)) {
        throw new Error(`RPC failed: ${JSON.stringify(data)}`);
      }
      return data.result;
    };

    const projA = await regProject(2, 'Gateway Proj A', dirA);
    const projB = await regProject(3, 'Gateway Proj B', dirB);

    // Emit 4 ordered events in Project A and 1 event in Project B
    for (let turn = 1; turn <= 4; turn += 1) {
      orch.recordEvent({
        projectId: projA.projectId,
        agentId: 'agent_a',
        runId: 'run_a',
        payload: { type: 'message.delta', turn, channel: 'text', delta: `chunk-${turn}` }
      });
    }
    orch.recordEvent({
      projectId: projB.projectId,
      agentId: 'agent_b',
      runId: 'run_b',
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'other-project-secret' }
    });

    // Verify RPC session.subscribe lastSeenSeq=2 returns missing frames [3, 4] only
    const subRpcRes = await fetch(`${started.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.token}`,
        Origin: 'tauri://localhost'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'session.subscribe',
        params: { projectId: projA.projectId, lastSeenSeq: 2 }
      })
    });
    expect(subRpcRes.status).toBe(200);
    const subRpcJson = (await subRpcRes.json()) as JsonRpcResponse<{
      latestSeq: number;
      events: EventEnvelope[];
    }>;
    expect('result' in subRpcJson).toBe(true);
    if ('result' in subRpcJson) {
      expect(subRpcJson.result.latestSeq).toBe(4);
      expect(subRpcJson.result.events.map((e) => e.seq)).toEqual([3, 4]);
    }

    // SSE security check: evil Origin and missing token -> HTTP 403
    const evilSse = await fetch(
      `${started.baseUrl}/events?projectId=${projA.projectId}&lastSeenSeq=2`,
      {
        headers: {
          Authorization: `Bearer ${started.token}`,
          Origin: 'https://evil-attacker.example'
        }
      }
    );
    expect(evilSse.status).toBe(403);

    const noAuthSse = await fetch(
      `${started.baseUrl}/events?projectId=${projA.projectId}&lastSeenSeq=2`
    );
    expect(noAuthSse.status).toBe(403);

    // SSE reconnect catch-up (lastSeenSeq=2 -> replays seq 3 & 4, then streams live seq 5)
    const sseAbort = new AbortController();
    const sseRes = await fetch(
      `${started.baseUrl}/events?projectId=${projA.projectId}&lastSeenSeq=2`,
      {
        headers: {
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        signal: sseAbort.signal
      }
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let rawBuffer = '';
    const collected: ParsedSseEvent[] = [];

    const readUntilCount = async (targetCount: number): Promise<void> => {
      while (collected.length < targetCount) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        rawBuffer += decoder.decode(value, { stream: true });
        const parsed = parseSseFrames(rawBuffer);
        rawBuffer = parsed.rest;
        collected.push(...parsed.events);
      }
    };

    // Wait for backlog catch-up frames seq 3 and seq 4
    await readUntilCount(2);
    expect(collected.map((e) => e.id)).toEqual([3, 4]);

    // Emit a live event in Project B (must NOT leak to Project A stream) and Project A seq 5
    orch.recordEvent({
      projectId: projB.projectId,
      agentId: 'agent_b',
      runId: 'run_b',
      payload: { type: 'message.delta', turn: 2, channel: 'text', delta: 'isolated-project-b' }
    });
    orch.recordEvent({
      projectId: projA.projectId,
      agentId: 'agent_a',
      runId: 'run_a',
      payload: { type: 'message.delta', turn: 5, channel: 'text', delta: 'live-chunk-5' }
    });

    await readUntilCount(3);
    expect(collected.map((e) => e.id)).toEqual([3, 4, 5]);
    expect(collected.every((e) => e.data.projectId === projA.projectId)).toBe(true);

    await reader.cancel().catch(() => {});
    sseAbort.abort();
  });

  it('persists originProvider/originModelId, supports indexed session recall queries, bounds delta log hygiene, isolates per-model estimators, and recalls archived artifacts', async () => {
    const tempBase = await makeTempDir('ca-orch-recall-');
    const artifactDir = join(tempBase, '.trace', 'artifacts');

    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);

    const project = await orch.registerProject('Recall Project', tempBase);
    const agent = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Recall Agent',
      engineType: 'native',
      modelId: 'gemini-2.5-pro',
      isolationMode: 'shared_tree'
    });

    const archived = persistContentAddressedArtifact({
      artifactDir,
      content: 'RAW_ARTIFACT_CONTENT_XYZ_42\nline 2 of archived output'
    });

    orch.store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_r1',
      modelId: 'gemini-2.5-pro',
      messages: [
        {
          id: 'm_u1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'Let us design the Billing Invoice Ledger first.' }],
          createdAt: 100
        },
        {
          id: 'm_a1',
          role: 'assistant',
          turnIndex: 1,
          originProvider: 'gemini',
          originModelId: 'gemini-2.5-pro',
          blocks: [{ type: 'text', text: 'Billing Invoice Ledger uses immutable journal rows.' }],
          createdAt: 101
        },
        {
          id: 'm_u2',
          role: 'user',
          turnIndex: 2,
          blocks: [{ type: 'text', text: 'Now switch topic to WebSocket heartbeat tuning.' }],
          createdAt: 200
        },
        {
          id: 'm_a2',
          role: 'assistant',
          turnIndex: 2,
          originProvider: 'anthropic',
          originModelId: 'claude-sonnet-4-5',
          blocks: [{ type: 'text', text: 'WebSocket heartbeat set to 20s.' }],
          createdAt: 201
        }
      ]
    });

    // 1. originProvider + originModelId survive SQLite round-trip
    const reloaded = orch.store.listAgentMessages(agent.agentId);
    expect(reloaded[1]?.originProvider).toBe('gemini');
    expect(reloaded[1]?.originModelId).toBe('gemini-2.5-pro');
    expect(reloaded[3]?.originProvider).toBe('anthropic');
    expect(reloaded[3]?.originModelId).toBe('claude-sonnet-4-5');

    // 2. Indexed queryAgentMessages filters by keyword & turn range
    const billingHits = orch.store.queryAgentMessages(agent.agentId, { query: 'Invoice Ledger' });
    expect(billingHits.length).toBe(2);
    expect(billingHits.every((m) => m.turnIndex === 1)).toBe(true);

    const turn2Only = orch.store.queryAgentMessages(agent.agentId, { startTurn: 2, endTurn: 2 });
    expect(turn2Only.map((m) => m.id)).toEqual(['m_u2', 'm_a2']);

    // 3. recall_session_history tool retrieves both cross-topic turns and raw SHA-256 artifacts
    const recallTool = createRecallSessionHistoryTool({
      getMessages: () => reloaded,
      getArtifactDirs: () => [artifactDir]
    });
    const topicRes = await recallTool.execute(
      { query: 'Billing Invoice' },
      makeToolCtx(project.projectId, agent.agentId, tempBase)
    );
    expect(topicRes.ok).toBe(true);
    expect(topicRes.output).toContain('immutable journal rows');

    const artifactRes = await recallTool.execute(
      { artifactId: archived.artifactId },
      makeToolCtx(project.projectId, agent.agentId, tempBase)
    );
    expect(artifactRes.ok).toBe(true);
    expect(artifactRes.output).toContain('RAW_ARTIFACT_CONTENT_XYZ_42');

    // 4. Per-model DynamicTokenEstimator calibration is strictly isolated by model.id
    const host = new AgentSessionHost({ orchestrator: orch });
    const estGemini = host.getTokenEstimatorForModel('gemini-2.5-pro');
    const estClaude = host.getTokenEstimatorForModel('claude-sonnet-4-5');
    const initialClaudeAlpha = estClaude.alpha;
    estGemini.calibrate(1_000, 1_500);
    expect(estGemini.alpha).toBeGreaterThan(initialClaudeAlpha);
    expect(estClaude.alpha).toBe(initialClaudeAlpha);
    host.close();

    // 5. Incremental delta pruning bounds legacy event_log rows without touching canonical session_messages
    for (let i = 0; i < 2_100; i += 1) {
      orch.store.appendEvent({
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: 'run_r1',
        payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'x' }
      });
    }
    const pruned = orch.store.pruneOldDeltaEvents(project.projectId, 2_000);
    expect(pruned).toBeGreaterThan(0);
    expect(orch.store.listAgentMessages(agent.agentId)).toHaveLength(4);
  });

  it('computes adaptive hardware profiles and enforces abort-aware FIFO heavy-tool semaphore bounds', async () => {
    const gib = 1024 ** 3;
    const constrained = computeHardwareResourceProfile({
      cpuCores: 4,
      totalMemBytes: 8 * gib,
      freeMemBytes: 3 * gib,
      platform: 'darwin',
      arch: 'arm64'
    });
    expect(constrained).toMatchObject({
      tier: 'constrained',
      maxConcurrentRuns: 3,
      maxConcurrentHeavyTools: 1
    });

    const balanced = computeHardwareResourceProfile({
      cpuCores: 8,
      totalMemBytes: 16 * gib,
      freeMemBytes: 6 * gib,
      platform: 'darwin',
      arch: 'arm64'
    });
    expect(balanced).toMatchObject({
      tier: 'balanced',
      maxConcurrentRuns: 6,
      maxConcurrentHeavyTools: 2
    });

    const highCapacity = computeHardwareResourceProfile({
      cpuCores: 12,
      totalMemBytes: 32 * gib,
      freeMemBytes: 14 * gib,
      platform: 'darwin',
      arch: 'arm64'
    });
    expect(highCapacity).toMatchObject({
      tier: 'high_capacity',
      maxConcurrentRuns: 10,
      maxConcurrentHeavyTools: 3
    });

    // Free memory pressure (< 1.5 GiB) clamps heavy tools to 1 even on 32 GiB hosts
    const memoryPressured = computeHardwareResourceProfile({
      cpuCores: 12,
      totalMemBytes: 32 * gib,
      freeMemBytes: 1 * gib,
      platform: 'linux',
      arch: 'x64'
    });
    expect(memoryPressured.maxConcurrentHeavyTools).toBe(1);

    // FIFO queue ordering + aborting a queued waiter cleanly without slot leaks
    const gov = new AdaptiveResourceGovernor({ maxConcurrentHeavyTools: 1 });
    const lease1 = await gov.acquireHeavySlot();
    expect(gov.getStatus().activeHeavyTools).toBe(1);

    const abortedCtrl = new AbortController();
    const order: string[] = [];
    const waiterAborted = gov.acquireHeavySlot(abortedCtrl.signal).catch((err: Error) => {
      order.push(`aborted:${err.message}`);
      return undefined;
    });
    const waiter2 = gov.acquireHeavySlot().then((lease) => {
      order.push('waiter2');
      return lease;
    });
    expect(gov.getStatus().queuedHeavyTools).toBe(2);

    abortedCtrl.abort();
    await waiterAborted;
    expect(gov.getStatus().queuedHeavyTools).toBe(1);

    lease1.release();
    const lease2 = await waiter2;
    expect(order).toEqual(['aborted:Heavy tool slot acquisition aborted.', 'waiter2']);
    expect(gov.getStatus().activeHeavyTools).toBe(1);
    lease2.release();
    expect(gov.getStatus().activeHeavyTools).toBe(0);
    expect(gov.getStatus().queuedHeavyTools).toBe(0);
  });

  it('preserves tool chains, originProvider/originModelId, estimator isolation, and safe reasoning effort across DeepSeek -> Gemini -> Anthropic -> Restart -> DeepSeek switches', async () => {
    const tempBase = await makeTempDir('ca-cross-model-switch-');
    const dbPath = join(tempBase, 'orchestrator.sqlite');

    const deepseekReasoner: ModelProfile = {
      id: 'deepseek-reasoner',
      displayName: 'DeepSeek Reasoner',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 8_192,
      capabilities: {
        tools: true,
        thinking: true,
        vision: false,
        promptCaching: true,
        thinkingSupport: 'always_on'
      },
      trustDomain: 'public_cloud'
    };
    const gemini4: ModelProfile = {
      id: 'gemini-4-hydrogen',
      displayName: 'Gemini 4',
      provider: 'gemini',
      dialect: 'gemini-native',
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 65_536,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      trustDomain: 'public_cloud'
    };
    const claudeOpus: ModelProfile = {
      id: 'claude-opus-4-6',
      displayName: 'Claude Opus 4.6',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 200_000,
      effectiveContextLimit: 180_000,
      maxOutputTokens: 16_384,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
      },
      trustDomain: 'public_cloud'
    };
    const plainMini: ModelProfile = {
      id: 'gpt-4o-mini',
      displayName: 'GPT-4o mini',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 8_192,
      capabilities: {
        tools: true,
        thinking: false,
        vision: false,
        promptCaching: true,
        thinkingSupport: 'none'
      },
      trustDomain: 'public_cloud'
    };

    // Direct unit checks on reconcileReasoningEffortForModel
    expect(reconcileReasoningEffortForModel('xhigh', claudeOpus)).toBe('xhigh');
    expect(reconcileReasoningEffortForModel('xhigh', gemini4)).toBe('high');
    expect(reconcileReasoningEffortForModel('xhigh', plainMini)).toBeUndefined();
    expect(reconcileReasoningEffortForModel('xhigh', deepseekReasoner)).toBeUndefined();
    expect(reconcileReasoningEffortForModel('default', plainMini)).toBe('default');

    const modelRegistry = new Map<string, ModelProfile>([
      [deepseekReasoner.id, deepseekReasoner],
      [gemini4.id, gemini4],
      [claudeOpus.id, claudeOpus],
      [plainMini.id, plainMini]
    ]);

    const echoTool: SandboxedTool = {
      definition: {
        name: 'inspect_note',
        description: 'Returns a deterministic note.',
        inputSchema: { type: 'object', properties: { topic: { type: 'string' } } },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute(args) {
        return { ok: true, output: `note:${String(args.topic ?? 'none')}` };
      }
    };

    const capturedRequests: InferenceRequest[] = [];
    const buildProviderResolver =
      () =>
      (_agent: AgentInstanceSummary, model: ModelProfile): ModelProviderAdapter => ({
        family: model.provider,
        async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
          capturedRequests.push(req);
          const hasToolResultForCurrentTurn =
            req.messages.at(-1)?.role === 'tool';

          if (model.id === 'deepseek-reasoner' && !hasToolResultForCurrentTurn && capturedRequests.length === 1) {
            yield { type: 'thinking_delta', delta: 'DeepSeek reasoning step' };
            yield { type: 'tool_call_start', index: 0, callId: 'call_ds_1', toolName: 'inspect_note' };
            yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{"topic":"alpha"}' };
            yield { type: 'usage', usage: { inputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50 } };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          if (model.id === 'deepseek-reasoner' && hasToolResultForCurrentTurn) {
            yield { type: 'text_delta', delta: 'DeepSeek inspected alpha.' };
            yield { type: 'done', stopReason: 'end_turn' };
            return;
          }
          if (model.id === 'gemini-4-hydrogen' && !hasToolResultForCurrentTurn) {
            yield {
              type: 'thinking_delta',
              delta: 'Gemini thought step',
              providerOpaqueMeta: { thoughtSignature: 'gem_sig_v4_1' }
            };
            yield { type: 'tool_call_start', index: 0, callId: 'call_gem_1', toolName: 'inspect_note' };
            yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{"topic":"beta"}' };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          if (model.id === 'gemini-4-hydrogen' && hasToolResultForCurrentTurn) {
            yield { type: 'text_delta', delta: 'Gemini inspected beta.' };
            yield { type: 'done', stopReason: 'end_turn' };
            return;
          }
          if (model.id === 'claude-opus-4-6') {
            yield {
              type: 'thinking_delta',
              delta: 'Claude reasoning step',
              providerOpaqueMeta: { signature: 'ant_sig_1' }
            };
            yield { type: 'text_delta', delta: 'Claude synthesized alpha+beta.' };
            yield { type: 'done', stopReason: 'end_turn' };
            return;
          }
          if (model.id === 'gpt-4o-mini') {
            yield { type: 'text_delta', delta: 'Mini quick reply.' };
            yield { type: 'done', stopReason: 'end_turn' };
            return;
          }
          yield { type: 'text_delta', delta: 'DeepSeek resumed cleanly after restart.' };
          yield { type: 'done', stopReason: 'end_turn' };
        }
      });

    // Session 1 (before daemon restart)
    const orch1 = new LocalWorkspaceOrchestrator({ dbPath });
    const host1 = new AgentSessionHost({
      orchestrator: orch1,
      modelRegistry,
      provider: buildProviderResolver(),
      baseTools: () => [echoTool]
    });
    const project = await orch1.registerProject('CrossModel', tempBase);
    const agent = await orch1.createAgent({
      projectId: project.projectId,
      displayName: 'Switcher',
      modelId: deepseekReasoner.id,
      reasoningEffort: 'xhigh'
    });
    // Also set an explicit override on agentModelOverrides to prove agent.updateConfig is never shadowed
    host1.setAgentModelProfile(agent.agentId, deepseekReasoner);

    // Hop 1: DeepSeek Reasoner (always_on -> stale xhigh stripped to undefined, tool chain completes)
    await host1.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Step 1 inspect alpha'
    });
    expect(capturedRequests[0]?.model.id).toBe('deepseek-reasoner');
    expect(capturedRequests[0]?.reasoningEffort).toBeUndefined();

    // Hop 2: Switch to Gemini 4 (supports low/medium/high -> xhigh clamped to high!)
    orch1.updateAgentConfig({ agentId: agent.agentId, modelId: gemini4.id });
    await host1.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Step 2 inspect beta'
    });
    const geminiReq = capturedRequests.find((r) => r.model.id === 'gemini-4-hydrogen');
    expect(geminiReq?.reasoningEffort).toBe('high');
    expect(
      geminiReq?.messages.some(
        (m) => m.role === 'assistant' && m.originProvider === 'openai-compat' && m.originModelId === 'deepseek-reasoner'
      )
    ).toBe(true);

    // Hop 3: Switch to Claude Opus 4.6 (supports xhigh -> keeps xhigh!)
    orch1.updateAgentConfig({ agentId: agent.agentId, modelId: claudeOpus.id });
    await host1.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Step 3 synthesize'
    });
    const claudeReq = capturedRequests.find((r) => r.model.id === 'claude-opus-4-6');
    expect(claudeReq?.reasoningEffort).toBe('xhigh');
    expect(
      claudeReq?.messages.some(
        (m) => m.role === 'assistant' && m.originProvider === 'gemini' && m.originModelId === 'gemini-4-hydrogen'
      )
    ).toBe(true);

    // Hop 4: Switch to non-reasoning gpt-4o-mini (thinkingSupport: 'none' -> stale xhigh dropped!)
    orch1.updateAgentConfig({ agentId: agent.agentId, modelId: plainMini.id });
    await host1.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Step 4 quick check'
    });
    const miniReq = capturedRequests.find((r) => r.model.id === 'gpt-4o-mini');
    expect(miniReq?.reasoningEffort).toBeUndefined();

    // Shutdown Session 1 completely (simulate full daemon restart)
    host1.close();
    orch1.close();

    // Session 2 (after daemon restart from SQLite!) -> switch back to DeepSeek Reasoner
    const orch2 = new LocalWorkspaceOrchestrator({ dbPath });
    orchestratorsToClose.push(orch2);
    const host2 = new AgentSessionHost({
      orchestrator: orch2,
      modelRegistry,
      provider: buildProviderResolver(),
      baseTools: () => [echoTool]
    });

    orch2.updateAgentConfig({ agentId: agent.agentId, modelId: deepseekReasoner.id });
    const reqCountBeforeRestartTurn = capturedRequests.length;
    await host2.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Step 5 resume on DeepSeek after restart'
    });
    const postRestartReq = capturedRequests[reqCountBeforeRestartTurn];
    expect(postRestartReq?.model.id).toBe('deepseek-reasoner');
    expect(postRestartReq?.reasoningEffort).toBeUndefined();

    const assistantOrigins = (postRestartReq?.messages ?? [])
      .filter((m) => m.role === 'assistant')
      .map((m) => `${m.originProvider}:${m.originModelId}`);
    expect(assistantOrigins).toContain('openai-compat:deepseek-reasoner');
    expect(assistantOrigins).toContain('gemini:gemini-4-hydrogen');
    expect(assistantOrigins).toContain('anthropic:claude-opus-4-6');
    expect(assistantOrigins).toContain('openai-compat:gpt-4o-mini');

    // Verify opaque metadata survived SQLite restart intact on canonical blocks
    const geminiThinkingBlock = (postRestartReq?.messages ?? [])
      .flatMap((m) => m.blocks)
      .find((b) => b.type === 'thinking' && b.originProvider === 'gemini');
    expect(geminiThinkingBlock?.type === 'thinking' ? geminiThinkingBlock.providerOpaqueMeta : undefined).toEqual({
      thoughtSignature: 'gem_sig_v4_1'
    });
    const claudeThinkingBlock = (postRestartReq?.messages ?? [])
      .flatMap((m) => m.blocks)
      .find((b) => b.type === 'thinking' && b.originProvider === 'anthropic');
    expect(claudeThinkingBlock?.type === 'thinking' ? claudeThinkingBlock.providerOpaqueMeta : undefined).toEqual({
      signature: 'ant_sig_1'
    });

    host2.close();
  });

  it('supports GET /events?scope=all&clientId=<id> cross-project streaming, immediate prior-socket eviction, : ping heartbeat, ephemeral message.delta, and legacy startup pruning', async () => {
    const tempBase = await makeTempDir('ca-v032-sse-');
    const dirA = join(tempBase, 'projA');
    const dirB = join(tempBase, 'projB');
    const dbPath = join(tempBase, 'orchestrator.sqlite');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });

    const orch = new LocalWorkspaceOrchestrator({ dbPath });
    const projA = await orch.registerProject('Global A', dirA);
    const projB = await orch.registerProject('Global B', dirB);

    const gateway = new LocalDaemonGateway(orch, {
      sseHeartbeatMs: 60
    });
    const started = await gateway.start();
    gatewaysToStop.push(gateway);

    // 1. Open global SSE stream #1 with clientId=c1
    const abort1 = new AbortController();
    const res1 = await fetch(`${started.baseUrl}/events?scope=all&clientId=c1`, {
      headers: {
        Authorization: `Bearer ${started.token}`,
        Origin: 'tauri://localhost'
      },
      signal: abort1.signal
    });
    expect(res1.status).toBe(200);
    expect(gateway.activeSseClientCount).toBe(1);
    const reader1 = res1.body!.getReader();
    const decoder = new TextDecoder();

    // Confirm initial subscription comment & `: ping` heartbeat arrive on stream #1
    let sawPing = false;
    let buf1 = '';
    const collected1: ParsedSseEvent[] = [];
    const deadline1 = Date.now() + 2_000;
    while (!sawPing && Date.now() < deadline1) {
      const { value, done } = await reader1.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      buf1 += chunk;
      if (buf1.includes(': ping\n\n')) {
        sawPing = true;
      }
      const parsed = parseSseFrames(buf1);
      buf1 = parsed.rest;
      collected1.push(...parsed.events);
    }
    expect(sawPing).toBe(true);

    // Emit live events across BOTH Project A and Project B (including ephemeral message.delta)
    orch.recordEvent({
      projectId: projA.projectId,
      agentId: 'agent_a',
      runId: 'run_a',
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'hello-a' }
    });
    orch.recordEvent({
      projectId: projB.projectId,
      agentId: 'agent_b',
      runId: 'run_b',
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'hello-b' }
    });

    while (collected1.length < 2) {
      const { value, done } = await reader1.read();
      if (done) break;
      buf1 += decoder.decode(value, { stream: true });
      const parsed = parseSseFrames(buf1);
      buf1 = parsed.rest;
      collected1.push(...parsed.events);
    }
    expect(collected1.map((e) => e.data.projectId)).toEqual([projA.projectId, projB.projectId]);
    expect(collected1.map((e) => e.id)).toEqual([1, 1]);

    // Ephemeral message.delta MUST NOT write rows into SQLite event_log
    expect(orch.store.listAgentEvents(projA.projectId, 'agent_a')).toHaveLength(0);
    expect(orch.store.listAgentEvents(projB.projectId, 'agent_b')).toHaveLength(0);

    // 2. Open global SSE stream #2 with the SAME clientId=c1 -> must evict & destroy stream #1 immediately!
    const abort2 = new AbortController();
    const res2 = await fetch(`${started.baseUrl}/events?scope=all&clientId=c1`, {
      headers: {
        Authorization: `Bearer ${started.token}`,
        Origin: 'tauri://localhost'
      },
      signal: abort2.signal
    });
    expect(res2.status).toBe(200);
    expect(gateway.activeSseClientCount).toBe(1);

    // Reading from evicted stream #1 must terminate cleanly (done or socket error) rather than hanging!
    let stream1Ended = false;
    try {
      while (true) {
        const { done } = await reader1.read();
        if (done) {
          stream1Ended = true;
          break;
        }
      }
    } catch {
      stream1Ended = true;
    }
    expect(stream1Ended).toBe(true);

    const reader2 = res2.body!.getReader();
    await reader2.cancel().catch(() => {});
    abort2.abort();
    abort1.abort();

    // 3. Startup legacy message.delta pruning (> 1,000 rows) preserves durable events & monotonic last_event_seq
    orch.recordEvent({
      projectId: projA.projectId,
      agentId: 'agent_a',
      runId: 'run_durable',
      payload: { type: 'run.started', modelId: 'deepseek-reasoner', workspaceRoot: dirA }
    });
    for (let i = 0; i < 1_050; i += 1) {
      orch.store.appendEvent({
        projectId: projA.projectId,
        agentId: 'agent_a',
        runId: 'run_legacy',
        payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 't' }
      });
    }
    const seqBeforeRestart = orch.getLatestEventSeq(projA.projectId);
    expect(seqBeforeRestart).toBeGreaterThanOrEqual(1_052);
    await gateway.stop();
    orch.close();

    const reopenedStore = new OrchestratorStore({ dbPath });
    const reopenedOrch = new LocalWorkspaceOrchestrator({ store: reopenedStore });
    orchestratorsToClose.push(reopenedOrch);

    // All legacy message.delta rows purged on startup; durable run.started kept; last_event_seq preserved!
    const remaining = reopenedStore.listAgentEvents(projA.projectId, 'agent_a');
    expect(remaining.some((e) => e.payload.type === 'message.delta')).toBe(false);
    expect(remaining.some((e) => e.payload.type === 'run.started')).toBe(true);
    expect(reopenedOrch.getLatestEventSeq(projA.projectId)).toBe(seqBeforeRestart);
    reopenedStore.close();
  });

  it('supports mid-run live user steering via sendPrompt both mid-tool-loop and on final-turn follow-up without 409', async () => {
    const tempBase = await makeTempDir('ca-v032-steer-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    orchestratorsToClose.push(orch);

    const model: ModelProfile = {
      id: 'claude-sonnet-4-5',
      displayName: 'Claude Sonnet 4.5',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 200_000,
      effectiveContextLimit: 180_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true },
      trustDomain: 'public_cloud'
    };

    let releaseSlowTool!: () => void;
    const slowToolGate = new Promise<void>((resolve) => {
      releaseSlowTool = resolve;
    });
    let toolStartedResolve!: () => void;
    const toolStarted = new Promise<void>((resolve) => {
      toolStartedResolve = resolve;
    });

    const slowTool: SandboxedTool = {
      definition: {
        name: 'slow_inspect',
        description: 'Waits for test gate before completing.',
        inputSchema: { type: 'object' },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute() {
        toolStartedResolve();
        await slowToolGate;
        return { ok: true, output: 'slow-inspect-done' };
      }
    };

    let releaseFinalTurn!: () => void;
    const finalTurnGate = new Promise<void>((resolve) => {
      releaseFinalTurn = resolve;
    });
    let finalTurnStartedResolve!: () => void;
    const finalTurnStarted = new Promise<void>((resolve) => {
      finalTurnStartedResolve = resolve;
    });

    const observedPromptsPerCall: string[][] = [];
    let callIdx = 0;

    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        callIdx += 1;
        observedPromptsPerCall.push(
          req.messages
            .filter((m) => m.role === 'user')
            .map((m) =>
              m.blocks
                .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
                .map((b) => b.text)
                .join('\n')
            )
        );
        if (callIdx === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'c_slow', toolName: 'slow_inspect' };
          yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        if (callIdx === 2) {
          finalTurnStartedResolve();
          await finalTurnGate;
          yield { type: 'text_delta', delta: 'Applied mid-tool steering!' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        yield { type: 'text_delta', delta: 'Handled follow-up steering!' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [model.id]: model },
      provider,
      baseTools: () => [slowTool],
      autoStartOnWakeup: false
    });

    const project = await orch.registerProject('Steer Project', tempBase);
    const agent = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Steerable',
      modelId: model.id
    });

    const userEvents: Array<{ messageId: string; text: string }> = [];
    const unsub = orch.onEvent((env) => {
      if (env.payload.type === 'message.user') {
        userEvents.push({ messageId: env.payload.messageId, text: env.payload.text });
      }
    });

    const firstSend = await host.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Start long analysis'
    });
    expect(firstSend.accepted).toBe(true);
    expect(firstSend.queued).toBeUndefined();

    // Case A: Steer DURING active tool execution (before Turn 2 begins)
    await toolStarted;
    const midSteer = await host.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Focus only on auth module',
      clientMessageId: 'steer_mid_1'
    });
    expect(midSteer).toEqual({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: firstSend.runId,
      accepted: true,
      queued: true
    });
    expect(userEvents.some((e) => e.messageId === 'steer_mid_1')).toBe(true);

    releaseSlowTool();
    await finalTurnStarted;

    // Turn 2 must have received the live mid-tool steering prompt!
    expect(observedPromptsPerCall[1]).toContain('Focus only on auth module');

    // Case B: Steer DURING the final turn -> automatically launches follow-up turn even with autoStartOnWakeup: false!
    const followupSteer = await host.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Now add unit tests too',
      clientMessageId: 'steer_post_2'
    });
    expect(followupSteer.accepted).toBe(true);
    expect(followupSteer.queued).toBe(true);

    releaseFinalTurn();
    await host.waitForAgentIdle(agent.agentId);

    // Wait briefly if follow-up turn launched asynchronously right on run 1 completion
    const deadline = Date.now() + 2_000;
    while (callIdx < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await host.waitForAgentIdle(agent.agentId);

    expect(callIdx).toBe(3);
    expect(observedPromptsPerCall[2]).toContain('Now add unit tests too');

    unsub();
    host.close();
  });

  it('persists session_messages incrementally in O(1) per turn and tracks monotonic event seq without MAX(seq) scans', async () => {
    const tempBase = await makeTempDir('ca-v033-store-perf-');
    const workspaceRoot = join(tempBase, 'workspace');
    const dbPath = join(tempBase, 'orchestrator.sqlite');
    await mkdir(workspaceRoot, { recursive: true });

    const orch1 = new LocalWorkspaceOrchestrator({ dbPath });
    const project = await orch1.registerProject('Store Perf Project', workspaceRoot);
    const agent = await orch1.createAgent({
      projectId: project.projectId,
      displayName: 'Perf Agent',
      modelId: 'gpt-4o-mini'
    });

    const makeMsg = (index: number, text: string): CanonicalMessage => ({
      id: `msg_${index}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      turnIndex: Math.floor(index / 2) + 1,
      createdAt: 1_700_000_000_000 + index * 100,
      blocks: [{ type: 'text', text }]
    });

    // 1. Seed 20 messages -> 20 initial upserts
    const messages: CanonicalMessage[] = [];
    for (let i = 0; i < 20; i += 1) {
      messages.push(makeMsg(i, `Message payload #${i}`));
    }
    orch1.store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_seed',
      modelId: 'gpt-4o-mini'
    });
    expect(orch1.store.getLastSessionWriteCount()).toBe(20);

    // 2. Append 1 new message -> strictly O(1) single row write (NOT 21 deletes + 21 inserts!)
    messages.push(makeMsg(20, 'Turn 11 appended message'));
    orch1.store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_append',
      modelId: 'gpt-4o-mini'
    });
    expect(orch1.store.getLastSessionWriteCount()).toBe(1);

    // 3. Re-persisting identical list -> 0 SQLite writes
    orch1.store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_noop',
      modelId: 'gpt-4o-mini'
    });
    expect(orch1.store.getLastSessionWriteCount()).toBe(0);

    // 4. Updating a single historical message (e.g. archived tool output) -> 1 row write
    messages[3] = makeMsg(3, '[Archived content pointer #3]');
    orch1.store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_archive',
      modelId: 'gpt-4o-mini'
    });
    expect(orch1.store.getLastSessionWriteCount()).toBe(1);

    // 5. Trimming 2 trailing messages (rollback) -> 2 tail row deletes, 0 rewrites of 0..18
    const trimmed = messages.slice(0, 19);
    orch1.store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages: trimmed,
      runId: 'run_trim',
      modelId: 'gpt-4o-mini'
    });
    expect(orch1.store.getLastSessionWriteCount()).toBe(2);

    // 6. Monotonic event sequence tracking via projects.last_event_seq + in-memory cache
    const ev1 = orch1.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_ev',
      payload: { type: 'run.started', modelId: 'gpt-4o-mini', workspaceRoot }
    });
    const ev2 = orch1.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_ev',
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
      }
    });
    expect(ev1.seq).toBe(1);
    expect(ev2.seq).toBe(2);
    expect(orch1.store.getLatestEventSeq(project.projectId)).toBe(2);

    orch1.close();

    // Reopen from SQLite and confirm canonical messages + event seq survived cleanly
    const orch2 = new LocalWorkspaceOrchestrator({ dbPath });
    orchestratorsToClose.push(orch2);
    const reloaded = orch2.store.listAgentMessages(agent.agentId);
    expect(reloaded).toHaveLength(19);
    expect(reloaded[3]?.blocks[0]).toEqual({
      type: 'text',
      text: '[Archived content pointer #3]'
    });
    expect(orch2.store.getLatestEventSeq(project.projectId)).toBe(2);
    const ev3 = orch2.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_ev_2',
      payload: { type: 'run.started', modelId: 'gpt-4o-mini', workspaceRoot }
    });
    expect(ev3.seq).toBe(3);
  });

  it('protects dirty or unmerged git worktrees when switching agent.updateConfig back to shared_tree unless forceWorktreeRemoval is true', async () => {
    const tempBase = await makeTempDir('ca-v033-wt-safety-');
    const repoDir = join(tempBase, 'repo');
    const worktreesDir = join(tempBase, 'worktrees');
    await mkdir(repoDir, { recursive: true });

    await runGitCmd(repoDir, ['init']);
    await runGitCmd(repoDir, ['config', 'user.name', 'Fugue Test']);
    await runGitCmd(repoDir, ['config', 'user.email', 'test@fugue.local']);
    await writeFile(join(repoDir, 'README.md'), '# Safety Test Repo\n', 'utf8');
    await runGitCmd(repoDir, ['add', '.']);
    await runGitCmd(repoDir, ['commit', '-m', 'initial commit']);

    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    orchestratorsToClose.push(orch);
    const worktreeManager = new GitWorktreeManager({ worktreeBaseDir: worktreesDir });
    const gateway = new LocalDaemonGateway(orch, {
      worktreeManager,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    gatewaysToStop.push(gateway);

    const project = await orch.registerProject('Worktree Safety Project', repoDir);
    const agent = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Safe Coder',
      modelId: 'gpt-4o-mini'
    });

    const callRpc = async <T>(
      method: string,
      params: Record<string, unknown>
    ): Promise<JsonRpcResponse<T>> => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${started.token}`,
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
      return (await res.json()) as JsonRpcResponse<T>;
    };

    // 1. Provision isolated worktree via agent.updateConfig
    const toWtRes = await callRpc<AgentInstanceSummary>('agent.updateConfig', {
      agentId: agent.agentId,
      isolationMode: 'git_worktree'
    });
    expect('error' in toWtRes).toBe(false);
    if ('error' in toWtRes) {
      throw new Error(`Unexpected RPC error: ${toWtRes.error.message}`);
    }
    const wtPath = toWtRes.result.worktreePath;
    const wtBranch = toWtRes.result.worktreeBranch;
    expect(wtPath).toBeTruthy();
    expect(wtBranch).toMatch(/^ca\//);

    // 2. Dirty working tree (uncommitted untracked file) -> MUST refuse switch to shared_tree
    await writeFile(join(wtPath!, 'uncommitted-wip.ts'), 'export const wip = 1;\n', 'utf8');
    const dirtySafety = await worktreeManager.inspectWorktreeSafety({
      workspaceRoot: repoDir,
      worktreePath: wtPath!,
      ...(wtBranch ? { branchName: wtBranch } : {})
    });
    expect(dirtySafety.hasUncommittedChanges).toBe(true);
    expect(dirtySafety.dirtyFiles).toContain('uncommitted-wip.ts');
    expect(dirtySafety.unmergedCommitCount).toBe(0);

    const blockedDirtyRes = await callRpc<AgentInstanceSummary>('agent.updateConfig', {
      agentId: agent.agentId,
      isolationMode: 'shared_tree'
    });
    expect('error' in blockedDirtyRes).toBe(true);
    if ('error' in blockedDirtyRes) {
      expect(blockedDirtyRes.error.message).toMatch(/uncommitted file/i);
      expect(blockedDirtyRes.error.message).toContain('uncommitted-wip.ts');
    }
    expect(orch.store.getAgent(agent.agentId)?.isolationMode).toBe('git_worktree');

    // 3. Clean working tree with 1 unmerged commit -> MUST ALSO refuse switch to shared_tree
    await runGitCmd(wtPath!, ['add', 'uncommitted-wip.ts']);
    await runGitCmd(wtPath!, ['commit', '-m', 'unmerged feature commit']);
    const unmergedSafety = await worktreeManager.inspectWorktreeSafety({
      workspaceRoot: repoDir,
      worktreePath: wtPath!,
      ...(wtBranch ? { branchName: wtBranch } : {})
    });
    expect(unmergedSafety.hasUncommittedChanges).toBe(false);
    expect(unmergedSafety.unmergedCommitCount).toBe(1);

    const blockedUnmergedRes = await callRpc<AgentInstanceSummary>('agent.updateConfig', {
      agentId: agent.agentId,
      isolationMode: 'shared_tree'
    });
    expect('error' in blockedUnmergedRes).toBe(true);
    if ('error' in blockedUnmergedRes) {
      expect(blockedUnmergedRes.error.message).toMatch(/1 unmerged commit/i);
    }
    expect(orch.store.getAgent(agent.agentId)?.isolationMode).toBe('git_worktree');

    // 4. Explicit forceWorktreeRemoval: true -> removes dirty/unmerged worktree and switches cleanly
    const forcedRes = await callRpc<AgentInstanceSummary>('agent.updateConfig', {
      agentId: agent.agentId,
      isolationMode: 'shared_tree',
      forceWorktreeRemoval: true
    });
    expect('error' in forcedRes).toBe(false);
    if (!('error' in forcedRes)) {
      expect(forcedRes.result.isolationMode).toBe('shared_tree');
      expect(forcedRes.result.worktreePath).toBeUndefined();
      expect(forcedRes.result.worktreeBranch).toBeUndefined();
    }

    // 5. Clean worktree (no dirty files, 0 unmerged commits) -> switches back WITHOUT force
    const toWtCleanRes = await callRpc<AgentInstanceSummary>('agent.updateConfig', {
      agentId: agent.agentId,
      isolationMode: 'git_worktree'
    });
    expect('error' in toWtCleanRes).toBe(false);
    if (!('error' in toWtCleanRes)) {
      expect(toWtCleanRes.result.worktreePath).toBeTruthy();
    }

    const cleanBackRes = await callRpc<AgentInstanceSummary>('agent.updateConfig', {
      agentId: agent.agentId,
      isolationMode: 'shared_tree'
    });
    expect('error' in cleanBackRes).toBe(false);
    if (!('error' in cleanBackRes)) {
      expect(cleanBackRes.result.isolationMode).toBe('shared_tree');
      expect(cleanBackRes.result.worktreePath).toBeUndefined();
    }
  });

  it('encrypts provider-credentials.json with AES-256-GCM when FUGUE_VAULT_KEY is present and migrates v1 plaintext seamlessly', async () => {
    const dataDir = await makeTempDir('ca-v040-vault-gcm-');
    const vaultPath = join(dataDir, 'provider-credentials.json');
    const masterKeyHex = randomBytes(32).toString('hex');

    // 1. Legacy v1 plaintext vault (no FUGUE_VAULT_KEY)
    const legacyVault = new LocalProviderVault({ dataDir, env: {} });
    expect(legacyVault.isEncrypted()).toBe(false);
    await legacyVault.setCredential({
      provider: 'openai-compat',
      providerId: 'openai',
      apiKey: 'fixture-openai-legacy-v1-9999'
    });
    await legacyVault.setCredential({
      provider: 'gemini',
      providerId: 'gemini',
      apiKey: 'fixture-gemini-legacy-v1-8888'
    });

    const plainDisk = await readFile(vaultPath, 'utf8');
    expect(plainDisk).toContain('fixture-openai-legacy-v1-9999');
    expect(plainDisk).toContain('fixture-gemini-legacy-v1-8888');

    // 2. Reopen WITH AES-256-GCM master key -> loads all v1 creds intact AND immediately migrates file on disk to v2!
    const encryptedVault = new LocalProviderVault({
      dataDir,
      env: { FUGUE_VAULT_KEY: masterKeyHex }
    });
    expect(encryptedVault.isEncrypted()).toBe(true);
    expect(encryptedVault.resolveRawCredential('openai-compat', 'openai')?.apiKey).toBe(
      'fixture-openai-legacy-v1-9999'
    );
    expect(encryptedVault.resolveRawCredential('gemini', 'gemini')?.apiKey).toBe(
      'fixture-gemini-legacy-v1-8888'
    );

    const migratedDiskRaw = await readFile(vaultPath, 'utf8');
    expect(migratedDiskRaw).not.toContain('fixture-openai-legacy-v1-9999');
    expect(migratedDiskRaw).not.toContain('fixture-gemini-legacy-v1-8888');
    const envelope = JSON.parse(migratedDiskRaw) as Record<string, unknown>;
    expect(envelope.version).toBe(2);
    expect(envelope.algorithm).toBe('aes-256-gcm');
    expect(typeof envelope.iv).toBe('string');
    expect(typeof envelope.tag).toBe('string');
    expect(typeof envelope.ciphertext).toBe('string');

    // 3. Subsequent writes stay AES-256-GCM encrypted and decrypt cleanly across restarts
    await encryptedVault.setCredential({
      provider: 'openai-compat',
      providerId: 'deepseek',
      apiKey: 'fixture-deepseek-v2-7777',
      baseUrl: 'https://api.deepseek.com/v1'
    });
    const postWriteDisk = await readFile(vaultPath, 'utf8');
    expect(postWriteDisk).not.toContain('fixture-deepseek-v2-7777');

    const reopened = new LocalProviderVault({
      dataDir,
      encryptionKeyHex: masterKeyHex,
      env: {}
    });
    expect(reopened.resolveRawCredential('openai-compat', 'openai')?.apiKey).toBe(
      'fixture-openai-legacy-v1-9999'
    );
    expect(reopened.resolveRawCredential('openai-compat', 'deepseek')?.apiKey).toBe(
      'fixture-deepseek-v2-7777'
    );
    expect(reopened.resolveRawCredentialByAccountId('gemini')?.apiKey).toBe(
      'fixture-gemini-legacy-v1-8888'
    );

    // 4. Opening an encrypted v2 vault WITHOUT FUGUE_VAULT_KEY does not corrupt or overwrite the encrypted file
    const locked = new LocalProviderVault({ dataDir, env: {} });
    expect(locked.isEncrypted()).toBe(false);
    expect(locked.resolveRawCredential('openai-compat', 'openai')).toBeUndefined();
    expect(await readFile(vaultPath, 'utf8')).toBe(postWriteDisk);
  });

  it('ingests .docx and FlateDecode .pdf via kb.ingestFile and hot-swaps live Embedding providers via kb.updateEmbeddingConfig', async () => {
    const dataDir = await makeTempDir('ca-v040-kb-rpc-');
    const filesDir = await makeTempDir('ca-v040-kb-files-');
    const masterKeyHex = randomBytes(32).toString('hex');

    const embeddingCalls: Array<{ url: string; auth?: string; googKey?: string }> = [];
    const mockEmbeddingFetch = async (
      url: string,
      init?: { headers?: Record<string, string>; body?: string }
    ): Promise<Response> => {
      embeddingCalls.push({
        url,
        ...(init?.headers?.['Authorization'] ? { auth: init.headers['Authorization'] } : {}),
        ...(init?.headers?.['x-goog-api-key'] ? { googKey: init.headers['x-goog-api-key'] } : {})
      });
      const parsed = JSON.parse(init?.body ?? '{}') as {
        input?: string[];
        requests?: unknown[];
      };
      if (url.endsWith('/embeddings')) {
        const inputs = Array.isArray(parsed.input) ? parsed.input : [''];
        return new Response(
          JSON.stringify({
            data: inputs.map((_, index) => ({
              index,
              embedding: Array.from({ length: 16 }, (__, d) => (d === 0 ? 1 : (d + 1) * 0.01))
            }))
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith(':batchEmbedContents')) {
        const count = Array.isArray(parsed.requests) ? parsed.requests.length : 0;
        return new Response(
          JSON.stringify({
            embeddings: Array.from({ length: count }, () => ({
              values: Array.from({ length: 16 }, (_, d) => (d === 1 ? 1 : (d + 1) * 0.01))
            }))
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          embedding: {
            values: Array.from({ length: 16 }, (_, d) => (d === 1 ? 1 : (d + 1) * 0.01))
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DATA_DIR: dataDir,
        FUGUE_VAULT_KEY: masterKeyHex
      },
      {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0,
        embeddingFetchImpl: mockEmbeddingFetch
      }
    );

    const callRpc = async <T>(
      method: string,
      params: Record<string, unknown>
    ): Promise<JsonRpcResponse<T>> => {
      const res = await fetch(`${daemon.started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${daemon.started.token}`,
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
      return (await res.json()) as JsonRpcResponse<T>;
    };

    try {
      // Save OpenAI & Gemini credentials into AES-256-GCM encrypted vault
      await daemon.providerVault.setCredential({
        provider: 'openai-compat',
        providerId: 'openai',
        apiKey: 'fixture-embed-openai-1234'
      });
      await daemon.providerVault.setCredential({
        provider: 'gemini',
        providerId: 'gemini',
        apiKey: 'fixture-embed-gemini-5678'
      });

      // 1. Default embedding config is auto -> local hash (128-dim)
      const initialCfgRes = await callRpc<KbGetEmbeddingConfigRpcResult>(
        'kb.getEmbeddingConfig',
        {}
      );
      expect('error' in initialCfgRes).toBe(false);
      if (!('error' in initialCfgRes)) {
        expect(initialCfgRes.result.config.mode).toBe('auto');
        expect(initialCfgRes.result.status.activeMode).toBe('hash');
        expect(initialCfgRes.result.status.dimensions).toBe(128);
      }

      // 2. Create collection & ingest real .docx via filePath + FlateDecode .pdf via contentBase64
      const colRes = await callRpc<KnowledgeCollection>('kb.createCollection', {
        name: 'Global Files KB',
        scope: 'global',
        defaultTier: 'public'
      });
      expect('error' in colRes).toBe(false);
      if ('error' in colRes) {
        throw new Error(colRes.error.message);
      }
      const collectionId = colRes.result.collectionId;

      // Build minimal valid DOCX ZIP on disk
      const docXml = Buffer.from(
        '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Electron Migration Guide</w:t></w:r></w:p><w:p><w:r><w:t>Built-in Node 22 sidecar requires zero external runtime.</w:t></w:r></w:p></w:body></w:document>',
        'utf8'
      );
      const nameBuf = Buffer.from('word/document.xml', 'utf8');
      const compressed = deflateRawSync(docXml);
      const localHdr = Buffer.alloc(30);
      localHdr.writeUInt32LE(0x04034b50, 0);
      localHdr.writeUInt16LE(20, 4);
      localHdr.writeUInt16LE(8, 8);
      localHdr.writeUInt32LE(compressed.length, 18);
      localHdr.writeUInt32LE(docXml.length, 22);
      localHdr.writeUInt16LE(nameBuf.length, 26);
      const centralHdr = Buffer.alloc(46);
      centralHdr.writeUInt32LE(0x02014b50, 0);
      centralHdr.writeUInt16LE(20, 4);
      centralHdr.writeUInt16LE(20, 6);
      centralHdr.writeUInt16LE(8, 10);
      centralHdr.writeUInt32LE(compressed.length, 20);
      centralHdr.writeUInt32LE(docXml.length, 24);
      centralHdr.writeUInt16LE(nameBuf.length, 28);
      centralHdr.writeUInt32LE(0, 42);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(1, 8);
      eocd.writeUInt16LE(1, 10);
      eocd.writeUInt32LE(centralHdr.length + nameBuf.length, 12);
      eocd.writeUInt32LE(localHdr.length + nameBuf.length + compressed.length, 16);
      const docxPath = join(filesDir, 'migration.docx');
      await writeFile(docxPath, Buffer.concat([localHdr, nameBuf, compressed, centralHdr, nameBuf, eocd]));

      // SEC-03: Unregistered external filePath is blocked until workspace is registered
      const blockedBeforeRegister = await callRpc<KbIngestFileRpcResult>('kb.ingestFile', {
        collectionId,
        filePath: docxPath,
        fileName: 'migration.docx'
      });
      expect('error' in blockedBeforeRegister).toBe(true);

      const regKbWorkspace = await callRpc<{ projectId: string }>('project.register', {
        name: 'KB Docs Workspace',
        workspaceRoot: filesDir
      });
      expect('error' in regKbWorkspace).toBe(false);

      const docxIngestRes = await callRpc<KbIngestFileRpcResult>('kb.ingestFile', {
        collectionId,
        filePath: docxPath,
        fileName: 'migration.docx'
      });
      expect('error' in docxIngestRes).toBe(false);
      if (!('error' in docxIngestRes)) {
        expect(docxIngestRes.result.format).toBe('docx');
        expect(docxIngestRes.result.status).toBe('ingested');
        expect(docxIngestRes.result.extractedChars).toBeGreaterThan(20);
      }

      // Build minimal FlateDecode PDF & send via contentBase64
      const pdfStream = deflateSync(
        Buffer.from('BT /F1 12 Tf (WebContentsView Native Chrome) Tj ET', 'latin1')
      );
      const pdfBuf = Buffer.concat([
        Buffer.from('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Filter /FlateDecode /Length ', 'latin1'),
        Buffer.from(String(pdfStream.length), 'latin1'),
        Buffer.from(' >>\nstream\n', 'latin1'),
        pdfStream,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
      ]);

      const pdfIngestRes = await callRpc<KbIngestFileRpcResult>('kb.ingestFile', {
        collectionId,
        fileName: 'chrome-notes.pdf',
        contentBase64: pdfBuf.toString('base64')
      });
      expect('error' in pdfIngestRes).toBe(false);
      if (!('error' in pdfIngestRes)) {
        expect(pdfIngestRes.result.format).toBe('pdf');
        expect(pdfIngestRes.result.pageCount).toBe(1);
        expect(pdfIngestRes.result.status).toBe('ingested');
      }

      // 3. Hot-swap to OpenAI-compatible embeddings reusing vault credential
      const openaiUpdateRes = await callRpc<KbUpdateEmbeddingConfigRpcResult>(
        'kb.updateEmbeddingConfig',
        {
          mode: 'openai-compat',
          model: 'text-embedding-3-small',
          credentialProviderId: 'openai',
          dimensions: 16
        }
      );
      expect('error' in openaiUpdateRes).toBe(false);
      if (!('error' in openaiUpdateRes)) {
        expect(openaiUpdateRes.result.status.activeMode).toBe('openai-compat');
        expect(openaiUpdateRes.result.status.dimensions).toBe(16);
        expect(openaiUpdateRes.result.status.configured).toBe(true);
      }

      const colOpenAiRes = await callRpc<KnowledgeCollection>('kb.createCollection', {
        name: 'OpenAI Neural KB',
        scope: 'global',
        defaultTier: 'public'
      });
      expect('error' in colOpenAiRes).toBe(false);
      if ('error' in colOpenAiRes) {
        throw new Error(colOpenAiRes.error.message);
      }
      expect(colOpenAiRes.result.embeddingModel).toBe('text-embedding-3-small');
      expect(colOpenAiRes.result.embeddingDim).toBe(16);

      const neuralIngest = await callRpc<KbIngestFileRpcResult>('kb.ingestFile', {
        collectionId: colOpenAiRes.result.collectionId,
        fileName: 'neural.md',
        contentText: '# Neural Search\nLive hot-swapped OpenAI embeddings.'
      });
      expect('error' in neuralIngest).toBe(false);
      expect(
        embeddingCalls.some(
          (c) => c.url.endsWith('/embeddings') && c.auth === 'Bearer fixture-embed-openai-1234'
        )
      ).toBe(true);

      // 4. Hot-swap to Gemini embeddings reusing vault Gemini credential
      const geminiUpdateRes = await callRpc<KbUpdateEmbeddingConfigRpcResult>(
        'kb.updateEmbeddingConfig',
        {
          mode: 'gemini',
          model: 'text-embedding-004',
          credentialProviderId: 'gemini',
          dimensions: 16
        }
      );
      expect('error' in geminiUpdateRes).toBe(false);
      if (!('error' in geminiUpdateRes)) {
        expect(geminiUpdateRes.result.status.activeMode).toBe('gemini');
        expect(geminiUpdateRes.result.status.dimensions).toBe(16);
        expect(geminiUpdateRes.result.status.configured).toBe(true);
      }

      const geminiSearchRes = await callRpc<unknown[]>('kb.search', {
        projectId: 'proj_any',
        query: 'Neural Search'
      });
      expect('error' in geminiSearchRes).toBe(false);
      expect(
        embeddingCalls.some(
          (c) => c.url.includes(':embedContent') && c.googKey === 'fixture-embed-gemini-5678'
        )
      ).toBe(true);
    } finally {
      await daemon.shutdown();
    }
  });

  it('rewinds sessions via session.rewindToMessage with SQLite persistence, validation, and zero legacy resurrection', async () => {
    const tempBase = await makeTempDir('ca-v041-rewind-');
    const workspaceRoot = join(tempBase, 'workspace');
    const dbPath = join(tempBase, 'orchestrator.sqlite');
    await mkdir(workspaceRoot, { recursive: true });

    const model: ModelProfile = {
      id: 'gpt-rewind-test',
      displayName: 'GPT Rewind Test',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
      trustDomain: 'public_cloud'
    };

    let replyCounter = 0;
    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        replyCounter += 1;
        yield { type: 'text_delta', delta: `Assistant reply #${replyCounter}` };
        yield {
          type: 'usage',
          usage: { inputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const orch1 = new LocalWorkspaceOrchestrator({ dbPath });
    const host1 = new AgentSessionHost({
      orchestrator: orch1,
      modelRegistry: { [model.id]: model },
      provider
    });
    const gateway = new LocalDaemonGateway(orch1, {
      sessionHost: host1,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    gatewaysToStop.push(gateway);

    const project = await orch1.registerProject('Rewind Project', workspaceRoot);
    const agent = await orch1.createAgent({
      projectId: project.projectId,
      displayName: 'Rewind Agent',
      modelId: model.id
    });

    const rewoundEvents: EventEnvelope[] = [];
    const unsub = orch1.onEvent((env) => {
      if (env.payload.type === 'session.rewound') {
        rewoundEvents.push(env);
      }
    });

    await host1.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Turn 1 question',
      clientMessageId: 'user_turn_1'
    });
    await host1.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Turn 2 question',
      clientMessageId: 'user_turn_2'
    });
    await host1.runAgent({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Turn 3 question',
      clientMessageId: 'user_turn_3'
    });

    const callRpc = async <T>(
      method: string,
      params: Record<string, unknown>
    ): Promise<JsonRpcResponse<T>> => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${started.token}`,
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
      return (await res.json()) as JsonRpcResponse<T>;
    };

    const fullHistory = orch1.getAgentHistory(project.projectId, agent.agentId).messages;
    expect(fullHistory).toHaveLength(6);
    const assistantMsg = fullHistory.find((m) => m.role === 'assistant');
    expect(assistantMsg).toBeDefined();

    // 1. Reject assistant messageId & unknown messageId cleanly
    const badAssistantRes = await callRpc<SessionRewindToMessageRpcResult>(
      'session.rewindToMessage',
      { agentId: agent.agentId, messageId: assistantMsg!.id }
    );
    expect('error' in badAssistantRes).toBe(true);
    if ('error' in badAssistantRes) {
      expect(badAssistantRes.error.message).toMatch(/not a user message/i);
    }

    const missingMsgRes = await callRpc<SessionRewindToMessageRpcResult>(
      'session.rewindToMessage',
      { agentId: agent.agentId, messageId: 'nonexistent_msg_id' }
    );
    expect('error' in missingMsgRes).toBe(true);

    // 2. Rewind to Turn 2 user message -> keeps only Turn 1 (2 messages), removes 4
    const rewindMidRes = await callRpc<SessionRewindToMessageRpcResult>(
      'session.rewindToMessage',
      { agentId: agent.agentId, messageId: 'user_turn_2' }
    );
    expect('error' in rewindMidRes).toBe(false);
    if (!('error' in rewindMidRes)) {
      expect(rewindMidRes.result.removedCount).toBe(4);
      expect(rewindMidRes.result.rewoundText).toBe('Turn 2 question');
      expect(rewindMidRes.result.remainingMessages).toHaveLength(2);
      expect(rewindMidRes.result.remainingMessages[0]?.text).toBe('Turn 1 question');
      expect(rewindMidRes.result.remainingMessages[1]?.text).toBe('Assistant reply #1');
    }
    expect(rewoundEvents).toHaveLength(1);
    expect(host1.getAgentMessages(agent.agentId)).toHaveLength(2);

    // 3. Rewind to Turn 1 user message -> empties history cleanly without legacy event_log resurrection
    const rewindFirstRes = await callRpc<SessionRewindToMessageRpcResult>(
      'session.rewindToMessage',
      { agentId: agent.agentId, messageId: 'user_turn_1' }
    );
    expect('error' in rewindFirstRes).toBe(false);
    if (!('error' in rewindFirstRes)) {
      expect(rewindFirstRes.result.removedCount).toBe(2);
      expect(rewindFirstRes.result.rewoundText).toBe('Turn 1 question');
      expect(rewindFirstRes.result.remainingMessages).toEqual([]);
    }

    unsub();
    await gateway.stop();
    host1.close();
    orch1.close();

    // Verify persistence across full SQLite reopen
    const orch2 = new LocalWorkspaceOrchestrator({ dbPath });
    orchestratorsToClose.push(orch2);
    expect(orch2.store.listAgentMessages(agent.agentId)).toEqual([]);
    expect(orch2.getAgentHistory(project.projectId, agent.agentId).messages).toEqual([]);
  });

  it('forks agents via agent.fork (full history, canonical upToMessageId, and live stream ID) with full isolation', async () => {
    const tempBase = await makeTempDir('ca-v041-fork-');
    const workspaceRoot = join(tempBase, 'workspace');
    await mkdir(workspaceRoot, { recursive: true });

    const model: ModelProfile = {
      id: 'gpt-fork-test',
      displayName: 'GPT Fork Test',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
      trustDomain: 'public_cloud'
    };

    let replyNum = 0;
    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        replyNum += 1;
        yield { type: 'text_delta', delta: `Forkable reply #${replyNum}` };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    orchestratorsToClose.push(orch);
    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [model.id]: model },
      provider
    });
    const gateway = new LocalDaemonGateway(orch, {
      sessionHost: host,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    gatewaysToStop.push(gateway);

    const project = await orch.registerProject('Fork Project', workspaceRoot);
    const source = await orch.createAgent({
      projectId: project.projectId,
      displayName: '架构讨论',
      modelId: model.id,
      reasoningEffort: 'high',
      permissionMode: 'ask'
    });

    const run1 = await host.runAgent({
      projectId: project.projectId,
      agentId: source.agentId,
      prompt: 'First prompt',
      clientMessageId: 'fork_u1'
    });
    await host.runAgent({
      projectId: project.projectId,
      agentId: source.agentId,
      prompt: 'Second prompt',
      clientMessageId: 'fork_u2'
    });

    const callRpc = async <T>(
      method: string,
      params: Record<string, unknown>
    ): Promise<JsonRpcResponse<T>> => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${started.token}`,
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
      return (await res.json()) as JsonRpcResponse<T>;
    };

    // 1. Full fork -> inherits config, CJK default suffix `(分支)`, safe shared_tree, fresh message IDs
    const fullForkRes = await callRpc<AgentInstanceSummary>('agent.fork', {
      agentId: source.agentId
    });
    expect('error' in fullForkRes).toBe(false);
    if ('error' in fullForkRes) {
      throw new Error(fullForkRes.error.message);
    }
    const fullFork = fullForkRes.result;
    expect(fullFork.agentId).not.toBe(source.agentId);
    expect(fullFork.projectId).toBe(source.projectId);
    expect(fullFork.displayName).toBe('架构讨论 (分支)');
    expect(fullFork.modelId).toBe(model.id);
    expect(fullFork.isolationMode).toBe('shared_tree');
    expect(fullFork.reasoningEffort).toBe('high');
    expect(fullFork.permissionMode).toBe('ask');

    const sourceMsgs = orch.store.listAgentMessages(source.agentId);
    const fullForkMsgs = orch.store.listAgentMessages(fullFork.agentId);
    expect(fullForkMsgs).toHaveLength(4);
    expect(fullForkMsgs.map((m) => m.id)).not.toEqual(sourceMsgs.map((m) => m.id));
    expect(fullForkMsgs.map((m) => m.blocks)).toEqual(sourceMsgs.map((m) => m.blocks));

    // 2. Partial fork using canonical assistant messageId (Turn 1) -> 2 messages only
    const turn1AssistantId = sourceMsgs[1]!.id;
    const partialCanonicalRes = await callRpc<AgentInstanceSummary>('agent.fork', {
      agentId: source.agentId,
      upToMessageId: turn1AssistantId,
      displayName: 'Branch A'
    });
    expect('error' in partialCanonicalRes).toBe(false);
    if ('error' in partialCanonicalRes) {
      throw new Error(partialCanonicalRes.error.message);
    }
    const partialCanonicalMsgs = orch.store.listAgentMessages(partialCanonicalRes.result.agentId);
    expect(partialCanonicalRes.result.displayName).toBe('Branch A');
    expect(partialCanonicalMsgs).toHaveLength(2);
    expect(partialCanonicalMsgs[1]?.blocks[0]).toEqual({
      type: 'text',
      text: 'Forkable reply #1'
    });

    // 3. Partial fork using live-streamed UI ID (`stream-<agentId>-<runId>-1`) -> resolves Turn 1 cleanly!
    const partialStreamRes = await callRpc<AgentInstanceSummary>('agent.fork', {
      agentId: source.agentId,
      upToMessageId: `stream-${source.agentId}-${run1.runId}-1`
    });
    expect('error' in partialStreamRes).toBe(false);
    if ('error' in partialStreamRes) {
      throw new Error(partialStreamRes.error.message);
    }
    expect(orch.store.listAgentMessages(partialStreamRes.result.agentId)).toHaveLength(2);

    // 4. Independence: rewinding source leaves forked agents 100% untouched
    await host.rewindToMessage({ agentId: source.agentId, messageId: 'fork_u2' });
    expect(orch.store.listAgentMessages(source.agentId)).toHaveLength(2);
    expect(orch.store.listAgentMessages(fullFork.agentId)).toHaveLength(4);

    host.close();
  });

  it('enables cross-agent discovery, context reading, and live send_peer_message round-trip with recursion & self guards', async () => {
    const tempBase = await makeTempDir('ca-v041-peer-');
    const workspaceRoot = join(tempBase, 'workspace');
    const generalRoot = join(tempBase, 'general');
    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(generalRoot, { recursive: true });

    const model: ModelProfile = {
      id: 'gpt-peer-test',
      displayName: 'GPT Peer Test',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
      trustDomain: 'public_cloud'
    };

    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    orchestratorsToClose.push(orch);
    await orch.ensureGeneralWorkspace(generalRoot);
    const project = await orch.registerProject('Peer Workspace', workspaceRoot);

    const alpha = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Agent Alpha',
      modelId: model.id,
      permissionMode: 'auto'
    });
    const gamma = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Agent Gamma',
      modelId: model.id
    });
    const beta = await orch.createAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      displayName: 'Agent Beta',
      modelId: model.id
    });

    let alphaStep = 0;
    let betaPromptSeen = '';
    const alphaToolOutputs: Record<string, string> = {};

    const providerResolver = (
      agent: AgentInstanceSummary,
      _m: ModelProfile
    ): ModelProviderAdapter => ({
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        if (agent.agentId === alpha.agentId) {
          // Record any prior tool outputs returned into Alpha's context
          for (const msg of req.messages) {
            if (msg.role === 'tool') {
              for (const b of msg.blocks) {
                if (b.type === 'tool_result') {
                  alphaToolOutputs[b.callId] = b.content;
                }
              }
            }
          }

          alphaStep += 1;
          if (alphaStep === 1) {
            // Step 1: default project-scoped list_peer_agents + cross-project read_peer_context (gated by interactive approval) + self-send guard test
            yield { type: 'tool_call_start', index: 0, callId: 'c_list', toolName: 'list_peer_agents' };
            yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
            yield { type: 'tool_call_start', index: 1, callId: 'c_read', toolName: 'read_peer_context' };
            yield {
              type: 'tool_call_args_delta',
              index: 1,
              argsDelta: JSON.stringify({ targetAgentId: beta.agentId, limit: 4 })
            };
            yield { type: 'tool_call_start', index: 2, callId: 'c_self', toolName: 'send_peer_message' };
            yield {
              type: 'tool_call_args_delta',
              index: 2,
              argsDelta: JSON.stringify({ targetAgentId: alpha.agentId, message: 'ping self' })
            };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          if (alphaStep === 2) {
            // Step 2: send a real live message to idle Agent Beta (reusing cached cross-project session grant!) and wait for its reply
            yield { type: 'tool_call_start', index: 0, callId: 'c_send', toolName: 'send_peer_message' };
            yield {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({
                targetAgentId: beta.agentId,
                message: 'Please confirm your service port and health.'
              })
            };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          yield {
            type: 'text_delta',
            delta: `Alpha received peer report: ${alphaToolOutputs['c_send'] ?? ''}`
          };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        // Agent Beta / Gamma
        const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
        const userText =
          lastUser?.blocks
            .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join('\n') ?? '';
        betaPromptSeen = userText;
        if (userText.includes('Please confirm your service port')) {
          yield {
            type: 'text_delta',
            delta: 'Confirmed: running healthy on port 9091.'
          };
        } else {
          yield {
            type: 'text_delta',
            delta: 'Noted: service port is 9091.'
          };
        }
        yield { type: 'done', stopReason: 'end_turn' };
      }
    });

    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [model.id]: model },
      provider: providerResolver
    });

    const approvalPromptsSeen: string[] = [];
    const unsubscribeEvents = orch.onEvent((env) => {
      if (
        env.payload.type === 'tool.approval_required' &&
        env.agentId === alpha.agentId
      ) {
        const promptArg = String(env.payload.args.approvalPrompt ?? '');
        approvalPromptsSeen.push(promptArg);
        void host.resolveToolApproval({
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          callId: env.payload.callId,
          approved: true,
          rememberForSession: true
        });
      }
    });

    // Seed Beta with prior context so read_peer_context has real turns to read
    await host.runAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: beta.agentId,
      prompt: 'Remember that my service port is 9091.'
    });

    // Run Alpha -> default list_peer_agents stays strictly inside Alpha's project, while cross-project Beta access triggers interactive approval once and caches grant for Step 2!
    const alphaSummary = await host.runAgent({
      projectId: project.projectId,
      agentId: alpha.agentId,
      prompt: 'Check peer agents and ask Agent Beta about its service port.'
    });
    unsubscribeEvents();

    // P0-04: Verify default list_peer_agents ONLY lists same-project peers (Alpha + Gamma), never snooping Standalone Beta unprompted!
    const listParsed = JSON.parse(alphaToolOutputs['c_list'] ?? '{}') as {
      count: number;
      agents: Array<{ agentId: string; displayName: string; isSelf: boolean; lastMessagePreview: string }>;
    };
    expect(listParsed.count).toBe(2);
    expect(listParsed.agents.find((a) => a.agentId === alpha.agentId)?.isSelf).toBe(true);
    expect(listParsed.agents.find((a) => a.agentId === gamma.agentId)?.isSelf).toBe(false);
    expect(listParsed.agents.find((a) => a.agentId === beta.agentId)).toBeUndefined();

    // P0-04: Cross-project read_peer_context triggered exactly 1 interactive approval prompt and cached session grant for send_peer_message
    expect(approvalPromptsSeen).toHaveLength(1);
    expect(approvalPromptsSeen[0]).toContain('允许本会话与项目');
    expect(approvalPromptsSeen[0]).toContain('Agent「Agent Beta」互通');
    expect(host.listPeerAccessGrants(alpha.agentId)).toHaveLength(1);

    // Verify read_peer_context output
    const readParsed = JSON.parse(alphaToolOutputs['c_read'] ?? '{}') as {
      targetAgentId: string;
      messages: Array<{ role: string; text: string }>;
    };
    expect(readParsed.targetAgentId).toBe(beta.agentId);
    expect(readParsed.messages.some((m) => m.text.includes('9091'))).toBe(true);

    // Verify self-messaging was cleanly rejected
    expect(alphaToolOutputs['c_self']).toMatch(/Cannot send a peer message to yourself/i);

    // Verify live send_peer_message woke idle Beta with formatted Chinese collaboration header & returned Beta's reply
    expect(betaPromptSeen).toContain(`[来自协作 Agent「Agent Alpha」(${alpha.agentId}) 的消息]`);
    const sendParsed = JSON.parse(alphaToolOutputs['c_send'] ?? '{}') as {
      delivered: boolean;
      targetAgentId: string;
      targetName: string;
      reply: string;
      status: string;
    };
    expect(sendParsed).toMatchObject({
      delivered: true,
      targetAgentId: beta.agentId,
      targetName: 'Agent Beta',
      reply: 'Confirmed: running healthy on port 9091.',
      status: 'completed'
    });
    expect(
      alphaSummary.messages.some((m) =>
        m.blocks.some((b) => b.type === 'text' && b.text.includes('running healthy on port 9091'))
      )
    ).toBe(true);

    host.close();
  });

  it('v0.5.1 (a): pauses send_peer_message active-work countdown while target peer is AWAITING_APPROVAL and raises DEFAULT_PEER_REPLY_TIMEOUT_MS to 600_000', async () => {
    expect(DEFAULT_PEER_REPLY_TIMEOUT_MS).toBe(600_000);

    const workspaceRoot = await makeTempDir('ca-v051-peer-pause-');
    const model: ModelProfile = {
      id: 'gpt-4.1',
      displayName: 'GPT-4.1',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 96_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true },
      trustDomain: 'private_local'
    };

    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    orchestratorsToClose.push(orch);
    const project = await orch.registerProject('Peer Human Pause', workspaceRoot);

    const sender = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Coordinator-Hello',
      modelId: model.id
    });
    const worker = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'ThreeJS-Builder',
      modelId: model.id,
      permissionMode: 'ask'
    });

    const deploySceneTool: SandboxedTool = {
      definition: {
        name: 'deploy_threejs_scene',
        description: 'Writes Three.js scene bundle after user approval',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        defaultPermission: 'ask_user',
        readOnly: false
      },
      async execute() {
        return { ok: true, output: 'SCENE_DEPLOYED_OK' };
      }
    };

    let workerStep = 0;
    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [model.id]: model },
      baseTools: [deploySceneTool],
      provider: (): ModelProviderAdapter => ({
        family: 'openai-compat',
        async *streamInference(): AsyncIterable<ProviderStreamChunk> {
          workerStep += 1;
          if (workerStep === 1) {
            yield {
              type: 'tool_call_start',
              index: 0,
              callId: 'call_deploy_1',
              toolName: 'deploy_threejs_scene'
            };
            yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          yield {
            type: 'text_delta',
            delta: 'Three.js scene deployed cleanly after human approval.'
          };
          yield { type: 'done', stopReason: 'end_turn' };
        }
      })
    });

    // Human waits 180 ms (> 2x the 80 ms active-work timeout!) before clicking Approve
    const unsub = orch.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required' && env.agentId === worker.agentId) {
        const callId = env.payload.callId;
        setTimeout(() => {
          void host.resolveToolApproval({
            projectId: env.projectId,
            agentId: env.agentId,
            runId: env.runId,
            callId,
            approved: true
          });
        }, 180);
      }
    });

    const delivery = await host.sendPeerMessage({
      senderAgentId: sender.agentId,
      senderName: sender.displayName,
      targetAgentId: worker.agentId,
      message: 'Build and deploy the interactive Three.js canvas.',
      waitForReply: true,
      nextDepth: 1,
      timeoutMs: 80
    });
    unsub();

    expect(delivery).toMatchObject({
      delivered: true,
      targetAgentId: worker.agentId,
      status: 'completed',
      reply: 'Three.js scene deployed cleanly after human approval.'
    });

    host.close();
  });

  it('v0.5.1 (b): NEVER aborts target peer or cancels pending approvals when send_peer_message timeoutMs expires, returning still_running and chaining subsequent queued peers', async () => {
    const workspaceRoot = await makeTempDir('ca-v051-peer-noabort-');
    const model: ModelProfile = {
      id: 'gpt-4.1',
      displayName: 'GPT-4.1',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 96_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: true },
      trustDomain: 'private_local'
    };

    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    orchestratorsToClose.push(orch);
    const project = await orch.registerProject('Peer Non-Abort Handoff', workspaceRoot);

    const sender1 = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Sender-Hello',
      modelId: model.id
    });
    const sender2 = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Sender-Followup',
      modelId: model.id
    });
    const target = await orch.createAgent({
      projectId: project.projectId,
      displayName: 'Target-Worker',
      modelId: model.id,
      permissionMode: 'ask'
    });

    const buildShaderTool: SandboxedTool = {
      definition: {
        name: 'compile_shader_bundle',
        description: 'Compiles Three.js WebGL shader after user approval',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        defaultPermission: 'ask_user',
        readOnly: false
      },
      async execute() {
        return { ok: true, output: 'SHADER_BUNDLE_READY' };
      }
    };

    let notifyApprovalRequested!: (info: { runId: string; callId: string }) => void;
    const approvalRequestedPromise = new Promise<{ runId: string; callId: string }>((resolve) => {
      notifyApprovalRequested = resolve;
    });
    let notifyFirstRunCompleted!: () => void;
    const firstRunCompletedPromise = new Promise<void>((resolve) => {
      notifyFirstRunCompleted = resolve;
    });

    const targetFinishedStatuses: Array<{ runId: string; status: string }> = [];
    let targetTurn = 0;

    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [model.id]: model },
      baseTools: [buildShaderTool],
      provider: (): ModelProviderAdapter => ({
        family: 'openai-compat',
        async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
          const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
          const userText =
            lastUser?.blocks
              .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
              .map((b) => b.text)
              .join('\n') ?? '';

          if (userText.includes('Followup ping after shader task')) {
            yield { type: 'text_delta', delta: 'Followup reply after Run 1 completed.' };
            yield { type: 'done', stopReason: 'end_turn' };
            return;
          }

          targetTurn += 1;
          if (targetTurn === 1) {
            // Spend 95 ms actively working so Sender 1's 35 ms wait budget expires BEFORE approval pops!
            await new Promise((r) => setTimeout(r, 95));
            yield {
              type: 'tool_call_start',
              index: 0,
              callId: 'call_shader_approve',
              toolName: 'compile_shader_bundle'
            };
            yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }

          yield {
            type: 'text_delta',
            delta: 'Three.js 3D shader completed undisturbed.'
          };
          yield { type: 'done', stopReason: 'end_turn' };
        }
      })
    });

    const unsub = orch.onEvent((env) => {
      if (env.agentId !== target.agentId) return;
      if (env.payload.type === 'tool.approval_required') {
        notifyApprovalRequested({ runId: env.runId, callId: env.payload.callId });
      }
      if (env.payload.type === 'run.finished') {
        targetFinishedStatuses.push({ runId: env.runId, status: env.payload.status });
        if (targetFinishedStatuses.length === 1) {
          notifyFirstRunCompleted();
        }
      }
    });

    // 1. Sender 1 waits only 35 ms -> detaches cleanly with status='still_running' WITHOUT aborting target!
    const handoffRes = await host.sendPeerMessage({
      senderAgentId: sender1.agentId,
      senderName: sender1.displayName,
      targetAgentId: target.agentId,
      message: 'Build the Three.js 3D particle shader.',
      waitForReply: true,
      nextDepth: 1,
      timeoutMs: 35
    });

    expect(handoffRes).toMatchObject({
      delivered: true,
      async: true,
      status: 'still_running',
      targetAgentId: target.agentId,
      targetName: 'Target-Worker'
    });
    expect(handoffRes.note).toContain('Do NOT resend duplicate tasks');
    const firstPeerRunId = handoffRes.runId!;

    // 2. Target continues running undisturbed and pops its tool.approval_required card!
    const pendingApprovalInfo = await approvalRequestedPromise;
    expect(pendingApprovalInfo.runId).toBe(firstPeerRunId);
    expect(pendingApprovalInfo.callId).toBe('call_shader_approve');
    expect(host.listPendingApprovals({ agentId: target.agentId })).toHaveLength(1);
    expect(orch.store.getAgent(target.agentId)?.lifecycleState).toBe('AWAITING_APPROVAL');

    // 3. Queue a second peer message while Target is still awaiting human approval on Run 1:
    // peerDispatchQueues MUST stay chained onto Run 1's activeRun.promise in the background!
    const sender2Promise = host.sendPeerMessage({
      senderAgentId: sender2.agentId,
      senderName: sender2.displayName,
      targetAgentId: target.agentId,
      message: 'Followup ping after shader task',
      waitForReply: true,
      nextDepth: 1,
      timeoutMs: 2_000
    });

    // Wait 60 ms while approval is still unclicked: Run 1 is still alive and un-aborted!
    await new Promise((r) => setTimeout(r, 60));
    expect(host.listPendingApprovals({ agentId: target.agentId })).toHaveLength(1);
    expect(targetFinishedStatuses).toHaveLength(0);

    // 4. Human clicks Approve -> Target finishes Run 1 to 'completed', and Sender 2 runs cleanly next!
    const approved = await host.resolveToolApproval({
      projectId: project.projectId,
      agentId: target.agentId,
      runId: firstPeerRunId,
      callId: 'call_shader_approve',
      approved: true
    });
    expect(approved).toEqual({ ok: true, callId: 'call_shader_approve', approved: true });

    await firstRunCompletedPromise;
    const sender2Res = await sender2Promise;
    unsub();

    expect(targetFinishedStatuses[0]).toEqual({
      runId: firstPeerRunId,
      status: 'completed'
    });
    expect(targetFinishedStatuses.some((s) => s.status === 'aborted')).toBe(false);
    expect(
      host
        .getAgentMessages(target.agentId)
        .some((m) =>
          m.blocks.some(
            (b) => b.type === 'text' && b.text.includes('Three.js 3D shader completed undisturbed.')
          )
        )
    ).toBe(true);
    expect(sender2Res).toMatchObject({
      delivered: true,
      status: 'completed',
      reply: 'Followup reply after Run 1 completed.'
    });

    host.close();
  });

  // ---------------------------------------------------------------------------
  // v0.5.2: SQLite History Self-Healing & Seamless Post-Update Auto-Resume
  // ---------------------------------------------------------------------------

  it('heals 123-turn mid-history orphan tool_call ([seq 246: assistant(tool_call), seq 247: user("继续")]) on SQLite startup and deduplicates retry "继续"', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const root = await makeTempDir('ca-v052-heal-123-');
    const dbPath = join(root, 'state', 'orchestrator.sqlite');
    const workspaceRoot = join(root, 'workspace');
    await mkdir(workspaceRoot, { recursive: true });

    // 1. Create initial schema & agent via pre-restart store, then close and inject exact corrupted 248-row state
    const seedStore = new OrchestratorStore(dbPath);
    const seedOrch = new LocalWorkspaceOrchestrator({ store: seedStore });
    const project = await seedOrch.registerProject('Founder123TurnRepo', workspaceRoot);
    const agent = await seedOrch.createAgent({
      agentId: 'agent_664b88e1d359',
      projectId: project.projectId,
      displayName: 'Main-Engineer',
      modelId: 'gpt-4o-mini'
    });
    seedOrch.close();

    const rawDb = new DatabaseSync(dbPath);
    const insertStmt = rawDb.prepare(
      `INSERT INTO session_messages (
         agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
         role, turn_index, blocks_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const baseTs = 1_760_000_000_000;
    // seq_order 0..243 -> turns 1..122 (122 user + assistant pairs = 244 rows)
    for (let turn = 1; turn <= 122; turn += 1) {
      const userSeq = (turn - 1) * 2;
      const asstSeq = userSeq + 1;
      insertStmt.run(
        agent.agentId,
        project.projectId,
        userSeq,
        `run_hist_${turn}_msg_user_${turn}`,
        `run_hist_${turn}`,
        'gpt-4o-mini',
        'openai',
        'user',
        turn,
        JSON.stringify([{ type: 'text', text: `历史消息第 ${turn} 轮` }]),
        baseTs + userSeq * 1_000
      );
      insertStmt.run(
        agent.agentId,
        project.projectId,
        asstSeq,
        `run_hist_${turn}_msg_assistant_${turn}`,
        `run_hist_${turn}`,
        'gpt-4o-mini',
        'openai',
        'assistant',
        turn,
        JSON.stringify([{ type: 'text', text: `历史回复第 ${turn} 轮` }]),
        baseTs + asstSeq * 1_000
      );
    }
    // seq_order 244..245 -> turn 123 initial prompt + tool step 1? Wait: make seq 245 user turn 123,
    // seq 246 assistant(thinking + text + tool_call) with NO tool_result, and seq 247 user("继续")!
    insertStmt.run(
      agent.agentId,
      project.projectId,
      244,
      'run_hist_122b_msg_assistant_extra',
      'run_hist_122',
      'gpt-4o-mini',
      'openai',
      'assistant',
      122,
      JSON.stringify([{ type: 'text', text: '准备进入第 123 轮构建检查。' }]),
      baseTs + 244_000
    );
    insertStmt.run(
      agent.agentId,
      project.projectId,
      245,
      'run-f7529a4cef41_msg_user_123',
      'run-f7529a4cef41',
      'gpt-4o-mini',
      'openai',
      'user',
      123,
      JSON.stringify([{ type: 'text', text: '执行构建并汇报状态' }]),
      baseTs + 245_000
    );
    // Exact reproduction: seq_order 246 = assistant([thinking, text, tool_call]) interrupted by v0.5.0 -> v0.5.1 update!
    insertStmt.run(
      agent.agentId,
      project.projectId,
      246,
      'run-f7529a4cef41_msg_assistant_123',
      'run-f7529a4cef41',
      'gpt-4o-mini',
      'openai',
      'assistant',
      123,
      JSON.stringify([
        { type: 'thinking', thinking: '先检查当前工作区构建状态。' },
        { type: 'text', text: '正在执行构建检查命令...' },
        {
          type: 'tool_call',
          callId: 'call_orphan_246',
          toolName: 'bash_exec',
          args: { command: 'echo build-check' }
        }
      ]),
      baseTs + 246_000
    );
    // seq_order 247 = user("继续") persisted when user tried to continue after restart!
    insertStmt.run(
      agent.agentId,
      project.projectId,
      247,
      'client_continue_247',
      'run_failed_continue',
      'gpt-4o-mini',
      'openai',
      'user',
      124,
      JSON.stringify([{ type: 'text', text: '继续' }]),
      baseTs + 247_000
    );
    rawDb.close();

    // 2. Boot v0.5.2 OrchestratorStore -> constructor MUST immediately self-heal seq_order 246 -> 247 in SQLite!
    const healedStore = new OrchestratorStore(dbPath);
    const orch = new LocalWorkspaceOrchestrator({ store: healedStore });
    orchestratorsToClose.push(orch);

    expect(healedStore.interruptedHistoryHealSummary).toEqual({
      healedAgents: 1,
      repairedToolCalls: 1
    });

    const persistedAfterBoot = healedStore.listAgentMessagesWithMeta(agent.agentId);
    expect(persistedAfterBoot).toHaveLength(249);
    expect(persistedAfterBoot[246]?.message.id).toBe('run-f7529a4cef41_msg_assistant_123');
    expect(persistedAfterBoot[246]?.message.role).toBe('assistant');
    expect(persistedAfterBoot[247]?.message.role).toBe('tool');
    expect(persistedAfterBoot[247]?.runId).toBe('run-f7529a4cef41');
    expect(persistedAfterBoot[247]?.modelId).toBe('gpt-4o-mini');
    expect(persistedAfterBoot[247]?.message.blocks).toEqual([
      {
        type: 'tool_result',
        callId: 'call_orphan_246',
        toolName: 'bash_exec',
        content: INTERRUPTED_TOOL_RESULT_CONTENT,
        isError: true
      }
    ]);
    expect(persistedAfterBoot[248]?.message.id).toBe('client_continue_247');
    expect(persistedAfterBoot[248]?.message.role).toBe('user');

    // 3. Strict OpenAI-style validator provider: throws HTTP 400 if ANY assistant tool_call lacks an immediately following tool_result
    const capturedRequests: InferenceRequest[] = [];
    const strictValidatorProvider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        capturedRequests.push(req);
        for (let idx = 0; idx < req.messages.length; idx += 1) {
          const m = req.messages[idx]!;
          if (m.role !== 'assistant') continue;
          const tcs = m.blocks.filter((b) => b.type === 'tool_call');
          if (tcs.length === 0) continue;
          const next = req.messages[idx + 1];
          if (!next || next.role !== 'tool') {
            throw new Error(
              `400 An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'. Missing after index ${idx}`
            );
          }
          const answered = new Set(
            next.blocks
              .filter((b): b is Extract<typeof b, { type: 'tool_result' }> => b.type === 'tool_result')
              .map((b) => b.callId)
          );
          for (const tc of tcs) {
            if (tc.type === 'tool_call' && !answered.has(tc.callId)) {
              throw new Error(`400 tool_call_id ${tc.callId} did not have response messages`);
            }
          }
        }
        yield { type: 'text_delta', delta: '检测到中断工具调用已修复，现已无缝继续完成构建检查。' };
        yield {
          type: 'usage',
          usage: { inputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 24 }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const testModel: ModelProfile = {
      id: 'gpt-4o-mini',
      displayName: 'GPT-4o Mini',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 96_000,
      maxOutputTokens: 4_096,
      trustDomain: 'public_cloud',
      capabilities: {
        tools: true,
        thinking: false,
        vision: false,
        promptCaching: true
      }
    };

    const host = new AgentSessionHost({
      orchestrator: orch,
      provider: strictValidatorProvider,
      modelRegistry: { 'gpt-4o-mini': testModel }
    });

    // User retries sending "继续" -> must deduplicate trailing unanswered "继续" instead of piling two "继续" rows!
    const sendRes = await host.sendPrompt({
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: '继续'
    });
    const summary = await host.waitForRun(sendRes.runId);
    expect(summary?.finalLifecycleState).toBe('WAITING');
    expect(capturedRequests).toHaveLength(1);

    const finalStored = healedStore.listAgentMessages(agent.agentId);
    // 246 (assistant tool_call) -> 247 (healed tool_result) -> 248 (single deduplicated user "继续") -> 249 (new assistant reply)
    expect(finalStored).toHaveLength(250);
    const tailSlice = finalStored.slice(-4);
    expect(tailSlice.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
    const continueTexts = tailSlice
      .filter((m) => m.role === 'user')
      .map((m) =>
        m.blocks
          .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
          .map((b) => b.text)
          .join('')
      );
    expect(continueTexts).toEqual(['继续']);

    host.close();
  });

  it('seamlessly auto-resumes a recent WORKING agent after daemon restart / app update without creating fake visible user bubbles', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const root = await makeTempDir('ca-v052-autoresume-');
    const dataDir = join(root, 'fugue-data');
    const workspaceRoot = join(root, 'project-repo');
    await mkdir(dataDir, { recursive: true });
    await mkdir(workspaceRoot, { recursive: true });

    const nowTs = Date.now();

    // 1. Seed pre-update SQLite database in `dataDir`: Agent was actively WORKING mid-tool-call
    //    when the user clicked "Restart to Update" (no tool_result or run.finished written yet).
    const preUpdateStore = new OrchestratorStore(join(dataDir, 'orchestrator.sqlite'));
    const preUpdateOrch = new LocalWorkspaceOrchestrator({ store: preUpdateStore });
    const project = await preUpdateOrch.registerProject('AutoResumeApp', workspaceRoot);
    const agent = await preUpdateOrch.createAgent({
      projectId: project.projectId,
      displayName: 'Release-Builder',
      modelId: 'gpt-4.1',
      lifecycleState: 'WORKING'
    });
    preUpdateOrch.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_before_update',
      timestamp: nowTs - 8_000,
      payload: {
        type: 'run.started',
        modelId: 'gpt-4.1',
        workspaceRoot
      }
    });
    preUpdateOrch.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_before_update',
      timestamp: nowTs - 7_500,
      payload: {
        type: 'message.user',
        messageId: 'msg_user_initial_task',
        turn: 1,
        text: '请整理模块结构并输出重构完成报告',
        source: 'user'
      }
    });
    preUpdateOrch.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_before_update',
      timestamp: nowTs - 4_000,
      payload: {
        type: 'tool.started',
        callId: 'call_interrupted_by_update',
        toolName: 'list_files',
        args: { path: '.' }
      }
    });
    preUpdateOrch.close();

    // Write the exact mid-tool-call `session_messages` rows directly (simulating process exit mid-tool)
    const rawDb = new DatabaseSync(join(dataDir, 'orchestrator.sqlite'));
    const ins = rawDb.prepare(
      `INSERT INTO session_messages (
         agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
         role, turn_index, blocks_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    ins.run(
      agent.agentId,
      project.projectId,
      0,
      'msg_user_initial_task',
      'run_before_update',
      'gpt-4o-mini',
      'openai',
      'user',
      1,
      JSON.stringify([{ type: 'text', text: '请整理模块结构并输出重构完成报告' }]),
      nowTs - 7_500
    );
    ins.run(
      agent.agentId,
      project.projectId,
      1,
      'run_before_update_msg_assistant_1',
      'run_before_update',
      'gpt-4o-mini',
      'openai',
      'assistant',
      1,
      JSON.stringify([
        { type: 'text', text: '正在扫描工程目录结构...' },
        {
          type: 'tool_call',
          callId: 'call_interrupted_by_update',
          toolName: 'list_files',
          args: { path: '.' }
        }
      ]),
      nowTs - 4_000
    );
    rawDb.close();

    // 2. Boot new v0.5.2 daemon (`startLocalDaemonFromEnv`) on the same dataDir!
    let autoResumeReqSnapshot: InferenceRequest | undefined;
    let resolveAutoResumeDone!: (runId: string) => void;
    const autoResumeDone = new Promise<string>((resolve) => {
      resolveAutoResumeDone = resolve;
    });

    let providerInvocationCount = 0;
    const postUpdateProvider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        providerInvocationCount += 1;
        if (providerInvocationCount === 1) {
          autoResumeReqSnapshot = req;
          // Verify orphan tool_call was healed BEFORE reaching provider!
          const assistantWithTool = req.messages.find((m) =>
            m.blocks.some(
              (b) => b.type === 'tool_call' && b.callId === 'call_interrupted_by_update'
            )
          );
          expect(assistantWithTool).toBeDefined();
          const toolReplyIdx = req.messages.indexOf(assistantWithTool!) + 1;
          expect(req.messages[toolReplyIdx]?.role).toBe('tool');
          expect(req.messages[toolReplyIdx]?.blocks).toEqual([
            {
              type: 'tool_result',
              callId: 'call_interrupted_by_update',
              toolName: 'list_files',
              content: INTERRUPTED_TOOL_RESULT_CONTENT,
              isError: true
            }
          ]);
        }

        yield {
          type: 'text_delta',
          delta: '应用更新重启后已自动恢复上下文并完成重构报告输出。'
        };
        yield {
          type: 'usage',
          usage: { inputTokens: 85, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 22 }
        };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const liveEmittedEvents: EventEnvelope[] = [];
    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DATA_DIR: dataDir,
        FUGUE_DAEMON_PORT: '0',
        FUGUE_DAEMON_TOKEN: randomBytes(24).toString('hex')
      },
      {
        emitBeaconToStdout: false,
        provider: postUpdateProvider,
        autoResumeOnStartup: true,
        autoResumeDelayMs: 25
      }
    );

    const unsub = daemon.orchestrator.onEvent((ev) => {
      if (ev.agentId === agent.agentId) {
        liveEmittedEvents.push(ev);
        if (ev.payload.type === 'run.finished' && ev.payload.status === 'completed') {
          resolveAutoResumeDone(ev.runId);
        }
      }
    });

    try {
      const resumedRunId = await autoResumeDone;
      await daemon.sessionHost.waitForRun(resumedRunId);

      expect(autoResumeReqSnapshot).toBeDefined();
      // Verify ZERO `message.user` SSE events were broadcast during the system auto-resume run!
      expect(liveEmittedEvents.filter((ev) => ev.payload.type === 'message.user')).toHaveLength(0);
      expect(daemon.store.getAgent(agent.agentId)?.lifecycleState).toBe('WAITING');

      // Verify `session.getHistory` contains ZERO fake user bubbles (only the 1 real initial user message!)
      const history = daemon.store.getAgentHistory(project.projectId, agent.agentId);
      const userChatBubbles = history.messages.filter((m) => m.role === 'user');
      expect(userChatBubbles).toHaveLength(1);
      expect(userChatBubbles[0]?.text).toBe('请整理模块结构并输出重构完成报告');
      expect(
        history.messages.some((m) => m.text.includes(AUTO_RESUME_PROMPT_PREFIX))
      ).toBe(false);

      const assistantBubbles = history.messages.filter((m) => m.role === 'assistant');
      expect(
        assistantBubbles.some((m) =>
          m.text.includes('应用更新重启后已自动恢复上下文并完成重构报告输出。')
        )
      ).toBe(true);
      // Interrupted tool step from before the restart must be reconciled to 'failed' (NOT stuck in 'running')
      const interruptedStep = assistantBubbles
        .flatMap((m) => m.toolSteps ?? [])
        .find((s) => s.callId === 'call_interrupted_by_update');
      expect(interruptedStep?.status).toBe('failed');
      expect(interruptedStep?.ok).toBe(false);

      // Sub-case: interrupted WORKING agent whose tail ALREADY has an unanswered real user prompt ("继续")
      // resumes directly from that prompt without duplicating it!
      const trailingUserAgent = await daemon.orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Trailing-User-Worker',
        modelId: 'gpt-4.1',
        lifecycleState: 'WORKING'
      });
      daemon.store.replaceAgentMessages({
        projectId: project.projectId,
        agentId: trailingUserAgent.agentId,
        messages: [
          {
            id: 'trail_user_continue',
            role: 'user',
            turnIndex: 1,
            blocks: [{ type: 'text', text: '继续' }],
            createdAt: Date.now() - 2_000
          }
        ],
        runId: 'run_interrupted_send',
        modelId: 'gpt-4.1'
      });
      const trailingClaims = daemon.orchestrator.claimInterruptedAgents();
      expect(trailingClaims.map((c) => c.agent.agentId)).toEqual([trailingUserAgent.agentId]);
      const trailingResumed = await daemon.sessionHost.autoResumeInterruptedAgents(trailingClaims);
      expect(trailingResumed.resumedAgentIds).toEqual([trailingUserAgent.agentId]);
      await daemon.sessionHost.waitForRun(
        trailingResumed.runIdsByAgentId[trailingUserAgent.agentId]!
      );
      const trailingMessages = daemon.store.listAgentMessages(trailingUserAgent.agentId);
      expect(trailingMessages.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(trailingMessages[0]?.id).toBe('trail_user_continue');
    } finally {
      unsub();
      await daemon.shutdown();
    }
  });

  it('heals stale WORKING agents older than 30 minutes and resets them to WAITING without firing surprise LLM calls', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const root = await makeTempDir('ca-v052-stale-skip-');
    const dataDir = join(root, 'fugue-data-stale');
    const workspaceRoot = join(root, 'stale-repo');
    await mkdir(dataDir, { recursive: true });
    await mkdir(workspaceRoot, { recursive: true });

    const fixedNow = 1_770_000_000_000;
    const staleCreatedAt = fixedNow - (MAX_AUTO_RESUME_AGE_MS + 5 * 60 * 1_000); // 35 minutes old

    const seedStore = new OrchestratorStore(join(dataDir, 'orchestrator.sqlite'));
    const seedOrch = new LocalWorkspaceOrchestrator({ store: seedStore, now: () => staleCreatedAt });
    const project = await seedOrch.registerProject('StaleSessionRepo', workspaceRoot);
    const staleAgent = await seedOrch.createAgent({
      projectId: project.projectId,
      displayName: 'Yesterday-Worker',
      modelId: 'gpt-4.1',
      lifecycleState: 'WORKING'
    });
    const manualAskAgent = await seedOrch.createAgent({
      projectId: project.projectId,
      displayName: 'Manual-Ask-Worker',
      modelId: 'gpt-4.1',
      permissionMode: 'ask',
      lifecycleState: 'AWAITING_APPROVAL'
    });
    seedOrch.close();

    const rawDb = new DatabaseSync(join(dataDir, 'orchestrator.sqlite'));
    const ins = rawDb.prepare(
      `INSERT INTO session_messages (
         agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
         role, turn_index, blocks_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    ins.run(
      staleAgent.agentId,
      project.projectId,
      0,
      'stale_user_1',
      'run_stale_1',
      'gpt-4o-mini',
      'openai',
      'user',
      1,
      JSON.stringify([{ type: 'text', text: '35 分钟前的旧任务' }]),
      staleCreatedAt
    );
    ins.run(
      staleAgent.agentId,
      project.projectId,
      1,
      'run_stale_1_msg_assistant_1',
      'run_stale_1',
      'gpt-4o-mini',
      'openai',
      'assistant',
      1,
      JSON.stringify([
        {
          type: 'tool_call',
          callId: 'call_stale_orphan',
          toolName: 'read_file',
          args: { path: 'README.md' }
        }
      ]),
      staleCreatedAt
    );
    ins.run(
      manualAskAgent.agentId,
      project.projectId,
      0,
      'ask_user_1',
      'run_ask_1',
      'gpt-4o-mini',
      'openai',
      'user',
      1,
      JSON.stringify([{ type: 'text', text: '需要人工逐条审批的任务' }]),
      fixedNow - 5_000
    );
    rawDb.close();

    let llmCallCount = 0;
    const countingProvider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        llmCallCount += 1;
        yield { type: 'text_delta', delta: 'Should never be called!' };
        yield { type: 'done', stopReason: 'end_turn' };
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
        provider: countingProvider,
        autoResumeOnStartup: true,
        autoResumeDelayMs: 15,
        now: () => fixedNow
      }
    );

    try {
      await new Promise((r) => setTimeout(r, 75));

      // ZERO surprise LLM calls for >30m stale WORKING agent or 'ask'-mode AWAITING_APPROVAL agent!
      expect(llmCallCount).toBe(0);
      expect(daemon.store.getAgent(staleAgent.agentId)?.lifecycleState).toBe('WAITING');
      expect(daemon.store.getAgent(manualAskAgent.agentId)?.lifecycleState).toBe('WAITING');

      // Yet the stale agent's orphan tool_call IS already healed in SQLite so manual follow-up never 400s!
      const healedMsgs = daemon.store.listAgentMessages(staleAgent.agentId);
      expect(healedMsgs).toHaveLength(3);
      expect(healedMsgs[2]?.role).toBe('tool');
      expect(healedMsgs[2]?.blocks).toEqual([
        {
          type: 'tool_result',
          callId: 'call_stale_orphan',
          toolName: 'read_file',
          content: INTERRUPTED_TOOL_RESULT_CONTENT,
          isError: true
        }
      ]);
    } finally {
      await daemon.shutdown();
    }
  });
});
