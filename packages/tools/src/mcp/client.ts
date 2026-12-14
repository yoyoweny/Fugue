import type {
  McpContentItem,
  McpInitializeResult,
  McpServerCapabilities,
  McpServerConfig,
  McpToolCallResult,
  McpToolDescriptor
} from '@consumagent/protocol';
import type { SpawnFn } from '../process-group.js';
import {
  createMcpTransport,
  DEFAULT_MCP_TRANSPORT_TIMEOUT_MS,
  McpTransportError,
  type FetchFn,
  type McpTransport
} from './transport.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const DEFAULT_MCP_CLIENT_INFO: Readonly<{ name: string; version: string }> = {
  name: 'consumagent',
  version: '0.1.0'
};

const MAX_PAGINATION_PAGES = 100;

export interface McpClientOptions {
  serverConfig?: McpServerConfig;
  transport?: McpTransport;
  serverId?: string;
  clientInfo?: { name: string; version: string };
  protocolVersion?: string;
  defaultTimeoutMs?: number;
  spawnImpl?: SpawnFn;
  killProcessGroupImpl?: (pid: number | undefined) => void;
  fetchImpl?: FetchFn;
  onStderr?: (chunk: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseServerCapabilities(raw: unknown): McpServerCapabilities {
  if (!isRecord(raw)) {
    return {};
  }
  const caps: McpServerCapabilities = {};

  if (isRecord(raw['tools'])) {
    const toolsObj = raw['tools'];
    caps.tools =
      typeof toolsObj['listChanged'] === 'boolean'
        ? { listChanged: toolsObj['listChanged'] }
        : {};
  }
  if (isRecord(raw['resources'])) {
    const resObj = raw['resources'];
    caps.resources = {
      ...(typeof resObj['subscribe'] === 'boolean' ? { subscribe: resObj['subscribe'] } : {}),
      ...(typeof resObj['listChanged'] === 'boolean' ? { listChanged: resObj['listChanged'] } : {})
    };
  }
  if (isRecord(raw['prompts'])) {
    const promptsObj = raw['prompts'];
    caps.prompts =
      typeof promptsObj['listChanged'] === 'boolean'
        ? { listChanged: promptsObj['listChanged'] }
        : {};
  }
  return caps;
}

function parseInitializeResult(raw: unknown): McpInitializeResult {
  if (!isRecord(raw)) {
    throw new McpTransportError(
      'PROTOCOL_ERROR',
      'Invalid MCP initialize response: expected object.'
    );
  }
  const protocolVersion =
    typeof raw['protocolVersion'] === 'string' && raw['protocolVersion'].length > 0
      ? raw['protocolVersion']
      : MCP_PROTOCOL_VERSION;

  const rawInfo = isRecord(raw['serverInfo']) ? raw['serverInfo'] : {};
  const serverName =
    typeof rawInfo['name'] === 'string' && rawInfo['name'].length > 0
      ? rawInfo['name']
      : 'unknown-mcp-server';
  const serverVersion =
    typeof rawInfo['version'] === 'string' ? rawInfo['version'] : undefined;

  return {
    protocolVersion,
    capabilities: parseServerCapabilities(raw['capabilities']),
    serverInfo:
      serverVersion !== undefined
        ? { name: serverName, version: serverVersion }
        : { name: serverName }
  };
}

function parseToolDescriptor(raw: unknown): McpToolDescriptor {
  if (!isRecord(raw) || typeof raw['name'] !== 'string' || raw['name'].trim().length === 0) {
    throw new McpTransportError(
      'PROTOCOL_ERROR',
      `Invalid MCP tool descriptor in tools/list response: ${JSON.stringify(raw)}`
    );
  }
  const inputSchema = isRecord(raw['inputSchema'])
    ? { ...raw['inputSchema'] }
    : { type: 'object', properties: {} };

  return {
    name: raw['name'],
    ...(typeof raw['description'] === 'string' ? { description: raw['description'] } : {}),
    inputSchema
  };
}

function parseContentItem(raw: unknown): McpContentItem {
  if (!isRecord(raw)) {
    return { type: 'text', text: String(raw) };
  }

  const type = raw['type'];
  if (type === 'text' && typeof raw['text'] === 'string') {
    return { type: 'text', text: raw['text'] };
  }
  if (
    type === 'image' &&
    typeof raw['data'] === 'string' &&
    typeof raw['mimeType'] === 'string'
  ) {
    return { type: 'image', data: raw['data'], mimeType: raw['mimeType'] };
  }
  if (type === 'resource' && isRecord(raw['resource'])) {
    const res = raw['resource'];
    const uri = typeof res['uri'] === 'string' ? res['uri'] : 'unknown://resource';
    return {
      type: 'resource',
      resource: {
        uri,
        ...(typeof res['text'] === 'string' ? { text: res['text'] } : {}),
        ...(typeof res['blob'] === 'string' ? { blob: res['blob'] } : {}),
        ...(typeof res['mimeType'] === 'string' ? { mimeType: res['mimeType'] } : {})
      }
    };
  }

  return { type: 'text', text: JSON.stringify(raw) };
}

function parseToolCallResult(raw: unknown): McpToolCallResult {
  if (!isRecord(raw)) {
    return {
      content: [{ type: 'text', text: raw === undefined ? '' : String(raw) }]
    };
  }

  const rawContent = Array.isArray(raw['content']) ? raw['content'] : [];
  const content: McpContentItem[] = rawContent.map(parseContentItem);
  const isError = typeof raw['isError'] === 'boolean' ? raw['isError'] : undefined;

  return isError !== undefined ? { content, isError } : { content };
}

/**
 * Standard Model Context Protocol (MCP) JSON-RPC 2.0 client supporting
 * initialization handshake, cursor-paginated tool discovery, tool invocation,
 * timeout/AbortSignal cancellation, and clean transport shutdown.
 */
export class McpClient {
  readonly serverId: string;
  private readonly transport: McpTransport;
  private readonly clientInfo: { name: string; version: string };
  private readonly protocolVersion: string;
  private readonly defaultTimeoutMs: number;

  private _initializeResult: McpInitializeResult | undefined;
  private _serverCapabilities: McpServerCapabilities | undefined;
  private _connected = false;

  constructor(options: McpClientOptions) {
    if (options.transport === undefined && options.serverConfig === undefined) {
      throw new Error('McpClient requires either `transport` or `serverConfig`.');
    }

    this.serverId =
      options.serverId ?? options.serverConfig?.serverId ?? 'mcp-server';
    this.defaultTimeoutMs =
      options.defaultTimeoutMs ??
      options.serverConfig?.timeoutMs ??
      DEFAULT_MCP_TRANSPORT_TIMEOUT_MS;
    this.clientInfo = options.clientInfo ?? { ...DEFAULT_MCP_CLIENT_INFO };
    this.protocolVersion = options.protocolVersion ?? MCP_PROTOCOL_VERSION;

    if (options.transport !== undefined) {
      this.transport = options.transport;
    } else if (options.serverConfig !== undefined) {
      this.transport = createMcpTransport(options.serverConfig.transport, {
        defaultTimeoutMs: this.defaultTimeoutMs,
        spawnImpl: options.spawnImpl,
        killProcessGroupImpl: options.killProcessGroupImpl,
        fetchImpl: options.fetchImpl,
        onStderr: options.onStderr
      });
    } else {
      throw new Error('McpClient requires either `transport` or `serverConfig`.');
    }
  }

  get connected(): boolean {
    return this._connected;
  }

  get serverCapabilities(): McpServerCapabilities | undefined {
    return this._serverCapabilities;
  }

  get initializeResult(): McpInitializeResult | undefined {
    return this._initializeResult;
  }

  /**
   * Starts the underlying transport, performs the MCP `initialize` request,
   * caches `serverCapabilities`, and sends `notifications/initialized`.
   */
  async connect(signal?: AbortSignal): Promise<McpInitializeResult> {
    await this.transport.start();

    const rawInit = await this.transport.request<unknown>(
      'initialize',
      {
        protocolVersion: this.protocolVersion,
        capabilities: {},
        clientInfo: this.clientInfo
      },
      { timeoutMs: this.defaultTimeoutMs, signal }
    );

    const parsed = parseInitializeResult(rawInit);
    this._initializeResult = parsed;
    this._serverCapabilities = parsed.capabilities;

    await this.transport.notify('notifications/initialized', undefined, {
      timeoutMs: this.defaultTimeoutMs,
      signal
    });

    this._connected = true;
    return parsed;
  }

  /**
   * Lists all available tools from the MCP server, transparently following
   * `nextCursor` pagination until exhaustion.
   */
  async listTools(signal?: AbortSignal): Promise<McpToolDescriptor[]> {
    const collected: McpToolDescriptor[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
      const params: Record<string, unknown> | undefined =
        cursor !== undefined ? { cursor } : undefined;

      const rawPage = await this.transport.request<unknown>('tools/list', params, {
        timeoutMs: this.defaultTimeoutMs,
        signal
      });

      if (!isRecord(rawPage)) {
        throw new McpTransportError(
          'PROTOCOL_ERROR',
          'Invalid MCP tools/list response: expected object.'
        );
      }

      const rawTools = rawPage['tools'];
      if (!Array.isArray(rawTools)) {
        throw new McpTransportError(
          'PROTOCOL_ERROR',
          'Invalid MCP tools/list response: missing `tools` array.'
        );
      }

      for (const rawTool of rawTools) {
        collected.push(parseToolDescriptor(rawTool));
      }

      const rawNextCursor = rawPage['nextCursor'];
      if (typeof rawNextCursor === 'string' && rawNextCursor.length > 0) {
        if (seenCursors.has(rawNextCursor)) {
          throw new McpTransportError(
            'PROTOCOL_ERROR',
            `MCP tools/list pagination loop detected at cursor "${rawNextCursor}".`
          );
        }
        seenCursors.add(rawNextCursor);
        cursor = rawNextCursor;
      } else {
        return collected;
      }
    }

    throw new McpTransportError(
      'PROTOCOL_ERROR',
      `MCP tools/list exceeded maximum pagination limit (${MAX_PAGINATION_PAGES} pages).`
    );
  }

  /**
   * Invokes an MCP tool by its native server tool name.
   */
  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<McpToolCallResult> {
    const rawResult = await this.transport.request<unknown>(
      'tools/call',
      {
        name,
        arguments: args
      },
      {
        timeoutMs: this.defaultTimeoutMs,
        signal
      }
    );

    return parseToolCallResult(rawResult);
  }

  async close(): Promise<void> {
    this._connected = false;
    await this.transport.close();
  }
}
