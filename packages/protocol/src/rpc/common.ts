export type {
  ExplicitReasoningEffort,
  ReasoningEffortLevel,
  ThinkingMetadataSource,
  ThinkingSupportMode
} from '../models.js';
export type {
  AcpConfigureAgentRpcParams,
  AcpConfigureAgentRpcResult,
  AcpListAgentsRpcResult,
  AcpRemoveCustomAgentRpcParams,
  AcpRemoveCustomAgentRpcResult
} from '../acp.js';
export type {
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudDeleteAccountRpcResult,
  CloudGetStatusRpcResult,
  CloudLanPairingInfo,
  CloudLogoutRpcResult,
  CloudProxyRemoteRpcParams,
  CloudProxyRemoteRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudRevokeDeviceRpcParams,
  CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcParams,
  CloudSetHostRelayRpcResult,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcParams,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams,
  CloudVerifyEmailRpcResult
} from '../cloud.js';

import type { EventEnvelope } from '../events.js';

export interface DaemonHandshakeBeacon {
  port: number;
  status: 'ready';
}

export interface JsonRpcRequest<TParams = unknown> {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: TParams;
}

export interface JsonRpcSuccess<TResult = unknown> {
  jsonrpc: '2.0';
  id: string | number;
  result: TResult;
}

export interface JsonRpcErrorFrame {
  jsonrpc: '2.0';
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse<TResult = unknown> = JsonRpcSuccess<TResult> | JsonRpcErrorFrame;

export interface SessionSubscribeRpcParams {
  projectId: string;
  lastSeenSeq?: number;
}

export interface SessionSubscribeRpcResult {
  projectId: string;
  lastSeenSeq: number;
  latestSeq: number;
  events: EventEnvelope[];
}
