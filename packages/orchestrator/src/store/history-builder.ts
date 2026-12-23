import { repairOrphanToolCalls } from '@fugue/core';
import type {
  AcpSessionHandleState,
  ChatFileAttachment,
  ChatImageAttachment,
  ContentBlock,
  EventEnvelope,
  ImageAttachmentMimeType,
  MessageOriginEngineType,
  PeerHandoffMetadata,
  PeerOriginMetadata,
  PersistedChatItem,
  PersistedHandoffSummary,
  PersistedPendingApproval,
  PersistedToolStep,
  ReferencedPeerSnapshot,
  SessionGetHistoryRpcResult,
  UserChoiceRequest
} from '@fugue/protocol';
import { reconstructLegacyChatItemsFromEvents } from '../legacy-migration.js';
import type { AgentsRepo } from './agents-repo.js';
import type { CheckpointsRepo } from './checkpoints-repo.js';
import {
  toAcpSessionHandleState,
  type EngineHandlesRepo,
  type LiveAcpHandleOverlay
} from './engine-handles-repo.js';
export type { LiveAcpHandleOverlay };
import type { EventsRepo } from './events-repo.js';
import {
  appendTrailingFailedOrAbortedRun,
  reconstructInspectorTurns,
  resolvePendingApprovalsFromEvents,
  resolvePendingChoicesFromEvents,
  slicePaginatedChatItems
} from './history-events.js';
import { reconstructToolSteps } from './history-tools.js';
import {
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments
} from './message-helpers.js';
import type { MessagesRepo } from './messages-repo.js';
import { inferRunIdFromMessageId } from './row-mappers.js';
import type { StoredSessionMessage } from './types.js';

export interface HistoryBuilderDeps {
  events: EventsRepo;
  messages: MessagesRepo;
  checkpoints: CheckpointsRepo;
  agents?: AgentsRepo;
  engineHandles?: EngineHandlesRepo;
}

interface PendingAssistantCarry {
  steps: PersistedToolStep[];
  thinkingParts: string[];
  lastMessageId: string;
  lastTurn: number;
  modelId?: string;
  originEngineType?: MessageOriginEngineType;
  handoffSummary?: PersistedHandoffSummary;
  createdAt: number;
}

function appendChatItemsFromStoredMessages(params: {
  projectId: string;
  agentId: string;
  storedMessages: readonly StoredSessionMessage[];
  agentEvents: readonly EventEnvelope[];
  modelByRunId: ReadonlyMap<string, string>;
  lastRewindSeq: number;
  fileAttachmentsByMessageId: ReadonlyMap<string, readonly ChatFileAttachment[]>;
  peerOriginByMessageId: ReadonlyMap<string, PeerOriginMetadata>;
  referencedPeersByMessageId: ReadonlyMap<string, readonly ReferencedPeerSnapshot[]>;
  checkpointMessageIds: ReadonlySet<string>;
  toolStepsByRunId: ReadonlyMap<string, PersistedToolStep[]>;
  toolStepByCallId: ReadonlyMap<string, PersistedToolStep>;
  chatItems: PersistedChatItem[];
}): void {
  const {
    projectId,
    agentId,
    storedMessages,
    agentEvents,
    modelByRunId,
    lastRewindSeq,
    fileAttachmentsByMessageId,
    peerOriginByMessageId,
    referencedPeersByMessageId,
    checkpointMessageIds,
    toolStepsByRunId,
    toolStepByCallId,
    chatItems
  } = params;

  const pendingByRunId = new Map<string, PendingAssistantCarry>();
  const attachedCallIds = new Set<string>();

  const resolveLatestPeerHandoff = (
    steps: readonly PersistedToolStep[]
  ): PeerHandoffMetadata | undefined => {
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (steps[i]?.peerHandoff) return { ...steps[i]!.peerHandoff! };
    }
    return undefined;
  };

  const flushPendingAssistantForRun = (
    targetRunId: string,
    fallbackTurn: number,
    fallbackModelId: string | undefined,
    fallbackCreatedAt: number
  ): void => {
    const pending = pendingByRunId.get(targetRunId);
    if (!pending || (pending.steps.length === 0 && pending.thinkingParts.length === 0)) {
      return;
    }
    pendingByRunId.delete(targetRunId);
    const combinedThinking = pending.thinkingParts.join('\n\n');
    const resolvedModelId = pending.modelId ?? fallbackModelId;
    const peerHandoff = resolveLatestPeerHandoff(pending.steps);
    chatItems.push({
      id: pending.lastMessageId || `${targetRunId}_tools_${pending.lastTurn || fallbackTurn}`,
      projectId,
      agentId,
      runId: targetRunId,
      role: 'assistant',
      kind: 'chat',
      turn: pending.lastTurn || fallbackTurn,
      ...(combinedThinking.length > 0 ? { thinking: combinedThinking } : {}),
      text: '',
      ...(pending.steps.length > 0 ? { toolSteps: pending.steps } : {}),
      ...(resolvedModelId !== undefined ? { modelId: resolvedModelId } : {}),
      ...(pending.originEngineType !== undefined ? { originEngineType: pending.originEngineType } : {}),
      ...(pending.handoffSummary !== undefined ? { handoffSummary: pending.handoffSummary } : {}),
      ...(peerHandoff !== undefined ? { peerHandoff } : {}),
      createdAt: pending.createdAt || pending.steps[0]?.startedAt || fallbackCreatedAt
    });
  };

  for (const entry of storedMessages) {
    const msg = entry.message;
    const runId = entry.runId ?? inferRunIdFromMessageId(msg.id) ?? 'persisted';
    const modelId = entry.modelId ?? modelByRunId.get(runId);

    if (msg.role === 'user') {
      for (const prevRunId of Array.from(pendingByRunId.keys())) {
        if (prevRunId !== runId) {
          flushPendingAssistantForRun(
            prevRunId,
            Math.max(1, msg.turnIndex - 1),
            modelByRunId.get(prevRunId),
            msg.createdAt
          );
        }
      }

      const { userText: text, parsedAttachments } = splitUserBlocksAndFileAttachments(msg.blocks);
      const imageAttachments: ChatImageAttachment[] = msg.blocks
        .filter((b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image')
        .map((b) => ({
          mimeType: b.mimeType as ImageAttachmentMimeType,
          dataBase64: b.dataBase64,
          ...(b.fileName !== undefined ? { fileName: b.fileName } : {}),
          ...(b.width !== undefined ? { width: b.width } : {}),
          ...(b.height !== undefined ? { height: b.height } : {})
        }));
      const fileAttachments =
        fileAttachmentsByMessageId.get(msg.id) ??
        (parsedAttachments.length > 0 ? parsedAttachments : undefined);
      const referencedPeers = msg.referencedPeers ?? referencedPeersByMessageId.get(msg.id);
      if (
        (text.trim().length > 0 ||
          imageAttachments.length > 0 ||
          (fileAttachments !== undefined && fileAttachments.length > 0) ||
          (referencedPeers !== undefined && referencedPeers.length > 0)) &&
        !isInternalSystemUserPromptText(text)
      ) {
        const peerOrigin = msg.peerOrigin ?? peerOriginByMessageId.get(msg.id);
        chatItems.push({
          id: msg.id,
          projectId,
          agentId,
          runId,
          role: 'user',
          kind: 'chat',
          turn: msg.turnIndex,
          text,
          ...(imageAttachments.length > 0 ? { attachments: imageAttachments } : {}),
          ...(fileAttachments && fileAttachments.length > 0
            ? { fileAttachments: [...fileAttachments] }
            : {}),
          ...(referencedPeers && referencedPeers.length > 0
            ? { referencedPeers: referencedPeers.map((p) => ({ ...p })) }
            : {}),
          ...(peerOrigin !== undefined
            ? {
                peerOrigin: { ...peerOrigin },
                peerHandoff: {
                  direction: 'incoming' as const,
                  peerAgentId: peerOrigin.senderAgentId,
                  peerDisplayName: peerOrigin.senderDisplayName,
                  peerEngineType: peerOrigin.senderEngineType,
                  status: 'replied' as const
                }
              }
            : {}),
          ...(checkpointMessageIds.has(msg.id) ? { hasCheckpoint: true } : {}),
          createdAt: msg.createdAt
        });
      }
    } else if (msg.role === 'assistant') {
      const thinkingParts: string[] = [];
      const textParts: string[] = [];
      const matchedSteps: PersistedToolStep[] = [];
      for (const block of msg.blocks) {
        if (block.type === 'thinking' && block.thinking.length > 0) {
          thinkingParts.push(block.thinking);
        } else if (block.type === 'text' && block.text.length > 0) {
          textParts.push(block.text);
        } else if (block.type === 'tool_call') {
          const step = toolStepByCallId.get(block.callId);
          if (step && !attachedCallIds.has(step.callId)) {
            attachedCallIds.add(step.callId);
            matchedSteps.push(step);
          }
        }
      }
      const thinking = thinkingParts.join('');
      const text = textParts.join('');
      const pending = pendingByRunId.get(runId);
      const carriedSteps = pending?.steps ?? [];
      const carriedThinking = pending?.thinkingParts ?? [];
      const resolvedOriginEngine = msg.originEngineType ?? pending?.originEngineType;
      const resolvedHandoffSummary = msg.handoffSummary ?? pending?.handoffSummary;

      if (text.trim().length > 0) {
        pendingByRunId.delete(runId);
        const combinedThinkingParts =
          thinking.length > 0 ? [...carriedThinking, thinking] : carriedThinking;
        const combinedThinking = combinedThinkingParts.join('\n\n');
        const combinedSteps = [...carriedSteps, ...matchedSteps];
        const peerHandoff = resolveLatestPeerHandoff(combinedSteps);
        chatItems.push({
          id: msg.id,
          projectId,
          agentId,
          runId,
          role: 'assistant',
          kind: 'chat',
          turn: msg.turnIndex,
          ...(combinedThinking.length > 0 ? { thinking: combinedThinking } : {}),
          text,
          ...(combinedSteps.length > 0 ? { toolSteps: combinedSteps } : {}),
          ...(modelId !== undefined ? { modelId } : {}),
          ...(resolvedOriginEngine !== undefined ? { originEngineType: resolvedOriginEngine } : {}),
          ...(resolvedHandoffSummary !== undefined ? { handoffSummary: resolvedHandoffSummary } : {}),
          ...(peerHandoff !== undefined ? { peerHandoff } : {}),
          createdAt: pending?.createdAt ?? msg.createdAt
        });
      } else if (matchedSteps.length > 0 || thinking.length > 0) {
        pendingByRunId.set(runId, {
          steps: [...carriedSteps, ...matchedSteps],
          thinkingParts: thinking.length > 0 ? [...carriedThinking, thinking] : carriedThinking,
          lastMessageId: msg.id,
          lastTurn: msg.turnIndex,
          ...(modelId !== undefined
            ? { modelId }
            : pending?.modelId !== undefined
              ? { modelId: pending.modelId }
              : {}),
          ...(resolvedOriginEngine !== undefined ? { originEngineType: resolvedOriginEngine } : {}),
          ...(resolvedHandoffSummary !== undefined ? { handoffSummary: resolvedHandoffSummary } : {}),
          createdAt: pending?.createdAt ?? msg.createdAt
        });
      }
    }
  }

  for (const runId of Array.from(pendingByRunId.keys())) {
    const lastTurn = chatItems.reduce((m, item) => Math.max(m, item.turn), 0) || 1;
    flushPendingAssistantForRun(runId, lastTurn, modelByRunId.get(runId), Date.now());
  }

  const persistedRunIds = new Set<string>();
  for (const entry of storedMessages) {
    const rId = entry.runId ?? inferRunIdFromMessageId(entry.message.id);
    if (rId) {
      persistedRunIds.add(rId);
    }
  }
  for (const [runId, allRunSteps] of toolStepsByRunId.entries()) {
    if (lastRewindSeq > 0 && !persistedRunIds.has(runId)) {
      continue;
    }
    const unattached = allRunSteps.filter((step) => !attachedCallIds.has(step.callId));
    if (unattached.length === 0) {
      continue;
    }
    const existingAssistant = [...chatItems]
      .reverse()
      .find((item) => item.runId === runId && item.role === 'assistant');
    if (existingAssistant) {
      existingAssistant.toolSteps = [...(existingAssistant.toolSteps ?? []), ...unattached];
      const latestHandoff = resolveLatestPeerHandoff(existingAssistant.toolSteps);
      if (latestHandoff) existingAssistant.peerHandoff = latestHandoff;
    } else {
      const lastTurn = chatItems.reduce((m, item) => Math.max(m, item.turn), 0) || 1;
      const runModelId = modelByRunId.get(runId);
      const latestHandoff = resolveLatestPeerHandoff(unattached);
      chatItems.push({
        id: `${runId}_tools_${lastTurn}`,
        projectId,
        agentId,
        runId,
        role: 'assistant',
        kind: 'chat',
        turn: lastTurn,
        text: '',
        toolSteps: unattached,
        ...(runModelId !== undefined ? { modelId: runModelId } : {}),
        ...(latestHandoff !== undefined ? { peerHandoff: latestHandoff } : {}),
        createdAt: unattached[0]?.startedAt ?? Date.now()
      });
    }
  }

  appendTrailingFailedOrAbortedRun(projectId, agentId, agentEvents, chatItems, true);
}

/**
 * Builds a clean, chronologically ordered conversation transcript, inspector turn telemetry,
 * and live pending approvals for `session.getHistory` — hydrating from `session_messages`
 * when present and seamlessly recovering legacy pre-v0.2.7 `event_log` chats when absent.
 */
export function buildAgentHistory(
  deps: HistoryBuilderDeps,
  projectId: string,
  agentId: string,
  options?: {
    limit?: number;
    beforeMessageId?: string;
    livePendingApprovals?: readonly PersistedPendingApproval[];
    livePendingChoices?: readonly UserChoiceRequest[];
    liveAcpHandle?: LiveAcpHandleOverlay;
  }
): SessionGetHistoryRpcResult {
  const latestSeq = deps.events.getLatestEventSeq(projectId);
  let storedMessages = deps.messages.listAgentMessagesWithMeta(agentId);
  if (storedMessages.length > 0) {
    const healed = repairOrphanToolCalls(storedMessages.map((entry) => entry.message));
    if (healed.repairedCount > 0) {
      const savedWriteCount = deps.messages.getLastSessionWriteCount();
      deps.messages.replaceAgentMessages({ projectId, agentId, messages: healed.messages });
      deps.messages.setLastSessionWriteCount(savedWriteCount);
      storedMessages = deps.messages.listAgentMessagesWithMeta(agentId);
    }
  }
  const agentEvents = deps.events.listAgentEvents(projectId, agentId, {
    excludeDeltas: storedMessages.length > 0
  });

  const { inspectorTurns, modelByRunId, lastRewindSeq } = reconstructInspectorTurns(agentEvents);
  const pendingApprovals = resolvePendingApprovalsFromEvents(
    agentEvents,
    lastRewindSeq,
    options?.livePendingApprovals
  );
  const pendingChoices = resolvePendingChoicesFromEvents(
    agentEvents,
    lastRewindSeq,
    options?.livePendingChoices
  );

  const fileAttachmentsByMessageId = new Map<string, readonly ChatFileAttachment[]>();
  const peerOriginByMessageId = new Map<string, PeerOriginMetadata>();
  const referencedPeersByMessageId = new Map<string, readonly ReferencedPeerSnapshot[]>();
  for (const env of agentEvents) {
    if (env.payload.type === 'message.user') {
      if (env.payload.fileAttachments && env.payload.fileAttachments.length > 0) {
        fileAttachmentsByMessageId.set(env.payload.messageId, env.payload.fileAttachments);
      }
      if (env.payload.peerOrigin) {
        peerOriginByMessageId.set(env.payload.messageId, env.payload.peerOrigin);
      }
      if (env.payload.referencedPeers && env.payload.referencedPeers.length > 0) {
        referencedPeersByMessageId.set(env.payload.messageId, env.payload.referencedPeers);
      }
    }
  }
  const checkpointMessageIds = deps.checkpoints.listAgentCheckpointMessageIds(agentId);
  const activePlan = deps.checkpoints.getAgentPlan(agentId);
  const { toolStepsByRunId, toolStepByCallId } = reconstructToolSteps(agentEvents, storedMessages);

  const chatItems: PersistedChatItem[] = [];
  if (storedMessages.length > 0) {
    appendChatItemsFromStoredMessages({
      projectId,
      agentId,
      storedMessages,
      agentEvents,
      modelByRunId,
      lastRewindSeq,
      fileAttachmentsByMessageId,
      peerOriginByMessageId,
      referencedPeersByMessageId,
      checkpointMessageIds,
      toolStepsByRunId,
      toolStepByCallId,
      chatItems
    });
  } else if (agentEvents.length > 0 && lastRewindSeq === 0) {
    chatItems.push(
      ...reconstructLegacyChatItemsFromEvents({ projectId, agentId, agentEvents, toolStepsByRunId })
    );
  } else if (agentEvents.length > 0 && lastRewindSeq > 0) {
    const postRewindEvents = agentEvents.filter((ev) => ev.seq > lastRewindSeq);
    appendTrailingFailedOrAbortedRun(projectId, agentId, postRewindEvents, chatItems, false);
  }

  const paged = slicePaginatedChatItems(chatItems, options?.limit, options?.beforeMessageId);

  let acpHandleState: AcpSessionHandleState | undefined;
  if (deps.agents && deps.engineHandles) {
    const agent = deps.agents.getAgent(agentId);
    const handle =
      agent && agent.engineType !== 'native'
        ? deps.engineHandles.get(agentId, agent.engineType)
        : undefined;
    if (agent && agent.engineType !== 'native' && handle) {
      acpHandleState = toAcpSessionHandleState(agent.engineType, handle, options?.liveAcpHandle);
    }
  }

  return {
    projectId,
    agentId,
    latestSeq,
    messages: paged.messages,
    hasMore: paged.hasMore,
    totalMessageCount: paged.totalMessageCount,
    ...(paged.oldestMessageId !== undefined ? { oldestMessageId: paged.oldestMessageId } : {}),
    inspectorTurns,
    pendingApprovals,
    ...(pendingChoices.length > 0 ? { pendingChoices } : {}),
    ...(activePlan !== undefined ? { activePlan } : {}),
    ...(acpHandleState !== undefined ? { acpHandleState } : {})
  };
}
