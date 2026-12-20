import path from 'node:path';
import {
  normalizeRepoRelativePosixPath,
  scrubPersonalPathsInText
} from '@fugue/client-core';
import type {
  AccessClearanceTier,
  AnchoredStateCard,
  CanonicalMessage,
  ToolCallContentBlock
} from '@fugue/protocol';
import { detectExceedingClearanceTier } from '../session/clearance-guard.js';

export const MCP_MEMORY_MAX_OUTPUT_CHARS = 12_000;

const MUTATING_TOOL_RE =
  /write|edit|patch|create|update|delete|remove|rename|move|replace|apply|insert|append/i;
const FILE_DIFF_MARKER_RE =
  /^\[file\.diff\s*\|\s*path=([^|\n]+?)(?:\s*\|\s*\+(\d+)\/-(\d+))?\]\r?$/gm;
const UNIFIED_DIFF_PLUS_FILE_RE = /^\+\+\+\s+(?:b\/)?(.+)$/gm;
const ARTIFACT_REF_RE = /artifact=([A-Za-z0-9_.-]+)/g;
const ENGINE_SWITCH_ENTRY_RE =
  /^\[Engine Switch @ turn (\d+)\]\s+([^\s]+)\s+->\s+([^\s(]+)(?:\s*\(model=([^)]+)\))?$/;
const SUMMARY_ADD_DEL_RE = /\(\+(\d+)\/-(\d+)/;

export interface EngineSwitchRecord {
  turn: number;
  fromEngine: string;
  toEngine: string;
  modelId?: string;
}

export interface WorkspaceChangeSummary {
  path: string;
  additions: number;
  deletions: number;
  editCount: number;
  lastTurn: number;
  tools: string[];
  summary: string;
}

export function normalizeEngineLabel(engine: string | undefined): string {
  if (!engine) return 'unknown';
  const trimmed = engine.trim();
  return trimmed === 'direct' ? 'native' : trimmed;
}

export function clipMcpOutput(text: string, maxChars = MCP_MEMORY_MAX_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text;
  const notice = '\n... [output truncated at 12,000 chars]';
  const budget = Math.max(64, maxChars - notice.length);
  return `${text.slice(0, budget)}${notice}`;
}

export function formatCanonicalTurnMessage(
  msg: CanonicalMessage,
  workspaceRoot: string,
  maxChars = 1_800
): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push(scrubPersonalPathsInText(block.text.trim(), workspaceRoot));
    } else if (block.type === 'tool_call') {
      const scrubbedArgs = scrubPersonalPathsInText(JSON.stringify(block.args), workspaceRoot);
      parts.push(`[tool_call ${block.toolName}(${scrubbedArgs})]`);
    } else if (block.type === 'tool_result') {
      const status = block.isError ? 'error' : 'ok';
      const cleaned = scrubPersonalPathsInText(block.content.trim(), workspaceRoot);
      parts.push(`[tool_result ${block.toolName} (${status})]: ${cleaned}`);
    } else if (block.type === 'image') {
      parts.push(`[image: ${block.fileName ?? block.mimeType}]`);
    }
  }
  const combined = parts.join('\n').trim();
  const clipped =
    combined.length > maxChars ? `${combined.slice(0, Math.max(64, maxChars - 3))}...` : combined;
  const engineMeta = msg.originEngineType ? ` | engine=${normalizeEngineLabel(msg.originEngineType)}` : '';
  const modelMeta = msg.originModelId ? ` | model=${msg.originModelId}` : '';
  return `[Turn ${msg.turnIndex} | ${msg.role}${engineMeta}${modelMeta}]\n${clipped || '(empty)'}`;
}

export function collectSessionArtifactIds(messages: readonly CanonicalMessage[]): Set<string> {
  const ids = new Set<string>();
  const addId = (raw: string): void => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    ids.add(trimmed);
    const stem = trimmed.replace(/\.(txt|log)$/i, '');
    if (stem) ids.add(stem);
  };
  for (const msg of messages) {
    for (const block of msg.blocks) {
      if (block.type === 'tool_result') {
        if (block.archivedArtifactPath) {
          addId(path.basename(block.archivedArtifactPath));
        }
        ARTIFACT_REF_RE.lastIndex = 0;
        let match = ARTIFACT_REF_RE.exec(block.content);
        while (match !== null) {
          if (match[1]) addId(match[1]);
          match = ARTIFACT_REF_RE.exec(block.content);
        }
      } else if (block.type === 'text') {
        ARTIFACT_REF_RE.lastIndex = 0;
        let match = ARTIFACT_REF_RE.exec(block.text);
        while (match !== null) {
          if (match[1]) addId(match[1]);
          match = ARTIFACT_REF_RE.exec(block.text);
        }
      }
    }
  }
  return ids;
}

export function sanitizeStateCardForClearance(
  card: AnchoredStateCard,
  allowedTiers: readonly AccessClearanceTier[],
  docClearances: ReadonlyMap<string, AccessClearanceTier>,
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>
): AnchoredStateCard {
  const allowedSet = new Set<AccessClearanceTier>(allowedTiers);
  if (allowedSet.has('public') && allowedSet.has('internal') && allowedSet.has('confidential')) {
    return card;
  }
  const redactIfBlocked = (text: string): string => {
    const tier = detectExceedingClearanceTier(text, allowedSet, docClearances, lineageClearances);
    return tier ? `[REDACTED: requires "${tier}" clearance]` : text;
  };
  return {
    ...card,
    slot1_goalAndHardConstraintsRef: card.slot1_goalAndHardConstraintsRef.map(redactIfBlocked),
    slot2_architecturalConsensus: card.slot2_architecturalConsensus.map(redactIfBlocked),
    slot3_modifiedFilesLedger: card.slot3_modifiedFilesLedger.map((entry) => ({
      ...entry,
      changeSummary: redactIfBlocked(entry.changeSummary)
    })),
    slot4_ruledOutHypothesesAndFixes: card.slot4_ruledOutHypothesesAndFixes.map((entry) => ({
      issue: redactIfBlocked(entry.issue),
      failedAttempt: redactIfBlocked(entry.failedAttempt),
      rootCauseOrResolution: redactIfBlocked(entry.rootCauseOrResolution)
    })),
    slot5_keyUserDirectivesVerbatim: card.slot5_keyUserDirectivesVerbatim.map(redactIfBlocked),
    slot6_currentActiveFocus: redactIfBlocked(card.slot6_currentActiveFocus),
    slot7_pendingNextSteps: card.slot7_pendingNextSteps.map(redactIfBlocked),
    ...(card.topicCue !== undefined ? { topicCue: redactIfBlocked(card.topicCue) } : {})
  };
}

export function extractEngineSwitchHistory(
  messages: readonly CanonicalMessage[],
  stateCard?: AnchoredStateCard
): EngineSwitchRecord[] {
  const byKey = new Map<string, EngineSwitchRecord>();
  const orderedKeys: string[] = [];
  const upsert = (rec: EngineSwitchRecord): void => {
    const key = `${rec.turn}::${rec.fromEngine}::${rec.toEngine}`;
    const prev = byKey.get(key);
    if (!prev) {
      orderedKeys.push(key);
      byKey.set(key, rec);
    } else if (rec.modelId && !prev.modelId) {
      byKey.set(key, rec);
    }
  };

  if (stateCard) {
    for (const entry of stateCard.slot2_architecturalConsensus) {
      const m = ENGINE_SWITCH_ENTRY_RE.exec(entry.trim());
      if (m) {
        upsert({
          turn: Number(m[1]),
          fromEngine: normalizeEngineLabel(m[2]),
          toEngine: normalizeEngineLabel(m[3]),
          ...(m[4] ? { modelId: m[4] } : {})
        });
      }
    }
  }

  let prevEngine: string | undefined;
  for (const msg of messages) {
    if (msg.role !== 'assistant' || !msg.originEngineType) continue;
    const currEngine = normalizeEngineLabel(msg.originEngineType);
    if (prevEngine !== undefined && prevEngine !== currEngine) {
      upsert({
        turn: msg.turnIndex,
        fromEngine: prevEngine,
        toEngine: currEngine,
        ...(msg.originModelId ? { modelId: msg.originModelId } : {})
      });
    }
    prevEngine = currEngine;
  }

  return orderedKeys
    .map((k) => byKey.get(k)!)
    .sort((a, b) => a.turn - b.turn);
}

function countDiffLines(diffText: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}

function extractPathArg(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'filePath', 'file_path', 'targetPath', 'target_path'] as const) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  }
  return undefined;
}

export function extractWorkspaceChanges(
  messages: readonly CanonicalMessage[],
  workspaceRoot: string,
  stateCard?: AnchoredStateCard
): WorkspaceChangeSummary[] {
  interface Accum {
    path: string;
    additions: number;
    deletions: number;
    editCount: number;
    lastTurn: number;
    tools: Set<string>;
    fallbackSummary?: string;
  }
  const byPath = new Map<string, Accum>();
  const order: string[] = [];
  const toolCallsById = new Map<string, ToolCallContentBlock>();

  const recordTouch = (
    rawPath: string,
    turnIndex: number,
    toolName: string,
    additions: number,
    deletions: number,
    fallbackSummary?: string
  ): void => {
    const rel = normalizeRepoRelativePosixPath(rawPath, workspaceRoot);
    if (!rel || rel === '.') return;
    let acc = byPath.get(rel);
    if (!acc) {
      acc = {
        path: rel,
        additions: 0,
        deletions: 0,
        editCount: 0,
        lastTurn: turnIndex,
        tools: new Set<string>()
      };
      byPath.set(rel, acc);
      order.push(rel);
    }
    acc.additions += Math.max(0, additions);
    acc.deletions += Math.max(0, deletions);
    acc.editCount += 1;
    if (turnIndex > acc.lastTurn) acc.lastTurn = turnIndex;
    if (toolName) acc.tools.add(toolName);
    if (fallbackSummary && !acc.fallbackSummary) acc.fallbackSummary = fallbackSummary;
  };

  for (const msg of messages) {
    const mutatedThisTurn = new Set<string>();
    for (const block of msg.blocks) {
      if (block.type === 'tool_call') {
        toolCallsById.set(block.callId, block);
      } else if (block.type === 'tool_result') {
        const call = toolCallsById.get(block.callId);
        const callPath = call ? extractPathArg(call.args) : undefined;
        const stats = countDiffLines(block.content);
        let matched = false;

        FILE_DIFF_MARKER_RE.lastIndex = 0;
        const markers = [...block.content.matchAll(FILE_DIFF_MARKER_RE)];
        const multi = markers.length > 1;
        for (const m of markers) {
          const rawPath = m[1]?.trim();
          if (!rawPath) continue;
          const add = m[2] !== undefined ? Number(m[2]) : multi ? 0 : stats.additions;
          const del = m[3] !== undefined ? Number(m[3]) : multi ? 0 : stats.deletions;
          recordTouch(rawPath, msg.turnIndex, block.toolName, add, del);
          mutatedThisTurn.add(normalizeRepoRelativePosixPath(rawPath, workspaceRoot));
          matched = true;
        }

        if (!matched && (stats.additions > 0 || stats.deletions > 0)) {
          UNIFIED_DIFF_PLUS_FILE_RE.lastIndex = 0;
          let pm = UNIFIED_DIFF_PLUS_FILE_RE.exec(block.content);
          while (pm !== null) {
            const rawPath = pm[1]?.trim();
            if (rawPath && rawPath !== '/dev/null') {
              recordTouch(rawPath, msg.turnIndex, block.toolName, stats.additions, stats.deletions);
              mutatedThisTurn.add(normalizeRepoRelativePosixPath(rawPath, workspaceRoot));
              matched = true;
            }
            pm = UNIFIED_DIFF_PLUS_FILE_RE.exec(block.content);
          }
        }

        if (!matched && callPath && MUTATING_TOOL_RE.test(block.toolName) && !block.isError) {
          recordTouch(callPath, msg.turnIndex, block.toolName, stats.additions, stats.deletions);
          mutatedThisTurn.add(normalizeRepoRelativePosixPath(callPath, workspaceRoot));
        }
      }
    }

    // Fallback for mutating tool_call blocks without a paired tool_result block.
    for (const block of msg.blocks) {
      if (block.type === 'tool_call' && MUTATING_TOOL_RE.test(block.toolName)) {
        const rawPath = extractPathArg(block.args);
        if (!rawPath) continue;
        const rel = normalizeRepoRelativePosixPath(rawPath, workspaceRoot);
        if (rel && rel !== '.' && !mutatedThisTurn.has(rel)) {
          recordTouch(rawPath, msg.turnIndex, block.toolName, 0, 0);
        }
      }
    }
  }

  if (stateCard) {
    for (const entry of stateCard.slot3_modifiedFilesLedger) {
      const rel = normalizeRepoRelativePosixPath(entry.path, workspaceRoot);
      if (!rel || rel === '.' || byPath.has(rel)) continue;
      const m = SUMMARY_ADD_DEL_RE.exec(entry.changeSummary);
      const add = m ? Number(m[1]) : 0;
      const del = m ? Number(m[2]) : 0;
      recordTouch(rel, stateCard.coveredThroughTurn ?? 0, 'state_card', add, del, entry.changeSummary);
    }
  }

  return order.map((p) => {
    const acc = byPath.get(p)!;
    const tools = [...acc.tools];
    const diffPart =
      acc.additions > 0 || acc.deletions > 0 ? `+${acc.additions}/-${acc.deletions}` : '+0/-0';
    const toolPart = tools.length > 0 ? ` via ${tools.join(', ')}` : '';
    const turnPart = acc.lastTurn > 0 ? `, last turn ${acc.lastTurn}` : '';
    const summary =
      acc.fallbackSummary && acc.additions === 0 && acc.deletions === 0 && tools.includes('state_card')
        ? acc.fallbackSummary
        : `${diffPart} across ${acc.editCount} edit(s)${turnPart}${toolPart}`;
    return {
      path: acc.path,
      additions: acc.additions,
      deletions: acc.deletions,
      editCount: acc.editCount,
      lastTurn: acc.lastTurn,
      tools,
      summary
    };
  });
}
