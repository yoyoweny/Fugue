import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@consumagent/protocol';
import {
  atomicWriteFile,
  withMutationLock,
  writePreEditSnapshot
} from './file-mutation.js';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';
import {
  computeSha256,
  formatNumberedLines,
  splitFileLines
} from './utils.js';

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

export function createWriteFileTool(): SandboxedTool {
  return {
    definition: {
      name: 'write_file',
      description:
        'Create a new UTF-8 file inside the project workspace (or explicitly replace an existing file when overwrite=true). Automatically creates missing parent directories within the sandbox, enforces OCC and pre-edit snapshots when overwriting existing files, and writes atomically.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Relative or workspace-contained path of the file to write.'
          },
          content: {
            type: 'string',
            description: 'Full UTF-8 text content to write.'
          },
          overwrite: {
            type: 'boolean',
            description:
              'Allow overwriting an existing file (default: false). Prefer edit_file for targeted changes to existing files.'
          }
        },
        required: ['path', 'content'],
        additionalProperties: false
      },
      defaultPermission: 'ask_user',
      readOnly: false
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      if (ctx.signal?.aborted) {
        return { ok: false, output: 'ABORTED: write_file was aborted.' };
      }

      const rawPath = args['path'];
      const content = args['content'];
      const rawOverwrite = args['overwrite'];

      if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "path" must be a non-empty string.'
        };
      }
      if (typeof content !== 'string') {
        return {
          ok: false,
          output: 'INVALID_ARGS: "content" must be a string.'
        };
      }
      if (rawOverwrite !== undefined && typeof rawOverwrite !== 'boolean') {
        return {
          ok: false,
          output: 'INVALID_ARGS: "overwrite" must be a boolean when provided.'
        };
      }
      const overwrite = rawOverwrite === true;

      let canonicalPath: string;
      try {
        canonicalPath = await assertPathInSandbox(ctx.workspaceRoot, rawPath, 'write');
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
        return await withMutationLock(
          ctx,
          canonicalPath,
          async (): Promise<ToolExecutionResult> => {
            if (ctx.signal?.aborted) {
              return { ok: false, output: 'ABORTED: write_file was aborted.' };
            }

            let existingStat: Stats | undefined;
            try {
              existingStat = await fs.stat(canonicalPath);
            } catch (err) {
              if (!isEnoent(err)) {
                return {
                  ok: false,
                  output: `FS_ERROR: Unable to stat "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
                };
              }
            }

            let snapshotPath: string | undefined;
            let fileMode: number | undefined;

            if (existingStat !== undefined) {
              if (!existingStat.isFile()) {
                return {
                  ok: false,
                  output: `NOT_A_FILE: Cannot write to existing non-file path: ${rawPath}`
                };
              }

              if (!overwrite) {
                return {
                  ok: false,
                  output: `FILE_ALREADY_EXISTS: "${rawPath}" already exists. Use edit_file for targeted changes or explicitly pass overwrite: true to replace the entire file.`
                };
              }

              let originalBuffer: Buffer;
              try {
                originalBuffer = await fs.readFile(canonicalPath);
              } catch (err) {
                return {
                  ok: false,
                  output: `FS_ERROR: Failed to read existing file "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
                };
              }

              const currentSha256 = computeSha256(originalBuffer);

              // Optimistic Concurrency Control (OCC) when overwriting a tracked file
              const trackedSha256 = ctx.fileHashTracker?.get(canonicalPath);
              if (trackedSha256 !== undefined && trackedSha256 !== currentSha256) {
                const preview = originalBuffer.includes(0)
                  ? '(binary file on disk)'
                  : formatNumberedLines(
                      splitFileLines(originalBuffer.toString('utf8')).slice(0, 40),
                      1
                    );
                return {
                  ok: false,
                  fileSha256: currentSha256,
                  output: [
                    `STALE_FILE_STATE: "${rawPath}" was modified on disk since your last read.`,
                    `Expected sha256: ${trackedSha256}`,
                    `Current sha256:  ${currentSha256}`,
                    'Latest file preview (first 40 lines):',
                    '',
                    preview
                  ].join('\n')
                };
              }

              try {
                snapshotPath = await writePreEditSnapshot(
                  ctx.snapshotDir,
                  ctx.runId,
                  canonicalPath,
                  originalBuffer,
                  currentSha256
                );
              } catch (err) {
                return {
                  ok: false,
                  fileSha256: currentSha256,
                  output: `SNAPSHOT_ERROR: Failed to write pre-overwrite snapshot for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
                };
              }

              fileMode = existingStat.mode & 0o777;
            } else {
              // Ensure parent directory stays inside sandbox before and after mkdir
              const parentDir = path.dirname(canonicalPath);
              try {
                await assertPathInSandbox(ctx.workspaceRoot, parentDir, 'write');
                await fs.mkdir(parentDir, { recursive: true });
                await assertPathInSandbox(ctx.workspaceRoot, rawPath, 'write');
              } catch (err) {
                if (err instanceof SandboxViolationError) {
                  return { ok: false, output: `${err.code}: ${err.message}` };
                }
                return {
                  ok: false,
                  output: `FS_ERROR: Failed to prepare parent directory for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
                };
              }
            }

            const newBuffer = Buffer.from(content, 'utf8');
            try {
              await atomicWriteFile(canonicalPath, newBuffer, fileMode);
            } catch (err) {
              return {
                ok: false,
                snapshotPath,
                output: `WRITE_ERROR: Atomic write failed for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            const newSha256 = computeSha256(newBuffer);
            ctx.fileHashTracker?.set(canonicalPath, newSha256);

            return {
              ok: true,
              snapshotPath,
              fileSha256: newSha256,
              output:
                existingStat !== undefined
                  ? `Overwrote "${rawPath}" successfully (bytes=${newBuffer.length}, sha256=${newSha256.slice(0, 12)}, snapshot=${snapshotPath ?? 'none'}).`
                  : `Created "${rawPath}" successfully (bytes=${newBuffer.length}, sha256=${newSha256.slice(0, 12)}).`
            };
          }
        );
      } catch (err) {
        if (ctx.signal?.aborted) {
          return {
            ok: false,
            output: 'ABORTED: write_file was aborted while awaiting file lease.'
          };
        }
        return {
          ok: false,
          output: `FILE_LEASE_ERROR: Failed to acquire write lease for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  };
}
