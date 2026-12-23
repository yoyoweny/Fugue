import type { IncomingMessage, ServerResponse } from 'node:http';
import { scrubPersonalPathsInText } from '@fugue/client-core';
import {
  parseBearerToken,
  readRequestBodyWithLimit,
  writeJson
} from '../gateway/auth-guard.js';
import {
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR
} from '../gateway/types.js';
import { MCP_PEER_SEND_TOOL_NAME } from './peer-tool-schemas.js';
import type { McpMemoryTokenRegistry, McpMemoryTokenScope } from './token-registry.js';
import {
  executeMcpMemoryTool,
  MCP_MEMORY_SERVER_NAME,
  resolveActiveMcpMemoryToolDefinitions,
  type McpMemoryToolDeps
} from './tool-handlers.js';

export const MCP_MEMORY_HTTP_PATH = '/mcp/memory';
export const MCP_MEMORY_DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const MAX_MCP_MEMORY_BODY_BYTES = 256 * 1024;

export interface McpMemoryHttpHandlerDeps {
  readonly tokenRegistry: McpMemoryTokenRegistry;
  readonly toolDeps: McpMemoryToolDeps;
  readonly validateLiveScope: (scope: McpMemoryTokenScope) => boolean;
  readonly serverVersion?: string;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string
): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

/**
 * Pure MCP JSON-RPC 2.0 dispatcher for the built-in read-only `fugue-session-memory` server.
 * Returns `null` for notifications (no response frame permitted per JSON-RPC 2.0).
 */
export async function handleMcpMemoryJsonRpc(
  rawMsg: unknown,
  scope: McpMemoryTokenScope,
  deps: Pick<McpMemoryHttpHandlerDeps, 'toolDeps' | 'serverVersion'>
): Promise<JsonRpcResponse | null> {
  if (!isPlainRecord(rawMsg) || rawMsg['jsonrpc'] !== '2.0') {
    return rpcError(null, JSON_RPC_INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request envelope.');
  }

  const rawId = rawMsg['id'];
  const hasId = 'id' in rawMsg && rawId !== undefined;
  if (
    hasId &&
    rawId !== null &&
    typeof rawId !== 'string' &&
    (typeof rawId !== 'number' || !Number.isFinite(rawId))
  ) {
    return rpcError(null, JSON_RPC_INVALID_REQUEST, 'Invalid JSON-RPC "id" field.');
  }
  const id = hasId ? (rawId as string | number | null) : undefined;

  const method = rawMsg['method'];
  if (typeof method !== 'string' || method.trim().length === 0) {
    // P2-2: Missing/invalid method MUST return JSON-RPC -32600 even when `id` is omitted.
    return rpcError(id ?? null, JSON_RPC_INVALID_REQUEST, 'Missing JSON-RPC "method" field.');
  }

  // Notifications carry no `id` and MUST NOT produce a JSON-RPC response payload.
  if (id === undefined) {
    return null;
  }

  const params = rawMsg['params'];
  if (params !== undefined && !isPlainRecord(params)) {
    return rpcError(id, JSON_RPC_INVALID_PARAMS, 'JSON-RPC "params" must be an object.');
  }

  if (method === 'initialize') {
    const requestedVersion =
      params && typeof params['protocolVersion'] === 'string'
        ? params['protocolVersion'].trim()
        : '';
    const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
      ? requestedVersion
      : MCP_MEMORY_DEFAULT_PROTOCOL_VERSION;
    return rpcResult(id, {
      protocolVersion: negotiatedVersion,
      capabilities: {
        tools: { listChanged: false }
      },
      serverInfo: {
        name: MCP_MEMORY_SERVER_NAME,
        version: deps.serverVersion ?? '0.10.0'
      }
    });
  }

  if (method === 'ping') {
    return rpcResult(id, {});
  }

  if (method === 'tools/list') {
    return rpcResult(id, {
      tools: resolveActiveMcpMemoryToolDefinitions(deps.toolDeps, scope)
    });
  }

  if (method === 'tools/call') {
    const toolName = params && typeof params['name'] === 'string' ? params['name'].trim() : '';
    if (!toolName) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, 'Missing required "name" in tools/call.');
    }
    if (
      toolName === MCP_PEER_SEND_TOOL_NAME &&
      deps.toolDeps.peer?.isPeerCollaborationAllowed?.() === false
    ) {
      return rpcError(
        id,
        JSON_RPC_INVALID_PARAMS,
        `Tool "${toolName}" is disabled (allowPeerAgentCollaboration is false).`
      );
    }
    const activeTools = resolveActiveMcpMemoryToolDefinitions(deps.toolDeps, scope);
    if (!activeTools.some((tool) => tool.name === toolName)) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, `Unknown tool: "${toolName}".`);
    }
    const rawToolArgs = params?.['arguments'];
    if (rawToolArgs !== undefined && !isPlainRecord(rawToolArgs)) {
      return rpcError(id, JSON_RPC_INVALID_PARAMS, '"arguments" must be a JSON object.');
    }
    try {
      const outcome = await executeMcpMemoryTool(
        deps.toolDeps,
        scope,
        toolName,
        rawToolArgs ?? {}
      );
      return rpcResult(id, {
        content: [{ type: 'text', text: outcome.text }],
        isError: Boolean(outcome.isError)
      });
    } catch (err) {
      const rawDetail = err instanceof Error ? err.message : String(err);
      const safeDetail = scrubPersonalPathsInText(rawDetail, scope.workspaceRoot);
      return rpcError(id, JSON_RPC_INTERNAL_ERROR, `Tool execution failed: ${safeDetail}`);
    }
  }

  return rpcError(id, JSON_RPC_METHOD_NOT_FOUND, `Unsupported MCP method: "${method}".`);
}

/**
 * Loopback-only Streamable HTTP handler for `POST /mcp/memory` (and `DELETE` / `405` on `GET`).
 * Caller (`GatewayHttpServer`) MUST enforce loopback socket, loopback Host header, non-LAN
 * listener, and absence of browser cross-origin headers BEFORE invoking this handler.
 */
export async function handleMcpMemoryHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: McpMemoryHttpHandlerDeps
): Promise<void> {
  const token = parseBearerToken(req.headers.authorization);
  const scope = deps.tokenRegistry.verify(token);
  if (!token || !scope) {
    writeJson(res, 401, {
      error: 'UNAUTHORIZED_MCP_TOKEN',
      message: 'Missing, invalid, expired, or revoked MCP session memory token.'
    });
    return;
  }

  if (!deps.validateLiveScope(scope)) {
    deps.tokenRegistry.revokeToken(token);
    writeJson(res, 401, {
      error: 'TOKEN_REVOKED',
      message: 'MCP session memory token is no longer valid for this session.'
    });
    return;
  }

  if (req.method === 'DELETE') {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    writeJson(
      res,
      405,
      {
        error: 'METHOD_NOT_ALLOWED',
        message: 'Only POST (and DELETE) are supported on /mcp/memory.'
      },
      { Allow: 'POST, DELETE' }
    );
    return;
  }

  let rawBody: string;
  try {
    rawBody = await readRequestBodyWithLimit(req, MAX_MCP_MEMORY_BODY_BYTES);
  } catch (err) {
    const isTooLarge = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE';
    // P2-1: Flush HTTP 413 cleanly with Connection: close before tearing down the socket.
    res.once('finish', () => {
      if (isTooLarge) req.socket?.destroy();
    });
    writeJson(
      res,
      isTooLarge ? 413 : 400,
      {
        error: isTooLarge ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST',
        message: isTooLarge
          ? `MCP memory request exceeded ${MAX_MCP_MEMORY_BODY_BYTES} bytes.`
          : 'Failed to read MCP memory request body.'
      },
      isTooLarge ? { Connection: 'close' } : undefined
    );
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    writeJson(res, 200, rpcError(null, JSON_RPC_PARSE_ERROR, 'Invalid JSON payload.'));
    return;
  }

  const response = await handleMcpMemoryJsonRpc(parsed, scope, deps);
  if (response === null) {
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  writeJson(res, 200, response);
}
