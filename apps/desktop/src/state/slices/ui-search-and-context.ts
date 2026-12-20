import {
  computeTriggerThreshold,
  type SessionExtractFileAttachmentRpcParams,
  type SessionExtractFileAttachmentRpcResult,
  type SessionSearchHit,
  type SessionSearchMessagesRpcParams
} from '@fugue/protocol';
import {
  generateClientId,
  inferFormatFromFileName,
  sortInspectorTurnsDesc
} from '../helpers/interaction-and-utils';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, type AgentContextProjectionStatus } from './types';

export function getAgentContextProjectionStatus(
  ctx: WorkbenchStoreContext,
  agentId?: string
): AgentContextProjectionStatus | null {
  const state = ctx.getState();
  const targetAgentId = agentId ?? state.activeAgentId;
  if (!targetAgentId) {
    return null;
  }
  const agent = state.agents.find((a) => a.agentId === targetAgentId);
  if (!agent) {
    return null;
  }
  const latestTurn = sortInspectorTurnsDesc(
    state.inspectorTurns.filter((t) => t.agentId === targetAgentId)
  )[0];
  if (!latestTurn) {
    return null;
  }

  const configuredModel = state.configuredModels.find((m) => m.modelId === agent.modelId);
  const modelProfile = state.models.find((m) => m.id === agent.modelId);
  const isModelSwitched = agent.modelId !== latestTurn.modelId;

  const effectiveContextLimit =
    configuredModel?.effectiveContextLimit ??
    modelProfile?.effectiveContextLimit ??
    latestTurn.effectiveContextLimit;
  const maxContextWindow =
    configuredModel?.maxContextWindow ??
    modelProfile?.maxContextWindow ??
    Math.max(effectiveContextLimit, latestTurn.effectiveContextLimit);
  const maxOutputTokens =
    configuredModel?.maxOutputTokens ?? modelProfile?.maxOutputTokens ?? 16_384;
  const triggerThreshold = isModelSwitched
    ? computeTriggerThreshold({
        maxContextWindow,
        effectiveContextLimit,
        maxOutputTokens
      })
    : latestTurn.triggerThreshold;
  const usagePercent =
    effectiveContextLimit > 0
      ? Math.round((latestTurn.estimatedInputTokens / effectiveContextLimit) * 100)
      : 0;

  return {
    agentId: targetAgentId,
    targetModelId: agent.modelId,
    estimatedInputTokens: latestTurn.estimatedInputTokens,
    effectiveContextLimit,
    triggerThreshold,
    usagePercent,
    exceedsModelThreshold: latestTurn.estimatedInputTokens >= triggerThreshold,
    isModelSwitched
  };
}

export async function searchSessionMessages(
  ctx: WorkbenchStoreContext,
  params: SessionSearchMessagesRpcParams
): Promise<SessionSearchHit[]> {
  const cleanQuery = params.query.trim();
  if (!cleanQuery) {
    return [];
  }
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.searchSessionMessages({
      ...params,
      query: cleanQuery
    });
    return res.hits ?? [];
  }

  const lower = cleanQuery.toLowerCase();
  const projectMap = new Map(state.projects.map((p) => [p.projectId, p.name]));
  const agentMap = new Map(state.agents.map((a) => [a.agentId, a]));
  const hits: SessionSearchHit[] = [];
  const limit = params.limit ?? 20;
  for (let i = state.messages.length - 1; i >= 0 && hits.length < limit; i -= 1) {
    const msg = state.messages[i];
    if (!msg || !msg.text) {
      continue;
    }
    if (params.projectId && msg.projectId !== params.projectId) {
      continue;
    }
    const agent = agentMap.get(msg.agentId);
    if (!params.includeArchived && agent?.archivedAt !== undefined) {
      continue;
    }
    const idx = msg.text.toLowerCase().indexOf(lower);
    if (idx === -1) {
      continue;
    }
    const start = Math.max(0, idx - 48);
    const end = Math.min(msg.text.length, idx + cleanQuery.length + 72);
    const snippet = `${start > 0 ? '…' : ''}${msg.text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < msg.text.length ? '…' : ''}`;
    hits.push({
      messageId: msg.id,
      projectId: msg.projectId,
      projectName:
        msg.projectId === GENERAL_PROJECT_ID
          ? ctx.preferChineseLocale()
            ? '独立对话'
            : 'Standalone'
          : (projectMap.get(msg.projectId) ?? msg.projectId),
      agentId: msg.agentId,
      agentName: agent?.displayName ?? msg.agentId,
      role: msg.role,
      snippet,
      createdAt: msg.createdAt
    });
  }
  return hits;
}

export async function extractFileAttachment(
  ctx: WorkbenchStoreContext,
  params: SessionExtractFileAttachmentRpcParams
): Promise<SessionExtractFileAttachmentRpcResult | null> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.extractFileAttachment(params);
  }
  const format = inferFormatFromFileName(params.fileName);
  const textContent =
    params.contentText ??
    `[${params.fileName}] (${format.toUpperCase()} preview unavailable in offline preview mode)`;
  return {
    attachment: {
      id: generateClientId('file'),
      fileName: params.fileName,
      ...(params.mimeType ? { mimeType: params.mimeType } : {}),
      format,
      textContent
    }
  };
}
