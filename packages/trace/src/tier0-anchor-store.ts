import { randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises';
import path from 'node:path';
import type {
  AnchoredStateCard,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry,
  SessionGoalAnchor,
  Tier0AnchorStore
} from '@consumagent/protocol';

export interface FileTier0AnchorStoreOptions {
  baseDir: string;
}

const GOAL_ANCHOR_FILENAME = 'session-goal-anchor.json';
const STATE_CARD_FILENAME = 'state-card.json';
const COLLAB_GROUP_SNAPSHOT_FILENAME = 'collab-group-snapshot.md';
const PROJECT_RULES_FILENAME = 'AGENTS.md';
const MAX_SYMLINK_HOPS = 40;

function assertSafePathSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new Error(`Invalid anchor path segment for ${label}: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

function isErrnoWithCode(err: unknown, codes: readonly string[]): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

function isEnoentError(err: unknown): boolean {
  return isErrnoWithCode(err, ['ENOENT']);
}

function isInsideRoot(canonicalRoot: string, canonicalCandidate: string): boolean {
  const rel = path.relative(canonicalRoot, canonicalCandidate);
  return (
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

async function resolveCanonicalPath(candidate: string, hops = 0): Promise<string> {
  if (hops > MAX_SYMLINK_HOPS) {
    throw new Error(`Too many symbolic link levels while resolving path: ${candidate}`);
  }

  try {
    return await realpath(candidate);
  } catch (err) {
    if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
      throw err;
    }
  }

  const missingSegments: string[] = [];
  let current = candidate;

  while (true) {
    try {
      const linkStat = await lstat(current);
      if (linkStat.isSymbolicLink()) {
        const linkTarget = await readlink(current);
        const resolvedLink = path.resolve(path.dirname(current), linkTarget);
        const nextCandidate =
          missingSegments.length > 0
            ? path.resolve(resolvedLink, ...missingSegments)
            : resolvedLink;
        return resolveCanonicalPath(nextCandidate, hops + 1);
      }

      const realCurrent = await realpath(current);
      return missingSegments.length > 0
        ? path.resolve(realCurrent, ...missingSegments)
        : realCurrent;
    } catch (err) {
      if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        throw err;
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate an existing ancestor directory for path: ${candidate}`);
    }

    missingSegments.unshift(path.basename(current));
    current = parent;

    try {
      const realParent = await realpath(parent);
      return path.resolve(realParent, ...missingSegments);
    } catch (err) {
      if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        throw err;
      }
    }
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function validateGoalAnchor(raw: unknown): SessionGoalAnchor {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted session-goal-anchor.json: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj['sessionId'] !== 'string' ||
    typeof obj['initialObjectiveVerbatim'] !== 'string' ||
    !isStringArray(obj['hardConstraintsVerbatim']) ||
    typeof obj['updatedAt'] !== 'number'
  ) {
    throw new Error('Corrupted session-goal-anchor.json: invalid SessionGoalAnchor schema');
  }
  return {
    sessionId: obj['sessionId'],
    initialObjectiveVerbatim: obj['initialObjectiveVerbatim'],
    hardConstraintsVerbatim: [...obj['hardConstraintsVerbatim']],
    updatedAt: obj['updatedAt']
  };
}

function validateModifiedFileEntry(raw: unknown): ModifiedFileLedgerEntry {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted state-card.json: invalid ModifiedFileLedgerEntry');
  }
  const entry = raw as Record<string, unknown>;
  if (
    typeof entry['path'] !== 'string' ||
    !isStringArray(entry['symbolsChanged']) ||
    typeof entry['changeSummary'] !== 'string'
  ) {
    throw new Error('Corrupted state-card.json: invalid ModifiedFileLedgerEntry fields');
  }
  return {
    path: entry['path'],
    symbolsChanged: [...entry['symbolsChanged']],
    changeSummary: entry['changeSummary']
  };
}

function validateRuledOutEntry(raw: unknown): RuledOutHypothesisEntry {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted state-card.json: invalid RuledOutHypothesisEntry');
  }
  const entry = raw as Record<string, unknown>;
  if (
    typeof entry['issue'] !== 'string' ||
    typeof entry['failedAttempt'] !== 'string' ||
    typeof entry['rootCauseOrResolution'] !== 'string'
  ) {
    throw new Error('Corrupted state-card.json: invalid RuledOutHypothesisEntry fields');
  }
  return {
    issue: entry['issue'],
    failedAttempt: entry['failedAttempt'],
    rootCauseOrResolution: entry['rootCauseOrResolution']
  };
}

function validateStateCard(raw: unknown): AnchoredStateCard {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted state-card.json: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj['compactionGeneration'] !== 'number' ||
    !Number.isInteger(obj['compactionGeneration']) ||
    obj['compactionGeneration'] < 0 ||
    !isStringArray(obj['slot1_goalAndHardConstraintsRef']) ||
    !isStringArray(obj['slot2_architecturalConsensus']) ||
    !Array.isArray(obj['slot3_modifiedFilesLedger']) ||
    !Array.isArray(obj['slot4_ruledOutHypothesesAndFixes']) ||
    !isStringArray(obj['slot5_keyUserDirectivesVerbatim']) ||
    typeof obj['slot6_currentActiveFocus'] !== 'string' ||
    !isStringArray(obj['slot7_pendingNextSteps'])
  ) {
    throw new Error('Corrupted state-card.json: invalid AnchoredStateCard schema');
  }

  return {
    compactionGeneration: obj['compactionGeneration'],
    slot1_goalAndHardConstraintsRef: [...obj['slot1_goalAndHardConstraintsRef']],
    slot2_architecturalConsensus: [...obj['slot2_architecturalConsensus']],
    slot3_modifiedFilesLedger: obj['slot3_modifiedFilesLedger'].map(validateModifiedFileEntry),
    slot4_ruledOutHypothesesAndFixes:
      obj['slot4_ruledOutHypothesesAndFixes'].map(validateRuledOutEntry),
    slot5_keyUserDirectivesVerbatim: [...obj['slot5_keyUserDirectivesVerbatim']],
    slot6_currentActiveFocus: obj['slot6_currentActiveFocus'],
    slot7_pendingNextSteps: [...obj['slot7_pendingNextSteps']]
  };
}

async function atomicWriteText(targetPath: string, content: string): Promise<void> {
  const parentDir = path.dirname(targetPath);
  await mkdir(parentDir, { recursive: true });

  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, targetPath);
  } catch (err) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function atomicWriteJson(targetPath: string, payload: unknown): Promise<void> {
  await atomicWriteText(targetPath, `${JSON.stringify(payload, null, 2)}\n`);
}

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
    if (!workspaceRoot || workspaceRoot.trim().length === 0) {
      return undefined;
    }
    const rulesPath = path.join(path.resolve(workspaceRoot), PROJECT_RULES_FILENAME);
    try {
      return await readFile(rulesPath, 'utf8');
    } catch (err) {
      if (isEnoentError(err)) {
        return undefined;
      }
      throw err;
    }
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
