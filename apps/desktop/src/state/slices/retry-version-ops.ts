import type { AgentEngineType } from '@fugue/protocol';
import { persistedItemsToChatMessages } from '../helpers/message-hydration';
import {
  omitRecordKey,
  ownRecordGet,
  withOwnRecordValue,
  writeStoredTurnVersions
} from '../helpers/preferences-storage';
import type {
  ChatTurnMessage,
  TurnVersionGroup,
  TurnVersionSnapshot
} from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { updateAgentConfig } from './sessions-agents';

export function buildTurnVersionKey(agentId: string, userTurn: number): string {
  return `${agentId}:turn:${userTurn}`;
}

export interface ActiveRetryAttempt {
  versionKey: string;
  userTurn: number;
  targetEngineType: AgentEngineType;
  targetModelId: string;
  targetProviderId?: string;
  precedingUser: ChatTurnMessage;
}

const activeRetryByContext = new WeakMap<WorkbenchStoreContext, Map<string, ActiveRetryAttempt>>();

function getActiveRetryMap(ctx: WorkbenchStoreContext): Map<string, ActiveRetryAttempt> {
  let map = activeRetryByContext.get(ctx);
  if (!map) {
    map = new Map();
    activeRetryByContext.set(ctx, map);
  }
  return map;
}

export function consumeActiveRetryAttempt(
  ctx: WorkbenchStoreContext,
  agentId: string
): ActiveRetryAttempt | undefined {
  const map = activeRetryByContext.get(ctx);
  if (!map) return undefined;
  const found = map.get(agentId);
  if (found) map.delete(agentId);
  return found;
}

export function resolveRetryRunFinishOutcome(params: {
  status: 'completed' | 'failed' | 'aborted';
  activeRetry: ActiveRetryAttempt | undefined;
  hasAssistantOutput: boolean;
  turnVersionsByKey: Record<string, TurnVersionGroup>;
  projectId: string;
  agentId: string;
  runId: string;
  seq: number;
  currentTurn: number;
  timestamp: number;
  errorDetail?: string;
  isCredentialError?: boolean;
  errorCode?: 'missing_key' | 'auth_rejected' | 'generic';
  failedPrompt?: string;
}): {
  handled: boolean;
  appendMessage?: ChatTurnMessage;
  nextTurnVersions?: Record<string, TurnVersionGroup>;
} {
  const { activeRetry, status, hasAssistantOutput, turnVersionsByKey } = params;
  if (status === 'failed') {
    const errId = `run-err-${params.runId}-${params.seq}`;
    if (activeRetry && !hasAssistantOutput && ownRecordGet(turnVersionsByKey, activeRetry.versionKey)) {
      return {
        handled: true,
        appendMessage: {
          id: errId,
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          modelId: activeRetry.targetModelId,
          originEngineType: activeRetry.targetEngineType,
          role: 'assistant',
          kind: 'chat',
          turn: params.currentTurn,
          text: '',
          ...(params.errorDetail ? { errorDetail: params.errorDetail } : {}),
          ...(params.isCredentialError !== undefined
            ? { isCredentialError: params.isCredentialError }
            : {}),
          ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
          ...(params.failedPrompt !== undefined ? { failedPrompt: params.failedPrompt } : {}),
          retryFailedTarget: {
            engineType: activeRetry.targetEngineType,
            modelId: activeRetry.targetModelId,
            ...(activeRetry.targetProviderId ? { providerId: activeRetry.targetProviderId } : {})
          },
          streaming: false,
          createdAt: params.timestamp
        }
      };
    }
    return {
      handled: true,
      appendMessage: {
        id: errId,
        projectId: params.projectId,
        agentId: params.agentId,
        runId: params.runId,
        role: 'system',
        kind: 'error',
        turn: params.currentTurn,
        text: params.errorDetail ?? 'Model request failed with an unknown error.',
        errorDetail: params.errorDetail ?? 'Model request failed with an unknown error.',
        ...(params.isCredentialError !== undefined
          ? { isCredentialError: params.isCredentialError }
          : {}),
        ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
        ...(params.failedPrompt !== undefined ? { failedPrompt: params.failedPrompt } : {}),
        createdAt: params.timestamp
      }
    };
  }

  if (status === 'aborted') {
    const retryGroup = activeRetry ? ownRecordGet(turnVersionsByKey, activeRetry.versionKey) : undefined;
    if (activeRetry && !hasAssistantOutput && retryGroup && retryGroup.versions.length > 0) {
      const priorSnapshot = retryGroup.versions[retryGroup.versions.length - 1]!;
      const remainingVersions = retryGroup.versions.slice(0, -1);
      const nextTurnVersions =
        remainingVersions.length > 0
          ? withOwnRecordValue(turnVersionsByKey, activeRetry.versionKey, {
              versions: remainingVersions,
              activeIndex: remainingVersions.length
            })
          : omitRecordKey(turnVersionsByKey, activeRetry.versionKey);
      return {
        handled: true,
        nextTurnVersions,
        appendMessage: {
          id: priorSnapshot.id,
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          ...(priorSnapshot.modelId ? { modelId: priorSnapshot.modelId } : {}),
          ...(priorSnapshot.originEngineType
            ? { originEngineType: priorSnapshot.originEngineType }
            : {}),
          role: 'assistant',
          kind: 'chat',
          turn: params.currentTurn,
          ...(priorSnapshot.thinking !== undefined ? { thinking: priorSnapshot.thinking } : {}),
          text: priorSnapshot.text,
          ...(priorSnapshot.toolSteps ? { toolSteps: priorSnapshot.toolSteps } : {}),
          retryCancelNote: true,
          streaming: false,
          createdAt: priorSnapshot.createdAt
        }
      };
    }
    if (!hasAssistantOutput) {
      return {
        handled: true,
        appendMessage: {
          id: `run-abort-${params.runId}-${params.seq}`,
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          role: 'system',
          kind: 'aborted',
          turn: params.currentTurn,
          text: 'Generation stopped.',
          createdAt: params.timestamp
        }
      };
    }
  }

  return { handled: false };
}

export async function retryTurnWithEngine(
  ctx: WorkbenchStoreContext,
  agentId: string,
  assistantMessageId: string,
  targetEngineType: AgentEngineType,
  targetModelId: string,
  targetProviderId?: string
): Promise<void> {
  const cleanId = agentId.trim();
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === cleanId);
  if (!agent) {
    return;
  }
  const agentMessages = ownRecordGet(state.messagesByAgent, cleanId) ?? [];
  const assistantIdx = agentMessages.findIndex((m) => m.id === assistantMessageId);
  if (assistantIdx === -1) {
    return;
  }
  const targetAssistant = agentMessages[assistantIdx];
  if (!targetAssistant || targetAssistant.role !== 'assistant') {
    return;
  }
  let precedingUser: ChatTurnMessage | undefined;
  for (let i = assistantIdx - 1; i >= 0; i -= 1) {
    if (agentMessages[i]?.role === 'user') {
      precedingUser = agentMessages[i];
      break;
    }
  }
  if (!precedingUser) {
    return;
  }

  const versionKey = buildTurnVersionKey(cleanId, precedingUser.turn);
  const isRetryingFailedPlaceholder = Boolean(
    targetAssistant.errorDetail && targetAssistant.text.trim().length === 0
  );
  const snapshot: TurnVersionSnapshot = {
    id: targetAssistant.id,
    text: targetAssistant.text,
    ...(targetAssistant.thinking !== undefined ? { thinking: targetAssistant.thinking } : {}),
    ...(targetAssistant.toolSteps ? { toolSteps: targetAssistant.toolSteps } : {}),
    ...(targetAssistant.modelId !== undefined ? { modelId: targetAssistant.modelId } : {}),
    ...(targetAssistant.originEngineType !== undefined
      ? { originEngineType: targetAssistant.originEngineType }
      : {}),
    createdAt: targetAssistant.createdAt
  };

  let persistedVersions: Record<string, TurnVersionGroup> | undefined;
  ctx.setState((prev) => {
    const existingGroup = ownRecordGet(prev.turnVersionsByKey, versionKey);
    const existingVersions = existingGroup?.versions ?? [];
    const hasSnapshot =
      isRetryingFailedPlaceholder || existingVersions.some((v) => v.id === snapshot.id);
    const nextVersions = hasSnapshot ? existingVersions : [...existingVersions, snapshot];
    const nextMap = withOwnRecordValue(prev.turnVersionsByKey, versionKey, {
      versions: nextVersions,
      activeIndex: nextVersions.length
    });
    persistedVersions = nextMap;
    return {
      ...prev,
      turnVersionsByKey: nextMap
    };
  });
  if (persistedVersions) {
    writeStoredTurnVersions(persistedVersions);
  }

  const normalizedProviderId = targetProviderId?.trim().toLowerCase() || undefined;
  await updateAgentConfig(ctx, cleanId, {
    engineType: targetEngineType,
    modelId: targetModelId,
    ...(targetEngineType === 'native' && normalizedProviderId
      ? { providerId: normalizedProviderId }
      : {})
  });
  if (ctx.isDisposed()) {
    return;
  }

  const client = ctx.getClient();
  if (ctx.getState().connectionMode === 'live' && client) {
    try {
      const rewound = await client.rewindToMessage({
        agentId: cleanId,
        projectId: agent.projectId,
        messageId: precedingUser.id,
        restoreFiles: false
      });
      if (!ctx.isDisposed() && ctx.getClient() === client) {
        const remaining = persistedItemsToChatMessages(rewound.remainingMessages);
        ctx.setState((prev) => ({
          ...prev,
          messages: [...prev.messages.filter((m) => m.agentId !== cleanId), ...remaining]
        }));
      }
    } catch {
      ctx.setState((prev) => ({
        ...prev,
        messages: prev.messages.filter(
          (m) => m.agentId !== cleanId || m.turn < precedingUser!.turn
        )
      }));
    }
  } else {
    ctx.setState((prev) => ({
      ...prev,
      messages: prev.messages.filter(
        (m) => m.agentId !== cleanId || m.turn < precedingUser!.turn
      )
    }));
  }

  const referencedPeerAgentIds =
    precedingUser.referencedPeers && precedingUser.referencedPeers.length > 0
      ? precedingUser.referencedPeers.map((peer) => peer.agentId)
      : undefined;

  getActiveRetryMap(ctx).set(cleanId, {
    versionKey,
    userTurn: precedingUser.turn,
    targetEngineType,
    targetModelId,
    ...(normalizedProviderId ? { targetProviderId: normalizedProviderId } : {}),
    precedingUser
  });

  await ctx.sendPrompt(precedingUser.text, {
    agentId: cleanId,
    projectId: agent.projectId,
    ...(precedingUser.attachments ? { attachments: precedingUser.attachments } : {}),
    ...(precedingUser.fileAttachments ? { fileAttachments: precedingUser.fileAttachments } : {}),
    ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
      ? { referencedPeerAgentIds }
      : {})
  });
}

export function selectTurnVersion(
  ctx: WorkbenchStoreContext,
  versionKey: string,
  activeIndex: number
): void {
  let persistedVersions: Record<string, TurnVersionGroup> | undefined;
  ctx.setState((prev) => {
    const group = ownRecordGet(prev.turnVersionsByKey, versionKey);
    if (!group) {
      return prev;
    }
    const clamped = Math.max(0, Math.min(group.versions.length, activeIndex));
    if (group.activeIndex === clamped) {
      return prev;
    }
    const nextMap = withOwnRecordValue(prev.turnVersionsByKey, versionKey, {
      ...group,
      activeIndex: clamped
    });
    persistedVersions = nextMap;
    return {
      ...prev,
      turnVersionsByKey: nextMap
    };
  });
  if (persistedVersions) {
    writeStoredTurnVersions(persistedVersions);
  }
}
