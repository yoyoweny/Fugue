import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import {
  atomicWriteFile,
  withMutationLock,
  writePreEditSnapshot
} from '../file-mutation.js';
import { assertPathInSandbox, SandboxViolationError } from '../sandbox.js';
import { computeSha256 } from '../utils.js';
import { buildClosestRegionDiagnostic } from './diagnostics.js';
import { findAllOccurrences, lineNumberAtOffset } from './indent-utils.js';
import { tryCrlfNormalizedMatch, tryIndentNormalizedMatch } from './matcher.js';
import type { EditMatchLevel } from './types.js';

export function createEditFileTool(): SandboxedTool {
  return {
    definition: {
      name: 'edit_file',
      description:
        'Apply a targeted text replacement to an existing UTF-8 file inside the project workspace. Enforces optimistic concurrency control (OCC), 3-level tolerant matching (exact, line-ending/indentation normalized, and line-similarity diagnostic fallback), copy-on-write snapshot backup, and atomic replacement.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Relative or workspace-contained path of the file to edit.'
          },
          target: {
            type: 'string',
            description: 'Exact existing text block to replace.'
          },
          replacement: {
            type: 'string',
            description: 'Replacement text block (may be empty to delete target).'
          }
        },
        required: ['path', 'target', 'replacement'],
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
        return { ok: false, output: 'ABORTED: edit_file was aborted.' };
      }

      const rawPath = args['path'];
      const target = args['target'];
      const replacement = args['replacement'];

      if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "path" must be a non-empty string.'
        };
      }
      if (typeof target !== 'string' || target.length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "target" must be a non-empty string.'
        };
      }
      if (typeof replacement !== 'string') {
        return {
          ok: false,
          output: 'INVALID_ARGS: "replacement" must be a string.'
        };
      }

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
              return { ok: false, output: 'ABORTED: edit_file was aborted.' };
            }

            let originalStat: Stats;
            try {
              originalStat = await fs.stat(canonicalPath);
            } catch (err) {
              const code = (err as NodeJS.ErrnoException).code;
              if (code === 'ENOENT') {
                return {
                  ok: false,
                  output: `FILE_NOT_FOUND: Cannot edit non-existent file: ${rawPath}`
                };
              }
              return {
                ok: false,
                output: `FS_ERROR: Unable to stat "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            if (!originalStat.isFile()) {
              return {
                ok: false,
                output: `NOT_A_FILE: Path is not a regular file: ${rawPath}`
              };
            }

            let originalBuffer: Buffer;
            try {
              originalBuffer = await fs.readFile(canonicalPath);
            } catch (err) {
              return {
                ok: false,
                output: `FS_ERROR: Failed to read "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            if (originalBuffer.includes(0)) {
              return {
                ok: false,
                output: `BINARY_FILE_REJECTED: Refusing to edit binary file containing NUL bytes: ${rawPath}`
              };
            }

            const currentSha256 = computeSha256(originalBuffer);
            const originalContent = originalBuffer.toString('utf8');

            // Optimistic Concurrency Control (OCC)
            const trackedSha256 = ctx.fileHashTracker?.get(canonicalPath);
            if (trackedSha256 !== undefined && trackedSha256 !== currentSha256) {
              const diagnostic = buildClosestRegionDiagnostic(originalContent, target, 20);
              return {
                ok: false,
                fileSha256: currentSha256,
                output: [
                  `STALE_FILE_STATE: "${rawPath}" was modified on disk since your last read.`,
                  `Expected sha256: ${trackedSha256}`,
                  `Current sha256:  ${currentSha256}`,
                  `Latest surrounding lines (${diagnostic.startLine}-${diagnostic.endLine}):`,
                  '',
                  diagnostic.snippet
                ].join('\n')
              };
            }

            // Level 1: Exact byte/string unique match
            let newContent: string | undefined;
            let matchLevel: EditMatchLevel | undefined;

            const exactIndices = findAllOccurrences(originalContent, target);
            if (exactIndices.length > 1) {
              const matchLines = exactIndices.map((idx) =>
                lineNumberAtOffset(originalContent, idx)
              );
              return {
                ok: false,
                fileSha256: currentSha256,
                output: `AMBIGUOUS_MATCH: Found ${exactIndices.length} exact occurrences of target in "${rawPath}" (lines ${matchLines.join(', ')}). Include at least 3 surrounding context lines above and below to uniquely identify the edit target.`
              };
            }

            if (exactIndices.length === 1) {
              const matchIdx = exactIndices[0];
              if (matchIdx !== undefined) {
                newContent =
                  originalContent.slice(0, matchIdx) +
                  replacement +
                  originalContent.slice(matchIdx + target.length);
                matchLevel = 'L1_EXACT';
              }
            }

            // Level 2: CRLF/LF and common indentation normalized unique match
            if (newContent === undefined) {
              const crlfOutcome = tryCrlfNormalizedMatch(originalContent, target, replacement);
              if (crlfOutcome.status === 'ambiguous') {
                return {
                  ok: false,
                  fileSha256: currentSha256,
                  output: `AMBIGUOUS_MATCH: Found ${crlfOutcome.matchLines?.length ?? 2} line-ending-normalized occurrences of target in "${rawPath}" (lines ${(crlfOutcome.matchLines ?? []).join(', ')}). Include at least 3 surrounding context lines above and below to uniquely identify the edit target.`
                };
              }
              if (crlfOutcome.status === 'unique' && crlfOutcome.newContent !== undefined) {
                newContent = crlfOutcome.newContent;
                matchLevel = 'L2_NORMALIZED';
              }
            }

            if (newContent === undefined) {
              const indentOutcome = tryIndentNormalizedMatch(
                originalContent,
                target,
                replacement
              );
              if (indentOutcome.status === 'ambiguous') {
                return {
                  ok: false,
                  fileSha256: currentSha256,
                  output: `AMBIGUOUS_MATCH: Found ${indentOutcome.matchLines?.length ?? 2} indentation-normalized occurrences of target in "${rawPath}" (lines ${(indentOutcome.matchLines ?? []).join(', ')}). Include at least 3 surrounding context lines above and below to uniquely identify the edit target.`
                };
              }
              if (indentOutcome.status === 'unique' && indentOutcome.newContent !== undefined) {
                newContent = indentOutcome.newContent;
                matchLevel = 'L2_NORMALIZED';
              }
            }

            // Level 3: Line-similarity closest region diagnostic (+/- 20 lines)
            if (newContent === undefined || matchLevel === undefined) {
              const diagnostic = buildClosestRegionDiagnostic(originalContent, target, 20);
              return {
                ok: false,
                fileSha256: currentSha256,
                output: [
                  `TARGET_NOT_FOUND: Failed to locate target in "${rawPath}" after L1 (exact) and L2 (line-ending & indentation normalized) matching.`,
                  `Closest matching region (lines ${diagnostic.startLine}-${diagnostic.endLine}, similarity ${Math.round(diagnostic.score * 100)}%):`,
                  '',
                  diagnostic.snippet
                ].join('\n')
              };
            }

            // Copy-on-Write snapshot before atomic replacement
            let snapshotPath: string;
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
                output: `SNAPSHOT_ERROR: Failed to write pre-edit snapshot for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            // Atomic write via same-directory temporary file + fs.rename
            const newBuffer = Buffer.from(newContent, 'utf8');
            try {
              await atomicWriteFile(canonicalPath, newBuffer, originalStat.mode & 0o777);
            } catch (err) {
              return {
                ok: false,
                snapshotPath,
                fileSha256: currentSha256,
                output: `WRITE_ERROR: Atomic write failed for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
              };
            }

            const newSha256 = computeSha256(newBuffer);
            ctx.fileHashTracker?.set(canonicalPath, newSha256);

            return {
              ok: true,
              snapshotPath,
              fileSha256: newSha256,
              output: `Edited "${rawPath}" successfully (match=${matchLevel}, sha256=${newSha256.slice(0, 12)}, snapshot=${snapshotPath}).`
            };
          }
        );
      } catch (err) {
        if (ctx.signal?.aborted) {
          return { ok: false, output: 'ABORTED: edit_file was aborted while awaiting file lease.' };
        }
        return {
          ok: false,
          output: `FILE_LEASE_ERROR: Failed to acquire write lease for "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  };
}
