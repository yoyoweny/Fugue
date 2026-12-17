import type { SkillDetail, SkillScope } from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID } from '../orchestrator.js';
import { scanSkillsInDir } from './manifest-io.js';
import { parseSkillMarkdown } from './markdown-parser.js';
import {
  MAX_INLINE_SKILL_BODY_CHARS,
  MAX_MEMORY_PROMPT_CHARS,
  MAX_TOTAL_SKILLS_PROMPT_CHARS,
  type PersistedSkillsManifest
} from './types.js';

export interface SkillsPromptHost {
  readonly globalSkillsDir: string;
  resolveProjectWorkspaceRoot: (projectId: string) => string | undefined;
  getScopeSkillsDir: (scope: SkillScope, projectId?: string) => string;
  readMemory: (scope: SkillScope, projectId?: string) => Promise<string>;
}

/**
 * Builds a deterministic, prompt-cache-stable system prompt section containing persistent
 * Global/Project `MEMORY.md` rules and enabled `SKILL.md` skills. Returns `undefined` when empty.
 */
export async function buildSkillsSystemContextSection(
  host: SkillsPromptHost,
  manifest: PersistedSkillsManifest,
  projectId?: string
): Promise<string | undefined> {
  const globalMemory = (await host.readMemory('global')).trim();
  const hasValidProject =
    Boolean(projectId) &&
    projectId !== GENERAL_WORKSPACE_PROJECT_ID &&
    Boolean(host.resolveProjectWorkspaceRoot(projectId!));
  const projectMemory =
    hasValidProject && projectId ? (await host.readMemory('project', projectId)).trim() : '';

  const enabledDetails: SkillDetail[] = [];
  const globalDetails = await scanSkillsInDir({
    dir: host.globalSkillsDir,
    scope: 'global',
    manifest
  });
  for (const d of globalDetails) {
    if (d.enabled) enabledDetails.push(d);
  }
  if (hasValidProject && projectId) {
    const projDetails = await scanSkillsInDir({
      dir: host.getScopeSkillsDir('project', projectId),
      scope: 'project',
      projectId,
      manifest
    });
    for (const d of projDetails) {
      if (d.enabled) enabledDetails.push(d);
    }
  }

  const sections: string[] = [];

  const combinedMemoryParts: string[] = [];
  if (globalMemory.length > 0) {
    combinedMemoryParts.push(`### Global Memory\n${globalMemory}`);
  }
  if (projectMemory.length > 0) {
    combinedMemoryParts.push(`### Project Memory\n${projectMemory}`);
  }
  if (combinedMemoryParts.length > 0) {
    const joinedMem = combinedMemoryParts.join('\n\n');
    const boundedMem =
      joinedMem.length > MAX_MEMORY_PROMPT_CHARS
        ? `${joinedMem.slice(0, MAX_MEMORY_PROMPT_CHARS)}\n...[memory truncated]`
        : joinedMem;
    sections.push(`## Persistent Memory (MEMORY.md)\n${boundedMem}`);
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
