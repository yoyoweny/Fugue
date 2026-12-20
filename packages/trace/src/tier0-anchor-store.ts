import type { Stats } from 'node:fs';
import { lstat, readFile, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  AnchoredStateCard,
  SessionGoalAnchor,
  Tier0AnchorStore
} from '@fugue/protocol';
import {
  assertSafePathSegment,
  atomicWriteJson,
  atomicWriteText,
  isEnoentError,
  isErrnoWithCode,
  isInsideRoot,
  resolveCanonicalPath
} from './tier0-anchor-helpers.js';
import { validateGoalAnchor, validateStateCard } from './tier0-anchor-serialization.js';

export interface FileTier0AnchorStoreOptions {
  baseDir: string;
}

const GOAL_ANCHOR_FILENAME = 'session-goal-anchor.json';
const STATE_CARD_FILENAME = 'state-card.json';
const COLLAB_GROUP_SNAPSHOT_FILENAME = 'collab-group-snapshot.md';
const PROJECT_RULES_FILENAME = 'AGENTS.md';

/**
 * File-backed Tier-0 Anchor & Tier-2 State Card Store persisting:
 * - `<baseDir>/<projectId>/anchors/<sessionId>/session-goal-anchor.json`
 * - `<baseDir>/<projectId>/anchors/<sessionId>/state-card.json`
 * - `<baseDir>/<projectId>/anchors/agents/<agentId>/collab-group-snapshot.md`
 * and loading root or hierarchical workspace `AGENTS.md` project rules.
 */
export class FileTier0AnchorStore implements Tier0AnchorStore {
  private readonly baseDir: string;

  constructor(baseDirOrOptions: string | FileTier0AnchorStoreOptions) {
    const baseDir =
      typeof baseDirOrOptions === 'string' ? baseDirOrOptions : baseDirOrOptions.baseDir;
    if (!baseDir || baseDir.trim().length === 0) {
      throw new Error('FileTier0AnchorStore requires a non-empty baseDir');
    }
    this.baseDir = path.resolve(baseDir);
  }

  getGoalAnchorPath(projectId: string, sessionId: string): string {
    const safeProjectId = assertSafePathSegment(projectId, 'projectId');
    const safeSessionId = assertSafePathSegment(sessionId, 'sessionId');
    return path.join(this.baseDir, safeProjectId, 'anchors', safeSessionId, GOAL_ANCHOR_FILENAME);
  }

  getStateCardPath(projectId: string, sessionId: string): string {
    const safeProjectId = assertSafePathSegment(projectId, 'projectId');
    const safeSessionId = assertSafePathSegment(sessionId, 'sessionId');
    return path.join(this.baseDir, safeProjectId, 'anchors', safeSessionId, STATE_CARD_FILENAME);
  }

  getCollabGroupSnapshotPath(projectId: string, agentId: string): string {
    const safeProjectId = assertSafePathSegment(projectId, 'projectId');
    const safeAgentId = assertSafePathSegment(agentId, 'agentId');
    return path.join(
      this.baseDir,
      safeProjectId,
      'anchors',
      'agents',
      safeAgentId,
      COLLAB_GROUP_SNAPSHOT_FILENAME
    );
  }

  async loadGoalAnchor(
    projectId: string,
    sessionId: string
  ): Promise<SessionGoalAnchor | undefined> {
    const targetPath = this.getGoalAnchorPath(projectId, sessionId);
    let rawText: string;
    try {
      rawText = await readFile(targetPath, 'utf8');
    } catch (err) {
      if (isEnoentError(err)) {
        return undefined;
      }
      throw err;
    }

    const parsed: unknown = JSON.parse(rawText);
    return validateGoalAnchor(parsed);
  }

  async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
    const targetPath = this.getGoalAnchorPath(projectId, anchor.sessionId);
    const payload = validateGoalAnchor(anchor);
    await atomicWriteJson(targetPath, payload);
  }

  async loadStateCard(
    projectId: string,
    sessionId: string
  ): Promise<AnchoredStateCard | undefined> {
    const targetPath = this.getStateCardPath(projectId, sessionId);
    let rawText: string;
    try {
      rawText = await readFile(targetPath, 'utf8');
    } catch (err) {
      if (isEnoentError(err)) {
        return undefined;
      }
      throw err;
    }

    const parsed: unknown = JSON.parse(rawText);
    return validateStateCard(parsed);
  }

  async saveStateCard(
    projectId: string,
    sessionId: string,
    card: AnchoredStateCard
  ): Promise<void> {
    const targetPath = this.getStateCardPath(projectId, sessionId);
    const payload = validateStateCard(card);
    await atomicWriteJson(targetPath, payload);
  }

  async deleteStateCard(projectId: string, sessionId: string): Promise<void> {
    const targetPath = this.getStateCardPath(projectId, sessionId);
    await rm(targetPath, { force: true });
  }

  /**
   * Loads the on-demand Tier-0 `collab-group-snapshot.md` anchor for an agent
   * participating in a `CollabGroup`. Returns `undefined` for standalone peers.
   */
  async loadCollabGroupSnapshot(
    projectId: string,
    agentId: string
  ): Promise<string | undefined> {
    const targetPath = this.getCollabGroupSnapshotPath(projectId, agentId);
    try {
      return await readFile(targetPath, 'utf8');
    } catch (err) {
      if (isEnoentError(err)) {
        return undefined;
      }
      throw err;
    }
  }

  async saveCollabGroupSnapshot(
    projectId: string,
    agentId: string,
    markdown: string
  ): Promise<void> {
    if (typeof markdown !== 'string') {
      throw new TypeError('collab-group-snapshot markdown must be a string');
    }
    const targetPath = this.getCollabGroupSnapshotPath(projectId, agentId);
    await atomicWriteText(targetPath, markdown);
  }

  async clearCollabGroupSnapshot(projectId: string, agentId: string): Promise<void> {
    const targetPath = this.getCollabGroupSnapshotPath(projectId, agentId);
    await rm(targetPath, { force: true });
  }

  async loadProjectRules(workspaceRoot: string): Promise<string | undefined> {
    if (!workspaceRoot || workspaceRoot.trim().length === 0 || workspaceRoot.includes('\0')) {
      return undefined;
    }
    let canonicalRoot: string;
    try {
      canonicalRoot = await realpath(path.resolve(workspaceRoot));
    } catch (err) {
      if (isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        return undefined;
      }
      throw err;
    }
    const rulesPath = path.join(canonicalRoot, PROJECT_RULES_FILENAME);
    try {
      await lstat(rulesPath);
    } catch (err) {
      if (isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        return undefined;
      }
      throw err;
    }
    const canonicalRulesPath = await resolveCanonicalPath(rulesPath);
    if (!isInsideRoot(canonicalRoot, canonicalRulesPath)) {
      throw new Error(
        `Sandbox violation: "${rulesPath}" symlink resolves outside workspaceRoot "${canonicalRoot}".`
      );
    }
    let realRulesFile: string;
    try {
      realRulesFile = await realpath(rulesPath);
    } catch (err) {
      if (isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        return undefined;
      }
      throw err;
    }
    if (!isInsideRoot(canonicalRoot, realRulesFile)) {
      throw new Error(
        `Sandbox violation: "${rulesPath}" symlink resolves outside workspaceRoot "${canonicalRoot}".`
      );
    }
    const fileStat = await stat(realRulesFile);
    if (!fileStat.isFile()) {
      return undefined;
    }
    return await readFile(realRulesFile, 'utf8');
  }

  /**
   * Collects all `AGENTS.md` files top-down from `workspaceRoot` through the directory
   * of `activeSubPath`, deduplicated by canonical realpath and prefixed with their
   * workspace-relative path heading. Strictly blocks traversal and symlink escapes.
   */
  async loadHierarchicalProjectRules(
    workspaceRoot: string,
    activeSubPath?: string
  ): Promise<string[]> {
    if (!workspaceRoot || workspaceRoot.trim().length === 0 || workspaceRoot.includes('\0')) {
      throw new Error('workspaceRoot must be a valid non-empty path.');
    }

    if (activeSubPath !== undefined && activeSubPath.includes('\0')) {
      throw new Error('activeSubPath must not contain NUL bytes.');
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = await realpath(path.resolve(workspaceRoot));
    } catch (err) {
      if (isEnoentError(err) && activeSubPath === undefined) {
        return [];
      }
      throw new Error(
        `workspaceRoot does not exist or is inaccessible: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    let targetDir = canonicalRoot;
    if (activeSubPath !== undefined && activeSubPath.trim().length > 0) {
      const candidate = path.resolve(canonicalRoot, activeSubPath);
      const canonicalTarget = await resolveCanonicalPath(candidate);

      if (!isInsideRoot(canonicalRoot, canonicalTarget)) {
        throw new Error(
          `Sandbox violation: activeSubPath "${activeSubPath}" resolves outside workspaceRoot "${canonicalRoot}".`
        );
      }

      const targetStat: Stats | undefined = await stat(canonicalTarget).catch((err: unknown) => {
        if (isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
          return undefined;
        }
        throw err;
      });

      if (targetStat !== undefined && !targetStat.isDirectory()) {
        targetDir = path.dirname(canonicalTarget);
      } else {
        targetDir = canonicalTarget;
      }
    }

    const dirsToScan: string[] = [canonicalRoot];
    const relTargetDir = path.relative(canonicalRoot, targetDir);
    if (relTargetDir.length > 0) {
      const segments = relTargetDir.split(path.sep).filter((segment) => segment.length > 0);
      let cursor = canonicalRoot;
      for (const segment of segments) {
        cursor = path.join(cursor, segment);
        dirsToScan.push(cursor);
      }
    }

    const seenCanonicalFiles = new Set<string>();
    const collectedRules: string[] = [];

    for (const dir of dirsToScan) {
      const candidateRulesFile = path.join(dir, PROJECT_RULES_FILENAME);
      let realRulesFile: string;
      try {
        realRulesFile = await realpath(candidateRulesFile);
      } catch (err) {
        if (isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
          continue;
        }
        throw err;
      }

      if (!isInsideRoot(canonicalRoot, realRulesFile)) {
        throw new Error(
          `Sandbox violation: "${candidateRulesFile}" symlink resolves outside workspaceRoot "${canonicalRoot}".`
        );
      }

      if (seenCanonicalFiles.has(realRulesFile)) {
        continue;
      }
      seenCanonicalFiles.add(realRulesFile);

      const fileStat = await stat(realRulesFile);
      if (!fileStat.isFile()) {
        continue;
      }

      const content = await readFile(realRulesFile, 'utf8');
      if (content.trim().length === 0) {
        continue;
      }

      const relativeTitle = path
        .relative(canonicalRoot, candidateRulesFile)
        .split(path.sep)
        .join('/');
      collectedRules.push(`## ${relativeTitle}\n\n${content.trimEnd()}`);
    }

    return collectedRules;
  }
}
