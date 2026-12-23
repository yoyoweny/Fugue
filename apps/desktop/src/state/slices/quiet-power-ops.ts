import type {
  AgentEngineType,
  ChatFileAttachment,
  ChatImageAttachment
} from '@fugue/protocol';
import {
  cloneAttachments,
  cloneFileAttachments,
  generateClientId
} from '../helpers/interaction-and-utils';
import { persistedItemsToChatMessages } from '../helpers/message-hydration';
import {
  omitRecordKey,
  ownRecordGet,
  withOwnRecordValue
} from '../helpers/preferences-storage';
import type {
  ChatTurnMessage,
  QueuedFollowupItem,
  TurnVersionSnapshot
} from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { updateAgentConfig } from './sessions-agents';

export {
  clearSystemSafeCaches,
  dismissPeerJumpBack,
  dismissRelayDevice,
  getSystemStorageStats,
  insertComposerChip,
  jumpToPeerAgent
} from './storage-and-nav-ops';

export const HISTORY_PAGE_SIZE = 40;

export function buildTurnVersionKey(agentId: string, userTurn: number): string {
  return `${agentId}:turn:${userTurn}`;
}

export async function loadOlderAgentHistory(
  ctx: WorkbenchStoreContext,
  agentId: string
): Promise<number> {
  const cleanId = agentId.trim();
  const state = ctx.getState();
  const client = ctx.getClient();
  if (!cleanId || !client || state.connectionMode !== 'live') {
    return 0;
  }
  const pagination = ownRecordGet(state.historyPaginationByAgent, cleanId);
  if (!pagination?.hasMore || pagination.loadingMore || !pagination.oldestMessageId) {
    return 0;
  }
  const agent = state.agents.find((a) => a.agentId === cleanId);
  if (!agent) {
    return 0;
  }

  ctx.setState((prev) => ({
    ...prev,
    historyPaginationByAgent: withOwnRecordValue(prev.historyPaginationByAgent, cleanId, {
      ...pagination,
      loadingMore: true
    })
  }));

  try {
    const page = await client.getSessionHistory({
      projectId: agent.projectId,
      agentId: cleanId,
      limit: HISTORY_PAGE_SIZE,
      beforeMessageId: pagination.oldestMessageId
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return 0;
    }
    const olderMessages = persistedItemsToChatMessages(page.messages);
    ctx.setState((prev) => {
      const existingForAgent = prev.messages.filter((m) => m.agentId === cleanId);
      const existingIds = new Set(existingForAgent.map((m) => m.id));
      const uniqueOlder = olderMessages.filter((m) => !existingIds.has(m.id));
      const otherMessages = prev.messages.filter((m) => m.agentId !== cleanId);
      const nextOldestId =
        page.oldestMessageId ?? uniqueOlder[0]?.id ?? existingForAgent[0]?.id;
      return {
        ...prev,
        messages: [...otherMessages, ...uniqueOlder, ...existingForAgent],
        historyPaginationByAgent: withOwnRecordValue(prev.historyPaginationByAgent, cleanId, {
          hasMore: Boolean(page.hasMore),
          loadingMore: false,
          ...(page.totalMessageCount !== undefined
            ? { totalMessageCount: page.totalMessageCount }
            : {}),
          ...(nextOldestId !== undefined ? { oldestMessageId: nextOldestId } : {})
        })
      };
    });
    return olderMessages.length;
  } catch {
    ctx.setState((prev) => {
      const current = ownRecordGet(prev.historyPaginationByAgent, cleanId);
      if (!current) {
        return prev;
      }
      return {
        ...prev,
        historyPaginationByAgent: withOwnRecordValue(prev.historyPaginationByAgent, cleanId, {
          ...current,
          loadingMore: false
        })
      };
    });
    return 0;
  }
}

export function enqueueMidRunFollowup(
  ctx: WorkbenchStoreContext,
  agentId: string,
  input: {
    text: string;
    attachments?: readonly ChatImageAttachment[];
    fileAttachments?: readonly ChatFileAttachment[];
    referencedPeerAgentIds?: readonly string[];
  }
): QueuedFollowupItem | null {
  const cleanId = agentId.trim();
  const prompt = input.text.trim();
  const attachments = cloneAttachments(input.attachments);
  const fileAttachments = cloneFileAttachments(input.fileAttachments);
  if (
    !cleanId ||
    (!prompt &&
      (!attachments || attachments.length === 0) &&
      (!fileAttachments || fileAttachments.length === 0))
  ) {
    return null;
  }
  const item: QueuedFollowupItem = {
    id: generateClientId('q'),
    text: prompt,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(fileAttachments && fileAttachments.length > 0 ? { fileAttachments } : {}),
    ...(input.referencedPeerAgentIds && input.referencedPeerAgentIds.length > 0
      ? { referencedPeerAgentIds: [...input.referencedPeerAgentIds] }
      : {}),
    createdAt: Date.now()
  };
  ctx.setState((prev) => {
    const existing = ownRecordGet(prev.queuedFollowupsByAgent, cleanId) ?? [];
    return {
      ...prev,
      queuedFollowupsByAgent: withOwnRecordValue(prev.queuedFollowupsByAgent, cleanId, [
        ...existing,
        item
      ]),
      draftsByKey: omitRecordKey(prev.draftsByKey, `agent:${cleanId}`),
      unsentAttachmentsByKey: omitRecordKey(prev.unsentAttachmentsByKey, `agent:${cleanId}`)
    };
  });
  return item;
}

export async function steerQueuedFollowup(
  ctx: WorkbenchStoreContext,
  agentId: string,
  itemId: string
): Promise<void> {
  const cleanId = agentId.trim();
  const existing = ownRecordGet(ctx.getState().queuedFollowupsByAgent, cleanId) ?? [];
  const target = existing.find((item) => item.id === itemId);
  if (!target) {
    return;
  }
  const remaining = existing.filter((item) => item.id !== itemId);
  ctx.setState((prev) => ({
    ...prev,
    queuedFollowupsByAgent:
      remaining.length > 0
        ? withOwnRecordValue(prev.queuedFollowupsByAgent, cleanId, remaining)
        : omitRecordKey(prev.queuedFollowupsByAgent, cleanId)
  }));
  await ctx.sendPrompt(target.text, {
    agentId: cleanId,
    ...(target.attachments ? { attachments: target.attachments } : {}),
    ...(target.fileAttachments ? { fileAttachments: target.fileAttachments } : {}),
    ...(target.referencedPeerAgentIds
      ? { referencedPeerAgentIds: target.referencedPeerAgentIds }
      : {})
  });
}

export function editQueuedFollowup(
  ctx: WorkbenchStoreContext,
  agentId: string,
  itemId: string
): void {
  const cleanId = agentId.trim();
  const existing = ownRecordGet(ctx.getState().queuedFollowupsByAgent, cleanId) ?? [];
  const target = existing.find((item) => item.id === itemId);
  if (!target) {
    return;
  }
  const remaining = existing.filter((item) => item.id !== itemId);
  const nonce = ctx.nextComposerInsertNonce();
  ctx.setState((prev) => ({
    ...prev,
    queuedFollowupsByAgent:
      remaining.length > 0
        ? withOwnRecordValue(prev.queuedFollowupsByAgent, cleanId, remaining)
        : omitRecordKey(prev.queuedFollowupsByAgent, cleanId),
    draftsByKey: withOwnRecordValue(prev.draftsByKey, `agent:${cleanId}`, target.text),
    composerFocusNonce: prev.composerFocusNonce + 1,
    pendingComposerInsert: {
      agentId: cleanId,
      text: target.text,
      nonce,
      mode: 'replace',
      ...(target.attachments ? { images: target.attachments } : {})
    }
  }));
}

export async function drainNextQueuedFollowup(
  ctx: WorkbenchStoreContext,
  agentId: string
): Promise<void> {
  const cleanId = agentId.trim();
  const existing = ownRecordGet(ctx.getState().queuedFollowupsByAgent, cleanId) ?? [];
  const nextItem = existing[0];
  if (!nextItem) {
    return;
  }
  await steerQueuedFollowup(ctx, cleanId, nextItem.id);
}

export async function retryTurnWithEngine(
  ctx: WorkbenchStoreContext,
  agentId: string,
  assistantMessageId: string,
  targetEngineType: AgentEngineType,
  targetModelId: string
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

  ctx.setState((prev) => {
    const existingGroup = ownRecordGet(prev.turnVersionsByKey, versionKey);
    const existingVersions = existingGroup?.versions ?? [];
    const hasSnapshot = existingVersions.some((v) => v.id === snapshot.id);
    const nextVersions = hasSnapshot ? existingVersions : [...existingVersions, snapshot];
    return {
      ...prev,
      turnVersionsByKey: withOwnRecordValue(prev.turnVersionsByKey, versionKey, {
        versions: nextVersions,
        activeIndex: nextVersions.length
      })
    };
  });

  await updateAgentConfig(ctx, cleanId, {
    engineType: targetEngineType,
    modelId: targetModelId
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
      // Fall back to removing the retried turn locally before re-sending.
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

  await ctx.sendPrompt(precedingUser.text, {
    agentId: cleanId,
    projectId: agent.projectId,
    ...(precedingUser.attachments ? { attachments: precedingUser.attachments } : {}),
    ...(precedingUser.fileAttachments ? { fileAttachments: precedingUser.fileAttachments } : {})
  });
}

export function selectTurnVersion(
  ctx: WorkbenchStoreContext,
  versionKey: string,
  activeIndex: number
): void {
  ctx.setState((prev) => {
    const group = ownRecordGet(prev.turnVersionsByKey, versionKey);
    if (!group) {
      return prev;
    }
    const clamped = Math.max(0, Math.min(group.versions.length, activeIndex));
    if (group.activeIndex === clamped) {
      return prev;
    }
    return {
      ...prev,
      turnVersionsByKey: withOwnRecordValue(prev.turnVersionsByKey, versionKey, {
        ...group,
        activeIndex: clamped
      })
    };
  });
}
