import type { McpToolDefinition } from './tool-schemas.js';

export const MCP_PEER_LIST_TOOL_NAME = 'fugue_list_peer_agents';
export const MCP_PEER_READ_TOOL_NAME = 'fugue_read_peer_context';
export const MCP_PEER_SEND_TOOL_NAME = 'fugue_send_peer_message';

const PEER_READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const;

const PEER_SEND_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
} as const;

export const MCP_PEER_READ_ONLY_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: MCP_PEER_LIST_TOOL_NAME,
    description:
      'List active peer agents in your current workspace project (agentId, displayName, engineType, modelId, lifecycleState, peerCollabCapability, and latest preview). Cross-project listing requires explicit human approval.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description:
            'Optional projectId filter; defaults strictly to your own projectId (cross-project listing requires explicit user approval).'
        }
      },
      additionalProperties: false
    },
    annotations: PEER_READ_ONLY_ANNOTATIONS
  },
  {
    name: MCP_PEER_READ_TOOL_NAME,
    description:
      'Read another peer agent\'s normalized AnchoredStateCard and recent conversation turns by targetAgentId (cross-project reads require explicit human approval).',
    inputSchema: {
      type: 'object',
      properties: {
        targetAgentId: {
          type: 'string',
          description: 'Target peer agentId to inspect.'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Number of recent user/assistant turns to include (1..20, default: 8).'
        }
      },
      required: ['targetAgentId'],
      additionalProperties: false
    },
    annotations: PEER_READ_ONLY_ANNOTATIONS
  }
];

export const MCP_PEER_SEND_TOOL_DEFINITION: McpToolDefinition = {
  name: MCP_PEER_SEND_TOOL_NAME,
  description:
    'Send a message to another peer agent by targetAgentId across engines/vendors (wakes idle peers or queues into active ones). Enforces cross-project human approval and recursion depth limits. Use waitForReply: false for fire-and-forget handoffs or true for synchronous replies.',
  inputSchema: {
    type: 'object',
    properties: {
      targetAgentId: {
        type: 'string',
        description: 'Target peer agentId (cannot be your own agentId).'
      },
      message: {
        type: 'string',
        description: 'Message or question to deliver to the target peer agent.'
      },
      waitForReply: {
        type: 'boolean',
        description:
          'Wait for the peer agent reply before returning (default: true). Pass false for asynchronous fire-and-forget handoffs.'
      }
    },
    required: ['targetAgentId', 'message'],
    additionalProperties: false
  },
  annotations: PEER_SEND_ANNOTATIONS
};

export const MCP_PEER_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  ...MCP_PEER_READ_ONLY_TOOL_DEFINITIONS,
  MCP_PEER_SEND_TOOL_DEFINITION
];

export const MCP_PEER_TOOL_NAMES: ReadonlySet<string> = new Set(
  MCP_PEER_TOOL_DEFINITIONS.map((tool) => tool.name)
);
