import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  JsonRpcErrorFrame,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcSuccess
} from '@fugue/protocol';
import { redactKeyFragments } from '@fugue/providers';
import { SandboxViolationError } from '@fugue/tools';
import type { CloudConnector } from '../cloud-connector.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError
} from '../orchestrator.js';
import { isRecord } from '../rpc/rpc-utils.js';
import { readRequestBodyWithLimit, writeJson } from './auth-guard.js';
import {
  JSON_RPC_DOMAIN_ERROR,
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR,
  RpcInvalidParamsError,
  SYNC_MUTATION_RPC_METHODS,
  type RpcMethodHandler
} from './types.js';

export function makeRpcSuccess<T>(id: string | number, result: T): JsonRpcSuccess<T> {
  return {
    jsonrpc: '2.0',
    id,
    result
  };
}

export function makeRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcErrorFrame {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {})
    }
  };
}

export class GatewayRpcRouter {
  private readonly methods = new Map<string, RpcMethodHandler>();
  private readonly maxBodyBytes: number;
  private readonly cloudConnector?: CloudConnector;

  constructor(options: { maxBodyBytes: number; cloudConnector?: CloudConnector }) {
    this.maxBodyBytes = options.maxBodyBytes;
    this.cloudConnector = options.cloudConnector;
  }

  registerMethod(method: string, handler: RpcMethodHandler): void {
    this.methods.set(method, handler);
  }

  async invokeRpcMethod(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    const handler = this.methods.get(method);
    if (!handler) {
      throw new OrchestratorValidationError(`Method not found: ${method}`);
    }
    const result = await handler(params);
    if (SYNC_MUTATION_RPC_METHODS.has(method)) {
      this.cloudConnector?.notifyLocalMutation();
    }
    return result;
  }

  async handleRpcRequest(
    req: IncomingMessage,
    res: ServerResponse,
    corsHeaders: Record<string, string>
  ): Promise<void> {
    let rawBody: string;
    try {
      rawBody = await readRequestBodyWithLimit(req, this.maxBodyBytes);
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        res.once('finish', () => {
          req.socket?.destroy();
        });
        writeJson(
          res,
          413,
          makeRpcError(null, JSON_RPC_INVALID_REQUEST, 'Request body exceeds limit.'),
          { ...corsHeaders, Connection: 'close' }
        );
        return;
      }
      writeJson(
        res,
        400,
        makeRpcError(null, JSON_RPC_PARSE_ERROR, 'Failed to read request body.'),
        corsHeaders
      );
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      writeJson(
        res,
        400,
        makeRpcError(null, JSON_RPC_PARSE_ERROR, 'Invalid JSON payload.'),
        corsHeaders
      );
      return;
    }

    if (
      !isRecord(parsed) ||
      parsed.jsonrpc !== '2.0' ||
      typeof parsed.method !== 'string' ||
      (typeof parsed.id !== 'string' && typeof parsed.id !== 'number')
    ) {
      writeJson(
        res,
        400,
        makeRpcError(null, JSON_RPC_INVALID_REQUEST, 'Malformed JSON-RPC 2.0 request.'),
        corsHeaders
      );
      return;
    }

    const rpcReq: JsonRpcRequest = {
      jsonrpc: '2.0',
      id: parsed.id,
      method: parsed.method,
      params: parsed.params
    };

    const handler = this.methods.get(rpcReq.method);
    if (!handler) {
      const response: JsonRpcResponse = makeRpcError(
        rpcReq.id,
        JSON_RPC_METHOD_NOT_FOUND,
        `Method not found: ${rpcReq.method}`
      );
      writeJson(res, 200, response, corsHeaders);
      return;
    }

    const paramsObj: Record<string, unknown> =
      rpcReq.params === undefined ? {} : isRecord(rpcReq.params) ? rpcReq.params : {};
    if (rpcReq.params !== undefined && !isRecord(rpcReq.params)) {
      const response: JsonRpcResponse = makeRpcError(
        rpcReq.id,
        JSON_RPC_INVALID_PARAMS,
        'JSON-RPC params must be an object when provided.'
      );
      writeJson(res, 200, response, corsHeaders);
      return;
    }

    try {
      const result = await handler(paramsObj);
      if (SYNC_MUTATION_RPC_METHODS.has(rpcReq.method)) {
        this.cloudConnector?.notifyLocalMutation();
      }
      const response: JsonRpcResponse = makeRpcSuccess(rpcReq.id, result);
      writeJson(res, 200, response, corsHeaders);
    } catch (err) {
      const isInvalidParams = err instanceof RpcInvalidParamsError;
      const isDomainErr =
        err instanceof CrossProjectIsolationError ||
        err instanceof OrchestratorValidationError ||
        err instanceof OrchestratorNotFoundError ||
        err instanceof SandboxViolationError ||
        err instanceof RangeError;
      const code = isInvalidParams
        ? JSON_RPC_INVALID_PARAMS
        : isDomainErr
          ? JSON_RPC_DOMAIN_ERROR
          : JSON_RPC_INTERNAL_ERROR;
      const message = redactKeyFragments(err instanceof Error ? err.message : String(err));
      const errorName = err instanceof Error ? err.name : 'Error';
      const response: JsonRpcResponse = makeRpcError(rpcReq.id, code, message, {
        errorType: errorName
      });
      writeJson(res, 200, response, corsHeaders);
    }
  }
}
