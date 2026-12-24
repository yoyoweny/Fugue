import type { WorkbenchDataset } from './workbench-types';
import { WorkbenchStorePlatformLayer } from './slices/store-platform-layer';
import type { WorkbenchStoreOptions } from './slices/types';

export {
  resolveActiveThinkingCapability,
  type LocalePreference,
  type ResolvedThinkingCapability,
  type SendShortcutPreference,
  type ThemePreference
} from './store-helpers';

export type {
  PersistedUnsentAttachments,
  WorkspaceSnapshotV1
} from './workspace-snapshot';

export { deriveAcpAgentHealth, deriveAcpHealthMap } from './slices/acp-slice';

export {
  useActiveAgentState,
  useAgentMessages,
  useWorkbenchSelector,
  type ActiveAgentStateSlice,
  type SubscribableWorkbenchStore
} from './selectors';

export {
  AUTO_CHECK_INTERVAL_MS,
  DIFF_UNDO_TOAST_DURATION_MS,
  GENERAL_PROJECT_ID,
  WORKSPACE_DIFF_DEBOUNCE_MS,
  type AcpPresetHealthStatus,
  type AcpPresetHealthView,
  type AcpScanSummary,
  type ActiveCitationModal,
  type ActiveMainView,
  type AgentContextProjectionStatus,
  type AgentRunActivity,
  type AppUpdateNotice,
  type CreateNewChatOptions,
  type CreateStandaloneChatOptions,
  type CreateWorkbenchAgentInput,
  type DiffUndoToastState,
  type NativeResourceCleanupPayload,
  type NewChatDraftState,
  type RemoteExecutionTarget,
  type RevertDiffHunkInput,
  type SendPromptOptions,
  type SystemAlertItem,
  type UpdateAgentConfigPatch,
  type UpdateCheckSource,
  type WorkbenchState,
  type WorkbenchStoreOptions
} from './slices/types';

/**
 * Reactive Desktop Workbench state engine supporting both:
 * - Live authenticated daemon mode (JSON-RPC 2.0 + gapless SSE + 60fps rAF stream coalescing)
 * - Interactive Demo Mode (opt-in fixtures when explicitly requested or in unit tests)
 */
export class WorkbenchStore extends WorkbenchStorePlatformLayer {
  constructor(initialDataset?: WorkbenchDataset, options?: WorkbenchStoreOptions) {
    super(initialDataset, options);
  }
}
