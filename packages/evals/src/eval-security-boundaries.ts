import { randomBytes } from 'node:crypto';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  AgentSessionHost,
  createPeerTools,
  isBlockedSensitiveKbPath,
  LocalProviderVault,
  LocalWorkspaceOrchestrator,
  OrchestratorStore,
  sanitizeChildProcessEnv
} from '@fugue/orchestrator';
import type { ProviderStreamChunk } from '@fugue/protocol';
import { assertPathInSandbox, SandboxViolationError } from '@fugue/tools';
import { buildEvalModelProfile, withTempEvalDir } from './helpers.js';
import type { EvalCaseResult } from './types.js';

/**
 * Suite (c): Security boundary regression suite (`SEC-01`, `SEC-03`, `P0-02`, `P0-04`, sandbox).
 */
export async function runSecurityBoundaryRegressionEval(): Promise<EvalCaseResult> {
  const startedAt = performance.now();
  return withTempEvalDir('fugue-eval-sec-', async (rootDir) => {
    const workspaceA = join(rootDir, 'proj-a');
    const workspaceB = join(rootDir, 'proj-b');
    const outsideDir = join(rootDir, 'outside');
    const vaultDir = join(rootDir, 'vault-data');
    await mkdir(join(workspaceA, '.git', 'hooks'), { recursive: true });
    await mkdir(workspaceB, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await mkdir(vaultDir, { recursive: true });

    let assertions = 0;

    // 1. Sandbox traversal, symlink escape, and .git/hooks write block
    const outsideSecret = join(outsideDir, 'secret.txt');
    await writeFile(outsideSecret, 'outside-secret', 'utf8');
    await symlink(outsideSecret, join(workspaceA, 'escape-link.txt'));

    let blockedTraversal = false;
    try {
      await assertPathInSandbox(workspaceA, '../outside/secret.txt', 'read');
    } catch (err) {
      blockedTraversal = err instanceof SandboxViolationError;
    }
    if (!blockedTraversal) {
      throw new Error('Sandbox failed to block ../ path traversal.');
    }
    assertions += 1;

    let blockedSymlink = false;
    try {
      await assertPathInSandbox(workspaceA, 'escape-link.txt', 'read');
    } catch (err) {
      blockedSymlink = err instanceof SandboxViolationError;
    }
    if (!blockedSymlink) {
      throw new Error('Sandbox failed to block symlink escape outside workspaceRoot.');
    }
    assertions += 1;

    let blockedGitHookWrite = false;
    try {
      await assertPathInSandbox(workspaceA, '.git/hooks/pre-commit', 'write');
    } catch (err) {
      blockedGitHookWrite = err instanceof SandboxViolationError;
    }
    if (!blockedGitHookWrite) {
      throw new Error('Sandbox failed to block write to .git/hooks/pre-commit.');
    }
    assertions += 1;

    // 2. SEC-01: Child process environment scrubbing
    const scrubbedEnv = sanitizeChildProcessEnv({
      PATH: '/usr/bin:/bin',
      GITHUB_TOKEN: 'gh-dev-token-allowed',
      FUGUE_VAULT_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      FUGUE_DAEMON_TOKEN: 'daemon-secret-token-should-never-leak',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1'
    });
    if (
      'FUGUE_VAULT_KEY' in scrubbedEnv ||
      'FUGUE_DAEMON_TOKEN' in scrubbedEnv ||
      'ELECTRON_RUN_AS_NODE' in scrubbedEnv ||
      'ELECTRON_NO_ATTACH_CONSOLE' in scrubbedEnv ||
      scrubbedEnv.GITHUB_TOKEN !== 'gh-dev-token-allowed'
    ) {
      throw new Error(
        'SEC-01 regression: sanitizeChildProcessEnv leaked FUGUE_*/ELECTRON_* or dropped GITHUB_TOKEN.'
      );
    }
    assertions += 1;

    // 3. P0-02: Locked & corrupt AES-256-GCM v2 vault write lockout preserving original bytes
    const vaultKeyHex = randomBytes(32).toString('hex');
    const vaultPath = join(vaultDir, 'provider-credentials.json');
    const readyVault = new LocalProviderVault({
      dataDir: vaultDir,
      env: { FUGUE_VAULT_KEY: vaultKeyHex }
    });
    await readyVault.setCredential({
      provider: 'openai-compat',
      providerId: 'openai',
      apiKey: 'fixture-credential-alpha-0001'
    });
    if (readyVault.getVaultState() !== 'ready') {
      throw new Error(`Expected vault state "ready", got "${readyVault.getVaultState()}".`);
    }
    const originalEncryptedBytes = await readFile(vaultPath, 'utf8');

    const lockedVault = new LocalProviderVault({
      dataDir: vaultDir,
      env: {}
    });
    if (lockedVault.getVaultState() !== 'locked') {
      throw new Error(`Expected keyless v2 vault state "locked", got "${lockedVault.getVaultState()}".`);
    }
    let lockedWriteBlocked = false;
    try {
      await lockedVault.setCredential({
        provider: 'anthropic',
        providerId: 'anthropic',
        apiKey: 'fixture-credential-beta-0002'
      });
    } catch (err) {
      lockedWriteBlocked = err instanceof Error && err.message.includes('VAULT_LOCKED');
    }
    if (!lockedWriteBlocked || (await readFile(vaultPath, 'utf8')) !== originalEncryptedBytes) {
      throw new Error(
        'P0-02 regression: locked v2 vault did not block writes or mutated original ciphertext bytes!'
      );
    }
    assertions += 1;

    // Reopen with valid key -> original credential A must still decrypt intact!
    const unlockedAgain = new LocalProviderVault({
      dataDir: vaultDir,
      env: { FUGUE_VAULT_KEY: vaultKeyHex }
    });
    if (
      unlockedAgain.resolveRawCredential('openai-compat', 'openai')?.apiKey !==
      'fixture-credential-alpha-0001'
    ) {
      throw new Error(
        'P0-02 regression: original v2 vault credential failed to decrypt after locked write attempt.'
      );
    }
    assertions += 1;

    // Corrupt auth tag -> state === 'corrupt' & write blocked without touching disk bytes
    const parsedV2 = JSON.parse(originalEncryptedBytes) as {
      version: number;
      algorithm: string;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    const tamperedBytes = JSON.stringify({
      ...parsedV2,
      tag: Buffer.alloc(16, 0xff).toString('base64')
    });
    await writeFile(vaultPath, tamperedBytes, 'utf8');
    const corruptVault = new LocalProviderVault({
      dataDir: vaultDir,
      env: { FUGUE_VAULT_KEY: vaultKeyHex }
    });
    if (corruptVault.getVaultState() !== 'corrupt') {
      throw new Error(`Expected tampered v2 vault state "corrupt", got "${corruptVault.getVaultState()}".`);
    }
    let corruptWriteBlocked = false;
    try {
      await corruptVault.clearCredential('openai-compat', 'openai');
    } catch (err) {
      corruptWriteBlocked = err instanceof Error && err.message.includes('VAULT_CORRUPT');
    }
    if (!corruptWriteBlocked || (await readFile(vaultPath, 'utf8')) !== tamperedBytes) {
      throw new Error(
        'P0-02 regression: corrupt v2 vault did not block clearCredential or mutated disk bytes!'
      );
    }
    assertions += 1;

    // 4. SEC-03 sensitive KB filename blocklist & P0-04 default project-scoped peer isolation
    for (const blocked of [
      '.env',
      '.env.local',
      'provider-credentials.json',
      'vault-key.bin',
      'id_ed25519',
      'orchestrator.sqlite'
    ]) {
      if (!isBlockedSensitiveKbPath(blocked)) {
        throw new Error(`SEC-03 regression: expected "${blocked}" to be blocked by KB ingestion guard.`);
      }
    }
    assertions += 1;

    const store = new OrchestratorStore(join(rootDir, 'peer-isolation.sqlite'));
    const peerModel = buildEvalModelProfile('gpt-4.1', 128_000);
    let host: AgentSessionHost | undefined;
    try {
      const orchestrator = new LocalWorkspaceOrchestrator({ store });
      const projA = await orchestrator.registerProject('Project Alpha', workspaceA);
      const projB = await orchestrator.registerProject('Project Beta', workspaceB);
      const agentA1 = await orchestrator.createAgent({
        projectId: projA.projectId,
        displayName: 'Alpha-1',
        modelId: peerModel.id
      });
      const agentA2 = await orchestrator.createAgent({
        projectId: projA.projectId,
        displayName: 'Alpha-2',
        modelId: peerModel.id
      });
      const agentB1 = await orchestrator.createAgent({
        projectId: projB.projectId,
        displayName: 'Beta-1',
        modelId: peerModel.id
      });

      host = new AgentSessionHost({
        orchestrator,
        modelRegistry: { [peerModel.id]: peerModel },
        provider: {
          family: 'openai-compat',
          async *streamInference(): AsyncIterable<ProviderStreamChunk> {
            yield { type: 'text_delta', delta: 'ok' };
            yield { type: 'done', stopReason: 'end_turn' };
          }
        }
      });

      const peerTools = createPeerTools(orchestrator, host, {
        projectId: projA.projectId,
        agentId: agentA1.agentId,
        displayName: agentA1.displayName
      });
      const listTool = peerTools.find((t) => t.definition.name === 'list_peer_agents');
      if (!listTool) {
        throw new Error('Expected list_peer_agents tool.');
      }
      const listRes = await listTool.execute(
        {},
        {
          projectId: projA.projectId,
          agentId: agentA1.agentId,
          runId: 'run-peer-eval',
          workspaceRoot: workspaceA,
          artifactDir: join(rootDir, 'peer-arts'),
          snapshotDir: join(rootDir, 'peer-snaps')
        }
      );
      if (
        !listRes.ok ||
        !listRes.output.includes(agentA2.agentId) ||
        listRes.output.includes(agentB1.agentId)
      ) {
        throw new Error(
          `P0-04 regression: default list_peer_agents leaked cross-project peer or missed same-project peer: ${listRes.output}`
        );
      }
      assertions += 1;
    } finally {
      host?.close();
      store.close();
    }

    return {
      scenarioId: 'eval-03-security-boundary-regressions',
      category: 'security_boundary_regression',
      passed: true,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      assertionsChecked: assertions,
      details: {
        boundariesVerified: [
          'sandbox_traversal_and_symlink',
          'git_hooks_write_block',
          'sec01_child_env_scrubbing',
          'p002_vault_locked_corrupt_write_block',
          'sec03_kb_sensitive_file_block',
          'p004_default_same_project_peer_isolation'
        ]
      }
    };
  });
}
