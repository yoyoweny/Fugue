import * as path from 'node:path';
import type {
  PostToolVerificationHook,
  ToolExecutionContext,
  ToolExecutionResult,
  VerificationHookResult
} from '@consumagent/protocol';
import {
  createNonInteractiveEnv,
  killProcessGroup,
  spawnIsolatedShellCommand
} from './process-group.js';
import {
  DEFAULT_SHELL_TIMEOUT_MS,
  MAX_SHELL_TIMEOUT_MS,
  truncateHeadTail
} from './run-shell.js';
import { assertPathInSandbox, SandboxViolationError } from './sandbox.js';

export const DEFAULT_VERIFICATION_TIMEOUT_MS = DEFAULT_SHELL_TIMEOUT_MS;
export const DEFAULT_MAX_DIAGNOSTIC_CHARS = 4_000;

export interface CommandVerificationHookConfig {
  name: string;
  command: string;
  triggerTools?: readonly string[];
  fileExtensions?: readonly string[];
  timeoutMs?: number;
  maxDiagnosticChars?: number;
}

export interface TypecheckVerificationHookOptions {
  name?: string;
  command?: string;
  triggerTools?: readonly string[];
  fileExtensions?: readonly string[];
  timeoutMs?: number;
  maxDiagnosticChars?: number;
}

function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  if (trimmed.length === 0) {
    return '';
  }
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

/**
 * Bounded head+tail collector preventing runaway linter/compiler output from
 * exhausting memory while preserving both leading errors and trailing summary.
 */
class BoundedDiagnosticBuffer {
  private readonly maxChars: number;
  private readonly headReserve: number;
  private readonly tailReserve: number;
  private inMemory = '';
  private headBuf = '';
  private tailBuf = '';
  private totalChars = 0;
  private overflowed = false;

  constructor(maxChars: number) {
    this.maxChars = maxChars;
    this.headReserve = Math.ceil(maxChars * 0.35) + 64;
    this.tailReserve = Math.ceil(maxChars * 0.75) + 64;
  }

  append(chunk: string): void {
    if (chunk.length === 0) {
      return;
    }

    if (!this.overflowed) {
      this.inMemory += chunk;
      this.totalChars += chunk.length;
      if (this.totalChars > this.maxChars * 2) {
        this.overflowed = true;
        this.headBuf = this.inMemory.slice(0, this.headReserve);
        this.tailBuf = this.inMemory.slice(
          Math.max(0, this.inMemory.length - this.tailReserve)
        );
        this.inMemory = '';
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
  }

  render(prefix = ''): string {
    if (!this.overflowed) {
      const combined = `${prefix}${this.inMemory}`.trim();
      if (combined.length <= this.maxChars) {
        return combined;
      }
      return truncateHeadTail(combined, this.maxChars);
    }

    const combinedApprox = `${prefix}${this.headBuf}\n...\n${this.tailBuf}`.trim();
    if (combinedApprox.length <= this.maxChars) {
      return combinedApprox;
    }
    const marker = `\n... [Truncated verification output (${this.totalChars} total chars)] ...\n`;
    const budget = Math.max(0, this.maxChars - prefix.length - marker.length);
    const headLen = Math.floor(budget * 0.3);
    const tailLen = budget - headLen;
    const head = this.headBuf.slice(0, headLen);
    const tail = this.tailBuf.slice(Math.max(0, this.tailBuf.length - tailLen));
    const rendered = `${prefix}${head}${marker}${tail}`.trim();
    return rendered.length <= this.maxChars
      ? rendered
      : rendered.slice(0, this.maxChars);
  }
}

export class CommandVerificationHook implements PostToolVerificationHook {
  readonly name: string;
  private readonly command: string;
  private readonly triggerTools: ReadonlySet<string>;
  private readonly fileExtensions: ReadonlySet<string> | undefined;
  private readonly timeoutMs: number;
  private readonly maxDiagnosticChars: number;

  constructor(config: CommandVerificationHookConfig) {
    const trimmedName = config.name.trim();
    if (trimmedName.length === 0) {
      throw new Error('CommandVerificationHook requires a non-empty name.');
    }
    const trimmedCommand = config.command.trim();
    if (trimmedCommand.length === 0) {
      throw new Error('CommandVerificationHook requires a non-empty command.');
    }

    this.name = trimmedName;
    this.command = trimmedCommand;
    this.triggerTools = new Set(
      config.triggerTools !== undefined && config.triggerTools.length > 0
        ? config.triggerTools
        : ['edit_file']
    );

    if (config.fileExtensions !== undefined && config.fileExtensions.length > 0) {
      const normalized = config.fileExtensions
        .map(normalizeExtension)
        .filter((ext) => ext.length > 0);
      this.fileExtensions = normalized.length > 0 ? new Set(normalized) : undefined;
    } else {
      this.fileExtensions = undefined;
    }

    const rawTimeout = config.timeoutMs ?? DEFAULT_VERIFICATION_TIMEOUT_MS;
    if (!Number.isFinite(rawTimeout) || rawTimeout < 10) {
      throw new RangeError('CommandVerificationHook timeoutMs must be a finite number >= 10.');
    }
    this.timeoutMs = Math.min(Math.floor(rawTimeout), MAX_SHELL_TIMEOUT_MS);

    const rawMaxChars = config.maxDiagnosticChars ?? DEFAULT_MAX_DIAGNOSTIC_CHARS;
    if (!Number.isFinite(rawMaxChars) || rawMaxChars < 64) {
      throw new RangeError(
        'CommandVerificationHook maxDiagnosticChars must be a finite number >= 64.'
      );
    }
    this.maxDiagnosticChars = Math.floor(rawMaxChars);
  }

  shouldRun(
    toolName: string,
    args: Record<string, unknown>,
    result: ToolExecutionResult
  ): boolean {
    if (!result.ok) {
      return false;
    }
    if (!this.triggerTools.has(toolName)) {
      return false;
    }
    if (this.fileExtensions === undefined) {
      return true;
    }

    const rawPath = args['path'];
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      return false;
    }
    const ext = path.extname(rawPath.trim()).toLowerCase();
    return ext.length > 0 && this.fileExtensions.has(ext);
  }

  async run(
    ctx: ToolExecutionContext,
    _toolName: string,
    _args: Record<string, unknown>
  ): Promise<VerificationHookResult> {
    const startedAt = Date.now();

    if (ctx.signal?.aborted) {
      return {
        hookName: this.name,
        ok: false,
        diagnostics: `VERIFICATION_ABORTED: Verification hook "${this.name}" was aborted before execution.`,
        durationMs: Math.max(0, Date.now() - startedAt)
      };
    }

    let cwd: string;
    try {
      cwd = await assertPathInSandbox(ctx.workspaceRoot, '.', 'read');
    } catch (err) {
      const detail =
        err instanceof SandboxViolationError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      return {
        hookName: this.name,
        ok: false,
        diagnostics: truncateHeadTail(detail, this.maxDiagnosticChars),
        durationMs: Math.max(0, Date.now() - startedAt)
      };
    }

    const env = createNonInteractiveEnv();
    const outputBuffer = new BoundedDiagnosticBuffer(this.maxDiagnosticChars);

    return new Promise<VerificationHookResult>((resolve) => {
      let settled = false;
      let timedOut = false;
      let aborted = false;

      const child = spawnIsolatedShellCommand(this.command, cwd, env);

      const onAbort = (): void => {
        aborted = true;
        killProcessGroup(child.pid);
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child.pid);
      }, this.timeoutMs);

      const cleanupListeners = (): void => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);
      };

      ctx.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        outputBuffer.append(chunk);
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        outputBuffer.append(chunk);
      });

      child.on('error', (err: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupListeners();
        resolve({
          hookName: this.name,
          ok: false,
          diagnostics: outputBuffer.render(`VERIFICATION_SPAWN_ERROR: ${err.message}\n`),
          durationMs: Math.max(0, Date.now() - startedAt)
        });
      });

      child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupListeners();
        const durationMs = Math.max(0, Date.now() - startedAt);

        if (timedOut) {
          resolve({
            hookName: this.name,
            ok: false,
            diagnostics: outputBuffer.render(
              `VERIFICATION_TIMED_OUT: Hook "${this.name}" exceeded ${this.timeoutMs}ms and its process group was killed.\n`
            ),
            durationMs
          });
          return;
        }

        if (aborted) {
          resolve({
            hookName: this.name,
            ok: false,
            diagnostics: outputBuffer.render(
              `VERIFICATION_ABORTED: Hook "${this.name}" was aborted and its process group was killed.\n`
            ),
            durationMs
          });
          return;
        }

        if (code === 0) {
          resolve({
            hookName: this.name,
            ok: true,
            diagnostics: '',
            durationMs
          });
          return;
        }

        const rendered = outputBuffer.render();
        const fallbackHeader =
          code !== null
            ? `Verification hook "${this.name}" exited with code ${code}.`
            : `Verification hook "${this.name}" terminated by signal ${signal ?? 'UNKNOWN'}.`;
        const diagnostics = rendered.length > 0 ? rendered : fallbackHeader;

        resolve({
          hookName: this.name,
          ok: false,
          diagnostics,
          durationMs
        });
      });
    });
  }
}

export function createCommandVerificationHook(
  config: CommandVerificationHookConfig
): CommandVerificationHook {
  return new CommandVerificationHook(config);
}

export function createTypecheckVerificationHook(
  options?: TypecheckVerificationHookOptions
): CommandVerificationHook {
  return new CommandVerificationHook({
    name: options?.name ?? 'typecheck',
    command: options?.command ?? 'npx tsc --noEmit',
    triggerTools: options?.triggerTools ?? ['edit_file'],
    fileExtensions: options?.fileExtensions ?? ['.ts', '.tsx'],
    timeoutMs: options?.timeoutMs ?? DEFAULT_VERIFICATION_TIMEOUT_MS,
    maxDiagnosticChars: options?.maxDiagnosticChars ?? DEFAULT_MAX_DIAGNOSTIC_CHARS
  });
}
