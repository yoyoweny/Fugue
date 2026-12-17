import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentInstanceSummary,
  CanonicalMessage,
  ProjectWorkspace,
  ToolExecutionContext
} from '@fugue/protocol';
import { normalizeDirectoryScope } from '@fugue/tools';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { DIRECTORY_SCOPE_RULE_PREFIX, OrchestratorStore } from './store.js';
import { SwarmEngine, type SwarmSessionHostBridge } from './swarm-engine.js';

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeProject(projectId: string, workspaceRoot: string, createdAt = 1_700_000_000_000): ProjectWorkspace {
  return {
    projectId,
    name: `Project ${projectId}`,
    workspaceRoot,
    lastEventSeq: 0,
    createdAt
  };
}

function makeAgent(
  projectId: string,
  agentId: string,
  modelId = 'gpt-4.1',
  createdAt = 1_700_000_000_100
): AgentInstanceSummary {
  return {
    agentId,
    projectId,
    displayName: `Agent ${agentId}`,
    engineType: 'native',
    modelId,
    isolationMode: 'shared_tree',
    lifecycleState: 'WAITING',
    createdAt
  };
}

function makeMessage(index: number, text: string): CanonicalMessage {
  return {
    id: `run_1_msg_${index % 2 === 0 ? 'user' : 'assistant'}_${index}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    turnIndex: Math.floor(index / 2) + 1,
    createdAt: 1_700_000_000_000 + index * 100,
    blocks: [{ type: 'text', text }]
  };
}

function makeMockSessionHost(): {
  bridge: SwarmSessionHostBridge;
  delivered: Array<{ projectId: string; agentId: string; messageText: string }>;
  aborted: string[];
} {
  const delivered: Array<{ projectId: string; agentId: string; messageText: string }> = [];
  const aborted: string[] = [];
  const bridge: SwarmSessionHostBridge = {
    isAgentRunning() {
      return false;
    },
    async deliverSwarmMessage(projectId, agentId, messageText) {
      delivered.push({ projectId, agentId, messageText });
      return { launched: true, queued: false, runId: `run_${delivered.length}` };
    },
    async abortAgent({ agentId }) {
      aborted.push(agentId);
      return { ok: true, aborted: true };
    },
    clearAgentInbox() {
      // no-op for unit test mock
    }
  };
  return { bridge, delivered, aborted };
}

afterEach(() => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try {
      fn?.();
    } catch {
      // Best-effort cleanup
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 2B: Store O(1) incremental writes, monotonic seq, directory grants & Swarm recovery', () => {
  it('1. performs O(1) incremental message writes, single-row edits, and precise tail rewind', () => {
    const root = createTempDir('fugue-p2b-msg-');
    const dbPath = path.join(root, 'store.sqlite');
    const store1 = new OrchestratorStore({ dbPath });
    cleanups.push(() => store1.close());

    const project = store1.insertProject(makeProject('proj_inc', path.join(root, 'ws')));
    const agent = store1.insertAgent(makeAgent(project.projectId, 'agent_inc'));

    // Seed 50 messages -> 50 initial upserts
    const messages: CanonicalMessage[] = [];
    for (let i = 0; i < 50; i += 1) {
      messages.push(makeMessage(i, `Message payload #${i}`));
    }
    store1.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_seed',
      modelId: 'gpt-4.1'
    });
    expect(store1.getLastSessionWriteCount()).toBe(50);
    expect(store1.lastMessageWriteCount).toBe(50);

    // Append 1 message -> strictly O(1) single row write (zero rewrite of 50 unchanged rows)
    messages.push(makeMessage(50, 'Message payload #50 (appended)'));
    store1.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_append',
      modelId: 'gpt-4.1'
    });
    expect(store1.getLastSessionWriteCount()).toBe(1);
    expect(store1.lastMessageWriteCount).toBe(1);

    // Re-persisting identical 51 messages -> 0 SQLite writes
    store1.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_noop',
      modelId: 'gpt-4.1'
    });
    expect(store1.getLastSessionWriteCount()).toBe(0);

    // Edit 1 historical message -> strictly 1 row write
    messages[12] = makeMessage(12, 'Message payload #12 (edited)');
    store1.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages,
      runId: 'run_edit',
      modelId: 'gpt-4.1'
    });
    expect(store1.getLastSessionWriteCount()).toBe(1);

    // Single-message helper upsertAgentMessage writes only when content changes
    const editedSlot5 = makeMessage(5, 'Message payload #5 (single upsert)');
    messages[5] = editedSlot5;
    expect(
      store1.upsertAgentMessage({
        projectId: project.projectId,
        agentId: agent.agentId,
        seqOrder: 5,
        message: editedSlot5,
        modelId: 'gpt-4.1'
      })
    ).toBe(true);
    expect(store1.lastMessageWriteCount).toBe(1);
    expect(
      store1.upsertAgentMessage({
        projectId: project.projectId,
        agentId: agent.agentId,
        seqOrder: 5,
        message: editedSlot5,
        modelId: 'gpt-4.1'
      })
    ).toBe(false);
    expect(store1.lastMessageWriteCount).toBe(0);

    // Rewind from 51 down to 10 -> deletes ONLY the 41 tail slots, first 10 untouched & intact
    const rewound = messages.slice(0, 10);
    store1.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages: rewound,
      runId: 'run_rewind',
      modelId: 'gpt-4.1'
    });
    expect(store1.getLastSessionWriteCount()).toBe(41);

    store1.close();

    // Reopen fresh SQLite store -> first 10 intact, and cold-cache append writes only 1 row
    const store2 = new OrchestratorStore({ dbPath });
    cleanups.push(() => store2.close());
    const reloaded = store2.listAgentMessages(agent.agentId);
    expect(reloaded).toHaveLength(10);
    expect(reloaded[0]?.blocks).toEqual([{ type: 'text', text: 'Message payload #0' }]);
    expect(reloaded[5]?.blocks).toEqual([
      { type: 'text', text: 'Message payload #5 (single upsert)' }
    ]);
    expect(reloaded[9]?.blocks).toEqual([{ type: 'text', text: 'Message payload #9' }]);

    const extended = [...reloaded, makeMessage(10, 'Post-restart appended #10')];
    store2.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages: extended,
      runId: 'run_post_restart',
      modelId: 'gpt-4.1'
    });
    expect(store2.getLastSessionWriteCount()).toBe(1);
  });

  it('2. maintains monotonic appendEvent sequence via projects.last_event_seq across restarts without drift or gaps', () => {
    const root = createTempDir('fugue-p2b-seq-');
    const dbPath = path.join(root, 'events.sqlite');
    const workspaceRoot = path.join(root, 'ws');

    const store1 = new OrchestratorStore({ dbPath });
    cleanups.push(() => store1.close());
    const project = store1.insertProject(makeProject('proj_seq', workspaceRoot));
    const agent = store1.insertAgent(makeAgent(project.projectId, 'agent_seq'));

    const ev1 = store1.appendEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_1',
      payload: { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot }
    });
    const ev2 = store1.appendEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_1',
      payload: { type: 'message.user', messageId: 'm_1', turn: 1, text: 'hello' }
    });
    const delta3 = store1.recordEphemeralDeltaEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_1',
      payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'hi' }
    });
    const ev4 = store1.appendEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_1',
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 4 }
      }
    });

    expect([ev1.seq, ev2.seq, delta3.seq, ev4.seq]).toEqual([1, 2, 3, 4]);
    expect(store1.getLatestEventSeq(project.projectId)).toBe(4);
    expect(store1.getProject(project.projectId)?.lastEventSeq).toBe(4);

    store1.close();

    // Reopen fresh store -> counter seeds from projects.last_event_seq = 4 and advances to 5, 6
    const store2 = new OrchestratorStore({ dbPath });
    cleanups.push(() => store2.close());

    expect(store2.getLatestEventSeq(project.projectId)).toBe(4);
    expect(store2.getProject(project.projectId)?.lastEventSeq).toBe(4);

    const ev5 = store2.appendEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_2',
      payload: { type: 'run.started', modelId: 'gpt-4.1', workspaceRoot }
    });
    const ev6 = store2.appendEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: 'run_2',
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 8 }
      }
    });

    expect([ev5.seq, ev6.seq]).toEqual([5, 6]);
    expect(store2.getLatestEventSeq(project.projectId)).toBe(6);
    expect(store2.getProject(project.projectId)?.lastEventSeq).toBe(6);

    const durableSeqs = store2.listEventsSince(project.projectId, 0).map((e) => e.seq);
    expect(durableSeqs).toEqual([1, 2, 4, 5, 6]);
  });

  it('3. persists canonical dir_scope directory grants across SQLite restarts and supports clean revocation', () => {
    const root = createTempDir('fugue-p2b-grants-');
    const dbPath = path.join(root, 'grants.sqlite');
    const workspaceRoot = path.join(root, 'workspace');
    const subA = path.join(workspaceRoot, 'packages', 'api');
    const subB = path.join(workspaceRoot, 'docs');
    mkdirSync(subA, { recursive: true });
    mkdirSync(subB, { recursive: true });

    const store1 = new OrchestratorStore({ dbPath });
    cleanups.push(() => store1.close());
    const project = store1.insertProject(makeProject('proj_grants', workspaceRoot));
    const agent = store1.insertAgent(makeAgent(project.projectId, 'agent_grants'));

    store1.saveAgentSessionAllowRules(agent.agentId, ['run_shell:git']);

    const canonicalA = store1.addAgentDirectoryGrant(agent.agentId, `${subA}///`);
    const canonicalB = store1.addAgentDirectoryGrant(agent.agentId, 'docs/', workspaceRoot);
    // Idempotent duplicate add with different trailing slash
    const canonicalADup = store1.addAgentDirectoryGrant(agent.agentId, 'packages/api', workspaceRoot);

    expect(canonicalA).toBe(normalizeDirectoryScope(subA));
    expect(canonicalB).toBe(normalizeDirectoryScope(subB));
    expect(canonicalADup).toBe(canonicalA);

    expect(store1.getAgentDirectoryGrants(agent.agentId)).toEqual([canonicalA, canonicalB]);
    expect(store1.getAgentSessionAllowRules(agent.agentId)).toEqual([
      'run_shell:git',
      `${DIRECTORY_SCOPE_RULE_PREFIX}${canonicalA}`,
      `${DIRECTORY_SCOPE_RULE_PREFIX}${canonicalB}`
    ]);

    store1.close();

    // Reopen fresh SQLite store -> grants survive restart with canonical dir_scope:<path> format
    const store2 = new OrchestratorStore({ dbPath });
    cleanups.push(() => store2.close());
    expect(store2.getAgentDirectoryGrants(agent.agentId)).toEqual([canonicalA, canonicalB]);
    expect(store2.getAgentSessionAllowRules(agent.agentId)).toContain(
      `${DIRECTORY_SCOPE_RULE_PREFIX}${canonicalA}`
    );
    expect(store2.getAgentSessionAllowRules(agent.agentId)).toContain(
      `${DIRECTORY_SCOPE_RULE_PREFIX}${canonicalB}`
    );
    expect(store2.getAgentSessionAllowRules(agent.agentId)).toContain('run_shell:git');

    // Revoke one grant -> returns true, second revoke returns false, remaining rules untouched
    expect(store2.revokeAgentDirectoryGrant(agent.agentId, 'packages/api/', workspaceRoot)).toBe(
      true
    );
    expect(store2.revokeAgentDirectoryGrant(agent.agentId, subA)).toBe(false);
    store2.close();

    const store3 = new OrchestratorStore({ dbPath });
    cleanups.push(() => store3.close());
    expect(store3.getAgentDirectoryGrants(agent.agentId)).toEqual([canonicalB]);
    expect(store3.getAgentSessionAllowRules(agent.agentId)).toEqual([
      'run_shell:git',
      `${DIRECTORY_SCOPE_RULE_PREFIX}${canonicalB}`
    ]);
  });

  it('4. persists and recovers full Swarm topology, workers, models, and board history across daemon restarts', async () => {
    const root = createTempDir('fugue-p2b-swarm-');
    const dbPath = path.join(root, 'swarm.sqlite');
    const workspaceRoot = path.join(root, 'repo');
    mkdirSync(workspaceRoot, { recursive: true });

    const store1 = new OrchestratorStore({ dbPath });
    const orch1 = new LocalWorkspaceOrchestrator({ store: store1 });
    const mockHost1 = makeMockSessionHost();
    const swarm1 = new SwarmEngine({
      orchestrator: orch1,
      sessionHost: mockHost1.bridge,
      stallTimeoutMs: 0
    });
    cleanups.push(() => {
      swarm1.close();
      orch1.close();
      store1.close();
    });

    const project = await orch1.registerProject('Swarm Recovery Project', workspaceRoot);
    const coordinator = await orch1.createAgent({
      projectId: project.projectId,
      displayName: 'Lead Coordinator',
      modelId: 'gpt-4.1'
    });

    const coordCtx: ToolExecutionContext = {
      projectId: project.projectId,
      agentId: coordinator.agentId,
      runId: 'run_coord_1',
      workspaceRoot,
      artifactDir: path.join(root, 'artifacts'),
      snapshotDir: path.join(root, 'snapshots')
    };

    const coordTools = swarm1.buildSwarmToolsForAgent(project.projectId, coordinator.agentId, {
      isSwarmMode: true,
      initialGoal: 'Refactor store and swarm modules cleanly'
    });
    const spawnTool = coordTools.find((t) => t.definition.name === 'swarm_spawn_worker');
    const postTool = coordTools.find((t) => t.definition.name === 'swarm_post_board');
    expect(spawnTool).toBeDefined();
    expect(postTool).toBeDefined();

    // Spawn 2 specialized workers with distinct roles and models
    const spawn1Res = await spawnTool!.execute(
      {
        name: 'researcher',
        roleDirective: 'Audit SQLite store persistence contracts',
        brief: 'Inspect store repositories and report findings.',
        modelId: 'claude-sonnet-4-6',
        title: 'Phase 2B Refactor Swarm',
        goal: 'Split store.ts and swarm-engine.ts cleanly'
      },
      coordCtx
    );
    expect(spawn1Res.ok).toBe(true);
    const spawn1Data = JSON.parse(spawn1Res.output) as {
      swarmId: string;
      worker: { agentId: string; name: string };
    };

    const spawn2Res = await spawnTool!.execute(
      {
        name: 'builder',
        roleDirective: 'Implement swarm recovery and tests',
        brief: 'Implement topology hydration and recovery verification.',
        modelId: 'gpt-5.2'
      },
      coordCtx
    );
    expect(spawn2Res.ok).toBe(true);
    const spawn2Data = JSON.parse(spawn2Res.output) as {
      swarmId: string;
      worker: { agentId: string; name: string };
    };
    expect(spawn2Data.swarmId).toBe(spawn1Data.swarmId);

    // Worker posts an update on the shared board & completes a turn
    const workerTools = swarm1.buildSwarmToolsForAgent(
      project.projectId,
      spawn1Data.worker.agentId
    );
    const workerPostTool = workerTools.find((t) => t.definition.name === 'swarm_post_board');
    expect(workerPostTool).toBeDefined();
    const workerPostRes = await workerPostTool!.execute(
      {
        content: '@coordinator [done] Audited SQLite write paths and verified O(1) upserts.'
      },
      {
        ...coordCtx,
        agentId: spawn1Data.worker.agentId,
        runId: 'run_worker_1'
      }
    );
    expect(workerPostRes.ok).toBe(true);

    swarm1.onAgentRunCompleted({
      projectId: project.projectId,
      agentId: spawn1Data.worker.agentId,
      runId: 'run_worker_1',
      status: 'completed',
      tokensDelta: 420,
      turnsDelta: 2
    });

    // Update worker model and swarm title/goal -> must persist immediately
    const modelUpdated = swarm1.updateWorkerModel(
      spawn1Data.swarmId,
      'builder',
      'claude-opus-4-6'
    );
    expect(modelUpdated).not.toBeNull();
    const metaUpdated = swarm1.updateSwarmMetadata(spawn1Data.swarmId, {
      title: 'Phase 2B Verified Swarm',
      goal: 'Ship modular store + swarm with restart recovery'
    });
    expect(metaUpdated).not.toBeNull();

    const beforeRestart = swarm1.getSwarmSession(spawn1Data.swarmId);
    expect(beforeRestart).not.toBeNull();
    expect(beforeRestart?.workers).toHaveLength(2);
    expect(beforeRestart?.boardMessages).toHaveLength(3);

    // Simulate daemon shutdown & full cold restart on the same SQLite DB path
    swarm1.close();
    orch1.close();
    store1.close();

    const store2 = new OrchestratorStore({ dbPath });
    const orch2 = new LocalWorkspaceOrchestrator({ store: store2 });
    const mockHost2 = makeMockSessionHost();
    const swarm2 = new SwarmEngine({
      orchestrator: orch2,
      sessionHost: mockHost2.bridge,
      stallTimeoutMs: 0
    });
    cleanups.push(() => {
      swarm2.close();
      orch2.close();
      store2.close();
    });

    // BEFORE any new prompt is sent, full SwarmSessionSnapshot is already hydrated!
    expect(swarm2.hasSwarmForAgent(coordinator.agentId)).toBe(true);
    expect(swarm2.hasSwarmForAgent(spawn1Data.worker.agentId)).toBe(true);
    expect(swarm2.hasSwarmForAgent(spawn2Data.worker.agentId)).toBe(true);

    const restoredById = swarm2.getSwarmSession(spawn1Data.swarmId);
    expect(restoredById).not.toBeNull();
    expect(restoredById?.swarmId).toBe(spawn1Data.swarmId);
    expect(restoredById?.coordinatorAgentId).toBe(coordinator.agentId);
    expect(restoredById?.title).toBe('Phase 2B Verified Swarm');
    expect(restoredById?.goal).toBe('Ship modular store + swarm with restart recovery');
    expect(restoredById?.status).toBe('active');
    expect(restoredById?.boardMessages).toEqual(beforeRestart?.boardMessages);
    expect(restoredById?.workers).toHaveLength(2);

    const researcherAfter = restoredById?.workers.find((w) => w.name === 'researcher');
    const builderAfter = restoredById?.workers.find((w) => w.name === 'builder');
    expect(researcherAfter).toMatchObject({
      agentId: spawn1Data.worker.agentId,
      roleDirective: 'Audit SQLite store persistence contracts',
      modelId: 'claude-sonnet-4-6',
      state: 'waiting',
      tokensUsed: 420,
      turnsCompleted: 2
    });
    // Builder was 'working' before crash -> cleanly reconciled to 'waiting' on restart!
    expect(builderAfter).toMatchObject({
      agentId: spawn2Data.worker.agentId,
      roleDirective: 'Implement swarm recovery and tests',
      modelId: 'claude-opus-4-6',
      state: 'waiting'
    });

    // Both (projectId, agentId) lookup and project swarm listing return the hydrated topology
    const restoredByAgent = swarm2.getSwarmSession(project.projectId, coordinator.agentId);
    expect(restoredByAgent).toEqual(restoredById);
    expect(swarm2.listProjectSwarms(project.projectId)).toEqual([restoredById]);

    // Stop the swarm, restart again, and verify stopped topology persists cleanly
    await swarm2.stopAll(project.projectId, coordinator.agentId);
    swarm2.close();
    orch2.close();
    store2.close();

    const store3 = new OrchestratorStore({ dbPath });
    const orch3 = new LocalWorkspaceOrchestrator({ store: store3 });
    const mockHost3 = makeMockSessionHost();
    const swarm3 = new SwarmEngine({
      orchestrator: orch3,
      sessionHost: mockHost3.bridge,
      stallTimeoutMs: 0
    });
    cleanups.push(() => {
      swarm3.close();
      orch3.close();
      store3.close();
    });

    expect(swarm3.hasSwarmForAgent(coordinator.agentId)).toBe(false);
    const stoppedAfterRestart = swarm3.getSwarmSession(spawn1Data.swarmId);
    expect(stoppedAfterRestart?.status).toBe('stopped');
    expect(stoppedAfterRestart?.workers.every((w) => w.state === 'stopped')).toBe(true);
    expect(stoppedAfterRestart?.boardMessages.length).toBeGreaterThanOrEqual(4);
  });
});
