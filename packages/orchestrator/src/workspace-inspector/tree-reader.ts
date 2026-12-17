import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  WorkspaceListTreeRpcResult,
  WorkspaceReadFileRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import { assertPathInSandbox, DEFAULT_IGNORED_DIRECTORY_NAMES } from '@fugue/tools';
import { clampInteger, toPosixRelative } from './process-runner.js';
import {
  BINARY_SNIFF_BYTES,
  DEFAULT_MAX_TREE_ENTRIES,
  DEFAULT_READ_MAX_BYTES,
  DEFAULT_TREE_DEPTH,
  MAX_READ_MAX_BYTES,
  MAX_TREE_DEPTH,
  MAX_TREE_ENTRIES,
  MIN_READ_MAX_BYTES,
  type ListWorkspaceTreeOptions,
  type ReadWorkspaceFileOptions
} from './types.js';

function sortDirents(entries: readonly Dirent[]): Dirent[] {
  return [...entries].sort((a, b) => {
    const aDir = a.isDirectory() ? 0 : 1;
    const bDir = b.isDirectory() ? 0 : 1;
    if (aDir !== bDir) {
      return aDir - bDir;
    }
    const lowerCmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    return lowerCmp !== 0 ? lowerCmp : a.name.localeCompare(b.name);
  });
}

function hasBinaryNulByte(buf: Buffer): boolean {
  const limit = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Lists files and directories strictly within `workspaceRoot`.
 * Skips noisy build/VCS directories, sorts directories before files alphabetically,
 * and rejects path traversal or symlink escapes outside `workspaceRoot`.
 */
export async function listWorkspaceTree(
  workspaceRoot: string,
  options?: ListWorkspaceTreeOptions
): Promise<WorkspaceListTreeRpcResult> {
  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const rawSubPath = options?.subPath?.trim();
  const targetSubPath = rawSubPath && rawSubPath.length > 0 ? rawSubPath : '.';
  const targetDir = await assertPathInSandbox(canonicalRoot, targetSubPath, 'read');

  const targetStat = await fs.stat(targetDir);
  if (!targetStat.isDirectory()) {
    throw new Error(`Path "${targetSubPath}" is not a directory.`);
  }

  const maxDepth = clampInteger(options?.depth, DEFAULT_TREE_DEPTH, 1, MAX_TREE_DEPTH);
  const maxEntries = clampInteger(
    options?.maxEntries,
    DEFAULT_MAX_TREE_ENTRIES,
    1,
    MAX_TREE_ENTRIES
  );

  const counter = { count: 0 };
  const visitedDirs = new Set<string>([targetDir]);

  const walk = async (dirPath: string, currentDepth: number): Promise<WorkspaceTreeEntry[]> => {
    if (counter.count >= maxEntries) {
      return [];
    }

    let rawEntries: Dirent[];
    try {
      rawEntries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch {
      return [];
    }

    const sorted = sortDirents(rawEntries);
    const results: WorkspaceTreeEntry[] = [];

    for (const dirent of sorted) {
      if (counter.count >= maxEntries) {
        break;
      }

      const name = dirent.name;
      if (dirent.isDirectory() && DEFAULT_IGNORED_DIRECTORY_NAMES.has(name)) {
        continue;
      }

      const fullPath = path.join(dirPath, name);
      let isDirectory = dirent.isDirectory();
      let isFile = dirent.isFile();
      let canonicalEntry = fullPath;

      if (dirent.isSymbolicLink()) {
        try {
          canonicalEntry = await assertPathInSandbox(canonicalRoot, fullPath, 'read');
          const linkStat = await fs.stat(canonicalEntry);
          isDirectory = linkStat.isDirectory();
          isFile = linkStat.isFile();
          if (isDirectory && DEFAULT_IGNORED_DIRECTORY_NAMES.has(name)) {
            continue;
          }
        } catch {
          // Skip broken or out-of-sandbox symlinks cleanly.
          continue;
        }
      }

      if (!isDirectory && !isFile) {
        continue;
      }

      const relPath = toPosixRelative(canonicalRoot, fullPath);
      counter.count += 1;

      if (isDirectory) {
        const entry: WorkspaceTreeEntry = {
          name,
          path: relPath,
          type: 'directory'
        };

        if (currentDepth < maxDepth && !visitedDirs.has(canonicalEntry)) {
          visitedDirs.add(canonicalEntry);
          entry.children = await walk(canonicalEntry, currentDepth + 1);
        }

        results.push(entry);
      } else {
        let size: number | undefined;
        try {
          const stat = await fs.stat(canonicalEntry);
          size = stat.size;
        } catch {
          size = undefined;
        }
        results.push({
          name,
          path: relPath,
          type: 'file',
          ...(size !== undefined ? { size } : {})
        });
      }
    }

    return results;
  };

  const entries = await walk(targetDir, 1);
  return {
    rootPath: canonicalRoot,
    entries
  };
}

/**
 * Reads a file strictly contained inside `workspaceRoot`.
 * Rejects path traversal and symlink escapes, detects NUL binary files cleanly,
 * and caps reads at `maxBytes` (default 256 KiB).
 */
export async function readWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
  options?: ReadWorkspaceFileOptions
): Promise<WorkspaceReadFileRpcResult> {
  const trimmedPath = relPath.trim();
  if (trimmedPath.length === 0) {
    throw new Error('File path must not be empty.');
  }

  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const resolvedPath = await assertPathInSandbox(canonicalRoot, trimmedPath, 'read');
  const stat = await fs.stat(resolvedPath);
  if (stat.isDirectory()) {
    throw new Error(`Path "${trimmedPath}" is a directory, not a file.`);
  }

  const maxBytes = clampInteger(
    options?.maxBytes,
    DEFAULT_READ_MAX_BYTES,
    MIN_READ_MAX_BYTES,
    MAX_READ_MAX_BYTES
  );
  const posixPath = toPosixRelative(canonicalRoot, resolvedPath);

  const handle = await fs.open(resolvedPath, 'r');
  let buffer: Buffer;
  let bytesRead = 0;
  try {
    buffer = Buffer.alloc(Math.min(stat.size, maxBytes + 1));
    if (buffer.length > 0) {
      const readOutcome = await handle.read(buffer, 0, buffer.length, 0);
      bytesRead = readOutcome.bytesRead;
    }
  } finally {
    await handle.close();
  }

  const truncated = bytesRead > maxBytes || stat.size > maxBytes;
  const slice = buffer.subarray(0, Math.min(bytesRead, maxBytes));

  if (hasBinaryNulByte(slice)) {
    return {
      path: posixPath,
      content: '',
      lineCount: 0,
      truncated,
      binary: true
    };
  }

  const content = slice.toString('utf8');
  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;

  return {
    path: posixPath,
    content,
    lineCount,
    truncated,
    binary: false
  };
}
