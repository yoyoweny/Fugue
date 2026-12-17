import type { McpTransportConfig } from '@fugue/protocol';
import { StreamableHttpMcpTransport } from './http-transport.js';
import { StdioMcpTransport } from './stdio-transport.js';
import type { CreateMcpTransportOptions, McpTransport } from './transport-types.js';

export { StreamableHttpMcpTransport } from './http-transport.js';
export { StdioMcpTransport } from './stdio-transport.js';
export {
  DEFAULT_MCP_TRANSPORT_TIMEOUT_MS,
  McpJsonRpcError,
  McpTransportError,
  type CreateMcpTransportOptions,
  type FetchFn,
  type JsonRpcErrorObject,
  type JsonRpcId,
  type JsonRpcNotificationMessage,
  type JsonRpcRequestMessage,
  type JsonRpcResponseMessage,
  type McpFetchRequestInit,
  type McpRequestOptions,
  type McpTransport,
  type McpTransportErrorCode,
  type StdioMcpTransportOptions,
  type StreamableHttpMcpTransportOptions
} from './transport-types.js';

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
