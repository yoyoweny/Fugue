import type { ChatFileAttachment, ChatImageAttachment } from '@fugue/protocol';
import {
  POCKET_DIRECT_NODE_ID,
  type MobileReferencedPeerSnapshot,
  type QueuedMobilePrompt
} from '../core/mobile-types';
import { generateShortId } from './selectors';
import { sendStorePocketDirectPrompt } from './sessions-direct';
import { sendStoreHostRelayPrompt } from './sessions-host-ops';
import type { MobileStoreInternals, SendPromptOptions, SendPromptResult } from './types';

export interface RetractedQueueAssets {
  attachments?: ChatImageAttachment[];
  fileAttachments?: ChatFileAttachment[];
  referencedPeers?: MobileReferencedPeerSnapshot[];
}

const retractedAssetsByStore = new WeakMap<
  MobileStoreInternals,
  Map<string, RetractedQueueAssets>
>();

function recordRetractedAssets(
  store: MobileStoreInternals,
  targetKey: string,
  assets: RetractedQueueAssets
): void {
  if (!assets.attachments?.length && !assets.fileAttachments?.length && !assets.referencedPeers?.length) {
    return;
  }
  let map = retractedAssetsByStore.get(store);
  if (!map) {
    map = new Map();
    retractedAssetsByStore.set(store, map);
  }
  map.set(targetKey, assets);
}

export function consumeStoreRetractedQueueAssets(
  store: MobileStoreInternals,
  targetKey: string
): RetractedQueueAssets | null {
  const map = retractedAssetsByStore.get(store);
  const hit = map?.get(targetKey) ?? null;
  if (hit) map?.delete(targetKey);
  return hit;
}

/** Clears all retracted prompt attachment/peer snapshots cached for the given store. */
export function clearAllRetractedQueueAssets(store: MobileStoreInternals): void {
  retractedAssetsByStore.delete(store);
}

export function parseHostTargetKey(
  targetKey: string
): { deviceId: string; projectId: string; agentId: string } | null {
  if (!targetKey.startsWith('host:')) return null;
  const parts = targetKey.split(':');
  if (parts.length < 4) return null;
  const deviceId = parts[1];
  const projectId = parts[2];
  const agentId = parts.slice(3).join(':');
  if (!deviceId || !projectId || !agentId) return null;
  return { deviceId, projectId, agentId };
}

export function enqueueStorePrompt(
  store: MobileStoreInternals,
  rawPrompt: string,
  options?: SendPromptOptions,
  targetKey?: string
): QueuedMobilePrompt {
  const key = targetKey ?? store.getActiveTargetKey();
  const item: QueuedMobilePrompt = {
    id: generateShortId('qmsg'),
    targetKey: key,
    prompt: rawPrompt.trim(),
    ...(options?.attachments && options.attachments.length > 0
      ? { attachments: [...options.attachments] }
      : {}),
    ...(options?.fileAttachments && options.fileAttachments.length > 0
      ? { fileAttachments: [...options.fileAttachments] }
      : {}),
    ...(options?.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options?.swarmMode ? { swarmMode: options.swarmMode } : {}),
    ...(options?.referencedPeerAgentIds && options.referencedPeerAgentIds.length > 0
      ? { referencedPeerAgentIds: [...options.referencedPeerAgentIds] }
      : {}),
    ...(options?.referencedPeers && options.referencedPeers.length > 0
      ? { referencedPeers: [...options.referencedPeers] }
      : {}),
    createdAt: store.nowFn()
  };

  const existing = store.snapshot.queuedPromptsByTarget[key] ?? [];
  store.updateSnapshot({
    queuedPromptsByTarget: { ...store.snapshot.queuedPromptsByTarget, [key]: [...existing, item] }
  });
  return item;
}

function removeQueuedPromptById(
  store: MobileStoreInternals,
  queueId: string
): QueuedMobilePrompt | null {
  for (const [targetKey, list] of Object.entries(store.snapshot.queuedPromptsByTarget)) {
    const found = list.find((q) => q.id === queueId);
    if (found) {
      const remaining = list.filter((q) => q.id !== queueId);
      const nextMap = { ...store.snapshot.queuedPromptsByTarget };
      if (remaining.length > 0) nextMap[targetKey] = remaining;
      else delete nextMap[targetKey];
      store.updateSnapshot({ queuedPromptsByTarget: nextMap });
      return found;
    }
  }
  return null;
}

export function retractStoreQueuedPrompt(
  store: MobileStoreInternals,
  queueId: string
): QueuedMobilePrompt | null {
  const removed = removeQueuedPromptById(store, queueId);
  if (!removed) return null;
  const existingDraft = store.snapshot.draftsByTargetKey[removed.targetKey] ?? '';
  const mergedDraft = existingDraft ? `${removed.prompt}\n${existingDraft}` : removed.prompt;
  recordRetractedAssets(store, removed.targetKey, {
    ...(removed.attachments ? { attachments: removed.attachments } : {}),
    ...(removed.fileAttachments ? { fileAttachments: removed.fileAttachments } : {}),
    ...(removed.referencedPeers ? { referencedPeers: removed.referencedPeers } : {})
  });
  store.restoreDraft(removed.targetKey, mergedDraft);
  return removed;
}

export async function dispatchPromptToTargetKey(
  store: MobileStoreInternals,
  targetKey: string,
  prompt: string,
  options: SendPromptOptions
): Promise<SendPromptResult> {
  if (targetKey.startsWith(`${POCKET_DIRECT_NODE_ID}:`)) {
    const sessionId = targetKey.slice(`${POCKET_DIRECT_NODE_ID}:`.length);
    if (store.snapshot.activeStandaloneSessionId !== sessionId) {
      store.selectStandaloneSession(sessionId);
    }
    await sendStorePocketDirectPrompt(store, prompt, options, targetKey, sessionId);
    return { mode: 'pocket-direct' };
  }
  const parsedHost = parseHostTargetKey(targetKey);
  if (parsedHost) {
    if (!store.isHostReachable(parsedHost.deviceId)) {
      return store.sendPrompt(prompt, options);
    }
    const res = await sendStoreHostRelayPrompt(
      store,
      parsedHost.deviceId,
      prompt,
      { ...options, targetOverride: parsedHost },
      targetKey
    );
    return { mode: 'host-relay', queued: res.queued };
  }
  return store.sendPrompt(prompt, options);
}

export async function sendStoreQueuedPromptNow(
  store: MobileStoreInternals,
  queueId: string
): Promise<SendPromptResult | null> {
  const removed = removeQueuedPromptById(store, queueId);
  if (!removed) return null;
  store.stopActiveRun();
  return dispatchPromptToTargetKey(store, removed.targetKey, removed.prompt, {
    attachments: removed.attachments,
    fileAttachments: removed.fileAttachments,
    reasoningEffort: removed.reasoningEffort,
    swarmMode: removed.swarmMode,
    referencedPeerAgentIds: removed.referencedPeerAgentIds,
    referencedPeers: removed.referencedPeers,
    forceImmediate: true
  });
}

export async function convertStoreQueuedToSteer(
  store: MobileStoreInternals,
  queueId: string
): Promise<SendPromptResult | null> {
  const removed = removeQueuedPromptById(store, queueId);
  if (!removed) return null;
  if (removed.targetKey.startsWith(`${POCKET_DIRECT_NODE_ID}:`)) {
    store.stopActiveRun();
  }
  return dispatchPromptToTargetKey(store, removed.targetKey, removed.prompt, {
    attachments: removed.attachments,
    fileAttachments: removed.fileAttachments,
    reasoningEffort: removed.reasoningEffort,
    swarmMode: removed.swarmMode,
    referencedPeerAgentIds: removed.referencedPeerAgentIds,
    referencedPeers: removed.referencedPeers,
    steerLive: true
  });
}

export function tryStoreAutoDequeueForTarget(
  store: MobileStoreInternals,
  targetKey: string
): void {
  const oldest = store.snapshot.queuedPromptsByTarget[targetKey]?.[0];
  if (!oldest) return;
  const popped = removeQueuedPromptById(store, oldest.id);
  if (!popped) return;
  void dispatchPromptToTargetKey(store, popped.targetKey, popped.prompt, {
    attachments: popped.attachments,
    fileAttachments: popped.fileAttachments,
    reasoningEffort: popped.reasoningEffort,
    swarmMode: popped.swarmMode,
    referencedPeerAgentIds: popped.referencedPeerAgentIds,
    referencedPeers: popped.referencedPeers,
    forceImmediate: true
  }).catch(() => undefined);
}
