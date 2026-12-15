import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import { DEFAULT_IGNORED_DIRECTORY_NAMES } from './list-dir.js';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';

const DEFAULT_MAX_RESULTS = 100;
const MAX_RESULTS = 500;

function toPosixRelative(workspaceRoot: string, fullPath: string): string {
  const rel = path.relative(workspaceRoot, fullPath);
  return rel.split(path.sep).join('/');
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let regexStr = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 2;
        } else {
          regexStr += '.*';
          i += 1;
        }
      } else {
        regexStr += '[^/]*';
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else {
      regexStr += escapeRegexChar(ch);
    }
  }
  regexStr += '$';
  return new RegExp(regexStr, 'i');
}

function buildPathMatcher(rawPattern: string | undefined): (relPath: string) => boolean {
  const trimmed = rawPattern?.trim() ?? '';
  if (!trimmed) {
    return () => true;
  }

  const normalized = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
  const hasGlobMeta = normalized.includes('*') || normalized.includes('?');
  if (!hasGlobMeta) {
    const lowerNeedle = normalized.toLowerCase();
    return (relPath: string) => relPath.toLowerCase().includes(lowerNeedle);
  }

  const regex = globToRegExp(normalized);
  const matchBasenameToo = !normalized.includes('/');
  return (relPath: string) => {
    if (regex.test(relPath)) {
      return true;
    }
    if (matchBasenameToo) {
      const base = path.posix.basename(relPath);
      return regex.test(base);
    }
    return false;
  };
}

function sortDirentsAlphabetically(entries: Dirent[]): Dirent[] {
  return [...entries].sort((a, b) => {
    const lowerCmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return lowerCmp !== 0 ? lowerCmp : a.name.localeCompare(b.name);
  });
}

/**
 * Sandboxed read-only workspace file finder (`find_files`) supporting globs (`*`, `**`, `?`)
 * and case-insensitive path substring search without requiring shell approval.
 */
export function createFindFilesTool(): SandboxedTool {
  return {
    definition: {
      name: 'find_files',
      description:
        'Find files in the workspace by glob pattern (*, **, ?) or case-insensitive path substring. Automatically skips .git, node_modules, dist, target, .next, .turbo, __pycache__, and .venv.',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description:
              'Optional glob pattern (e.g. "*.ts", "src/**/*.tsx") or case-insensitive path substring (e.g. "kernel"). Omit to list workspace files.'
          },
          subPath: {
            type: 'string',
            description: 'Optional subdirectory relative to workspace root to search within (default: ".").'
          },
          maxResults: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_RESULTS,
            description: `Maximum matching paths to return (default: ${DEFAULT_MAX_RESULTS}, max: ${MAX_RESULTS}).`
          }
        },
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
        return { ok: false, output: 'find_files aborted before execution.' };
      }

      const rawPattern = args['pattern'];
      if (rawPattern !== undefined && typeof rawPattern !== 'string') {
        return { ok: false, output: 'Invalid argument: "pattern" must be a string when provided.' };
      }

      const rawSubPath = args['subPath'] ?? args['path'];
      if (rawSubPath !== undefined && typeof rawSubPath !== 'string') {
        return { ok: false, output: 'Invalid argument: "subPath" must be a string when provided.' };
      }
      const subPathRel = rawSubPath && rawSubPath.trim().length > 0 ? rawSubPath.trim() : '.';

      const rawMax = args['maxResults'];
      let maxResults = DEFAULT_MAX_RESULTS;
      if (rawMax !== undefined) {
        if (typeof rawMax !== 'number' || !Number.isInteger(rawMax) || rawMax < 1) {
          return {
            ok: false,
            output: `Invalid argument: "maxResults" must be an integer >= 1 (max ${MAX_RESULTS}).`
          };
        }
        maxResults = Math.min(MAX_RESULTS, rawMax);
      }

      let canonicalRoot: string;
      let canonicalStart: string;
      try {
        canonicalRoot = await fs.realpath(path.resolve(ctx.workspaceRoot));
        canonicalStart = await assertPathInSandbox(ctx.workspaceRoot, subPathRel, 'read');
      } catch (err) {
        if (err instanceof SandboxViolationError) {
          return { ok: false, output: err.message };
        }
        return {
          ok: false,
          output: `find_files failed to resolve subPath "${subPathRel}": ${err instanceof Error ? err.message : String(err)}`
        };
      }

      const matches: string[] = [];
      let truncated = false;
      const matcher = buildPathMatcher(rawPattern);

      try {
        const startStat = await fs.stat(canonicalStart);
        if (startStat.isFile()) {
          const rel = toPosixRelative(canonicalRoot, canonicalStart);
          if (matcher(rel)) {
            matches.push(rel);
          }
        } else if (startStat.isDirectory()) {
          const walk = async (dirPath: string): Promise<void> => {
            if (ctx.signal?.aborted || truncated) {
              return;
            }
            let entries: Dirent[];
            try {
              entries = sortDirentsAlphabetically(
                await fs.readdir(dirPath, { withFileTypes: true })
              );
            } catch {
              return;
            }

            for (const entry of entries) {
              if (ctx.signal?.aborted || truncated) {
                return;
              }
              if (entry.isSymbolicLink()) {
                continue;
              }
              const fullChild = path.join(dirPath, entry.name);
              if (entry.isDirectory()) {
                if (DEFAULT_IGNORED_DIRECTORY_NAMES.has(entry.name)) {
                  continue;
                }
                await walk(fullChild);
              } else if (entry.isFile()) {
                const rel = toPosixRelative(canonicalRoot, fullChild);
                if (matcher(rel)) {
                  if (matches.length >= maxResults) {
                    truncated = true;
                    return;
                  }
                  matches.push(rel);
                }
              }
            }
          };

          await walk(canonicalStart);
        } else {
          return { ok: false, output: `Path "${subPathRel}" is neither a file nor a directory.` };
        }
      } catch (err) {
        return {
          ok: false,
          output: `find_files failed to scan "${subPathRel}": ${err instanceof Error ? err.message : String(err)}`
        };
      }

      if (ctx.signal?.aborted) {
        return { ok: false, output: 'find_files aborted during scan.' };
      }

      matches.sort((a, b) => a.localeCompare(b));

      const displayStart = toPosixRelative(canonicalRoot, canonicalStart) || '.';
      if (matches.length === 0) {
        const patternHint = rawPattern?.trim() ? ` pattern "${rawPattern.trim()}"` : '';
        return {
          ok: true,
          output: `No files matched${patternHint} under "${displayStart}".`
        };
      }

      const header = `Found ${matches.length} file(s)${truncated ? ` (truncated at ${maxResults})` : ''}:`;
      return {
        ok: true,
        output: `${header}\n${matches.join('\n')}`
      };
    }
  };
}
