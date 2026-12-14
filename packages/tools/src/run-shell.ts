import { randomUUID } from 'node:crypto';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@consumagent/protocol';
import {
  createNonInteractiveEnv,
  killProcessGroup,
  spawnIsolatedShellCommand
} from './process-group.js';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';
import { sanitizePathSegment } from './utils.js';

export const MAX_SHELL_OUTPUT_CHARS = 16_000;
export const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
export const MAX_SHELL_TIMEOUT_MS = 600_000;

export interface RunShellToolOptions {
  /** Override maximum output budget in characters before 30%/70% truncation (default: 16,000). */
  maxOutputChars?: number;
  /** Default timeout in milliseconds when caller omits `timeoutMs` (default: 30,000). */
  defaultTimeoutMs?: number;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

function safeSliceHead(text: string, maxLen: number): string {
  if (maxLen <= 0) {
    return '';
  }
  if (maxLen >= text.length) {
    return text;
  }
  let end = maxLen;
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end);
}

function safeSliceTail(text: string, maxLen: number): string {
  if (maxLen <= 0) {
    return '';
  }
  if (maxLen >= text.length) {
    return text;
  }
  let start = text.length - maxLen;
  if (start < text.length && isLowSurrogate(text.charCodeAt(start))) {
    start += 1;
  }
  return text.slice(start);
}

function assembleHeadTail(params: {
  headSource: string;
  tailSource: string;
  totalChars: number;
  maxChars: number;
  prefix: string;
  artifactPath?: string;
}): string {
  const artifactHint =
    params.artifactPath !== undefined
      ? ` Full output archived at: ${params.artifactPath}`
      : '';

  // Estimate marker length with upper-bound omitted char count, then compute exact budgets.
  const draftMarker = `\n\n... [Truncated ${params.totalChars} chars (30% head / 70% tail preserved).${artifactHint}] ...\n\n`;
  const availableBudget = params.maxChars - params.prefix.length - draftMarker.length;

  if (availableBudget <= 20) {
    const minimalMarker = `\n...[truncated]...\n`;
    const minimalBudget = Math.max(
      0,
      params.maxChars - params.prefix.length - minimalMarker.length
    );
    const headLen = Math.floor(minimalBudget * 0.3);
    const tailLen = minimalBudget - headLen;
    return (
      params.prefix +
      safeSliceHead(params.headSource, headLen) +
      minimalMarker +
      safeSliceTail(params.tailSource, tailLen)
    );
  }

  const headBudget = Math.floor(availableBudget * 0.3);
  const tailBudget = availableBudget - headBudget;
  const head = safeSliceHead(params.headSource, headBudget);
  const tail = safeSliceTail(params.tailSource, tailBudget);
  const omittedChars = Math.max(0, params.totalChars - head.length - tail.length);
  const finalMarker = `\n\n... [Truncated ${omittedChars} chars (30% head / 70% tail preserved).${artifactHint}] ...\n\n`;

  return `${params.prefix}${head}${finalMarker}${tail}`;
}

/**
 * Truncates text exceeding `maxChars` using a 30% Head + 70% Tail budget.
 */
export function truncateHeadTail(
  text: string,
  maxChars = MAX_SHELL_OUTPUT_CHARS,
  artifactPath?: string
): string {
  if (text.length <= maxChars) {
    return text;
  }
  return assembleHeadTail({
    headSource: text,
    tailSource: text,
    totalChars: text.length,
    maxChars,
    prefix: '',
    artifactPath
  });
}

/**
 * Streaming dual-ended output collector:
 * - Holds output in memory while `totalChars <= maxChars`.
 * - Upon overflow, lazily streams all bytes (past & future) into `artifactDir`
 *   while retaining only bounded Head (~30%) and Tail (~70%) buffers in RAM.
 */
class DualEndedArtifactBuffer {
  private readonly maxChars: number;
  private readonly headReserve: number;
  private readonly tailReserve: number;
  private readonly artifactDir: string;
  private readonly runId: string;

  private inMemory = '';
  private headBuf = '';
  private tailBuf = '';
  private totalChars = 0;
  private spilled = false;
  private artifactPath: string | undefined;
  private writeStream: fsSync.WriteStream | undefined;
  private streamError: Error | undefined;

  constructor(maxChars: number, artifactDir: string, runId: string) {
    this.maxChars = maxChars;
    this.headReserve = Math.ceil(maxChars * 0.35) + 64;
    this.tailReserve = Math.ceil(maxChars * 0.75) + 64;
    this.artifactDir = artifactDir;
    this.runId = runId;
  }

  append(chunk: string): void {
    if (chunk.length === 0) {
      return;
    }

    if (!this.spilled) {
      this.inMemory += chunk;
      this.totalChars += chunk.length;

      if (this.totalChars > this.maxChars) {
        this.transitionToSpill();
      }
      return;
    }

    this.totalChars += chunk.length;
    if (this.headBuf.length < this.headReserve) {
      const needed = this.headReserve - this.headBuf.length;
      this.headBuf += chunk.slice(0, needed);
    }

    this.tailBuf += chunk;
    if (this.tailBuf.length > this.tailReserve * 2) {
      this.tailBuf = this.tailBuf.slice(this.tailBuf.length - this.tailReserve);
    }

    if (this.writeStream !== undefined && this.streamError === undefined) {
      this.writeStream.write(chunk);
    }
  }

  private transitionToSpill(): void {
    this.spilled = true;
    this.headBuf = this.inMemory.slice(0, this.headReserve);
    this.tailBuf =
      this.inMemory.length > this.tailReserve
        ? this.inMemory.slice(this.inMemory.length - this.tailReserve)
        : this.inMemory;

    const snapshotPrefix = this.inMemory;
    this.inMemory = '';

    try {
      fsSync.mkdirSync(this.artifactDir, { recursive: true });
      const fileName = `shell-${sanitizePathSegment(this.runId)}-${Date.now()}-${randomUUID().slice(0, 8)}.log`;
      this.artifactPath = path.join(this.artifactDir, fileName);
      this.writeStream = fsSync.createWriteStream(this.artifactPath, {
        encoding: 'utf8'
      });
      this.writeStream.on('error', (err) => {
        this.streamError = err;
      });
      this.writeStream.write(snapshotPrefix);
    } catch (err) {
      this.streamError = err instanceof Error ? err : new Error(String(err));
      this.artifactPath = undefined;
      this.writeStream = undefined;
    }
  }

  async finalize(prefix: string): Promise<{
    output: string;
    archivedArtifactPath?: string;
  }> {
    if (!this.spilled && prefix.length + this.inMemory.length > this.maxChars) {
      this.transitionToSpill();
    }

    if (this.writeStream !== undefined) {
      const stream = this.writeStream;
      await new Promise<void>((resolve) => {
        if (
          this.streamError !== undefined ||
          stream.destroyed ||
          stream.writableFinished
        ) {
          resolve();
          return;
        }
        let done = false;
        const finishOnce = (): void => {
          if (done) {
            return;
          }
          done = true;
          resolve();
        };
        stream.once('finish', finishOnce);
        stream.once('close', finishOnce);
        stream.once('error', finishOnce);
        stream.end();
      });
    }

    const archivedPath =
      this.streamError === undefined ? this.artifactPath : undefined;

    if (!this.spilled) {
      return { output: `${prefix}${this.inMemory}` };
    }

    return {
      output: assembleHeadTail({
        headSource: this.headBuf,
        tailSource: this.tailBuf,
        totalChars: this.totalChars,
        maxChars: this.maxChars,
        prefix,
        artifactPath: archivedPath
      }),
      archivedArtifactPath: archivedPath
    };
  }
}

export function createRunShellTool(options?: RunShellToolOptions): SandboxedTool {
  const maxOutputChars = options?.maxOutputChars ?? MAX_SHELL_OUTPUT_CHARS;
  const defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;

  return {
    definition: {
      name: 'run_shell',
      description:
        'Execute a non-interactive shell command inside the project workspace within an isolated process group. Enforces whole-process-group termination on timeout or abort, injects non-interactive environment variables, and truncates outputs over 16,000 characters (30% head + 70% tail) while archiving full logs.',
      inputSchema: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Shell command string to execute.'
          },
          timeoutMs: {
            type: 'integer',
            minimum: 10,
            maximum: MAX_SHELL_TIMEOUT_MS,
            description: `Optional execution timeout in milliseconds (default: ${defaultTimeoutMs}).`
          }
        },
        required: ['command'],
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
        return {
          ok: false,
          output: 'COMMAND_ABORTED: Command was aborted before execution.'
        };
      }

      const command = args['command'];
      if (typeof command !== 'string' || command.trim().length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGS: "command" must be a non-empty string.'
        };
      }

      let timeoutMs = defaultTimeoutMs;
      const rawTimeout = args['timeoutMs'];
      if (rawTimeout !== undefined) {
        if (
          typeof rawTimeout !== 'number' ||
          !Number.isFinite(rawTimeout) ||
          rawTimeout < 10
        ) {
          return {
            ok: false,
            output: 'INVALID_ARGS: "timeoutMs" must be a finite number >= 10.'
          };
        }
        timeoutMs = Math.min(Math.floor(rawTimeout), MAX_SHELL_TIMEOUT_MS);
      }

      let cwd: string;
      try {
        cwd = await assertPathInSandbox(ctx.workspaceRoot, '.', 'read');
      } catch (err) {
        if (err instanceof SandboxViolationError) {
          return { ok: false, output: `${err.code}: ${err.message}` };
        }
        return {
          ok: false,
          output: `SANDBOX_ERROR: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      const env = createNonInteractiveEnv();

      const buffer = new DualEndedArtifactBuffer(
        maxOutputChars,
        ctx.artifactDir,
        ctx.runId
      );

      return new Promise<ToolExecutionResult>((resolve) => {
        let settled = false;
        let timedOut = false;
        let aborted = false;

        const child = spawnIsolatedShellCommand(command, cwd, env);

        const onAbort = (): void => {
          aborted = true;
          killProcessGroup(child.pid);
        };

        const timer = setTimeout(() => {
          timedOut = true;
          killProcessGroup(child.pid);
        }, timeoutMs);

        const cleanupListeners = (): void => {
          clearTimeout(timer);
          ctx.signal?.removeEventListener('abort', onAbort);
        };

        ctx.signal?.addEventListener('abort', onAbort, { once: true });

        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => {
          buffer.append(chunk);
        });

        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk: string) => {
          buffer.append(chunk);
        });

        child.on('error', (err: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanupListeners();
          void buffer.finalize(`SPAWN_ERROR: ${err.message}\n`).then((finalized) => {
            resolve({
              ok: false,
              output: finalized.output,
              archivedArtifactPath: finalized.archivedArtifactPath
            });
          });
        });

        child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanupListeners();

          let prefix = '';
          let ok = false;

          if (timedOut) {
            prefix = `COMMAND_TIMED_OUT: Command exceeded timeout of ${timeoutMs}ms and its process group was killed.\n`;
          } else if (aborted) {
            prefix =
              'COMMAND_ABORTED: Command was aborted and its process group was killed.\n';
          } else if (code === 0) {
            ok = true;
          } else if (code !== null) {
            prefix = `EXIT_CODE: ${code}\n`;
          } else {
            prefix = `TERMINATED_BY_SIGNAL: ${signal ?? 'UNKNOWN'}\n`;
          }

          void buffer.finalize(prefix).then((finalized) => {
            resolve({
              ok,
              output: finalized.output,
              archivedArtifactPath: finalized.archivedArtifactPath
            });
          });
        });
      });
    }
  };
}
