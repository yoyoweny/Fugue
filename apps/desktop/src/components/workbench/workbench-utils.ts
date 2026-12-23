import type { ParsedDiffHunk } from '@fugue/client-core';
import type {
  WorkspaceGitDiffRpcResult,
  WorkspaceGitFileStatus,
  WorkspaceRevertDiffHunkInput,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type { WorkbenchPaneTab } from '../../state/demo-data';
import type {
  DiffInlineReviewComment,
  DynamicWorkbenchTabKind,
  PrimaryWorkbenchTabKind
} from './types';

export const DEFAULT_PANEL_WIDTH = 520;
export const MIN_PANEL_WIDTH = 360;
export const MAX_PANEL_WIDTH = 860;
export const MIN_CANVAS_WIDTH = 420;
export const SIDEBAR_WIDTH = 256;

export const PRIMARY_WORKBENCH_TAB_KINDS: readonly PrimaryWorkbenchTabKind[] = [
  'diff',
  'files',
  'terminal',
  'browser'
];

export const PROJECT_ONLY_PRIMARY_KINDS: ReadonlySet<PrimaryWorkbenchTabKind> = new Set([
  'diff',
  'files',
  'terminal'
]);

const FILE_EXTENSIONS_NOT_TLDS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'md',
  'mdx',
  'markdown',
  'json',
  'yaml',
  'yml',
  'toml',
  'rs',
  'py',
  'go',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'cs',
  'rb',
  'php',
  'sh',
  'zsh',
  'bash',
  'css',
  'scss',
  'less',
  'html',
  'xml',
  'svg',
  'sql',
  'txt',
  'env',
  'lock',
  'log',
  'vue',
  'svelte'
]);

export function pathBasename(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function splitRelativePath(relPath: string): { dir: string; base: string } {
  const normalized = relPath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) {
    return { dir: '', base: normalized };
  }
  return {
    dir: normalized.slice(0, idx),
    base: normalized.slice(idx + 1)
  };
}

export function isMarkdownFile(filePath: string | undefined): boolean {
  if (!filePath) {
    return false;
  }
  const lower = filePath.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.markdown');
}

export function fileIconColorClass(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.startsWith('.')) {
    return 'text-[var(--tone-rose)]';
  }
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : '';
  switch (ext) {
    case 'md':
    case 'mdx':
    case 'markdown':
      return 'text-[var(--tone-emerald)]';
    case 'ts':
    case 'tsx':
    case 'go':
      return 'text-[var(--syn-fn)]';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
    case 'json':
    case 'yaml':
    case 'yml':
    case 'toml':
      return 'text-[var(--tone-amber)]';
    case 'rs':
    case 'swift':
    case 'rb':
      return 'text-[var(--syn-number)]';
    case 'py':
    case 'sh':
    case 'zsh':
    case 'bash':
      return 'text-[var(--syn-type)]';
    case 'css':
    case 'scss':
    case 'less':
    case 'vue':
    case 'svelte':
      return 'text-[var(--syn-keyword)]';
    default:
      return 'text-[var(--ink-muted)]';
  }
}

export function looksLikeUrlQuery(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return false;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return true;
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/.*)?$/i.test(trimmed)) {
    return true;
  }
  if (/^\d{2,5}(\/.*)?$/.test(trimmed)) {
    return true;
  }
  if (/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:[:/].*)?$/.test(trimmed)) {
    const hostPart = trimmed.split(/[/:]/)[0] ?? '';
    const lastSeg = hostPart.split('.').pop()?.toLowerCase() ?? '';
    if (FILE_EXTENSIONS_NOT_TLDS.has(lastSeg)) {
      return false;
    }
    return lastSeg.length >= 2;
  }
  return false;
}

export function statusLetterMeta(status: WorkspaceGitFileStatus): {
  letter: string;
  colorClass: string;
} {
  switch (status) {
    case 'modified':
      return { letter: 'M', colorClass: 'text-[var(--tone-amber)]' };
    case 'added':
      return { letter: 'A', colorClass: 'text-[var(--tone-emerald)]' };
    case 'deleted':
      return { letter: 'D', colorClass: 'text-[var(--tone-rose)]' };
    case 'renamed':
      return { letter: 'R', colorClass: 'text-[var(--accent-ink)]' };
    case 'untracked':
    default:
      return { letter: 'U', colorClass: 'text-[var(--tone-emerald)]' };
  }
}

export function filterTreeEntries(
  entries: readonly WorkspaceTreeEntry[],
  queryLower: string
): WorkspaceTreeEntry[] {
  if (!queryLower) {
    return [...entries];
  }
  const out: WorkspaceTreeEntry[] = [];
  for (const entry of entries) {
    const nameMatches =
      entry.name.toLowerCase().includes(queryLower) ||
      entry.path.toLowerCase().includes(queryLower);
    if (entry.type === 'directory') {
      const filteredChildren = entry.children
        ? filterTreeEntries(entry.children, queryLower)
        : [];
      if (nameMatches || filteredChildren.length > 0) {
        out.push({
          ...entry,
          children: nameMatches && filteredChildren.length === 0 ? entry.children : filteredChildren
        });
      }
    } else if (nameMatches) {
      out.push(entry);
    }
  }
  return out;
}

export function flattenWorkspaceFiles(
  entries: readonly WorkspaceTreeEntry[],
  out: Array<{ name: string; path: string }> = []
): Array<{ name: string; path: string }> {
  for (const entry of entries) {
    if (entry.type === 'directory') {
      if (entry.children) {
        flattenWorkspaceFiles(entry.children, out);
      }
    } else {
      out.push({ name: entry.name, path: entry.path });
    }
  }
  return out;
}

export function makePtySessionId(agentId: string): string {
  return `pty-${agentId.slice(0, 12)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function computeDiffTotals(gitDiff?: WorkspaceGitDiffRpcResult): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const f of gitDiff?.files ?? []) {
    additions += f.additions;
    deletions += f.deletions;
  }
  return { additions, deletions };
}

/**
 * Converts a `@fugue/client-core` `ParsedDiffHunk` into the exact protocol RPC payload
 * for `workspace.revertDiffHunk`.
 */
export function buildDiffHunkRevertInput(hunk: ParsedDiffHunk): WorkspaceRevertDiffHunkInput {
  return {
    header: hunk.header,
    oldStart: hunk.oldStart,
    oldCount: hunk.oldCount,
    newStart: hunk.newStart,
    newCount: hunk.newCount,
    lines: [...hunk.rawLines]
  };
}

/**
 * Groups multi-file / multi-line inline Diff review comments into a structured `[filePath:line]`
 * prompt ready to send directly to the main Agent thread.
 */
export function formatDiffInlineCommentsPrompt(
  comments: readonly DiffInlineReviewComment[],
  locale: EffectiveLocale
): string {
  if (comments.length === 0) {
    return '';
  }
  const zh = locale === 'zh-CN';
  const header = zh
    ? `请根据以下 ${comments.length} 条代码变更批注进行修复：`
    : `Please address the following ${comments.length} inline diff review comment${comments.length === 1 ? '' : 's'}:`;

  const byFile = new Map<string, DiffInlineReviewComment[]>();
  for (const item of comments) {
    const existing = byFile.get(item.filePath);
    if (existing) {
      existing.push(item);
    } else {
      byFile.set(item.filePath, [item]);
    }
  }

  const lines: string[] = [];
  let seq = 0;
  for (const [filePath, items] of byFile.entries()) {
    for (const item of items) {
      seq += 1;
      const loc = item.lineNumber !== null ? `[${filePath}:${item.lineNumber}]` : `[${filePath}]`;
      const snippet = item.lineText.trim()
        ? `\n   \`${item.lineText.trim().slice(0, 140)}\``
        : '';
      lines.push(`${seq}. ${loc} ${item.comment}${snippet}`);
    }
  }

  return `${header}\n\n${lines.join('\n')}`;
}

export interface DynamicTabsVisibilityOptions {
  labsSwarmEnabled?: boolean;
  hasSwarmSession: boolean;
  developerDiagnosticsEnabled?: boolean;
}

/**
 * Resolves which dynamic conditional tabs (`artifact`, `swarm`, `inspector`, `subchat`)
 * should appear in the header strip. Never emits empty placeholder tabs.
 */
export function resolveVisibleDynamicTabKinds(
  tabs: readonly WorkbenchPaneTab[],
  options: DynamicTabsVisibilityOptions
): DynamicWorkbenchTabKind[] {
  const result: DynamicWorkbenchTabKind[] = [];
  const hasArtifact = tabs.some((t) => t.kind === 'artifact');
  const hasSwarmTab = tabs.some((t) => t.kind === 'swarm');
  const hasInspectorTab = tabs.some((t) => t.kind === 'inspector');
  const hasSubchatTab = tabs.some((t) => t.kind === 'subchat');

  if (hasArtifact) {
    result.push('artifact');
  }

  const showSwarm =
    Boolean(options.labsSwarmEnabled) ||
    options.hasSwarmSession ||
    (options.labsSwarmEnabled === undefined && hasSwarmTab);
  if (showSwarm) {
    result.push('swarm');
  }

  const showInspector =
    options.developerDiagnosticsEnabled === true ||
    (options.developerDiagnosticsEnabled === undefined && hasInspectorTab);
  if (showInspector) {
    result.push('inspector');
  }

  if (hasSubchatTab) {
    result.push('subchat');
  }

  return result;
}
