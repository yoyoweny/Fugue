import path from 'node:path';
import { normalizeRepoRelativePosixPath, scrubPersonalPathsInText, truncateCharsSafe } from '@fugue/client-core';
import type {
  AccessClearanceTier, AgentPlanSnapshot, AnchoredStateCard, CanonicalMessage, ToolCallContentBlock
} from '@fugue/protocol';
import { detectExceedingClearanceTier } from '../session/clearance-guard.js';

export const MCP_MEMORY_MAX_OUTPUT_CHARS = 12_000;
const MAX_BRIEF_PLAN_STEPS = 50;
const MUTATING_TOOL_RE =
  /write|edit|patch|create|update|delete|remove|rename|move|replace|apply|insert|append/i;
const FILE_DIFF_MARKER_RE =
  /^\[file\.diff\s*\|\s*path=([^|\n]+?)(?:\s*\|\s*\+(\d+)\/-(\d+))?\]\r?$/gm;
const UNIFIED_DIFF_PLUS_RE = /^\+\+\+\s+(?:b\/)?(.+)$/;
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
  return truncateCharsSafe(text, maxChars, notice);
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
  const clipped = truncateCharsSafe(combined, maxChars, '...');
  const engineMeta = msg.originEngineType ? ` | engine=${normalizeEngineLabel(msg.originEngineType)}` : '';
  const modelMeta = msg.originModelId ? ` | model=${msg.originModelId}` : '';
  return `[Turn ${msg.turnIndex} | ${msg.role}${engineMeta}${modelMeta}]\n${clipped || '(empty)'}`;
}

export interface SessionArtifactWhitelist {
  readonly allowedExactNames: ReadonlySet<string>;
  readonly stemToExactNames: ReadonlyMap<string, readonly string[]>;
}

/**
 * P0-1: Collects artifact filenames STRICTLY from host-set `block.archivedArtifactPath` metadata
 * on `tool_result` blocks, separating exact filenames from stem->exact mappings so explicit
 * extensions cannot be swapped and bare stems resolve strictly to this session's archived filenames.
 */
export function collectSessionArtifactWhitelist(
  messages: readonly CanonicalMessage[]
): SessionArtifactWhitelist {
  const allowedExactNames = new Set<string>();
  const stemToExact = new Map<string, string[]>();
  for (const msg of messages) {
    for (const block of msg.blocks) {
      if (block.type !== 'tool_result' || !block.archivedArtifactPath) continue;
      const base = path.basename(block.archivedArtifactPath).trim();
      if (!base) continue;
      allowedExactNames.add(base);
      const stem = base.replace(/\.(txt|log)$/i, '');
      if (stem) {
        const list = stemToExact.get(stem) ?? [];
        if (!list.includes(base)) list.push(base);
        stemToExact.set(stem, list);
      }
    }
  }
  return { allowedExactNames, stemToExactNames: stemToExact };
}

export function resolveAllowedArtifactFilenames(
  whitelist: SessionArtifactWhitelist,
  rawArtifactId: string
): readonly string[] {
  const cleanId = rawArtifactId.trim();
  if (!cleanId) return [];
  if (/\.(txt|log)$/i.test(cleanId)) {
    return whitelist.allowedExactNames.has(cleanId) ? [cleanId] : [];
  }
  const byStem = whitelist.stemToExactNames.get(cleanId);
  if (byStem && byStem.length > 0) return byStem;
  return whitelist.allowedExactNames.has(cleanId) ? [cleanId] : [];
}

export function sanitizeStateCardForClearance(
  card: AnchoredStateCard,
  workspaceRoot: string,
  allowedTiers: readonly AccessClearanceTier[],
  docClearances: ReadonlyMap<string, AccessClearanceTier>,
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>
): AnchoredStateCard {
  const allowedSet = new Set<AccessClearanceTier>(allowedTiers);
  const fullClearance =
    allowedSet.has('public') && allowedSet.has('internal') && allowedSet.has('confidential');
  const scrubAndRedact = (text: string): string => {
    const scrubbed = scrubPersonalPathsInText(text, workspaceRoot);
    if (fullClearance) return scrubbed;
    const tier = detectExceedingClearanceTier(scrubbed, allowedSet, docClearances, lineageClearances);
    return tier ? `[REDACTED: requires "${tier}" clearance]` : scrubbed;
  };
  return {
    ...card,
    slot1_goalAndHardConstraintsRef: card.slot1_goalAndHardConstraintsRef.map(scrubAndRedact),
    slot2_architecturalConsensus: card.slot2_architecturalConsensus.map(scrubAndRedact),
    slot3_modifiedFilesLedger: card.slot3_modifiedFilesLedger.map((entry) => ({
      path: scrubAndRedact(normalizeRepoRelativePosixPath(entry.path, workspaceRoot) || entry.path),
      symbolsChanged: entry.symbolsChanged.map(scrubAndRedact),
      changeSummary: scrubAndRedact(entry.changeSummary)
    })),
    slot4_ruledOutHypothesesAndFixes: card.slot4_ruledOutHypothesesAndFixes.map((entry) => ({
      issue: scrubAndRedact(entry.issue),
      failedAttempt: scrubAndRedact(entry.failedAttempt),
      rootCauseOrResolution: scrubAndRedact(entry.rootCauseOrResolution)
    })),
    slot5_keyUserDirectivesVerbatim: card.slot5_keyUserDirectivesVerbatim.map(scrubAndRedact),
    slot6_currentActiveFocus: scrubAndRedact(card.slot6_currentActiveFocus),
    slot7_pendingNextSteps: card.slot7_pendingNextSteps.map(scrubAndRedact),
    ...(card.topicCue !== undefined ? { topicCue: scrubAndRedact(card.topicCue) } : {})
  };
}

export function sanitizeAgentPlanForMcp(
  plan: AgentPlanSnapshot | undefined,
  workspaceRoot: string,
  allowedTiers: readonly AccessClearanceTier[],
  docClearances: ReadonlyMap<string, AccessClearanceTier>,
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>
): AgentPlanSnapshot | null {
  if (!plan) return null;
  const allowedSet = new Set<AccessClearanceTier>(allowedTiers);
  const fullClearance =
    allowedSet.has('public') && allowedSet.has('internal') && allowedSet.has('confidential');
  const cleanField = (text: string, maxLen: number): string => {
    const scrubbed = scrubPersonalPathsInText(text, workspaceRoot);
    if (!fullClearance) {
      const tier = detectExceedingClearanceTier(scrubbed, allowedSet, docClearances, lineageClearances);
      if (tier) return `[REDACTED: requires "${tier}" clearance]`;
    }
    return truncateCharsSafe(scrubbed, maxLen, '...');
  };
  return {
    agentId: plan.agentId,
    ...(plan.title !== undefined ? { title: cleanField(plan.title, 200) } : {}),
    steps: plan.steps.slice(0, MAX_BRIEF_PLAN_STEPS).map((step) => ({
      id: step.id,
      title: cleanField(step.title, 240),
      status: step.status
    })),
    updatedAt: plan.updatedAt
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

  return orderedKeys.map((k) => byKey.get(k)!).sort((a, b) => a.turn - b.turn);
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

function parsePerFileUnifiedDiffs(content: string): Array<{ rawPath: string; additions: number; deletions: number }> {
  const sections: Array<{ rawPath: string; additions: number; deletions: number }> = [];
  let current: { rawPath: string; additions: number; deletions: number } | undefined;
  for (const line of content.split(/\r?\n/)) {
    if (line.startsWith('diff --git ') || line.startsWith('--- ')) { current = undefined; continue; }
    const plusMatch = UNIFIED_DIFF_PLUS_RE.exec(line);
    if (plusMatch) {
      const rawPath = plusMatch[1]?.trim();
      current = rawPath && rawPath !== '/dev/null' ? { rawPath, additions: 0, deletions: 0 } : undefined;
      if (current) sections.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) current.additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) current.deletions += 1;
  }
  return sections.filter((s) => s.additions > 0 || s.deletions > 0);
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
  interface Accum { path: string; additions: number; deletions: number; editCount: number; lastTurn: number; tools: Set<string>; fallbackSummary?: string; }
  const byPath = new Map<string, Accum>();
  const order: string[] = [];
  const toolCallsById = new Map<string, ToolCallContentBlock>();
  const toolResultCallIds = new Set<string>();
  const failedCallPaths = new Set<string>();

  for (const msg of messages) {
    for (const block of msg.blocks) {
      if (block.type === 'tool_call') toolCallsById.set(block.callId, block);
      else if (block.type === 'tool_result') toolResultCallIds.add(block.callId);
    }
  }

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
      acc = { path: rel, additions: 0, deletions: 0, editCount: 0, lastTurn: turnIndex, tools: new Set() };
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
    for (const block of msg.blocks) {
      if (block.type === 'tool_result') {
        if (block.isError) {
          const failedPath = toolCallsById.get(block.callId) ? extractPathArg(toolCallsById.get(block.callId)!.args) : undefined;
          const relFailed = failedPath ? normalizeRepoRelativePosixPath(failedPath, workspaceRoot) : '';
          if (relFailed && relFailed !== '.') failedCallPaths.add(relFailed);
          continue;
        }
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
          matched = true;
        }

        if (!matched && MUTATING_TOOL_RE.test(block.toolName)) {
          const perFileSections = parsePerFileUnifiedDiffs(block.content);
          for (const sec of perFileSections) {
            recordTouch(sec.rawPath, msg.turnIndex, block.toolName, sec.additions, sec.deletions);
            matched = true;
          }
        }

        if (!matched && callPath && MUTATING_TOOL_RE.test(block.toolName)) {
          recordTouch(callPath, msg.turnIndex, block.toolName, stats.additions, stats.deletions);
        }
      } else if (
        block.type === 'tool_call' &&
        MUTATING_TOOL_RE.test(block.toolName) &&
        !toolResultCallIds.has(block.callId)
      ) {
        const rawPath = extractPathArg(block.args);
        if (rawPath) recordTouch(rawPath, msg.turnIndex, block.toolName, 0, 0);
      }
    }
  }

  if (stateCard) {
    for (const entry of stateCard.slot3_modifiedFilesLedger) {
      const rel = normalizeRepoRelativePosixPath(entry.path, workspaceRoot);
      if (!rel || rel === '.' || byPath.has(rel) || failedCallPaths.has(rel)) continue;
      const m = SUMMARY_ADD_DEL_RE.exec(entry.changeSummary);
      recordTouch(
        rel, stateCard.coveredThroughTurn ?? 0, 'state_card',
        m ? Number(m[1]) : 0, m ? Number(m[2]) : 0, entry.changeSummary
      );
    }
  }

  return order.map((p) => {
    const acc = byPath.get(p)!;
    const tools = [...acc.tools];
    const diffPart = `+${acc.additions}/-${acc.deletions}`;
    const toolPart = tools.length > 0 ? ` via ${tools.join(', ')}` : '';
    const turnPart = acc.lastTurn > 0 ? `, last turn ${acc.lastTurn}` : '';
    const summary =
      acc.fallbackSummary && acc.additions === 0 && acc.deletions === 0 && tools.includes('state_card')
        ? acc.fallbackSummary
        : `${diffPart} across ${acc.editCount} edit(s)${turnPart}${toolPart}`;
    return {
      path: acc.path, additions: acc.additions, deletions: acc.deletions,
      editCount: acc.editCount, lastTurn: acc.lastTurn, tools, summary
    };
  });
}
