import type { AgentEngineType, ChatImageAttachment, ExtractedDocumentFormat } from '@fugue/protocol';
import type {
  ArtifactPreviewLanguage,
  RightPanelTabId,
  WorkbenchPaneTab,
  WorkbenchPaneTabKind
} from '../workbench-types';
import type { ActiveMainView, NewChatDraftState } from '../slices/types';

export const WORKSPACE_SNAPSHOT_STORAGE_KEY = 'fugue.workspace.snapshot.v1';
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
export const MAX_ARTIFACT_CODE_SNAPSHOT_CHARS = 256 * 1024;
export const MAX_FILE_ATTACHMENT_SNAPSHOT_CHARS = 64 * 1024;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface SnapshotFileAttachment {
  id: string;
  fileName: string;
  mimeType?: string;
  format: ExtractedDocumentFormat;
  textContent: string;
  sizeBytes?: number;
  truncated?: boolean;
}

export interface PersistedUnsentAttachments {
  images?: ChatImageAttachment[];
  files?: SnapshotFileAttachment[];
}

export interface PersistedEngineSelection {
  engineType: AgentEngineType;
  modelId?: string;
}

export interface WorkspaceSnapshotV1 {
  version: 1;
  savedAt: number;
  activeProjectId: string;
  activeAgentId: string;
  activeMainView: ActiveMainView;
  newChatDraft: NewChatDraftState | null;
  lastSelectedEngine?: PersistedEngineSelection;
  sidebarOpen: boolean;
  collapsedProjects: string[];
  pinnedProjectIds: string[];
  unreadAgentIds: string[];
  inspectorOpen: boolean;
  rightPanelTab: RightPanelTabId;
  workbenchTabsByAgent: Record<string, WorkbenchPaneTab[]>;
  activeWorkbenchTabIdByAgent: Record<string, string>;
  draftsByKey: Record<string, string>;
  unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments>;
  scrollTopByAgent: Record<string, number>;
}

export interface RestoredSessionTarget {
  activeProjectId: string;
  activeAgentId: string;
  activeMainView: ActiveMainView;
  newChatDraft: NewChatDraftState | null;
  lastSelectedEngine?: PersistedEngineSelection;
  sidebarOpen: boolean;
  collapsedProjects: string[];
  pinnedProjectIds: string[];
  unreadAgentIds: string[];
  inspectorOpen: boolean;
  rightPanelTab: RightPanelTabId;
  workbenchTabsByAgent: Record<string, WorkbenchPaneTab[]>;
  activeWorkbenchTabIdByAgent: Record<string, string>;
  draftsByKey: Record<string, string>;
  unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments>;
  scrollTopByAgent: Record<string, number>;
}

export const VALID_MAIN_VIEWS: ReadonlySet<string> = new Set<ActiveMainView>([
  'chat',
  'collab',
  'knowledge'
]);

export const VALID_RIGHT_TABS: ReadonlySet<string> = new Set<RightPanelTabId>([
  'diff',
  'files',
  'terminal',
  'side-chat',
  'preview',
  'artifact',
  'inspector',
  'swarm'
]);

export const VALID_TAB_KINDS: ReadonlySet<string> = new Set<WorkbenchPaneTabKind>([
  'new-tab',
  'files',
  'terminal',
  'diff',
  'browser',
  'artifact',
  'subchat',
  'swarm',
  'inspector'
]);

export const VALID_ARTIFACT_LANGS: ReadonlySet<string> = new Set<ArtifactPreviewLanguage>([
  'html',
  'svg',
  'mermaid'
]);
