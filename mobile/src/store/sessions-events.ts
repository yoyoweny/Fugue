import type {
  AgentInstanceSummary,
  EventEnvelope,
  PersistedToolStep,
  UserChoiceRequest
} from '@fugue/protocol';
import {
  buildInteractionScopedKey,
  extractArtifactsFromMarkdown,
  summarizeDiffCounts
} from '../core/mobile-helpers';
import type {
  MobileChatMessage,
  MobileDiffEntry,
  PendingToolApproval
} from '../core/mobile-types';
import { mirrorHostAgentToUnifiedThread } from './host-thread-bridge';
import { createEmptyHostCache } from './selectors';
import type { MobileStoreInternals } from './types';

function findOrCreateStreamingAssistantMessage(
  messages: MobileChatMessage[],
  projectId: string,
  agentId: string,
  runId: string,
  timestamp: number
): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (m.role === 'assistant' && m.runId === runId) {
      return i;
    }
  }
  const created: MobileChatMessage = {
    id: `stream-${agentId}-${runId}-1`,
    projectId,
    agentId,
    runId,
    role: 'assistant',
    turn: 1,
    text: '',
    streaming: true,
    startedAt: timestamp,
    createdAt: timestamp
  };
  messages.push(created);
  return messages.length - 1;
}

export function ingestStoreRemoteEvent(
  store: MobileStoreInternals,
  sourceDeviceId: string,
  envelope: EventEnvelope
): void {
  const cache =
    store.snapshot.hostWorkspaces[sourceDeviceId] ?? createEmptyHostCache(sourceDeviceId);
  const { projectId, agentId, runId, payload, timestamp } = envelope;

  let messages = [...(cache.messagesByAgent[agentId] ?? [])];
  let approvals = [...(cache.pendingApprovalsByAgent[agentId] ?? [])];
  let choices = [...(cache.pendingChoicesByAgent[agentId] ?? [])];
  let activePlan = cache.activePlanByAgent[agentId];
  let activeSwarm = cache.activeSwarmByAgent[agentId];
  let diffs = [...(cache.diffsByAgent[agentId] ?? [])];
  let artifacts = [...(cache.artifactsByAgent[agentId] ?? [])];
  let agentsForProject = [...(cache.agentsByProject[projectId] ?? [])];

  const setLifecycle = (state: AgentInstanceSummary['lifecycleState']): void => {
    agentsForProject = agentsForProject.map((a) =>
      a.agentId === agentId ? { ...a, lifecycleState: state } : a
    );
  };

  const targetKey = `host:${sourceDeviceId}:${projectId}:${agentId}`;
  const isCurrentlyViewing = store.getActiveTargetKey() === targetKey;
  let shouldBumpUnread = false;
  let runFinishedNaturally = false;

  switch (payload.type) {
    case 'run.started': {
      setLifecycle('WORKING');
      break;
    }
    case 'run.paused': {
      setLifecycle(payload.reason === 'approval_pending' ? 'AWAITING_APPROVAL' : 'PAUSED');
      break;
    }
    case 'run.finished': {
      setLifecycle('WAITING');
      runFinishedNaturally = payload.status !== 'aborted';
      messages = messages.map((m) =>
        m.runId === runId && m.streaming
          ? {
              ...m,
              streaming: false,
              completedAt: timestamp,
              ...(m.durationMs === undefined && m.startedAt !== undefined
                ? { durationMs: Math.max(0, timestamp - m.startedAt) }
                : {}),
              usage: payload.totalUsage ?? m.usage,
              ...(payload.status === 'failed'
                ? { kind: 'error', errorDetail: payload.error }
                : payload.status === 'aborted'
                  ? { kind: 'aborted' }
                  : {})
            }
          : m
      );
      if (!isCurrentlyViewing) shouldBumpUnread = true;
      break;
    }
    case 'turn.llm_response': {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const prev = messages[i]!;
        if (prev.role === 'assistant' && prev.runId === runId) {
          messages[i] = {
            ...prev,
            usage: payload.usage,
            durationMs: (prev.durationMs ?? 0) + payload.totalLatencyMs
          };
          break;
        }
      }
      break;
    }
    case 'message.user': {
      const optimisticIdx = messages.findIndex(
        (m) =>
          m.id === payload.messageId ||
          (m.optimistic && m.role === 'user' && m.text === payload.text)
      );
      const canonicalUserMsg: MobileChatMessage = {
        id: payload.messageId,
        projectId,
        agentId,
        runId,
        role: 'user',
        turn: payload.turn,
        text: payload.text,
        ...(payload.attachments ? { attachments: [...payload.attachments] } : {}),
        ...(payload.fileAttachments ? { fileAttachments: [...payload.fileAttachments] } : {}),
        createdAt: timestamp
      };
      if (optimisticIdx >= 0) {
        messages[optimisticIdx] = canonicalUserMsg;
      } else {
        messages.push(canonicalUserMsg);
      }
      break;
    }
    case 'message.delta': {
      setLifecycle('WORKING');
      const streamId = `stream-${agentId}-${runId}-${payload.turn}`;
      const existingIdx = messages.findIndex((m) => m.id === streamId);
      if (existingIdx >= 0) {
        const prev = messages[existingIdx]!;
        const nextText = payload.channel === 'text' ? prev.text + payload.delta : prev.text;
        const nextThinking =
          payload.channel === 'thinking'
            ? (prev.thinking ?? '') + payload.delta
            : prev.thinking;
        const thinkingDurationMs =
          payload.channel === 'text' &&
          prev.thinking &&
          prev.thinkingDurationMs === undefined &&
          prev.startedAt !== undefined
            ? Math.max(0, timestamp - prev.startedAt)
            : prev.thinkingDurationMs;
        messages[existingIdx] = {
          ...prev,
          text: nextText,
          ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
          ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
          streaming: true
        };
        if (payload.channel === 'text') {
          const extracted = extractArtifactsFromMarkdown(nextText, streamId, timestamp);
          artifacts = [...artifacts.filter((a) => a.messageId !== streamId), ...extracted];
        }
      } else {
        const nextText = payload.channel === 'text' ? payload.delta : '';
        const nextThinking = payload.channel === 'thinking' ? payload.delta : undefined;
        messages.push({
          id: streamId,
          projectId,
          agentId,
          runId,
          role: 'assistant',
          turn: payload.turn,
          text: nextText,
          ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
          streaming: true,
          startedAt: timestamp,
          createdAt: timestamp
        });
        if (nextText) {
          const extracted = extractArtifactsFromMarkdown(nextText, streamId, timestamp);
          artifacts = [...artifacts, ...extracted];
        }
      }
      break;
    }
    case 'tool.started': {
      const step: PersistedToolStep = {
        callId: payload.callId,
        toolName: payload.toolName,
        args: payload.args,
        status: 'running',
        startedAt: timestamp
      };
      const lastAssistantIdx = findOrCreateStreamingAssistantMessage(
        messages, projectId, agentId, runId, timestamp
      );
      const target = messages[lastAssistantIdx]!;
      const prevSteps = target.toolSteps ?? [];
      messages[lastAssistantIdx] = {
        ...target,
        toolSteps: [...prevSteps.filter((s) => s.callId !== payload.callId), step]
      };
      break;
    }
    case 'tool.finished': {
      const lastAssistantIdx = findOrCreateStreamingAssistantMessage(
        messages, projectId, agentId, runId, timestamp
      );
      const target = messages[lastAssistantIdx]!;
      const prevSteps = target.toolSteps ?? [];
      const existingStep = prevSteps.find((s) => s.callId === payload.callId);
      const updatedStep: PersistedToolStep = {
        callId: payload.callId,
        toolName: payload.toolName,
        args: existingStep?.args ?? {},
        status: payload.ok ? 'completed' : 'failed',
        ok: payload.ok,
        outputPreview: payload.outputPreview,
        durationMs: payload.durationMs,
        ...(payload.filePath ? { filePath: payload.filePath } : {}),
        ...(payload.diffPreview ? { diffPreview: payload.diffPreview } : {}),
        startedAt: existingStep?.startedAt ?? timestamp - payload.durationMs,
        finishedAt: timestamp
      };

      let nextDiffIds = target.diffIds;
      if (payload.diffPreview && payload.filePath) {
        const counts = summarizeDiffCounts(payload.diffPreview);
        const diffId = `diff-${payload.callId}`;
        const diffItem: MobileDiffEntry = {
          id: diffId,
          projectId,
          agentId,
          filePath: payload.filePath,
          toolName: payload.toolName,
          additions: counts.additions,
          deletions: counts.deletions,
          diffPreview: payload.diffPreview,
          updatedAt: timestamp
        };
        diffs = [...diffs.filter((d) => d.id !== diffItem.id), diffItem];
        const prevIds = target.diffIds ?? [];
        nextDiffIds = prevIds.includes(diffId) ? prevIds : [...prevIds, diffId];
      }

      messages[lastAssistantIdx] = {
        ...target,
        ...(nextDiffIds ? { diffIds: nextDiffIds } : {}),
        toolSteps: existingStep
          ? prevSteps.map((s) => (s.callId === payload.callId ? updatedStep : s))
          : [...prevSteps, updatedStep]
      };
      break;
    }
    case 'tool.approval_required': {
      setLifecycle('AWAITING_APPROVAL');
      const scopedKey = buildInteractionScopedKey(projectId, agentId, runId, payload.callId);
      const approval: PendingToolApproval = {
        callId: payload.callId,
        scopedKey,
        projectId,
        agentId,
        runId,
        toolName: payload.toolName,
        args: payload.args,
        requestedAt: timestamp,
        status: 'pending'
      };
      approvals = [
        ...approvals.filter((a) => a.scopedKey !== scopedKey && a.callId !== payload.callId),
        approval
      ];
      if (!isCurrentlyViewing) shouldBumpUnread = true;
      break;
    }
    case 'tool.approval_resolved': {
      approvals = approvals.filter((a) => a.callId !== payload.callId);
      if (approvals.length === 0) setLifecycle('WORKING');
      break;
    }
    case 'interaction.choice_requested': {
      const req: UserChoiceRequest = {
        projectId,
        agentId,
        runId,
        callId: payload.callId,
        question: payload.question,
        options: payload.options,
        allowMultiple: payload.allowMultiple,
        allowCustomInput: payload.allowCustomInput
      };
      choices = [...choices.filter((c) => c.callId !== payload.callId), req];
      if (!isCurrentlyViewing) shouldBumpUnread = true;
      break;
    }
    case 'interaction.choice_resolved': {
      choices = choices.filter((c) => c.callId !== payload.callId);
      break;
    }
    case 'plan.updated': {
      activePlan = payload.plan;
      break;
    }
    case 'swarm.updated': {
      activeSwarm = payload.swarm;
      break;
    }
    default:
      break;
  }

  const nextUnread = { ...store.snapshot.unreadCountByTarget };
  if (shouldBumpUnread) {
    nextUnread[targetKey] = (nextUnread[targetKey] ?? 0) + 1;
  }

  store.updateSnapshot({
    unreadCountByTarget: nextUnread,
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [sourceDeviceId]: {
        ...cache,
        agentsByProject: {
          ...cache.agentsByProject,
          ...(agentsForProject.length > 0 ? { [projectId]: agentsForProject } : {})
        },
        messagesByAgent: { ...cache.messagesByAgent, [agentId]: messages },
        pendingApprovalsByAgent: { ...cache.pendingApprovalsByAgent, [agentId]: approvals },
        pendingChoicesByAgent: { ...cache.pendingChoicesByAgent, [agentId]: choices },
        activePlanByAgent: { ...cache.activePlanByAgent, [agentId]: activePlan },
        activeSwarmByAgent: { ...cache.activeSwarmByAgent, [agentId]: activeSwarm },
        diffsByAgent: { ...cache.diffsByAgent, [agentId]: diffs },
        artifactsByAgent: { ...cache.artifactsByAgent, [agentId]: artifacts }
      }
    }
  });

  if (envelope.payload.type === 'run.finished' || envelope.payload.type === 'plan.updated') {
    const activeAgent = agentsForProject.find((a) => a.agentId === agentId);
    if (activeAgent) {
      const existingUnified = store.snapshot.standaloneSessions.find((s) => s.sessionId === agentId);
      if (existingUnified?.transcriptLoaded === false) {
        const startEpoch = store.authEpoch;
        const startUserId = store.snapshot.authSession?.user?.userId;
        void store
          .ensureConversationLoaded(agentId)
          .then(() => {
            if (
              store.authEpoch !== startEpoch ||
              store.snapshot.authSession?.user?.userId !== startUserId ||
              store.deletedConversationIds.has(agentId)
            ) {
              return;
            }
            const latestCache = store.snapshot.hostWorkspaces[sourceDeviceId];
            const latestAgent =
              latestCache?.agentsByProject[projectId]?.find((a) => a.agentId === agentId) ??
              activeAgent;
            mirrorHostAgentToUnifiedThread(store, {
              deviceId: sourceDeviceId,
              projectId,
              agent: latestAgent,
              messages: latestCache?.messagesByAgent[agentId] ?? [],
              artifacts: latestCache?.artifactsByAgent[agentId] ?? artifacts,
              diffs: latestCache?.diffsByAgent[agentId] ?? diffs,
              activePlan: latestCache?.activePlanByAgent[agentId] ?? activePlan
            });
          })
          .catch(() => undefined);
      } else {
        mirrorHostAgentToUnifiedThread(store, {
          deviceId: sourceDeviceId, projectId, agent: activeAgent,
          messages, artifacts, diffs, activePlan
        });
      }
    }
  }

  if (runFinishedNaturally) {
    store.tryAutoDequeueForTarget(targetKey);
  }
}
