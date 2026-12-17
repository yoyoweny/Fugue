import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { revertHunkInText } from '@fugue/client-core';
import type {
  WorkspaceRevertDiffHunkInput,
  WorkspaceRevertDiffHunkRpcResult
} from '@fugue/protocol';
import {
  WorktreeScopeError,
  assertWithinWorkspaceSandbox
} from '../worktree-manager.js';

const MAX_UNDO_CACHE_ENTRIES = 128;
const UNDO_CACHE_TTL_MS = 10 * 60 * 1000;

interface HunkUndoCacheEntry {
  readonly resolvedPath: string;
  readonly undoText: string;
  readonly createdAt: number;
}

const undoCache = new Map<string, HunkUndoCacheEntry>();

function pruneUndoCache(now: number): void {
  for (const [token, entry] of undoCache.entries()) {
    if (now - entry.createdAt > UNDO_CACHE_TTL_MS) {
      undoCache.delete(token);
    }
  }
  while (undoCache.size >= MAX_UNDO_CACHE_ENTRIES) {
    const oldestKey = undoCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    undoCache.delete(oldestKey);
  }
}

async function writeFileAtomically(filePath: string, content: string): Promise<void> {
  let existingMode: number | undefined;
  try {
    const st = await fs.stat(filePath);
    if (st.isDirectory()) {
      throw new Error(`Target path is a directory, not a file: "${filePath}"`);
    }
    existingMode = st.mode;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const tmpPath = `${filePath}.fugue-hunk-${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  try {
    await fs.writeFile(tmpPath, content, {
      encoding: 'utf8',
      ...(existingMode !== undefined ? { mode: existingMode } : {})
    });
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function validateHunkTargetFilePath(
  workspaceRoot: string,
  filePath: string
): Promise<string> {
  const trimmed = filePath.trim();
  if (trimmed.length === 0) {
    throw new WorktreeScopeError('filePath must not be empty.');
  }

  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const resolvedPath = await assertWithinWorkspaceSandbox(canonicalRoot, trimmed);

  const relPosix = path.relative(canonicalRoot, resolvedPath).split(path.sep).join('/');
  if (
    relPosix.length === 0 ||
    relPosix === '.' ||
    relPosix === '.git' ||
    relPosix.startsWith('.git/')
  ) {
    throw new WorktreeScopeError(
      `Sandbox violation: hunk operations on protected path "${trimmed}" are forbidden.`
    );
  }

  return resolvedPath;
}

/**
 * Deterministically reverts a single unified-diff hunk in a sandboxed workspace file, or
 * restores a pre-revert snapshot via short-lived `undoToken` or stateless `restoreText`.
 */
export async function revertWorkspaceDiffHunk(
  workspaceRoot: string,
  params: {
    filePath: string;
    hunk?: WorkspaceRevertDiffHunkInput;
    undoToken?: string;
    restoreText?: string;
  }
): Promise<WorkspaceRevertDiffHunkRpcResult> {
  const filePath = params.filePath.trim();
  const resolvedPath = await validateHunkTargetFilePath(workspaceRoot, filePath);
  const now = Date.now();
  pruneUndoCache(now);

  const trimmedUndoToken = params.undoToken?.trim();
  const hasUndoToken = trimmedUndoToken !== undefined && trimmedUndoToken.length > 0;
  const hasRestoreText = params.restoreText !== undefined;

  // Undo mode: restore from bounded in-memory token cache or caller-supplied stateless snapshot
  if (hasUndoToken || hasRestoreText) {
    let targetText: string;
    if (hasUndoToken) {
      const entry = undoCache.get(trimmedUndoToken);
      if (
        !entry ||
        now - entry.createdAt > UNDO_CACHE_TTL_MS ||
        entry.resolvedPath !== resolvedPath
      ) {
        return {
          ok: false,
          filePath,
          error: 'Undo token expired or does not match target file.'
        };
      }
      targetText = entry.undoText;
    } else {
      targetText = params.restoreText!;
    }

    let previousCurrentText = '';
    try {
      previousCurrentText = await fs.readFile(resolvedPath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }

    await writeFileAtomically(resolvedPath, targetText);
    if (hasUndoToken) {
      undoCache.delete(trimmedUndoToken);
    }

    return {
      ok: true,
      filePath,
      undoText: previousCurrentText
    };
  }

  // Revert mode: deterministically revert a single hunk without touching unrelated hunks
  if (!params.hunk) {
    return {
      ok: false,
      filePath,
      error: 'Either hunk, undoToken, or restoreText must be provided.'
    };
  }

  const currentText = await fs.readFile(resolvedPath, 'utf8');
  const op = revertHunkInText(currentText, params.hunk);
  if (!op.ok) {
    return {
      ok: false,
      filePath,
      error: op.error ?? 'Unable to locate hunk lines in current file content.'
    };
  }

  await writeFileAtomically(resolvedPath, op.text);
  const undoToken = randomUUID();
  pruneUndoCache(Date.now());
  undoCache.set(undoToken, {
    resolvedPath,
    undoText: op.undoText,
    createdAt: Date.now()
  });

  return {
    ok: true,
    filePath,
    undoToken,
    undoText: op.undoText,
    ...(op.appliedStartLine !== undefined ? { appliedStartLine: op.appliedStartLine } : {})
  };
}
