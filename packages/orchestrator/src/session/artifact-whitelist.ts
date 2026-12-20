import fs from 'node:fs';
import path from 'node:path';
import { readArtifactById, type ReadArtifactResult } from '@fugue/core';
import type { CanonicalMessage } from '@fugue/protocol';

export interface AllowedArtifactEntry {
  readonly exactName: string;
  readonly resolvedPath: string;
}

export interface SessionArtifactWhitelist {
  readonly allowedExactNames: ReadonlySet<string>;
  readonly allowedResolvedPaths: ReadonlySet<string>;
  readonly exactNameToEntries: ReadonlyMap<string, readonly AllowedArtifactEntry[]>;
  readonly stemToEntries: ReadonlyMap<string, readonly AllowedArtifactEntry[]>;
}

/**
 * P0-1 / P2-5: Collects artifact filenames & exact resolved paths STRICTLY from host-set
 * `block.archivedArtifactPath` metadata on `tool_result` blocks. Separates exact filenames
 * from stem mappings and pins absolute resolved paths to eliminate cross-extension swaps,
 * bare-stem `.txt` shadowing, and cross-directory basename collisions.
 */
export function collectSessionArtifactWhitelist(
  messages: readonly CanonicalMessage[]
): SessionArtifactWhitelist {
  const allowedExactNames = new Set<string>();
  const allowedResolvedPaths = new Set<string>();
  const exactNameToEntries = new Map<string, AllowedArtifactEntry[]>();
  const stemToEntries = new Map<string, AllowedArtifactEntry[]>();

  for (const msg of messages) {
    for (const block of msg.blocks) {
      if (block.type !== 'tool_result' || !block.archivedArtifactPath) continue;
      const resolvedPath = path.resolve(block.archivedArtifactPath);
      const exactName = path.basename(resolvedPath).trim();
      if (!exactName) continue;
      allowedExactNames.add(exactName);
      allowedResolvedPaths.add(resolvedPath);
      const entry: AllowedArtifactEntry = { exactName, resolvedPath };

      const byExact = exactNameToEntries.get(exactName) ?? [];
      if (!byExact.some((e) => e.resolvedPath === resolvedPath)) {
        byExact.push(entry);
        exactNameToEntries.set(exactName, byExact);
      }

      const stem = exactName.replace(/\.(txt|log)$/i, '');
      if (stem) {
        const byStem = stemToEntries.get(stem) ?? [];
        if (!byStem.some((e) => e.resolvedPath === resolvedPath)) {
          byStem.push(entry);
          stemToEntries.set(stem, byStem);
        }
      }
    }
  }
  return { allowedExactNames, allowedResolvedPaths, exactNameToEntries, stemToEntries };
}

export function resolveAllowedArtifactEntries(
  whitelist: SessionArtifactWhitelist,
  rawArtifactId: string
): readonly AllowedArtifactEntry[] {
  const cleanId = rawArtifactId.trim();
  if (!cleanId) return [];
  if (/\.(txt|log)$/i.test(cleanId)) {
    return whitelist.exactNameToEntries.get(cleanId) ?? [];
  }
  const byStem = whitelist.stemToEntries.get(cleanId);
  if (byStem && byStem.length > 0) return byStem;
  return whitelist.exactNameToEntries.get(cleanId) ?? [];
}

function isWithinAnyDirectory(resolvedFile: string, resolvedDirs: readonly string[]): boolean {
  for (const dir of resolvedDirs) {
    const rel = path.relative(dir, resolvedFile);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true;
  }
  return false;
}

/**
 * Reads an artifact strictly from the exact resolved directory & filename pinned in the session
 * whitelist, verifying containment inside `artifactDirs` and exact post-read path equality.
 */
export function readWhitelistedArtifact(
  entries: readonly AllowedArtifactEntry[],
  artifactDirs: readonly string[]
): ReadArtifactResult | undefined {
  const resolvedDirs = artifactDirs.map((d) => path.resolve(d));
  const realDirs: string[] = [];
  for (const dir of resolvedDirs) {
    try {
      if (!fs.lstatSync(dir).isSymbolicLink()) {
        realDirs.push(fs.realpathSync(dir));
      }
    } catch {
      /* Directory may not exist yet. */
    }
  }
  for (const entry of entries) {
    if (!isWithinAnyDirectory(entry.resolvedPath, resolvedDirs)) continue;
    let realEntry: string;
    try {
      const lstat = fs.lstatSync(entry.resolvedPath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
      realEntry = fs.realpathSync(entry.resolvedPath);
    } catch {
      continue;
    }
    if (!isWithinAnyDirectory(realEntry, realDirs)) continue;
    const candidate = readArtifactById(
      [path.dirname(entry.resolvedPath)],
      entry.exactName,
      Number.POSITIVE_INFINITY
    );
    if (
      candidate &&
      path.resolve(candidate.artifactPath) === entry.resolvedPath &&
      fs.realpathSync(candidate.artifactPath) === realEntry
    ) {
      return candidate;
    }
  }
  return undefined;
}
