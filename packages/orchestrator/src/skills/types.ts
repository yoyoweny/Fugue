import type {
  ExternalSkillImportSource,
  McpUpsertServerRpcParams
} from '@fugue/protocol';

export const MAX_SKILL_FILE_BYTES = 256 * 1024;
export const MAX_MCP_CONFIG_BYTES = 512 * 1024;
export const MAX_MEMORY_PROMPT_CHARS = 6_000;
export const MAX_INLINE_SKILL_BODY_CHARS = 1_800;
export const MAX_TOTAL_SKILLS_PROMPT_CHARS = 8_000;

export const ALL_EXTERNAL_SOURCES: readonly ExternalSkillImportSource[] = [
  'antigravity',
  'claude',
  'codex',
  'cursor'
];

export interface PersistedSkillsManifest {
  version: 1;
  disabledIds: string[];
  sourcesById: Record<string, 'native' | ExternalSkillImportSource>;
}

export interface SkillsManagerOptions {
  /** Base persistent data directory (`<dataDir>/skills/`, `<dataDir>/MEMORY.md`). */
  dataDir: string;
  /** Resolves a registered `projectId` to its canonical `workspaceRoot`. */
  resolveProjectWorkspaceRoot: (projectId: string) => string | undefined;
  /** Optional home directory override for deterministic offline external-import tests. */
  homeDir?: string;
  /** Optional hook to register imported external MCP server configurations. */
  onImportMcpServer?: (
    server: McpUpsertServerRpcParams
  ) => Promise<{ imported: boolean; detail?: string }>;
}

export interface ParsedSkillMarkdown {
  name?: string;
  description?: string;
  body: string;
}
