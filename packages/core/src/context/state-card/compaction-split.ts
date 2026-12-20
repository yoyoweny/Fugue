import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  computeTriggerThreshold,
  type CanonicalMessage,
  type ModelProfile
} from '@fugue/protocol';
import {
  DEFAULT_TIER2_TAIL_BUDGET_RATIO,
  type CompactionSplitResult,
  type ReadFileHeaderFn,
  type RehydratedFileHeader,
  type SafeSplitOptions
} from './types.js';

/**
 * Exact sweet-spot Tier-2 compaction trigger predicate:
 * triggers iff `estimatedInputTokens >= effectiveContextLimit - outputReserve`.
 */
export function shouldTriggerTier2Compaction(
  estimatedInputTokens: number,
  model: Pick<ModelProfile, 'maxContextWindow' | 'effectiveContextLimit' | 'maxOutputTokens'>
): boolean {
  return estimatedInputTokens >= computeTriggerThreshold(model);
}

interface AtomicMessageGroup {
  startIndex: number;
  messages: CanonicalMessage[];
}

function hasToolCallBlock(message: CanonicalMessage): boolean {
  return message.blocks.some((block) => block.type === 'tool_call');
}

/**
 * Partitions messages into atomic groups that NEVER separate an
 * `assistant(tool_call)` message from its matching `tool(tool_result)` response(s).
 */
function buildAtomicGroups(messages: readonly CanonicalMessage[]): AtomicMessageGroup[] {
  const groups: AtomicMessageGroup[] = [];
  let i = 0;

  while (i < messages.length) {
    const current = messages[i];
    if (current === undefined) {
      i += 1;
      continue;
    }

    if (current.role === 'assistant' && hasToolCallBlock(current)) {
      const grouped: CanonicalMessage[] = [current];
      let j = i + 1;
      while (j < messages.length) {
        const nextMsg = messages[j];
        if (nextMsg !== undefined && nextMsg.role === 'tool') {
          grouped.push(nextMsg);
          j += 1;
        } else {
          break;
        }
      }
      groups.push({ startIndex: i, messages: grouped });
      i = j;
      continue;
    }

    if (current.role === 'tool' && groups.length > 0) {
      const prevGroup = groups[groups.length - 1];
      if (prevGroup !== undefined) {
        prevGroup.messages.push(current);
        i += 1;
        continue;
      }
    }

    groups.push({ startIndex: i, messages: [current] });
    i += 1;
  }

  return groups;
}

/**
 * Finds a safe Tier-2 compaction split point that retains ~25% of
 * `effectiveContextLimit` as a verbatim recent tail while strictly preserving
 * every paired `assistant(tool_call)` + `tool(tool_result)` boundary.
 */
export function findSafeCompactionSplit(
  messages: readonly CanonicalMessage[],
  options: SafeSplitOptions
): CompactionSplitResult {
  if (messages.length === 0) {
    return { deltaMessages: [], retainedMessages: [], splitIndex: 0 };
  }

  const groups = buildAtomicGroups(messages);
  if (groups.length === 0) {
    return { deltaMessages: [], retainedMessages: [...messages], splitIndex: 0 };
  }

  if (groups.length === 1) {
    if (options.forceCompact) {
      return {
        deltaMessages: [...messages],
        retainedMessages: [],
        splitIndex: messages.length
      };
    }
    return {
      deltaMessages: [],
      retainedMessages: [...messages],
      splitIndex: 0
    };
  }

  const ratio = options.tailBudgetRatio ?? DEFAULT_TIER2_TAIL_BUDGET_RATIO;
  const tailBudget =
    options.tailTokenBudget ??
    Math.max(1, Math.floor(options.model.effectiveContextLimit * ratio));
  const minRetainedGroups = Math.max(
    0,
    Math.min(options.minRetainedGroups ?? 1, groups.length - 1)
  );

  let retainedGroupStart = groups.length;
  let retainedTokens = 0;

  for (let g = groups.length - 1; g >= 1; g -= 1) {
    const group = groups[g];
    if (group === undefined) {
      continue;
    }

    const groupTokens = options.tokenEstimator.estimateMessages(group.messages);
    const retainedCountSoFar = groups.length - retainedGroupStart;

    if (retainedCountSoFar < minRetainedGroups) {
      retainedGroupStart = g;
      retainedTokens += groupTokens;
      continue;
    }

    if (retainedTokens + groupTokens <= tailBudget) {
      retainedGroupStart = g;
      retainedTokens += groupTokens;
    } else {
      break;
    }
  }

  if (options.forceCompact && retainedGroupStart <= 1 && groups.length > minRetainedGroups) {
    retainedGroupStart = Math.max(1, groups.length - Math.max(1, minRetainedGroups));
  }

  if (retainedGroupStart <= 0) {
    return {
      deltaMessages: [],
      retainedMessages: [...messages],
      splitIndex: 0
    };
  }

  const splitGroup = groups[retainedGroupStart];
  const splitIndex = splitGroup !== undefined ? splitGroup.startIndex : messages.length;

  return {
    deltaMessages: messages.slice(0, splitIndex),
    retainedMessages: messages.slice(splitIndex),
    splitIndex
  };
}

/**
 * Default sandbox-safe workspace file header reader for post-compaction re-hydration.
 * Returns up to `maxLines` / `maxChars` of the file head, or `undefined` if outside workspace or missing.
 */
export function createWorkspaceFileHeaderReader(
  maxLines = 20,
  maxChars = 1_200
): ReadFileHeaderFn {
  return async (filePath: string, workspaceRoot: string): Promise<string | undefined> => {
    const resolvedRoot = path.resolve(workspaceRoot);
    const resolvedFile = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(resolvedRoot, filePath);

    const relative = path.relative(resolvedRoot, resolvedFile);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return undefined;
    }

    try {
      const fileStat = await lstat(resolvedFile);
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        return undefined;
      }
      const [realRoot, realFile] = await Promise.all([
        realpath(resolvedRoot),
        realpath(resolvedFile)
      ]);
      const realRelative = path.relative(realRoot, realFile);
      if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
        return undefined;
      }
      const content = await readFile(realFile, 'utf8');
      const lines = content.split(/\r?\n/).slice(0, maxLines);
      const numbered = lines.map((line, idx) => `${idx + 1}: ${line}`).join('\n');
      return numbered.length > maxChars ? `${numbered.slice(0, maxChars - 3)}...` : numbered;
    } catch {
      return undefined;
    }
  };
}

export function formatRehydratedFilesSection(
  rehydratedFiles: readonly RehydratedFileHeader[]
): string | undefined {
  if (rehydratedFiles.length === 0) {
    return undefined;
  }

  const blocks = rehydratedFiles.map(
    (item) => `### Active File Re-Hydration: \`${item.path}\`\n\`\`\`\n${item.headerPreview}\n\`\`\``
  );
  return `## Workspace Re-Hydration (Recently Modified Files)\n${blocks.join('\n\n')}`;
}

export function isFileReferencedInMessages(
  filePath: string,
  messages: readonly CanonicalMessage[]
): boolean {
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (normalized.length === 0) {
    return false;
  }

  for (const msg of messages) {
    for (const block of msg.blocks) {
      if (block.type === 'text' && block.text.includes(normalized)) {
        return true;
      }
      if (block.type === 'tool_call') {
        const pathArg = block.args['path'];
        if (typeof pathArg === 'string' && pathArg.replace(/\\/g, '/').trim() === normalized) {
          return true;
        }
      }
      if (block.type === 'tool_result' && block.content.includes(normalized)) {
        return true;
      }
    }
  }

  return false;
}
