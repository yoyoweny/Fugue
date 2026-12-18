export {
  ABORT_RPC_TIMEOUT_MS,
  DEFAULT_RPC_TIMEOUT_MS,
  DEFAULT_SSE_STALE_TIMEOUT_MS,
  DaemonHttpError,
  DaemonRpcError,
  type CreateAgentRpcParams,
  type CreateStandaloneChatRpcParams,
  type DaemonConnectionInfo,
  type DaemonGatewayClientOptions,
  type DaemonRpcCaller,
  type EventStreamStatus,
  type EventStreamSubscription,
  type FetchFn,
  type PickWorkspaceDirectoryOptions,
  type ResolveDaemonConnectionOptions,
  type ResolvedDaemonConnection,
  type SubscribeAllEventsOptions,
  type SubscribeEventsOptions,
  type SystemResourceProfileSnapshot,
  type SystemResourceStatusRpcResult,
  type SystemResourceStatusSnapshot
} from './types';

export {
  pickWorkspaceDirectory,
  resolveDaemonConnection,
  restartDaemonConnection
} from './rpc-transport';

export { DaemonGatewayClient } from './daemon-client';
export type { DaemonCloudApi } from './cloud-api';
export type { DaemonKbSettingsApi } from './kb-settings-api';
export type { DaemonProjectApi } from './project-api';
export type { DaemonProviderApi } from './provider-api';
export type { DaemonSessionApi } from './session-api';
export type { DaemonWorkbenchApi } from './workbench-api';
