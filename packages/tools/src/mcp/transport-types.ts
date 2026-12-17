import type { Writable } from 'node:stream';
import type { SpawnFn } from '../process-group.js';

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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJsonRpcErrorObject(raw: unknown): JsonRpcErrorObject | undefined {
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

export function isMatchingResponse(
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

export function extractMatchingResponseFromPayload(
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

export function unwrapJsonRpcResponse<T>(response: JsonRpcResponseMessage): T {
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

export interface ParsedStdoutReply {
  id: JsonRpcId;
  hasError: boolean;
  errorObject?: JsonRpcErrorObject;
  result?: unknown;
}

export function writeJsonRpcLineToStream(
  stream: Writable,
  line: string,
  errorLabel: string,
  onError: (err: McpTransportError) => void,
  onSuccess?: () => void
): void {
  try {
    stream.write(line, 'utf8', (writeErr?: Error | null) => {
      if (writeErr !== null && writeErr !== undefined) {
        onError(
          new McpTransportError('TRANSPORT_CLOSED', `Failed to write ${errorLabel}: ${writeErr.message}`)
        );
        return;
      }
      onSuccess?.();
    });
  } catch (writeErr) {
    onError(
      new McpTransportError(
        'TRANSPORT_CLOSED',
        `Failed to write ${errorLabel}: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`
      )
    );
  }
}

export function parseStdoutJsonRpcReplies(rawLine: string): ParsedStdoutReply[] {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  const messages = Array.isArray(parsed) ? parsed : [parsed];
  const replies: ParsedStdoutReply[] = [];

  for (const item of messages) {
    if (!isRecord(item)) {
      continue;
    }
    const id = item['id'];
    if (typeof id !== 'number' && typeof id !== 'string') {
      continue;
    }
    if (!('result' in item) && !('error' in item)) {
      continue;
    }

    const hasError = 'error' in item && item['error'] !== undefined;
    const errorObject = hasError ? parseJsonRpcErrorObject(item['error']) : undefined;
    replies.push({
      id,
      hasError,
      ...(errorObject !== undefined ? { errorObject } : {}),
      result: item['result']
    });
  }

  return replies;
}
