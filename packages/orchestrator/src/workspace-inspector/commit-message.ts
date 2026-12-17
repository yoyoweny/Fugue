import * as path from 'node:path';
import type {
  WorkspaceGitFileChange,
  WorkspaceGitGenerateCommitMessageRpcResult
} from '@fugue/protocol';
import { inspectWorkspaceGitDiff } from './git-diff.js';

export function buildHeuristicCommitMessage(files: readonly WorkspaceGitFileChange[]): string {
  if (files.length === 0) {
    return 'chore: update workspace files';
  }

  const paths = files.map((f) => f.path);
  let type = 'chore';
  if (paths.every((p) => /\.(?:md|mdx)$/i.test(p) || p.startsWith('docs/'))) {
    type = 'docs';
  } else if (paths.every((p) => /\.(?:test|spec)\.[jt]sx?$/i.test(p))) {
    type = 'test';
  } else if (files.some((f) => f.status === 'added' || f.status === 'untracked')) {
    type = 'feat';
  } else {
    type = 'feat';
    const combinedDiff = files.map((f) => f.diff).join('\n');
    if (/\b(?:fix|bug|error|repair|heal|guard)\b/i.test(combinedDiff)) {
      type = 'fix';
    }
  }

  // Infer concise scope from top directory or package name
  const scopes = new Set<string>();
  for (const p of paths) {
    const parts = p.split('/');
    if ((parts[0] === 'packages' || parts[0] === 'apps') && parts[1]) {
      scopes.add(parts[1]);
    } else if (parts.length > 1 && parts[0] && !parts[0].startsWith('.')) {
      scopes.add(parts[0]);
    }
  }
  const scopeList = [...scopes];
  const scopePart =
    scopeList.length === 1 ? `(${scopeList[0]})` : scopeList.length === 2 ? `(${scopeList.join(',')})` : '';

  const baseNames = paths.map((p) => path.posix.basename(p));
  const uniqueNames = [...new Set(baseNames)];
  const summaryNames =
    uniqueNames.length <= 3
      ? uniqueNames.join(', ')
      : `${uniqueNames.slice(0, 2).join(', ')} and ${uniqueNames.length - 2} more files`;

  const actionVerb =
    files.every((f) => f.status === 'deleted')
      ? 'remove'
      : files.every((f) => f.status === 'added' || f.status === 'untracked')
        ? 'add'
        : 'update';

  return `${type}${scopePart}: ${actionVerb} ${summaryNames}`;
}

export async function generateWorkspaceGitCommitMessage(
  workspaceRoot: string,
  options?: {
    paths?: readonly string[];
    modelId?: string;
    llmGenerator?: (
      diffPrompt: string,
      modelId?: string
    ) => Promise<{ message: string; modelId: string } | null>;
  }
): Promise<WorkspaceGitGenerateCommitMessageRpcResult> {
  const diffResult = await inspectWorkspaceGitDiff(workspaceRoot);
  const filterSet =
    options?.paths && options.paths.length > 0
      ? new Set(options.paths.map((p) => p.trim()).filter((p) => p.length > 0))
      : undefined;
  const targetFiles = filterSet
    ? diffResult.files.filter((f) => filterSet.has(f.path))
    : diffResult.files;

  const heuristic = buildHeuristicCommitMessage(targetFiles);
  if (targetFiles.length === 0 || !options?.llmGenerator) {
    return {
      message: heuristic,
      source: 'heuristic'
    };
  }

  const diffSnippets: string[] = [];
  let remainingChars = 10_000;
  for (const file of targetFiles.slice(0, 25)) {
    const header = `File: ${file.path} (${file.status}, +${file.additions}/-${file.deletions})`;
    const snippet =
      file.diff.length > 1_200 ? `${file.diff.slice(0, 1_200)}\n...[truncated]` : file.diff;
    const entry = `${header}\n${snippet}`;
    if (entry.length <= remainingChars) {
      diffSnippets.push(entry);
      remainingChars -= entry.length;
    } else {
      diffSnippets.push(header);
    }
  }

  const prompt = [
    'Generate a concise, single-line Conventional Commits message (e.g. "feat(scope): short imperative summary", max 72 chars, no surrounding quotes or markdown fences) for these Git changes:',
    '',
    diffSnippets.join('\n\n')
  ].join('\n');

  try {
    const llmRes = await options.llmGenerator(prompt, options.modelId);
    const cleaned = llmRes?.message
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/```$/i, '')
      .split(/\r?\n/)[0]
      ?.replace(/^['"`]+|['"`]+$/g, '')
      .trim();
    if (cleaned && cleaned.length >= 4 && llmRes) {
      return {
        message: cleaned.slice(0, 120),
        modelId: llmRes.modelId,
        source: 'llm'
      };
    }
  } catch {
    // Fall back deterministically to heuristic message when offline or unauthenticated.
  }

  return {
    message: heuristic,
    source: 'heuristic'
  };
}
