import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CommandVerificationHook,
  createCommandVerificationHook,
  createEditFileTool,
  createReadFileTool,
  createTypecheckVerificationHook,
  SnapshotManager,
  type ToolExecutionContext
} from './index.js';

interface Stage2Fixture {
  rootTmp: string;
  workspaceRoot: string;
  artifactDir: string;
  snapshotDir: string;
  ctx: ToolExecutionContext;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

describe('@consumagent/tools Stage 2: CommandVerificationHook & SnapshotManager', () => {
  let fixture: Stage2Fixture;

  beforeEach(async () => {
    const rootTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'consumagent-tools-s2-'));
    const workspaceRoot = path.join(rootTmp, 'workspace');
    const artifactDir = path.join(rootTmp, 'artifacts');
    const snapshotDir = path.join(rootTmp, 'snapshots');

    await Promise.all([
      fs.mkdir(workspaceRoot, { recursive: true }),
      fs.mkdir(artifactDir, { recursive: true }),
      fs.mkdir(snapshotDir, { recursive: true })
    ]);

    fixture = {
      rootTmp,
      workspaceRoot,
      artifactDir,
      snapshotDir,
      ctx: {
        projectId: 'proj_stage2',
        agentId: 'agent_stage2',
        runId: 'run_stage2_001',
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

  describe('CommandVerificationHook', () => {
    it('matches triggerTools and fileExtensions in shouldRun() and skips failed or unrelated tool calls', () => {
      const tsHook = createTypecheckVerificationHook();
      expect(tsHook.name).toBe('typecheck');

      const okResult = { ok: true, output: 'Edited successfully.' };
      const failResult = { ok: false, output: 'TARGET_NOT_FOUND' };

      // Matches edit_file on .ts and .tsx (case-insensitive)
      expect(tsHook.shouldRun('edit_file', { path: 'src/engine.ts' }, okResult)).toBe(true);
      expect(tsHook.shouldRun('edit_file', { path: 'src/App.TSX' }, okResult)).toBe(true);

      // Skips non-TS extensions, failed edits, missing paths, and non-trigger tools
      expect(tsHook.shouldRun('edit_file', { path: 'README.md' }, okResult)).toBe(false);
      expect(tsHook.shouldRun('edit_file', { path: 'package.json' }, okResult)).toBe(false);
      expect(tsHook.shouldRun('edit_file', { path: 'src/engine.ts' }, failResult)).toBe(false);
      expect(tsHook.shouldRun('edit_file', {}, okResult)).toBe(false);
      expect(tsHook.shouldRun('read_file', { path: 'src/engine.ts' }, okResult)).toBe(false);

      // Hook without fileExtensions runs on any successful trigger tool call
      const genericHook = createCommandVerificationHook({
        name: 'custom-check',
        command: 'true',
        triggerTools: ['edit_file', 'run_shell']
      });
      expect(genericHook.shouldRun('run_shell', { command: 'echo hi' }, okResult)).toBe(true);
      expect(genericHook.shouldRun('search_files', { query: 'foo' }, okResult)).toBe(false);
    });

    it('returns ok:true with empty diagnostics on exit code 0 and injects non-interactive env vars', async () => {
      const checkScript = path.join(fixture.workspaceRoot, 'verify-ok.mjs');
      await fs.writeFile(
        checkScript,
        [
          'if (process.env.CI !== "true" || process.env.GIT_TERMINAL_PROMPT !== "0" || process.env.npm_config_yes !== "true" || process.env.FORCE_COLOR !== "0") {',
          '  console.error("Missing non-interactive env vars");',
          '  process.exit(2);',
          '}',
          'console.log("all checks passed");'
        ].join('\n'),
        'utf8'
      );

      const hook = createTypecheckVerificationHook({
        name: 'env-and-ok-check',
        command: `"${process.execPath}" verify-ok.mjs`
      });

      const res = await hook.run(fixture.ctx, 'edit_file', { path: 'src/index.ts' });
      expect(res.hookName).toBe('env-and-ok-check');
      expect(res.ok).toBe(true);
      expect(res.diagnostics).toBe('');
      expect(res.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('returns real compiler/linter diagnostics on non-zero exit and bounds output to maxDiagnosticChars', async () => {
      const failScript = path.join(fixture.workspaceRoot, 'verify-fail.mjs');
      await fs.writeFile(
        failScript,
        [
          'console.error("src/app.ts(14,7): error TS2322: Type string is not assignable to type number.");',
          'console.log("Found 1 error in src/app.ts:14");',
          'process.exit(1);'
        ].join('\n'),
        'utf8'
      );

      const hook = createTypecheckVerificationHook({
        command: `"${process.execPath}" verify-fail.mjs`
      });

      const res = await hook.run(fixture.ctx, 'edit_file', { path: 'src/app.ts' });
      expect(res.hookName).toBe('typecheck');
      expect(res.ok).toBe(false);
      expect(res.diagnostics).toContain('error TS2322');
      expect(res.diagnostics).toContain('Found 1 error in src/app.ts:14');

      // Large diagnostic output gets truncated within maxDiagnosticChars
      const loudScript = path.join(fixture.workspaceRoot, 'verify-loud.mjs');
      await fs.writeFile(
        loudScript,
        [
          'process.stderr.write("FIRST_ERR:" + "A".repeat(4000) + "\\n");',
          'process.stderr.write("B".repeat(4000) + ":FINAL_SUMMARY\\n");',
          'process.exit(1);'
        ].join('\n'),
        'utf8'
      );

      const boundedHook = new CommandVerificationHook({
        name: 'bounded-lint',
        command: `"${process.execPath}" verify-loud.mjs`,
        maxDiagnosticChars: 500
      });

      const boundedRes = await boundedHook.run(fixture.ctx, 'edit_file', { path: 'src/app.ts' });
      expect(boundedRes.ok).toBe(false);
      expect(boundedRes.diagnostics.length).toBeLessThanOrEqual(500);
      expect(boundedRes.diagnostics).toContain('FIRST_ERR:');
      expect(boundedRes.diagnostics).toContain(':FINAL_SUMMARY');
    });

    it('kills the entire verification process group on timeout without leaking grandchildren', async () => {
      if (process.platform === 'win32') {
        return;
      }

      const pidFile = path.join(fixture.workspaceRoot, 'verify-grandchild.pid');
      const hook = createCommandVerificationHook({
        name: 'slow-verify',
        command: `sleep 30 & echo $! > "${pidFile}"; wait`,
        timeoutMs: 500
      });

      const res = await hook.run(fixture.ctx, 'edit_file', { path: 'src/slow.ts' });
      expect(res.hookName).toBe('slow-verify');
      expect(res.ok).toBe(false);
      expect(res.diagnostics).toContain('VERIFICATION_TIMED_OUT');

      const pidText = (await fs.readFile(pidFile, 'utf8')).trim();
      const grandchildPid = Number.parseInt(pidText, 10);
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);

      const dead = await waitForCondition(() => !isProcessAlive(grandchildPid), 1500);
      expect(dead).toBe(true);
    });
  });

  describe('SnapshotManager', () => {
    it('lists snapshots in sequence order and atomically rolls back a full multi-edit run in reverse order', async () => {
      const fileA = path.join(fixture.workspaceRoot, 'alpha.ts');
      const fileB = path.join(fixture.workspaceRoot, 'beta.ts');
      const originalA = 'export const alpha = 0;\n';
      const originalB = 'export const beta = "initial";\n';

      await fs.writeFile(fileA, originalA, 'utf8');
      await fs.writeFile(fileB, originalB, 'utf8');

      const readTool = createReadFileTool();
      const editTool = createEditFileTool();

      const readA0 = await readTool.execute({ path: 'alpha.ts' }, fixture.ctx);
      const readB0 = await readTool.execute({ path: 'beta.ts' }, fixture.ctx);
      expect(readA0.ok).toBe(true);
      expect(readB0.ok).toBe(true);

      // Step 1: edit alpha.ts (0 -> 1)
      const editA1 = await editTool.execute(
        {
          path: 'alpha.ts',
          target: 'export const alpha = 0;',
          replacement: 'export const alpha = 1;'
        },
        fixture.ctx
      );
      expect(editA1.ok).toBe(true);

      // Step 2: edit beta.ts ("initial" -> "modified")
      const editB1 = await editTool.execute(
        {
          path: 'beta.ts',
          target: 'export const beta = "initial";',
          replacement: 'export const beta = "modified";'
        },
        fixture.ctx
      );
      expect(editB1.ok).toBe(true);

      // Step 3: edit alpha.ts a SECOND time in the same run (1 -> 2)
      const editA2 = await editTool.execute(
        {
          path: 'alpha.ts',
          target: 'export const alpha = 1;',
          replacement: 'export const alpha = 2;'
        },
        fixture.ctx
      );
      expect(editA2.ok).toBe(true);

      expect(await fs.readFile(fileA, 'utf8')).toBe('export const alpha = 2;\n');
      expect(await fs.readFile(fileB, 'utf8')).toBe('export const beta = "modified";\n');

      const manager = new SnapshotManager({
        snapshotDir: fixture.snapshotDir,
        workspaceRoot: fixture.workspaceRoot,
        fileHashTracker: fixture.ctx.fileHashTracker
      });

      // Non-existent run lists cleanly as empty
      await expect(manager.listSnapshots('run_does_not_exist')).resolves.toEqual([]);

      const listed = await manager.listSnapshots(fixture.ctx.runId);
      expect(listed).toHaveLength(3);
      expect(listed.map((s) => s.originalBaseName)).toEqual([
        'alpha.ts',
        'beta.ts',
        'alpha.ts'
      ]);
      expect(listed[0]!.sequence).toBeLessThan(listed[1]!.sequence);
      expect(listed[1]!.sequence).toBeLessThan(listed[2]!.sequence);

      // Reverse-order full-run rollback using snapshotPath -> targetPath Map
      const targetMap = new Map<string, string>([
        [editA1.snapshotPath!, fileA],
        [editB1.snapshotPath!, fileB],
        [editA2.snapshotPath!, fileA]
      ]);

      const rollbackResult = await manager.rollbackRun(fixture.ctx.runId, targetMap);
      expect(rollbackResult.runId).toBe(fixture.ctx.runId);
      expect(rollbackResult.skippedSnapshots).toEqual([]);
      expect(rollbackResult.rolledBack).toHaveLength(3);

      // Must execute strictly in reverse order: editA2 -> editB1 -> editA1
      expect(rollbackResult.rolledBack.map((entry) => entry.snapshotPath)).toEqual([
        editA2.snapshotPath!,
        editB1.snapshotPath!,
        editA1.snapshotPath!
      ]);

      // Both files must be back at their original v0 bytes (alpha === 0, not 1!)
      expect(await fs.readFile(fileA, 'utf8')).toBe(originalA);
      expect(await fs.readFile(fileB, 'utf8')).toBe(originalB);

      // fileHashTracker must reflect restored v0 hashes
      const canonicalA = await fs.realpath(fileA);
      const canonicalB = await fs.realpath(fileB);
      expect(fixture.ctx.fileHashTracker?.get(canonicalA)).toBe(readA0.fileSha256);
      expect(fixture.ctx.fileHashTracker?.get(canonicalB)).toBe(readB0.fileSha256);
    });

    it('supports rollbackSingle, tracks unmapped snapshots, and blocks snapshotDir escape', async () => {
      const targetFile = path.join(fixture.workspaceRoot, 'single.ts');
      const original = 'const state = "before";\n';
      await fs.writeFile(targetFile, original, 'utf8');

      const editTool = createEditFileTool();
      const edited = await editTool.execute(
        {
          path: 'single.ts',
          target: 'const state = "before";',
          replacement: 'const state = "after";'
        },
        fixture.ctx
      );
      expect(edited.ok).toBe(true);

      const manager = new SnapshotManager({
        snapshotDir: fixture.snapshotDir,
        workspaceRoot: fixture.workspaceRoot
      });

      // Unmapped snapshot is skipped without failing
      const skippedRes = await manager.rollbackRun(fixture.ctx.runId, {});
      expect(skippedRes.rolledBack).toEqual([]);
      expect(skippedRes.skippedSnapshots).toEqual([edited.snapshotPath!]);

      // rollbackSingle restores the file cleanly
      await manager.rollbackSingle(edited.snapshotPath!, targetFile);
      expect(await fs.readFile(targetFile, 'utf8')).toBe(original);

      // Attempting to read a snapshot outside snapshotDir is rejected
      const outsideFile = path.join(fixture.rootTmp, 'outside-secret.txt');
      await fs.writeFile(outsideFile, 'forbidden', 'utf8');
      await expect(manager.rollbackSingle(outsideFile, targetFile)).rejects.toThrow();
    });
  });
});
