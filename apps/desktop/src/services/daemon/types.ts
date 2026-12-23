import type {
  AgentEngineType,
  DaemonHandshakeBeacon,
  ExecutionPermissionMode,
  ReasoningEffortLevel,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import type { EnvelopeSubscriber } from '../../index';
import type { DesktopBridgeTestOptions } from '../desktop-bridge';

export type FetchFn = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface DaemonConnectionInfo {
  port: number;
  daemonToken: string;
  baseUrl: string;
}

export type ResolvedDaemonConnection =
  | {
      mode: 'live';
      connection: DaemonConnectionInfo;
      source: 'desktop-ipc' | 'env';
    }
  | {
      mode: 'error';
      reason: string;
      source: 'desktop-ipc';
    }
  | {
      mode: 'demo';
      reason: string;
    };

export interface ResolveDaemonConnectionOptions {
  /** Optional injectable Electron desktop API bridge for deterministic tests. */
  desktopBridge?: DesktopBridgeTestOptions['desktopBridge'];
  /** Optional injectable desktop IPC invoker for deterministic tests. */
  invokeDesktopIpc?: <T>(command: string) => Promise<T>;
  /** @deprecated Legacy alias for `invokeDesktopIpc`, kept for backward-compatible test stubs. */
  invokeTauri?: <T>(command: string) => Promise<T>;
  /** Optional explicit fallback URL & token (e.g., remote preview dev env). */
  envBaseUrl?: string;
  envDaemonToken?: string;
}

export interface PickWorkspaceDirectoryOptions {
  /** Optional injectable Electron desktop API bridge for deterministic tests. */
  desktopBridge?: DesktopBridgeTestOptions['desktopBridge'];
  /** Optional injectable desktop IPC invoker for deterministic tests. */
  invokeDesktopIpc?: <T>(command: string) => Promise<T>;
  /** @deprecated Legacy alias for `invokeDesktopIpc`, kept for backward-compatible test stubs. */
  invokeTauri?: <T>(command: string) => Promise<T>;
}

export class DaemonHttpError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly body?: unknown;

  constructor(status: number, message: string, errorCode?: string, body?: unknown) {
    super(message);
    this.name = 'DaemonHttpError';
    this.status = status;
    this.errorCode = errorCode;
    this.body = body;
  }
}

export class DaemonRpcError extends Error {
  readonly code: number;
  readonly method: string;
  readonly data?: unknown;

  constructor(code: number, message: string, method: string, data?: unknown) {
    super(message);
    this.name = 'DaemonRpcError';
    this.code = code;
    this.method = method;
    this.data = data;
  }
}

export const DEFAULT_RPC_TIMEOUT_MS = 30_000;
export const ABORT_RPC_TIMEOUT_MS = 3_500;
export const DEFAULT_SSE_STALE_TIMEOUT_MS = 35_000;

export interface DaemonGatewayClientOptions {
  baseUrl?: string;
  beacon?: DaemonHandshakeBeacon;
  daemonToken: string;
  /** Optional stable per-client identifier used for server-side SSE socket eviction. */
  clientId?: string;
  fetchImpl?: FetchFn;
  defaultReconnectDelayMs?: number;
  defaultMaxReconnectAttempts?: number;
  defaultRpcTimeoutMs?: number;
  defaultSseStaleTimeoutMs?: number;
}

export type EventStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export interface SubscribeEventsOptions {
  projectId: string;
  lastSeenSeq?: number;
  clientId?: string;
  onEnvelope: EnvelopeSubscriber;
  onError?: (error: Error) => void;
  onStatusChange?: (status: EventStreamStatus) => void;
  /** Invoked when a dropped SSE stream re-establishes successfully so callers can reconcile state. */
  onReconnect?: () => void;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectAttempts?: number;
  staleTimeoutMs?: number;
}

export interface SubscribeAllEventsOptions {
  lastSeenSeqByProject?: Readonly<Record<string, number>>;
  /** Live supplier for per-project sequence cursors sent in `X-Fugue-Project-Cursors` on connect/reconnect. */
  getProjectCursors?: () => Readonly<Record<string, number>>;
  /** Optional fallback projectId if connected to an older daemon without `scope=all`. */
  fallbackProjectId?: string;
  onEnvelope: EnvelopeSubscriber;
  onError?: (error: Error) => void;
  onStatusChange?: (status: EventStreamStatus) => void;
  /** Invoked when a dropped SSE stream re-establishes successfully so callers can reconcile state. */
  onReconnect?: () => void;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectAttempts?: number;
  staleTimeoutMs?: number;
}

export interface CreateAgentRpcParams {
  agentId?: string;
  projectId: string;
  displayName: string;
  engineType?: AgentEngineType;
  modelId: string;
  providerId?: string;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface CreateStandaloneChatRpcParams {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  providerId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
}

export interface EventStreamSubscription {
  close(): void;
  getLastSeenSeq(): number;
  getProjectCursors?(): Record<string, number>;
  readonly done: Promise<void>;
}

export type DaemonRpcCaller = <TResult = unknown, TParams = Record<string, unknown>>(
  method: string,
  params?: TParams,
  signal?: AbortSignal,
  timeoutMs?: number
) => Promise<TResult>;

export interface SystemResourceProfileSnapshot {
  cpuCores: number;
  totalMemGb: number;
  freeMemGb: number;
  platform: string;
  arch: string;
  tier: 'constrained' | 'balanced' | 'high_capacity';
  maxConcurrentRuns: number;
  maxConcurrentHeavyTools: number;
}

export interface SystemResourceStatusSnapshot {
  profile: SystemResourceProfileSnapshot;
  activeRuns: number;
  activeHeavyTools: number;
  queuedHeavyTools: number;
}

export interface SystemResourceStatusRpcResult {
  status: SystemResourceStatusSnapshot | null;
}
