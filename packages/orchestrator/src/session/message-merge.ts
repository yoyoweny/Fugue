import type { CanonicalMessage } from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import {
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments
} from '../store.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import type { AgentSessionState } from './types.js';

const MESSAGE_ROLE_SORT_RANK: Record<CanonicalMessage['role'], number> = {
  system: 0,
  user: 1,
  assistant: 2,
  tool: 3
};

function isToolResultOnlyMessage(msg: CanonicalMessage): boolean {
  return (
    msg.role === 'tool' ||
    (msg.role === 'user' &&
      msg.blocks.length > 0 &&
      msg.blocks.every((b) => b.type === 'tool_result'))
  );
}

function hasToolCallBlock(msg: CanonicalMessage): boolean {
  return msg.role === 'assistant' && msg.blocks.some((block) => block.type === 'tool_call');
}

export function isTurnAdvancingUserMessage(msg: CanonicalMessage): boolean {
  if (msg.role !== 'user' || isToolResultOnlyMessage(msg)) {
    return false;
  }
  const { userText } = splitUserBlocksAndFileAttachments(msg.blocks);
  return !isInternalSystemUserPromptText(userText);
}

function groupCausalMessages(messages: readonly CanonicalMessage[]): CanonicalMessage[][] {
  // Preserve indivisible causal groups for local tool-call exchanges (`assistant(tool_call)` ->
  // `tool(tool_result)` regardless of timestamp delta, plus same-ms trailing `assistant` answers).
  const groups: CanonicalMessage[][] = [];
  for (const msg of messages) {
    const prevGroup = groups[groups.length - 1];
    const prevMsg = prevGroup?.[prevGroup.length - 1];
    const attachToolResult =
      prevMsg !== undefined &&
      isToolResultOnlyMessage(msg) &&
      (hasToolCallBlock(prevMsg) || isToolResultOnlyMessage(prevMsg));
    const attachSameMsFollowup =
      prevMsg !== undefined &&
      prevMsg.createdAt === msg.createdAt &&
      msg.role === 'assistant' &&
      isToolResultOnlyMessage(prevMsg);
    if ((attachToolResult || attachSameMsFollowup) && prevGroup) {
      prevGroup.push(msg);
    } else {
      groups.push([msg]);
    }
  }
  return groups;
}

function sortAndReindexGroups(groups: CanonicalMessage[][]): CanonicalMessage[] {
  const safeCreatedAt = (ts: number): number => (Number.isFinite(ts) ? ts : 0);
  groups.sort((groupA, groupB) => {
    const a = groupA[0]!;
    const b = groupB[0]!;
    const tsA = safeCreatedAt(a.createdAt);
    const tsB = safeCreatedAt(b.createdAt);
    if (tsA !== tsB) return tsA - tsB;
    const rankDiff = MESSAGE_ROLE_SORT_RANK[a.role] - MESSAGE_ROLE_SORT_RANK[b.role];
    if (rankDiff !== 0) return rankDiff;
    if (a.id === b.id) return 0;
    return a.id > b.id ? 1 : -1;
  });

  let turnCursor = 0;
  return groups.flat().map((msg) => {
    if (isTurnAdvancingUserMessage(msg)) {
      turnCursor += 1;
    } else if (turnCursor === 0) {
      turnCursor = 1;
    }
    return {
      ...msg,
      turnIndex: turnCursor
    };
  });
}

export function mergeConversationMessageSorted(
  currentMessages: readonly CanonicalMessage[],
  incoming: CanonicalMessage
): CanonicalMessage[] {
  const groups = groupCausalMessages(currentMessages);
  groups.push([incoming]);
  return sortAndReindexGroups(groups);
}

export function mergeCanonicalMessagesByIdAndOrder(
  baseMessages: readonly CanonicalMessage[],
  remoteMessages: readonly CanonicalMessage[]
): CanonicalMessage[] {
  if (remoteMessages.length === 0) {
    return cloneCanonicalMessages(baseMessages);
  }
  const existingIds = new Set(baseMessages.map((m) => m.id));
  const missingRemote = remoteMessages.filter((m) => !existingIds.has(m.id));
  if (missingRemote.length === 0) {
    return cloneCanonicalMessages(baseMessages);
  }
  const groups = groupCausalMessages(cloneCanonicalMessages(baseMessages));
  for (const remoteGroup of groupCausalMessages(cloneCanonicalMessages(missingRemote))) {
    groups.push(remoteGroup);
  }
  return sortAndReindexGroups(groups);
}

export function stageRemoteSyncMessagesDuringActiveRun(
  session: AgentSessionState,
  syncedMessages: readonly CanonicalMessage[]
): number {
  const pending = (session.pendingRemoteSyncMessages ??= []);
  const localIds = new Set(session.messages.map((m) => m.id));
  const pendingIds = new Set(pending.map((m) => m.id));
  let added = 0;
  for (const msg of syncedMessages) {
    if (localIds.has(msg.id) || pendingIds.has(msg.id)) continue;
    pending.push(...cloneCanonicalMessages([msg]));
    pendingIds.add(msg.id);
    added += 1;
  }
  return added;
}

export function persistMessagesPreservingPendingRemoteSync(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  projectId: string;
  agentId: string;
  session: AgentSessionState;
  runId?: string;
  modelId?: string;
}): boolean {
  const pending = params.session.pendingRemoteSyncMessages;
  if (!pending || pending.length === 0) return false;
  const merged = mergeCanonicalMessagesByIdAndOrder(params.session.messages, pending);
  params.orchestrator.store.replaceAgentMessages({
    projectId: params.projectId,
    agentId: params.agentId,
    messages: merged,
    ...(params.runId !== undefined ? { runId: params.runId } : {}),
    ...(params.modelId !== undefined ? { modelId: params.modelId } : {})
  });
  return true;
}

export function flushPendingRemoteSyncMessagesIntoSession(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  projectId: string;
  agentId: string;
  session: AgentSessionState;
  runId?: string;
  modelId?: string;
}): boolean {
  const pending = params.session.pendingRemoteSyncMessages;
  if (!pending || pending.length === 0) return false;
  const staged = pending.splice(0, pending.length);
  const merged = mergeCanonicalMessagesByIdAndOrder(params.session.messages, staged);
  params.session.messages = merged;
  params.session.projectionCache.clearSession(params.agentId);
  params.session.isolatedProjectionCache?.clearSession(params.agentId);
  try {
    params.orchestrator.store.replaceAgentMessages({
      projectId: params.projectId,
      agentId: params.agentId,
      messages: merged,
      ...(params.runId !== undefined ? { runId: params.runId } : {}),
      ...(params.modelId !== undefined ? { modelId: params.modelId } : {})
    });
  } catch {
    // Best-effort persistence if agent/project was concurrently deleted.
  }
  return true;
}
