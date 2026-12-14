import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createEditFileTool,
  createReadFileTool,
  createWriteFileTool,
  rollbackSnapshot,
  type FileLeaseAcquireParams,
  type FileLeaseCoordinator,
  type FileLeaseHandle,
  type ToolExecutionContext
} from './index.js';

interface Stage3Fixture {
  rootTmp: string;
  workspaceRoot: string;
  outsideDir: string;
  artifactDir: string;
  snapshotDir: string;
  ctx: ToolExecutionContext;
}

class InstrumentedFileLease implements FileLeaseCoordinator {
  readonly acquireLog: FileLeaseAcquireParams[] = [];
  maxConcurrentPerPath = 0;
  private readonly queues = new Map<string, Promise<void>>();
  private readonly activeCounts = new Map<string, number>();
  private readonly holdDelayMs: number;

  constructor(holdDelayMs = 0) {
    this.holdDelayMs = holdDelayMs;
  }

  async acquire(params: FileLeaseAcquireParams): Promise<FileLeaseHandle> {
    if (params.signal?.aborted) {
      throw new Error('Lease acquisition aborted');
    }

    const key = `${params.projectId}::${params.canonicalPath}`;
    const previous = this.queues.get(key) ?? Promise.resolve();
    let releaseQueue: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    const chained = previous.then(() => current);
    this.queues.set(key, chained);

    await previous;

    if (params.signal?.aborted) {
      releaseQueue();
      if (this.queues.get(key) === chained) {
        this.queues.delete(key);
      }
      throw new Error('Lease acquisition aborted while waiting');
    }

    this.acquireLog.push({ ...params });
    const nextActive = (this.activeCounts.get(key) ?? 0) + 1;
    this.activeCounts.set(key, nextActive);
    if (nextActive > this.maxConcurrentPerPath) {
      this.maxConcurrentPerPath = nextActive;
    }

    let released = false;
    return {
      projectId: params.projectId,
      agentId: params.agentId,
      canonicalPath: params.canonicalPath,
      acquiredAt: Date.now(),
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.activeCounts.set(key, Math.max(0, (this.activeCounts.get(key) ?? 1) - 1));
        releaseQueue();
        if (this.queues.get(key) === chained) {
          this.queues.delete(key);
        }
      }
    };
  }

  async withLease<T>(
    params: FileLeaseAcquireParams,
    fn: () => Promise<T>
  ): Promise<T> {
    const handle = await this.acquire(params);
    try {
      if (this.holdDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.holdDelayMs));
      }
      return await fn();
    } finally {
      handle.release();
    }
  }
}

describe('@consumagent/tools Stage 3: write_file & FileLease integration', () => {
  let fixture: Stage3Fixture;

  beforeEach(async () => {
    const rootTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'consumagent-tools-s3-'));
    const workspaceRoot = path.join(rootTmp, 'workspace');
    const outsideDir = path.join(rootTmp, 'outside');
    const artifactDir = path.join(rootTmp, 'artifacts');
    const snapshotDir = path.join(rootTmp, 'snapshots');

    await Promise.all([
      fs.mkdir(workspaceRoot, { recursive: true }),
      fs.mkdir(outsideDir, { recursive: true }),
      fs.mkdir(artifactDir, { recursive: true }),
      fs.mkdir(snapshotDir, { recursive: true })
    ]);

    fixture = {
      rootTmp,
      workspaceRoot,
      outsideDir,
      artifactDir,
      snapshotDir,
      ctx: {
        projectId: 'proj_stage3',
        agentId: 'agent_be_1',
        runId: 'run_stage3_001',
        workspaceRoot,
        artifactDir,
        snapshotDir,
        fileHashTracker: new Map<string, string>()
      }
    };
  });

  afterEach(async () => {
    await fs.rm(fixture.rootTmp, { recursive: true, force: true });
  });

  describe('write_file', () => {
    it('creates new files with automatic parent directories, updates fileHashTracker, and prevents accidental overwrite', async () => {
      const writeTool = createWriteFileTool();
      expect(writeTool.definition.name).toBe('write_file');
      expect(writeTool.definition.readOnly).toBe(false);
      expect(writeTool.definition.defaultPermission).toBe('ask_user');

      const created = await writeTool.execute(
        {
          path: 'src/contracts/order-api.ts',
          content: 'export interface OrderPayload {\n  id: string;\n}\n'
        },
        fixture.ctx
      );

      expect(created.ok).toBe(true);
      expect(created.snapshotPath).toBeUndefined();
      expect(created.fileSha256).toMatch(/^[a-f0-9]{64}$/);

      const diskPath = path.join(fixture.workspaceRoot, 'src', 'contracts', 'order-api.ts');
      const diskContent = await fs.readFile(diskPath, 'utf8');
      expect(diskContent).toBe('export interface OrderPayload {\n  id: string;\n}\n');

      // No leftover temporary files in parent directory
      const siblings = await fs.readdir(path.dirname(diskPath));
      expect(siblings).toEqual(['order-api.ts']);

      // Tracker updated with canonical path
      const canonical = await fs.realpath(diskPath);
      expect(fixture.ctx.fileHashTracker?.get(canonical)).toBe(created.fileSha256);

      // Subsequent write_file without overwrite:true must be refused without touching disk
      const refused = await writeTool.execute(
        {
          path: 'src/contracts/order-api.ts',
          content: 'OVERWRITTEN\n'
        },
        fixture.ctx
      );
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain('FILE_ALREADY_EXISTS');
      expect(refused.output).toContain('edit_file');
      expect(refused.output).toContain('overwrite: true');
      expect(await fs.readFile(diskPath, 'utf8')).toBe(diskContent);
    });

    it('enforces OCC and captures pre-overwrite snapshot when overwrite:true is passed', async () => {
      const targetPath = path.join(fixture.workspaceRoot, 'config.json');
      const v1 = '{"version": 1}\n';
      await fs.writeFile(targetPath, v1, 'utf8');

      const readTool = createReadFileTool();
      const writeTool = createWriteFileTool();

      const readRes = await readTool.execute({ path: 'config.json' }, fixture.ctx);
      expect(readRes.ok).toBe(true);

      // External modification invalidates tracked hash -> OCC must reject overwrite
      const vExternal = '{"version": 2, "external": true}\n';
      await fs.writeFile(targetPath, vExternal, 'utf8');

      const staleOverwrite = await writeTool.execute(
        {
          path: 'config.json',
          content: '{"version": 3}\n',
          overwrite: true
        },
        fixture.ctx
      );
      expect(staleOverwrite.ok).toBe(false);
      expect(staleOverwrite.output).toContain('STALE_FILE_STATE');
      expect(await fs.readFile(targetPath, 'utf8')).toBe(vExternal);

      // Re-read refreshes tracker -> explicit overwrite succeeds with pre-edit snapshot
      const refreshedRead = await readTool.execute({ path: 'config.json' }, fixture.ctx);
      expect(refreshedRead.ok).toBe(true);

      const v3 = '{"version": 3}\n';
      const overwritten = await writeTool.execute(
        {
          path: 'config.json',
          content: v3,
          overwrite: true
        },
        fixture.ctx
      );
      expect(overwritten.ok).toBe(true);
      expect(overwritten.snapshotPath).toBeDefined();
      expect(overwritten.fileSha256).not.toBe(refreshedRead.fileSha256);
      expect(await fs.readFile(targetPath, 'utf8')).toBe(v3);

      // Snapshot rollback restores exact pre-overwrite bytes
      await rollbackSnapshot(overwritten.snapshotPath!, targetPath, {
        workspaceRoot: fixture.workspaceRoot,
        fileHashTracker: fixture.ctx.fileHashTracker
      });
      expect(await fs.readFile(targetPath, 'utf8')).toBe(vExternal);
    });

    it('blocks path traversal, symlink escapes, and protected .git paths in write_file', async () => {
      const writeTool = createWriteFileTool();

      // Traversal outside workspace
      const traversal = await writeTool.execute(
        { path: '../outside/pwned.txt', content: 'bad' },
        fixture.ctx
      );
      expect(traversal.ok).toBe(false);
      expect(traversal.output).toContain('OUTSIDE_WORKSPACE');

      // Symlinked directory pointing outside workspace
      await fs.symlink(fixture.outsideDir, path.join(fixture.workspaceRoot, 'ext-dir'));
      const dirSymlink = await writeTool.execute(
        { path: 'ext-dir/nested/pwned.txt', content: 'bad' },
        fixture.ctx
      );
      expect(dirSymlink.ok).toBe(false);
      expect(dirSymlink.output).toContain('OUTSIDE_WORKSPACE');

      // Dangling symlink pointing outside workspace
      await fs.symlink(
        path.join(fixture.outsideDir, 'future-file.txt'),
        path.join(fixture.workspaceRoot, 'dangling-out.txt')
      );
      const dangling = await writeTool.execute(
        { path: 'dangling-out.txt', content: 'bad' },
        fixture.ctx
      );
      expect(dangling.ok).toBe(false);
      expect(dangling.output).toContain('OUTSIDE_WORKSPACE');

      // Protected .git/hooks and .git/config paths
      const gitHook = await writeTool.execute(
        { path: '.git/hooks/post-checkout', content: '#!/bin/sh\necho pwned\n' },
        fixture.ctx
      );
      expect(gitHook.ok).toBe(false);
      expect(gitHook.output).toContain('PROTECTED_GIT_PATH');

      const gitConfig = await writeTool.execute(
        { path: '.git/config', content: '[core]\n', overwrite: true },
        fixture.ctx
      );
      expect(gitConfig.ok).toBe(false);
      expect(gitConfig.output).toContain('PROTECTED_GIT_PATH');

      // Cannot overwrite an existing directory
      await fs.mkdir(path.join(fixture.workspaceRoot, 'existing-dir'), { recursive: true });
      const dirTarget = await writeTool.execute(
        { path: 'existing-dir', content: 'oops', overwrite: true },
        fixture.ctx
      );
      expect(dirTarget.ok).toBe(false);
      expect(dirTarget.output).toContain('NOT_A_FILE');
    });
  });

  describe('ctx.fileLease concurrent serialization', () => {
    it('serializes concurrent edit_file calls from multiple agents via ctx.fileLease and protects against silent overwrite via OCC', async () => {
      const sharedPath = path.join(fixture.workspaceRoot, 'shared-utils.ts');
      await fs.writeFile(
        sharedPath,
        'export const a = 1;\nexport const b = 2;\n',
        'utf8'
      );

      const lease = new InstrumentedFileLease(40);
      const readTool = createReadFileTool();
      const editTool = createEditFileTool();

      const agent1Tracker = new Map<string, string>();
      const agent2Tracker = new Map<string, string>();

      const ctx1: ToolExecutionContext = {
        ...fixture.ctx,
        agentId: 'agent_be_1',
        runId: 'run_agent_1',
        fileHashTracker: agent1Tracker,
        fileLease: lease
      };
      const ctx2: ToolExecutionContext = {
        ...fixture.ctx,
        agentId: 'agent_be_2',
        runId: 'run_agent_2',
        fileHashTracker: agent2Tracker,
        fileLease: lease
      };

      // Both agents read the same initial file version
      await readTool.execute({ path: 'shared-utils.ts' }, ctx1);
      await readTool.execute({ path: 'shared-utils.ts' }, ctx2);

      // Both agents concurrently try to edit the shared file
      const [res1, res2] = await Promise.all([
        editTool.execute(
          {
            path: 'shared-utils.ts',
            target: 'export const a = 1;',
            replacement: 'export const a = 10;'
          },
          ctx1
        ),
        editTool.execute(
          {
            path: 'shared-utils.ts',
            target: 'export const b = 2;',
            replacement: 'export const b = 20;'
          },
          ctx2
        )
      ]);

      // Lease serialized both mutations strictly one-at-a-time
      expect(lease.maxConcurrentPerPath).toBe(1);
      expect(lease.acquireLog).toHaveLength(2);
      const canonical = await fs.realpath(sharedPath);
      expect(lease.acquireLog.map((entry) => entry.agentId).sort()).toEqual([
        'agent_be_1',
        'agent_be_2'
      ]);
      for (const entry of lease.acquireLog) {
        expect(entry.projectId).toBe('proj_stage3');
        expect(entry.canonicalPath).toBe(canonical);
      }

      // First lease holder commits cleanly; second enters strictly after and gets OCC STALE_FILE_STATE
      const firstAgentId = lease.acquireLog[0]?.agentId;
      const [winner, loser] = firstAgentId === 'agent_be_1' ? [res1, res2] : [res2, res1];
      expect(winner.ok).toBe(true);
      expect(loser.ok).toBe(false);
      expect(loser.output).toContain('STALE_FILE_STATE');

      if (firstAgentId === 'agent_be_1') {
        expect(loser.output).toContain('1: export const a = 10;');
        expect(await fs.readFile(sharedPath, 'utf8')).toBe(
          'export const a = 10;\nexport const b = 2;\n'
        );
      } else {
        expect(loser.output).toContain('2: export const b = 20;');
        expect(await fs.readFile(sharedPath, 'utf8')).toBe(
          'export const a = 1;\nexport const b = 20;\n'
        );
      }
    });

    it('serializes concurrent write_file creation calls via ctx.fileLease so only the first creates the file', async () => {
      const lease = new InstrumentedFileLease(35);
      const writeTool = createWriteFileTool();

      const ctx1: ToolExecutionContext = {
        ...fixture.ctx,
        agentId: 'agent_fe_1',
        fileHashTracker: new Map<string, string>(),
        fileLease: lease
      };
      const ctx2: ToolExecutionContext = {
        ...fixture.ctx,
        agentId: 'agent_fe_2',
        fileHashTracker: new Map<string, string>(),
        fileLease: lease
      };

      const [res1, res2] = await Promise.all([
        writeTool.execute(
          { path: 'src/generated/theme.ts', content: 'export const owner = "fe_1";\n' },
          ctx1
        ),
        writeTool.execute(
          { path: 'src/generated/theme.ts', content: 'export const owner = "fe_2";\n' },
          ctx2
        )
      ]);

      expect(lease.maxConcurrentPerPath).toBe(1);
      expect(lease.acquireLog).toHaveLength(2);

      const firstAgentId = lease.acquireLog[0]?.agentId;
      const [winner, loser] = firstAgentId === 'agent_fe_1' ? [res1, res2] : [res2, res1];
      expect(winner.ok).toBe(true);
      expect(loser.ok).toBe(false);
      expect(loser.output).toContain('FILE_ALREADY_EXISTS');

      const finalContent = await fs.readFile(
        path.join(fixture.workspaceRoot, 'src', 'generated', 'theme.ts'),
        'utf8'
      );
      expect(finalContent).toBe(
        firstAgentId === 'agent_fe_1'
          ? 'export const owner = "fe_1";\n'
          : 'export const owner = "fe_2";\n'
      );
    });

    it('returns structured FILE_LEASE_ERROR when ctx.fileLease.withLease rejects', async () => {
      const targetPath = path.join(fixture.workspaceRoot, 'locked.ts');
      await fs.writeFile(targetPath, 'export const v = 1;\n', 'utf8');

      const failingLease: FileLeaseCoordinator = {
        async acquire() {
          throw new Error('lease timeout after 5000ms');
        },
        async withLease() {
          throw new Error('lease timeout after 5000ms');
        }
      };

      const leaseCtx: ToolExecutionContext = {
        ...fixture.ctx,
        fileLease: failingLease
      };

      const editRes = await createEditFileTool().execute(
        { path: 'locked.ts', target: 'v = 1', replacement: 'v = 2' },
        leaseCtx
      );
      expect(editRes.ok).toBe(false);
      expect(editRes.output).toContain('FILE_LEASE_ERROR');
      expect(editRes.output).toContain('lease timeout');

      const writeRes = await createWriteFileTool().execute(
        { path: 'new-locked.ts', content: 'hello\n' },
        leaseCtx
      );
      expect(writeRes.ok).toBe(false);
      expect(writeRes.output).toContain('FILE_LEASE_ERROR');
      expect(writeRes.output).toContain('lease timeout');
    });
  });
});
