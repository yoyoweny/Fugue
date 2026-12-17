import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  SkillScope
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import { normalizeRuleLine } from './markdown-parser.js';

export interface MemoryOpsHost {
  requireProjectRoot: (projectId: string | undefined) => { projectId: string; root: string };
  getMemoryFilePath: (scope: SkillScope, projectId?: string) => string;
  readMemory: (scope: SkillScope, projectId?: string) => Promise<string>;
}

export async function updatePersistentMemory(
  host: MemoryOpsHost,
  params: MemoryUpdateRpcParams
): Promise<MemoryUpdateRpcResult> {
  const scope = params.scope;
  if (scope !== 'global' && scope !== 'project') {
    throw new OrchestratorValidationError(`Invalid memory scope "${String(scope)}".`);
  }
  const projectId =
    scope === 'project' ? host.requireProjectRoot(params.projectId).projectId : undefined;
  const filePath = host.getMemoryFilePath(scope, projectId);
  await fs.mkdir(path.dirname(filePath), { recursive: true });

  let nextContent: string;
  if (params.appendRule !== undefined) {
    const cleanRule = normalizeRuleLine(params.appendRule);
    if (!cleanRule) {
      throw new OrchestratorValidationError('appendRule must not be empty.');
    }
    const current = await host.readMemory(scope, projectId);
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
