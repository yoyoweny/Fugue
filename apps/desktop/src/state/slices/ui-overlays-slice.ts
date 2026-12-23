import type { AgentInstanceSummary, ChatImageAttachment } from '@fugue/protocol';
import {
  omitRecordKey,
  ownRecordGet,
  sortAgentsWithPinnedFirst,
  STORAGE_KEYS,
  withOwnRecordValue,
  writeStoredValue
} from '../helpers/preferences-storage';
import type { ComposerChipState } from '../../components/chat/composer/composer-chips-types';
import { hasAnyComposerChips } from '../../components/chat/composer/composer-chips-types';
import type { PersistedUnsentAttachments } from '../snapshot/types';
import type { WorkbenchTabId } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, type ActiveMainView } from './types';

export {
  extractFileAttachment,
  getAgentContextProjectionStatus,
  searchSessionMessages
} from './ui-search-and-context';

export function isAgentPinned(ctx: WorkbenchStoreContext, agentId: string): boolean {
  return ctx.getState().pinnedAgentIds.includes(agentId);
}

export function togglePinAgent(ctx: WorkbenchStoreContext, agentId: string): boolean {
  const cleanId = agentId.trim();
  if (!cleanId) {
    return false;
  }
  const state = ctx.getState();
  const currentlyPinned = state.pinnedAgentIds.includes(cleanId);
  const nextPinned = currentlyPinned
    ? state.pinnedAgentIds.filter((id) => id !== cleanId)
    : [cleanId, ...state.pinnedAgentIds];
  writeStoredValue(STORAGE_KEYS.pinnedAgentIds, JSON.stringify(nextPinned));
  ctx.setState((prev) => ({
    ...prev,
    pinnedAgentIds: nextPinned
  }));
  return !currentlyPinned;
}

export function getStandaloneChats(ctx: WorkbenchStoreContext): AgentInstanceSummary[] {
  const state = ctx.getState();
  return sortAgentsWithPinnedFirst(
    state.agents.filter((agent) => agent.projectId === GENERAL_PROJECT_ID),
    state.pinnedAgentIds
  );
}

export function getProjectAgents(
  ctx: WorkbenchStoreContext,
  projectId: string
): AgentInstanceSummary[] {
  const state = ctx.getState();
  return sortAgentsWithPinnedFirst(
    state.agents.filter((agent) => agent.projectId === projectId),
    state.pinnedAgentIds
  );
}

export function setActiveTab(ctx: WorkbenchStoreContext, tab: WorkbenchTabId): void {
  ctx.setState((prev) => ({
    ...prev,
    activeTab: tab,
    activeMainView:
      tab === 'chat' || tab === 'collab' || tab === 'knowledge' ? tab : prev.activeMainView
  }));
}

export function setActiveMainView(ctx: WorkbenchStoreContext, view: ActiveMainView): void {
  ctx.setState((prev) => ({
    ...prev,
    activeMainView: view,
    activeTab: view
  }));
}

export function setSidebarOpen(ctx: WorkbenchStoreContext, open: boolean): void {
  ctx.setState((prev) => ({ ...prev, sidebarOpen: open }));
}

export function toggleSidebar(ctx: WorkbenchStoreContext): void {
  ctx.setState((prev) => ({ ...prev, sidebarOpen: !prev.sidebarOpen }));
}

export function toggleProjectCollapsed(ctx: WorkbenchStoreContext, projectId: string): void {
  const cleanId = projectId.trim();
  if (!cleanId) {
    return;
  }
  ctx.setState((prev) => {
    const exists = prev.collapsedProjectIds.includes(cleanId);
    return {
      ...prev,
      collapsedProjectIds: exists
        ? prev.collapsedProjectIds.filter((id) => id !== cleanId)
        : [...prev.collapsedProjectIds, cleanId]
    };
  });
}

export function togglePinProject(ctx: WorkbenchStoreContext, projectId: string): boolean {
  const cleanId = projectId.trim();
  if (!cleanId) {
    return false;
  }
  const currentlyPinned = ctx.getState().pinnedProjectIds.includes(cleanId);
  ctx.setState((prev) => ({
    ...prev,
    pinnedProjectIds: currentlyPinned
      ? prev.pinnedProjectIds.filter((id) => id !== cleanId)
      : [cleanId, ...prev.pinnedProjectIds]
  }));
  return !currentlyPinned;
}

export function markAgentUnread(ctx: WorkbenchStoreContext, agentId: string): void {
  const cleanId = agentId.trim();
  if (!cleanId || ctx.getState().unreadAgentIds.includes(cleanId)) {
    return;
  }
  ctx.setState((prev) => ({
    ...prev,
    unreadAgentIds: prev.unreadAgentIds.includes(cleanId)
      ? prev.unreadAgentIds
      : [...prev.unreadAgentIds, cleanId]
  }));
}

export function markAgentRead(ctx: WorkbenchStoreContext, agentId: string): void {
  const cleanId = agentId.trim();
  if (!cleanId || !ctx.getState().unreadAgentIds.includes(cleanId)) {
    return;
  }
  ctx.setState((prev) => ({
    ...prev,
    unreadAgentIds: prev.unreadAgentIds.filter((id) => id !== cleanId)
  }));
}

export function toggleAgentUnread(ctx: WorkbenchStoreContext, agentId: string): boolean {
  const cleanId = agentId.trim();
  if (!cleanId) {
    return false;
  }
  if (ctx.getState().unreadAgentIds.includes(cleanId)) {
    markAgentRead(ctx, cleanId);
    return false;
  }
  markAgentUnread(ctx, cleanId);
  return true;
}

export function insertIntoComposer(
  ctx: WorkbenchStoreContext,
  agentId: string,
  text: string,
  mode: 'append' | 'replace' = 'append',
  images?: readonly ChatImageAttachment[]
): void {
  const trimmed = mode === 'replace' ? text : text.trim();
  const validImages = images && images.length > 0 ? [...images] : undefined;
  if (!agentId || (!trimmed && mode !== 'replace' && !validImages)) {
    return;
  }
  const nonce = ctx.nextComposerInsertNonce();
  ctx.setState((prev) => ({
    ...prev,
    ...(mode === 'replace'
      ? {
          draftsByKey: {
            ...prev.draftsByKey,
            [`agent:${agentId}`]: trimmed
          },
          composerFocusNonce: prev.composerFocusNonce + 1
        }
      : {}),
    pendingComposerInsert: {
      agentId,
      text: trimmed,
      nonce,
      mode,
      ...(validImages ? { images: validImages } : {})
    }
  }));
}

export function setComposerDraft(ctx: WorkbenchStoreContext, key: string, text: string): void {
  if (!key) {
    return;
  }
  ctx.setState((prev) => {
    const current = ownRecordGet(prev.draftsByKey, key) ?? '';
    if (current === text) {
      return prev;
    }
    if (text.length === 0) {
      const nextDrafts = omitRecordKey(prev.draftsByKey, key);
      return nextDrafts === prev.draftsByKey ? prev : { ...prev, draftsByKey: nextDrafts };
    }
    return {
      ...prev,
      draftsByKey: withOwnRecordValue(prev.draftsByKey, key, text)
    };
  });
}

export function clearPendingComposerInsert(ctx: WorkbenchStoreContext): void {
  if (ctx.getState().pendingComposerInsert === null) {
    return;
  }
  ctx.setState((prev) => ({
    ...prev,
    pendingComposerInsert: null
  }));
}

export function setComposerAttachments(
  ctx: WorkbenchStoreContext,
  composerKey: string,
  next: PersistedUnsentAttachments
): void {
  const key = composerKey.trim();
  if (!key) {
    return;
  }
  const hasImages = Boolean(next.images && next.images.length > 0);
  const hasFiles = Boolean(next.files && next.files.length > 0);
  ctx.setState((prev) => ({
    ...prev,
    unsentAttachmentsByKey:
      !hasImages && !hasFiles
        ? omitRecordKey(prev.unsentAttachmentsByKey, key)
        : withOwnRecordValue(prev.unsentAttachmentsByKey, key, {
            ...(hasImages ? { images: next.images } : {}),
            ...(hasFiles ? { files: next.files } : {})
          })
  }));
}

export function setComposerChips(
  ctx: WorkbenchStoreContext,
  composerKey: string,
  next: ComposerChipState | null
): void {
  const key = composerKey.trim();
  if (!key) {
    return;
  }
  ctx.setState((prev) => ({
    ...prev,
    unsentChipsByKey:
      !next || !hasAnyComposerChips(next)
        ? omitRecordKey(prev.unsentChipsByKey, key)
        : withOwnRecordValue(prev.unsentChipsByKey, key, next)
  }));
}

export function setAgentScrollTop(
  ctx: WorkbenchStoreContext,
  agentId: string,
  scrollTop: number
): void {
  const cleanId = agentId.trim();
  if (!cleanId || !Number.isFinite(scrollTop)) {
    return;
  }
  const clamped = Math.max(0, Math.round(scrollTop));
  const current = ctx.getState();
  if (ownRecordGet(current.scrollTopByAgent, cleanId) === clamped) {
    return;
  }
  ctx.setStateSilent({
    ...current,
    scrollTopByAgent: withOwnRecordValue(current.scrollTopByAgent, cleanId, clamped)
  });
  ctx.scheduleWorkspaceSnapshotPersist();
}

export function restorePreviousDraft(ctx: WorkbenchStoreContext, agentId: string): void {
  const cleanAgentId = agentId.trim();
  if (!cleanAgentId) {
    return;
  }
  const savedDraft = ownRecordGet(ctx.getState().previousDraftByAgent, cleanAgentId);
  if (savedDraft === undefined) {
    return;
  }
  const insertNonce = ctx.nextComposerInsertNonce();
  const draftKey = `agent:${cleanAgentId}`;
  ctx.setState((prev) => ({
    ...prev,
    previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, cleanAgentId),
    draftsByKey: withOwnRecordValue(prev.draftsByKey, draftKey, savedDraft),
    composerFocusNonce: prev.composerFocusNonce + 1,
    pendingComposerInsert: {
      agentId: cleanAgentId,
      text: savedDraft,
      nonce: insertNonce,
      mode: 'replace'
    }
  }));
}

export function dismissPreviousDraft(ctx: WorkbenchStoreContext, agentId: string): void {
  const cleanAgentId = agentId.trim();
  if (!cleanAgentId) {
    return;
  }
  ctx.setState((prev) => {
    if (!Object.hasOwn(prev.previousDraftByAgent, cleanAgentId)) {
      return prev;
    }
    return {
      ...prev,
      previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, cleanAgentId)
    };
  });
}

export function selectInspectorTurn(ctx: WorkbenchStoreContext, turnId: string): void {
  ctx.setState((prev) => ({ ...prev, selectedInspectorTurnId: turnId }));
}

export function openCitation(
  ctx: WorkbenchStoreContext,
  docId: string,
  startLine: number,
  endLine: number
): void {
  ctx.setState((prev) => ({
    ...prev,
    activeCitation: { docId, startLine, endLine }
  }));
}

export function closeCitation(ctx: WorkbenchStoreContext): void {
  ctx.setState((prev) => ({ ...prev, activeCitation: null }));
}
