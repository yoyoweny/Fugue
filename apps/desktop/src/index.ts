import type { DaemonHandshakeBeacon, EventEnvelope } from '@fugue/protocol';

export interface DesktopGatewayConnectionConfig {
  beacon: DaemonHandshakeBeacon;
  daemonToken: string;
}

export type EnvelopeSubscriber = (envelope: EventEnvelope) => void;

export {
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
  type SubscribeEventsOptions
} from './services/daemon-client';

export {
  NATIVE_MENU_ACTION_EVENT,
  READ_ONLY_VOLUME_PREFIX,
  UPDATER_PROGRESS_EVENT,
  computeUpdateProgress,
  createTauriUpdaterClient,
  getDataDirPath,
  listenNativeMenuActions,
  openExternalUrl,
  parseUpdaterError,
  revealDataDir,
  syncNativeMenuLocale,
  type AppUpdateInfo,
  type AppUpdateProgress,
  type AppUpdateState,
  type AppUpdateStatus,
  type CreateTauriUpdaterClientOptions,
  type UpdaterClient,
  type UpdaterProgressListener,
  type UpdaterProgressPayload
} from './services/updater-client';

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
  computeStateCardDiff,
  computeSweetSpotGauge,
  parseCitations,
  type ActiveFocusSlotDiff,
  type CacheHitMetrics,
  type CitationBadgeSegment,
  type CitationSegment,
  type CitationTextSegment,
  type LatencyBand,
  type ModifiedFileLedgerDiff,
  type RuledOutHypothesisDiff,
  type StateCardDiff,
  type StringSlotDiff,
  type SweetSpotGaugeMetrics,
  type SweetSpotHealthStatus,
  type SweetSpotLimitsInput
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
  type PendingToolApproval,
  type PendingUserChoice,
  type ResolvedUserChoice,
  type RightPanelTabId,
  type SideChatTurn,
  type WorkbenchDataset,
  type WorkbenchTabId
} from './state/demo-data';

export {
  AUTO_CHECK_INTERVAL_MS,
  GENERAL_PROJECT_ID,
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
