import type { McpStreamableHttpTransportConfig } from '@fugue/protocol';
import { readSseMatchingResponse } from './sse-parser.js';
import {
  DEFAULT_MCP_TRANSPORT_TIMEOUT_MS,
  extractMatchingResponseFromPayload,
  McpJsonRpcError,
  McpTransportError,
  unwrapJsonRpcResponse,
  type FetchFn,
  type JsonRpcNotificationMessage,
  type JsonRpcRequestMessage,
  type McpRequestOptions,
  type McpTransport,
  type StreamableHttpMcpTransportOptions
} from './transport-types.js';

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
    this.fetchImpl = options?.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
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
