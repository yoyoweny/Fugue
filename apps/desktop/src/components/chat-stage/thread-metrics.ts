import type { Messages } from '../../i18n';
import {
  buildInteractionScopedKey,
  resolveInteractionScopedKey
} from '../../state/store-helpers';
import type { AgentRunActivity } from '../../state/workbench-store';
import type {
  ChatTurnMessage,
  MultiAgentDiffCard,
  ResolvedUserChoice
} from '../../state/workbench-types';
import type { TurnMinimapEntry } from '../TurnMinimap';

export function dedupeDiffCards(
  diffs: readonly MultiAgentDiffCard[]
): { dedupedDiffs: readonly MultiAgentDiffCard[]; diffTotals: { additions: number; deletions: number } } {
  const dedupedDiffs =
    diffs.length <= 1
      ? diffs
      : Array.from(
          diffs
            .reduce((map, diff) => {
              const key = `${diff.projectId}:${diff.agentId}:${diff.filePath.trim()}`;
              const existing = map.get(key);
              if (!existing || diff.timestamp >= existing.timestamp) {
                map.set(key, diff);
              }
              return map;
            }, new Map<string, MultiAgentDiffCard>())
            .values()
        );

  let additions = 0;
  let deletions = 0;
  for (const diff of dedupedDiffs) {
    additions += diff.additions;
    deletions += diff.deletions;
  }
  return { dedupedDiffs, diffTotals: { additions, deletions } };
}

export function mapResolvedChoicesToMessages(
  messages: readonly ChatTurnMessage[],
  resolvedChoices: readonly ResolvedUserChoice[]
): {
  resolvedChoicesByMsgId: Map<string, readonly ResolvedUserChoice[]>;
  orphanResolvedChoices: ResolvedUserChoice[];
} {
  const byMsgId = new Map<string, readonly ResolvedUserChoice[]>();
  if (resolvedChoices.length === 0) {
    return { resolvedChoicesByMsgId: byMsgId, orphanResolvedChoices: [] };
  }
  const byScoped = new Map<string, ResolvedUserChoice>();
  const byPlain = new Map<string, ResolvedUserChoice>();
  for (const item of resolvedChoices) {
    byScoped.set(resolveInteractionScopedKey(item), item);
    if (!byPlain.has(item.callId)) {
      byPlain.set(item.callId, item);
    }
  }
  const attachedKeys = new Set<string>();
  for (const msg of messages) {
    if (!msg.toolSteps || msg.toolSteps.length === 0) {
      continue;
    }
    const matched: ResolvedUserChoice[] = [];
    for (const step of msg.toolSteps) {
      const scoped = buildInteractionScopedKey(msg.projectId, msg.agentId, msg.runId, step.callId);
      const hit = byScoped.get(scoped) ?? byPlain.get(step.callId);
      if (hit) {
        const hitKey = resolveInteractionScopedKey(hit);
        if (!attachedKeys.has(hitKey)) {
          matched.push(hit);
          attachedKeys.add(hitKey);
        }
      }
    }
    if (matched.length > 0) {
      byMsgId.set(msg.id, matched);
    }
  }
  return {
    resolvedChoicesByMsgId: byMsgId,
    orphanResolvedChoices: resolvedChoices.filter(
      (item) => !attachedKeys.has(resolveInteractionScopedKey(item))
    )
  };
}

export function extractUserTurnEntries(messages: readonly ChatTurnMessage[]): {
  userTurns: TurnMinimapEntry[];
  userTurnIndexByMsgId: Map<string, number>;
} {
  const userTurns: TurnMinimapEntry[] = [];
  const userTurnIndexByMsgId = new Map<string, number>();
  for (const msg of messages) {
    if (
      msg.role === 'user' &&
      msg.kind !== 'error' &&
      msg.kind !== 'aborted' &&
      msg.kind !== 'bridge_fallback' &&
      !msg.fallbackNotice
    ) {
      const idx = userTurns.length;
      userTurns.push({ msgId: msg.id, index: idx, text: msg.text, createdAt: msg.createdAt });
      userTurnIndexByMsgId.set(msg.id, idx);
    }
  }
  return { userTurns, userTurnIndexByMsgId };
}

export function resolveWorkingStatusLabel(
  activeActivity: AgentRunActivity | undefined,
  hasCompletedToolsInLastMessage: boolean,
  m: Messages
): string {
  const phase = activeActivity?.phase ?? 'connecting';
  if (phase === 'tool') {
    return activeActivity?.toolName
      ? m.chat.statusRunningTool(activeActivity.toolName)
      : m.chat.toolRunning;
  }
  if (phase === 'thinking') {
    return m.chat.statusThinking;
  }
  if (phase === 'responding') {
    return hasCompletedToolsInLastMessage ? m.tools.processingOutput : m.chat.statusResponding;
  }
  return m.chat.statusConnecting;
}
