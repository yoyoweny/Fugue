import type { DiffHunkItem, DiffPatchPart } from '@fugue/protocol';
import { detectSyntaxLanguage } from '../syntax/language-detect.js';
import type { ParsedDiffHunk, ParsedDiffLine, ParsedFileDiff } from './types.js';

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;
const DIFF_GIT_RE = /^diff --git\s+a\/(.+?)\s+b\/(.+)$/;

function stripDiffPrefixPath(raw: string): string {
  const trimmed = raw.trim().replace(/^"(.*)"$/, '$1');
  if (trimmed === '/dev/null') return '/dev/null';
  const tabIndex = trimmed.indexOf('\t');
  const clean = tabIndex >= 0 ? trimmed.slice(0, tabIndex).trim() : trimmed;
  if (clean.startsWith('a/') || clean.startsWith('b/')) {
    return clean.slice(2);
  }
  return clean;
}

function finalizeFileDiff(file: ParsedFileDiff, fileIndex: number): ParsedFileDiff {
  const resolvedPath =
    file.newPath && file.newPath !== '/dev/null'
      ? file.newPath
      : file.oldPath && file.oldPath !== '/dev/null'
        ? file.oldPath
        : file.filePath || `file-${fileIndex + 1}`;

  let additions = 0;
  let deletions = 0;
  const hunks = file.hunks.map((hunk, idx) => {
    additions += hunk.additions;
    deletions += hunk.deletions;
    return {
      ...hunk,
      index: idx,
      id: `hunk:${resolvedPath}:${idx}:${hunk.oldStart}:${hunk.newStart}`
    };
  });

  return {
    ...file,
    id: `diff:${fileIndex}:${resolvedPath}`,
    filePath: resolvedPath,
    oldPath: file.oldPath || resolvedPath,
    newPath: file.newPath || resolvedPath,
    language: detectSyntaxLanguage(resolvedPath),
    additions,
    deletions,
    hunks
  };
}

function createEmptyFileDiff(fallbackPath: string): ParsedFileDiff {
  return {
    id: '',
    filePath: fallbackPath,
    oldPath: fallbackPath,
    newPath: fallbackPath,
    isNewFile: false,
    isDeletedFile: false,
    isRenamed: false,
    isBinary: false,
    language: detectSyntaxLanguage(fallbackPath),
    additions: 0,
    deletions: 0,
    hunks: []
  };
}

/**
 * Parses single-file or multi-file unified diffs (`git diff` or headerless `@@ ... @@` hunks)
 * into structured, syntax-language-tagged file/hunk records.
 */
export function parseUnifiedDiff(rawDiff: string, fallbackFilePath = ''): ParsedFileDiff[] {
  if (!rawDiff || rawDiff.trim().length === 0) {
    return [];
  }

  const normalized = rawDiff.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const files: ParsedFileDiff[] = [];
  let currentFile: ParsedFileDiff | null = null;
  let currentHunk: ParsedDiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const flushFile = (): void => {
    if (currentFile) {
      files.push(finalizeFileDiff(currentFile, files.length));
      currentFile = null;
      currentHunk = null;
    }
  };

  const ensureFile = (): ParsedFileDiff => {
    if (!currentFile) {
      currentFile = createEmptyFileDiff(fallbackFilePath);
    }
    return currentFile;
  };

  for (const line of rawLines) {
    const gitMatch = DIFF_GIT_RE.exec(line);
    if (gitMatch) {
      flushFile();
      const oldPath = stripDiffPrefixPath(gitMatch[1] ?? '');
      const newPath = stripDiffPrefixPath(gitMatch[2] ?? '');
      currentFile = createEmptyFileDiff(newPath || oldPath || fallbackFilePath);
      currentFile.oldPath = oldPath;
      currentFile.newPath = newPath;
      currentHunk = null;
      continue;
    }

    if (line.startsWith('--- ')) {
      if (currentFile && currentFile.hunks.length > 0) {
        flushFile();
      }
      const file = ensureFile();
      const parsedOld = stripDiffPrefixPath(line.slice(4));
      file.oldPath = parsedOld;
      if (parsedOld === '/dev/null') {
        file.isNewFile = true;
      } else if (!file.filePath) {
        file.filePath = parsedOld;
      }
      currentHunk = null;
      continue;
    }

    if (line.startsWith('+++ ')) {
      const file = ensureFile();
      const parsedNew = stripDiffPrefixPath(line.slice(4));
      file.newPath = parsedNew;
      if (parsedNew === '/dev/null') {
        file.isDeletedFile = true;
      } else {
        file.filePath = parsedNew;
      }
      currentHunk = null;
      continue;
    }

    if (!currentHunk && currentFile) {
      if (line.startsWith('new file mode ')) {
        currentFile.isNewFile = true;
        continue;
      }
      if (line.startsWith('deleted file mode ')) {
        currentFile.isDeletedFile = true;
        continue;
      }
      if (line.startsWith('rename from ')) {
        currentFile.isRenamed = true;
        currentFile.oldPath = stripDiffPrefixPath(line.slice('rename from '.length));
        continue;
      }
      if (line.startsWith('rename to ')) {
        currentFile.isRenamed = true;
        currentFile.newPath = stripDiffPrefixPath(line.slice('rename to '.length));
        currentFile.filePath = currentFile.newPath;
        continue;
      }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        currentFile.isBinary = true;
        continue;
      }
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      const file = ensureFile();
      const oldStart = Number.parseInt(hunkMatch[1] ?? '0', 10);
      const oldCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3] ?? '0', 10);
      const newCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;

      currentHunk = {
        id: '',
        index: file.hunks.length,
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
        rawLines: [],
        additions: 0,
        deletions: 0,
        decision: 'pending'
      };
      file.hunks.push(currentHunk);
      oldLine = oldStart;
      newLine = newStart;
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith('+')) {
      const parsed: ParsedDiffLine = {
        kind: 'addition',
        text: line.slice(1),
        raw: line,
        newLineNumber: newLine
      };
      currentHunk.lines.push(parsed);
      currentHunk.rawLines.push(line);
      currentHunk.additions += 1;
      newLine += 1;
    } else if (line.startsWith('-')) {
      const parsed: ParsedDiffLine = {
        kind: 'deletion',
        text: line.slice(1),
        raw: line,
        oldLineNumber: oldLine
      };
      currentHunk.lines.push(parsed);
      currentHunk.rawLines.push(line);
      currentHunk.deletions += 1;
      oldLine += 1;
    } else if (line.startsWith('\\ No newline at end of file')) {
      currentHunk.lines.push({
        kind: 'no_newline',
        text: line,
        raw: line
      });
      currentHunk.rawLines.push(line);
    } else if (line.startsWith(' ') || line === '') {
      const text = line.startsWith(' ') ? line.slice(1) : '';
      currentHunk.lines.push({
        kind: 'context',
        text,
        raw: line.startsWith(' ') ? line : ' ',
        oldLineNumber: oldLine,
        newLineNumber: newLine
      });
      currentHunk.rawLines.push(line.startsWith(' ') ? line : ' ');
      oldLine += 1;
      newLine += 1;
    }
  }

  flushFile();
  return files;
}

export function toDiffHunkItem(hunk: ParsedDiffHunk): DiffHunkItem {
  return {
    id: hunk.id,
    header: hunk.header,
    oldStart: hunk.oldStart,
    oldCount: hunk.oldCount,
    newStart: hunk.newStart,
    newCount: hunk.newCount,
    lines: [...hunk.rawLines],
    decision: hunk.decision
  };
}

export function toDiffPatchPart(fileDiff: ParsedFileDiff, partId?: string): DiffPatchPart {
  return {
    id: partId ?? fileDiff.id,
    kind: 'diff_patch',
    filePath: fileDiff.filePath,
    language: fileDiff.language,
    additions: fileDiff.additions,
    deletions: fileDiff.deletions,
    hunks: fileDiff.hunks.map(toDiffHunkItem)
  };
}

export function parseUnifiedDiffToParts(
  rawDiff: string,
  fallbackFilePath = '',
  idPrefix?: string
): DiffPatchPart[] {
  return parseUnifiedDiff(rawDiff, fallbackFilePath).map((file, idx) =>
    toDiffPatchPart(file, idPrefix ? `${idPrefix}:${idx}:${file.filePath}` : undefined)
  );
}
