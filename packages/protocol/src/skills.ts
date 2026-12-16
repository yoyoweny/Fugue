export type SkillScope = 'global' | 'project';

export type ExternalSkillImportSource = 'antigravity' | 'claude' | 'codex' | 'cursor';

export interface SkillSummary {
  /** Stable unique identifier (e.g., `global:<slug>` or `project:<projectId>:<slug>`). */
  id: string;
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  projectId?: string;
  enabled: boolean;
  /** Provenance tag indicating native Fugue skill or external tool import. */
  source?: 'native' | ExternalSkillImportSource;
  filePath: string;
  updatedAt: number;
}

export interface SkillDetail extends SkillSummary {
  /** Full SKILL.md markdown content (frontmatter + instructions). */
  content: string;
}

export interface SkillsListRpcParams {
  projectId?: string;
  scope?: SkillScope;
}

export interface SkillsListRpcResult {
  skills: SkillSummary[];
  globalMemory: string;
  projectMemory?: string;
  globalMemoryPath?: string;
  projectMemoryPath?: string;
}

export interface SkillsGetRpcParams {
  id: string;
  projectId?: string;
}

export interface SkillsGetRpcResult {
  skill: SkillDetail;
}

export interface SkillsUpsertRpcParams {
  /** Existing skill ID when editing; omitted when creating a new skill. */
  id?: string;
  slug?: string;
  name: string;
  description?: string;
  scope: SkillScope;
  projectId?: string;
  enabled?: boolean;
  content: string;
}

export interface SkillsUpsertRpcResult {
  skill: SkillDetail;
}

export interface SkillsToggleRpcParams {
  id: string;
  enabled: boolean;
  projectId?: string;
}

export interface SkillsToggleRpcResult {
  skill: SkillSummary;
}

export interface SkillsDeleteRpcParams {
  id: string;
  projectId?: string;
}

export interface SkillsDeleteRpcResult {
  ok: boolean;
  id: string;
}

export interface SkillsImportExternalRpcParams {
  /** External tools to scan (defaults to all: antigravity, claude, codex, cursor). */
  sources?: ExternalSkillImportSource[];
  /** Target scope for imported skills/rules (defaults to `'global'`). */
  targetScope?: SkillScope;
  projectId?: string;
  importSkills?: boolean;
  importRules?: boolean;
  importMcp?: boolean;
  overwriteExisting?: boolean;
}

export interface ImportedExternalItem {
  source: ExternalSkillImportSource;
  kind: 'skill' | 'rule' | 'mcp';
  name: string;
  status: 'imported' | 'skipped' | 'error';
  detail?: string;
}

export interface SkillsImportExternalRpcResult {
  ok: boolean;
  importedSkills: number;
  importedRules: number;
  importedMcpServers: number;
  skippedCount: number;
  items: ImportedExternalItem[];
  warnings?: string[];
}

export interface MemoryUpdateRpcParams {
  scope: SkillScope;
  projectId?: string;
  /** Full MEMORY.md content when saving from the editor. */
  content?: string;
  /** Optional concise rule to append (deduplicated) instead of replacing full content. */
  appendRule?: string;
}

export interface MemoryUpdateRpcResult {
  ok: boolean;
  scope: SkillScope;
  projectId?: string;
  content: string;
  filePath: string;
}
