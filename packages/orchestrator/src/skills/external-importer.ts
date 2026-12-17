import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  ExternalSkillImportSource,
  ImportedExternalItem,
  McpUpsertServerRpcParams,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  SkillScope,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcParams,
  SkillsListRpcResult,
  SkillsUpsertRpcParams,
  SkillsUpsertRpcResult
} from '@fugue/protocol';
import {
  parseSkillMarkdown,
  readFileIfUnderLimit,
  sanitizeSkillSlug
} from './markdown-parser.js';
import { importExternalMcpJsonFile } from './mcp-importer.js';
import {
  ALL_EXTERNAL_SOURCES,
  MAX_SKILL_FILE_BYTES
} from './types.js';

export interface ExternalImportHost {
  readonly homeDir: string;
  readonly onImportMcpServer?: (
    server: McpUpsertServerRpcParams
  ) => Promise<{ imported: boolean; detail?: string }>;
  requireProjectRoot: (projectId: string | undefined) => { projectId: string; root: string };
  listSkills: (params?: SkillsListRpcParams) => Promise<SkillsListRpcResult>;
  upsertSkill: (
    params: SkillsUpsertRpcParams & { source?: 'native' | ExternalSkillImportSource }
  ) => Promise<SkillsUpsertRpcResult>;
  readMemory: (scope: SkillScope, projectId?: string) => Promise<string>;
  updateMemory: (params: MemoryUpdateRpcParams) => Promise<MemoryUpdateRpcResult>;
}

/**
 * User-triggered 1-click import from local developer agent setups (`antigravity`, `claude`,
 * `codex`, `cursor`). NEVER executed on cold daemon startup.
 */
export async function importExternalSkillsAndRules(
  host: ExternalImportHost,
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
      ? host.requireProjectRoot(params.projectId).projectId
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

  const existingList = await host.listSkills({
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
      await host.upsertSkill({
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
    const currentMem = await host.readMemory(targetScope, projectId);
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
    await host.updateMemory({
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
    const outcome = await importExternalMcpJsonFile({
      source,
      filePath,
      ...(host.onImportMcpServer ? { onImportMcpServer: host.onImportMcpServer } : {}),
      items,
      warnings
    });
    importedMcpServers += outcome.importedMcpServers;
    skippedCount += outcome.skippedCount;
  };

  for (const source of requestedSources) {
    if (source === 'antigravity') {
      if (doSkills) {
        await importSkillFolders('antigravity', path.join(host.homeDir, '.gemini', 'config', 'skills'));
        await importSkillFolders('antigravity', path.join(host.homeDir, '.gemini', 'antigravity', 'skills'));
      }
      if (doRules) {
        await importRuleFile('antigravity', 'GEMINI.md', path.join(host.homeDir, '.gemini', 'GEMINI.md'));
        await importRuleFile(
          'antigravity',
          'antigravity/GEMINI.md',
          path.join(host.homeDir, '.gemini', 'antigravity', 'GEMINI.md')
        );
      }
      if (doMcp) {
        await importMcpJsonFile(
          'antigravity',
          path.join(host.homeDir, '.gemini', 'antigravity', 'mcp_config.json')
        );
        await importMcpJsonFile('antigravity', path.join(host.homeDir, '.gemini', 'settings.json'));
      }
    } else if (source === 'claude') {
      if (doSkills) {
        await importSkillFolders('claude', path.join(host.homeDir, '.claude', 'skills'));
        await importFlatMarkdownAsSkills('claude', path.join(host.homeDir, '.claude', 'commands'), ['.md']);
      }
      if (doRules) {
        await importRuleFile('claude', 'CLAUDE.md', path.join(host.homeDir, '.claude', 'CLAUDE.md'));
      }
      if (doMcp) {
        await importMcpJsonFile('claude', path.join(host.homeDir, '.claude.json'));
        await importMcpJsonFile('claude', path.join(host.homeDir, '.claude', 'mcp.json'));
      }
    } else if (source === 'codex') {
      if (doSkills) {
        await importSkillFolders('codex', path.join(host.homeDir, '.codex', 'skills'));
      }
      if (doRules) {
        await importRuleFile('codex', 'AGENTS.md', path.join(host.homeDir, '.codex', 'AGENTS.md'));
        await importRuleFile(
          'codex',
          'instructions.md',
          path.join(host.homeDir, '.codex', 'instructions.md')
        );
      }
      if (doMcp) {
        await importMcpJsonFile('codex', path.join(host.homeDir, '.codex', 'mcp.json'));
      }
    } else if (source === 'cursor') {
      if (doSkills) {
        await importSkillFolders('cursor', path.join(host.homeDir, '.cursor', 'skills'));
        await importFlatMarkdownAsSkills('cursor', path.join(host.homeDir, '.cursor', 'rules'), [
          '.mdc',
          '.md'
        ]);
      }
      if (doMcp) {
        await importMcpJsonFile('cursor', path.join(host.homeDir, '.cursor', 'mcp.json'));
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
