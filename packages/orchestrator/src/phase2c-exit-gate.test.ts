import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { parseUnifiedDiff, toDiffHunkItem } from '@fugue/client-core';
import type {
  AgentInstanceSummary,
  EventEnvelope,
  ExecutionPermissionPolicy,
  JsonRpcResponse,
  ModelProfile,
  ModelProviderAdapter,
  ProjectWorkspace,
  ProviderStreamChunk,
  SessionSendRpcResult,
  SwarmGetSessionRpcResult,
  ToolExecutionContext,
  ToolResultContentBlock,
  WorkspaceGitDiffRpcResult,
  WorkspaceRevertDiffHunkRpcResult
} from '@fugue/protocol';
import { createCoreToolSet } from '@fugue/tools';
import { LocalDaemonGateway, type StartedDaemonGateway } from './gateway.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { AgentSessionHost } from './session-host.js';
import { OrchestratorStore } from './store.js';
import { SwarmEngine } from './swarm-engine.js';
import { GitWorktreeManager } from './worktree-manager.js';

const execFileAsync = promisify(execFile);

const TEST_MODEL: ModelProfile = {
  id: 'claude-sonnet-4-exit-gate',
  displayName: 'Claude Sonnet Exit Gate',
  provider: 'anthropic',
  dialect: 'anthropic-messages',
  maxContextWindow: 200_000,
  effectiveContextLimit: 160_000,
  maxOutputTokens: 8_192,
  capabilities: {
    tools: true,
    thinking: true,
    vision: false,
    promptCaching: true
  },
  trustDomain: 'private_local'
};

const STRICT_ASK_POLICY: ExecutionPermissionPolicy = {
  mode: 'ask',
  workspaceWritePolicy: 'ask',
  allowSafeReadOnlyShell: true,
  allowedCommandPrefixes: [],
  deniedCommandPatterns: []
};

const tempDirs: string[] = [];
const teardownStack: Array<() => Promise<void> | void> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function runGitCmd(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: 'Fugue Test',
      GIT_AUTHOR_EMAIL: 'test@fugue.local',
      GIT_COMMITTER_NAME: 'Fugue Test',
      GIT_COMMITTER_EMAIL: 'test@fugue.local'
    }
  });
  return stdout.trim();
}

async function initTempGitRepo(prefix: string, initialFiles: Record<string, string>): Promise<string> {
  const repoDir = await makeTempDir(prefix);
  await runGitCmd(repoDir, ['init', '-b', 'main']);
  await runGitCmd(repoDir, ['config', 'user.name', 'Fugue Test']);
  await runGitCmd(repoDir, ['config', 'user.email', 'test@fugue.local']);
  for (const [relPath, content] of Object.entries(initialFiles)) {
    const absPath = join(repoDir, relPath);
    await mkdir(join(absPath, '..'), { recursive: true });
    await writeFile(absPath, content, 'utf8');
  }
  await runGitCmd(repoDir, ['add', '-A']);
  await runGitCmd(repoDir, ['commit', '-m', 'chore: initial commit']);
  return repoDir;
}

let nextRpcId = 1;

async function postLoopbackRpc<TResult>(
  started: StartedDaemonGateway,
  method: string,
  params: Record<string, unknown> = {}
): Promise<JsonRpcResponse<TResult>> {
  const id = nextRpcId;
  nextRpcId += 1;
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
  return (await res.json()) as JsonRpcResponse<TResult>;
}

async function expectRpcResult<TResult>(
  started: StartedDaemonGateway,
  method: string,
  params: Record<string, unknown> = {}
): Promise<TResult> {
  const resp = await postLoopbackRpc<TResult>(started, method, params);
  if ('error' in resp) {
    throw new Error(`Unexpected RPC error for "${method}": [${resp.error.code}] ${resp.error.message}`);
  }
  return resp.result;
}

interface LoopbackDaemonStack {
  store: OrchestratorStore;
  orchestrator: LocalWorkspaceOrchestrator;
  sessionHost: AgentSessionHost;
  swarmEngine: SwarmEngine;
  worktreeManager: GitWorktreeManager;
  gateway: LocalDaemonGateway;
  started: StartedDaemonGateway;
  stop: () => Promise<void>;
}

async function startLoopbackDaemonStack(options: {
  dbPath: string;
  worktreeBaseDir: string;
  provider: ModelProviderAdapter;
  permissionPolicy?: ExecutionPermissionPolicy;
}): Promise<LoopbackDaemonStack> {
  const store = new OrchestratorStore({ dbPath: options.dbPath });
  const orchestrator = new LocalWorkspaceOrchestrator({ store });
  const worktreeManager = new GitWorktreeManager({ worktreeBaseDir: options.worktreeBaseDir });
  const policy = options.permissionPolicy ?? STRICT_ASK_POLICY;

  const sessionHost = new AgentSessionHost({
    orchestrator,
    modelRegistry: { [TEST_MODEL.id]: TEST_MODEL },
    provider: options.provider,
    baseTools: () => createCoreToolSet(),
    getPermissionPolicy: () => policy
  });
  sessionHost.attachWorktreeManager(worktreeManager);

  const swarmEngine = new SwarmEngine({
    orchestrator,
    sessionHost,
    worktreeManager,
    stallTimeoutMs: 0
  });
  sessionHost.attachSwarmEngine(swarmEngine);

  const gateway = new LocalDaemonGateway(orchestrator, {
    sessionHost,
    swarmEngine,
    worktreeManager,
    sseHeartbeatMs: 0
  });
  const started = await gateway.start();

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    await gateway.stop().catch(() => undefined);
    swarmEngine.close();
    sessionHost.close();
    orchestrator.close();
    store.close();
  };
  teardownStack.push(stop);

  return {
    store,
    orchestrator,
    sessionHost,
    swarmEngine,
    worktreeManager,
    gateway,
    started,
    stop
  };
}

afterEach(async () => {
  while (teardownStack.length > 0) {
    const fn = teardownStack.pop();
    if (fn) {
      await Promise.resolve(fn()).catch(() => undefined);
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('Phase 2C Real-Loopback Exit Gate Integration Suite', () => {
  it('1. session.send in Plan mode blocks edit_file with [PLAN_MODE_READ_ONLY], while Build mode modifies the file', async () => {
    const repoDir = await initTempGitRepo('fugue-p2c-plan-repo-', {
      'src/app.ts': 'export const version = 1;\n'
    });
    const dataDir = await makeTempDir('fugue-p2c-plan-data-');
    const targetFile = join(repoDir, 'src', 'app.ts');

    let round = 0;
    const provider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        round += 1;
        if (round === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'call_plan_1', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'src/app.ts',
              target: 'export const version = 1;',
              replacement: 'export const version = 999;'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        if (round === 2) {
          yield { type: 'text_delta', delta: 'Plan mode prevented editing src/app.ts.' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        if (round === 3) {
          yield { type: 'tool_call_start', index: 0, callId: 'call_build_1', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'src/app.ts',
              target: 'export const version = 1;',
              replacement: 'export const version = 2;'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Applied edit in Build mode.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const daemon = await startLoopbackDaemonStack({
      dbPath: join(dataDir, 'orchestrator.sqlite'),
      worktreeBaseDir: join(dataDir, 'worktrees'),
      provider
    });

    const project = await expectRpcResult<ProjectWorkspace>(daemon.started, 'project.register', {
      name: 'ExitGatePlanBuild',
      workspaceRoot: repoDir
    });
    const agent = await expectRpcResult<AgentInstanceSummary>(daemon.started, 'agent.create', {
      projectId: project.projectId,
      displayName: 'PlanBuildAgent',
      modelId: TEST_MODEL.id,
      permissionMode: 'ask'
    });

    const planApprovalEvents: EventEnvelope[] = [];
    const unsub = daemon.orchestrator.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        planApprovalEvents.push(env);
      }
    });

    const planSend = await expectRpcResult<SessionSendRpcResult>(daemon.started, 'session.send', {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Propose changes to src/app.ts without editing files.',
      executionMode: 'plan'
    });
    await daemon.sessionHost.waitForRun(planSend.runId);
    await daemon.sessionHost.waitForAgentIdle(agent.agentId);
    unsub();

    expect(planApprovalEvents).toHaveLength(0);
    expect(await readFile(targetFile, 'utf8')).toBe('export const version = 1;\n');
    const planToolBlocks = daemon.store
      .listAgentMessages(agent.agentId)
      .filter((m) => m.role === 'tool')
      .flatMap((m) =>
        m.blocks.filter((b): b is ToolResultContentBlock => b.type === 'tool_result')
      );
    const blockedEdit = planToolBlocks.find((b) => b.callId === 'call_plan_1');
    expect(blockedEdit?.isError).toBe(true);
    expect(blockedEdit?.content).toContain('[PLAN_MODE_READ_ONLY]');

    const buildSend = await expectRpcResult<SessionSendRpcResult>(daemon.started, 'session.send', {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Apply the approved edit to src/app.ts.',
      executionMode: 'build',
      permissionMode: 'full_auto'
    });
    await daemon.sessionHost.waitForRun(buildSend.runId);
    await daemon.sessionHost.waitForAgentIdle(agent.agentId);
    expect(daemon.store.getAgent(agent.agentId)?.lifecycleState).toBe('WAITING');
    expect(await readFile(targetFile, 'utf8')).toBe('export const version = 2;\n');
  });

  it('2. session.approveTool allowDirectoryScope persists across real daemon restarts and isolates sibling directories', async () => {
    const repoDir = await initTempGitRepo('fugue-p2c-dirscope-repo-', {
      'packages/app/a.ts': 'export const a = 1;\n',
      'packages/app/b.ts': 'export const b = 1;\n',
      'packages/app-secret/secret.ts': 'export const secret = 1;\n'
    });
    const dataDir = await makeTempDir('fugue-p2c-dirscope-data-');
    const dbPath = join(dataDir, 'orchestrator.sqlite');
    const worktreeBaseDir = join(dataDir, 'worktrees');

    // --- Daemon Boot #1: Approve edit inside packages/app with allowDirectoryScope ---
    let phase1Turn = 0;
    const provider1: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        phase1Turn += 1;
        if (phase1Turn === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'call_a', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'packages/app/a.ts',
              target: 'export const a = 1;',
              replacement: 'export const a = 2;'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Updated packages/app/a.ts.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const daemon1 = await startLoopbackDaemonStack({
      dbPath,
      worktreeBaseDir,
      provider: provider1
    });

    const project = await expectRpcResult<ProjectWorkspace>(daemon1.started, 'project.register', {
      name: 'ExitGateDirScope',
      workspaceRoot: repoDir
    });
    const agent = await expectRpcResult<AgentInstanceSummary>(daemon1.started, 'agent.create', {
      projectId: project.projectId,
      displayName: 'ScopedAgent',
      modelId: TEST_MODEL.id,
      permissionMode: 'ask'
    });

    const phase1Prompts: string[] = [];
    const unsub1 = daemon1.orchestrator.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        phase1Prompts.push(String(env.payload.args['path'] ?? ''));
        void postLoopbackRpc(daemon1.started, 'session.approveTool', {
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          callId: env.payload.callId,
          approved: true,
          allowDirectoryScope: 'packages/app'
        });
      }
    });

    const run1 = await expectRpcResult<SessionSendRpcResult>(daemon1.started, 'session.send', {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Edit packages/app/a.ts',
      executionMode: 'build'
    });
    await daemon1.sessionHost.waitForRun(run1.runId);
    unsub1();

    expect(phase1Prompts).toEqual(['packages/app/a.ts']);
    expect(await readFile(join(repoDir, 'packages/app/a.ts'), 'utf8')).toBe('export const a = 2;\n');

    // Full shutdown of daemon #1
    await daemon1.stop();

    // --- Daemon Boot #2: Fresh gateway + sessionHost + store on SAME SQLite DB ---
    let phase2Turn = 0;
    const provider2: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        phase2Turn += 1;
        if (phase2Turn === 1) {
          yield { type: 'tool_call_start', index: 0, callId: 'call_b', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'packages/app/b.ts',
              target: 'export const b = 1;',
              replacement: 'export const b = 2;'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        if (phase2Turn === 2) {
          yield { type: 'text_delta', delta: 'Auto-allowed edit to packages/app/b.ts.' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        if (phase2Turn === 3) {
          yield { type: 'tool_call_start', index: 0, callId: 'call_secret', toolName: 'edit_file' };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              path: 'packages/app-secret/secret.ts',
              target: 'export const secret = 1;',
              replacement: 'export const secret = 999;'
            })
          };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'Sibling directory edit was declined.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const daemon2 = await startLoopbackDaemonStack({
      dbPath,
      worktreeBaseDir,
      provider: provider2
    });

    // 2a. Edit inside granted directory (`packages/app/b.ts`) -> 0 approvals!
    const grantedDirPrompts: string[] = [];
    const unsubGranted = daemon2.orchestrator.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        grantedDirPrompts.push(String(env.payload.args['path'] ?? ''));
      }
    });

    const run2 = await expectRpcResult<SessionSendRpcResult>(daemon2.started, 'session.send', {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Edit packages/app/b.ts after restart',
      executionMode: 'build'
    });
    await daemon2.sessionHost.waitForRun(run2.runId);
    unsubGranted();

    expect(grantedDirPrompts).toHaveLength(0);
    expect(await readFile(join(repoDir, 'packages/app/b.ts'), 'utf8')).toBe('export const b = 2;\n');

    // 2b. Edit in sibling directory (`packages/app-secret/secret.ts`) -> MUST STILL PROMPT!
    const siblingPrompts: string[] = [];
    const unsubSibling = daemon2.orchestrator.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        siblingPrompts.push(String(env.payload.args['path'] ?? ''));
        void postLoopbackRpc(daemon2.started, 'session.approveTool', {
          projectId: env.projectId,
          agentId: env.agentId,
          runId: env.runId,
          callId: env.payload.callId,
          approved: false,
          feedback: 'Denied sibling directory write.'
        });
      }
    });

    const run3 = await expectRpcResult<SessionSendRpcResult>(daemon2.started, 'session.send', {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: 'Attempt edit in sibling packages/app-secret/secret.ts',
      executionMode: 'build'
    });
    await daemon2.sessionHost.waitForRun(run3.runId);
    unsubSibling();

    expect(siblingPrompts).toEqual(['packages/app-secret/secret.ts']);
    expect(await readFile(join(repoDir, 'packages/app-secret/secret.ts'), 'utf8')).toBe(
      'export const secret = 1;\n'
    );
  });

  it('3. workspace.revertDiffHunk reverts a single hunk, restores via undoToken & restoreText, and rejects path traversal', async () => {
    const initialLines = [
      'export const alpha = 1;',
      'export const line02 = 2;',
      'export const line03 = 3;',
      'export const line04 = 4;',
      'export const line05 = 5;',
      'export const line06 = 6;',
      'export const line07 = 7;',
      'export const line08 = 8;',
      'export const line09 = 9;',
      'export const line10 = 10;',
      'export const line11 = 11;',
      'export const line12 = 12;',
      'export const line13 = 13;',
      'export const line14 = 14;',
      'export const omega = 15;'
    ];
    const initialText = `${initialLines.join('\n')}\n`;

    const repoDir = await initTempGitRepo('fugue-p2c-hunk-repo-', {
      'src/multi.ts': initialText
    });
    const dataDir = await makeTempDir('fugue-p2c-hunk-data-');
    const targetFile = join(repoDir, 'src', 'multi.ts');

    const modifiedLines = [...initialLines];
    modifiedLines[0] = 'export const alpha = 100;';
    modifiedLines[14] = 'export const omega = 1500;';
    const modifiedText = `${modifiedLines.join('\n')}\n`;
    await writeFile(targetFile, modifiedText, 'utf8');

    const noopProvider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        yield { type: 'text_delta', delta: 'ok' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const daemon = await startLoopbackDaemonStack({
      dbPath: join(dataDir, 'orchestrator.sqlite'),
      worktreeBaseDir: join(dataDir, 'worktrees'),
      provider: noopProvider
    });

    const project = await expectRpcResult<ProjectWorkspace>(daemon.started, 'project.register', {
      name: 'ExitGateHunkRevert',
      workspaceRoot: repoDir
    });

    // Fetch live multi-hunk git diff via RPC and parse both hunks
    const gitDiff = await expectRpcResult<WorkspaceGitDiffRpcResult>(
      daemon.started,
      'workspace.gitDiff',
      { projectId: project.projectId }
    );
    const multiChange = gitDiff.files.find((f) => f.path === 'src/multi.ts');
    expect(multiChange).toBeDefined();
    const parsedFiles = parseUnifiedDiff(multiChange!.diff, 'src/multi.ts');
    const parsedHunks = parsedFiles[0]?.hunks ?? [];
    expect(parsedHunks.length).toBe(2);

    const hunk1Item = toDiffHunkItem(parsedHunks[0]!);
    const hunkInput = {
      header: hunk1Item.header,
      oldStart: hunk1Item.oldStart,
      oldCount: hunk1Item.oldCount,
      newStart: hunk1Item.newStart,
      newCount: hunk1Item.newCount,
      lines: hunk1Item.lines
    };

    // 3a. Revert ONLY hunk 1 -> alpha reverts to 1 while omega stays 1500
    const revert1 = await expectRpcResult<WorkspaceRevertDiffHunkRpcResult>(
      daemon.started,
      'workspace.revertDiffHunk',
      {
        projectId: project.projectId,
        filePath: 'src/multi.ts',
        hunk: hunkInput
      }
    );
    expect(revert1.ok).toBe(true);
    expect(typeof revert1.undoToken).toBe('string');
    expect(revert1.undoText).toBe(modifiedText);

    const afterRevert1 = await readFile(targetFile, 'utf8');
    expect(afterRevert1).toContain('export const alpha = 1;');
    expect(afterRevert1).toContain('export const omega = 1500;');

    // 3b. Restore via short-lived undoToken -> both hunks restored
    const undoByToken = await expectRpcResult<WorkspaceRevertDiffHunkRpcResult>(
      daemon.started,
      'workspace.revertDiffHunk',
      {
        projectId: project.projectId,
        filePath: 'src/multi.ts',
        undoToken: revert1.undoToken!
      }
    );
    expect(undoByToken.ok).toBe(true);
    expect(await readFile(targetFile, 'utf8')).toBe(modifiedText);

    // Reusing consumed token fails gracefully without modifying disk
    const reusedToken = await expectRpcResult<WorkspaceRevertDiffHunkRpcResult>(
      daemon.started,
      'workspace.revertDiffHunk',
      {
        projectId: project.projectId,
        filePath: 'src/multi.ts',
        undoToken: revert1.undoToken!
      }
    );
    expect(reusedToken.ok).toBe(false);
    expect(reusedToken.error).toMatch(/expired|does not match/i);

    // 3c. Revert hunk 1 again, then restore via stateless restoreText
    const revert2 = await expectRpcResult<WorkspaceRevertDiffHunkRpcResult>(
      daemon.started,
      'workspace.revertDiffHunk',
      {
        projectId: project.projectId,
        filePath: 'src/multi.ts',
        hunk: hunkInput
      }
    );
    expect(revert2.ok).toBe(true);
    expect(await readFile(targetFile, 'utf8')).toContain('export const alpha = 1;');

    const undoByText = await expectRpcResult<WorkspaceRevertDiffHunkRpcResult>(
      daemon.started,
      'workspace.revertDiffHunk',
      {
        projectId: project.projectId,
        filePath: 'src/multi.ts',
        restoreText: revert2.undoText!
      }
    );
    expect(undoByText.ok).toBe(true);
    expect(await readFile(targetFile, 'utf8')).toBe(modifiedText);

    // 3d. Path traversal (`../escape.txt`) MUST be strictly rejected!
    const traversalResp = await postLoopbackRpc<WorkspaceRevertDiffHunkRpcResult>(
      daemon.started,
      'workspace.revertDiffHunk',
      {
        projectId: project.projectId,
        filePath: '../escape.txt',
        hunk: hunkInput
      }
    );
    expect('error' in traversalResp).toBe(true);
    if ('error' in traversalResp) {
      expect(traversalResp.error.message).toMatch(/sandbox|outside/i);
    }
  });

  it('4. agent.updateConfig rejects dirty git_worktree -> shared_tree switch unless forceWorktreeRemoval: true is passed', async () => {
    const repoDir = await initTempGitRepo('fugue-p2c-wt-repo-', {
      'README.md': '# Worktree Safety Test\n'
    });
    const dataDir = await makeTempDir('fugue-p2c-wt-data-');

    const noopProvider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        yield { type: 'text_delta', delta: 'ok' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    const daemon = await startLoopbackDaemonStack({
      dbPath: join(dataDir, 'orchestrator.sqlite'),
      worktreeBaseDir: join(dataDir, 'worktrees'),
      provider: noopProvider
    });

    const project = await expectRpcResult<ProjectWorkspace>(daemon.started, 'project.register', {
      name: 'ExitGateWorktreeGuard',
      workspaceRoot: repoDir
    });
    const agent = await expectRpcResult<AgentInstanceSummary>(daemon.started, 'agent.create', {
      projectId: project.projectId,
      displayName: 'IsolatedWorker',
      modelId: TEST_MODEL.id,
      isolationMode: 'git_worktree'
    });

    expect(agent.isolationMode).toBe('git_worktree');
    expect(agent.worktreePath).toBeTruthy();
    const worktreePath = agent.worktreePath!;
    expect(await pathExists(worktreePath)).toBe(true);

    // Create an uncommitted dirty file inside the agent's isolated git worktree
    await writeFile(join(worktreePath, 'uncommitted.txt'), 'unsaved work\n', 'utf8');

    // Attempt switch to shared_tree WITHOUT forceWorktreeRemoval -> REJECTED!
    const blockedSwitch = await postLoopbackRpc<AgentInstanceSummary>(
      daemon.started,
      'agent.updateConfig',
      {
        agentId: agent.agentId,
        isolationMode: 'shared_tree'
      }
    );
    expect('error' in blockedSwitch).toBe(true);
    if ('error' in blockedSwitch) {
      expect(blockedSwitch.error.message).toMatch(/dirty isolated branch workspace|forceWorktreeRemoval/i);
    }
    expect(await pathExists(worktreePath)).toBe(true);
    expect(daemon.store.getAgent(agent.agentId)?.isolationMode).toBe('git_worktree');

    // Retry WITH forceWorktreeRemoval: true -> succeeds and cleans up worktree cleanly
    const forcedSwitch = await expectRpcResult<AgentInstanceSummary>(
      daemon.started,
      'agent.updateConfig',
      {
        agentId: agent.agentId,
        isolationMode: 'shared_tree',
        forceWorktreeRemoval: true
      }
    );
    expect(forcedSwitch.isolationMode).toBe('shared_tree');
    expect(forcedSwitch.worktreePath).toBeUndefined();
    expect(await pathExists(worktreePath)).toBe(false);
  });

  it('5. Swarm topology persisted via SwarmEngine survives daemon restart and is returned intact by swarm.getSession RPC', async () => {
    const repoDir = await initTempGitRepo('fugue-p2c-swarm-repo-', {
      'src/index.ts': 'export const ok = true;\n'
    });
    const dataDir = await makeTempDir('fugue-p2c-swarm-data-');
    const dbPath = join(dataDir, 'orchestrator.sqlite');
    const worktreeBaseDir = join(dataDir, 'worktrees');

    const fastProvider: ModelProviderAdapter = {
      family: 'anthropic',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        yield { type: 'text_delta', delta: 'Worker acknowledged task.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    };

    // --- Daemon Boot #1: Create coordinator + spawn 2 workers + post board message ---
    const daemon1 = await startLoopbackDaemonStack({
      dbPath,
      worktreeBaseDir,
      provider: fastProvider
    });

    const project = await expectRpcResult<ProjectWorkspace>(daemon1.started, 'project.register', {
      name: 'ExitGateSwarmRecovery',
      workspaceRoot: repoDir
    });
    const coordinator = await expectRpcResult<AgentInstanceSummary>(daemon1.started, 'agent.create', {
      projectId: project.projectId,
      displayName: 'SwarmLead',
      modelId: TEST_MODEL.id
    });

    const coordCtx: ToolExecutionContext = {
      projectId: project.projectId,
      agentId: coordinator.agentId,
      runId: 'run_swarm_lead_1',
      workspaceRoot: repoDir,
      artifactDir: join(dataDir, 'artifacts'),
      snapshotDir: join(dataDir, 'snapshots')
    };

    const coordTools = daemon1.swarmEngine.buildSwarmToolsForAgent(
      project.projectId,
      coordinator.agentId,
      {
        isSwarmMode: true,
        initialGoal: 'Verify Phase 2C swarm topology persistence across restarts'
      }
    );
    const spawnTool = coordTools.find((t) => t.definition.name === 'swarm_spawn_worker');
    expect(spawnTool).toBeDefined();

    const spawn1Res = await spawnTool!.execute(
      {
        name: 'auditor',
        roleDirective: 'Inspect daemon startup and RPC boundaries',
        brief: 'Review daemon wiring and post status.',
        modelId: TEST_MODEL.id,
        title: 'Phase 2C Exit Gate Swarm',
        goal: 'Validate persistent swarm topology over real loopback RPC'
      },
      coordCtx
    );
    expect(spawn1Res.ok).toBe(true);
    const spawn1 = JSON.parse(spawn1Res.output) as {
      swarmId: string;
      worker: { agentId: string; name: string };
    };

    const spawn2Res = await spawnTool!.execute(
      {
        name: 'verifier',
        roleDirective: 'Run integration checks',
        brief: 'Verify hunk revert and directory scope grants.',
        modelId: TEST_MODEL.id
      },
      coordCtx
    );
    expect(spawn2Res.ok).toBe(true);
    const spawn2 = JSON.parse(spawn2Res.output) as {
      swarmId: string;
      worker: { agentId: string; name: string };
    };
    expect(spawn2.swarmId).toBe(spawn1.swarmId);

    // Wait for launched worker turns to settle before posting board message & restarting
    await daemon1.sessionHost.waitForAgentIdle(spawn1.worker.agentId);
    await daemon1.sessionHost.waitForAgentIdle(spawn2.worker.agentId);

    const workerTools = daemon1.swarmEngine.buildSwarmToolsForAgent(
      project.projectId,
      spawn1.worker.agentId
    );
    const postBoardTool = workerTools.find((t) => t.definition.name === 'swarm_post_board');
    expect(postBoardTool).toBeDefined();
    const postRes = await postBoardTool!.execute(
      { content: '@coordinator [done] Audited daemon modules cleanly.' },
      { ...coordCtx, agentId: spawn1.worker.agentId, runId: 'run_auditor_1' }
    );
    expect(postRes.ok).toBe(true);
    await daemon1.sessionHost.waitForAgentIdle(coordinator.agentId);

    const beforeRestart = await expectRpcResult<SwarmGetSessionRpcResult>(
      daemon1.started,
      'swarm.getSession',
      {
        projectId: project.projectId,
        agentId: coordinator.agentId
      }
    );
    expect(beforeRestart.swarm).not.toBeNull();
    expect(beforeRestart.swarm?.workers).toHaveLength(2);

    // Stop daemon #1 completely
    await daemon1.stop();

    // --- Daemon Boot #2: Fresh gateway + SwarmEngine + store on SAME SQLite DB ---
    const daemon2 = await startLoopbackDaemonStack({
      dbPath,
      worktreeBaseDir,
      provider: fastProvider
    });

    const afterRestart = await expectRpcResult<SwarmGetSessionRpcResult>(
      daemon2.started,
      'swarm.getSession',
      {
        projectId: project.projectId,
        agentId: coordinator.agentId
      }
    );
    expect(afterRestart.swarm).not.toBeNull();
    expect(afterRestart.swarm?.swarmId).toBe(spawn1.swarmId);
    expect(afterRestart.swarm?.coordinatorAgentId).toBe(coordinator.agentId);
    expect(afterRestart.swarm?.title).toBe('Phase 2C Exit Gate Swarm');
    expect(afterRestart.swarm?.goal).toBe(
      'Verify Phase 2C swarm topology persistence across restarts'
    );
    expect(afterRestart.swarm?.status).toBe('active');
    expect(afterRestart.swarm?.workers).toHaveLength(2);
    expect(afterRestart.swarm?.workers.map((w) => w.name).sort()).toEqual(['auditor', 'verifier']);
    expect(
      afterRestart.swarm?.boardMessages.some((m) =>
        m.content.includes('Audited daemon modules cleanly.')
      )
    ).toBe(true);
  });
});
