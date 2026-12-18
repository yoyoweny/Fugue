import {
  detectSyntaxLanguage,
  parseUnifiedDiff,
  type DiffHunkDecision,
  type DiffHunkStateSnapshot,
  type DiffLineKind,
  type MobileDiffEntry,
  type ParsedFileDiff
} from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';

export interface DiffLineAnnotationTarget {
  diffId: string;
  filePath: string;
  hunkId: string;
  hunkHeader: string;
  lineKind: DiffLineKind;
  oldLineNumber?: number;
  newLineNumber?: number;
  lineText: string;
}

export interface DiffHunkDecisionPayload {
  diffId: string;
  filePath: string;
  hunkId: string;
  decision: DiffHunkDecision;
  snapshot: DiffHunkStateSnapshot;
}

export interface DiffLocalizedLabels {
  keepHunk: string;
  keptHunk: string;
  revertHunk: string;
  revertedHunk: string;
  undo: string;
  hunkRevertedToast: (hunkIndexOneBased: number) => string;
  showMeta: string;
  hideMeta: string;
  prevHunk: string;
  nextHunk: string;
  hunkPosition: (current: number, total: number) => string;
}

export function resolveDiffLabels(t: MobileStrings): DiffLocalizedLabels {
  const isZh = t.close === '关闭';
  return {
    keepHunk: isZh ? '保留' : 'Keep',
    keptHunk: isZh ? '已保留' : 'Kept',
    revertHunk: isZh ? '回滚' : 'Revert',
    revertedHunk: isZh ? '已回滚' : 'Reverted',
    undo: isZh ? '撤销' : 'Undo',
    hunkRevertedToast: (idx) => (isZh ? `已回滚第 ${idx} 块改动` : `Reverted hunk #${idx}`),
    showMeta: isZh ? '头信息' : 'Header',
    hideMeta: isZh ? '收起头信息' : 'Hide header',
    prevHunk: isZh ? '上一块' : 'Previous hunk',
    nextHunk: isZh ? '下一块' : 'Next hunk',
    hunkPosition: (cur, total) => `${cur}/${total}`
  };
}

export function extractBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

const META_PREFIXES = [
  'diff --git',
  'index ',
  'new file mode ',
  'deleted file mode ',
  'similarity index ',
  'rename from ',
  'rename to ',
  '--- ',
  '+++ '
];

/**
 * Extracts raw `diff --git / index / --- / +++` header lines (collapsed by default on 360dp screens)
 * and parses structured hunks via `@fugue/client-core` `parseUnifiedDiff`.
 */
export function parseDiffEntryWithMeta(diff: MobileDiffEntry): {
  fileDiff: ParsedFileDiff;
  metaLines: string[];
} {
  const raw = (diff.diffPreview ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = raw.split('\n');
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const metaLines: string[] = [];
  const bodyLines: string[] = [];
  let seenHunkHeader = false;

  for (const line of rawLines) {
    if (line.startsWith('@@ ')) {
      seenHunkHeader = true;
    }
    if (!seenHunkHeader && META_PREFIXES.some((prefix) => line.startsWith(prefix))) {
      metaLines.push(line);
      continue;
    }
    bodyLines.push(line);
  }

  const resolvedMeta =
    metaLines.length > 0
      ? metaLines
      : [
          `diff --git a/${diff.filePath} b/${diff.filePath}`,
          `--- a/${diff.filePath}`,
          `+++ b/${diff.filePath}`
        ];

  const directParsed = parseUnifiedDiff(raw, diff.filePath);
  if (directParsed.length > 0 && (directParsed[0]?.hunks.length ?? 0) > 0) {
    const first = directParsed[0]!;
    return {
      fileDiff: {
        ...first,
        filePath: first.filePath || diff.filePath,
        language: detectSyntaxLanguage(first.filePath || diff.filePath)
      },
      metaLines: resolvedMeta
    };
  }

  if (bodyLines.length > 0 && raw.trim().length > 0) {
    let oldCount = 0;
    let newCount = 0;
    const normalizedBody = bodyLines.map((line) => {
      if (line.startsWith('+')) {
        newCount += 1;
        return line;
      }
      if (line.startsWith('-')) {
        oldCount += 1;
        return line;
      }
      if (line.startsWith('\\ No newline')) {
        return line;
      }
      oldCount += 1;
      newCount += 1;
      return line.startsWith(' ') ? line : ` ${line}`;
    });
    const synthesized = `--- a/${diff.filePath}\n+++ b/${diff.filePath}\n@@ -1,${oldCount} +1,${newCount} @@\n${normalizedBody.join('\n')}`;
    const fallbackParsed = parseUnifiedDiff(synthesized, diff.filePath);
    if (fallbackParsed[0]) {
      return {
        fileDiff: fallbackParsed[0],
        metaLines: resolvedMeta
      };
    }
  }

  return {
    fileDiff: {
      id: `diff:0:${diff.filePath}`,
      filePath: diff.filePath,
      oldPath: diff.filePath,
      newPath: diff.filePath,
      isNewFile: false,
      isDeletedFile: false,
      isRenamed: false,
      isBinary: false,
      language: detectSyntaxLanguage(diff.filePath),
      additions: diff.additions,
      deletions: diff.deletions,
      hunks: []
    },
    metaLines: resolvedMeta
  };
}

/**
 * Reconstructs a valid post-diff buffer from `ParsedFileDiff` when host file text is omitted,
 * enabling `DiffHunkStateMachine.revertHunk()` and `undoLast()` to operate deterministically.
 */
export function buildSyntheticPostDiffText(fileDiff: ParsedFileDiff): string {
  const lines: string[] = [];
  const sortedHunks = [...fileDiff.hunks].sort((a, b) => a.newStart - b.newStart);

  for (const hunk of sortedHunks) {
    const targetIdx = Math.max(0, hunk.newStart - 1);
    while (lines.length < targetIdx) {
      lines.push(`__ctx_${lines.length + 1}__`);
    }
    for (const line of hunk.lines) {
      if (line.kind === 'context' || line.kind === 'addition') {
        lines.push(line.text);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}
