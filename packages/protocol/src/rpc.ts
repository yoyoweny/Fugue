import type { EventEnvelope } from './events.js';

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

export interface SessionSendRpcParams {
  projectId: string;
  agentId: string;
  prompt: string;
  runId?: string;
  hardConstraints?: string[];
  activeSubPath?: string;
  compactFocus?: string;
}

export interface SessionSendRpcResult {
  projectId: string;
  agentId: string;
  runId: string;
  accepted: boolean;
}

export interface SessionApproveToolRpcParams {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  approved: boolean;
  feedback?: string;
}

export interface SessionApproveToolRpcResult {
  ok: boolean;
  callId: string;
  approved: boolean;
}

export interface SessionAbortRpcParams {
  projectId: string;
  agentId: string;
  runId?: string;
}

export interface SessionAbortRpcResult {
  ok: boolean;
  aborted: boolean;
}
