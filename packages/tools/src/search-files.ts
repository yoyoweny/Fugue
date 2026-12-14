import { spawn } from 'node:child_process';
import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@consumagent/protocol';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';
import { splitFileLines } from './utils.js';

export interface SearchFilesToolOptions {
  /** Override ripgrep binary name/path (useful for testing fallback behavior). */
  rgBinary?: string;
  /** Default maximum matches returned when caller omits `maxResults`. */
  defaultMaxResults?: number;
}

const DEFAULT_MAX_RESULTS = 50;
const HARD_MAX_RESULTS = 500;
const MAX_FALLBACK_FILE_BYTES = 4 * 1024 * 1024;
const IGNORED_DIRECTORY_NAMES = new Set(['.git', 'node_modules', 'target', 'dist']);

interface SearchOutcome {
  matches: string[];
  truncated: boolean;
}

interface RipgrepAttemptResult {
  status: 'ok' | 'missing_binary' | 'aborted' | 'error';
  outcome?: SearchOutcome;
  errorMessage?: string;
}

function toPosixRelative(workspaceRoot: string, fullPath: string): string {
  const rel = path.relative(workspaceRoot, fullPath);
  return rel.split(path.sep).join('/');
}

function buildLineMatcher(query: string): (line: string) => boolean {
  try {
    const regex = new RegExp(query);
    return (line: string) => regex.test(line);
  } catch {
    return (line: string) => line.includes(query);
  }
}

async function runRipgrep(params: {
  rgBinary: string;
  cwd: string;
  targetArg: string;
  query: string;
  maxResults: number;
  fixedStrings?: boolean;
  signal?: AbortSignal;
}): Promise<RipgrepAttemptResult> {
  if (params.signal?.aborted) {
    return { status: 'aborted' };
  }

  const args = [
    '-n',
    '--no-heading',
    '--with-filename',
    '--color',
    'never',
    '--glob',
    '!.git/**',
    '--glob',
    '!node_modules/**',
    '--glob',
    '!target/**',
    '--glob',
    '!dist/**'
  ];

  if (params.fixedStrings === true) {
    args.push('-F');
  }

  args.push('--', params.query, params.targetArg);

  return new Promise<RipgrepAttemptResult>((resolve) => {
    let settled = false;
    let truncated = false;
    let aborted = false;
    let stdoutRemainder = '';
    const matches: string[] = [];
    const stderrChunks: string[] = [];

    const child = spawn(params.rgBinary, args, {
      cwd: params.cwd,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const onAbort = (): void => {
      aborted = true;
      child.kill('SIGKILL');
    };

    const finish = (result: RipgrepAttemptResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      params.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    params.signal?.addEventListener('abort', onAbort, { once: true });

    const ingestLine = (rawLine: string): void => {
      const strippedCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      const line = strippedCr.startsWith('./') ? strippedCr.slice(2) : strippedCr;
      if (line.length === 0) {
        return;
      }
      if (matches.length < params.maxResults) {
        matches.push(line);
      } else if (!truncated) {
        truncated = true;
        child.kill('SIGTERM');
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (truncated) {
        return;
      }
      stdoutRemainder += chunk;
      let newlineIdx = stdoutRemainder.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = stdoutRemainder.slice(0, newlineIdx);
        stdoutRemainder = stdoutRemainder.slice(newlineIdx + 1);
        ingestLine(line);
        if (truncated) {
          stdoutRemainder = '';
          break;
        }
        newlineIdx = stdoutRemainder.indexOf('\n');
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderrChunks.length < 20) {
        stderrChunks.push(chunk);
      }
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'EACCES') {
        finish({ status: 'missing_binary' });
        return;
      }
      finish({ status: 'error', errorMessage: err.message });
    });

    child.on('close', (code: number | null) => {
      if (aborted) {
        finish({ status: 'aborted' });
        return;
      }
      if (!truncated && stdoutRemainder.length > 0) {
        ingestLine(stdoutRemainder);
      }
      if (truncated || code === 0 || code === 1) {
        finish({
          status: 'ok',
          outcome: { matches, truncated }
        });
        return;
      }
      const stderrText = stderrChunks.join('').trim();
      finish({
        status: 'error',
        errorMessage: stderrText.length > 0 ? stderrText : `rg exited with code ${String(code)}`
      });
    });
  });
}

async function scanFileWithNode(params: {
  filePath: string;
  workspaceRoot: string;
  matcher: (line: string) => boolean;
  maxResults: number;
  matches: string[];
}): Promise<boolean> {
  let stat: Stats;
  try {
    stat = await fs.stat(params.filePath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.size > MAX_FALLBACK_FILE_BYTES) {
    return false;
  }

  let buffer: Buffer;
  try {
    buffer = await fs.readFile(params.filePath);
  } catch {
    return false;
  }

  // Skip binary files containing NUL bytes.
  if (buffer.includes(0)) {
    return false;
  }

  const lines = splitFileLines(buffer.toString('utf8'));
  const relPath = toPosixRelative(params.workspaceRoot, params.filePath);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    if (params.matcher(line)) {
      if (params.matches.length >= params.maxResults) {
        return true; // truncated
      }
      params.matches.push(`${relPath}:${i + 1}:${line}`);
    }
  }

  return false;
}

async function runNodeFallbackSearch(params: {
  workspaceRoot: string;
  searchRoot: string;
  query: string;
  maxResults: number;
  signal?: AbortSignal;
}): Promise<{ aborted: boolean; outcome: SearchOutcome }> {
  const matcher = buildLineMatcher(params.query);
  const matches: string[] = [];
  let truncated = false;

  const rootStat = await fs.stat(params.searchRoot);
  if (rootStat.isFile()) {
    truncated = await scanFileWithNode({
      filePath: params.searchRoot,
      workspaceRoot: params.workspaceRoot,
      matcher,
      maxResults: params.maxResults,
      matches
    });
    return { aborted: false, outcome: { matches, truncated } };
  }

  const stack: string[] = [params.searchRoot];
  while (stack.length > 0 && !truncated) {
    if (params.signal?.aborted) {
      return { aborted: true, outcome: { matches, truncated } };
    }

    const currentDir = stack.pop();
    if (currentDir === undefined) {
      break;
    }

    const entries = await fs
      .readdir(currentDir, { withFileTypes: true })
      .catch(() => undefined);
    if (entries === undefined) {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    const childDirs: string[] = [];
    for (const entry of entries) {
      if (params.signal?.aborted) {
        return { aborted: true, outcome: { matches, truncated } };
      }

      // Never follow symlinks during recursive directory scans.
      if (entry.isSymbolicLink()) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
          continue;
        }
        childDirs.push(fullPath);
      } else if (entry.isFile()) {
        const hitLimit = await scanFileWithNode({
          filePath: fullPath,
          workspaceRoot: params.workspaceRoot,
          matcher,
          maxResults: params.maxResults,
          matches
        });
        if (hitLimit) {
          truncated = true;
          break;
        }
      }
    }

    // Push in reverse sorted order so LIFO stack traverses lexicographically.
    for (let i = childDirs.length - 1; i >= 0; i--) {
      const dir = childDirs[i];
      if (dir !== undefined) {
        stack.push(dir);
      }
    }
  }

  return { aborted: false, outcome: { matches, truncated } };
}

export function createSearchFilesTool(
  options?: SearchFilesToolOptions
): SandboxedTool {
  const rgBinary = options?.rgBinary ?? 'rg';
  const defaultMax = options?.defaultMaxResults ?? DEFAULT_MAX_RESULTS;

  return {
    definition: {
      name: 'search_files',
      description:
        'Search text occurrences across files inside the project workspace. Prefers ripgrep (rg) and gracefully falls back to a native Node.js recursive scanner when rg is unavailable, excluding .git, node_modules, target, and dist.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search pattern (regular expression or literal text).'
          },
          subPath: {
            type: 'string',
            description: 'Optional relative subdirectory or file path within the workspace.'
          },
          maxResults: {
            type: 'integer',
            minimum: 1,
            maximum: HARD_MAX_RESULTS,
            description: `Maximum matching lines to return (default: ${defaultMax}).`
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      if (ctx.signal?.aborted) {
        return { ok: false, output: 'ABORTED: search_files was aborted.' };
      }

      const query = args['query'];
      if (typeof query !== 'string' || query.length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "query" must be a non-empty string.'
        };
      }

      const rawSubPath = args['subPath'];
      if (rawSubPath !== undefined && typeof rawSubPath !== 'string') {
        return {
          ok: false,
          output: 'INVALID_ARGS: "subPath" must be a string when provided.'
        };
      }

      const rawMaxResults = args['maxResults'];
      let maxResults = defaultMax;
      if (rawMaxResults !== undefined) {
        if (
          typeof rawMaxResults !== 'number' ||
          !Number.isInteger(rawMaxResults) ||
          rawMaxResults < 1
        ) {
          return {
            ok: false,
            output: 'INVALID_ARGS: "maxResults" must be a positive integer.'
          };
        }
        maxResults = Math.min(rawMaxResults, HARD_MAX_RESULTS);
      }

      let canonicalWorkspaceRoot: string;
      let canonicalSearchRoot: string;
      try {
        canonicalWorkspaceRoot = await assertPathInSandbox(
          ctx.workspaceRoot,
          '.',
          'read'
        );
        canonicalSearchRoot = await assertPathInSandbox(
          ctx.workspaceRoot,
          rawSubPath ?? '.',
          'read'
        );
      } catch (err) {
        if (err instanceof SandboxViolationError) {
          return { ok: false, output: `${err.code}: ${err.message}` };
        }
        return {
          ok: false,
          output: `SANDBOX_ERROR: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      try {
        await fs.stat(canonicalSearchRoot);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          return {
            ok: false,
            output: `PATH_NOT_FOUND: Search path does not exist: ${rawSubPath ?? '.'}`
          };
        }
        return {
          ok: false,
          output: `FS_ERROR: Unable to access search path: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      const relativeTarget =
        path.relative(canonicalWorkspaceRoot, canonicalSearchRoot) || '.';

      let rgAttempt = await runRipgrep({
        rgBinary,
        cwd: canonicalWorkspaceRoot,
        targetArg: relativeTarget,
        query,
        maxResults,
        signal: ctx.signal
      });

      // If regex syntax failed in rg, retry once as fixed string for ergonomics.
      if (rgAttempt.status === 'error' && rgAttempt.errorMessage?.includes('regex')) {
        rgAttempt = await runRipgrep({
          rgBinary,
          cwd: canonicalWorkspaceRoot,
          targetArg: relativeTarget,
          query,
          maxResults,
          fixedStrings: true,
          signal: ctx.signal
        });
      }

      let outcome: SearchOutcome;
      if (rgAttempt.status === 'aborted') {
        return { ok: false, output: 'ABORTED: search_files was aborted.' };
      } else if (rgAttempt.status === 'ok' && rgAttempt.outcome !== undefined) {
        outcome = rgAttempt.outcome;
      } else if (rgAttempt.status === 'missing_binary') {
        const fallback = await runNodeFallbackSearch({
          workspaceRoot: canonicalWorkspaceRoot,
          searchRoot: canonicalSearchRoot,
          query,
          maxResults,
          signal: ctx.signal
        });
        if (fallback.aborted) {
          return { ok: false, output: 'ABORTED: search_files was aborted.' };
        }
        outcome = fallback.outcome;
      } else {
        return {
          ok: false,
          output: `SEARCH_ERROR: ${rgAttempt.errorMessage ?? 'ripgrep execution failed.'}`
        };
      }

      if (outcome.matches.length === 0) {
        return { ok: true, output: 'No matches found.' };
      }

      const lines = [...outcome.matches];
      if (outcome.truncated) {
        lines.push(
          `... (truncated at ${maxResults} matches; narrow "query" or "subPath" for more specific results)`
        );
      }

      return {
        ok: true,
        output: lines.join('\n')
      };
    }
  };
}
