import type {
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember
} from '@fugue/protocol';
import { assertAgentInCollabGroup, normalizeMentionToken } from './collab-service.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type AgentWakeupEvent,
  type OrchestratorServiceDeps,
  type PostBoardMessageParams,
  type PostBoardMessageResult,
  type StallWatchdogPulse
} from './types.js';

const INLINE_MENTION_REGEX = /(?:^|[\s(（【,，;；:：])@([A-Za-z0-9_.-]+)/g;

function extractInlineMentions(content: string): string[] {
  const found: string[] = [];
  INLINE_MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = INLINE_MENTION_REGEX.exec(content);
  while (match !== null) {
    const token = match[1];
    if (token) {
      found.push(token);
    }
    match = INLINE_MENTION_REGEX.exec(content);
  }
  return found;
}

export async function postGroupBoardMessage(
  deps: OrchestratorServiceDeps,
  params: PostBoardMessageParams
): Promise<PostBoardMessageResult> {
  const group = deps.store.getCollabGroup(params.groupId);
  if (!group) {
    throw new OrchestratorNotFoundError(`CollabGroup not found: ${params.groupId}`);
  }

  const content = params.content.trim();
  if (!content) {
    throw new OrchestratorValidationError('Board message content must be non-empty.');
  }

  if (params.authorAgentId !== undefined) {
    assertAgentInCollabGroup(deps.store, group, params.authorAgentId);
  }

  if (params.relatedTaskId !== undefined) {
    const task = deps.store.getTask(params.relatedTaskId);
    if (!task) {
      throw new OrchestratorNotFoundError(`Related task not found: ${params.relatedTaskId}`);
    }
    if (task.groupId !== group.groupId) {
      const taskGroup = deps.store.getCollabGroup(task.groupId);
      if (taskGroup && taskGroup.projectId !== group.projectId) {
        throw new CrossProjectIsolationError(
          `Cross-project isolation violation: relatedTaskId "${params.relatedTaskId}" belongs to another project.`
        );
      }
      throw new OrchestratorValidationError(
        `relatedTaskId "${params.relatedTaskId}" does not belong to group "${group.groupId}".`
      );
    }
  }

  const members = deps.store.listCollabGroupMembers(group.groupId);
  const memberById = new Map<string, CollabGroupMember>();
  const memberByAliasLower = new Map<string, CollabGroupMember>();
  for (const m of members) {
    memberById.set(m.agentId, m);
    memberByAliasLower.set(m.memberAlias.toLowerCase(), m);
  }

  const resolvedTargetMembers: CollabGroupMember[] = [];
  const seenTargetIds = new Set<string>();

  const tryResolveMember = (rawToken: string, strictCrossProject: boolean): void => {
    const token = normalizeMentionToken(rawToken);
    if (!token) {
      return;
    }

    const matched = memberById.get(token) ?? memberByAliasLower.get(token.toLowerCase());
    if (matched) {
      if (!seenTargetIds.has(matched.agentId)) {
        seenTargetIds.add(matched.agentId);
        resolvedTargetMembers.push(matched);
      }
      return;
    }

    if (strictCrossProject) {
      const externalAgent = deps.store.getAgent(token);
      if (externalAgent && externalAgent.projectId !== group.projectId) {
        throw new CrossProjectIsolationError(
          `Cross-project isolation violation: cannot mention or wake agent "${token}" from project "${externalAgent.projectId}" inside project "${group.projectId}".`
        );
      }
    }
  };

  for (const rawMention of params.mentions ?? []) {
    tryResolveMember(rawMention, true);
  }
  for (const inlineMention of extractInlineMentions(content)) {
    tryResolveMember(inlineMention, false);
  }

  const resolvedMentionAgentIds = resolvedTargetMembers.map((m) => m.agentId);
  const now = deps.nowFn();

  const { message, envelope, wakeups } = deps.store.withTransaction(() => {
    const inserted = deps.store.insertBoardMessage({
      groupId: group.groupId,
      authorAgentId: params.authorAgentId,
      mentions: resolvedMentionAgentIds,
      relatedTaskId: params.relatedTaskId,
      content,
      createdAt: now
    });

    const env = deps.store.appendEvent({
      projectId: group.projectId,
      agentId: params.authorAgentId ?? 'user',
      groupId: group.groupId,
      runId: 'orchestrator',
      timestamp: now,
      payload: {
        type: 'collab.board_posted',
        groupId: group.groupId,
        message: inserted
      }
    });

    const pendingWakeups: AgentWakeupEvent[] = [];
    for (const target of resolvedTargetMembers) {
      if (params.authorAgentId && target.agentId === params.authorAgentId) {
        continue;
      }
      pendingWakeups.push({
        reason: 'board_mention',
        projectId: group.projectId,
        groupId: group.groupId,
        targetAgentId: target.agentId,
        targetMemberAlias: target.memberAlias,
        ...(params.authorAgentId ? { triggeredByAgentId: params.authorAgentId } : {}),
        message: inserted,
        summary: `@${target.memberAlias} mentioned on board of "${group.name}" (seq=${inserted.msgSeq}).`,
        timestamp: now
      });
    }

    return { message: inserted, envelope: env, wakeups: pendingWakeups };
  });

  deps.emitEvent(envelope);
  await deps.dispatchWakeups(wakeups);

  return {
    message,
    resolvedMentionAgentIds,
    wakeups
  };
}

export function readGroupUnreadBoardMessages(
  deps: Pick<OrchestratorServiceDeps, 'store'>,
  groupId: string,
  agentId: string,
  advanceCursor = true
): BoardMessage[] {
  const group = deps.store.getCollabGroup(groupId);
  if (!group) {
    throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
  }
  assertAgentInCollabGroup(deps.store, group, agentId);
  return deps.store.readUnreadBoardMessages(groupId, agentId, advanceCursor);
}

export function listGroupBoardMessageHistory(
  deps: Pick<OrchestratorServiceDeps, 'store'>,
  groupId: string,
  options?: { afterSeq?: number; limit?: number }
): BoardMessage[] {
  const group = deps.store.getCollabGroup(groupId);
  if (!group) {
    throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
  }
  return deps.store.listGroupBoardMessages(groupId, options);
}

export async function emitGroupStallWatchdogPulse(
  deps: OrchestratorServiceDeps,
  params: {
    group: CollabGroup;
    leadMember: CollabGroupMember;
    incompleteTasks: BlackboardTask[];
    content: string;
    timestamp: number;
  }
): Promise<StallWatchdogPulse> {
  const { group, leadMember, incompleteTasks, content, timestamp } = params;

  const { boardMessage, envelope, wakeup } = deps.store.withTransaction(() => {
    const inserted = deps.store.insertBoardMessage({
      groupId: group.groupId,
      mentions: [leadMember.agentId],
      content,
      createdAt: timestamp
    });

    const env = deps.store.appendEvent({
      projectId: group.projectId,
      agentId: 'system:stall_watchdog',
      groupId: group.groupId,
      runId: 'stall_watchdog',
      timestamp,
      payload: {
        type: 'collab.board_posted',
        groupId: group.groupId,
        message: inserted
      }
    });

    const pulseWakeup: AgentWakeupEvent = {
      reason: 'stall_watchdog',
      projectId: group.projectId,
      groupId: group.groupId,
      targetAgentId: leadMember.agentId,
      targetMemberAlias: leadMember.memberAlias,
      message: inserted,
      pendingTasks: incompleteTasks,
      summary: `StallWatchdog pulse for "${group.name}": all members WAITING with ${incompleteTasks.length} incomplete task(s).`,
      timestamp
    };

    return { boardMessage: inserted, envelope: env, wakeup: pulseWakeup };
  });

  deps.emitEvent(envelope);
  await deps.dispatchWakeups([wakeup]);

  return {
    projectId: group.projectId,
    groupId: group.groupId,
    groupName: group.name,
    leadAgentId: leadMember.agentId,
    incompleteTasks,
    boardMessage,
    wakeup
  };
}
