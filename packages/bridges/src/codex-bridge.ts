import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import type { EventEnvelope } from '@consumagent/protocol';
import {
  addUsage,
  BridgeEventSequencer,
  createEmptyUsage,
  formatErrorMessage,
  isRecord,
  parseUsageObject,
  truncatePreview
} from './bridge-utils.js';
import type { BridgeDispatchParams, ExternalRuntimeBridge } from './types.js';

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export type ProcessGroupKiller = (pid: number | undefined) => void;

export interface CodexBridgeOptions {
  /** Path or executable name of the official Codex CLI (default: 'codex'). */
  binaryPath?: string;
  /** Subcommand flags placed before `extraArgs` and prompt (default: ['exec', '--json']). */
  baseArgs?: readonly string[];
  /** Optional extra CLI arguments forwarded before the prompt (e.g., ['--model', 'o3']). */
  extraArgs?: readonly string[];
  /** Model label recorded in `run.started` (default: 'codex-cli'). */
  modelId?: string;
  /** Execution timeout in milliseconds (default: 600_000). */
  timeoutMs?: number;
  /** Availability probe timeout in milliseconds (default: 5_000). */
  availabilityTimeoutMs?: number;
  /** Optional extra environment variables merged with non-interactive defaults. */
  env?: Record<string, string>;
  /** Optional injectable `spawn` implementation for offline tests without a real binary. */
  spawnImpl?: SpawnLike;
  /** Optional injectable availability check for offline tests. */
  availabilityCheck?: () => Promise<boolean>;
  /** Optional injectable process-group terminator (defaults to POSIX `process.kill(-pid, 'SIGKILL')`). */
  killProcessGroupImpl?: ProcessGroupKiller;
}

export const CODEX_NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  CI: 'true',
  GIT_TERMINAL_PROMPT: '0',
  npm_config_yes: 'true',
  FORCE_COLOR: '0',
  NO_COLOR: '1'
};

const DEFAULT_BINARY_PATH = 'codex';
const DEFAULT_BASE_ARGS: readonly string[] = ['exec', '--json'];
const DEFAULT_MODEL_ID = 'codex-cli';
const DEFAULT_TIMEOUT_MS = 600_000;
const DEFAULT_AVAILABILITY_TIMEOUT_MS = 5_000;
const MAX_STDERR_CAPTURE_CHARS = 4_096;

/**
 * Terminates a detached child process together with its entire POSIX process group
 * (`process.kill(-pid, 'SIGKILL')`) or Windows process tree (`taskkill /t /f`)
 * to guarantee zero orphaned subprocesses on abort or timeout.
 */
export function killBridgeProcessGroup(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) {
    return;
  }

  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true
      });
    } catch {
      // Ignore cleanup failures if process already exited.
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH') {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore cleanup failures if process already exited.
      }
    }
  }
}

class AsyncLineChannel implements AsyncIterable<string> {
  private readonly buffer: string[] = [];
  private readonly waiters: Array<(result: IteratorResult<string>) => void> = [];
  private closed = false;

  push(line: string): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: line, done: false });
      return;
    }
    this.buffer.push(line);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: (): Promise<IteratorResult<string>> => {
        const queued = this.buffer.shift();
        if (queued !== undefined) {
          return Promise.resolve({ value: queued, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<string>>((resolve) => {
          this.waiters.push(resolve);
        });
      }
    };
  }
}

function readStringField(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function normalizeArgsObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

function describeToolItem(item: Record<string, unknown>): {
  toolName: string;
  args: Record<string, unknown>;
} {
  const itemType = readStringField(item, ['type']) ?? 'tool';
  if (itemType === 'command_execution') {
    const command = readStringField(item, ['command']);
    return {
      toolName: 'command_execution',
      args: command !== undefined ? { command } : {}
    };
  }
  if (itemType === 'file_change') {
    return {
      toolName: 'file_change',
      args: Array.isArray(item.changes) ? { changes: item.changes } : {}
    };
  }
  if (itemType === 'web_search') {
    const query = readStringField(item, ['query']);
    return {
      toolName: 'web_search',
      args: query !== undefined ? { query } : {}
    };
  }
  const toolName = readStringField(item, ['tool', 'name', 'toolName']) ?? itemType;
  return {
    toolName,
    args: normalizeArgsObject(item.arguments ?? item.args ?? item.input)
  };
}

function extractFileChangeMetadata(item: Record<string, unknown>): {
  filePath?: string;
  diffPreview?: string;
  summary: string;
} {
  const diffPreview = readStringField(item, ['diff', 'diffPreview']);
  if (Array.isArray(item.changes)) {
    const paths: string[] = [];
    for (const entry of item.changes) {
      if (isRecord(entry) && typeof entry.path === 'string') {
        const kind = typeof entry.kind === 'string' ? `${entry.kind}: ` : '';
        paths.push(`${kind}${entry.path}`);
      }
    }
    const firstEntry = item.changes[0];
    const firstPath =
      isRecord(firstEntry) && typeof firstEntry.path === 'string' ? firstEntry.path : undefined;
    return {
      ...(firstPath !== undefined ? { filePath: firstPath } : {}),
      ...(diffPreview !== undefined ? { diffPreview } : {}),
      summary: paths.length > 0 ? paths.join(', ') : 'File changes applied'
    };
  }
  const directPath = readStringField(item, ['filePath', 'path']);
  return {
    ...(directPath !== undefined ? { filePath: directPath } : {}),
    ...(diffPreview !== undefined ? { diffPreview } : {}),
    summary: directPath ? `Updated ${directPath}` : 'File changes applied'
  };
}

/**
 * External runtime bridge for the official Codex CLI non-interactive JSONL stream
 * (`codex exec --json`). Spawns inside an isolated POSIX process group (`detached: true`)
 * and terminates the entire process tree on abort or timeout.
 * Never reads third-party private credential files.
 */
export class CodexBridge implements ExternalRuntimeBridge {
  readonly engineType = 'bridge:codex' as const;

  private readonly binaryPath: string;
  private readonly baseArgs: readonly string[];
  private readonly extraArgs: readonly string[];
  private readonly modelId: string;
  private readonly timeoutMs: number;
  private readonly availabilityTimeoutMs: number;
  private readonly extraEnv: Record<string, string>;
  private readonly spawnImpl: SpawnLike;
  private readonly availabilityCheck?: () => Promise<boolean>;
  private readonly killProcessGroupImpl: ProcessGroupKiller;

  constructor(options: CodexBridgeOptions = {}) {
    this.binaryPath = options.binaryPath?.trim() || DEFAULT_BINARY_PATH;
    this.baseArgs = options.baseArgs ? [...options.baseArgs] : [...DEFAULT_BASE_ARGS];
    this.extraArgs = options.extraArgs ? [...options.extraArgs] : [];
    this.modelId = options.modelId?.trim() || DEFAULT_MODEL_ID;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.availabilityTimeoutMs = options.availabilityTimeoutMs ?? DEFAULT_AVAILABILITY_TIMEOUT_MS;
    this.extraEnv = options.env ? { ...options.env } : {};
    this.spawnImpl = options.spawnImpl ?? ((cmd, args, opts) => spawn(cmd, args, opts));
    this.availabilityCheck = options.availabilityCheck;
    this.killProcessGroupImpl = options.killProcessGroupImpl ?? killBridgeProcessGroup;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      ...CODEX_NON_INTERACTIVE_ENV,
      ...this.extraEnv
    };
  }

  async isAvailable(): Promise<boolean> {
    if (this.availabilityCheck) {
      try {
        return await this.availabilityCheck();
      } catch {
        return false;
      }
    }

    const isWindows = process.platform === 'win32';
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      let child: ChildProcess | undefined;

      const finish = (available: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        resolve(available);
      };

      const timer = setTimeout(() => {
        this.killProcessGroupImpl(child?.pid);
        finish(false);
      }, this.availabilityTimeoutMs);

      try {
        child = this.spawnImpl(this.binaryPath, ['--version'], {
          env: this.buildEnv(),
          detached: !isWindows,
          windowsHide: isWindows,
          stdio: ['ignore', 'ignore', 'ignore']
        });
      } catch {
        finish(false);
        return;
      }

      child.once('error', () => finish(false));
      child.once('close', (code) => finish(code === 0));
    });
  }

  async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
    const sequencer = new BridgeEventSequencer(params);
    const totalUsage = createEmptyUsage();
    const runStartMs = Date.now();

    yield sequencer.next({
      type: 'run.started',
      modelId: this.modelId,
      workspaceRoot: params.workspaceRoot
    });

    if (params.signal?.aborted) {
      yield sequencer.next({
        type: 'run.finished',
        status: 'aborted',
        totalUsage: { ...totalUsage }
      });
      return;
    }

    const isWindows = process.platform === 'win32';
    const spawnArgs = [...this.baseArgs, ...this.extraArgs, params.prompt];
    const spawnOptions: SpawnOptions = {
      cwd: params.workspaceRoot,
      env: this.buildEnv(),
      detached: !isWindows,
      windowsHide: isWindows,
      stdio: ['ignore', 'pipe', 'pipe']
    };

    let child: ChildProcess;
    try {
      child = this.spawnImpl(this.binaryPath, spawnArgs, spawnOptions);
    } catch (err) {
      yield sequencer.next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { ...totalUsage },
        error: `Failed to spawn Codex CLI (${this.binaryPath}): ${formatErrorMessage(err)}`
      });
      return;
    }

    const lineChannel = new AsyncLineChannel();
    const decoder = new TextDecoder('utf-8');
    let stdoutBuffer = '';
    let stderrCapture = '';
    let childExited = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let spawnError: string | undefined;
    let aborted = false;
    let timedOut = false;
    let killed = false;

    const terminateProcessTree = (): void => {
      if (killed || childExited) {
        return;
      }
      killed = true;
      this.killProcessGroupImpl(child.pid);
    };

    const flushStdoutLines = (isFinal: boolean): void => {
      if (isFinal) {
        stdoutBuffer += decoder.decode();
      }
      let newlineIdx = stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = stdoutBuffer.slice(0, newlineIdx);
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line.trim().length > 0) {
          lineChannel.push(line);
        }
        newlineIdx = stdoutBuffer.indexOf('\n');
      }
      if (isFinal) {
        const trailing = stdoutBuffer.endsWith('\r') ? stdoutBuffer.slice(0, -1) : stdoutBuffer;
        stdoutBuffer = '';
        if (trailing.trim().length > 0) {
          lineChannel.push(trailing);
        }
      }
    };

    const onStdoutData = (chunk: Buffer | string): void => {
      if (typeof chunk === 'string') {
        stdoutBuffer += chunk;
      } else {
        stdoutBuffer += decoder.decode(chunk, { stream: true });
      }
      flushStdoutLines(false);
    };

    const onStderrData = (chunk: Buffer | string): void => {
      if (stderrCapture.length >= MAX_STDERR_CAPTURE_CHARS) {
        return;
      }
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderrCapture = `${stderrCapture}${text}`.slice(0, MAX_STDERR_CAPTURE_CHARS);
    };

    const onChildError = (err: Error): void => {
      childExited = true;
      spawnError = formatErrorMessage(err);
      flushStdoutLines(true);
      lineChannel.close();
    };

    const onChildClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      childExited = true;
      exitCode = code;
      exitSignal = signal;
      flushStdoutLines(true);
      lineChannel.close();
    };

    const onUserAbort = (): void => {
      aborted = true;
      terminateProcessTree();
      lineChannel.close();
    };

    child.stdout?.on('data', onStdoutData);
    child.stderr?.on('data', onStderrData);
    child.once('error', onChildError);
    child.once('close', onChildClose);

    if (params.signal) {
      if (params.signal.aborted) {
        onUserAbort();
      } else {
        params.signal.addEventListener('abort', onUserAbort, { once: true });
      }
    }

    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    if (this.timeoutMs > 0 && !aborted) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminateProcessTree();
        lineChannel.close();
      }, this.timeoutMs);
    }

    const toolStartTimes = new Map<string, number>();
    const startedTools = new Set<string>();
    const finishedTools = new Set<string>();
    let currentTurn = 1;
    let sawTurnStarted = false;
    let turnStartMs = runStartMs;
    let firstTokenMs: number | undefined;
    let emittedTurnResponse = false;
    let sawContentDelta = false;
    let streamError: string | undefined;

    try {
      for await (const line of lineChannel) {
        if (aborted || timedOut) {
          break;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          // Malformed or non-JSON log line on stdout: skip safely without crashing.
          continue;
        }

        if (!isRecord(parsed)) {
          continue;
        }

        const eventType = readStringField(parsed, ['type']) ?? '';

        if (eventType === 'turn.started') {
          if (sawTurnStarted) {
            currentTurn += 1;
          }
          sawTurnStarted = true;
          turnStartMs = Date.now();
          firstTokenMs = undefined;
          emittedTurnResponse = false;
          continue;
        }

        if (eventType === 'item.started' && isRecord(parsed.item)) {
          const item = parsed.item;
          const itemType = readStringField(item, ['type']) ?? '';
          if (
            itemType === 'command_execution' ||
            itemType === 'mcp_tool_call' ||
            itemType === 'tool_call' ||
            itemType === 'file_change' ||
            itemType === 'web_search'
          ) {
            const callId =
              readStringField(item, ['id', 'callId', 'call_id']) ??
              `codex_tool_${startedTools.size + 1}`;
            if (!startedTools.has(callId)) {
              const { toolName, args } = describeToolItem(item);
              startedTools.add(callId);
              toolStartTimes.set(callId, Date.now());
              yield sequencer.next({
                type: 'tool.started',
                callId,
                toolName,
                args
              });
            }
          }
          continue;
        }

        if (eventType === 'item.completed' && isRecord(parsed.item)) {
          const item = parsed.item;
          const itemType = readStringField(item, ['type']) ?? '';

          if (itemType === 'agent_message' || itemType === 'reasoning') {
            const text = readStringField(item, ['text', 'content']) ?? '';
            if (text.length > 0) {
              if (firstTokenMs === undefined) {
                firstTokenMs = Date.now();
              }
              sawContentDelta = true;
              yield sequencer.next({
                type: 'message.delta',
                turn: currentTurn,
                channel: itemType === 'reasoning' ? 'thinking' : 'text',
                delta: text
              });
            }
            continue;
          }

          if (
            itemType === 'command_execution' ||
            itemType === 'mcp_tool_call' ||
            itemType === 'tool_call' ||
            itemType === 'file_change' ||
            itemType === 'web_search'
          ) {
            const callId =
              readStringField(item, ['id', 'callId', 'call_id']) ??
              `codex_tool_${startedTools.size + 1}`;
            const { toolName, args } = describeToolItem(item);

            if (!startedTools.has(callId)) {
              startedTools.add(callId);
              toolStartTimes.set(callId, Date.now());
              yield sequencer.next({
                type: 'tool.started',
                callId,
                toolName,
                args
              });
            }

            if (!finishedTools.has(callId)) {
              finishedTools.add(callId);
              const startTs = toolStartTimes.get(callId) ?? Date.now();
              const durationMs =
                typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms)
                  ? Math.max(0, item.duration_ms)
                  : Math.max(0, Date.now() - startTs);

              if (itemType === 'command_execution') {
                const statusStr = readStringField(item, ['status']);
                const cmdExitCode =
                  typeof item.exit_code === 'number' ? item.exit_code : undefined;
                const ok =
                  statusStr !== 'failed' &&
                  (cmdExitCode === undefined || cmdExitCode === 0);
                const rawOutput =
                  readStringField(item, ['aggregated_output', 'output', 'error']) ?? '';
                yield sequencer.next({
                  type: 'tool.finished',
                  callId,
                  toolName,
                  ok,
                  outputPreview: truncatePreview(rawOutput),
                  durationMs
                });
              } else if (itemType === 'file_change') {
                const statusStr = readStringField(item, ['status']);
                const meta = extractFileChangeMetadata(item);
                yield sequencer.next({
                  type: 'tool.finished',
                  callId,
                  toolName,
                  ok: statusStr !== 'failed',
                  outputPreview: truncatePreview(meta.summary),
                  durationMs,
                  ...(meta.filePath !== undefined ? { filePath: meta.filePath } : {}),
                  ...(meta.diffPreview !== undefined ? { diffPreview: meta.diffPreview } : {})
                });
              } else {
                const statusStr = readStringField(item, ['status']);
                const errField = item.error;
                const errText = isRecord(errField)
                  ? readStringField(errField, ['message'])
                  : typeof errField === 'string'
                    ? errField
                    : undefined;
                const ok = statusStr !== 'failed' && errText === undefined;
                const resultText =
                  errText ??
                  readStringField(item, ['output', 'result', 'content', 'query']) ??
                  (item.result !== undefined ? JSON.stringify(item.result) : '');
                yield sequencer.next({
                  type: 'tool.finished',
                  callId,
                  toolName,
                  ok,
                  outputPreview: truncatePreview(resultText),
                  durationMs
                });
              }
            }
            continue;
          }
          continue;
        }

        if (
          eventType === 'message.delta' ||
          eventType === 'agent_message_delta' ||
          eventType === 'text_delta' ||
          eventType === 'reasoning_delta' ||
          eventType === 'thinking_delta'
        ) {
          const explicitChannel = readStringField(parsed, ['channel']);
          const channel: 'text' | 'thinking' =
            explicitChannel === 'thinking' ||
            eventType === 'reasoning_delta' ||
            eventType === 'thinking_delta'
              ? 'thinking'
              : 'text';
          const delta = readStringField(parsed, ['delta', 'text', 'content']) ?? '';
          if (delta.length > 0) {
            if (firstTokenMs === undefined) {
              firstTokenMs = Date.now();
            }
            sawContentDelta = true;
            yield sequencer.next({
              type: 'message.delta',
              turn: currentTurn,
              channel,
              delta
            });
          }
          continue;
        }

        if (eventType === 'turn.completed' || eventType === 'turn.llm_response') {
          const usage = parseUsageObject(parsed.usage) ?? createEmptyUsage();
          addUsage(totalUsage, usage);
          const now = Date.now();
          const totalLatencyMs = Math.max(0, now - turnStartMs);
          const ttftMs =
            firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
          yield sequencer.next({
            type: 'turn.llm_response',
            turn: currentTurn,
            usage,
            stopReason: readStringField(parsed, ['stopReason', 'stop_reason']) ?? 'end_turn',
            ttftMs,
            totalLatencyMs
          });
          emittedTurnResponse = true;
          continue;
        }

        if (eventType === 'turn.failed' || eventType === 'error') {
          const errField = parsed.error;
          if (isRecord(errField) && typeof errField.message === 'string') {
            streamError = errField.message;
          } else if (typeof errField === 'string' && errField.length > 0) {
            streamError = errField;
          } else {
            streamError = readStringField(parsed, ['message']) ?? 'Codex CLI reported an error';
          }
          continue;
        }
      }

      if (timedOut) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `Codex bridge timed out after ${this.timeoutMs}ms`
        });
        return;
      }

      if (aborted || params.signal?.aborted) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { ...totalUsage }
        });
        return;
      }

      if (spawnError !== undefined) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `Codex CLI process error: ${spawnError}`
        });
        return;
      }

      if (streamError !== undefined) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: streamError
        });
        return;
      }

      if (exitCode !== null && exitCode !== 0) {
        const stderrTrimmed = stderrCapture.trim();
        const detail =
          stderrTrimmed.length > 0
            ? `Codex CLI exited with code ${exitCode}: ${truncatePreview(stderrTrimmed, 300)}`
            : `Codex CLI exited with code ${exitCode}`;
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: detail
        });
        return;
      }

      if (exitCode === null && exitSignal !== null) {
        yield sequencer.next({
          type: 'run.finished',
          status: 'failed',
          totalUsage: { ...totalUsage },
          error: `Codex CLI terminated by signal ${exitSignal}`
        });
        return;
      }

      if (!emittedTurnResponse && sawContentDelta) {
        const now = Date.now();
        const totalLatencyMs = Math.max(0, now - turnStartMs);
        const ttftMs =
          firstTokenMs !== undefined ? Math.max(0, firstTokenMs - turnStartMs) : totalLatencyMs;
        yield sequencer.next({
          type: 'turn.llm_response',
          turn: currentTurn,
          usage: { ...totalUsage },
          stopReason: 'end_turn',
          ttftMs,
          totalLatencyMs
        });
      }

      yield sequencer.next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { ...totalUsage }
      });
    } finally {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      if (params.signal) {
        params.signal.removeEventListener('abort', onUserAbort);
      }
      child.stdout?.removeListener('data', onStdoutData);
      child.stderr?.removeListener('data', onStderrData);
      child.removeListener('error', onChildError);
      child.removeListener('close', onChildClose);
      // Ensure no zombie process tree survives if caller exited the async generator early.
      terminateProcessTree();
    }
  }
}
