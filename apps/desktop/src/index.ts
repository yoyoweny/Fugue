import type { DaemonHandshakeBeacon, EventEnvelope } from '@fugue/protocol';

export interface DesktopGatewayConnectionConfig {
  beacon: DaemonHandshakeBeacon;
  daemonToken: string;
}

export type EnvelopeSubscriber = (envelope: EventEnvelope) => void;

export {
  ABORT_RPC_TIMEOUT_MS,
  DEFAULT_RPC_TIMEOUT_MS,
  DEFAULT_SSE_STALE_TIMEOUT_MS,
  DaemonGatewayClient,
  DaemonHttpError,
  DaemonRpcError,
  pickWorkspaceDirectory,
  resolveDaemonConnection,
  restartDaemonConnection,
  type CreateAgentRpcParams,
  type CreateStandaloneChatRpcParams,
  type DaemonConnectionInfo,
  type DaemonGatewayClientOptions,
  type EventStreamStatus,
  type EventStreamSubscription,
  type FetchFn,
  type PickWorkspaceDirectoryOptions,
  type ResolveDaemonConnectionOptions,
  type ResolvedDaemonConnection,
  type SubscribeAllEventsOptions,
  type SubscribeEventsOptions
} from './services/daemon-client';

export {
  NATIVE_MENU_ACTION_EVENT,
  READ_ONLY_VOLUME_PREFIX,
  UPDATER_PROGRESS_EVENT,
  computeUpdateProgress,
  createTauriUpdaterClient,
  getDataDirPath,
  isTauriWebView,
  listenNativeMenuActions,
  openExternalUrl,
  parseUpdaterError,
  pickAndReadTextFile,
  revealDataDir,
  syncNativeMenuLocale,
  type AppUpdateInfo,
  type AppUpdateProgress,
  type AppUpdateState,
  type AppUpdateStatus,
  type CreateTauriUpdaterClientOptions,
  type PickedTextFileResult,
  type UpdaterClient,
  type UpdaterProgressListener,
  type UpdaterProgressPayload
} from './services/updater-client';

export {
  BROWSER_URL_CHANGED_EVENT,
  PTY_EXIT_EVENT,
  PTY_OUTPUT_EVENT,
  browserHideAll,
  browserTabAction,
  browserTabBounds,
  browserTabClose,
  browserTabNavigate,
  browserTabOpen,
  isNativeBrowserSupported,
  isNativePtySupported,
  listenBrowserUrlChanged,
  listenPtyExit,
  listenPtyOutput,
  ptyKill,
  ptyResize,
  ptySpawn,
  ptyWrite,
  type BrowserTabActionParams,
  type BrowserTabBoundsParams,
  type BrowserTabNavigateParams,
  type BrowserTabOpenParams,
  type BrowserUrlChangedEvent,
  type NativeBrowserAction,
  type NativeWorkbenchClientOptions,
  type PtyExitEvent,
  type PtyOutputEvent,
  type PtySpawnParams
} from './services/native-workbench-client';

export {
  StreamDeltaBatcher,
  type FrameScheduler,
  type StreamDeltaBatchFlush,
  type StreamDeltaBatcherOptions,
  type StreamDeltaChannel,
  type StreamDeltaFrame
} from './state/stream-buffer';

export {
  computeCacheHitMetrics,
  computeSessionEstimatedCost,
  computeStateCardDiff,
  computeSweetSpotGauge,
  computeTurnEstimatedCost,
  formatUsdCost,
  parseCitations,
  type ActiveFocusSlotDiff,
  type CacheHitMetrics,
  type CitationBadgeSegment,
  type CitationSegment,
  type CitationTextSegment,
  type LatencyBand,
  type ModifiedFileLedgerDiff,
  type RuledOutHypothesisDiff,
  type SessionEstimatedCost,
  type StateCardDiff,
  type StringSlotDiff,
  type SweetSpotGaugeMetrics,
  type SweetSpotHealthStatus,
  type SweetSpotLimitsInput,
  type TurnEstimatedCost,
  type TurnUsageCostInput
} from './state/inspector-metrics';

export {
  createDemoWorkbenchSnapshot,
  createEmptyWorkbenchDataset,
  type BridgeFallbackNotice,
  type ChatTurnMessage,
  type InspectorCompactionRecord,
  type InspectorTurnTelemetry,
  type KnowledgeDocumentExcerpt,
  type MultiAgentDiffCard,
  type OpenWorkbenchTabSpec,
  type PendingToolApproval,
  type PendingUserChoice,
  type ResolvedUserChoice,
  type RightPanelTabId,
  type SideChatTurn,
  type WorkbenchDataset,
  type WorkbenchPaneTab,
  type WorkbenchPaneTabKind,
  type WorkbenchTabId
} from './state/demo-data';

export {
  AUTO_CHECK_INTERVAL_MS,
  GENERAL_PROJECT_ID,
  WORKSPACE_DIFF_DEBOUNCE_MS,
  WorkbenchStore,
  resolveActiveThinkingCapability,
  type ActiveCitationModal,
  type ActiveMainView,
  type AgentContextProjectionStatus,
  type AgentRunActivity,
  type CreateNewChatOptions,
  type CreateStandaloneChatOptions,
  type CreateWorkbenchAgentInput,
  type LocalePreference,
  type NewChatDraftState,
  type ResolvedThinkingCapability,
  type SendShortcutPreference,
  type ThemePreference,
  type UpdateAgentConfigPatch,
  type WorkbenchState,
  type WorkbenchStoreOptions
} from './state/workbench-store';
