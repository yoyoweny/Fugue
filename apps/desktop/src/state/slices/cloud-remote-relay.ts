import type {
  CloudProxyRemoteRpcParams,
  CloudProxyRemoteRpcResult
} from '@fugue/protocol';
import {
  deriveAgentTitleFromPrompt,
  generateClientId
} from '../helpers/interaction-and-utils';
import { omitRecordKey, withOwnRecordValue } from '../helpers/preferences-storage';
import type { WorkbenchStoreContext } from './context';
import {
  GENERAL_PROJECT_ID,
  type RemoteExecutionTarget,
  type RemoteHostDispatchInput
} from './types';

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
  const { target, localProjectId, localAgentId, prompt, runId, nextTurn } = input;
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
          modelId: target.modelId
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

    await client.proxyRemoteRpc({
      targetDeviceId: target.deviceId,
      method: 'session.send',
      params: {
        projectId: GENERAL_PROJECT_ID,
        agentId: remoteAgentId,
        prompt
      }
    });
    if (isStale()) return;

    ctx.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((a) =>
        a.agentId === localAgentId ? { ...a, lifecycleState: 'WAITING' } : a
      ),
      agentActivityById: omitRecordKey(prev.agentActivityById, localAgentId),
      messages: [
        ...prev.messages,
        {
          id: generateClientId('remote'),
          projectId: localProjectId,
          agentId: localAgentId,
          runId,
          role: 'assistant',
          kind: 'chat',
          turn: nextTurn,
          modelId: target.modelId,
          text: `Sent securely to **${target.deviceName} · ${target.displayName}**.`,
          streaming: false,
          createdAt: Date.now()
        }
      ],
      statusBanner: `Sent prompt to ${target.deviceName} · ${target.displayName}.`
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
