import type { ChildProcess } from 'node:child_process';
import type {
  McpStdioTransportConfig,
  McpStreamableHttpTransportConfig,
  McpTransportConfig
} from '@fugue/protocol';
import {
  createNonInteractiveEnv,
  killProcessGroup,
  sanitizeChildProcessEnv,
  spawnIsolatedProcess,
  type SpawnFn
} from '../process-group.js';

export type JsonRpcId = number | string;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcRequestMessage {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotificationMessage {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponseMessage {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export type McpTransportErrorCode =
  | 'TRANSPORT_CLOSED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'HTTP_ERROR'
  | 'PROTOCOL_ERROR'
  | 'SPAWN_ERROR';

export class McpTransportError extends Error {
  readonly code: McpTransportErrorCode;

  constructor(code: McpTransportErrorCode, message: string) {
    super(message);
    this.name = 'McpTransportError';
    this.code = code;
  }
}

export class McpJsonRpcError extends Error {
  readonly rpcCode: number;
  readonly rpcData: unknown;

  constructor(error: JsonRpcErrorObject) {
    super(`MCP JSON-RPC error (${error.code}): ${error.message}`);
    this.name = 'McpJsonRpcError';
    this.rpcCode = error.code;
    this.rpcData = error.data;
  }
}

export interface McpRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface McpTransport {
  start(): Promise<void>;
  request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: McpRequestOptions
  ): Promise<T>;
  notify(
    method: string,
    params?: Record<string, unknown>,
    options?: McpRequestOptions
  ): Promise<void>;
  close(): Promise<void>;
}

export interface McpFetchRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type FetchFn = (url: string, init?: McpFetchRequestInit) => Promise<Response>;

export interface StdioMcpTransportOptions {
  defaultTimeoutMs?: number;
  spawnImpl?: SpawnFn;
  killProcessGroupImpl?: (pid: number | undefined) => void;
  /** Kill the spawned stdio process group when a request times out or is aborted (default: true). */
  killProcessGroupOnTimeoutOrAbort?: boolean;
  onStderr?: (chunk: string) => void;
}

export interface StreamableHttpMcpTransportOptions {
  defaultTimeoutMs?: number;
  fetchImpl?: FetchFn;
}

export interface CreateMcpTransportOptions {
  defaultTimeoutMs?: number;
  spawnImpl?: SpawnFn;
  killProcessGroupImpl?: (pid: number | undefined) => void;
  fetchImpl?: FetchFn;
  onStderr?: (chunk: string) => void;
}

export const DEFAULT_MCP_TRANSPORT_TIMEOUT_MS = 30_000;
const MAX_STDERR_TAIL_CHARS = 2_000;

interface PendingRequestEntry {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  cleanup: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonRpcErrorObject(raw: unknown): JsonRpcErrorObject | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const code = raw['code'];
  const message = raw['message'];
  if (typeof code !== 'number' || typeof message !== 'string') {
    return undefined;
  }
  return {
    code,
    message,
    data: raw['data']
  };
}

function isMatchingResponse(
  raw: unknown,
  expectedId: JsonRpcId
): raw is JsonRpcResponseMessage {
  if (!isRecord(raw)) {
    return false;
  }
  const id = raw['id'];
  if (id !== expectedId) {
    return false;
  }
  return 'result' in raw || 'error' in raw;
}

function extractMatchingResponseFromPayload(
  payload: unknown,
  expectedId: JsonRpcId
): JsonRpcResponseMessage | undefined {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (isMatchingResponse(item, expectedId)) {
        return item;
      }
    }
    return undefined;
  }
  return isMatchingResponse(payload, expectedId) ? payload : undefined;
}

function unwrapJsonRpcResponse<T>(response: JsonRpcResponseMessage): T {
  if (response.error !== undefined) {
    const parsedErr = parseJsonRpcErrorObject(response.error);
    if (parsedErr !== undefined) {
      throw new McpJsonRpcError(parsedErr);
    }
    throw new McpTransportError(
      'PROTOCOL_ERROR',
      `Malformed JSON-RPC error object: ${JSON.stringify(response.error)}`
    );
  }
  return response.result as T;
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
      throw new McpTransportError(
        'TRANSPORT_CLOSED',
        'MCP stdio transport is closed.'
      );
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
      try {
        stdin.write(line, 'utf8', (writeErr) => {
          if (writeErr !== null && writeErr !== undefined) {
            const entry = this.pendingRequests.get(id);
            if (entry !== undefined) {
              this.pendingRequests.delete(id);
              entry.reject(
                new McpTransportError(
                  'TRANSPORT_CLOSED',
                  `Failed to write MCP stdio request "${method}": ${writeErr.message}`
                )
              );
            }
          }
        });
      } catch (writeErr) {
        const entry = this.pendingRequests.get(id);
        if (entry !== undefined) {
          this.pendingRequests.delete(id);
          entry.reject(
            new McpTransportError(
              'TRANSPORT_CLOSED',
              `Failed to write MCP stdio request "${method}": ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`
            )
          );
        }
      }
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
      throw new McpTransportError(
        'TRANSPORT_CLOSED',
        'MCP stdio transport is not open.'
      );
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
      try {
        stdin.write(line, 'utf8', (err) => {
          if (err !== null && err !== undefined) {
            reject(
              new McpTransportError(
                'TRANSPORT_CLOSED',
                `Failed to write MCP stdio notification "${method}": ${err.message}`
              )
            );
            return;
          }
          resolve();
        });
      } catch (err) {
        reject(
          new McpTransportError(
            'TRANSPORT_CLOSED',
            `Failed to write MCP stdio notification "${method}": ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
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
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // Ignore stray non-JSON diagnostic lines emitted on stdout.
      return;
    }

    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of messages) {
      if (!isRecord(item)) {
        continue;
      }
      const id = item['id'];
      if (typeof id !== 'number' && typeof id !== 'string') {
        // Server-to-client notification; ignore cleanly.
        continue;
      }
      if (!('result' in item) && !('error' in item)) {
        continue;
      }

      const pending = this.pendingRequests.get(id);
      if (pending === undefined) {
        continue;
      }
      this.pendingRequests.delete(id);

      const responseMsg: JsonRpcResponseMessage = {
        jsonrpc: '2.0',
        id,
        result: item['result'],
        error: parseJsonRpcErrorObject(item['error'])
      };

      if ('error' in item && item['error'] !== undefined) {
        if (responseMsg.error !== undefined) {
          pending.reject(new McpJsonRpcError(responseMsg.error));
        } else {
          pending.reject(
            new McpTransportError(
              'PROTOCOL_ERROR',
              `Malformed JSON-RPC error object for id=${String(id)}`
            )
          );
        }
      } else {
        pending.resolve(responseMsg.result);
      }
    }
  }
}

function parseSseDataEventBlock(block: string): string | undefined {
  const dataLines: string[] = [];
  for (const rawLine of block.split('\n')) {
    if (rawLine.startsWith(':') || rawLine.length === 0) {
      continue;
    }
    if (rawLine.startsWith('data:')) {
      const rest = rawLine.slice(5);
      dataLines.push(rest.startsWith(' ') ? rest.slice(1) : rest);
    }
  }
  if (dataLines.length === 0) {
    return undefined;
  }
  const joined = dataLines.join('\n').trim();
  return joined.length > 0 ? joined : undefined;
}

async function readSseMatchingResponse(
  response: Response,
  expectedId: JsonRpcId,
  signal?: AbortSignal
): Promise<JsonRpcResponseMessage> {
  if (response.body === null || typeof response.body.getReader !== 'function') {
    const fullText = await response.text();
    const normalized = fullText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    for (const block of normalized.split('\n\n')) {
      const data = parseSseDataEventBlock(block);
      if (data === undefined) {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const match = extractMatchingResponseFromPayload(parsed, expectedId);
      if (match !== undefined) {
        return match;
      }
    }
    throw new McpTransportError(
      'PROTOCOL_ERROR',
      `MCP SSE response ended without a JSON-RPC reply for id=${String(expectedId)}.`
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const inspectBlock = (block: string): JsonRpcResponseMessage | undefined => {
    const data = parseSseDataEventBlock(block);
    if (data === undefined) {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return undefined;
    }
    return extractMatchingResponseFromPayload(parsed, expectedId);
  };

  try {
    while (true) {
      if (signal?.aborted) {
        throw new Error('SSE stream aborted');
      }
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        throw new Error('SSE stream aborted');
      }
      if (value !== undefined) {
        buffer += decoder.decode(value, { stream: !done });
        buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const match = inspectBlock(block);
          if (match !== undefined) {
            await reader.cancel().catch(() => undefined);
            return match;
          }
          sepIdx = buffer.indexOf('\n\n');
        }
      }

      if (done) {
        buffer += decoder.decode();
        buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (buffer.trim().length > 0) {
          const match = inspectBlock(buffer);
          if (match !== undefined) {
            return match;
          }
        }
        break;
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }

  throw new McpTransportError(
    'PROTOCOL_ERROR',
    `MCP SSE stream closed without a JSON-RPC reply for id=${String(expectedId)}.`
  );
}

/**
 * Standard MCP Streamable HTTP transport (POST JSON-RPC 2.0):
 * - Supports both `application/json` single responses and `text/event-stream` SSE responses.
 * - Captures and forwards `Mcp-Session-Id` headers across requests and notifications.
 */
export class StreamableHttpMcpTransport implements McpTransport {
  private readonly config: McpStreamableHttpTransportConfig;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: FetchFn;

  private sessionId: string | undefined;
  private nextRequestId = 0;
  private closed = false;
  private readonly inFlightControllers = new Set<AbortController>();

  constructor(
    config: McpStreamableHttpTransportConfig,
    options?: StreamableHttpMcpTransportOptions
  ) {
    if (config.url.trim().length === 0) {
      throw new Error('StreamableHttpMcpTransport requires a non-empty url.');
    }
    this.config = config;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_MCP_TRANSPORT_TIMEOUT_MS;
    this.fetchImpl =
      options?.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  }

  getSessionId(): string | undefined {
    return this.sessionId;
  }

  async start(): Promise<void> {
    if (this.closed) {
      throw new McpTransportError(
        'TRANSPORT_CLOSED',
        'Cannot start a closed StreamableHttpMcpTransport.'
      );
    }
  }

  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: McpRequestOptions
  ): Promise<T> {
    if (this.closed) {
      throw new McpTransportError(
        'TRANSPORT_CLOSED',
        'MCP Streamable HTTP transport is closed.'
      );
    }
    if (options?.signal?.aborted) {
      throw new McpTransportError(
        'ABORTED',
        `MCP HTTP request "${method}" was aborted before dispatch.`
      );
    }

    const id = ++this.nextRequestId;
    const message: JsonRpcRequestMessage =
      params !== undefined
        ? { jsonrpc: '2.0', id, method, params }
        : { jsonrpc: '2.0', id, method };

    return this.withHttpLifecycle(method, options, async (signal) => {
      const response = await this.sendPost(message, signal);

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        throw new McpTransportError(
          'HTTP_ERROR',
          `MCP HTTP ${response.status} ${response.statusText} for "${method}": ${errBody.slice(0, 500)}`
        );
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

      if (contentType.includes('text/event-stream')) {
        const matched = await readSseMatchingResponse(response, id, signal);
        return unwrapJsonRpcResponse<T>(matched);
      }

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch (err) {
        throw new McpTransportError(
          'PROTOCOL_ERROR',
          `Failed to parse MCP JSON response for "${method}": ${err instanceof Error ? err.message : String(err)}`
        );
      }

      const matched = extractMatchingResponseFromPayload(parsed, id);
      if (matched === undefined) {
        throw new McpTransportError(
          'PROTOCOL_ERROR',
          `MCP JSON response did not contain a matching reply for id=${id}.`
        );
      }

      return unwrapJsonRpcResponse<T>(matched);
    });
  }

  async notify(
    method: string,
    params?: Record<string, unknown>,
    options?: McpRequestOptions
  ): Promise<void> {
    if (this.closed) {
      throw new McpTransportError(
        'TRANSPORT_CLOSED',
        'MCP Streamable HTTP transport is closed.'
      );
    }
    if (options?.signal?.aborted) {
      throw new McpTransportError(
        'ABORTED',
        `MCP HTTP notification "${method}" was aborted before dispatch.`
      );
    }

    const message: JsonRpcNotificationMessage =
      params !== undefined
        ? { jsonrpc: '2.0', method, params }
        : { jsonrpc: '2.0', method };

    await this.withHttpLifecycle(method, options, async (signal) => {
      const response = await this.sendPost(message, signal);
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        throw new McpTransportError(
          'HTTP_ERROR',
          `MCP HTTP ${response.status} ${response.statusText} for notification "${method}": ${errBody.slice(0, 500)}`
        );
      }
      await response.body?.cancel().catch(() => undefined);
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const controllers = [...this.inFlightControllers];
    this.inFlightControllers.clear();
    for (const controller of controllers) {
      controller.abort();
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      ...(this.config.headers ?? {}),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    };
    if (this.sessionId !== undefined) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }
    return headers;
  }

  private async sendPost(
    payload: JsonRpcRequestMessage | JsonRpcNotificationMessage,
    signal: AbortSignal
  ): Promise<Response> {
    const response = await this.fetchImpl(this.config.url, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(payload),
      signal
    });

    const returnedSessionId = response.headers.get('mcp-session-id');
    if (returnedSessionId !== null && returnedSessionId.trim().length > 0) {
      this.sessionId = returnedSessionId.trim();
    }

    return response;
  }

  private async withHttpLifecycle<T>(
    method: string,
    options: McpRequestOptions | undefined,
    operation: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    this.inFlightControllers.add(controller);

    let abortReason: 'timeout' | 'aborted' | undefined;

    const onCallerAbort = (): void => {
      if (abortReason === undefined) {
        abortReason = 'aborted';
      }
      controller.abort();
    };

    const timer = setTimeout(() => {
      if (abortReason === undefined) {
        abortReason = 'timeout';
      }
      controller.abort();
    }, timeoutMs);

    options?.signal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      return await operation(controller.signal);
    } catch (err) {
      if (err instanceof McpJsonRpcError || err instanceof McpTransportError) {
        throw err;
      }
      if (this.closed && abortReason === undefined) {
        throw new McpTransportError(
          'TRANSPORT_CLOSED',
          `MCP HTTP request "${method}" cancelled because transport closed.`
        );
      }
      if (abortReason === 'timeout') {
        throw new McpTransportError(
          'TIMEOUT',
          `MCP HTTP request "${method}" timed out after ${timeoutMs}ms.`
        );
      }
      if (abortReason === 'aborted' || options?.signal?.aborted) {
        throw new McpTransportError(
          'ABORTED',
          `MCP HTTP request "${method}" was aborted.`
        );
      }
      throw new McpTransportError(
        'HTTP_ERROR',
        `MCP HTTP transport error for "${method}": ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onCallerAbort);
      this.inFlightControllers.delete(controller);
    }
  }
}

export function createMcpTransport(
  config: McpTransportConfig,
  options?: CreateMcpTransportOptions
): McpTransport {
  if (config.kind === 'stdio') {
    return new StdioMcpTransport(config, {
      defaultTimeoutMs: options?.defaultTimeoutMs,
      spawnImpl: options?.spawnImpl,
      killProcessGroupImpl: options?.killProcessGroupImpl,
      onStderr: options?.onStderr
    });
  }
  return new StreamableHttpMcpTransport(config, {
    defaultTimeoutMs: options?.defaultTimeoutMs,
    fetchImpl: options?.fetchImpl
  });
}
