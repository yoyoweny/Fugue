import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { splitFileLines } from '../utils.js';
import type { SearchOutcome } from './ripgrep-runner.js';

const MAX_FALLBACK_FILE_BYTES = 4 * 1024 * 1024;
const IGNORED_DIRECTORY_NAMES = new Set(['.git', 'node_modules', 'target', 'dist']);

function toPosixRelative(workspaceRoot: string, fullPath: string): string {
  const rel = path.relative(workspaceRoot, fullPath);
  return rel.split(path.sep).join('/');
}

function buildLineMatcher(query: string): (line: string) => boolean {
  try {
    const regex = new RegExp(query);
    return (line: string) => regex.test(line);
  } catch {
    return (line: string) => line.includes(query);
  }
}

async function scanFileWithNode(params: {
  filePath: string;
  workspaceRoot: string;
  matcher: (line: string) => boolean;
  maxResults: number;
  matches: string[];
}): Promise<boolean> {
  let stat: Stats;
  try {
    stat = await fs.stat(params.filePath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.size > MAX_FALLBACK_FILE_BYTES) {
    return false;
  }

  let buffer: Buffer;
  try {
    buffer = await fs.readFile(params.filePath);
  } catch {
    return false;
  }

  // Skip binary files containing NUL bytes.
  if (buffer.includes(0)) {
    return false;
  }

  const lines = splitFileLines(buffer.toString('utf8'));
  const relPath = toPosixRelative(params.workspaceRoot, params.filePath);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    if (params.matcher(line)) {
      if (params.matches.length >= params.maxResults) {
        return true; // truncated
      }
      params.matches.push(`${relPath}:${i + 1}:${line}`);
    }
  }

  return false;
}

export async function runNodeFallbackSearch(params: {
  workspaceRoot: string;
  searchRoot: string;
  query: string;
  maxResults: number;
  signal?: AbortSignal;
}): Promise<{ aborted: boolean; outcome: SearchOutcome }> {
  const matcher = buildLineMatcher(params.query);
  const matches: string[] = [];
  let truncated = false;

  const rootStat = await fs.stat(params.searchRoot);
  if (rootStat.isFile()) {
    truncated = await scanFileWithNode({
      filePath: params.searchRoot,
      workspaceRoot: params.workspaceRoot,
      matcher,
      maxResults: params.maxResults,
      matches
    });
    return { aborted: false, outcome: { matches, truncated } };
  }

  const stack: string[] = [params.searchRoot];
  while (stack.length > 0 && !truncated) {
    if (params.signal?.aborted) {
      return { aborted: true, outcome: { matches, truncated } };
    }

    const currentDir = stack.pop();
    if (currentDir === undefined) {
      break;
    }

    const entries = await fs
      .readdir(currentDir, { withFileTypes: true })
      .catch(() => undefined);
    if (entries === undefined) {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    const childDirs: string[] = [];
    for (const entry of entries) {
      if (params.signal?.aborted) {
        return { aborted: true, outcome: { matches, truncated } };
      }

      // Never follow symlinks during recursive directory scans.
      if (entry.isSymbolicLink()) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
          continue;
        }
        childDirs.push(fullPath);
      } else if (entry.isFile()) {
        const hitLimit = await scanFileWithNode({
          filePath: fullPath,
          workspaceRoot: params.workspaceRoot,
          matcher,
          maxResults: params.maxResults,
          matches
        });
        if (hitLimit) {
          truncated = true;
          break;
        }
      }
    }

    // Push in reverse sorted order so LIFO stack traverses lexicographically.
    for (let i = childDirs.length - 1; i >= 0; i--) {
      const dir = childDirs[i];
      if (dir !== undefined) {
        stack.push(dir);
      }
    }
  }

  return { aborted: false, outcome: { matches, truncated } };
}
