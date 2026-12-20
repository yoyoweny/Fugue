export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

export const MCP_MEMORY_SERVER_NAME = 'fugue-session-memory';

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const;

export const MCP_MEMORY_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'fugue_get_session_brief',
    description:
      'Return the normalized session StateCard (<= 16 KB), active agent plan, and cross-engine switch history for the current Fugue session.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'fugue_search_history',
    description:
      'Case-insensitive search across all canonical conversation turns of this session (including turns produced by other engines).',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Non-empty keyword or phrase to search across canonical session turns.'
        },
        engineFilter: {
          type: 'string',
          description: 'Optional engine filter (e.g. "native", "acp:claude-code", "acp:codex").'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Maximum matching messages to return (default: 6, max: 20).'
        }
      },
      required: ['query'],
      additionalProperties: false
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'fugue_read_turns',
    description:
      'Read canonical session messages for a 1-based inclusive turn range [startTurn, endTurn].',
    inputSchema: {
      type: 'object',
      properties: {
        startTurn: {
          type: 'integer',
          minimum: 1,
          description: '1-based inclusive starting turn index.'
        },
        endTurn: {
          type: 'integer',
          minimum: 1,
          description: '1-based inclusive ending turn index.'
        }
      },
      required: ['startTurn', 'endTurn'],
      additionalProperties: false
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'fugue_read_artifact',
    description:
      'Retrieve an archived tool output from this session by exact artifactId, enforcing session ownership and data clearance tiers.',
    inputSchema: {
      type: 'object',
      properties: {
        artifactId: {
          type: 'string',
          description: 'Exact artifact identifier referenced in a [Tool Clue | ... | artifact=<id>] stub.'
        }
      },
      required: ['artifactId'],
      additionalProperties: false
    },
    annotations: READ_ONLY_ANNOTATIONS
  },
  {
    name: 'fugue_list_workspace_changes',
    description:
      'List deduplicated repo-relative modified files and +add/-del summaries accumulated across all turns of this session.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    },
    annotations: READ_ONLY_ANNOTATIONS
  }
];
