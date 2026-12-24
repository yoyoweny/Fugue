import type {
  AgentEngineType,
  AgentInstanceSummary,
  AgentPlanSnapshot,
  ReasoningEffortLevel
} from '@fugue/protocol';
import { extractArtifactsFromMarkdown, summarizeDiffCounts } from '../core/mobile-helpers';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileDiffEntry,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { createEmptyHostCache, sortMessagesDeterministically } from './selectors';
import type { MobileStoreInternals } from './types';

function mergeThreadMessages(
  remoteMessages: readonly MobileChatMessage[],
  existingLocalMessages: readonly MobileChatMessage[]
): { merged: MobileChatMessage[]; localHadNewerDirectTurns: boolean } {
  const byId = new Map<string, MobileChatMessage>();
  const remoteIds = new Set<string>();
  for (const m of remoteMessages) {
    byId.set(m.id, { ...m });
    remoteIds.add(m.id);
  }
  let localHadNewerDirectTurns = false;
  for (const localMsg of existingLocalMessages) {
    const existing = byId.get(localMsg.id);
    if (!existing) {
      byId.set(localMsg.id, { ...localMsg });
      if (localMsg.originEngineType === 'direct' || !localMsg.optimistic) {
        localHadNewerDirectTurns = true;
      }
    } else if (!existing.originEngineType && localMsg.originEngineType) {
      byId.set(localMsg.id, {
        ...existing,
        originEngineType: localMsg.originEngineType,
        ...(localMsg.originModelId ? { originModelId: localMsg.originModelId } : {}),
        ...(localMsg.handoffSummary ? { handoffSummary: localMsg.handoffSummary } : {})
      });
    }
  }
  return {
    merged: sortMessagesDeterministically(Array.from(byId.values())),
    localHadNewerDirectTurns
  };
}

export function mirrorHostAgentToUnifiedThread(
  store: MobileStoreInternals,
  params: {
    deviceId: string;
    projectId: string;
    agent: AgentInstanceSummary;
    messages: readonly MobileChatMessage[];
    artifacts: readonly MobileArtifactItem[];
    diffs: readonly MobileDiffEntry[];
    activePlan?: AgentPlanSnapshot;
    selectAsActive?: boolean;
  }
): MobileChatMessage[] {
  const { deviceId, projectId, agent, artifacts, diffs, activePlan, selectAsActive } = params;
  if (store.deletedConversationIds.has(agent.agentId)) {
    return [...params.messages];
  }
  const existingIdx = store.snapshot.standaloneSessions.findIndex(
    (s) => s.sessionId === agent.agentId
  );
  const existing = existingIdx >= 0 ? store.snapshot.standaloneSessions[existingIdx] : undefined;
  if (existing?.transcriptLoaded === false) {
    const latestMsgAt = params.messages[params.messages.length - 1]?.createdAt ?? 0;
    const nextSessions = [...store.snapshot.standaloneSessions];
    nextSessions[existingIdx] = {
      ...existing,
      title: agent.displayName || existing.title || 'Synced Conversation',
      engineType: agent.engineType,
      modelId: agent.modelId || existing.modelId || 'deepseek-reasoner',
      reasoningEffort: agent.reasoningEffort ?? existing.reasoningEffort ?? 'medium',
      artifacts: artifacts.length > 0 ? [...artifacts] : existing.artifacts,
      ...(diffs.length > 0 ? { diffs: [...diffs] } : {}),
      ...(activePlan ? { activePlan } : {}),
      boundHostId: deviceId,
      boundProjectId: projectId,
      boundAgentId: agent.agentId,
      executionMode: 'host-relay',
      transcriptLoaded: false,
      messageCount: existing.messageCount ?? existing.messages.length,
      updatedAt: Math.max(existing.updatedAt ?? 0, latestMsgAt, activePlan?.updatedAt ?? 0)
    };
    nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);
    store.updateSnapshot(
      {
        standaloneSessions: nextSessions,
        ...(selectAsActive ? { activeStandaloneSessionId: agent.agentId } : {})
      },
      false
    );
    return [...existing.messages];
  }
  const { merged } = mergeThreadMessages(params.messages, existing?.messages ?? []);

  const updatedThread: StandaloneMobileSession = {
    sessionId: agent.agentId,
    title: agent.displayName || existing?.title || 'Synced Conversation',
    engineType: agent.engineType,
    modelId: agent.modelId || existing?.modelId || 'deepseek-reasoner',
    reasoningEffort: agent.reasoningEffort ?? existing?.reasoningEffort ?? 'medium',
    messages: merged,
    artifacts: artifacts.length > 0 ? [...artifacts] : (existing?.artifacts ?? []),
    ...(diffs.length > 0 ? { diffs: [...diffs] } : existing?.diffs ? { diffs: existing.diffs } : {}),
    ...(activePlan ? { activePlan } : existing?.activePlan ? { activePlan: existing.activePlan } : {}),
    ...(existing?.stateCard ? { stateCard: existing.stateCard } : {}),
    boundHostId: deviceId,
    boundProjectId: projectId,
    boundAgentId: agent.agentId,
    executionMode: 'host-relay',
    transcriptLoaded: true,
    messageCount: merged.length,
    createdAt: existing?.createdAt ?? agent.createdAt,
    updatedAt: Math.max(existing?.updatedAt ?? 0, merged[merged.length - 1]?.createdAt ?? agent.createdAt)
  };

  const nextSessions = [...store.snapshot.standaloneSessions];
  if (existingIdx >= 0) {
    nextSessions[existingIdx] = updatedThread;
  } else {
    nextSessions.unshift(updatedThread);
  }
  nextSessions.sort((a, b) => b.updatedAt - a.updatedAt);

  store.markConversationDirty(agent.agentId);
  store.updateSnapshot(
    {
      standaloneSessions: nextSessions,
      ...(selectAsActive ? { activeStandaloneSessionId: agent.agentId } : {})
    },
    false
  );
  return merged;
}

export function mirrorPocketTurnToBoundHostWorkspace(
  store: MobileStoreInternals,
  session: StandaloneMobileSession
): void {
  const hostId = session.boundHostId;
  const agentId = session.boundAgentId ?? session.sessionId;
  if (!hostId) return;
  const cache = store.snapshot.hostWorkspaces[hostId] ?? createEmptyHostCache(hostId);
  store.updateSnapshot(
    {
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [hostId]: {
          ...cache,
          messagesByAgent: {
            ...cache.messagesByAgent,
            [agentId]: [...session.messages]
          },
          artifactsByAgent: {
            ...cache.artifactsByAgent,
            [agentId]: [...session.artifacts]
          }
        }
      }
    },
    false
  );
}

export function extractHistoryVisuals(
  projectId: string,
  agentId: string,
  messages: readonly MobileChatMessage[]
): { artifacts: MobileArtifactItem[]; diffs: MobileDiffEntry[] } {
  const artifacts: MobileArtifactItem[] = [];
  const diffs: MobileDiffEntry[] = [];
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.text) {
      artifacts.push(...extractArtifactsFromMarkdown(msg.text, msg.id, msg.createdAt));
    }
    for (const step of msg.toolSteps ?? []) {
      if (step.diffPreview && step.filePath) {
        const counts = summarizeDiffCounts(step.diffPreview);
        diffs.push({
          id: `diff-${step.callId}`, projectId, agentId, filePath: step.filePath, toolName: step.toolName,
          additions: counts.additions, deletions: counts.deletions, diffPreview: step.diffPreview, updatedAt: step.finishedAt ?? msg.createdAt
        });
      }
    }
  }
  return { artifacts, diffs };
}

async function callHostRpc(
  store: MobileStoreInternals,
  deviceId: string,
  method: string,
  rpcParams: Record<string, unknown>
): Promise<unknown> {
  const lan = store.getLanEndpoint(deviceId);
  return lan
    ? store.lanClient.callRpc(lan, method, rpcParams)
    : store.relayClient.callRpc(deviceId, method, rpcParams);
}

export async function switchStoreThreadToHostEngine(
  store: MobileStoreInternals,
  params: {
    deviceId: string;
    engineType: AgentEngineType;
    modelId?: string;
    reasoningEffort?: ReasoningEffortLevel;
    acpConfigOptions?: Record<string, string>;
    mode?: 'continue' | 'new';
  }
): Promise<void> {
  const { deviceId, engineType, modelId, reasoningEffort, acpConfigOptions, mode = 'continue' } = params;
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isStale = (): boolean =>
    store.authEpoch !== startEpoch ||
    (Boolean(startUserId) && store.snapshot.authSession?.user?.userId !== startUserId);
  const cache = store.snapshot.hostWorkspaces[deviceId];
  const projectId = cache?.selectedProjectId ?? cache?.projects[0]?.projectId ?? GENERAL_WORKSPACE_PROJECT_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const activeAgentId =
    cache?.selectedAgentId ??
    (activeStandalone?.boundHostId === deviceId
      ? (activeStandalone.boundAgentId ?? activeStandalone.sessionId)
      : undefined);

  if (mode === 'new' || !activeAgentId) {
    await store.createRemoteAgentOnHost(deviceId, {
      projectId,
      displayName: engineType === 'acp:dsh' ? 'DSH' : engineType.replace(/^acp:/, ''),
      engineType,
      modelId: modelId || 'claude-sonnet-4-5',
      isolationMode: 'shared_tree',
      ...(reasoningEffort ? { reasoningEffort } : {})
    });
    return;
  }

  await callHostRpc(store, deviceId, 'agent.updateConfig', {
    agentId: activeAgentId,
    engineType,
    ...(modelId ? { modelId } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(acpConfigOptions ? { acpConfigOptions } : {})
  });
  if (isStale()) return;
  await store.selectRemoteAgent(deviceId, projectId, activeAgentId);
}
