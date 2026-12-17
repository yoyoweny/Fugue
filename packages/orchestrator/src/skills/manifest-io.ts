import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  ExternalSkillImportSource,
  SkillDetail,
  SkillScope,
  SkillSummary
} from '@fugue/protocol';
import {
  isRecord,
  makeSkillId,
  parseSkillMarkdown,
  sanitizeSkillSlug
} from './markdown-parser.js';
import { MAX_SKILL_FILE_BYTES, type PersistedSkillsManifest } from './types.js';

export async function readManifestFile(manifestPath: string): Promise<PersistedSkillsManifest> {
  try {
    const raw = await fs.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedSkillsManifest>;
    return {
      version: 1,
      disabledIds: Array.isArray(parsed.disabledIds)
        ? parsed.disabledIds.filter((x): x is string => typeof x === 'string')
        : [],
      sourcesById: isRecord(parsed.sourcesById)
        ? (parsed.sourcesById as Record<string, 'native' | ExternalSkillImportSource>)
        : {}
    };
  } catch {
    return {
      version: 1,
      disabledIds: [],
      sourcesById: {}
    };
  }
}

export async function writeManifestFile(
  dataDir: string,
  manifestPath: string,
  manifest: PersistedSkillsManifest
): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  const tmpPath = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await fs.rename(tmpPath, manifestPath);
}

export function toSkillSummary(detail: SkillDetail): SkillSummary {
  const { content: _content, ...summary } = detail;
  return summary;
}

export async function scanSkillsInDir(params: {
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
