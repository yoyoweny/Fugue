import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type {
  CanonicalMessage,
  SessionRewindToMessageRpcParams,
  SessionRewindToMessageRpcResult,
  Tier0AnchorStore
} from '@fugue/protocol';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError
} from '../orchestrator.js';
import { splitUserBlocksAndFileAttachments } from '../store.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import type { ForkRewindServiceDeps } from './types.js';

/**
 * P1-09: Validates that `messageId` exists AND has `role === 'user'` BEFORE aborting any
 * active run or clearing the steering inbox, so invalid rewind requests never disrupt work.
 */
export async function executeRewindToMessage(
  deps: ForkRewindServiceDeps,
  params: SessionRewindToMessageRpcParams
): Promise<SessionRewindToMessageRpcResult> {
  const targetAgentId = params.agentId.trim();
  const targetMessageId = params.messageId.trim();
  if (!targetAgentId || !targetMessageId) {
    throw new OrchestratorValidationError(
      'rewindToMessage requires non-empty agentId and messageId.'
    );
  }

  const { orchestrator, anchors, trace, now } = deps;
  const agent = orchestrator.store.getAgent(targetAgentId);
  if (!agent) {
    throw new OrchestratorNotFoundError(`Agent not found: ${targetAgentId}`);
  }
  if (params.projectId !== undefined && params.projectId !== agent.projectId) {
    throw new CrossProjectIsolationError(
      `Cross-project isolation violation: agent "${targetAgentId}" belongs to project "${agent.projectId}", not "${params.projectId}".`
    );
  }
  const project = orchestrator.store.getProject(agent.projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${agent.projectId}`);
  }

  const session = deps.getOrCreateSession(agent.agentId);

  // 1. PREFLIGHT VALIDATION BEFORE ABORTING ACTIVE WORK OR CLEARING INBOX (P1-09)
  const preflightStored = orchestrator.store.listAgentMessagesWithMeta(agent.agentId);
  const preflightIdx = preflightStored.findIndex((entry) => entry.message.id === targetMessageId);
  let preflightEventUserText: string | undefined;

  if (preflightIdx >= 0) {
    const targetEntry = preflightStored[preflightIdx]!;
    if (targetEntry.message.role !== 'user') {
      throw new OrchestratorValidationError(
        `Message "${targetMessageId}" is not a user message (role="${targetEntry.message.role}"); rewind requires a user message.`
      );
    }
  } else {
    const inMemMatch = session.messages.find((m) => m.id === targetMessageId);
    if (inMemMatch) {
      if (inMemMatch.role !== 'user') {
        throw new OrchestratorValidationError(
          `Message "${targetMessageId}" is not a user message (role="${inMemMatch.role}"); rewind requires a user message.`
        );
      }
    } else {
      const events = orchestrator.store.listAgentEvents(agent.projectId, agent.agentId, {
        excludeDeltas: true
      });
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i];
        if (ev?.payload.type === 'message.user' && ev.payload.messageId === targetMessageId) {
          preflightEventUserText = ev.payload.text;
          break;
        }
      }
      if (preflightEventUserText === undefined) {
        throw new OrchestratorNotFoundError(
          `Message "${targetMessageId}" not found for agent "${targetAgentId}".`
        );
      }
    }
  }

  // 2. Validation passed! Now safely clear queued follow-ups and abort any active run.
  session.inbox.length = 0;
  session.pendingSteeringFollowup = false;
  session.pendingSteeringOptions = undefined;
  if (session.activeRun) {
    await deps.abortAgent({ projectId: agent.projectId, agentId: agent.agentId });
    await deps.waitForAgentIdle(agent.agentId);
  }

  // 3. Re-read canonical SQLite session_messages after active run settled and compute truncation
  const stored = orchestrator.store.listAgentMessagesWithMeta(agent.agentId);
  const targetIdx = stored.findIndex((entry) => entry.message.id === targetMessageId);
  let rewoundText: string;
  let removedCount: number;
  let remainingCanonical: CanonicalMessage[];
  let removedMessageIds: string[] = [];

  // 3a. Optional workspace file restoration from shadow-Git checkpoint BEFORE deleting checkpoint metadata
  let filesRestored: boolean | undefined;
  let restoredFileCount: number | undefined;
  if (params.restoreFiles === true) {
    const checkpoint = orchestrator.store.getMessageCheckpoint(agent.agentId, targetMessageId);
    const checkpointManager = deps.getCheckpointManager?.();
    if (checkpoint && checkpointManager) {
      const effectiveWorkspaceRoot =
        agent.isolationMode === 'git_worktree' && agent.worktreePath
          ? agent.worktreePath
          : project.workspaceRoot;
      const restoreRes = await checkpointManager.restoreCheckpoint({
        projectId: agent.projectId,
        workspaceRoot: effectiveWorkspaceRoot,
        treeHash: checkpoint.treeHash
      });
      filesRestored = restoreRes.restored;
      restoredFileCount = restoreRes.restoredFileCount;
    } else {
      filesRestored = false;
      restoredFileCount = 0;
    }
  }

  if (targetIdx >= 0) {
    const targetEntry = stored[targetIdx]!;
    if (targetEntry.message.role !== 'user') {
      throw new OrchestratorValidationError(
        `Message "${targetMessageId}" is not a user message (role="${targetEntry.message.role}"); rewind requires a user message.`
      );
    }
    rewoundText = splitUserBlocksAndFileAttachments(targetEntry.message.blocks).userText;
    remainingCanonical = stored.slice(0, targetIdx).map((e) => e.message);
    removedMessageIds = stored.slice(targetIdx).map((e) => e.message.id);
    removedCount = stored.length - targetIdx;
  } else {
    rewoundText = preflightEventUserText ?? '';
    remainingCanonical = stored.map((e) => e.message);
    removedMessageIds = [targetMessageId];
    removedCount = 1;
  }

  const maxRemainingTurn = remainingCanonical.reduce(
    (max, msg) => (msg.turnIndex > max ? msg.turnIndex : max),
    0
  );
  orchestrator.store.withTransaction(() => {
    if (targetIdx >= 0) {
      orchestrator.store.truncateAgentMessagesAfter({
        agentId: agent.agentId,
        keepCount: targetIdx
      });
    }
    if (removedMessageIds.length > 0) {
      orchestrator.store.deleteAgentCheckpointsForMessages(agent.agentId, removedMessageIds);
    }
    orchestrator.store.invalidateEngineHandlesAfterTurn(agent.agentId, maxRemainingTurn, now());
  });
  await deps.evictBridgeSessions?.(agent.agentId).catch(() => {});

  session.messages = deps.cloneMessages(remainingCanonical);
  const lastSurvivingOrigin = [...remainingCanonical]
    .reverse()
    .find((m) => m.role === 'assistant' && m.originEngineType !== undefined)?.originEngineType;
  session.lastEngineType = lastSurvivingOrigin === 'direct' ? 'native' : lastSurvivingOrigin;
  session.inbox.length = 0;
  session.pendingSteeringFollowup = false;
  session.pendingSteeringOptions = undefined;
  session.projectionCache.clearSession(agent.agentId);
  session.isolatedProjectionCache?.clearSession(agent.agentId);

  await withStateCardLock(agent.projectId, agent.agentId, async () => {
    const anchorExt = anchors as Tier0AnchorStore & {
      clearGoalAnchor?(projectId: string, sessionId: string): Promise<void>;
      clearStateCard?(projectId: string, sessionId: string): Promise<void>;
      getGoalAnchorPath?(projectId: string, sessionId: string): string;
      getStateCardPath?(projectId: string, sessionId: string): string;
    };
    if (anchorExt.clearStateCard) {
      await anchorExt.clearStateCard(agent.projectId, agent.agentId).catch(() => {});
    } else if (anchorExt.getStateCardPath) {
      await rm(anchorExt.getStateCardPath(agent.projectId, agent.agentId), { force: true }).catch(
        () => {}
      );
    }
    if (remainingCanonical.length === 0) {
      if (anchorExt.clearGoalAnchor) {
        await anchorExt.clearGoalAnchor(agent.projectId, agent.agentId).catch(() => {});
      } else if (anchorExt.getGoalAnchorPath) {
        await rm(anchorExt.getGoalAnchorPath(agent.projectId, agent.agentId), {
          force: true
        }).catch(() => {});
      }
    }
  });

  await orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING');

  const rewindEvent = orchestrator.recordEvent({
    projectId: agent.projectId,
    agentId: agent.agentId,
    runId: `rewind_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    timestamp: now(),
    payload: {
      type: 'session.rewound',
      targetMessageId,
      removedCount,
      remainingCount: remainingCanonical.length
    }
  });
  await trace.appendEvent(rewindEvent).catch(() => {});

  const refreshedHistory = orchestrator.getAgentHistory(agent.projectId, agent.agentId);
  return {
    agentId: agent.agentId,
    projectId: agent.projectId,
    removedCount,
    rewoundText,
    remainingMessages: refreshedHistory.messages,
    ...(filesRestored !== undefined ? { filesRestored } : {}),
    ...(restoredFileCount !== undefined ? { restoredFileCount } : {})
  };
}
