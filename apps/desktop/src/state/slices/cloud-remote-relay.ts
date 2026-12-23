import type {
  AgentInstanceSummary,
  AgentLifecycleState,
  CloudProxyRemoteRpcParams,
  CloudProxyRemoteRpcResult,
  PersistedChatItem
} from '@fugue/protocol';
import {
  deriveAgentTitleFromPrompt,
  generateClientId
} from '../helpers/interaction-and-utils';
import { persistedItemsToChatMessages } from '../helpers/message-hydration';
import { omitRecordKey, withOwnRecordValue } from '../helpers/preferences-storage';
import type { ChatTurnMessage } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import {
  GENERAL_PROJECT_ID,
  type RemoteExecutionTarget,
  type RemoteHostDispatchInput
} from './types';

const REMOTE_POLL_INTERVAL_MS = 1_000;
const REMOTE_POLL_MAX_ATTEMPTS = 90;

function extractRemoteReplyMessages(
  items: readonly PersistedChatItem[],
  params: {
    runId: string;
    clientMessageId?: string;
    prompt: string;
    localProjectId: string;
    localAgentId: string;
    target: RemoteExecutionTarget;
    nextTurn: number;
  }
): ChatTurnMessage[] {
  const converted = persistedItemsToChatMessages(items);
  const byRun = converted.filter(
    (msg) =>
      msg.runId === params.runId &&
      (msg.role === 'assistant' || msg.kind === 'error' || msg.kind === 'aborted')
  );
  let matched = byRun;
  if (matched.length === 0) {
    let userIdx = -1;
    for (let i = converted.length - 1; i >= 0; i -= 1) {
      const candidate = converted[i];
      if (!candidate || candidate.role !== 'user') continue;
      if (
        (params.clientMessageId && candidate.id === params.clientMessageId) ||
        candidate.runId === params.runId ||
        candidate.text.trim() === params.prompt.trim()
      ) {
        userIdx = i;
        break;
      }
    }
    if (userIdx !== -1) {
      matched = converted
        .slice(userIdx + 1)
        .filter((msg) => msg.role === 'assistant' || msg.kind === 'error' || msg.kind === 'aborted');
    }
  }
  return matched.map((msg, idx) => ({
    ...msg,
    id: `remote-${params.runId}-${idx}-${msg.id}`,
    projectId: params.localProjectId,
    agentId: params.localAgentId,
    runId: params.runId,
    turn: params.nextTurn,
    modelId: msg.modelId ?? params.target.modelId,
    originEngineType: msg.originEngineType ?? params.target.engineType,
    streaming: false
  }));
}

function isRemoteAgentActiveState(state: AgentLifecycleState | undefined): boolean {
  return state === 'WORKING' || state === 'AWAITING_APPROVAL';
}

function hasOnlyIntermediateRemoteTurns(replies: readonly ChatTurnMessage[]): boolean {
  if (replies.length === 0) return false;
  if (replies.some((r) => r.toolSteps?.some((step) => step.status === 'running'))) {
    return true;
  }
  const hasAnyToolSteps = replies.some((r) => (r.toolSteps?.length ?? 0) > 0);
  const allTextless = replies.every(
    (r) => r.text.trim().length === 0 && r.kind !== 'error' && r.kind !== 'aborted'
  );
  return hasAnyToolSteps && allTextless;
}

function replaceRemoteRunMessages(
  messages: readonly ChatTurnMessage[],
  runPrefix: string,
  replacements: readonly ChatTurnMessage[]
): ChatTurnMessage[] {
  const withoutPrev = messages.filter((m) => !m.id.startsWith(runPrefix));
  return [...withoutPrev, ...replacements];
}

export function setRemoteExecutionTarget(
  ctx: WorkbenchStoreContext,
  composerKey: string,
  target: RemoteExecutionTarget | null
): void {
  const cleanKey = composerKey.trim();
  if (!cleanKey) {
    return;
  }
  ctx.setState((prev) => {
    if (!target) {
      if (!Object.hasOwn(prev.remoteTargetByKey, cleanKey)) {
        return prev;
      }
      return {
        ...prev,
        remoteTargetByKey: omitRecordKey(prev.remoteTargetByKey, cleanKey)
      };
    }
    return {
      ...prev,
      remoteTargetByKey: withOwnRecordValue(prev.remoteTargetByKey, cleanKey, target)
    };
  });
}

export async function dispatchPromptViaRemoteHost(
  ctx: WorkbenchStoreContext,
  input: RemoteHostDispatchInput
): Promise<void> {
  const client = ctx.getClient();
  if (!client || ctx.isDisposed()) {
    return;
  }
  const isStale = () => ctx.isDisposed() || ctx.getClient() !== client;
  const {
    target,
    localProjectId,
    localAgentId,
    prompt,
    runId,
    nextTurn,
    clientMessageId,
    reasoningEffort,
    executionMode,
    permissionMode,
    swarmMode,
    attachments,
    fileAttachments,
    referencedPeerAgentIds
  } = input;
  const cacheKey = `${localAgentId}::${target.deviceId}::${target.engineType}::${target.modelId}`;
  try {
    let remoteAgentId = ctx.remoteAgentIdByTargetKey.get(cacheKey);
    if (!remoteAgentId) {
      const createdRes = await client.proxyRemoteRpc({
        targetDeviceId: target.deviceId,
        method: 'agent.createStandaloneChat',
        params: {
          displayName: deriveAgentTitleFromPrompt(prompt, 24) || target.displayName,
          engineType: target.engineType,
          modelId: target.modelId,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {})
        }
      });
      if (isStale()) return;
      const rec = createdRes.result as { agentId?: string } | undefined;
      if (rec && typeof rec.agentId === 'string' && rec.agentId.trim().length > 0) {
        remoteAgentId = rec.agentId.trim();
        ctx.remoteAgentIdByTargetKey.set(cacheKey, remoteAgentId);
      }
    }

    if (!remoteAgentId) {
      throw new Error(`Remote device "${target.deviceName}" did not return an agent session ID.`);
    }

    const sendRes = await client.proxyRemoteRpc({
      targetDeviceId: target.deviceId,
      method: 'session.send',
      params: {
        projectId: GENERAL_PROJECT_ID,
        agentId: remoteAgentId,
        prompt,
        runId,
        ...(clientMessageId ? { clientMessageId } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(executionMode ? { executionMode } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(swarmMode ? { swarmMode: true } : {}),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(fileAttachments && fileAttachments.length > 0 ? { fileAttachments } : {}),
        ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
          ? { referencedPeerAgentIds }
          : {})
      }
    });
    if (isStale()) return;

    const sendPayload = sendRes.result as { runId?: string; accepted?: boolean } | undefined;
    const effectiveRunId =
      typeof sendPayload?.runId === 'string' && sendPayload.runId.trim().length > 0
        ? sendPayload.runId.trim()
        : runId;

    ctx.setState((prev) => ({
      ...prev,
      agentActivityById: withOwnRecordValue(prev.agentActivityById, localAgentId, {
        phase: 'responding',
        startedAt: ownRecordStartedAt(prev.agentActivityById, localAgentId)
      }),
      statusBanner: `Running on ${target.deviceName} · ${target.displayName}…`
    }));

    const pollIntervalMs = Math.max(5, input.pollIntervalMs ?? REMOTE_POLL_INTERVAL_MS);
    const remoteRunPrefix = `remote-${effectiveRunId}-`;
    let syncedMessages: ChatTurnMessage[] = [];
    let sawRemoteRunning = false;
    let emptyIdlePolls = 0;

    for (let attempt = 0; attempt < REMOTE_POLL_MAX_ATTEMPTS; attempt += 1) {
      if (isStale()) return;
      const historyRes = await client
        .proxyRemoteRpc({
          targetDeviceId: target.deviceId,
          method: 'session.getHistory',
          params: {
            projectId: GENERAL_PROJECT_ID,
            agentId: remoteAgentId,
            limit: 20
          }
        })
        .catch(() => undefined);
      if (isStale()) return;
      const historyPayload = historyRes?.result as
        | {
            messages?: PersistedChatItem[];
            isRunning?: boolean;
            agentLifecycleState?: AgentLifecycleState;
          }
        | undefined;
      if (!historyPayload || !Array.isArray(historyPayload.messages)) {
        break;
      }

      const replies = extractRemoteReplyMessages(historyPayload.messages, {
        runId: effectiveRunId,
        clientMessageId,
        prompt,
        localProjectId,
        localAgentId,
        target,
        nextTurn
      });

      let remoteStillWorking: boolean | undefined;
      if (typeof historyPayload.isRunning === 'boolean') {
        remoteStillWorking = historyPayload.isRunning;
      } else if (typeof historyPayload.agentLifecycleState === 'string') {
        remoteStillWorking = isRemoteAgentActiveState(historyPayload.agentLifecycleState);
      } else if (replies.length > 0) {
        const listRes = await client
          .proxyRemoteRpc({
            targetDeviceId: target.deviceId,
            method: 'agent.list',
            params: { projectId: GENERAL_PROJECT_ID }
          })
          .catch(() => undefined);
        if (isStale()) return;
        const remoteAgents = Array.isArray(listRes?.result)
          ? (listRes.result as AgentInstanceSummary[])
          : undefined;
        const remoteAgent = remoteAgents?.find((a) => a.agentId === remoteAgentId);
        if (remoteAgent) {
          remoteStillWorking = isRemoteAgentActiveState(remoteAgent.lifecycleState);
        }
      }
      if (remoteStillWorking === undefined && hasOnlyIntermediateRemoteTurns(replies)) {
        remoteStillWorking = true;
      }
      if (remoteStillWorking) {
        sawRemoteRunning = true;
      }

      if (replies.length > 0) {
        syncedMessages = replies;
        if (remoteStillWorking) {
          const streamingReplies = replies.map((msg) => ({ ...msg, streaming: true }));
          ctx.setState((prev) => ({
            ...prev,
            messages: replaceRemoteRunMessages(prev.messages, remoteRunPrefix, streamingReplies)
          }));
        } else {
          break;
        }
      } else if (!remoteStillWorking && sawRemoteRunning) {
        emptyIdlePolls += 1;
        if (emptyIdlePolls >= 2) {
          break;
        }
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, pollIntervalMs);
        if (typeof (timer as { unref?: () => void }).unref === 'function') {
          (timer as { unref: () => void }).unref();
        }
      });
    }
    if (isStale()) return;

    const finalReplies: ChatTurnMessage[] =
      syncedMessages.length > 0
        ? syncedMessages.map((msg) => ({ ...msg, streaming: false }))
        : [
            {
              id: `${remoteRunPrefix}${generateClientId('fallback')}`,
              projectId: localProjectId,
              agentId: localAgentId,
              runId: effectiveRunId,
              role: 'assistant',
              kind: 'chat',
              turn: nextTurn,
              modelId: target.modelId,
              originEngineType: target.engineType,
              text: `Dispatched to **${target.deviceName} · ${target.displayName}** — awaiting synced reply.`,
              streaming: false,
              createdAt: Date.now()
            }
          ];

    ctx.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((a) =>
        a.agentId === localAgentId ? { ...a, lifecycleState: 'WAITING' } : a
      ),
      agentActivityById: omitRecordKey(prev.agentActivityById, localAgentId),
      messages: replaceRemoteRunMessages(prev.messages, remoteRunPrefix, finalReplies),
      statusBanner:
        syncedMessages.length > 0
          ? `Received reply from ${target.deviceName} · ${target.displayName}.`
          : `Sent prompt to ${target.deviceName} · ${target.displayName}.`
    }));
  } catch (err) {
    if (isStale()) return;
    const detail = err instanceof Error ? err.message : String(err);
    ctx.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((a) =>
        a.agentId === localAgentId ? { ...a, lifecycleState: 'WAITING' } : a
      ),
      agentActivityById: omitRecordKey(prev.agentActivityById, localAgentId),
      messages: [
        ...prev.messages,
        {
          id: generateClientId('err'),
          projectId: localProjectId,
          agentId: localAgentId,
          runId,
          role: 'system',
          kind: 'error',
          turn: nextTurn,
          text: detail,
          errorDetail: detail,
          failedPrompt: prompt,
          createdAt: Date.now()
        }
      ],
      statusBanner: `Remote device request failed (${target.deviceName}): ${detail}`
    }));
  }
}

function ownRecordStartedAt(
  map: Readonly<Record<string, { startedAt: number }>>,
  agentId: string
): number {
  return Object.hasOwn(map, agentId) && map[agentId] ? map[agentId]!.startedAt : Date.now();
}

export async function proxyRemoteRpc(
  ctx: WorkbenchStoreContext,
  params: CloudProxyRemoteRpcParams
): Promise<CloudProxyRemoteRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.proxyRemoteRpc(params);
  }
  return {
    result: {
      ok: true,
      targetDeviceId: params.targetDeviceId,
      method: params.method
    }
  };
}
