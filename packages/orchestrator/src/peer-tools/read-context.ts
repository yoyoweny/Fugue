import {
  MAX_STATE_CARD_UTF8_BYTES,
  scrubPersonalPathsInText,
  serializeStateCardJson
} from '@fugue/client-core';
import {
  resolveEnginePeerCollabCapability,
  type AgentInstanceSummary,
  type PeerHandoffMetadata,
  type ToolExecutionResult
} from '@fugue/protocol';
import { sanitizeStateCardForClearance } from '../mcp-memory/session-extractors.js';
import { sessionHasExceedingClearanceTaint } from '../session/clearance-anchors.js';
import { sanitizeMessagesForModelClearance } from '../session/clearance-guard.js';
import { collectReadablePeerTurns, truncateText } from './helpers.js';
import {
  MAX_PEER_HANDOFF_SUMMARY_CHARS,
  type PeerMessageDeliveryResult,
  type PeerToolScope,
  type PeerToolsHostBridge
} from './types.js';

export async function buildReadPeerContextResult(params: {
  targetAgent: AgentInstanceSummary;
  projectName: string;
  targetRoot: string;
  limit: number;
  host: PeerToolsHostBridge;
  scope: PeerToolScope;
}): Promise<ToolExecutionResult> {
  const { targetAgent, projectName, targetRoot, limit, host, scope } = params;
  const rawMessages = host.getAgentMessages(targetAgent.agentId);
  const observed = scope.getObservedClearances?.();
  const allowedTiers = scope.allowedClearanceTiers;
  const docClearances = observed?.docClearances ?? new Map();
  const lineageClearances = observed?.lineageClearances ?? new Map();

  const sanitizedMsgs = allowedTiers
    ? sanitizeMessagesForModelClearance({
        messages: rawMessages,
        allowedTiers,
        activeModelId: scope.engineType ?? 'native',
        docClearances,
        lineageClearances
      }).messages
    : rawMessages;
  const hasTaint =
    allowedTiers !== undefined &&
    sessionHasExceedingClearanceTaint({
      messages: rawMessages,
      allowedTiers,
      docClearances,
      lineageClearances
    });
  const rawCard =
    !hasTaint && scope.loadStateCard
      ? await scope.loadStateCard(targetAgent.projectId, targetAgent.agentId).catch(() => undefined)
      : undefined;
  const serializedCard = rawCard
    ? serializeStateCardJson(
        allowedTiers
          ? sanitizeStateCardForClearance(
              rawCard,
              targetRoot,
              allowedTiers,
              docClearances,
              lineageClearances
            )
          : rawCard,
        { workspaceRoot: targetRoot, maxBytes: MAX_STATE_CARD_UTF8_BYTES }
      )
    : undefined;

  const collected = collectReadablePeerTurns({
    messages: sanitizedMsgs,
    limit,
    ...(targetRoot ? { workspaceRoot: targetRoot } : {})
  });
  const recent = collected.messages;
  const latestSummary = recent[recent.length - 1]?.text
    ? truncateText(recent[recent.length - 1]!.text, 240)
    : serializedCard?.card?.slot6_currentActiveFocus
      ? truncateText(serializedCard.card.slot6_currentActiveFocus, 240)
      : undefined;
  const readHandoff: PeerHandoffMetadata = {
    direction: 'outgoing',
    peerAgentId: targetAgent.agentId,
    peerDisplayName: targetAgent.displayName,
    peerEngineType: targetAgent.engineType,
    status: 'replied',
    ...(latestSummary !== undefined ? { summary: latestSummary } : {})
  };

  return {
    ok: true,
    peerHandoff: readHandoff,
    output: JSON.stringify(
      {
        targetAgentId: targetAgent.agentId,
        displayName: targetAgent.displayName,
        projectId: targetAgent.projectId,
        projectName,
        engineType: targetAgent.engineType,
        peerCollabCapability:
          targetAgent.peerCollabCapability ??
          resolveEnginePeerCollabCapability(targetAgent.engineType),
        modelId: targetAgent.modelId,
        lifecycleState: targetAgent.lifecycleState,
        stateCard: serializedCard?.card ?? null,
        totalMessages: collected.totalMessages,
        ...(collected.skippedToolOnlyTurns > 0
          ? { skippedToolOnlyTurns: collected.skippedToolOnlyTurns }
          : {}),
        messages: recent
      },
      null,
      2
    )
  };
}

export function buildSendPeerMessageResult(params: {
  targetAgent: AgentInstanceSummary;
  message: string;
  result: PeerMessageDeliveryResult;
  workspaceRoot?: string;
}): ToolExecutionResult {
  const { targetAgent, message, result, workspaceRoot } = params;
  const failed =
    !result.delivered ||
    result.status === 'failed' ||
    result.status === 'aborted' ||
    result.status === 'timeout';
  const pending = !failed && (result.async === true || result.status === 'still_running');
  const rawSummary = (result.reply ?? result.note ?? message).trim();
  const safeSummary = rawSummary
    ? truncateText(
        workspaceRoot ? scrubPersonalPathsInText(rawSummary, workspaceRoot) : rawSummary,
        MAX_PEER_HANDOFF_SUMMARY_CHARS
      )
    : undefined;
  const sendHandoff: PeerHandoffMetadata = {
    direction: 'outgoing',
    peerAgentId: targetAgent.agentId,
    peerDisplayName: result.targetName || targetAgent.displayName,
    peerEngineType: targetAgent.engineType,
    status: failed ? 'failed' : pending ? 'pending' : 'replied',
    ...(safeSummary !== undefined ? { summary: safeSummary } : {}),
    ...(result.runId !== undefined ? { targetRunId: result.runId } : {})
  };
  return {
    ok: !failed,
    peerHandoff: sendHandoff,
    output: JSON.stringify(result, null, 2)
  };
}
