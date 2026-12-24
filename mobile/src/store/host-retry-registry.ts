import type { AgentEngineType, MessageOriginEngineType, TokenUsage } from '@fugue/protocol';
import type { MobileChatMessage, MobileMessageResponseVersion } from '../core/mobile-types';
import { generateShortId } from './selectors';
import type { MobileStoreInternals } from './types';

export interface HostRetryBinding {
  sourceDeviceId: string;
  agentId: string;
  targetMsgId: string;
  clientMessageId: string;
  baseVersions: MobileMessageResponseVersion[];
  engineType: AgentEngineType;
  modelId?: string;
  engineLabel?: string;
  activeRunId?: string;
}

const bindingsByStore = new WeakMap<MobileStoreInternals, Map<string, HostRetryBinding>>();

function getStoreMap(store: MobileStoreInternals): Map<string, HostRetryBinding> {
  let map = bindingsByStore.get(store);
  if (!map) {
    map = new Map();
    bindingsByStore.set(store, map);
  }
  return map;
}

export function registerHostRetryBinding(
  store: MobileStoreInternals,
  binding: HostRetryBinding
): void {
  getStoreMap(store).set(`${binding.sourceDeviceId}\0${binding.agentId}`, binding);
}

export function getHostRetryBinding(
  store: MobileStoreInternals,
  sourceDeviceId: string,
  agentId: string
): HostRetryBinding | undefined {
  return bindingsByStore.get(store)?.get(`${sourceDeviceId}\0${agentId}`);
}

export function clearHostRetryBinding(
  store: MobileStoreInternals,
  sourceDeviceId: string,
  agentId: string
): void {
  bindingsByStore.get(store)?.delete(`${sourceDeviceId}\0${agentId}`);
}

/** Clears all per-store retry bindings on logout, account switch, or cache reset. */
export function clearAllHostRetryBindings(store: MobileStoreInternals): void {
  bindingsByStore.delete(store);
}

/**
 * Applies `run.finished` onto an in-place host retry turn, restoring the prior working
 * reply on 0-char abort or appending the new/failed response version cleanly.
 */
export function applyHostRetryRunFinished(
  messages: MobileChatMessage[],
  activeRetry: HostRetryBinding,
  timestamp: number,
  status: string,
  error?: string,
  totalUsage?: TokenUsage
): MobileChatMessage[] {
  const retryMsgId = activeRetry.targetMsgId;
  return messages.map((m) => {
    if (m.id !== retryMsgId) return m;
    if (status === 'aborted' && !m.text.trim() && activeRetry.baseVersions.length > 0) {
      const restoredIdx = activeRetry.baseVersions.length - 1;
      const orig = activeRetry.baseVersions[restoredIdx] ?? activeRetry.baseVersions[0]!;
      return {
        ...m,
        text: orig.text,
        thinking: orig.thinking,
        originEngineType: orig.originEngineType,
        originModelId: orig.originModelId,
        modelId: orig.modelId,
        durationMs: orig.durationMs,
        usage: orig.usage,
        streaming: false,
        kind: undefined,
        errorDetail: undefined,
        responseVersions: activeRetry.baseVersions,
        activeVersionIndex: restoredIdx,
        retryStatusNotice: 'cancelled'
      };
    }
    const errMsg = status === 'failed' ? (error || 'Error') : undefined;
    const nextVer: MobileMessageResponseVersion = {
      id: generateShortId('ver'),
      text: m.text,
      ...(m.thinking ? { thinking: m.thinking } : {}),
      originEngineType: activeRetry.engineType,
      ...(activeRetry.modelId ? { originModelId: activeRetry.modelId, modelId: activeRetry.modelId } : {}),
      ...(activeRetry.engineLabel ? { engineLabel: activeRetry.engineLabel } : {}),
      createdAt: timestamp,
      ...(m.startedAt !== undefined ? { durationMs: Math.max(0, timestamp - m.startedAt) } : {}),
      ...(totalUsage ? { usage: totalUsage } : {}),
      ...(errMsg ? { failedDetail: errMsg } : {})
    };
    const nextVersions = [...activeRetry.baseVersions, nextVer];
    return {
      ...m,
      originEngineType: activeRetry.engineType,
      ...(activeRetry.modelId ? { originModelId: activeRetry.modelId, modelId: activeRetry.modelId } : {}),
      streaming: false,
      completedAt: timestamp,
      usage: totalUsage ?? m.usage,
      kind: errMsg ? 'error' : undefined,
      errorDetail: errMsg,
      retryStatusNotice: undefined,
      responseVersions: nextVersions,
      activeVersionIndex: nextVersions.length - 1
    };
  });
}

/**
 * Recovers an in-place host retry placeholder out of `streaming: true` when `sendPrompt` fails/times out,
 * keeping `baseVersions` intact so `‹ 2/2 ›` and `Back to reply (1/2)` stay usable.
 */
export function applyHostRetrySendFailure(
  messages: readonly MobileChatMessage[],
  params: {
    targetMsgId: string;
    baseVersions: readonly MobileMessageResponseVersion[];
    engineType: AgentEngineType;
    modelId?: string;
    engineLabel?: string;
    detail: string;
    now: number;
  }
): MobileChatMessage[] {
  const failedVersion: MobileMessageResponseVersion = {
    id: generateShortId('ver'),
    text: '',
    originEngineType: params.engineType,
    ...(params.modelId ? { originModelId: params.modelId, modelId: params.modelId } : {}),
    ...(params.engineLabel ? { engineLabel: params.engineLabel } : {}),
    createdAt: params.now,
    failedDetail: params.detail
  };
  const nextVersions = [...params.baseVersions, failedVersion];
  return messages.map((m) =>
    m.id === params.targetMsgId
      ? {
          ...m,
          originEngineType: params.engineType,
          ...(params.modelId ? { originModelId: params.modelId, modelId: params.modelId } : {}),
          text: '',
          streaming: false,
          kind: 'error',
          errorDetail: params.detail,
          retryStatusNotice: undefined,
          responseVersions: nextVersions,
          activeVersionIndex: nextVersions.length - 1
        }
      : m
  );
}

/**
 * Prepares in-place or placeholder assistant message list for a host-engine retry, ensuring
 * cross-node transitions never hijack an unrelated host agent's last reply.
 */
export function prepareHostRetryTargetMessages(params: {
  currentMsgs: readonly MobileChatMessage[];
  projectId: string;
  agentId: string;
  targetMsgId: string;
  targetTurn: number;
  clientMessageId: string;
  precedingUser: MobileChatMessage;
  baseVersions: readonly MobileMessageResponseVersion[];
  nextOriginType: MessageOriginEngineType;
  modelId?: string;
  isPocketOrigin: boolean;
  now: number;
}): { resolvedTargetId: string; updatedMsgs: MobileChatMessage[] } {
  const {
    currentMsgs,
    projectId,
    agentId,
    targetMsgId,
    targetTurn,
    clientMessageId,
    precedingUser,
    baseVersions,
    nextOriginType,
    modelId,
    isPocketOrigin,
    now
  } = params;

  const matchedById = currentMsgs.find((m) => m.id === targetMsgId);
  const matchedTarget =
    matchedById ?? (!isPocketOrigin ? currentMsgs.findLast((m) => m.role === 'assistant') : undefined);

  if (matchedTarget) {
    const resolvedTargetId = matchedTarget.id;
    const updatedMsgs = currentMsgs.map((m) =>
      m.id === resolvedTargetId
        ? {
            ...m,
            streaming: true,
            text: '',
            thinking: undefined,
            kind: undefined,
            errorDetail: undefined,
            retryStatusNotice: undefined,
            originEngineType: nextOriginType,
            ...(modelId ? { originModelId: modelId, modelId } : {}),
            responseVersions: [...baseVersions],
            activeVersionIndex: baseVersions.length - 1
          }
        : m
    );
    return { resolvedTargetId, updatedMsgs };
  }

  const placeholderId = generateShortId('hostretry');
  const hasPromptAlready = currentMsgs.some(
    (m) => m.id === precedingUser.id || (m.role === 'user' && m.text === precedingUser.text)
  );
  const seededUser: MobileChatMessage | null = hasPromptAlready
    ? null
    : {
        ...precedingUser,
        id: clientMessageId,
        projectId,
        agentId,
        runId: '',
        streaming: false
      };
  const placeholderAsst: MobileChatMessage = {
    id: placeholderId,
    projectId,
    agentId,
    runId: '',
    role: 'assistant',
    turn: targetTurn,
    text: '',
    streaming: true,
    startedAt: now,
    createdAt: now,
    originEngineType: nextOriginType,
    ...(modelId ? { originModelId: modelId, modelId } : {}),
    responseVersions: [...baseVersions],
    activeVersionIndex: baseVersions.length - 1
  };
  return {
    resolvedTargetId: placeholderId,
    updatedMsgs: seededUser
      ? [...currentMsgs, seededUser, placeholderAsst]
      : [...currentMsgs, placeholderAsst]
  };
}

export function replaceHostAgentMessagesSnapshot(
  store: MobileStoreInternals,
  deviceId: string,
  agentId: string,
  nextMessages: MobileChatMessage[]
): void {
  const cache = store.snapshot.hostWorkspaces[deviceId];
  if (!cache) return;
  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: {
        ...cache,
        messagesByAgent: {
          ...cache.messagesByAgent,
          [agentId]: nextMessages
        }
      }
    }
  });
}
