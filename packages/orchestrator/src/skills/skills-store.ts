import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import type {
  ExternalSkillImportSource,
  McpUpsertServerRpcParams,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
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
} from '../orchestrator.js';
import { importExternalSkillsAndRules } from './external-importer.js';
import {
  readManifestFile,
  scanSkillsInDir,
  toSkillSummary,
  writeManifestFile
} from './manifest-io.js';
import {
  buildSkillMarkdownDocument,
  makeSkillId,
  parseSkillId,
  parseSkillMarkdown,
  sanitizeSkillSlug
} from './markdown-parser.js';
import { updatePersistentMemory } from './memory-ops.js';
import { buildSkillsSystemContextSection } from './prompt-builder.js';
import type { PersistedSkillsManifest, SkillsManagerOptions } from './types.js';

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
    this.manifestCache = await readManifestFile(this.manifestPath);
    return this.manifestCache;
  }

  private async saveManifest(manifest: PersistedSkillsManifest): Promise<void> {
    this.manifestCache = manifest;
    await writeManifestFile(this.dataDir, this.manifestPath, manifest);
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

  async listSkills(params: SkillsListRpcParams = {}): Promise<SkillsListRpcResult> {
    const manifest = await this.loadManifest();
    const skills: SkillSummary[] = [];

    if (!params.scope || params.scope === 'global') {
      const globalDetails = await scanSkillsInDir({
        dir: this.globalSkillsDir,
        scope: 'global',
        manifest
      });
      for (const item of globalDetails) {
        skills.push(toSkillSummary(item));
      }
    }

    const trimmedProjectId = params.projectId?.trim();
    const hasValidProject =
      Boolean(trimmedProjectId) &&
      trimmedProjectId !== GENERAL_WORKSPACE_PROJECT_ID &&
      Boolean(this.resolveProjectWorkspaceRoot(trimmedProjectId!));

    if ((!params.scope || params.scope === 'project') && hasValidProject && trimmedProjectId) {
      const projDir = this.getScopeSkillsDir('project', trimmedProjectId);
      const projectDetails = await scanSkillsInDir({
        dir: projDir,
        scope: 'project',
        projectId: trimmedProjectId,
        manifest
      });
      for (const item of projectDetails) {
        skills.push(toSkillSummary(item));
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
        ...toSkillSummary(existing.skill),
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
    return updatePersistentMemory(
      {
        requireProjectRoot: (projectId) => this.requireProjectRoot(projectId),
        getMemoryFilePath: (scope, projectId) => this.getMemoryFilePath(scope, projectId),
        readMemory: (scope, projectId) => this.readMemory(scope, projectId)
      },
      params
    );
  }

  async importExternal(
    params: SkillsImportExternalRpcParams = {}
  ): Promise<SkillsImportExternalRpcResult> {
    return importExternalSkillsAndRules(
      {
        homeDir: this.homeDir,
        ...(this.onImportMcpServer ? { onImportMcpServer: this.onImportMcpServer } : {}),
        requireProjectRoot: (projectId) => this.requireProjectRoot(projectId),
        listSkills: (listParams) => this.listSkills(listParams),
        upsertSkill: (upsertParams) => this.upsertSkill(upsertParams),
        readMemory: (scope, projectId) => this.readMemory(scope, projectId),
        updateMemory: (memParams) => this.updateMemory(memParams)
      },
      params
    );
  }

  async buildSystemContextSection(projectId?: string): Promise<string | undefined> {
    const manifest = await this.loadManifest();
    return buildSkillsSystemContextSection(
      {
        globalSkillsDir: this.globalSkillsDir,
        resolveProjectWorkspaceRoot: this.resolveProjectWorkspaceRoot,
        getScopeSkillsDir: (scope, id) => this.getScopeSkillsDir(scope, id),
        readMemory: (scope, id) => this.readMemory(scope, id)
      },
      manifest,
      projectId
    );
  }
}
