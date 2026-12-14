import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@consumagent/protocol';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';
import { computeSha256, formatNumberedLines, splitFileLines } from './utils.js';

function parseOptionalPositiveInt(
  value: unknown,
  fieldName: string
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return {
      ok: false,
      error: `INVALID_ARGS: "${fieldName}" must be a positive integer (>= 1).`
    };
  }
  return { ok: true, value };
}

export function createReadFileTool(): SandboxedTool {
  return {
    definition: {
      name: 'read_file',
      description:
        'Read a UTF-8 text file inside the project workspace with 1-based line numbers. Supports optional startLine and endLine range slicing and rejects binary files containing NUL bytes.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Relative or workspace-contained path of the file to read.'
          },
          startLine: {
            type: 'integer',
            minimum: 1,
            description: 'Optional 1-based inclusive start line number.'
          },
          endLine: {
            type: 'integer',
            minimum: 1,
            description: 'Optional 1-based inclusive end line number.'
          }
        },
        required: ['path'],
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
        return { ok: false, output: 'ABORTED: read_file was aborted.' };
      }

      const rawPath = args['path'];
      if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "path" must be a non-empty string.'
        };
      }

      const startParsed = parseOptionalPositiveInt(args['startLine'], 'startLine');
      if (!startParsed.ok) {
        return { ok: false, output: startParsed.error };
      }

      const endParsed = parseOptionalPositiveInt(args['endLine'], 'endLine');
      if (!endParsed.ok) {
        return { ok: false, output: endParsed.error };
      }

      const startLine = startParsed.value;
      const endLine = endParsed.value;
      if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "endLine" must be greater than or equal to "startLine".'
        };
      }

      let canonicalPath: string;
      try {
        canonicalPath = await assertPathInSandbox(ctx.workspaceRoot, rawPath, 'read');
      } catch (err) {
        if (err instanceof SandboxViolationError) {
          return { ok: false, output: `${err.code}: ${err.message}` };
        }
        return {
          ok: false,
          output: `SANDBOX_ERROR: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      let stat: Stats;
      try {
        stat = await fs.stat(canonicalPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          return { ok: false, output: `FILE_NOT_FOUND: File does not exist: ${rawPath}` };
        }
        return {
          ok: false,
          output: `FS_ERROR: Unable to stat "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
        };
      }

      if (!stat.isFile()) {
        return {
          ok: false,
          output: `NOT_A_FILE: Path is not a regular file: ${rawPath}`
        };
      }

      let buffer: Buffer;
      try {
        buffer = await fs.readFile(canonicalPath);
      } catch (err) {
        return {
          ok: false,
          output: `FS_ERROR: Failed to read "${rawPath}": ${err instanceof Error ? err.message : String(err)}`
        };
      }

      if (buffer.includes(0)) {
        return {
          ok: false,
          output: `BINARY_FILE_REJECTED: Refusing to read binary file containing NUL bytes: ${rawPath}`
        };
      }

      const fileSha256 = computeSha256(buffer);
      ctx.fileHashTracker?.set(canonicalPath, fileSha256);

      const content = buffer.toString('utf8');
      const lines = splitFileLines(content);

      if (lines.length === 0) {
        return {
          ok: true,
          output: '',
          fileSha256
        };
      }

      const effectiveStart = startLine ?? 1;
      if (effectiveStart > lines.length) {
        return {
          ok: false,
          output: `RANGE_OUT_OF_BOUNDS: startLine (${effectiveStart}) exceeds file length (${lines.length} lines).`,
          fileSha256
        };
      }

      const effectiveEnd = Math.min(endLine ?? lines.length, lines.length);
      const sliced = lines.slice(effectiveStart - 1, effectiveEnd);

      return {
        ok: true,
        output: formatNumberedLines(sliced, effectiveStart),
        fileSha256
      };
    }
  };
}
