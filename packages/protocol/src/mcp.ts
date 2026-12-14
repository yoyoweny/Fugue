import type { PermissionTier } from './messages.js';

export interface McpStdioTransportConfig {
  kind: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpStreamableHttpTransportConfig {
  kind: 'streamable-http';
  url: string;
  headers?: Record<string, string>;
}

export type McpTransportConfig = McpStdioTransportConfig | McpStreamableHttpTransportConfig;

export interface McpServerConfig {
  serverId: string;
  displayName?: string;
  transport: McpTransportConfig;
  defaultPermission?: PermissionTier;
  readOnlyByDefault?: boolean;
  toolNamePrefix?: string;
  timeoutMs?: number;
}

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerCapabilities {
  tools?: { listChanged?: boolean };
  resources?: { subscribe?: boolean; listChanged?: boolean };
  prompts?: { listChanged?: boolean };
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: McpServerCapabilities;
  serverInfo: {
    name: string;
    version?: string;
  };
}

export type McpContentItem =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource'; resource: { uri: string; text?: string; blob?: string; mimeType?: string } };

export interface McpToolCallResult {
  content: McpContentItem[];
  isError?: boolean;
}
