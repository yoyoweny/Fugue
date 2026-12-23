import { randomUUID } from 'node:crypto';
import type { AgentInstanceSummary, PeerOriginMetadata, ProjectWorkspace } from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import { OrchestratorNotFoundError, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { PeerMessageDeliveryParams, PeerMessageDeliveryResult } from '../peer-tools.js';
import { extractCorrelatedPeerReply, raceWithActiveWorkBudget } from './peer-budget.js';
import type { ActiveRunState, AgentSessionState, LaunchRunParams } from './types.js';

export interface PeerMessengerDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly interactions: InteractionRegistry;
  readonly peerDispatchQueues: Map<string, Promise<unknown>>;
  readonly activePeerDepthByAgent: Map<string, number>;
  readonly activePeerAncestorsByAgent?: Map<string, ReadonlySet<string>>;
  readonly isClosed: () => boolean;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly waitForAgentIdle: (agentId: string) => Promise<void>;
  readonly launchRun: (
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    params: LaunchRunParams
  ) => ActiveRunState;
  readonly onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;
}

/**
 * Contracts L400: Delivers a peer-to-peer message correlated strictly to its own dedicated
 * `runId` / turn via a per-target FIFO dispatch queue so concurrent senders messaging the
 * same peer never mix replies or coalesce prompts.
 */
export async function deliverPeerMessage(
  deps: PeerMessengerDeps,
  params: PeerMessageDeliveryParams
): Promise<PeerMessageDeliveryResult> {
  const targetAgent = deps.orchestrator.store.getAgent(params.targetAgentId);
  if (!targetAgent) {
    throw new OrchestratorNotFoundError(`Target peer agent not found: ${params.targetAgentId}`);
  }
  const targetProject = deps.orchestrator.store.getProject(targetAgent.projectId);
  if (!targetProject) {
    throw new OrchestratorNotFoundError(`Target peer project not found: ${targetAgent.projectId}`);
  }

  const senderAgent = deps.orchestrator.store.getAgent(params.senderAgentId);
  const peerOrigin: PeerOriginMetadata = {
    senderAgentId: params.senderAgentId,
    senderDisplayName: params.senderName,
    senderEngineType: params.senderEngineType ?? senderAgent?.engineType ?? 'native',
    ...(params.senderProjectId !== undefined
      ? { senderProjectId: params.senderProjectId }
      : senderAgent?.projectId !== undefined
        ? { senderProjectId: senderAgent.projectId }
        : {})
  };
  const formattedPrompt = `[来自协作 Agent「${params.senderName}」(${params.senderAgentId}) 的消息]\n\n${params.message}`;
  const peerMsgId = `peer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const correlatedRunId = `run_peer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

  const prevQueue = deps.peerDispatchQueues.get(targetAgent.agentId) ?? Promise.resolve();
  const targetSession = deps.getOrCreateSession(targetAgent.agentId);
  const wasInitiallyBusy =
    Boolean(targetSession.activeRun) || deps.peerDispatchQueues.has(targetAgent.agentId);

  if (!params.waitForReply) {
    const asyncTask = prevQueue
      .catch(() => {})
      .then(async () => {
        if (deps.isClosed() || params.signal?.aborted) return;
        await deps.waitForAgentIdle(targetAgent.agentId);
        if (deps.isClosed() || params.signal?.aborted) return;
        const latestAgent = deps.orchestrator.store.getAgent(targetAgent.agentId);
        if (!latestAgent) return;
        const prevDepth = deps.activePeerDepthByAgent.get(targetAgent.agentId);
        deps.activePeerDepthByAgent.set(targetAgent.agentId, params.nextDepth);
        try {
          const active = deps.launchRun(targetProject, latestAgent, {
            projectId: targetProject.projectId,
            agentId: latestAgent.agentId,
            runId: correlatedRunId,
            prompt: formattedPrompt,
            clientMessageId: peerMsgId,
            userMessageSource: 'wakeup',
            peerOrigin
          });
          await active.promise.catch((err) => {
            deps.onRunError?.(err, {
              projectId: targetProject.projectId,
              agentId: latestAgent.agentId,
              runId: active.runId
            });
          });
        } finally {
          if (prevDepth === undefined) {
            deps.activePeerDepthByAgent.delete(targetAgent.agentId);
          } else {
            deps.activePeerDepthByAgent.set(targetAgent.agentId, prevDepth);
          }
        }
      });

    const trackedAsync = asyncTask.finally(() => {
      if (deps.peerDispatchQueues.get(targetAgent.agentId) === trackedAsync) {
        deps.peerDispatchQueues.delete(targetAgent.agentId);
      }
    });
    deps.peerDispatchQueues.set(targetAgent.agentId, trackedAsync);

    return {
      delivered: true,
      async: true,
      targetAgentId: targetAgent.agentId,
      targetName: targetAgent.displayName,
      runId: correlatedRunId,
      ...(wasInitiallyBusy ? { queued: true } : {})
    };
  }

  const senderAncestors = deps.activePeerAncestorsByAgent?.get(params.senderAgentId);
  if (senderAncestors?.has(targetAgent.agentId)) {
    return {
      delivered: false,
      targetAgentId: targetAgent.agentId,
      targetName: targetAgent.displayName,
      runId: correlatedRunId,
      status: 'failed',
      note: `Peer communication cycle detected: "${params.senderName}" cannot synchronously message "${targetAgent.displayName}" while "${targetAgent.displayName}" is already waiting for a reply. Respond directly instead, or pass waitForReply: false.`
    };
  }

  let slotReleased = false;
  let releaseTurnSlot!: () => void;
  const turnSlotDone = new Promise<void>((resolve) => {
    releaseTurnSlot = () => {
      if (!slotReleased) {
        slotReleased = true;
        resolve();
      }
    };
  });
  const nextQueueTail = prevQueue.catch(() => {}).then(() => turnSlotDone);
  const trackedTail = nextQueueTail.finally(() => {
    if (deps.peerDispatchQueues.get(targetAgent.agentId) === trackedTail) {
      deps.peerDispatchQueues.delete(targetAgent.agentId);
    }
  });
  deps.peerDispatchQueues.set(targetAgent.agentId, trackedTail);

  let handedOffSlotToBackgroundRun = false;
  try {
    const queueWaitOutcome = await raceWithActiveWorkBudget({
      orchestrator: deps.orchestrator,
      interactions: deps.interactions,
      targetAgentId: targetAgent.agentId,
      signal: params.signal,
      initialBudgetMs: params.timeoutMs,
      work: async () => {
        await prevQueue.catch(() => {});
        await deps.waitForAgentIdle(targetAgent.agentId);
      }
    });

    if (queueWaitOutcome.kind !== 'done') {
      return {
        delivered: false,
        targetAgentId: targetAgent.agentId,
        targetName: targetAgent.displayName,
        runId: correlatedRunId,
        reply: '',
        status: queueWaitOutcome.kind
      };
    }

    const latestAgent = deps.orchestrator.store.getAgent(targetAgent.agentId);
    if (!latestAgent) {
      throw new OrchestratorNotFoundError(`Target peer agent deleted: ${targetAgent.agentId}`);
    }

    const prevDepth = deps.activePeerDepthByAgent.get(targetAgent.agentId);
    const prevAncestors = deps.activePeerAncestorsByAgent?.get(targetAgent.agentId);
    const nextAncestors = new Set<string>(senderAncestors ?? []);
    nextAncestors.add(params.senderAgentId);
    deps.activePeerDepthByAgent.set(targetAgent.agentId, params.nextDepth);
    deps.activePeerAncestorsByAgent?.set(targetAgent.agentId, nextAncestors);

    let lastFinishStatus: 'completed' | 'aborted' | 'failed' = 'completed';
    let lastFinishError: string | undefined;
    const unsubscribe = deps.orchestrator.onEvent((env) => {
      if (env.runId !== correlatedRunId || env.agentId !== targetAgent.agentId) return;
      if (env.payload.type === 'run.finished') {
        lastFinishStatus = env.payload.status;
        lastFinishError = env.payload.error;
      }
    });

    let activeRun: ActiveRunState;
    try {
      activeRun = deps.launchRun(targetProject, latestAgent, {
        projectId: targetProject.projectId,
        agentId: latestAgent.agentId,
        runId: correlatedRunId,
        prompt: formattedPrompt,
        clientMessageId: peerMsgId,
        userMessageSource: 'wakeup',
        peerOrigin
      });
    } catch (launchErr) {
      unsubscribe();
      if (prevDepth === undefined) {
        deps.activePeerDepthByAgent.delete(targetAgent.agentId);
      } else {
        deps.activePeerDepthByAgent.set(targetAgent.agentId, prevDepth);
      }
      if (prevAncestors === undefined) {
        deps.activePeerAncestorsByAgent?.delete(targetAgent.agentId);
      } else {
        deps.activePeerAncestorsByAgent?.set(targetAgent.agentId, prevAncestors);
      }
      throw launchErr;
    }

    handedOffSlotToBackgroundRun = true;
    const settleBackgroundSlot = activeRun.promise
      .catch((err) => {
        deps.onRunError?.(err, {
          projectId: targetProject.projectId,
          agentId: latestAgent.agentId,
          runId: activeRun.runId
        });
      })
      .finally(() => {
        unsubscribe();
        if (prevDepth === undefined) {
          deps.activePeerDepthByAgent.delete(targetAgent.agentId);
        } else {
          deps.activePeerDepthByAgent.set(targetAgent.agentId, prevDepth);
        }
        if (prevAncestors === undefined) {
          deps.activePeerAncestorsByAgent?.delete(targetAgent.agentId);
        } else {
          deps.activePeerAncestorsByAgent?.set(targetAgent.agentId, prevAncestors);
        }
        releaseTurnSlot();
      });

    const runOutcome = await raceWithActiveWorkBudget({
      orchestrator: deps.orchestrator,
      interactions: deps.interactions,
      targetAgentId: targetAgent.agentId,
      signal: params.signal,
      initialBudgetMs: Math.max(1, queueWaitOutcome.remainingMs),
      work: () => activeRun.promise
    });

    if (runOutcome.kind !== 'done') {
      return {
        delivered: true,
        async: true,
        status: 'still_running',
        targetAgentId: targetAgent.agentId,
        targetName: targetAgent.displayName,
        runId: correlatedRunId,
        note: 'Target peer agent received the message and is actively working on it in the background (or awaiting user approval). Do NOT resend duplicate tasks; inspect later with read_peer_context if needed.'
      };
    }

    await settleBackgroundSlot;
    const reply = extractCorrelatedPeerReply({
      runMessages: runOutcome.value.messages,
      peerMsgId,
      formattedPrompt,
      lastFinishError
    });

    return {
      delivered: true,
      targetAgentId: targetAgent.agentId,
      targetName: targetAgent.displayName,
      runId: correlatedRunId,
      reply,
      status: lastFinishStatus
    };
  } finally {
    if (!handedOffSlotToBackgroundRun) {
      releaseTurnSlot();
    }
  }
}
