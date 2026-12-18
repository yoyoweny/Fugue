export { readWorkspaceSnapshot, writeWorkspaceSnapshot } from './snapshot/persistence';
export { resolveRestoredSessionTarget } from './snapshot/reconcile';
export { sanitizeWorkbenchTabsMap } from './snapshot/sanitizers';
export {
  WORKSPACE_SNAPSHOT_STORAGE_KEY,
  type PersistedUnsentAttachments,
  type RestoredSessionTarget,
  type SnapshotFileAttachment,
  type StorageLike,
  type WorkspaceSnapshotV1
} from './snapshot/types';
