import type {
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
import type { QueuedFollowupItem } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';

export {
  buildTurnVersionKey,
  consumeActiveRetryAttempt,
  resolveRetryRunFinishOutcome,
  retryTurnWithEngine,
  selectTurnVersion,
  type ActiveRetryAttempt
} from './retry-version-ops';

export {
  clearSystemSafeCaches,
  dismissPeerJumpBack,
  dismissRelayDevice,
  getSystemStorageStats,
  insertComposerChip,
  jumpToPeerAgent,
  takeOverRemoteDevice
} from './storage-and-nav-ops';

export const HISTORY_PAGE_SIZE = 40;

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
  const referencedPeerAgentIds =
    input.referencedPeerAgentIds && input.referencedPeerAgentIds.length > 0
      ? Array.from(new Set(input.referencedPeerAgentIds.map((id) => id.trim()).filter(Boolean)))
      : undefined;
  if (
    !cleanId ||
    (!prompt &&
      (!attachments || attachments.length === 0) &&
      (!fileAttachments || fileAttachments.length === 0) &&
      (!referencedPeerAgentIds || referencedPeerAgentIds.length === 0))
  ) {
    return null;
  }
  const item: QueuedFollowupItem = {
    id: generateClientId('q'),
    text: prompt,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(fileAttachments && fileAttachments.length > 0 ? { fileAttachments } : {}),
    ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
      ? { referencedPeerAgentIds }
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
      unsentAttachmentsByKey: omitRecordKey(prev.unsentAttachmentsByKey, `agent:${cleanId}`),
      unsentChipsByKey: omitRecordKey(prev.unsentChipsByKey, `agent:${cleanId}`)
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
  const composerKey = `agent:${cleanId}`;
  const hasRestoredAttachments =
    Boolean(target.attachments && target.attachments.length > 0) ||
    Boolean(target.fileAttachments && target.fileAttachments.length > 0);
  ctx.setState((prev) => ({
    ...prev,
    queuedFollowupsByAgent:
      remaining.length > 0
        ? withOwnRecordValue(prev.queuedFollowupsByAgent, cleanId, remaining)
        : omitRecordKey(prev.queuedFollowupsByAgent, cleanId),
    draftsByKey: withOwnRecordValue(prev.draftsByKey, composerKey, target.text),
    ...(hasRestoredAttachments
      ? {
          unsentAttachmentsByKey: withOwnRecordValue(prev.unsentAttachmentsByKey, composerKey, {
            ...(target.attachments && target.attachments.length > 0
              ? { images: target.attachments }
              : {}),
            ...(target.fileAttachments && target.fileAttachments.length > 0
              ? { files: target.fileAttachments }
              : {})
          })
        }
      : {}),
    composerFocusNonce: prev.composerFocusNonce + 1,
    pendingComposerInsert: {
      agentId: cleanId,
      text: target.text,
      nonce,
      mode: 'replace',
      ...(target.attachments && target.attachments.length > 0
        ? { images: target.attachments }
        : {}),
      ...(target.fileAttachments && target.fileAttachments.length > 0
        ? { fileAttachments: target.fileAttachments }
        : {}),
      ...(target.referencedPeerAgentIds && target.referencedPeerAgentIds.length > 0
        ? { referencedPeerAgentIds: target.referencedPeerAgentIds }
        : {})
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
