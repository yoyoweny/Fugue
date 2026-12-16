import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import type {
  ExternalSkillImportSource,
  ImportedExternalItem,
  McpUpsertServerRpcParams,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  SkillDetail,
  SkillScope,
  SkillsDeleteRpcParams,
  SkillsDeleteRpcResult,
  SkillsGetRpcParams,
  SkillsGetRpcResult,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcParams,
  SkillsListRpcResult,
  SkillsToggleRpcParams,
  SkillsToggleRpcResult,
  SkillsUpsertRpcParams,
  SkillsUpsertRpcResult,
  SkillSummary
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError
} from './orchestrator.js';
import { sanitizeMcpServerConfigInput } from './runtime-config.js';

const MAX_SKILL_FILE_BYTES = 256 * 1024;
const MAX_MCP_CONFIG_BYTES = 512 * 1024;
const MAX_MEMORY_PROMPT_CHARS = 6_000;
const MAX_INLINE_SKILL_BODY_CHARS = 1_800;
const MAX_TOTAL_SKILLS_PROMPT_CHARS = 8_000;

const ALL_EXTERNAL_SOURCES: readonly ExternalSkillImportSource[] = [
  'antigravity',
  'claude',
  'codex',
  'cursor'
];

interface PersistedSkillsManifest {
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

export function sanitizeSkillSlug(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!normalized) {
    return 'custom-skill';
  }
  return normalized.slice(0, 64);
}

interface ParsedSkillMarkdown {
  name?: string;
  description?: string;
  body: string;
}

export function parseSkillMarkdown(rawContent: string): ParsedSkillMarkdown {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  if (normalized.startsWith('---\n')) {
    const closingIdx = normalized.indexOf('\n---\n', 4);
    const closingEofIdx =
      closingIdx === -1 && normalized.endsWith('\n---') ? normalized.length - 4 : -1;
    const endFrontmatter = closingIdx !== -1 ? closingIdx : closingEofIdx;
    if (endFrontmatter !== -1) {
      const yamlBlock = normalized.slice(4, endFrontmatter);
      const body =
        closingIdx !== -1 ? normalized.slice(closingIdx + 5).trim() : '';
      let name: string | undefined;
      let description: string | undefined;
      for (const line of yamlBlock.split('\n')) {
        const colonIdx = line.indexOf(':');
        if (colonIdx <= 0) continue;
        const key = line.slice(0, colonIdx).trim().toLowerCase();
        const rawVal = line
          .slice(colonIdx + 1)
          .trim()
          .replace(/^['"]|['"]$/g, '');
        if (key === 'name' && rawVal.length > 0) {
          name = rawVal;
        } else if (key === 'description' && rawVal.length > 0) {
          description = rawVal;
        }
      }
      return {
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        body
      };
    }
  }

  let inferredName: string | undefined;
  let inferredDesc: string | undefined;
  for (const line of normalized.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!inferredName && /^#{1,3}\s+/.test(trimmed)) {
      inferredName = trimmed.replace(/^#{1,3}\s+/, '').trim();
      continue;
    }
    if (!inferredDesc && !trimmed.startsWith('#') && !trimmed.startsWith('```')) {
      inferredDesc = trimmed.slice(0, 220);
      break;
    }
  }

  return {
    ...(inferredName !== undefined ? { name: inferredName } : {}),
    ...(inferredDesc !== undefined ? { description: inferredDesc } : {}),
    body: normalized.trim()
  };
}

function buildSkillMarkdownDocument(params: {
  name: string;
  description: string;
  rawContent: string;
}): string {
  const trimmed = params.rawContent.replace(/\r\n/g, '\n').trim();
  if (trimmed.startsWith('---\n')) {
    const parsed = parseSkillMarkdown(trimmed);
    const finalName = params.name.trim() || parsed.name || 'Custom Skill';
    const finalDesc = params.description.trim() || parsed.description || '';
    const safeName = finalName.replace(/\r?\n/g, ' ').replace(/"/g, '\\"');
    const safeDesc = finalDesc.replace(/\r?\n/g, ' ').replace(/"/g, '\\"');
    const frontmatter = [
      '---',
      `name: "${safeName}"`,
      ...(safeDesc.length > 0 ? [`description: "${safeDesc}"`] : []),
      '---'
    ].join('\n');
    return parsed.body.length > 0 ? `${frontmatter}\n\n${parsed.body}\n` : `${frontmatter}\n`;
  }

  const safeName = params.name.trim().replace(/\r?\n/g, ' ').replace(/"/g, '\\"');
  const safeDesc = params.description.trim().replace(/\r?\n/g, ' ').replace(/"/g, '\\"');
  const frontmatter = [
    '---',
    `name: "${safeName}"`,
    ...(safeDesc.length > 0 ? [`description: "${safeDesc}"`] : []),
    '---'
  ].join('\n');
  return trimmed.length > 0 ? `${frontmatter}\n\n${trimmed}\n` : `${frontmatter}\n`;
}

function makeSkillId(scope: SkillScope, slug: string, projectId?: string): string {
  return scope === 'global' ? `global:${slug}` : `project:${projectId ?? ''}:${slug}`;
}

function parseSkillId(
  id: string,
  fallbackProjectId?: string
): { scope: SkillScope; slug: string; projectId?: string } {
  const trimmed = id.trim();
  if (trimmed.startsWith('global:')) {
    const slug = sanitizeSkillSlug(trimmed.slice('global:'.length));
    return { scope: 'global', slug };
  }
  if (trimmed.startsWith('project:')) {
    const rest = trimmed.slice('project:'.length);
    const sepIdx = rest.lastIndexOf(':');
    if (sepIdx > 0) {
      const projectId = rest.slice(0, sepIdx).trim();
      const slug = sanitizeSkillSlug(rest.slice(sepIdx + 1));
      return { scope: 'project', projectId, slug };
    }
  }
  if (fallbackProjectId) {
    return { scope: 'project', projectId: fallbackProjectId, slug: sanitizeSkillSlug(trimmed) };
  }
  return { scope: 'global', slug: sanitizeSkillSlug(trimmed) };
}

async function readFileIfUnderLimit(filePath: string, maxBytes: number): Promise<string | null> {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile() || st.size > maxBytes) {
      return null;
    }
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

function normalizeRuleLine(rawRule: string): string {
  const collapsed = rawRule
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ');
  const stripped = collapsed.replace(/^[-*•]\s+/, '').trim();
  return stripped.slice(0, 500);
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Manages Global & Project `SKILL.md` skills, persistent `MEMORY.md` rules, and user-triggered
 * external imports (`antigravity`, `claude`, `codex`, `cursor`) with zero cold-start probing.
 */
export class SkillsManager {
  private readonly dataDir: string;
  private readonly globalSkillsDir: string;
  private readonly globalMemoryPath: string;
  private readonly manifestPath: string;
  private readonly homeDir: string;
  private readonly resolveProjectWorkspaceRoot: (projectId: string) => string | undefined;
  private readonly onImportMcpServer?: (
    server: McpUpsertServerRpcParams
  ) => Promise<{ imported: boolean; detail?: string }>;

  private manifestCache?: PersistedSkillsManifest;

  constructor(options: SkillsManagerOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.globalSkillsDir = path.join(this.dataDir, 'skills');
    this.globalMemoryPath = path.join(this.dataDir, 'MEMORY.md');
    this.manifestPath = path.join(this.dataDir, 'skills-manifest.json');
    this.homeDir = options.homeDir ? path.resolve(options.homeDir) : homedir();
    this.resolveProjectWorkspaceRoot = options.resolveProjectWorkspaceRoot;
    this.onImportMcpServer = options.onImportMcpServer;
  }

  private async loadManifest(): Promise<PersistedSkillsManifest> {
    if (this.manifestCache) {
      return this.manifestCache;
    }
    try {
      const raw = await fs.readFile(this.manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedSkillsManifest>;
      this.manifestCache = {
        version: 1,
        disabledIds: Array.isArray(parsed.disabledIds)
          ? parsed.disabledIds.filter((x): x is string => typeof x === 'string')
          : [],
        sourcesById: isRecord(parsed.sourcesById)
          ? (parsed.sourcesById as Record<string, 'native' | ExternalSkillImportSource>)
          : {}
      };
    } catch {
      this.manifestCache = {
        version: 1,
        disabledIds: [],
        sourcesById: {}
      };
    }
    return this.manifestCache;
  }

  private async saveManifest(manifest: PersistedSkillsManifest): Promise<void> {
    this.manifestCache = manifest;
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmpPath = `${this.manifestPath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, this.manifestPath);
  }

  private requireProjectRoot(projectId: string | undefined): { projectId: string; root: string } {
    const trimmed = projectId?.trim();
    if (!trimmed) {
      throw new OrchestratorValidationError('projectId is required for project-scoped skills or memory.');
    }
    const root = this.resolveProjectWorkspaceRoot(trimmed);
    if (!root) {
      throw new OrchestratorNotFoundError(`Project not found: ${trimmed}`);
    }
    return { projectId: trimmed, root: path.resolve(root) };
  }

  private getScopeSkillsDir(scope: SkillScope, projectId?: string): string {
    if (scope === 'global') {
      return this.globalSkillsDir;
    }
    const { root } = this.requireProjectRoot(projectId);
    return path.join(root, '.fugue', 'skills');
  }

  getMemoryFilePath(scope: SkillScope, projectId?: string): string {
    if (scope === 'global') {
      return this.globalMemoryPath;
    }
    const { root } = this.requireProjectRoot(projectId);
    return path.join(root, '.fugue', 'MEMORY.md');
  }

  async readMemory(scope: SkillScope, projectId?: string): Promise<string> {
    try {
      const memPath = this.getMemoryFilePath(scope, projectId);
      return await fs.readFile(memPath, 'utf8');
    } catch {
      return '';
    }
  }

  private async scanSkillsInDir(params: {
    dir: string;
    scope: SkillScope;
    projectId?: string;
    manifest: PersistedSkillsManifest;
  }): Promise<SkillDetail[]> {
    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = await fs.readdir(params.dir, { withFileTypes: true });
    } catch {
      return [];
    }

    const disabledSet = new Set(params.manifest.disabledIds);
    const details: SkillDetail[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const slug = sanitizeSkillSlug(entry.name);
      const filePath = path.join(params.dir, entry.name, 'SKILL.md');
      let st: Awaited<ReturnType<typeof fs.stat>>;
      let content: string;
      try {
        st = await fs.stat(filePath);
        if (!st.isFile() || st.size > MAX_SKILL_FILE_BYTES) {
          continue;
        }
        content = await fs.readFile(filePath, 'utf8');
      } catch {
        continue;
      }

      const parsed = parseSkillMarkdown(content);
      const id = makeSkillId(params.scope, slug, params.projectId);
      const source = params.manifest.sourcesById[id] ?? 'native';
      details.push({
        id,
        slug,
        name: parsed.name?.trim() || slug,
        description: parsed.description?.trim() || '',
        scope: params.scope,
        ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
        enabled: !disabledSet.has(id),
        source,
        filePath,
        updatedAt: Math.round(st.mtimeMs),
        content
      });
    }

    details.sort((a, b) => a.slug.localeCompare(b.slug));
    return details;
  }

  private toSummary(detail: SkillDetail): SkillSummary {
    const { content: _content, ...summary } = detail;
    return summary;
  }

  async listSkills(params: SkillsListRpcParams = {}): Promise<SkillsListRpcResult> {
    const manifest = await this.loadManifest();
    const skills: SkillSummary[] = [];

    if (!params.scope || params.scope === 'global') {
      const globalDetails = await this.scanSkillsInDir({
        dir: this.globalSkillsDir,
        scope: 'global',
        manifest
      });
      for (const item of globalDetails) {
        skills.push(this.toSummary(item));
      }
    }

    const trimmedProjectId = params.projectId?.trim();
    const hasValidProject =
      Boolean(trimmedProjectId) &&
      trimmedProjectId !== GENERAL_WORKSPACE_PROJECT_ID &&
      Boolean(this.resolveProjectWorkspaceRoot(trimmedProjectId!));

    if ((!params.scope || params.scope === 'project') && hasValidProject && trimmedProjectId) {
      const projDir = this.getScopeSkillsDir('project', trimmedProjectId);
      const projectDetails = await this.scanSkillsInDir({
        dir: projDir,
        scope: 'project',
        projectId: trimmedProjectId,
        manifest
      });
      for (const item of projectDetails) {
        skills.push(this.toSummary(item));
      }
    }

    const globalMemory = await this.readMemory('global');
    const result: SkillsListRpcResult = {
      skills,
      globalMemory,
      globalMemoryPath: this.globalMemoryPath
    };

    if (hasValidProject && trimmedProjectId) {
      result.projectMemory = await this.readMemory('project', trimmedProjectId);
      result.projectMemoryPath = this.getMemoryFilePath('project', trimmedProjectId);
    }

    return result;
  }

  async getSkill(params: SkillsGetRpcParams): Promise<SkillsGetRpcResult> {
    const resolved = parseSkillId(params.id, params.projectId);
    const manifest = await this.loadManifest();
    const baseDir = this.getScopeSkillsDir(resolved.scope, resolved.projectId);
    const filePath = path.join(baseDir, resolved.slug, 'SKILL.md');

    let st: Awaited<ReturnType<typeof fs.stat>>;
    let content: string;
    try {
      st = await fs.stat(filePath);
      content = await fs.readFile(filePath, 'utf8');
    } catch {
      throw new OrchestratorNotFoundError(`Skill not found: ${params.id}`);
    }

    const parsed = parseSkillMarkdown(content);
    const canonicalId = makeSkillId(resolved.scope, resolved.slug, resolved.projectId);
    return {
      skill: {
        id: canonicalId,
        slug: resolved.slug,
        name: parsed.name?.trim() || resolved.slug,
        description: parsed.description?.trim() || '',
        scope: resolved.scope,
        ...(resolved.projectId !== undefined ? { projectId: resolved.projectId } : {}),
        enabled: !manifest.disabledIds.includes(canonicalId),
        source: manifest.sourcesById[canonicalId] ?? 'native',
        filePath,
        updatedAt: Math.round(st.mtimeMs),
        content
      }
    };
  }

  async upsertSkill(
    params: SkillsUpsertRpcParams & { source?: 'native' | ExternalSkillImportSource }
  ): Promise<SkillsUpsertRpcResult> {
    const name = params.name.trim();
    if (!name) {
      throw new OrchestratorValidationError('Skill name must not be empty.');
    }
    const scope = params.scope;
    if (scope !== 'global' && scope !== 'project') {
      throw new OrchestratorValidationError(`Invalid skill scope "${String(scope)}".`);
    }

    const projectId =
      scope === 'project' ? this.requireProjectRoot(params.projectId).projectId : undefined;
    const existingParsed = params.id ? parseSkillId(params.id, projectId) : undefined;
    const slug = sanitizeSkillSlug(params.slug || existingParsed?.slug || name);
    const id = makeSkillId(scope, slug, projectId);

    const baseDir = this.getScopeSkillsDir(scope, projectId);
    const skillDir = path.join(baseDir, slug);
    const filePath = path.join(skillDir, 'SKILL.md');

    const parsedInput = parseSkillMarkdown(params.content);
    const description = (params.description ?? parsedInput.description ?? '').trim();
    const formattedMarkdown = buildSkillMarkdownDocument({
      name,
      description,
      rawContent: params.content
    });

    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(filePath, formattedMarkdown, 'utf8');
    const st = await fs.stat(filePath);

    const manifest = await this.loadManifest();
    const disabledSet = new Set(manifest.disabledIds);
    const enabled =
      params.enabled !== undefined ? Boolean(params.enabled) : !disabledSet.has(id);
    if (enabled) {
      disabledSet.delete(id);
    } else {
      disabledSet.add(id);
    }
    manifest.disabledIds = [...disabledSet];
    if (params.source) {
      manifest.sourcesById[id] = params.source;
    } else if (!manifest.sourcesById[id]) {
      manifest.sourcesById[id] = 'native';
    }
    await this.saveManifest(manifest);

    return {
      skill: {
        id,
        slug,
        name,
        description,
        scope,
        ...(projectId !== undefined ? { projectId } : {}),
        enabled,
        source: manifest.sourcesById[id] ?? 'native',
        filePath,
        updatedAt: Math.round(st.mtimeMs),
        content: formattedMarkdown
      }
    };
  }

  async toggleSkill(params: SkillsToggleRpcParams): Promise<SkillsToggleRpcResult> {
    const existing = await this.getSkill({
      id: params.id,
      ...(params.projectId !== undefined ? { projectId: params.projectId } : {})
    });
    const manifest = await this.loadManifest();
    const disabledSet = new Set(manifest.disabledIds);
    if (params.enabled) {
      disabledSet.delete(existing.skill.id);
    } else {
      disabledSet.add(existing.skill.id);
    }
    manifest.disabledIds = [...disabledSet];
    await this.saveManifest(manifest);

    return {
      skill: {
        ...this.toSummary(existing.skill),
        enabled: params.enabled
      }
    };
  }

  async deleteSkill(params: SkillsDeleteRpcParams): Promise<SkillsDeleteRpcResult> {
    const resolved = parseSkillId(params.id, params.projectId);
    const canonicalId = makeSkillId(resolved.scope, resolved.slug, resolved.projectId);
    const baseDir = this.getScopeSkillsDir(resolved.scope, resolved.projectId);
    const skillDir = path.join(baseDir, resolved.slug);

    let existed = false;
    try {
      const st = await fs.stat(skillDir);
      existed = st.isDirectory();
    } catch {
      existed = false;
    }

    if (existed) {
      await fs.rm(skillDir, { recursive: true, force: true });
    }

    const manifest = await this.loadManifest();
    manifest.disabledIds = manifest.disabledIds.filter((item) => item !== canonicalId);
    delete manifest.sourcesById[canonicalId];
    await this.saveManifest(manifest);

    return {
      ok: existed,
      id: canonicalId
    };
  }

  async updateMemory(params: MemoryUpdateRpcParams): Promise<MemoryUpdateRpcResult> {
    const scope = params.scope;
    if (scope !== 'global' && scope !== 'project') {
      throw new OrchestratorValidationError(`Invalid memory scope "${String(scope)}".`);
    }
    const projectId =
      scope === 'project' ? this.requireProjectRoot(params.projectId).projectId : undefined;
    const filePath = this.getMemoryFilePath(scope, projectId);
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    let nextContent: string;
    if (params.appendRule !== undefined) {
      const cleanRule = normalizeRuleLine(params.appendRule);
      if (!cleanRule) {
        throw new OrchestratorValidationError('appendRule must not be empty.');
      }
      const current = await this.readMemory(scope, projectId);
      const lowerNeedle = cleanRule.toLowerCase();
      const existingLines = current
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => line.trim().replace(/^[-*•]\s+/, '').toLowerCase());
      if (existingLines.includes(lowerNeedle)) {
        nextContent = current;
      } else {
        const trimmedCurrent = current.trimEnd();
        const bullet = `- ${cleanRule}`;
        if (trimmedCurrent.length === 0) {
          nextContent = `# Persistent Memory\n\n## Learned Rules\n${bullet}\n`;
        } else if (/^##\s+Learned Rules\b/im.test(trimmedCurrent)) {
          nextContent = `${trimmedCurrent}\n${bullet}\n`;
        } else {
          nextContent = `${trimmedCurrent}\n\n## Learned Rules\n${bullet}\n`;
        }
        await fs.writeFile(filePath, nextContent, 'utf8');
      }
    } else {
      const raw = params.content ?? '';
      nextContent = raw.length > 0 && !raw.endsWith('\n') ? `${raw}\n` : raw;
      await fs.writeFile(filePath, nextContent, 'utf8');
    }

    return {
      ok: true,
      scope,
      ...(projectId !== undefined ? { projectId } : {}),
      content: nextContent,
      filePath
    };
  }

  /**
   * User-triggered 1-click import from local developer agent setups (`antigravity`, `claude`,
   * `codex`, `cursor`). NEVER executed on cold daemon startup.
   */
  async importExternal(
    params: SkillsImportExternalRpcParams = {}
  ): Promise<SkillsImportExternalRpcResult> {
    const requestedSources =
      params.sources && params.sources.length > 0
        ? params.sources.filter((s): s is ExternalSkillImportSource =>
            ALL_EXTERNAL_SOURCES.includes(s)
          )
        : [...ALL_EXTERNAL_SOURCES];
    const targetScope: SkillScope = params.targetScope ?? 'global';
    const projectId =
      targetScope === 'project'
        ? this.requireProjectRoot(params.projectId).projectId
        : undefined;
    const doSkills = params.importSkills !== false;
    const doRules = params.importRules !== false;
    const doMcp = params.importMcp !== false;
    const overwrite = params.overwriteExisting === true;

    const items: ImportedExternalItem[] = [];
    const warnings: string[] = [];
    let importedSkills = 0;
    let importedRules = 0;
    let importedMcpServers = 0;
    let skippedCount = 0;

    const existingList = await this.listSkills({
      scope: targetScope,
      ...(projectId !== undefined ? { projectId } : {})
    });
    const existingSlugs = new Set(
      existingList.skills.filter((s) => s.scope === targetScope).map((s) => s.slug)
    );

    const importSkillCandidate = async (
      source: ExternalSkillImportSource,
      rawSlug: string,
      rawContent: string
    ): Promise<void> => {
      const slug = sanitizeSkillSlug(rawSlug);
      const parsed = parseSkillMarkdown(rawContent);
      const displayName = parsed.name?.trim() || rawSlug;
      if (existingSlugs.has(slug) && !overwrite) {
        skippedCount += 1;
        items.push({
          source,
          kind: 'skill',
          name: displayName,
          status: 'skipped',
          detail: `Skill "${slug}" already exists.`
        });
        return;
      }
      try {
        await this.upsertSkill({
          slug,
          name: displayName,
          description: parsed.description ?? '',
          scope: targetScope,
          ...(projectId !== undefined ? { projectId } : {}),
          content: rawContent,
          source
        });
        existingSlugs.add(slug);
        importedSkills += 1;
        items.push({
          source,
          kind: 'skill',
          name: displayName,
          status: 'imported'
        });
      } catch (err) {
        items.push({
          source,
          kind: 'skill',
          name: displayName,
          status: 'error',
          detail: err instanceof Error ? err.message : String(err)
        });
      }
    };

    const importSkillFolders = async (
      source: ExternalSkillImportSource,
      parentDir: string
    ): Promise<void> => {
      let entries: Array<{ name: string; isDirectory: () => boolean }>;
      try {
        entries = await fs.readdir(parentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillMdPath = path.join(parentDir, entry.name, 'SKILL.md');
        const content = await readFileIfUnderLimit(skillMdPath, MAX_SKILL_FILE_BYTES);
        if (content !== null && content.trim().length > 0) {
          await importSkillCandidate(source, entry.name, content);
        }
      }
    };

    const importFlatMarkdownAsSkills = async (
      source: ExternalSkillImportSource,
      dir: string,
      extensions: readonly string[]
    ): Promise<void> => {
      let entries: Array<{ name: string; isFile: () => boolean }>;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const lower = entry.name.toLowerCase();
        const ext = extensions.find((e) => lower.endsWith(e));
        if (!ext) continue;
        const baseName = entry.name.slice(0, entry.name.length - ext.length);
        const content = await readFileIfUnderLimit(path.join(dir, entry.name), MAX_SKILL_FILE_BYTES);
        if (content !== null && content.trim().length > 0) {
          await importSkillCandidate(source, `${source}-${baseName}`, content);
        }
      }
    };

    const importRuleFile = async (
      source: ExternalSkillImportSource,
      label: string,
      filePath: string
    ): Promise<void> => {
      const content = await readFileIfUnderLimit(filePath, MAX_SKILL_FILE_BYTES);
      if (content === null || content.trim().length === 0) {
        return;
      }
      const marker = `### Imported Rules (${source}: ${label})`;
      const currentMem = await this.readMemory(targetScope, projectId);
      if (currentMem.includes(marker) && !overwrite) {
        skippedCount += 1;
        items.push({
          source,
          kind: 'rule',
          name: label,
          status: 'skipped',
          detail: 'Rule block already present in MEMORY.md.'
        });
        return;
      }
      const clipped = content.trim().slice(0, 4_000);
      const block = `${marker}\n${clipped}\n`;
      let nextMem: string;
      if (currentMem.includes(marker)) {
        const startIdx = currentMem.indexOf(marker);
        const nextSectionIdx = currentMem.indexOf('\n### Imported Rules (', startIdx + marker.length);
        nextMem =
          nextSectionIdx === -1
            ? `${currentMem.slice(0, startIdx).trimEnd()}\n\n${block}`
            : `${currentMem.slice(0, startIdx)}${block}\n${currentMem.slice(nextSectionIdx + 1)}`;
      } else {
        nextMem =
          currentMem.trim().length === 0
            ? `# Persistent Memory\n\n${block}`
            : `${currentMem.trimEnd()}\n\n${block}`;
      }
      await this.updateMemory({
        scope: targetScope,
        ...(projectId !== undefined ? { projectId } : {}),
        content: nextMem
      });
      importedRules += 1;
      items.push({
        source,
        kind: 'rule',
        name: label,
        status: 'imported'
      });
    };

    const importMcpJsonFile = async (
      source: ExternalSkillImportSource,
      filePath: string
    ): Promise<void> => {
      if (!this.onImportMcpServer) {
        return;
      }
      const raw = await readFileIfUnderLimit(filePath, MAX_MCP_CONFIG_BYTES);
      if (raw === null) {
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        warnings.push(`Skipped malformed JSON in ${path.basename(filePath)} (${source}).`);
        return;
      }
      if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
        return;
      }
      for (const [serverKey, entry] of Object.entries(parsed.mcpServers)) {
        if (!isRecord(entry)) continue;
        const rawUrl =
          typeof entry.url === 'string'
            ? entry.url
            : typeof entry.serverUrl === 'string'
              ? entry.serverUrl
              : undefined;
        const rawCommand = typeof entry.command === 'string' ? entry.command : undefined;
        if (!rawUrl && !rawCommand) {
          continue;
        }
        const transport = rawUrl ? 'http' : 'stdio';
        const rawArgs = Array.isArray(entry.args)
          ? entry.args.filter((a): a is string => typeof a === 'string')
          : undefined;
        const rawHeaders: Record<string, string> = {};
        if (isRecord(entry.headers)) {
          for (const [hk, hv] of Object.entries(entry.headers)) {
            if (typeof hv === 'string') {
              rawHeaders[hk] = hv;
            }
          }
        }
        try {
          const candidate: McpUpsertServerRpcParams = {
            name: serverKey,
            transport,
            // Imported disabled by default so untrusted external binaries never auto-spawn unprompted.
            enabled: false,
            ...(rawCommand !== undefined ? { command: rawCommand } : {}),
            ...(rawArgs !== undefined ? { args: rawArgs } : {}),
            ...(rawUrl !== undefined ? { url: rawUrl } : {}),
            ...(Object.keys(rawHeaders).length > 0 ? { headers: rawHeaders } : {})
          };
          // Validate safety before passing to runtime settings
          sanitizeMcpServerConfigInput(candidate);
          const outcome = await this.onImportMcpServer(candidate);
          if (outcome.imported) {
            importedMcpServers += 1;
            items.push({
              source,
              kind: 'mcp',
              name: serverKey,
              status: 'imported',
              ...(outcome.detail !== undefined ? { detail: outcome.detail } : {})
            });
          } else {
            skippedCount += 1;
            items.push({
              source,
              kind: 'mcp',
              name: serverKey,
              status: 'skipped',
              ...(outcome.detail !== undefined ? { detail: outcome.detail } : {})
            });
          }
        } catch (err) {
          items.push({
            source,
            kind: 'mcp',
            name: serverKey,
            status: 'error',
            detail: err instanceof Error ? err.message : String(err)
          });
        }
      }
    };

    for (const source of requestedSources) {
      if (source === 'antigravity') {
        if (doSkills) {
          await importSkillFolders('antigravity', path.join(this.homeDir, '.gemini', 'config', 'skills'));
          await importSkillFolders('antigravity', path.join(this.homeDir, '.gemini', 'antigravity', 'skills'));
        }
        if (doRules) {
          await importRuleFile('antigravity', 'GEMINI.md', path.join(this.homeDir, '.gemini', 'GEMINI.md'));
          await importRuleFile(
            'antigravity',
            'antigravity/GEMINI.md',
            path.join(this.homeDir, '.gemini', 'antigravity', 'GEMINI.md')
          );
        }
        if (doMcp) {
          await importMcpJsonFile(
            'antigravity',
            path.join(this.homeDir, '.gemini', 'antigravity', 'mcp_config.json')
          );
          await importMcpJsonFile('antigravity', path.join(this.homeDir, '.gemini', 'settings.json'));
        }
      } else if (source === 'claude') {
        if (doSkills) {
          await importSkillFolders('claude', path.join(this.homeDir, '.claude', 'skills'));
          await importFlatMarkdownAsSkills('claude', path.join(this.homeDir, '.claude', 'commands'), ['.md']);
        }
        if (doRules) {
          await importRuleFile('claude', 'CLAUDE.md', path.join(this.homeDir, '.claude', 'CLAUDE.md'));
        }
        if (doMcp) {
          await importMcpJsonFile('claude', path.join(this.homeDir, '.claude.json'));
          await importMcpJsonFile('claude', path.join(this.homeDir, '.claude', 'mcp.json'));
        }
      } else if (source === 'codex') {
        if (doSkills) {
          await importSkillFolders('codex', path.join(this.homeDir, '.codex', 'skills'));
        }
        if (doRules) {
          await importRuleFile('codex', 'AGENTS.md', path.join(this.homeDir, '.codex', 'AGENTS.md'));
          await importRuleFile(
            'codex',
            'instructions.md',
            path.join(this.homeDir, '.codex', 'instructions.md')
          );
        }
        if (doMcp) {
          await importMcpJsonFile('codex', path.join(this.homeDir, '.codex', 'mcp.json'));
        }
      } else if (source === 'cursor') {
        if (doSkills) {
          await importSkillFolders('cursor', path.join(this.homeDir, '.cursor', 'skills'));
          await importFlatMarkdownAsSkills('cursor', path.join(this.homeDir, '.cursor', 'rules'), [
            '.mdc',
            '.md'
          ]);
        }
        if (doMcp) {
          await importMcpJsonFile('cursor', path.join(this.homeDir, '.cursor', 'mcp.json'));
        }
      }
    }

    return {
      ok: true,
      importedSkills,
      importedRules,
      importedMcpServers,
      skippedCount,
      items,
      ...(warnings.length > 0 ? { warnings } : {})
    };
  }

  /**
   * Builds a deterministic, prompt-cache-stable system prompt section containing persistent
   * Global/Project `MEMORY.md` rules and enabled `SKILL.md` skills. Returns `undefined` when empty.
   */
  async buildSystemContextSection(projectId?: string): Promise<string | undefined> {
    const manifest = await this.loadManifest();
    const sections: string[] = [];

    const globalMem = (await this.readMemory('global')).trim();
    const hasValidProject =
      Boolean(projectId) &&
      projectId !== GENERAL_WORKSPACE_PROJECT_ID &&
      Boolean(this.resolveProjectWorkspaceRoot(projectId!));
    const projectMem =
      hasValidProject && projectId ? (await this.readMemory('project', projectId)).trim() : '';

    const combinedMemoryParts: string[] = [];
    if (globalMem.length > 0) {
      combinedMemoryParts.push(`### Global Memory\n${globalMem}`);
    }
    if (projectMem.length > 0) {
      combinedMemoryParts.push(`### Project Memory\n${projectMem}`);
    }
    if (combinedMemoryParts.length > 0) {
      const joinedMem = combinedMemoryParts.join('\n\n');
      const boundedMem =
        joinedMem.length > MAX_MEMORY_PROMPT_CHARS
          ? `${joinedMem.slice(0, MAX_MEMORY_PROMPT_CHARS)}\n...[memory truncated]`
          : joinedMem;
      sections.push(`## Persistent Memory (MEMORY.md)\n${boundedMem}`);
    }

    const enabledDetails: SkillDetail[] = [];
    const globalDetails = await this.scanSkillsInDir({
      dir: this.globalSkillsDir,
      scope: 'global',
      manifest
    });
    for (const d of globalDetails) {
      if (d.enabled) enabledDetails.push(d);
    }
    if (hasValidProject && projectId) {
      const projDetails = await this.scanSkillsInDir({
        dir: this.getScopeSkillsDir('project', projectId),
        scope: 'project',
        projectId,
        manifest
      });
      for (const d of projDetails) {
        if (d.enabled) enabledDetails.push(d);
      }
    }

    if (enabledDetails.length > 0) {
      const skillLines: string[] = [];
      let usedSkillChars = 0;

      for (const skill of enabledDetails) {
        const parsed = parseSkillMarkdown(skill.content);
        const header = `- **${skill.name}** (\`${skill.slug}\`, scope: ${skill.scope}, path: \`${skill.filePath}\`)${skill.description ? `: ${skill.description}` : ''}`;
        const body = parsed.body.trim();
        if (
          body.length > 0 &&
          body.length <= MAX_INLINE_SKILL_BODY_CHARS &&
          usedSkillChars + header.length + body.length < MAX_TOTAL_SKILLS_PROMPT_CHARS
        ) {
          const entryText = `${header}\n  Instructions:\n  ${body.replace(/\n/g, '\n  ')}`;
          skillLines.push(entryText);
          usedSkillChars += entryText.length;
        } else if (usedSkillChars + header.length < MAX_TOTAL_SKILLS_PROMPT_CHARS) {
          skillLines.push(header);
          usedSkillChars += header.length;
        }
      }

      if (skillLines.length > 0) {
        sections.push(`## Enabled Agent Skills\n${skillLines.join('\n')}`);
      }
    }

    return sections.length > 0 ? sections.join('\n\n') : undefined;
  }
}
