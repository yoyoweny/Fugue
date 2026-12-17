import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ToolExecutionContext } from '@fugue/protocol';
import { assertPathInSandbox, createEditFileTool } from '@fugue/tools';
import { withTempEvalDir } from './helpers.js';
import type { EvalCaseResult } from './types.js';

/**
 * Suite (b): `edit_file` 3-tier fuzzy match corpus + ambiguity & OCC stale-state protection.
 */
export async function runEditFileFuzzyCorpusEval(): Promise<EvalCaseResult> {
  const startedAt = performance.now();
  return withTempEvalDir('fugue-eval-edit-', async (rootDir) => {
    const workspaceDir = join(rootDir, 'workspace');
    const artifactDir = join(rootDir, 'artifacts');
    const snapshotDir = join(rootDir, 'snapshots');
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(artifactDir, { recursive: true });
    await mkdir(snapshotDir, { recursive: true });

    const editTool = createEditFileTool();
    const fileHashTracker = new Map<string, string>();
    const makeCtx = (runId: string, withTracker = false): ToolExecutionContext => ({
      projectId: 'proj-edit-eval',
      agentId: 'agent-edit-eval',
      runId,
      workspaceRoot: workspaceDir,
      artifactDir,
      snapshotDir,
      ...(withTracker ? { fileHashTracker } : {})
    });

    let assertions = 0;

    // Case 1: Tier 1 (L1_EXACT) exact unique match
    const file1 = join(workspaceDir, 'math.ts');
    await writeFile(
      file1,
      ['export function add(a: number, b: number): number {', '  return a - b;', '}', ''].join('\n'),
      'utf8'
    );
    const res1 = await editTool.execute(
      {
        path: 'math.ts',
        target: '  return a - b;',
        replacement: '  return a + b;'
      },
      makeCtx('run-1')
    );
    if (!res1.ok || !(await readFile(file1, 'utf8')).includes('return a + b;')) {
      throw new Error(`L1_EXACT edit failed: ${res1.output}`);
    }
    assertions += 1;

    // Case 2: Tier 2a (L2_NORMALIZED CRLF) LF target matching CRLF file while preserving CRLF
    const file2 = join(workspaceDir, 'crlf.ts');
    await writeFile(
      file2,
      ['export class Clock {', '  now(): number {', '    return 0;', '  }', '}'].join('\r\n') +
        '\r\n',
      'utf8'
    );
    const res2 = await editTool.execute(
      {
        path: 'crlf.ts',
        target: '  now(): number {\n    return 0;\n  }',
        replacement: '  now(): number {\n    return Date.now();\n  }'
      },
      makeCtx('run-2')
    );
    const updated2 = await readFile(file2, 'utf8');
    if (!res2.ok || !updated2.includes('return Date.now();\r\n')) {
      throw new Error(`L2_NORMALIZED CRLF edit failed: ${res2.output}`);
    }
    assertions += 1;

    // Case 3: Tier 2b (L2_NORMALIZED Indentation shift) 0-indent target matching 6-space nested block
    const file3 = join(workspaceDir, 'nested.ts');
    await writeFile(
      file3,
      [
        'export function outer() {',
        '  if (true) {',
        '    for (const item of [1]) {',
        '      const doubled = item * 1;',
        '      console.log(doubled);',
        '    }',
        '  }',
        '}',
        ''
      ].join('\n'),
      'utf8'
    );
    const res3 = await editTool.execute(
      {
        path: 'nested.ts',
        target: 'const doubled = item * 1;\nconsole.log(doubled);',
        replacement: 'const doubled = item * 2;\nconsole.info(doubled);'
      },
      makeCtx('run-3')
    );
    const updated3 = await readFile(file3, 'utf8');
    if (
      !res3.ok ||
      !updated3.includes('      const doubled = item * 2;\n      console.info(doubled);')
    ) {
      throw new Error(`L2_NORMALIZED indentation edit failed: ${res3.output}`);
    }
    assertions += 1;

    // Case 4: Ambiguous duplicate target rejection without file mutation
    const file4 = join(workspaceDir, 'dup.ts');
    const dupOriginal = [
      'function first() {',
      '  return 42;',
      '}',
      'function second() {',
      '  return 42;',
      '}',
      ''
    ].join('\n');
    await writeFile(file4, dupOriginal, 'utf8');
    const res4 = await editTool.execute(
      {
        path: 'dup.ts',
        target: '  return 42;',
        replacement: '  return 99;'
      },
      makeCtx('run-4')
    );
    if (
      res4.ok ||
      !res4.output.includes('AMBIGUOUS_MATCH') ||
      (await readFile(file4, 'utf8')) !== dupOriginal
    ) {
      throw new Error(`Expected AMBIGUOUS_MATCH rejection without file mutation, got: ${res4.output}`);
    }
    assertions += 1;

    // Case 5: Tier 3 closest-region similarity diagnostic + OCC STALE_FILE_STATE guard
    const res5 = await editTool.execute(
      {
        path: 'nested.ts',
        target: 'const doubled = item * 999;\nconsole.info(doubled);',
        replacement: 'const doubled = item * 3;'
      },
      makeCtx('run-5')
    );
    if (
      res5.ok ||
      !res5.output.includes('TARGET_NOT_FOUND') ||
      !res5.output.includes('Closest matching region')
    ) {
      throw new Error(`Expected Tier-3 closest-region diagnostic, got: ${res5.output}`);
    }
    assertions += 1;

    const canonicalFile1 = await assertPathInSandbox(workspaceDir, 'math.ts', 'read');
    fileHashTracker.set(canonicalFile1, '0'.repeat(64));
    const resOcc = await editTool.execute(
      {
        path: 'math.ts',
        target: '  return a + b;',
        replacement: '  return a * b;'
      },
      makeCtx('run-occ', true)
    );
    if (resOcc.ok || !resOcc.output.includes('STALE_FILE_STATE')) {
      throw new Error(`Expected OCC STALE_FILE_STATE rejection, got: ${resOcc.output}`);
    }
    assertions += 1;

    return {
      scenarioId: 'eval-02-edit-file-three-tier-corpus',
      category: 'multi_file_engineering',
      passed: true,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      assertionsChecked: assertions,
      details: {
        corpusCasesVerified: 6
      }
    };
  });
}
