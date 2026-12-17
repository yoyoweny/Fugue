import * as fs from 'node:fs/promises';
import type { SkillScope } from '@fugue/protocol';
import type { ParsedSkillMarkdown } from './types.js';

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

export function buildSkillMarkdownDocument(params: {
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

export function makeSkillId(scope: SkillScope, slug: string, projectId?: string): string {
  return scope === 'global' ? `global:${slug}` : `project:${projectId ?? ''}:${slug}`;
}

export function parseSkillId(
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

export async function readFileIfUnderLimit(filePath: string, maxBytes: number): Promise<string | null> {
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

export function normalizeRuleLine(rawRule: string): string {
  const collapsed = rawRule
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ');
  const stripped = collapsed.replace(/^[-*•]\s+/, '').trim();
  return stripped.slice(0, 500);
}

export function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}
