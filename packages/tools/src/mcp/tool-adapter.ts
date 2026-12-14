import type {
  McpContentItem,
  McpServerConfig,
  McpToolDescriptor,
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@consumagent/protocol';
import type { SpawnFn } from '../process-group.js';
import { McpClient } from './client.js';
import {
  McpJsonRpcError,
  McpTransportError,
  type FetchFn
} from './transport.js';

export interface CreateMcpSandboxedToolsOptions {
  signal?: AbortSignal;
  /** Optional pre-discovered descriptors to avoid an extra `tools/list` round trip. */
  descriptors?: readonly McpToolDescriptor[];
}

export interface McpToolManagerOptions {
  spawnImpl?: SpawnFn;
  killProcessGroupImpl?: (pid: number | undefined) => void;
  fetchImpl?: FetchFn;
  clientInfo?: { name: string; version: string };
  onStderr?: (serverId: string, chunk: string) => void;
}

export interface RegisteredMcpServer {
  readonly config: McpServerConfig;
  readonly client: McpClient;
  readonly tools: readonly SandboxedTool[];
}

export function formatMcpToolName(
  serverConfig: McpServerConfig,
  rawToolName: string
): string {
  const customPrefix = serverConfig.toolNamePrefix?.trim();
  if (customPrefix !== undefined && customPrefix.length > 0) {
    return /[_.:/-]$/.test(customPrefix)
      ? `${customPrefix}${rawToolName}`
      : `${customPrefix}__${rawToolName}`;
  }
  return `mcp__${serverConfig.serverId}__${rawToolName}`;
}

export function formatMcpContentItems(items: readonly McpContentItem[]): string {
  const rendered: string[] = [];

  for (const item of items) {
    if (item.type === 'text') {
      rendered.push(item.text);
    } else if (item.type === 'image') {
      const unpaddedLen = item.data.replace(/=+$/, '').length;
      const approxBytes = Math.floor((unpaddedLen * 3) / 4);
      rendered.push(
        `[Image content | mimeType=${item.mimeType} | approxBytes=${approxBytes} | base64Chars=${item.data.length}]`
      );
    } else {
      const mimeSuffix =
        item.resource.mimeType !== undefined ? ` (${item.resource.mimeType})` : '';
      if (item.resource.text !== undefined) {
        rendered.push(
          `[Resource: ${item.resource.uri}${mimeSuffix}]\n${item.resource.text}`
        );
      } else if (item.resource.blob !== undefined) {
        rendered.push(
          `[Binary Resource: ${item.resource.uri}${mimeSuffix} | base64Chars=${item.resource.blob.length}]`
        );
      } else {
        rendered.push(`[Resource: ${item.resource.uri}${mimeSuffix}]`);
      }
    }
  }

  return rendered.join('\n\n');
}

function canonicalizeSchemaObject(
  input: Record<string, unknown>
): Record<string, unknown> {
  const sortedKeys = Object.keys(input).sort();
  const out: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    const val = input[key];
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      out[key] = canonicalizeSchemaObject(val as Record<string, unknown>);
    } else if (Array.isArray(val)) {
      out[key] = val.map((entry) =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry)
          ? canonicalizeSchemaObject(entry as Record<string, unknown>)
          : entry
      );
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function adaptMcpToolDescriptor(
  client: McpClient,
  serverConfig: McpServerConfig,
  descriptor: McpToolDescriptor
): SandboxedTool {
  const qualifiedName = formatMcpToolName(serverConfig, descriptor.name);
  const label = serverConfig.displayName ?? serverConfig.serverId;
  const descriptionBody =
    descriptor.description !== undefined && descriptor.description.trim().length > 0
      ? descriptor.description.trim()
      : descriptor.name;

  const baseSchema: Record<string, unknown> = {
    type: 'object',
    ...descriptor.inputSchema
  };

  return {
    definition: {
      name: qualifiedName,
      description: `[MCP:${label}] ${descriptionBody}`,
      inputSchema: canonicalizeSchemaObject(baseSchema),
      defaultPermission: serverConfig.defaultPermission ?? 'ask_user',
      readOnly: serverConfig.readOnlyByDefault ?? false
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      if (ctx.signal?.aborted) {
        return {
          ok: false,
          output: `MCP_ABORTED (${serverConfig.serverId}/${descriptor.name}): Tool execution was aborted.`
        };
      }

      try {
        const callResult = await client.callTool(descriptor.name, args, ctx.signal);
        const formatted = formatMcpContentItems(callResult.content);

        if (callResult.isError === true) {
          return {
            ok: false,
            output:
              formatted.length > 0
                ? `MCP_TOOL_ERROR (${serverConfig.serverId}/${descriptor.name}): ${formatted}`
                : `MCP_TOOL_ERROR (${serverConfig.serverId}/${descriptor.name}): Tool reported isError=true with no content.`
          };
        }

        return {
          ok: true,
          output: formatted
        };
      } catch (err) {
        if (err instanceof McpJsonRpcError) {
          return {
            ok: false,
            output: `MCP_RPC_ERROR (${serverConfig.serverId}/${descriptor.name}, code=${err.rpcCode}): ${err.message}`
          };
        }
        if (err instanceof McpTransportError) {
          return {
            ok: false,
            output: `MCP_${err.code} (${serverConfig.serverId}/${descriptor.name}): ${err.message}`
          };
        }
        return {
          ok: false,
          output: `MCP_CALL_ERROR (${serverConfig.serverId}/${descriptor.name}): ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  };
}

/**
 * Discovers tools from a connected `McpClient` (or adapts provided descriptors)
 * and bridges them into deterministic ConsumAgent `SandboxedTool` instances.
 */
export async function createMcpSandboxedTools(
  client: McpClient,
  serverConfig: McpServerConfig,
  options?: CreateMcpSandboxedToolsOptions
): Promise<SandboxedTool[]> {
  const descriptors =
    options?.descriptors !== undefined
      ? [...options.descriptors]
      : await client.listTools(options?.signal);

  descriptors.sort((a, b) => a.name.localeCompare(b.name));

  return descriptors.map((descriptor) =>
    adaptMcpToolDescriptor(client, serverConfig, descriptor)
  );
}

/**
 * Manages lifecycle and tool discovery across multiple MCP servers (stdio and
 * Streamable HTTP), exposing a unified, deterministically ordered set of
 * `SandboxedTool` instances for the Runtime Kernel.
 */
export class McpToolManager {
  private readonly options: McpToolManagerOptions;
  private readonly servers = new Map<string, RegisteredMcpServer>();

  constructor(options: McpToolManagerOptions = {}) {
    this.options = options;
  }

  async registerServer(
    config: McpServerConfig,
    signal?: AbortSignal
  ): Promise<SandboxedTool[]> {
    if (config.serverId.trim().length === 0) {
      throw new Error('McpServerConfig requires a non-empty serverId.');
    }
    if (this.servers.has(config.serverId)) {
      throw new Error(
        `MCP server "${config.serverId}" is already registered. Call unregisterServer() first.`
      );
    }

    const client = new McpClient({
      serverConfig: config,
      clientInfo: this.options.clientInfo,
      spawnImpl: this.options.spawnImpl,
      killProcessGroupImpl: this.options.killProcessGroupImpl,
      fetchImpl: this.options.fetchImpl,
      onStderr:
        this.options.onStderr !== undefined
          ? (chunk) => this.options.onStderr?.(config.serverId, chunk)
          : undefined
    });

    try {
      await client.connect(signal);
      const tools = await createMcpSandboxedTools(client, config, { signal });
      this.servers.set(config.serverId, { config, client, tools });
      return [...tools];
    } catch (err) {
      await client.close().catch(() => undefined);
      throw err;
    }
  }

  async registerServers(
    configs: readonly McpServerConfig[],
    signal?: AbortSignal
  ): Promise<SandboxedTool[]> {
    for (const config of configs) {
      await this.registerServer(config, signal);
    }
    return this.getTools();
  }

  async refreshServerTools(
    serverId: string,
    signal?: AbortSignal
  ): Promise<SandboxedTool[]> {
    const existing = this.servers.get(serverId);
    if (existing === undefined) {
      throw new Error(`MCP server "${serverId}" is not registered.`);
    }
    const tools = await createMcpSandboxedTools(existing.client, existing.config, {
      signal
    });
    this.servers.set(serverId, {
      config: existing.config,
      client: existing.client,
      tools
    });
    return [...tools];
  }

  getServer(serverId: string): RegisteredMcpServer | undefined {
    return this.servers.get(serverId);
  }

  listServerIds(): string[] {
    return [...this.servers.keys()].sort();
  }

  getTools(serverId?: string): SandboxedTool[] {
    if (serverId !== undefined) {
      const server = this.servers.get(serverId);
      return server !== undefined ? [...server.tools] : [];
    }

    const allTools: SandboxedTool[] = [];
    for (const server of this.servers.values()) {
      allTools.push(...server.tools);
    }
    allTools.sort((a, b) => a.definition.name.localeCompare(b.definition.name));
    return allTools;
  }

  async unregisterServer(serverId: string): Promise<void> {
    const existing = this.servers.get(serverId);
    if (existing === undefined) {
      return;
    }
    this.servers.delete(serverId);
    await existing.client.close();
  }

  async closeAll(): Promise<void> {
    const entries = [...this.servers.values()];
    this.servers.clear();
    await Promise.allSettled(entries.map((entry) => entry.client.close()));
  }
}
