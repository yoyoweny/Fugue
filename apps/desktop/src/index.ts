import type { DaemonHandshakeBeacon, EventEnvelope } from '@consumagent/protocol';

export interface DesktopGatewayConnectionConfig {
  beacon: DaemonHandshakeBeacon;
  daemonToken: string;
}

export type EnvelopeSubscriber = (envelope: EventEnvelope) => void;

export {
  DaemonGatewayClient,
  DaemonHttpError,
  DaemonRpcError,
  resolveDaemonConnection,
  type CreateAgentRpcParams,
  type DaemonConnectionInfo,
  type DaemonGatewayClientOptions,
  type EventStreamStatus,
  type EventStreamSubscription,
  type FetchFn,
  type ResolveDaemonConnectionOptions,
  type ResolvedDaemonConnection,
  type SubscribeEventsOptions
} from './services/daemon-client';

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
  type BridgeFallbackNotice,
  type ChatTurnMessage,
  type InspectorCompactionRecord,
  type InspectorTurnTelemetry,
  type MultiAgentDiffCard,
  type PendingToolApproval,
  type WorkbenchDataset,
  type WorkbenchTabId
} from './state/demo-data';

export {
  WorkbenchStore,
  type ActiveCitationModal,
  type CreateWorkbenchAgentInput,
  type WorkbenchState
} from './state/workbench-store';
