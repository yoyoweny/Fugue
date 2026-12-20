import type { RightPanelTabId } from '../workbench-types';
import type { ActiveMainView } from '../slices/types';
import {
  getDefaultStorage,
  normalizeNumberMap,
  normalizeStringArray,
  normalizeStringMap,
  sanitizeDraftState,
  sanitizeEngineSelection,
  sanitizeUnsentAttachmentsMap,
  sanitizeWorkbenchTabsMap
} from './sanitizers';
import {
  MAX_SNAPSHOT_BYTES,
  VALID_MAIN_VIEWS,
  VALID_RIGHT_TABS,
  WORKSPACE_SNAPSHOT_STORAGE_KEY,
  type StorageLike,
  type WorkspaceSnapshotV1
} from './types';

export function readWorkspaceSnapshot(
  storage: StorageLike | undefined = getDefaultStorage()
): WorkspaceSnapshotV1 | null {
  if (!storage) {
    return null;
  }
  try {
    const rawText = storage.getItem(WORKSPACE_SNAPSHOT_STORAGE_KEY);
    if (!rawText) {
      return null;
    }
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      return null;
    }
    const activeMainView =
      typeof parsed.activeMainView === 'string' && VALID_MAIN_VIEWS.has(parsed.activeMainView)
        ? (parsed.activeMainView as ActiveMainView)
        : 'chat';
    const rightPanelTab =
      typeof parsed.rightPanelTab === 'string' && VALID_RIGHT_TABS.has(parsed.rightPanelTab)
        ? (parsed.rightPanelTab as RightPanelTabId)
        : 'diff';

    return {
      version: 1,
      savedAt:
        typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0,
      activeProjectId: typeof parsed.activeProjectId === 'string' ? parsed.activeProjectId : '',
      activeAgentId: typeof parsed.activeAgentId === 'string' ? parsed.activeAgentId : '',
      activeMainView,
      newChatDraft: sanitizeDraftState(parsed.newChatDraft),
      ...(sanitizeEngineSelection(parsed.lastSelectedEngine) !== undefined
        ? { lastSelectedEngine: sanitizeEngineSelection(parsed.lastSelectedEngine) }
        : {}),
      sidebarOpen: typeof parsed.sidebarOpen === 'boolean' ? parsed.sidebarOpen : true,
      collapsedProjects: normalizeStringArray(parsed.collapsedProjects),
      pinnedProjectIds: normalizeStringArray(parsed.pinnedProjectIds),
      unreadAgentIds: normalizeStringArray(parsed.unreadAgentIds),
      inspectorOpen: typeof parsed.inspectorOpen === 'boolean' ? parsed.inspectorOpen : false,
      rightPanelTab,
      workbenchTabsByAgent: sanitizeWorkbenchTabsMap(parsed.workbenchTabsByAgent),
      activeWorkbenchTabIdByAgent: normalizeStringMap(parsed.activeWorkbenchTabIdByAgent),
      draftsByKey: normalizeStringMap(parsed.draftsByKey),
      unsentAttachmentsByKey: sanitizeUnsentAttachmentsMap(parsed.unsentAttachmentsByKey, true),
      scrollTopByAgent: normalizeNumberMap(parsed.scrollTopByAgent)
    };
  } catch {
    return null;
  }
}

export function writeWorkspaceSnapshot(
  snapshot: WorkspaceSnapshotV1,
  storage: StorageLike | undefined = getDefaultStorage()
): boolean {
  if (!storage) {
    return false;
  }
  const normalized: WorkspaceSnapshotV1 = {
    ...snapshot,
    version: 1,
    savedAt: snapshot.savedAt || Date.now(),
    workbenchTabsByAgent: sanitizeWorkbenchTabsMap(snapshot.workbenchTabsByAgent),
    unsentAttachmentsByKey: sanitizeUnsentAttachmentsMap(snapshot.unsentAttachmentsByKey, true)
  };

  let serialized = JSON.stringify(normalized);
  if (serialized.length > MAX_SNAPSHOT_BYTES) {
    // Drop heavy base64 images first so drafts, tabs, scroll positions, and text files always persist.
    const compact: WorkspaceSnapshotV1 = {
      ...normalized,
      unsentAttachmentsByKey: sanitizeUnsentAttachmentsMap(snapshot.unsentAttachmentsByKey, false)
    };
    serialized = JSON.stringify(compact);
  }

  try {
    storage.setItem(WORKSPACE_SNAPSHOT_STORAGE_KEY, serialized);
    return true;
  } catch {
    try {
      const minimal: WorkspaceSnapshotV1 = {
        ...normalized,
        unsentAttachmentsByKey: {}
      };
      storage.setItem(WORKSPACE_SNAPSHOT_STORAGE_KEY, JSON.stringify(minimal));
      return true;
    } catch {
      return false;
    }
  }
}
