import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';

const DEFAULT_DEPTH = 2;
const MAX_DEPTH = 4;
const DEFAULT_MAX_ENTRIES = 200;
const MAX_ENTRIES = 500;

export const DEFAULT_IGNORED_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
  'target',
  '.next',
  '.turbo',
  '__pycache__',
  '.venv'
]);

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  }
  const mb = kb / 1024;
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(1))} MB`;
}

function toPosixRelative(workspaceRoot: string, fullPath: string): string {
  const rel = path.relative(workspaceRoot, fullPath);
  if (!rel || rel === '.') {
    return '.';
  }
  return rel.split(path.sep).join('/');
}

function sortDirents(entries: Dirent[]): Dirent[] {
  return [...entries].sort((a, b) => {
    const aDir = a.isDirectory() ? 0 : 1;
    const bDir = b.isDirectory() ? 0 : 1;
    if (aDir !== bDir) {
      return aDir - bDir;
    }
    const lowerCmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return lowerCmp !== 0 ? lowerCmp : a.name.localeCompare(b.name);
  });
}

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number | undefined {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min) {
    return undefined;
  }
  return Math.min(max, raw);
}

/**
 * Sandboxed read-only directory listing tool (`list_dir`) for zero-approval repository exploration.
 */
export function createListDirTool(): SandboxedTool {
  return {
    definition: {
      name: 'list_dir',
      description:
        'List files and directories inside the workspace as a compact indented tree. Automatically skips noisy build/dependency folders (.git, node_modules, dist, target, .next, .turbo, __pycache__, .venv).',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Directory path relative to workspace root (default: ".").'
          },
          depth: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_DEPTH,
            description: `Maximum directory traversal depth (default: ${DEFAULT_DEPTH}, max: ${MAX_DEPTH}).`
          },
          maxEntries: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_ENTRIES,
            description: `Maximum entries to return (default: ${DEFAULT_MAX_ENTRIES}, max: ${MAX_ENTRIES}).`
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
        return { ok: false, output: 'list_dir aborted before execution.' };
      }

      const rawPath = args['path'];
      if (rawPath !== undefined && typeof rawPath !== 'string') {
        return { ok: false, output: 'Invalid argument: "path" must be a string when provided.' };
      }
      const targetRel = rawPath && rawPath.trim().length > 0 ? rawPath.trim() : '.';

      const depth = parseBoundedInt(args['depth'], DEFAULT_DEPTH, 1, MAX_DEPTH);
      if (depth === undefined) {
        return {
          ok: false,
          output: `Invalid argument: "depth" must be an integer >= 1 (max ${MAX_DEPTH}).`
        };
      }

      const maxEntries = parseBoundedInt(
        args['maxEntries'],
        DEFAULT_MAX_ENTRIES,
        1,
        MAX_ENTRIES
      );
      if (maxEntries === undefined) {
        return {
          ok: false,
          output: `Invalid argument: "maxEntries" must be an integer >= 1 (max ${MAX_ENTRIES}).`
        };
      }

      let canonicalRoot: string;
      let canonicalTarget: string;
      try {
        canonicalRoot = await fs.realpath(path.resolve(ctx.workspaceRoot));
        canonicalTarget = await assertPathInSandbox(ctx.workspaceRoot, targetRel, 'read');
      } catch (err) {
        if (err instanceof SandboxViolationError) {
          return { ok: false, output: err.message };
        }
        return {
          ok: false,
          output: `list_dir failed to resolve path "${targetRel}": ${err instanceof Error ? err.message : String(err)}`
        };
      }

      try {
        const stat = await fs.stat(canonicalTarget);
        if (!stat.isDirectory()) {
          return {
            ok: false,
            output: `Path "${targetRel}" is not a directory. Use read_file to inspect a file.`
          };
        }
      } catch (err) {
        return {
          ok: false,
          output: `Failed to access directory "${targetRel}": ${err instanceof Error ? err.message : String(err)}`
        };
      }

      const lines: string[] = [];
      let truncated = false;

      const walk = async (dirPath: string, currentDepth: number): Promise<void> => {
        if (ctx.signal?.aborted || truncated) {
          return;
        }
        let entries: Dirent[];
        try {
          entries = sortDirents(await fs.readdir(dirPath, { withFileTypes: true }));
        } catch {
          return;
        }

        const indent = '  '.repeat(currentDepth - 1);
        for (const entry of entries) {
          if (ctx.signal?.aborted || truncated) {
            return;
          }
          if (entry.isDirectory() && DEFAULT_IGNORED_DIRECTORY_NAMES.has(entry.name)) {
            continue;
          }

          if (lines.length >= maxEntries) {
            truncated = true;
            return;
          }

          const fullChild = path.join(dirPath, entry.name);
          if (entry.isSymbolicLink()) {
            lines.push(`${indent}${entry.name} -> [symlink]`);
            continue;
          }

          if (entry.isDirectory()) {
            lines.push(`${indent}${entry.name}/`);
            if (currentDepth < depth) {
              await walk(fullChild, currentDepth + 1);
            }
          } else {
            let sizeLabel = '';
            try {
              const fileStat = await fs.stat(fullChild);
              sizeLabel = ` (${formatByteSize(fileStat.size)})`;
            } catch {
              // Omit size if unreadable.
            }
            lines.push(`${indent}${entry.name}${sizeLabel}`);
          }
        }
      };

      await walk(canonicalTarget, 1);

      if (ctx.signal?.aborted) {
        return { ok: false, output: 'list_dir aborted during traversal.' };
      }

      const displayPath = toPosixRelative(canonicalRoot, canonicalTarget);
      if (lines.length === 0) {
        return {
          ok: true,
          output: `Directory: ${displayPath} (empty)`
        };
      }

      const header = `Directory: ${displayPath} (depth=${depth}, entries=${lines.length}${truncated ? `, truncated at ${maxEntries}` : ''})`;
      return {
        ok: true,
        output: `${header}\n${lines.join('\n')}`
      };
    }
  };
}
