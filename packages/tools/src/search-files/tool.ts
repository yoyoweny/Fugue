import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import { assertPathInSandbox, SandboxViolationError } from '../sandbox.js';
import { runNodeFallbackSearch } from './node-fallback.js';
import { runRipgrep, type SearchOutcome } from './ripgrep-runner.js';

export interface SearchFilesToolOptions {
  /** Override ripgrep binary name/path (useful for testing fallback behavior). */
  rgBinary?: string;
  /** Default maximum matches returned when caller omits `maxResults`. */
  defaultMaxResults?: number;
}

const DEFAULT_MAX_RESULTS = 50;
const HARD_MAX_RESULTS = 500;

export function createSearchFilesTool(options?: SearchFilesToolOptions): SandboxedTool {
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
        canonicalWorkspaceRoot = await assertPathInSandbox(ctx.workspaceRoot, '.', 'read');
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

      const relativeTarget = path.relative(canonicalWorkspaceRoot, canonicalSearchRoot) || '.';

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
