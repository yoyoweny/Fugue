import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AgentDeleteRpcResult,
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  EventEnvelope,
  InferenceRequest,
  JsonRpcResponse,
  KbIngestFileRpcResult,
  KnowledgeChunkHit,
  KnowledgeCollection,
  ModelProfile,
  ModelProviderAdapter,
  ProjectDeleteRpcResult,
  ProjectInspectDeleteSafetyRpcResult,
  ProviderListCredentialsRpcResult,
  ProviderModelConfigItem,
  ProviderStreamChunk,
  SandboxedTool
} from '@fugue/protocol';
import { ModelRegistry } from '@fugue/providers';
import { startLocalDaemonFromEnv, type RunningLocalDaemon } from './daemon-main.js';
import { LocalDaemonGateway } from './gateway.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { LocalProviderVault } from './provider-vault.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import { AgentSessionHost } from './session-host.js';
import { OrchestratorStore } from './store.js';
import { SwarmEngine } from './swarm-engine.js';
import { sanitizeChildProcessEnv } from './workspace-inspector.js';
import { GitWorktreeManager } from './worktree-manager.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...sanitizeChildProcessEnv(process.env),
      GIT_AUTHOR_NAME: 'Fugue Test',
      GIT_AUTHOR_EMAIL: 'test@fugue.local',
      GIT_COMMITTER_NAME: 'Fugue Test',
      GIT_COMMITTER_EMAIL: 'test@fugue.local'
    }
  });
}

function buildTestModel(
  id: string,
  trustDomain: ModelProfile['trustDomain'] = 'public_cloud',
  baseUrl?: string,
  providerId = 'openai'
): ModelProfile {
  return {
    id,
    displayName: id,
    provider: 'openai-compat',
    providerId,
    dialect: 'openai-standard',
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    maxContextWindow: 128_000,
    effectiveContextLimit: 64_000,
    maxOutputTokens: 4_096,
    capabilities: {
      tools: true,
      thinking: false,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'none'
    },
    trustDomain
  };
}

async function rpcCall<T>(
  baseUrl: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {}
): Promise<JsonRpcResponse<T>> {
  const res = await fetch(`${baseUrl}/rpc`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Origin: 'tauri://localhost'
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${method}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      method,
      params
    })
  });
  return (await res.json()) as JsonRpcResponse<T>;
}

describe('Fugue v0.5.0 Orchestrator Audit Remediations', () => {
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
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function initGitRepo(prefix = 'fugue-v050-repo-'): Promise<string> {
    const repoDir = await makeTempDir(prefix);
    await runGit(repoDir, ['init', '-b', 'main']);
    await writeFile(join(repoDir, 'README.md'), '# Fugue Test Repo\n', 'utf8');
    await runGit(repoDir, ['add', 'README.md']);
    await runGit(repoDir, ['commit', '-m', 'Initial commit']);
    return repoDir;
  }

  it('SEC-01: captures & deletes FUGUE_VAULT_KEY, FUGUE_DAEMON_TOKEN, and ELECTRON_RUN_AS_NODE from process.env on startup and scrubs child envs', async () => {
    const dataDir = await makeTempDir('fugue-v050-sec01-');
    const prevVaultKey = process.env.FUGUE_VAULT_KEY;
    const prevDaemonToken = process.env.FUGUE_DAEMON_TOKEN;
    const prevElectronNode = process.env.ELECTRON_RUN_AS_NODE;
    const prevDataDir = process.env.FUGUE_DATA_DIR;

    const testKey = randomBytes(32).toString('hex');
    const testToken = randomBytes(32).toString('hex');
    process.env.FUGUE_DATA_DIR = dataDir;
    process.env.FUGUE_VAULT_KEY = testKey;
    process.env.FUGUE_DAEMON_TOKEN = testToken;
    process.env.ELECTRON_RUN_AS_NODE = '1';

    let daemon: RunningLocalDaemon | undefined;
    try {
      daemon = await startLocalDaemonFromEnv(process.env, {
        emitBeaconToStdout: false,
        sseHeartbeatMs: 0
      });
      expect(process.env.FUGUE_VAULT_KEY).toBeUndefined();
      expect(process.env.FUGUE_DAEMON_TOKEN).toBeUndefined();
      expect(process.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect(daemon.started.token).toBe(testToken);
      expect(daemon.providerVault.isEncrypted()).toBe(true);

      const scrubbed = sanitizeChildProcessEnv({
        PATH: '/usr/bin:/bin',
        GITHUB_TOKEN: 'dev-gh-token-ok',
        FUGUE_CUSTOM_SECRET: 'secret',
        ELECTRON_FORCE_IS_PACKAGED: '1'
      });
      expect(scrubbed.FUGUE_CUSTOM_SECRET).toBeUndefined();
      expect(scrubbed.ELECTRON_FORCE_IS_PACKAGED).toBeUndefined();
      expect(scrubbed.GITHUB_TOKEN).toBe('dev-gh-token-ok');
      expect(scrubbed.PATH).toBe('/usr/bin:/bin');
    } finally {
      await daemon?.shutdown();
      if (prevVaultKey === undefined) delete process.env.FUGUE_VAULT_KEY;
      else process.env.FUGUE_VAULT_KEY = prevVaultKey;
      if (prevDaemonToken === undefined) delete process.env.FUGUE_DAEMON_TOKEN;
      else process.env.FUGUE_DAEMON_TOKEN = prevDaemonToken;
      if (prevElectronNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = prevElectronNode;
      if (prevDataDir === undefined) delete process.env.FUGUE_DATA_DIR;
      else process.env.FUGUE_DATA_DIR = prevDataDir;
    }
  });

  it('P0-02: distinguishes ready/uninitialized/locked/corrupt vault states, blocks ALL writes when locked or corrupt, and preserves original ciphertext bytes', async () => {
    const dataDir = await makeTempDir('fugue-v050-p002-');
    const vaultPath = join(dataDir, 'provider-credentials.json');
    const keyHex = randomBytes(32).toString('hex');

    // 1. Uninitialized state before any credential is written
    const emptyVault = new LocalProviderVault({
      dataDir,
      env: { FUGUE_VAULT_KEY: keyHex }
    });
    expect(emptyVault.getVaultState()).toBe('uninitialized');

    await emptyVault.setApiKey('openai-compat', 'fixture-cred-alpha-7788', {
      providerId: 'openai'
    });
    expect(emptyVault.getVaultState()).toBe('ready');
    const originalV2DiskBytes = await readFile(vaultPath, 'utf8');

    // 2. Reopen without FUGUE_VAULT_KEY -> state === 'locked', all writes throw VAULT_LOCKED, disk bytes untouched!
    const lockedVault = new LocalProviderVault({ dataDir, env: {} });
    expect(lockedVault.getVaultState()).toBe('locked');
    await expect(
      lockedVault.setApiKey('anthropic', 'fixture-cred-beta-9900', { providerId: 'anthropic' })
    ).rejects.toThrow(/VAULT_LOCKED/);
    await expect(
      lockedVault.saveProviderAccount({
        provider: 'gemini',
        providerId: 'gemini',
        apiKey: 'fixture-cred-gamma-1122'
      })
    ).rejects.toThrow(/VAULT_LOCKED/);
    await expect(lockedVault.deleteCredential('openai-compat', 'openai')).rejects.toThrow(
      /VAULT_LOCKED/
    );
    expect(await readFile(vaultPath, 'utf8')).toBe(originalV2DiskBytes);

    // Surface vaultState across provider.listCredentials / provider.credentialsStatus / provider.accounts RPCs
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());
    const gateway = new LocalDaemonGateway(orch, {
      providerVault: lockedVault,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    for (const method of [
      'provider.listCredentials',
      'provider.credentialsStatus',
      'provider.accounts'
    ]) {
      const statusRpc = await rpcCall<ProviderListCredentialsRpcResult>(
        started.baseUrl,
        started.token,
        method
      );
      expect('error' in statusRpc).toBe(false);
      if (!('error' in statusRpc)) {
        expect(statusRpc.result.vaultState).toBe('locked');
        expect(statusRpc.result.vaultError).toContain('FUGUE_VAULT_KEY');
      }
    }

    const setBlocked = await rpcCall(started.baseUrl, started.token, 'provider.setCredential', {
      provider: 'anthropic',
      providerId: 'anthropic',
      apiKey: 'fixture-cred-beta-9900'
    });
    expect('error' in setBlocked).toBe(true);
    if ('error' in setBlocked) {
      expect(setBlocked.error.message).toContain('VAULT_LOCKED');
    }
    expect(await readFile(vaultPath, 'utf8')).toBe(originalV2DiskBytes);

    // 3. Reopen WITH valid key -> original credential A decrypts intact!
    const restoredVault = new LocalProviderVault({
      dataDir,
      env: { FUGUE_VAULT_KEY: keyHex }
    });
    expect(restoredVault.getVaultState()).toBe('ready');
    expect(restoredVault.resolveRawCredential('openai-compat', 'openai')?.apiKey).toBe(
      'fixture-cred-alpha-7788'
    );

    // 4. Corrupt auth-tag -> state === 'corrupt', original file preserved untouched (never renamed away!), writes blocked with VAULT_CORRUPT
    const parsedEnvelope = JSON.parse(originalV2DiskBytes) as Record<string, unknown>;
    const corruptJson = JSON.stringify({
      ...parsedEnvelope,
      tag: Buffer.alloc(16, 0xaa).toString('base64')
    });
    await writeFile(vaultPath, corruptJson, 'utf8');

    const corruptVault = new LocalProviderVault({
      dataDir,
      env: { FUGUE_VAULT_KEY: keyHex }
    });
    expect(corruptVault.getVaultState()).toBe('corrupt');
    expect(existsSync(vaultPath)).toBe(true);
    expect(await readFile(vaultPath, 'utf8')).toBe(corruptJson);
    await expect(
      corruptVault.setApiKey('openai-compat', 'fixture-overwrite-attempt', {
        providerId: 'openai'
      })
    ).rejects.toThrow(/VAULT_CORRUPT/);
    expect(await readFile(vaultPath, 'utf8')).toBe(corruptJson);
  });

  it('P0-01: protects dirty, untracked, unmerged, and uninspectable git_worktrees on agent.delete & project.delete', async () => {
    const repoDir = await initGitRepo('fugue-v050-p001-repo-');
    const wtBaseDir = await makeTempDir('fugue-v050-p001-wt-');
    const worktreeManager = new GitWorktreeManager({ worktreeBaseDir: wtBaseDir });
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());

    const gateway = new LocalDaemonGateway(orch, {
      worktreeManager,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    const proj = await orch.registerProject('Worktree Safety Repo', repoDir);

    const createWtAgent = async (name: string): Promise<AgentInstanceSummary> => {
      const res = await rpcCall<AgentInstanceSummary>(
        started.baseUrl,
        started.token,
        'agent.create',
        {
          projectId: proj.projectId,
          displayName: name,
          engineType: 'native',
          modelId: 'gpt-4.1',
          isolationMode: 'git_worktree'
        }
      );
      if ('error' in res) {
        throw new Error(res.error.message);
      }
      return res.result;
    };

    // Agent 1: unmerged commit + modified tracked file + nested untracked file
    const agent1 = await createWtAgent('Dirty-Agent');
    const wt1 = agent1.worktreePath!;
    await writeFile(join(wt1, 'committed.ts'), 'export const committed = 1;\n', 'utf8');
    await runGit(wt1, ['add', 'committed.ts']);
    await runGit(wt1, ['commit', '-m', 'Unmerged feature commit']);
    await writeFile(join(wt1, 'README.md'), '# Modified tracked file\n', 'utf8');
    await mkdir(join(wt1, 'src', 'nested'), { recursive: true });
    await writeFile(join(wt1, 'src', 'nested', 'untracked.ts'), 'export const u = 2;\n', 'utf8');

    const safety1 = await rpcCall<AgentInspectDeleteSafetyRpcResult>(
      started.baseUrl,
      started.token,
      'agent.inspectDeleteSafety',
      { agentId: agent1.agentId }
    );
    expect('error' in safety1).toBe(false);
    if (!('error' in safety1)) {
      expect(safety1.result.safeToDelete).toBe(false);
      expect(safety1.result.dirtyFiles).toContain('README.md');
      expect(safety1.result.untrackedFiles).toContain('src/nested/untracked.ts');
      expect(safety1.result.unmergedCommitCount).toBe(1);
    }

    // Default agent.delete (prompt) MUST refuse deletion and preserve SQLite + files
    const blockedDel = await rpcCall<AgentDeleteRpcResult>(
      started.baseUrl,
      started.token,
      'agent.delete',
      { agentId: agent1.agentId }
    );
    expect('error' in blockedDel).toBe(true);
    if ('error' in blockedDel) {
      expect(blockedDel.error.message).toContain('WORKTREE_DIRTY:');
      expect(blockedDel.error.message).toContain('src/nested/untracked.ts');
    }
    expect(orch.store.getAgent(agent1.agentId)).toBeDefined();
    expect(existsSync(join(wt1, 'src', 'nested', 'untracked.ts'))).toBe(true);

    // worktreeAction: 'keep' deletes SQLite session while preserving worktree files & branch on disk!
    const keepDel = await rpcCall<AgentDeleteRpcResult>(
      started.baseUrl,
      started.token,
      'agent.delete',
      { agentId: agent1.agentId, worktreeAction: 'keep' }
    );
    expect(keepDel).toMatchObject({ result: { ok: true, agentId: agent1.agentId } });
    expect(orch.store.getAgent(agent1.agentId)).toBeUndefined();
    expect(existsSync(join(wt1, 'src', 'nested', 'untracked.ts'))).toBe(true);

    // Agent 2: broken / uninspectable .git metadata -> treated as dirty, removed only on 'discard'
    const agent2 = await createWtAgent('Uninspectable-Agent');
    const wt2 = agent2.worktreePath!;
    await writeFile(join(wt2, '.git'), 'gitdir: /nonexistent/broken-git-dir\n', 'utf8');
    const safety2 = await rpcCall<AgentInspectDeleteSafetyRpcResult>(
      started.baseUrl,
      started.token,
      'agent.inspectDeleteSafety',
      { agentId: agent2.agentId }
    );
    expect('error' in safety2).toBe(false);
    if (!('error' in safety2)) {
      expect(safety2.result.safeToDelete).toBe(false);
      expect(safety2.result.uninspectable).toBe(true);
    }
    const blockedUninspectable = await rpcCall<AgentDeleteRpcResult>(
      started.baseUrl,
      started.token,
      'agent.delete',
      { agentId: agent2.agentId }
    );
    expect('error' in blockedUninspectable).toBe(true);

    // Agent 3 (dirty) + Agent 4 (clean) under project.delete default -> keeps dirty worktree on disk while unregistering project!
    const agent3 = await createWtAgent('Proj-Dirty-Kept');
    const wt3 = agent3.worktreePath!;
    await writeFile(join(wt3, 'local-draft.ts'), 'export const draft = true;\n', 'utf8');

    const agent4 = await createWtAgent('Proj-Clean-Removed');
    const wt4 = agent4.worktreePath!;

    const projSafety = await rpcCall<ProjectInspectDeleteSafetyRpcResult>(
      started.baseUrl,
      started.token,
      'project.inspectDeleteSafety',
      { projectId: proj.projectId }
    );
    expect('error' in projSafety).toBe(false);
    if (!('error' in projSafety)) {
      expect(projSafety.result.safeToDelete).toBe(false);
      expect(projSafety.result.unsafeAgents.map((a) => a.agentId)).toContain(agent3.agentId);
      expect(projSafety.result.unsafeAgents.map((a) => a.agentId)).not.toContain(agent4.agentId);
    }

    const projDel = await rpcCall<ProjectDeleteRpcResult>(
      started.baseUrl,
      started.token,
      'project.delete',
      { projectId: proj.projectId }
    );
    expect(projDel).toMatchObject({ result: { ok: true, projectId: proj.projectId } });
    expect(orch.store.getProject(proj.projectId)).toBeUndefined();
    // Dirty worktree preserved on disk, clean worktree removed!
    expect(existsSync(join(wt3, 'local-draft.ts'))).toBe(true);
    expect(existsSync(wt4)).toBe(false);
  });

  it('P0-04 + Contracts L400: correlates concurrent send_peer_message calls strictly by dedicated runId without cross-talk and supports grant revocation', async () => {
    const wsA = await makeTempDir('fugue-v050-peer-a-');
    const wsB = await makeTempDir('fugue-v050-peer-b-');
    const model = buildTestModel('gpt-4.1');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());

    const projA = await orch.registerProject('Service Alpha', wsA);
    const projB = await orch.registerProject('Service Beta', wsB);

    const sender1 = await orch.createAgent({
      projectId: projA.projectId,
      displayName: 'Sender-1',
      modelId: model.id
    });
    const sender2 = await orch.createAgent({
      projectId: projA.projectId,
      displayName: 'Sender-2',
      modelId: model.id
    });
    const responder = await orch.createAgent({
      projectId: projA.projectId,
      displayName: 'Shared-Responder',
      modelId: model.id
    });
    const crossPeer = await orch.createAgent({
      projectId: projB.projectId,
      displayName: 'Beta-Peer',
      modelId: model.id
    });

    const sender1Outputs: Record<string, string> = {};
    const sender2Outputs: Record<string, string> = {};
    let s1Step = 0;
    let s2Step = 0;

    const providerResolver = (agent: AgentInstanceSummary): ModelProviderAdapter => ({
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        if (agent.agentId === sender1.agentId) {
          for (const m of req.messages) {
            if (m.role === 'tool') {
              for (const b of m.blocks) {
                if (b.type === 'tool_result') sender1Outputs[b.callId] = b.content;
              }
            }
          }
          s1Step += 1;
          if (s1Step === 1) {
            yield { type: 'tool_call_start', index: 0, callId: 's1_send', toolName: 'send_peer_message' };
            yield {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({
                targetAgentId: responder.agentId,
                message: 'Compute token NONCE-111'
              })
            };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          yield { type: 'text_delta', delta: 'Sender 1 complete' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        if (agent.agentId === sender2.agentId) {
          for (const m of req.messages) {
            if (m.role === 'tool') {
              for (const b of m.blocks) {
                if (b.type === 'tool_result') sender2Outputs[b.callId] = b.content;
              }
            }
          }
          s2Step += 1;
          if (s2Step === 1) {
            yield { type: 'tool_call_start', index: 0, callId: 's2_send', toolName: 'send_peer_message' };
            yield {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({
                targetAgentId: responder.agentId,
                message: 'Compute token NONCE-222'
              })
            };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          yield { type: 'text_delta', delta: 'Sender 2 complete' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }

        // Responder: inspects the LAST user message and echoes its specific NONCE after a staggered delay
        const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
        const text =
          lastUser?.blocks
            .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join('\n') ?? '';
        if (text.includes('NONCE-111')) {
          await new Promise((r) => setTimeout(r, 35));
          yield { type: 'text_delta', delta: 'REPLY-FOR-NONCE-111' };
        } else if (text.includes('NONCE-222')) {
          await new Promise((r) => setTimeout(r, 10));
          yield { type: 'text_delta', delta: 'REPLY-FOR-NONCE-222' };
        } else {
          yield { type: 'text_delta', delta: 'CROSS-PROJECT-OK' };
        }
        yield { type: 'done', stopReason: 'end_turn' };
      }
    });

    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry: { [model.id]: model },
      provider: providerResolver
    });
    cleanups.push(() => host.close());

    // Fire BOTH senders simultaneously against the SAME responder peer!
    await Promise.all([
      host.runAgent({
        projectId: projA.projectId,
        agentId: sender1.agentId,
        prompt: 'Ask responder for NONCE-111'
      }),
      host.runAgent({
        projectId: projA.projectId,
        agentId: sender2.agentId,
        prompt: 'Ask responder for NONCE-222'
      })
    ]);

    const r1 = JSON.parse(sender1Outputs['s1_send'] ?? '{}') as { reply?: string };
    const r2 = JSON.parse(sender2Outputs['s2_send'] ?? '{}') as { reply?: string };
    expect(r1.reply).toBe('REPLY-FOR-NONCE-111');
    expect(r2.reply).toBe('REPLY-FOR-NONCE-222');

    // Verify cross-project grant approval + revocation + full_auto direct allow
    let approvalCount = 0;
    const unsub = orch.onEvent((env) => {
      if (env.payload.type === 'tool.approval_required') {
        approvalCount += 1;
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

    const ok1 = await host.ensureCrossProjectPeerAccess({
      callerProjectId: projA.projectId,
      callerAgentId: sender1.agentId,
      runId: 'run-grant-1',
      targetProjectId: projB.projectId,
      targetProjectName: projB.name,
      targetAgentId: crossPeer.agentId,
      targetAgentName: crossPeer.displayName,
      toolName: 'read_peer_context'
    });
    expect(ok1.allowed).toBe(true);
    expect(approvalCount).toBe(1);

    // Cached session grant does not prompt again
    const okCached = await host.ensureCrossProjectPeerAccess({
      callerProjectId: projA.projectId,
      callerAgentId: sender1.agentId,
      runId: 'run-grant-2',
      targetProjectId: projB.projectId,
      targetProjectName: projB.name,
      targetAgentId: crossPeer.agentId,
      targetAgentName: crossPeer.displayName,
      toolName: 'send_peer_message'
    });
    expect(okCached.allowed).toBe(true);
    expect(approvalCount).toBe(1);

    // Revoking grant forces re-approval!
    host.revokePeerAccess(sender1.agentId, {
      targetProjectId: projB.projectId,
      targetAgentId: crossPeer.agentId
    });
    const okAfterRevoke = await host.ensureCrossProjectPeerAccess({
      callerProjectId: projA.projectId,
      callerAgentId: sender1.agentId,
      runId: 'run-grant-3',
      targetProjectId: projB.projectId,
      targetProjectName: projB.name,
      targetAgentId: crossPeer.agentId,
      targetAgentName: crossPeer.displayName,
      toolName: 'read_peer_context'
    });
    expect(okAfterRevoke.allowed).toBe(true);
    expect(approvalCount).toBe(2);

    // full_auto bypasses interactive prompt directly
    orch.updateAgentConfig({ agentId: sender2.agentId, permissionMode: 'full_auto' });
    const okFullAuto = await host.ensureCrossProjectPeerAccess({
      callerProjectId: projA.projectId,
      callerAgentId: sender2.agentId,
      runId: 'run-grant-full',
      targetProjectId: projB.projectId,
      targetProjectName: projB.name,
      targetAgentId: crossPeer.agentId,
      targetAgentName: crossPeer.displayName,
      toolName: 'send_peer_message'
    });
    expect(okFullAuto.allowed).toBe(true);
    expect(approvalCount).toBe(2);
    unsub();
  });

  it('P0-05: transactionally migrates legacy event_log-only assistant replies into session_messages BEFORE pruning > 1,000 message.delta rows across two restarts', async () => {
    const dir = await makeTempDir('fugue-v050-p005-');
    const wsA = await makeTempDir('fugue-v050-p005-a-');
    const wsB = await makeTempDir('fugue-v050-p005-b-');
    const dbPath = join(dir, 'legacy-upgrade.sqlite');

    // Seed pre-upgrade state: Project A has 1 legacy event_log-only Q&A (1 delta), Project B has 1,000 deltas = 1,001 total deltas
    const seedStore = new OrchestratorStore(dbPath);
    seedStore.insertProject({
      projectId: 'proj-legacy-a',
      name: 'Legacy Project A',
      workspaceRoot: wsA,
      createdAt: 1_000
    });
    seedStore.insertProject({
      projectId: 'proj-legacy-b',
      name: 'Legacy Project B',
      workspaceRoot: wsB,
      createdAt: 1_001
    });
    seedStore.insertAgent({
      agentId: 'ag-legacy-a',
      projectId: 'proj-legacy-a',
      displayName: 'Legacy A',
      engineType: 'native',
      modelId: 'gpt-4.1',
      lifecycleState: 'WAITING',
      isolationMode: 'shared_tree',
      createdAt: 1_000
    });
    seedStore.insertAgent({
      agentId: 'ag-legacy-b',
      projectId: 'proj-legacy-b',
      displayName: 'Legacy B',
      engineType: 'native',
      modelId: 'gpt-4.1',
      lifecycleState: 'WAITING',
      isolationMode: 'shared_tree',
      createdAt: 1_001
    });

    const zeroUsage = {
      inputTokens: 12,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 18
    };

    // Project A: oldest rows in event_log, ZERO rows in session_messages!
    seedStore.appendEvent({
      projectId: 'proj-legacy-a',
      agentId: 'ag-legacy-a',
      runId: 'run-legacy-a1',
      payload: {
        type: 'message.user',
        turn: 1,
        messageId: 'msg-legacy-u1',
        text: 'What is our disaster recovery RPO?'
      }
    });
    seedStore.appendEvent({
      projectId: 'proj-legacy-a',
      agentId: 'ag-legacy-a',
      runId: 'run-legacy-a1',
      payload: {
        type: 'message.delta',
        turn: 1,
        channel: 'text',
        delta: 'Disaster recovery RPO is strictly 5 minutes.'
      }
    });
    seedStore.appendEvent({
      projectId: 'proj-legacy-a',
      agentId: 'ag-legacy-a',
      runId: 'run-legacy-a1',
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });

    // Project B: 1,000 newer message.delta rows pushing total deltas to 1,001 (> 1,000 retention!)
    seedStore.appendEvent({
      projectId: 'proj-legacy-b',
      agentId: 'ag-legacy-b',
      runId: 'run-legacy-b1',
      payload: {
        type: 'message.user',
        turn: 1,
        messageId: 'msg-legacy-b-u1',
        text: 'Generate long output'
      }
    });
    for (let i = 0; i < 1_000; i += 1) {
      seedStore.appendEvent({
        projectId: 'proj-legacy-b',
        agentId: 'ag-legacy-b',
        runId: 'run-legacy-b1',
        payload: {
          type: 'message.delta',
          turn: 1,
          channel: 'text',
          delta: `chunk-${i} `
        }
      });
    }
    seedStore.appendEvent({
      projectId: 'proj-legacy-b',
      agentId: 'ag-legacy-b',
      runId: 'run-legacy-b1',
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });
    expect(seedStore.listAgentMessages('ag-legacy-a')).toHaveLength(0);
    seedStore.close();

    // Restart #1: migrates legacy runs into session_messages FIRST, verifies row counts, THEN prunes oldest delta!
    const restart1 = new OrchestratorStore(dbPath);
    expect(restart1.listAgentMessages('ag-legacy-a')).toHaveLength(2);
    const history1 = restart1.getAgentHistory('proj-legacy-a', 'ag-legacy-a');
    expect(history1.messages).toHaveLength(2);
    expect(history1.messages[0]?.text).toBe('What is our disaster recovery RPO?');
    expect(history1.messages[1]?.text).toBe('Disaster recovery RPO is strictly 5 minutes.');
    restart1.close();

    // Restart #2: Project A's reply still survives 100% intact even though its legacy message.delta was pruned on Restart #1!
    const restart2 = new OrchestratorStore(dbPath);
    const history2 = restart2.getAgentHistory('proj-legacy-a', 'ag-legacy-a');
    expect(history2.messages).toHaveLength(2);
    expect(history2.messages[1]?.text).toBe('Disaster recovery RPO is strictly 5 minutes.');
    restart2.close();
  });

  it('SEC-03 + P1-18: enforces registered workspace sandbox & sensitive-file blocklist on kb.ingestFile and supports lineage v1->v2 supersession + SHA-256 retry dedupe', async () => {
    const dataDir = await makeTempDir('fugue-v050-sec03-data-');
    const workspaceDir = await makeTempDir('fugue-v050-sec03-ws-');
    const outsideDir = await makeTempDir('fugue-v050-sec03-out-');

    const daemon = await startLocalDaemonFromEnv(
      {
        FUGUE_DATA_DIR: dataDir,
        FUGUE_VAULT_KEY: randomBytes(32).toString('hex')
      },
      { emitBeaconToStdout: false, sseHeartbeatMs: 0 }
    );
    cleanups.push(() => daemon.shutdown());

    const projRes = await rpcCall<{ projectId: string }>(
      daemon.started.baseUrl,
      daemon.started.token,
      'project.register',
      { name: 'KB Sandbox Project', workspaceRoot: workspaceDir }
    );
    if ('error' in projRes) throw new Error(projRes.error.message);

    const colRes = await rpcCall<KnowledgeCollection>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.createCollection',
      { name: 'Architecture Handbook', scope: 'global', defaultTier: 'internal' }
    );
    if ('error' in colRes) throw new Error(colRes.error.message);
    const collectionId = colRes.result.collectionId;

    // 1. SEC-03: Outside-workspace filePath MUST be rejected!
    const outsideFile = join(outsideDir, 'external-notes.md');
    await writeFile(
      outsideFile,
      '# External Notes\nShould not be readable via raw filePath.\n',
      'utf8'
    );
    const outsideBlocked = await rpcCall<KbIngestFileRpcResult>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.ingestFile',
      { collectionId, filePath: outsideFile, fileName: 'external-notes.md' }
    );
    expect('error' in outsideBlocked).toBe(true);
    if ('error' in outsideBlocked) {
      expect(outsideBlocked.error.message).toContain('SEC_SANDBOX_VIOLATION');
    }

    // 2. SEC-03: Sensitive files inside workspace (.env, *.sqlite, id_rsa) MUST ALSO be rejected!
    const envFile = join(workspaceDir, '.env.production');
    await writeFile(envFile, 'DB_PASS=placeholder\n', 'utf8');
    const envBlocked = await rpcCall<KbIngestFileRpcResult>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.ingestFile',
      { collectionId, filePath: envFile, fileName: '.env.production' }
    );
    expect('error' in envBlocked).toBe(true);
    if ('error' in envBlocked) {
      expect(envBlocked.error.message).toContain('SEC_BLOCKED_FILE');
    }

    // 3. P1-18: In-workspace file v1 -> retry dedupe -> v2 supersession -> asOfDate historical search
    const specFile = join(workspaceDir, 'api-policy.md');
    await writeFile(
      specFile,
      '# API Rate Policy\nLegacy quota limit is 120 requests per minute under v1.\n',
      'utf8'
    );

    const v1Res = await rpcCall<KbIngestFileRpcResult>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.ingestFile',
      {
        collectionId,
        filePath: specFile,
        fileName: 'api-policy.md',
        lineageId: 'lin-api-policy',
        version: 'v1',
        effectiveFrom: '2026-01-01'
      }
    );
    expect('error' in v1Res).toBe(false);
    if ('error' in v1Res) throw new Error(v1Res.error.message);
    expect(v1Res.result.status).toBe('ingested');

    // Retry identical content with bumped version -> SHA-256 digest deduplicates as skipped_unchanged!
    const retryRes = await rpcCall<KbIngestFileRpcResult>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.ingestFile',
      {
        collectionId,
        filePath: specFile,
        fileName: 'api-policy.md',
        lineageId: 'lin-api-policy',
        version: 'v2',
        effectiveFrom: '2026-06-01'
      }
    );
    expect('error' in retryRes).toBe(false);
    if (!('error' in retryRes)) {
      expect(retryRes.result.status).toBe('skipped_unchanged');
      expect(retryRes.result.doc.docId).toBe(v1Res.result.doc.docId);
    }

    // Revised content via contentBase64 (outside workspace picker flow) -> supersedes v1!
    const v2Content =
      '# API Rate Policy\nUpgraded quota limit is 900 requests per minute under v2.\n';
    const v2Res = await rpcCall<KbIngestFileRpcResult>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.ingestFile',
      {
        collectionId,
        fileName: 'api-policy.md',
        contentBase64: Buffer.from(v2Content, 'utf8').toString('base64'),
        lineageId: 'lin-api-policy',
        version: 'v2',
        effectiveFrom: '2026-06-01'
      }
    );
    expect('error' in v2Res).toBe(false);
    if (!('error' in v2Res)) {
      expect(v2Res.result.status).toBe('ingested');
      expect(v2Res.result.supersededDocId).toBe(v1Res.result.doc.docId);
    }

    // Historical query asOfDate=2026-03-01 returns v1 ("120 requests"), while active query returns v2 ("900 requests")!
    const histHits = await rpcCall<KnowledgeChunkHit[]>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.search',
      {
        projectId: projRes.result.projectId,
        query: 'API Rate Policy quota limit requests per minute',
        asOfDate: '2026-03-01'
      }
    );
    expect('error' in histHits).toBe(false);
    if (!('error' in histHits)) {
      expect(histHits.result[0]?.citation.version).toBe('v1');
      expect(histHits.result[0]?.content).toContain('120 requests');
    }

    const activeHits = await rpcCall<KnowledgeChunkHit[]>(
      daemon.started.baseUrl,
      daemon.started.token,
      'kb.search',
      {
        projectId: projRes.result.projectId,
        query: 'API Rate Policy quota limit requests per minute'
      }
    );
    expect('error' in activeHits).toBe(false);
    if (!('error' in activeHits)) {
      expect(activeHits.result[0]?.citation.version).toBe('v2');
      expect(activeHits.result[0]?.content).toContain('900 requests');
    }
  });

  it('ARCH-01 / P1-13: replays missed durable events across all projects on GET /events?scope=all via X-Fugue-Project-Cursors and deduplicates live events', async () => {
    const ws1 = await makeTempDir('fugue-v050-sse-1-');
    const ws2 = await makeTempDir('fugue-v050-sse-2-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());

    const p1 = await orch.registerProject('SSE Project 1', ws1);
    const p2 = await orch.registerProject('SSE Project 2', ws2);
    const a1 = await orch.createAgent({
      projectId: p1.projectId,
      displayName: 'SSE-A1',
      modelId: 'gpt-4.1'
    });
    const a2 = await orch.createAgent({
      projectId: p2.projectId,
      displayName: 'SSE-A2',
      modelId: 'gpt-4.1'
    });

    const p1CursorBeforeDrop = orch.getLatestEventSeq(p1.projectId);
    const p2CursorBeforeDrop = orch.getLatestEventSeq(p2.projectId);
    const zeroUsage = {
      inputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 5
    };

    // Emit durable events while client is "offline"
    const missedApproval = orch.store.appendEvent({
      projectId: p1.projectId,
      agentId: a1.agentId,
      runId: 'run-offline-1',
      timestamp: 20_001,
      payload: {
        type: 'tool.approval_required',
        callId: 'call-offline-1',
        toolName: 'run_shell',
        args: { command: 'echo hello' }
      }
    });
    const missedFinish = orch.store.appendEvent({
      projectId: p2.projectId,
      agentId: a2.agentId,
      runId: 'run-offline-2',
      timestamp: 20_002,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });

    const gateway = new LocalDaemonGateway(orch, { sseHeartbeatMs: 0 });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    const abortCtrl = new AbortController();
    cleanups.push(() => abortCtrl.abort());

    const res = await fetch(`${started.baseUrl}/events?scope=all&clientId=test-reconnect-client`, {
      headers: {
        Authorization: `Bearer ${started.token}`,
        Accept: 'text/event-stream',
        'X-Fugue-Project-Cursors': JSON.stringify({
          [p1.projectId]: p1CursorBeforeDrop,
          [p2.projectId]: p2CursorBeforeDrop
        })
      },
      signal: abortCtrl.signal
    });
    expect(res.status).toBe(200);

    // Also emit a live event right after reconnecting
    const liveEvent = orch.recordEvent({
      projectId: p1.projectId,
      agentId: a1.agentId,
      runId: 'run-offline-1',
      timestamp: 20_003,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });

    const reader = res.body!.getReader();
    const decoder = new TextDecoder('utf-8');
    const received: EventEnvelope[] = [];
    let rawBuf = '';

    while (received.length < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      rawBuf += decoder.decode(value, { stream: true });
      const blocks = rawBuf.split('\n\n');
      rawBuf = blocks.pop() ?? '';
      for (const block of blocks) {
        const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
        if (dataLine) {
          received.push(JSON.parse(dataLine.slice(6)) as EventEnvelope);
        }
      }
    }
    abortCtrl.abort();
    await reader.cancel().catch(() => undefined);

    expect(received.map((e) => `${e.projectId}:${e.seq}:${e.payload.type}`)).toEqual([
      `${p1.projectId}:${missedApproval.seq}:tool.approval_required`,
      `${p2.projectId}:${missedFinish.seq}:run.finished`,
      `${p1.projectId}:${liveEvent.seq}:run.finished`
    ]);
  });

  it('v0.6.2: GET /events?scope=all with partial X-Fugue-Project-Cursors replays ONLY explicitly listed projects, skips historical events (e.g. stale __general__ ui.open_url), and streams new live events for all projects', async () => {
    const ws1 = await makeTempDir('fugue-v062-sse-p1-');
    const ws2 = await makeTempDir('fugue-v062-sse-p2-');
    const generalWs = await makeTempDir('fugue-v062-sse-gen-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());

    await orch.ensureGeneralWorkspace(generalWs);
    const p1 = await orch.registerProject('ColdStart Active Project', ws1);
    const p2 = await orch.registerProject('ColdStart Inactive Project', ws2);
    const generalAgent = await orch.createAgent({
      projectId: '__general__',
      displayName: 'Standalone Chat',
      modelId: 'gpt-4.1'
    });
    const a1 = await orch.createAgent({
      projectId: p1.projectId,
      displayName: 'Active-A1',
      modelId: 'gpt-4.1'
    });
    const a2 = await orch.createAgent({
      projectId: p2.projectId,
      displayName: 'Inactive-A2',
      modelId: 'gpt-4.1'
    });

    const zeroUsage = {
      inputTokens: 8,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 4
    };

    // Historical stale event in __general__ (the exact cold-start YouTube open_url bug!)
    orch.store.appendEvent({
      projectId: '__general__',
      agentId: generalAgent.agentId,
      runId: 'run-old-youtube',
      timestamp: 10_000,
      payload: {
        type: 'ui.open_url',
        url: 'https://www.youtube.com/',
        target: 'external_browser'
      }
    });
    // Historical event in unmentioned p2
    orch.store.appendEvent({
      projectId: p2.projectId,
      agentId: a2.agentId,
      runId: 'run-old-p2',
      timestamp: 10_050,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });

    // Establish p1 cursor, then emit 1 missed event on p1
    const p1Cursor = orch.getLatestEventSeq(p1.projectId);
    const p1Missed = orch.store.appendEvent({
      projectId: p1.projectId,
      agentId: a1.agentId,
      runId: 'run-p1-missed',
      timestamp: 11_000,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });

    // Verify lastEventSeq is populated on store.getProject & store.listProjects
    expect(orch.store.getProject('__general__')?.lastEventSeq).toBe(1);
    expect(orch.store.getProject(p1.projectId)?.lastEventSeq).toBe(p1Missed.seq);
    expect(orch.store.getProject(p2.projectId)?.lastEventSeq).toBe(1);
    const listedByStore = orch.store.listProjects();
    expect(listedByStore.find((p) => p.projectId === p1.projectId)?.lastEventSeq).toBe(
      p1Missed.seq
    );

    const gateway = new LocalDaemonGateway(orch, { sseHeartbeatMs: 0 });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    const abortCtrl = new AbortController();
    cleanups.push(() => abortCtrl.abort());

    // Cold-start client passes cursor ONLY for active project p1 (omitting p2 & __general__)
    const res = await fetch(`${started.baseUrl}/events?scope=all&clientId=v062-cold-start`, {
      headers: {
        Authorization: `Bearer ${started.token}`,
        Accept: 'text/event-stream',
        'X-Fugue-Project-Cursors': JSON.stringify({
          [p1.projectId]: p1Cursor
        })
      },
      signal: abortCtrl.signal
    });
    expect(res.status).toBe(200);

    // Emit fresh live events on p2 and __general__ AFTER connecting
    const liveP2 = orch.recordEvent({
      projectId: p2.projectId,
      agentId: a2.agentId,
      runId: 'run-live-p2',
      timestamp: 30_001,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });
    const liveGeneral = orch.recordEvent({
      projectId: '__general__',
      agentId: generalAgent.agentId,
      runId: 'run-live-general',
      timestamp: 30_002,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: zeroUsage
      }
    });

    const reader = res.body!.getReader();
    const decoder = new TextDecoder('utf-8');
    const received: EventEnvelope[] = [];
    let rawBuf = '';

    while (received.length < 3) {
      const { value, done } = await reader.read();
      if (done) break;
      rawBuf += decoder.decode(value, { stream: true });
      const blocks = rawBuf.split('\n\n');
      rawBuf = blocks.pop() ?? '';
      for (const block of blocks) {
        const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
        if (dataLine) {
          received.push(JSON.parse(dataLine.slice(6)) as EventEnvelope);
        }
      }
    }
    abortCtrl.abort();
    await reader.cancel().catch(() => undefined);

    // Zero historical __general__ ui.open_url or old p2 events — only p1 missed + fresh live events!
    expect(received.some((e) => e.payload.type === 'ui.open_url')).toBe(false);
    expect(received.map((e) => `${e.projectId}:${e.seq}:${e.payload.type}`)).toEqual([
      `${p1.projectId}:${p1Missed.seq}:run.finished`,
      `${p2.projectId}:${liveP2.seq}:run.finished`,
      `__general__:${liveGeneral.seq}:run.finished`
    ]);
  });

  it('P1-08: agent.fork includes through final assistant turn of a multi-tool merged runId and provisions a sibling git_worktree from source HEAD', async () => {
    const repoDir = await initGitRepo('fugue-v050-p108-repo-');
    const wtBaseDir = await makeTempDir('fugue-v050-p108-wt-');
    const worktreeManager = new GitWorktreeManager({ worktreeBaseDir: wtBaseDir });
    const model = buildTestModel('gpt-4.1');

    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());
    const proj = await orch.registerProject('Fork Worktree Repo', repoDir);

    const wt1 = await worktreeManager.createWorktree({
      projectId: proj.projectId,
      workspaceRoot: repoDir,
      alias: 'source-agent'
    });
    // Commit a new file ONLY in source agent's worktree HEAD (not on main!)
    await writeFile(join(wt1.worktreePath, 'only-in-source-wt.ts'), 'export const v = 42;\n', 'utf8');
    await runGit(wt1.worktreePath, ['add', 'only-in-source-wt.ts']);
    await runGit(wt1.worktreePath, ['commit', '-m', 'Source worktree commit']);

    const sourceAgent = await orch.createAgent({
      projectId: proj.projectId,
      displayName: 'Source Agent',
      modelId: model.id,
      isolationMode: 'git_worktree',
      worktreePath: wt1.worktreePath,
      worktreeBranch: wt1.branchName,
      baseBranch: 'main'
    });

    const echoTool: SandboxedTool = {
      definition: {
        name: 'inspect_status',
        description: 'Returns status string',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute() {
        return { ok: true, output: 'STATUS_GREEN_99' };
      }
    };

    let turnCounter = 0;
    const host = new AgentSessionHost({
      orchestrator: orch,
      worktreeManager,
      modelRegistry: { [model.id]: model },
      baseTools: [echoTool],
      provider: {
        family: 'openai-compat',
        async *streamInference(): AsyncIterable<ProviderStreamChunk> {
          turnCounter += 1;
          if (turnCounter === 1) {
            yield { type: 'text_delta', delta: 'Let me inspect status first.' };
            yield { type: 'tool_call_start', index: 0, callId: 'call_st_1', toolName: 'inspect_status' };
            yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          yield {
            type: 'text_delta',
            delta: 'Final synthesized answer after tool call: STATUS_GREEN_99.'
          };
          yield { type: 'done', stopReason: 'end_turn' };
        }
      }
    });
    cleanups.push(() => host.close());

    await host.runAgent({
      projectId: proj.projectId,
      agentId: sourceAgent.agentId,
      runId: 'run-multi-tool-1',
      prompt: 'Inspect status and summarize.'
    });

    // Stored messages for run-multi-tool-1: [0] user, [1] assistant (turn 1 + tool_call), [2] tool (tool_result), [3] assistant (turn 2 final answer)
    const stored = orch.store.listAgentMessages(sourceAgent.agentId);
    expect(stored).toHaveLength(4);
    const firstAssistantBubbleId = stored[1]!.id;

    // Fork passing ONLY the first assistant message ID (as UI merged bubbles previously held):
    // MUST include through stored[3] (final assistant turn of run-multi-tool-1) AND create a sibling git_worktree from source HEAD!
    const forked = await host.forkAgent({
      agentId: sourceAgent.agentId,
      upToMessageId: firstAssistantBubbleId
    });

    expect(forked.isolationMode).toBe('git_worktree');
    expect(forked.worktreePath).toBeTruthy();
    expect(forked.worktreePath).not.toBe(sourceAgent.worktreePath);
    // Sibling worktree branched from source worktree HEAD contains only-in-source-wt.ts!
    expect(existsSync(join(forked.worktreePath!, 'only-in-source-wt.ts'))).toBe(true);

    const forkedMessages = orch.store.listAgentMessages(forked.agentId);
    expect(forkedMessages).toHaveLength(4);
    const finalForkBlock = forkedMessages[3]?.blocks.find((b) => b.type === 'text');
    expect(finalForkBlock && finalForkBlock.type === 'text' ? finalForkBlock.text : '').toContain(
      'Final synthesized answer after tool call: STATUS_GREEN_99.'
    );
  });

  it('P1-09: validates rewindToMessage target BEFORE aborting/clearing state and persists post-rewind prompt before model init so restart preserves retry context', async () => {
    const dir = await makeTempDir('fugue-v050-p109-');
    const ws = await makeTempDir('fugue-v050-p109-ws-');
    const dbPath = join(dir, 'p109.sqlite');
    const model = buildTestModel('gpt-4.1');

    const store1 = new OrchestratorStore(dbPath);
    const orch1 = new LocalWorkspaceOrchestrator({ store: store1 });
    const proj = await orch1.registerProject('Rewind Safety', ws);
    const agent = await orch1.createAgent({
      projectId: proj.projectId,
      displayName: 'Rewind-Agent',
      modelId: model.id
    });

    let shouldFailProvider = false;
    const host1 = new AgentSessionHost({
      orchestrator: orch1,
      modelRegistry: { [model.id]: model },
      provider: () => {
        if (shouldFailProvider) {
          throw new Error('Simulated missing API key after rewind');
        }
        return {
          family: 'openai-compat',
          async *streamInference(): AsyncIterable<ProviderStreamChunk> {
            yield { type: 'text_delta', delta: 'First answer.' };
            yield { type: 'done', stopReason: 'end_turn' };
          }
        };
      }
    });

    await host1.runAgent({
      projectId: proj.projectId,
      agentId: agent.agentId,
      prompt: 'Original prompt 1'
    });

    const msgs = store1.listAgentMessages(agent.agentId);
    expect(msgs).toHaveLength(2);
    const userMsgId = msgs[0]!.id;
    const assistantMsgId = msgs[1]!.id;

    // Attempting rewindToMessage on an invalid ID or assistant message MUST fail preflight without losing history!
    await expect(
      host1.rewindToMessage({ agentId: agent.agentId, messageId: 'nonexistent-msg-id' })
    ).rejects.toThrow(/not found/i);
    await expect(
      host1.rewindToMessage({ agentId: agent.agentId, messageId: assistantMsgId })
    ).rejects.toThrow(/not a user message|requires a user message/i);
    expect(store1.listAgentMessages(agent.agentId)).toHaveLength(2);

    // Valid rewind to user message truncates cleanly
    const rewound = await host1.rewindToMessage({
      agentId: agent.agentId,
      messageId: userMsgId
    });
    expect(rewound.rewoundText).toBe('Original prompt 1');
    expect(store1.listAgentMessages(agent.agentId)).toHaveLength(0);

    // Send edited prompt while provider resolution throws BEFORE streaming begins!
    shouldFailProvider = true;
    await host1.sendPrompt({
      projectId: proj.projectId,
      agentId: agent.agentId,
      prompt: 'Edited prompt after rewind'
    });
    // Wait briefly for background run failure to settle
    await new Promise((r) => setTimeout(r, 40));

    host1.close();
    orch1.close();

    // Restart OrchestratorStore from disk: BOTH the user prompt AND the error item survive across daemon restart!
    const store2 = new OrchestratorStore(dbPath);
    cleanups.push(() => store2.close());
    const historyAfterRestart = store2.getAgentHistory(proj.projectId, agent.agentId);
    expect(
      historyAfterRestart.messages.some(
        (m) => m.role === 'user' && m.text === 'Edited prompt after rewind'
      )
    ).toBe(true);
    expect(
      historyAfterRestart.messages.some(
        (m) =>
          m.kind === 'error' &&
          (m.text.includes('Simulated missing API key') ||
            (m.errorDetail ?? '').includes('Simulated missing API key'))
      )
    ).toBe(true);
  });

  it('P1-12: SwarmEngine.stopAll barrier aborts in-flight createWorktree provisioning with zero late worker assignments and rejects failed worktree creation without silent fallback', async () => {
    const repoDir = await initGitRepo('fugue-v050-p112-repo-');
    const plainDir = await makeTempDir('fugue-v050-p112-plain-');
    const wtBaseDir = await makeTempDir('fugue-v050-p112-wt-');
    const model = buildTestModel('gpt-4.1');

    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());
    const gitProj = await orch.registerProject('Swarm Git Repo', repoDir);
    const plainProj = await orch.registerProject('Swarm Non-Git Dir', plainDir);

    const coordGit = await orch.createAgent({
      projectId: gitProj.projectId,
      displayName: 'Coord-Git',
      modelId: model.id
    });
    const coordPlain = await orch.createAgent({
      projectId: plainProj.projectId,
      displayName: 'Coord-Plain',
      modelId: model.id
    });

    const realWtManager = new GitWorktreeManager({ worktreeBaseDir: wtBaseDir });
    let releaseWorktreeGate!: () => void;
    const worktreeGate = new Promise<void>((r) => {
      releaseWorktreeGate = r;
    });
    let notifyInsideCreateWt!: () => void;
    const enteredCreateWt = new Promise<void>((r) => {
      notifyInsideCreateWt = r;
    });

    const gatedWtManager = {
      async createWorktree(params: Parameters<GitWorktreeManager['createWorktree']>[0]) {
        if (params.projectId === gitProj.projectId) {
          notifyInsideCreateWt();
          await worktreeGate;
        }
        return realWtManager.createWorktree(params);
      },
      async removeWorktree(params: Parameters<GitWorktreeManager['removeWorktree']>[0]) {
        return realWtManager.removeWorktree(params);
      }
    } as unknown as GitWorktreeManager;

    const dispatchedPrompts: Array<{ agentId: string; prompt: string }> = [];
    const swarmEngine = new SwarmEngine({
      orchestrator: orch,
      worktreeManager: gatedWtManager,
      sessionHost: {
        isAgentRunning() {
          return false;
        },
        async deliverSwarmMessage(_projectId, agentId, messageText) {
          dispatchedPrompts.push({ agentId, prompt: messageText });
          return {
            launched: true,
            queued: false,
            runId: 'run-worker'
          };
        },
        async abortAgent() {
          return { ok: true, aborted: true };
        },
        clearAgentInbox() {
          // no-op in mock
        }
      }
    });
    cleanups.push(() => swarmEngine.close());

    const toolCtx = {
      projectId: gitProj.projectId,
      agentId: coordGit.agentId,
      runId: 'run-coord-1',
      workspaceRoot: repoDir,
      artifactDir: wtBaseDir,
      snapshotDir: wtBaseDir
    };

    // 1. Start spawning a worktree worker, pause inside createWorktree, trigger stopAll, then release createWorktree!
    const toolsGit = swarmEngine.buildSwarmToolsForAgent(gitProj.projectId, coordGit.agentId, {
      isSwarmMode: true
    });
    const spawnToolGit = toolsGit.find((t) => t.definition.name === 'swarm_spawn_worker')!;
    const spawnPromise = spawnToolGit.execute(
      {
        name: 'late-worker',
        roleDirective: 'Edit files',
        brief: 'Should be cancelled by stopAll',
        workspaceMode: 'worktree'
      },
      toolCtx
    );

    await enteredCreateWt;
    await swarmEngine.stopAll(gitProj.projectId, coordGit.agentId);
    releaseWorktreeGate();

    const spawnRes = await spawnPromise;
    expect(spawnRes.ok).toBe(false);
    expect(spawnRes.output).toMatch(/stopped/i);
    // ZERO late worker prompts dispatched and partial worktree/agent cleaned up!
    expect(dispatchedPrompts).toHaveLength(0);
    expect(
      orch.store
        .listProjectAgents(gitProj.projectId)
        .filter((a) => a.agentId !== coordGit.agentId)
    ).toHaveLength(0);

    // 2. Spawning workspaceMode: 'worktree' in a non-Git directory MUST fail explicitly (no silent fallback to inherit!)
    const toolsPlain = swarmEngine.buildSwarmToolsForAgent(
      plainProj.projectId,
      coordPlain.agentId,
      { isSwarmMode: true }
    );
    const spawnToolPlain = toolsPlain.find((t) => t.definition.name === 'swarm_spawn_worker')!;
    const failedWtRes = await spawnToolPlain.execute(
      {
        name: 'strict-wt-worker',
        roleDirective: 'Needs isolated worktree',
        brief: 'Do not run on shared tree',
        workspaceMode: 'worktree'
      },
      {
        ...toolCtx,
        projectId: plainProj.projectId,
        agentId: coordPlain.agentId,
        workspaceRoot: plainDir
      }
    );
    expect(failedWtRes.ok).toBe(false);
    expect(failedWtRes.output).toMatch(/Failed to provision isolated git worktree/i);
    expect(dispatchedPrompts).toHaveLength(0);
  });

  it('P1-16: isolates model trust overrides by (providerId, baseUrl, modelId) and redacts confidential historical outputs before outbound public_cloud turns', async () => {
    const cfgDir = await makeTempDir('fugue-v050-p116-cfg-');
    const ws = await makeTempDir('fugue-v050-p116-ws-');
    const runtimeSettings = new RuntimeSettingsStore({ dataDir: cfgDir });
    const modelRegistry = new ModelRegistry();
    const orch = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanups.push(() => orch.close());

    const gateway = new LocalDaemonGateway(orch, {
      runtimeSettings,
      modelRegistry,
      sseHeartbeatMs: 0
    });
    const started = await gateway.start();
    cleanups.push(() => gateway.stop());

    // 1. Configure "gpt-4.1" on a private local LAN endpoint as private_local, AND "gpt-4.1" on a custom third-party relay without explicit trustDomain
    const localCfg = await rpcCall<ProviderModelConfigItem>(
      started.baseUrl,
      started.token,
      'model.updateConfig',
      {
        modelId: 'gpt-4.1',
        provider: 'openai-compat',
        providerId: 'local-lan',
        baseUrl: 'http://localhost:11434/v1',
        trustDomain: 'private_local',
        enabled: true
      }
    );
    expect('error' in localCfg).toBe(false);

    const relayCfg = await rpcCall<ProviderModelConfigItem>(
      started.baseUrl,
      started.token,
      'model.updateConfig',
      {
        modelId: 'gpt-4.1',
        provider: 'openai-compat',
        providerId: 'custom',
        baseUrl: 'https://relay.thirdparty.example/v1',
        enabled: true
      }
    );
    expect('error' in relayCfg).toBe(false);
    if (!('error' in relayCfg)) {
      // Relay endpoint MUST default to public_cloud and NEVER inherit local-lan's private_local trust tier!
      expect(relayCfg.result.trustDomain).toBe('public_cloud');
    }

    expect(
      modelRegistry.getScoped({
        modelId: 'gpt-4.1',
        providerId: 'local-lan',
        baseUrl: 'http://localhost:11434/v1'
      })?.trustDomain
    ).toBe('private_local');
    expect(
      modelRegistry.getScoped({
        modelId: 'gpt-4.1',
        providerId: 'custom',
        baseUrl: 'https://relay.thirdparty.example/v1'
      })?.trustDomain
    ).toBe('public_cloud');

    // 2. Mid-session model downgrade (private_local -> public_cloud) redacts confidential KB outputs in outbound LLM request!
    const localModel = buildTestModel(
      'local-private-70b',
      'private_local',
      'http://localhost:11434/v1',
      'local-lan'
    );
    const cloudModel = buildTestModel(
      'cloud-public-fast',
      'public_cloud',
      'https://api.openai.com/v1',
      'openai'
    );
    modelRegistry.registerScoped(localModel);
    modelRegistry.registerScoped(cloudModel);

    const proj = await orch.registerProject('Clearance Redaction Project', ws);
    const agent = await orch.createAgent({
      projectId: proj.projectId,
      displayName: 'Clearance-Agent',
      modelId: localModel.id
    });

    const confidentialTool: SandboxedTool = {
      definition: {
        name: 'kb_search',
        description: 'Mock KB search returning confidential chunk',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      async execute() {
        return {
          ok: true,
          output:
            '[1] Secret Payroll Spec (v1 | active | Tier: confidential)\n    CEO compensation formula: TOP-SECRET-FORMULA-8842'
        };
      }
    };

    const outboundCloudRequests: InferenceRequest[] = [];
    let localTurn = 0;

    const host = new AgentSessionHost({
      orchestrator: orch,
      modelRegistry,
      baseTools: [confidentialTool],
      provider: (_ag, activeModel): ModelProviderAdapter => ({
        family: 'openai-compat',
        async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
          if (activeModel.id === localModel.id) {
            localTurn += 1;
            if (localTurn === 1) {
              yield { type: 'tool_call_start', index: 0, callId: 'kb_c1', toolName: 'kb_search' };
              yield { type: 'tool_call_args_delta', index: 0, argsDelta: '{}' };
              yield { type: 'done', stopReason: 'tool_calls' };
              return;
            }
            yield {
              type: 'text_delta',
              delta: 'Reviewed [Tier: confidential] document doc_secret_1.'
            };
            yield { type: 'done', stopReason: 'end_turn' };
            return;
          }

          // Public cloud model turn: record outbound messages sent over the wire!
          outboundCloudRequests.push(req);
          yield { type: 'text_delta', delta: 'Public cloud response without confidential leak.' };
          yield { type: 'done', stopReason: 'end_turn' };
        }
      })
    });
    cleanups.push(() => host.close());

    // Turn 1 on private_local model: reads confidential KB chunk
    await host.runAgent({
      projectId: proj.projectId,
      agentId: agent.agentId,
      prompt: 'Look up the payroll spec.'
    });

    // Switch agent to public_cloud model (maxDataClearance = 'public') and run Turn 2!
    orch.updateAgentConfig({ agentId: agent.agentId, modelId: cloudModel.id });
    host.clearAgentModelProfile(agent.agentId);

    await host.runAgent({
      projectId: proj.projectId,
      agentId: agent.agentId,
      prompt: 'Now summarize general formatting rules.'
    });

    expect(outboundCloudRequests).toHaveLength(1);
    const cloudWirePayload = JSON.stringify(outboundCloudRequests[0]!.messages);
    expect(cloudWirePayload).not.toContain('TOP-SECRET-FORMULA-8842');
    expect(cloudWirePayload).toContain('[REDACTED:');

    // Canonical SQLite ledger remains non-destructively preserved if user switches back to private_local!
    const storedCanonical = JSON.stringify(orch.store.listAgentMessages(agent.agentId));
    expect(storedCanonical).toContain('TOP-SECRET-FORMULA-8842');
  });
});
