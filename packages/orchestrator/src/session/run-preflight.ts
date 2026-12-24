import type {
  AgentInstanceSummary,
  AgentPlanSnapshot,
  CanonicalMessage,
  ContentBlock,
  ProjectWorkspace,
  ReferencedPeerSnapshot,
  TraceRecorder
} from '@fugue/protocol';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  healInterruptedToolCalls,
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments
} from '../store.js';
import { buildUserContentBlocksForHost, cloneCanonicalMessages } from './message-helpers.js';
import { persistMessagesPreservingPendingRemoteSync } from './message-merge.js';
import { resolveReferencedPeerAgents, toReferencedPeerSnapshots } from './peer-context-injection.js';
import type { AgentSessionState, LaunchRunParams, RunContext } from './types.js';

export interface PreflightMessageState {
  priorCanonicalMessages: CanonicalMessage[];
  prePersistedUserMessageId?: string;
  referencedPeers?: ReferencedPeerSnapshot[];
}

/**
 * Heals any interrupted tool calls, strips dangling failed user prompts, collapses
 * identical retry tails, and pre-persists the incoming user turn before model init.
 */
export function prepareAndPrePersistUserTurn(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  session: AgentSessionState;
  runId: string;
  launchParams: LaunchRunParams;
  nowFn: () => number;
}): PreflightMessageState {
  const { orchestrator, project, agent, session, runId, launchParams, nowFn } = params;

  if (session.messages.length > 0) {
    const healed = healInterruptedToolCalls(session.messages);
    if (healed.repairedCount > 0) {
      session.messages = healed.messages;
      try {
        orchestrator.store.replaceAgentMessages({
          projectId: project.projectId,
          agentId: agent.agentId,
          messages: session.messages
        });
      } catch {
        // Best-effort self-healing persistence
      }
    }
  }

  if (session.danglingFailedUserMessageId) {
    const lastMsg = session.messages[session.messages.length - 1];
    if (lastMsg && lastMsg.id === session.danglingFailedUserMessageId && lastMsg.role === 'user') {
      session.messages.pop();
      try {
        orchestrator.store.truncateAgentMessagesAfter({
          agentId: agent.agentId,
          keepCount: session.messages.length
        });
      } catch {
        // Best-effort cleanup
      }
    }
    session.danglingFailedUserMessageId = undefined;
  }

  let reusedTrailingUserId: string | undefined;
  let collapsedTrailingUserCount = 0;
  if (
    (launchParams.userMessageSource ?? 'user') === 'user' &&
    !isInternalSystemUserPromptText(launchParams.prompt)
  ) {
    const incomingText = launchParams.prompt.trim();
    const incomingImages = launchParams.attachments ?? [];
    const incomingFiles = launchParams.fileAttachments ?? [];
    while (session.messages.length > 0) {
      const tailMsg = session.messages[session.messages.length - 1];
      if (!tailMsg || tailMsg.role !== 'user') break;
      const { userText: rawTailUserText, parsedAttachments: tailFiles } =
        splitUserBlocksAndFileAttachments(tailMsg.blocks);
      const tailText = rawTailUserText.trim();
      if (isInternalSystemUserPromptText(tailText) || tailText !== incomingText) break;
      const tailImages = tailMsg.blocks.filter(
        (b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image'
      );
      const sameImages =
        tailImages.length === incomingImages.length &&
        tailImages.every((img, idx) => img.dataBase64 === incomingImages[idx]?.dataBase64);
      const sameFiles =
        tailFiles.length === incomingFiles.length &&
        tailFiles.every(
          (f, idx) =>
            f.fileName === incomingFiles[idx]?.fileName &&
            f.textContent === incomingFiles[idx]?.textContent
        );
      if (!sameImages || !sameFiles) break;
      session.messages.pop();
      reusedTrailingUserId = reusedTrailingUserId ?? tailMsg.id;
      collapsedTrailingUserCount += 1;
    }
  }

  const priorCanonicalMessages = cloneCanonicalMessages(session.messages);
  let prePersistedUserMessageId: string | undefined;
  const resolvedPeers =
    launchParams.referencedPeers && launchParams.referencedPeers.length > 0
      ? launchParams.referencedPeers
      : toReferencedPeerSnapshots(
          resolveReferencedPeerAgents({
            orchestrator,
            projectId: project.projectId,
            callerAgentId: agent.agentId,
            prompt: launchParams.prompt,
            ...(launchParams.referencedPeerAgentIds !== undefined
              ? { referencedPeerAgentIds: launchParams.referencedPeerAgentIds }
              : {})
          }),
          orchestrator
        );
  const referencedPeers = resolvedPeers.length > 0 ? resolvedPeers : undefined;

  if ((launchParams.userMessageSource ?? 'user') === 'user' || launchParams.peerOrigin !== undefined) {
    const nextTurn =
      priorCanonicalMessages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
    prePersistedUserMessageId =
      launchParams.clientMessageId?.trim() || reusedTrailingUserId || `${runId}_msg_user_${nextTurn}`;
    const prePersistedUserMsg: CanonicalMessage = {
      id: prePersistedUserMessageId,
      role: 'user',
      turnIndex: nextTurn,
      blocks: buildUserContentBlocksForHost(
        launchParams.prompt,
        launchParams.attachments,
        launchParams.fileAttachments
      ),
      createdAt: nowFn(),
      ...(launchParams.peerOrigin !== undefined ? { peerOrigin: launchParams.peerOrigin } : {}),
      ...(referencedPeers !== undefined ? { referencedPeers } : {})
    };
    try {
      orchestrator.store.appendOrUpdateAgentMessages({
        projectId: project.projectId,
        agentId: agent.agentId,
        startIndex: priorCanonicalMessages.length,
        messages: [prePersistedUserMsg],
        runId,
        modelId: agent.modelId
      });
      if (collapsedTrailingUserCount > 1 || launchParams.suppressUserMessageEvent) {
        orchestrator.store.truncateAgentMessagesAfter({
          agentId: agent.agentId,
          keepCount: priorCanonicalMessages.length + 1
        });
      }
    } catch {
      // Best-effort pre-flight persistence
    }
  }

  return {
    priorCanonicalMessages,
    ...(prePersistedUserMessageId !== undefined ? { prePersistedUserMessageId } : {}),
    ...(referencedPeers !== undefined ? { referencedPeers } : {})
  };
}

export async function runPreTurnWorkspaceHooks(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  trace: TraceRecorder;
  checkpointManager?: WorkspaceCheckpointManager;
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  runId: string;
  groupId?: string;
  effectiveSource: 'user' | 'wakeup' | 'system';
  effectiveWorkspaceRoot: string;
  prePersistedUserMessageId?: string;
  prompt: string;
  nowFn: () => number;
}): Promise<void> {
  const {
    orchestrator,
    trace,
    checkpointManager,
    project,
    agent,
    runId,
    groupId,
    effectiveSource,
    effectiveWorkspaceRoot,
    prePersistedUserMessageId,
    prompt,
    nowFn
  } = params;

  if (
    effectiveSource === 'user' &&
    prePersistedUserMessageId &&
    checkpointManager &&
    project.projectId !== GENERAL_WORKSPACE_PROJECT_ID
  ) {
    const captured = await checkpointManager
      .captureCheckpoint({
        projectId: project.projectId,
        agentId: agent.agentId,
        messageId: prePersistedUserMessageId,
        workspaceRoot: effectiveWorkspaceRoot,
        now: nowFn()
      })
      .catch(() => null);
    if (captured) {
      try {
        orchestrator.store.upsertMessageCheckpoint(captured);
      } catch {
        // Best-effort checkpoint metadata persistence
      }
    }
  }

  if (effectiveSource === 'user' && !/^\/plan(?:\s|$)/i.test(prompt)) {
    const existingPlan = orchestrator.store.getAgentPlan(agent.agentId);
    if (existingPlan?.awaitingApproval) {
      const approvedPlan: AgentPlanSnapshot = {
        ...existingPlan,
        awaitingApproval: false,
        updatedAt: nowFn()
      };
      try {
        orchestrator.store.upsertAgentPlan(project.projectId, approvedPlan);
        const planEv = orchestrator.recordEvent({
          projectId: project.projectId,
          agentId: agent.agentId,
          runId,
          ...(groupId !== undefined ? { groupId } : {}),
          timestamp: approvedPlan.updatedAt,
          payload: {
            type: 'plan.updated',
            plan: approvedPlan
          }
        });
        await trace.appendEvent(planEv).catch(() => {});
      } catch {
        // Best-effort plan transition
      }
    }
  }
}

export async function recordRunFailureFallback(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  trace: TraceRecorder;
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  session: AgentSessionState;
  runId: string;
  groupId?: string;
  controller: AbortController;
  launchParams: LaunchRunParams;
  context?: RunContext;
  priorCanonicalMessages: CanonicalMessage[];
  prePersistedUserMessageId?: string;
  err: unknown;
  nowFn: () => number;
}): Promise<void> {
  const {
    orchestrator,
    trace,
    project,
    agent,
    session,
    runId,
    groupId,
    controller,
    launchParams,
    context,
    priorCanonicalMessages,
    prePersistedUserMessageId,
    err,
    nowFn
  } = params;

  const errorMessage = err instanceof Error ? err.message : String(err);
  try {
    const suppressFailureUserEvent =
      context?.suppressUserMessageEvent === true ||
      launchParams.suppressUserMessageEvent === true ||
      launchParams.userMessageSource === 'system';
    if (prePersistedUserMessageId && session.messages.length <= priorCanonicalMessages.length) {
      session.messages = [...priorCanonicalMessages];
      session.danglingFailedUserMessageId = undefined;
      try {
        if (
          !persistMessagesPreservingPendingRemoteSync({
            orchestrator,
            projectId: project.projectId,
            agentId: agent.agentId,
            session,
            runId,
            modelId: agent.modelId
          })
        ) {
          orchestrator.store.truncateAgentMessagesAfter({
            agentId: agent.agentId,
            keepCount: priorCanonicalMessages.length
          });
        }
      } catch {
        // Best-effort rollback of pre-persisted user slot on pre-init failure/abort
      }
    }
    if (!controller.signal.aborted && !context?.userMessageRecorded) {
      const turn = priorCanonicalMessages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
      const userMsgId =
        prePersistedUserMessageId ||
        launchParams.clientMessageId?.trim() ||
        `${runId}_msg_user_${turn}`;
      if (!suppressFailureUserEvent) {
        const recordedSource: 'user' | 'wakeup' =
          launchParams.userMessageSource === 'wakeup' ? 'wakeup' : 'user';
        const userEvent = orchestrator.recordEvent({
          projectId: project.projectId,
          agentId: agent.agentId,
          runId,
          ...(groupId !== undefined ? { groupId } : {}),
          timestamp: nowFn(),
          payload: {
            type: 'message.user',
            messageId: userMsgId,
            turn,
            text: launchParams.prompt,
            source: recordedSource,
            localFailedRollback: true,
            ...(launchParams.peerOrigin !== undefined ? { peerOrigin: launchParams.peerOrigin } : {}),
            ...(context?.referencedPeers && context.referencedPeers.length > 0
              ? { referencedPeers: context.referencedPeers.map((p) => ({ ...p })) }
              : launchParams.referencedPeers && launchParams.referencedPeers.length > 0
                ? { referencedPeers: launchParams.referencedPeers.map((p) => ({ ...p })) }
                : {}),
            ...(launchParams.attachments && launchParams.attachments.length > 0
              ? { attachments: launchParams.attachments.map((a) => ({ ...a })) }
              : {}),
            ...(launchParams.fileAttachments && launchParams.fileAttachments.length > 0
              ? { fileAttachments: launchParams.fileAttachments.map((f) => ({ ...f })) }
              : {})
          }
        });
        await trace.appendEvent(userEvent).catch(() => {});
      }
    }
    const failureEvent = orchestrator.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      ...(groupId !== undefined ? { groupId } : {}),
      timestamp: nowFn(),
      payload: {
        type: 'run.finished',
        status: controller.signal.aborted ? 'aborted' : 'failed',
        totalUsage: {
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0
        },
        ...(controller.signal.aborted ? {} : { error: errorMessage })
      }
    });
    await trace.appendEvent(failureEvent).catch(() => {});
  } catch {
    // Best-effort failure broadcast when project/agent was already deleted.
  }
  await orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch((stateErr) => {
    if (!(stateErr instanceof OrchestratorNotFoundError)) {
      throw stateErr;
    }
  });
}
