import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { SessionProjectionCache } from '@fugue/core';
import type {
  AgentForkRpcParams,
  AgentInstanceSummary,
  CanonicalMessage,
  ContentBlock,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionRewindToMessageRpcParams,
  SessionRewindToMessageRpcResult,
  Tier0AnchorStore,
  TraceRecorder,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  CrossProjectIsolationError,
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from './orchestrator.js';
import type { WorkspaceCheckpointManager } from './checkpoint-manager.js';
import { splitUserBlocksAndFileAttachments, type StoredSessionMessage } from './store.js';
import type { GitWorktreeManager } from './worktree-manager.js';

export interface RewindableSessionView {
  messages: CanonicalMessage[];
  readonly inbox: CanonicalMessage[];
  readonly projectionCache: SessionProjectionCache;
  pendingSteeringFollowup?: boolean;
  pendingSteeringOptions?: unknown;
  readonly activeRun?: unknown;
}

export interface ForkRewindServiceDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly now: () => number;
  readonly getWorktreeManager: () => GitWorktreeManager | undefined;
  readonly getCheckpointManager?: () => WorkspaceCheckpointManager | undefined;
  readonly getOrCreateSession: (agentId: string) => RewindableSessionView;
  readonly abortAgent: (params: SessionAbortRpcParams) => Promise<SessionAbortRpcResult>;
  readonly waitForAgentIdle: (agentId: string) => Promise<void>;
  readonly cloneMessages: (messages: readonly CanonicalMessage[]) => CanonicalMessage[];
}

function inferRunIdFromMessageId(messageId: string): string | undefined {
  const match = /^(.+?)_msg_(?:user|assistant|tool)_/.exec(messageId);
  return match?.[1];
}

function resolveEntryRunId(entry: StoredSessionMessage): string | undefined {
  return entry.runId ?? inferRunIdFromMessageId(entry.message.id);
}

function resolveStoredMessageIndex(
  stored: readonly StoredSessionMessage[],
  sourceAgentId: string,
  targetId: string
): number {
  const exactIdx = stored.findIndex((entry) => entry.message.id === targetId);
  if (exactIdx >= 0) {
    return exactIdx;
  }

  // Also resolve live-streamed UI IDs (`stream-<agentId>-<runId>-<turn|tools|thinking>`)
  if (targetId.startsWith(`stream-${sourceAgentId}-`)) {
    const remainder = targetId.slice(`stream-${sourceAgentId}-`.length);
    const lastDash = remainder.lastIndexOf('-');
    if (lastDash > 0) {
      const parsedRunId = remainder.slice(0, lastDash);
      const parsedTail = remainder.slice(lastDash + 1);
      const runIndices: number[] = [];
      for (let i = 0; i < stored.length; i += 1) {
        const entry = stored[i];
        if (entry && resolveEntryRunId(entry) === parsedRunId) {
          runIndices.push(i);
        }
      }
      if (runIndices.length > 0) {
        if (/^\d+$/.test(parsedTail)) {
          const targetTurn = Number.parseInt(parsedTail, 10);
          const exactTurnIdx = [...runIndices]
            .reverse()
            .find((idx) => {
              const m = stored[idx]?.message;
              return m?.role === 'assistant' && m.turnIndex === targetTurn;
            });
          if (exactTurnIdx !== undefined) {
            return exactTurnIdx;
          }
          const assistantIndices = runIndices.filter(
            (idx) => stored[idx]?.message.role === 'assistant'
          );
          return (
            assistantIndices[targetTurn - 1] ??
            assistantIndices[assistantIndices.length - 1] ??
            runIndices[runIndices.length - 1]!
          );
        }
        return runIndices[runIndices.length - 1]!;
      }
    }
  }

  return -1;
}

/**
 * Encapsulates conversation rewind (`P1-09`) and canonical multi-turn/worktree fork (`P1-08`)
 * extracted cleanly from `AgentSessionHost` (`QUAL-01`).
 */
export class ForkRewindService {
  private readonly deps: ForkRewindServiceDeps;

  constructor(deps: ForkRewindServiceDeps) {
    this.deps = deps;
  }

  /**
   * P1-09: Validates that `messageId` exists AND has `role === 'user'` BEFORE aborting any
   * active run or clearing the steering inbox, so invalid rewind requests never disrupt work.
   */
  async rewindToMessage(
    params: SessionRewindToMessageRpcParams
  ): Promise<SessionRewindToMessageRpcResult> {
    const targetAgentId = params.agentId.trim();
    const targetMessageId = params.messageId.trim();
    if (!targetAgentId || !targetMessageId) {
      throw new OrchestratorValidationError(
        'rewindToMessage requires non-empty agentId and messageId.'
      );
    }

    const { orchestrator, anchors, trace, now } = this.deps;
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

    const session = this.deps.getOrCreateSession(agent.agentId);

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
      await this.deps.abortAgent({ projectId: agent.projectId, agentId: agent.agentId });
      await this.deps.waitForAgentIdle(agent.agentId);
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
      const checkpointManager = this.deps.getCheckpointManager?.();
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
      orchestrator.store.truncateAgentMessagesAfter({
        agentId: agent.agentId,
        keepCount: targetIdx
      });
    } else {
      rewoundText = preflightEventUserText ?? '';
      remainingCanonical = stored.map((e) => e.message);
      removedMessageIds = [targetMessageId];
      removedCount = 1;
    }

    if (removedMessageIds.length > 0) {
      orchestrator.store.deleteAgentCheckpointsForMessages(agent.agentId, removedMessageIds);
    }

    session.messages = this.deps.cloneMessages(remainingCanonical);
    session.inbox.length = 0;
    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
    session.projectionCache.clearSession(agent.agentId);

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

  /**
   * P1-08: Clones an existing agent into a sibling agent, resolving merged-bubble intermediate
   * assistant IDs through the final assistant turn of that same `runId` (preserving valid
   * `tool_call`/`tool_result` pairs) and creating a fresh sibling `git_worktree` from the
   * source worktree's `HEAD` when the source uses `git_worktree` (never silently falling back
   * to `shared_tree` unless `isolationMode: 'shared_tree'` is explicitly requested).
   */
  async forkAgent(params: AgentForkRpcParams): Promise<AgentInstanceSummary> {
    const sourceAgentId = params.agentId.trim();
    if (!sourceAgentId) {
      throw new OrchestratorValidationError('agent.fork requires a non-empty agentId.');
    }
    const { orchestrator } = this.deps;
    const source = orchestrator.store.getAgent(sourceAgentId);
    if (!source) {
      throw new OrchestratorNotFoundError(`Agent not found: ${sourceAgentId}`);
    }
    const project = orchestrator.store.getProject(source.projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${source.projectId}`);
    }

    const stored = orchestrator.store.listAgentMessagesWithMeta(source.agentId);
    let sliceEnd = stored.length;
    const rawUpTo = params.upToMessageId?.trim();
    const rawLastMsg = params.lastMessageId?.trim();

    if ((rawUpTo && rawUpTo.length > 0) || (rawLastMsg && rawLastMsg.length > 0)) {
      const primaryTarget = rawUpTo && rawUpTo.length > 0 ? rawUpTo : rawLastMsg!;
      let matchedIdx = resolveStoredMessageIndex(stored, source.agentId, primaryTarget);
      if (matchedIdx < 0) {
        throw new OrchestratorNotFoundError(
          `Message "${primaryTarget}" not found for agent "${sourceAgentId}".`
        );
      }

      let explicitLaterMessageProvided = false;
      if (rawLastMsg && rawLastMsg.length > 0 && rawLastMsg !== primaryTarget) {
        const lastIdx = resolveStoredMessageIndex(stored, source.agentId, rawLastMsg);
        if (lastIdx > matchedIdx) {
          matchedIdx = lastIdx;
          explicitLaterMessageProvided = true;
        }
      }

      // P1-08: When UI merged bubbles retain the run's first assistant turn ID, advance through
      // the final assistant message of that same runId (stopping before any new user turn).
      const matchedEntry = stored[matchedIdx];
      if (matchedEntry && matchedEntry.message.role !== 'user' && !explicitLaterMessageProvided) {
        const targetRunId = params.runId?.trim() || resolveEntryRunId(matchedEntry);
        if (targetRunId) {
          let cursor = matchedIdx + 1;
          let lastAssistantInRun = matchedIdx;
          while (cursor < stored.length) {
            const candidate = stored[cursor];
            if (!candidate || candidate.message.role === 'user') {
              break;
            }
            const candidateRunId = resolveEntryRunId(candidate);
            if (candidateRunId !== targetRunId) {
              break;
            }
            if (candidate.message.role === 'assistant') {
              lastAssistantInRun = cursor;
            }
            cursor += 1;
          }
          if (lastAssistantInRun > matchedIdx) {
            matchedIdx = lastAssistantInRun;
          }
        }
      }

      sliceEnd = matchedIdx + 1;

      // Always keep valid tool_call -> tool_result pairs if the boundary turn ended with tool calls
      const boundaryMsg = stored[matchedIdx]?.message;
      if (boundaryMsg?.role === 'assistant') {
        const callIds = new Set<string>();
        for (const b of boundaryMsg.blocks) {
          if (b.type === 'tool_call') {
            callIds.add(b.callId);
          }
        }
        while (callIds.size > 0 && sliceEnd < stored.length) {
          const nextMsg = stored[sliceEnd]?.message;
          if (!nextMsg || nextMsg.role !== 'tool') {
            break;
          }
          const matchesBoundary = nextMsg.blocks.some(
            (b) => b.type === 'tool_result' && callIds.has(b.callId)
          );
          if (!matchesBoundary) {
            break;
          }
          sliceEnd += 1;
        }
      }
    }

    const customName = params.displayName?.trim();
    const cleanedBase =
      source.displayName.replace(/\s*\((?:分支|Fork)\)\s*$/u, '').trim() || source.displayName;
    const defaultSuffix = /[\u4e00-\u9fff]/.test(cleanedBase) ? '(分支)' : '(Fork)';
    const displayName =
      customName && customName.length > 0 ? customName : `${cleanedBase} ${defaultSuffix}`;

    const forkTag = randomUUID().replace(/-/g, '').slice(0, 10);
    const targetIsolationMode: WorkspaceIsolationMode =
      params.isolationMode ?? source.isolationMode;

    let worktreePath: string | undefined;
    let worktreeBranch: string | undefined;
    let baseBranch = source.baseBranch;

    if (targetIsolationMode === 'git_worktree') {
      if (source.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
        throw new OrchestratorValidationError(
          'Standalone chats cannot use git_worktree isolation on fork.'
        );
      }
      const worktreeManager = this.deps.getWorktreeManager();
      if (!worktreeManager) {
        throw new OrchestratorValidationError(
          'Cannot fork git_worktree agent without a configured GitWorktreeManager. Pass isolationMode="shared_tree" explicitly to share the primary workspace.'
        );
      }

      let baseRef = source.worktreeBranch ?? source.baseBranch ?? 'HEAD';
      if (source.worktreePath) {
        try {
          baseRef = await worktreeManager.resolveWorktreeHeadCommit(source.worktreePath);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new OrchestratorValidationError(
            `Cannot fork git_worktree from source worktree "${source.worktreePath}" (${detail}). Pass isolationMode="shared_tree" explicitly if you want to fall back to the shared workspace.`
          );
        }
      }

      try {
        const wt = await worktreeManager.createWorktree({
          projectId: source.projectId,
          workspaceRoot: project.workspaceRoot,
          alias: `fork-${forkTag}`,
          baseRef
        });
        worktreePath = wt.worktreePath;
        worktreeBranch = wt.branchName;
        baseBranch = source.baseBranch ?? source.worktreeBranch ?? baseRef;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new OrchestratorValidationError(
          `Failed to provision sibling git_worktree for forked agent (${detail}). Pass isolationMode="shared_tree" explicitly to share the workspace instead.`
        );
      }
    }

    let forked: AgentInstanceSummary;
    try {
      forked = await orchestrator.createAgent({
        projectId: source.projectId,
        displayName,
        engineType: source.engineType,
        modelId: source.modelId,
        isolationMode: targetIsolationMode,
        ...(baseBranch !== undefined ? { baseBranch } : {}),
        ...(worktreePath !== undefined ? { worktreePath } : {}),
        ...(worktreeBranch !== undefined ? { worktreeBranch } : {}),
        ...(source.reasoningEffort !== undefined
          ? { reasoningEffort: source.reasoningEffort }
          : {}),
        ...(source.permissionMode !== undefined ? { permissionMode: source.permissionMode } : {})
      });
    } catch (err) {
      if (worktreePath) {
        const worktreeManager = this.deps.getWorktreeManager();
        await worktreeManager
          ?.removeWorktree({
            workspaceRoot: project.workspaceRoot,
            worktreePath,
            ...(worktreeBranch ? { branchName: worktreeBranch } : {}),
            force: true,
            deleteBranch: true
          })
          .catch(() => {});
      }
      throw err;
    }

    const clonedMessages: CanonicalMessage[] = stored.slice(0, sliceEnd).map((entry, idx) => ({
      ...structuredClone(entry.message),
      id: `fork_${forkTag}_${idx}_${entry.message.role}`
    }));

    if (clonedMessages.length > 0) {
      orchestrator.store.replaceAgentMessages({
        projectId: forked.projectId,
        agentId: forked.agentId,
        messages: clonedMessages,
        runId: `fork_${forkTag}`,
        modelId: forked.modelId
      });
    }

    return forked;
  }
}
