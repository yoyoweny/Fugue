import type { ChildProcess } from 'node:child_process';
import type { McpStdioTransportConfig } from '@fugue/protocol';
import {
  createNonInteractiveEnv,
  killProcessGroup,
  sanitizeChildProcessEnv,
  spawnIsolatedProcess,
  type SpawnFn
} from '../process-group.js';
import {
  DEFAULT_MCP_TRANSPORT_TIMEOUT_MS,
  McpJsonRpcError,
  McpTransportError,
  parseStdoutJsonRpcReplies,
  writeJsonRpcLineToStream,
  type JsonRpcId,
  type JsonRpcNotificationMessage,
  type JsonRpcRequestMessage,
  type McpRequestOptions,
  type McpTransport,
  type StdioMcpTransportOptions
} from './transport-types.js';

const MAX_STDERR_TAIL_CHARS = 2_000;

interface PendingRequestEntry {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  cleanup: () => void;
}

/**
 * Newline-delimited JSON-RPC 2.0 MCP transport over stdio.
 * Spawns the server in an isolated process group (`process-group.ts`) and
 * cleanly kills the entire process tree on close, timeout, or AbortSignal.
 */
export class StdioMcpTransport implements McpTransport {
  private readonly config: McpStdioTransportConfig;
  private readonly defaultTimeoutMs: number;
  private readonly spawnImpl: SpawnFn | undefined;
  private readonly killGroup: (pid: number | undefined) => void;
  private readonly killOnTimeoutOrAbort: boolean;
  private readonly onStderr: ((chunk: string) => void) | undefined;

  private child: ChildProcess | undefined;
  private started = false;
  private closed = false;
  private fatalError: Error | undefined;
  private nextRequestId = 0;
  private stdoutRemainder = '';
  private stderrTail = '';
  private readonly pendingRequests = new Map<JsonRpcId, PendingRequestEntry>();

  constructor(config: McpStdioTransportConfig, options?: StdioMcpTransportOptions) {
    if (config.command.trim().length === 0) {
      throw new Error('StdioMcpTransport requires a non-empty command.');
    }
    this.config = config;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_MCP_TRANSPORT_TIMEOUT_MS;
    this.spawnImpl = options?.spawnImpl;
    this.killGroup = options?.killProcessGroupImpl ?? killProcessGroup;
    this.killOnTimeoutOrAbort = options?.killProcessGroupOnTimeoutOrAbort ?? true;
    this.onStderr = options?.onStderr;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  async start(): Promise<void> {
    if (this.closed) {
      throw new McpTransportError(
        'TRANSPORT_CLOSED',
        'Cannot start a closed StdioMcpTransport.'
      );
    }
    if (this.started) {
      return;
    }

    const env: NodeJS.ProcessEnv = {
      ...createNonInteractiveEnv(),
      ...sanitizeChildProcessEnv(this.config.env ?? {})
    };

    let spawned: ChildProcess;
    try {
      spawned = spawnIsolatedProcess(this.config.command, this.config.args ?? [], {
        cwd: this.config.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        spawnImpl: this.spawnImpl
      });
    } catch (err) {
      const error = new McpTransportError(
        'SPAWN_ERROR',
        `Failed to spawn MCP stdio server "${this.config.command}": ${err instanceof Error ? err.message : String(err)}`
      );
      this.fatalError = error;
      this.closed = true;
      throw error;
    }

    if (spawned.stdin === null || spawned.stdout === null) {
      this.killGroup(spawned.pid);
      const error = new McpTransportError(
        'SPAWN_ERROR',
        `MCP stdio server "${this.config.command}" did not expose piped stdin/stdout.`
      );
      this.fatalError = error;
      this.closed = true;
      throw error;
    }

    this.child = spawned;
    this.started = true;

    spawned.stdout.setEncoding('utf8');
    spawned.stdout.on('data', (chunk: string | Buffer) => {
      this.handleStdoutChunk(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    });

    spawned.stderr?.setEncoding('utf8');
    spawned.stderr?.on('data', (chunk: string | Buffer) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      this.stderrTail += text;
      if (this.stderrTail.length > MAX_STDERR_TAIL_CHARS * 2) {
        this.stderrTail = this.stderrTail.slice(
          this.stderrTail.length - MAX_STDERR_TAIL_CHARS
        );
      }
      this.onStderr?.(text);
    });

    spawned.on('error', (err: Error) => {
      const transportError = new McpTransportError(
        'SPAWN_ERROR',
        `MCP stdio process error for "${this.config.command}": ${err.message}`
      );
      this.failTransport(transportError);
    });

    spawned.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      const stderrHint =
        this.stderrTail.trim().length > 0
          ? ` Stderr: ${this.stderrTail.trim().slice(-500)}`
          : '';
      const transportError = new McpTransportError(
        'TRANSPORT_CLOSED',
        `MCP stdio server "${this.config.command}" exited (code=${String(code)}, signal=${String(signal)}).${stderrHint}`
      );
      this.failTransport(transportError);
    });
  }

  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: McpRequestOptions
  ): Promise<T> {
    if (this.fatalError !== undefined) {
      throw this.fatalError;
    }
    if (this.closed) {
      throw new McpTransportError('TRANSPORT_CLOSED', 'MCP stdio transport is closed.');
    }
    if (!this.started || this.child === undefined || this.child.stdin === null) {
      throw new McpTransportError(
        'TRANSPORT_CLOSED',
        'MCP stdio transport has not been started.'
      );
    }
    if (options?.signal?.aborted) {
      if (this.killOnTimeoutOrAbort) {
        await this.close();
      }
      throw new McpTransportError(
        'ABORTED',
        `MCP stdio request "${method}" was aborted before dispatch.`
      );
    }

    const id = ++this.nextRequestId;
    const message: JsonRpcRequestMessage =
      params !== undefined
        ? { jsonrpc: '2.0', id, method, params }
        : { jsonrpc: '2.0', id, method };

    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const stdin = this.child.stdin;

    return new Promise<T>((resolve, reject) => {
      let settled = false;

      const onAbort = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        this.pendingRequests.delete(id);
        const abortErr = new McpTransportError(
          'ABORTED',
          `MCP stdio request "${method}" (id=${id}) was aborted.`
        );
        if (this.killOnTimeoutOrAbort) {
          this.terminateProcessTreeAndFailPending(abortErr);
        }
        reject(abortErr);
      };

      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        this.pendingRequests.delete(id);
        const timeoutErr = new McpTransportError(
          'TIMEOUT',
          `MCP stdio request "${method}" (id=${id}) timed out after ${timeoutMs}ms.`
        );
        if (this.killOnTimeoutOrAbort) {
          this.terminateProcessTreeAndFailPending(timeoutErr);
        }
        reject(timeoutErr);
      }, timeoutMs);

      const cleanup = (): void => {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
      };

      options?.signal?.addEventListener('abort', onAbort, { once: true });

      // Register BEFORE writing to stdin so synchronous mock responses resolve cleanly.
      this.pendingRequests.set(id, {
        resolve: (value: unknown) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          resolve(value as T);
        },
        reject: (err: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(err);
        },
        cleanup
      });

      const line = `${JSON.stringify(message)}\n`;
      writeJsonRpcLineToStream(stdin, line, `MCP stdio request "${method}"`, (err) => {
        const entry = this.pendingRequests.get(id);
        if (entry !== undefined) {
          this.pendingRequests.delete(id);
          entry.reject(err);
        }
      });
    });
  }

  async notify(
    method: string,
    params?: Record<string, unknown>,
    options?: McpRequestOptions
  ): Promise<void> {
    if (this.fatalError !== undefined) {
      throw this.fatalError;
    }
    if (this.closed || !this.started || this.child === undefined || this.child.stdin === null) {
      throw new McpTransportError('TRANSPORT_CLOSED', 'MCP stdio transport is not open.');
    }
    if (options?.signal?.aborted) {
      throw new McpTransportError(
        'ABORTED',
        `MCP stdio notification "${method}" was aborted.`
      );
    }

    const message: JsonRpcNotificationMessage =
      params !== undefined
        ? { jsonrpc: '2.0', method, params }
        : { jsonrpc: '2.0', method };

    const stdin = this.child.stdin;
    const line = `${JSON.stringify(message)}\n`;

    await new Promise<void>((resolve, reject) => {
      writeJsonRpcLineToStream(
        stdin,
        line,
        `MCP stdio notification "${method}"`,
        reject,
        resolve
      );
    });
  }

  async close(): Promise<void> {
    const closeErr = new McpTransportError(
      'TRANSPORT_CLOSED',
      'MCP stdio transport was closed.'
    );
    this.terminateProcessTreeAndFailPending(closeErr);
  }

  private terminateProcessTreeAndFailPending(reason: Error): void {
    const activeChild = this.child;
    this.closed = true;
    this.child = undefined;
    if (this.fatalError === undefined) {
      this.fatalError = reason;
    }

    this.rejectAllPending(reason);

    if (activeChild !== undefined) {
      try {
        activeChild.stdin?.end();
      } catch {
        // Ignore errors when ending already closed stdin.
      }
      this.killGroup(activeChild.pid);
    }
  }

  private failTransport(reason: Error): void {
    this.closed = true;
    this.child = undefined;
    if (this.fatalError === undefined) {
      this.fatalError = reason;
    }
    this.rejectAllPending(reason);
  }

  private rejectAllPending(reason: Error): void {
    const entries = [...this.pendingRequests.values()];
    this.pendingRequests.clear();
    for (const entry of entries) {
      entry.reject(reason);
    }
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutRemainder += chunk;
    let newlineIdx = this.stdoutRemainder.indexOf('\n');
    while (newlineIdx !== -1) {
      const rawLine = this.stdoutRemainder.slice(0, newlineIdx);
      this.stdoutRemainder = this.stdoutRemainder.slice(newlineIdx + 1);
      this.handleStdoutLine(rawLine);
      newlineIdx = this.stdoutRemainder.indexOf('\n');
    }
  }

  private handleStdoutLine(rawLine: string): void {
    for (const reply of parseStdoutJsonRpcReplies(rawLine)) {
      const pending = this.pendingRequests.get(reply.id);
      if (pending === undefined) {
        continue;
      }
      this.pendingRequests.delete(reply.id);

      if (reply.hasError) {
        if (reply.errorObject !== undefined) {
          pending.reject(new McpJsonRpcError(reply.errorObject));
        } else {
          pending.reject(
            new McpTransportError(
              'PROTOCOL_ERROR',
              `Malformed JSON-RPC error object for id=${String(reply.id)}`
            )
          );
        }
      } else {
        pending.resolve(reply.result);
      }
    }
  }
}
