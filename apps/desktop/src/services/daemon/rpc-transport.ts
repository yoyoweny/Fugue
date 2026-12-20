import type { JsonRpcRequest, JsonRpcResponse } from '@fugue/protocol';
import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc
} from '../desktop-bridge';
import {
  DaemonHttpError,
  DaemonRpcError,
  type DaemonConnectionInfo,
  type DaemonGatewayClientOptions,
  type FetchFn,
  type PickWorkspaceDirectoryOptions,
  type ResolveDaemonConnectionOptions,
  type ResolvedDaemonConnection
} from './types';

export interface DaemonRpcTransportContext {
  readonly baseUrl: string;
  readonly daemonToken: string;
  readonly fetchImpl: FetchFn;
  readonly defaultRpcTimeoutMs: number;
  nextRequestId(): number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeBaseUrl(options: DaemonGatewayClientOptions): string {
  if (options.baseUrl) {
    return options.baseUrl.replace(/\/+$/, '');
  }
  if (options.beacon) {
    return `http://127.0.0.1:${options.beacon.port}`;
  }
  throw new Error('Local engine client requires either `baseUrl` or `beacon`.');
}

export function generateDaemonClientId(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) {
    return `fugue_${randomUuid.replace(/-/g, '').slice(0, 12)}`;
  }
  return `fugue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function buildDaemonHttpError(
  response: Response,
  fallbackPrefix: string
): Promise<DaemonHttpError> {
  let parsedBody: unknown;
  let errorCode: string | undefined;
  let detailMessage: string | undefined;

  try {
    const text = await response.text();
    if (text.trim().length > 0) {
      try {
        parsedBody = JSON.parse(text);
        if (isRecord(parsedBody)) {
          if (typeof parsedBody.error === 'string') {
            errorCode = parsedBody.error;
          }
          if (typeof parsedBody.message === 'string') {
            detailMessage = parsedBody.message;
          }
        }
      } catch {
        parsedBody = text;
        detailMessage = text;
      }
    }
  } catch {
    // Ignore secondary body read failures.
  }

  const message = detailMessage
    ? `${fallbackPrefix} (HTTP ${response.status}): ${detailMessage}`
    : `${fallbackPrefix} (HTTP ${response.status} ${response.statusText || 'Error'})`;

  return new DaemonHttpError(response.status, message, errorCode, parsedBody);
}

export async function executeDaemonRpcCall<TResult = unknown, TParams = Record<string, unknown>>(
  transport: DaemonRpcTransportContext,
  method: string,
  params?: TParams,
  signal?: AbortSignal,
  timeoutMs?: number
): Promise<TResult> {
  const requestId = transport.nextRequestId();
  const payload: JsonRpcRequest<TParams> = {
    jsonrpc: '2.0',
    id: requestId,
    method,
    ...(params !== undefined ? { params } : {})
  };

  const effectiveTimeoutMs = timeoutMs ?? transport.defaultRpcTimeoutMs;
  const useTimeout = Number.isFinite(effectiveTimeoutMs) && effectiveTimeoutMs > 0;
  const controller = useTimeout ? new AbortController() : undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onCallerAbort = (): void => {
    controller?.abort();
  };
  if (controller) {
    if (signal?.aborted) {
      controller.abort();
    } else if (signal) {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);
    (timer as { unref?: () => void }).unref?.();
  }

  let response: Response;
  try {
    response = await transport.fetchImpl(`${transport.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${transport.daemonToken}`
      },
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : signal
    });
  } catch (err) {
    if (timedOut) {
      throw new Error(`Local engine RPC "${method}" timed out after ${effectiveTimeoutMs}ms.`);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    signal?.removeEventListener('abort', onCallerAbort);
  }

  if (!response.ok) {
    throw await buildDaemonHttpError(response, `Local engine RPC "${method}" failed`);
  }

  const body: unknown = await response.json();
  if (!isRecord(body) || body.jsonrpc !== '2.0') {
    throw new DaemonRpcError(
      -32603,
      'Malformed JSON-RPC 2.0 response from local engine.',
      method,
      body
    );
  }

  const rpcResponse = body as unknown as JsonRpcResponse<TResult>;
  if ('error' in rpcResponse) {
    throw new DaemonRpcError(
      rpcResponse.error.code,
      rpcResponse.error.message,
      method,
      rpcResponse.error.data
    );
  }

  return rpcResponse.result;
}

/**
 * Resolves the active local daemon connection:
 * 1. Inside the desktop shell (Electron preload `window.fugueDesktop` or legacy test IPC stub),
 *    queries daemon connection details and surfaces an explicit `'error'` state on failure
 *    (never silently falling back to Demo Mode).
 * 2. In browser preview, honors explicit env configuration if provided.
 * 3. Otherwise falls back cleanly to Interactive Demo Mode without throwing.
 */
export async function resolveDaemonConnection(
  options: ResolveDaemonConnectionOptions = {}
): Promise<ResolvedDaemonConnection> {
  const bridge = getDesktopBridge(options);
  const ipcInvoker = options.invokeDesktopIpc ?? options.invokeTauri;
  if (bridge || ipcInvoker || hasLegacyTestIpcBridge()) {
    try {
      const info = bridge
        ? await bridge.getDaemonConnection()
        : ipcInvoker
          ? await ipcInvoker<DaemonConnectionInfo>('get_daemon_connection')
          : await invokeLegacyTestIpc<DaemonConnectionInfo>('get_daemon_connection');
      if (info && info.port > 0 && info.daemonToken && info.baseUrl) {
        return {
          mode: 'live',
          connection: info,
          source: 'desktop-ipc'
        };
      }
      return {
        mode: 'error',
        source: 'desktop-ipc',
        reason: 'Local engine handshake returned incomplete connection details.'
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        mode: 'error',
        source: 'desktop-ipc',
        reason: detail || 'Local Fugue engine failed to start.'
      };
    }
  }

  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const baseUrl = options.envBaseUrl ?? metaEnv?.VITE_DAEMON_URL;
  const daemonToken = options.envDaemonToken ?? metaEnv?.VITE_DAEMON_TOKEN;

  if (baseUrl && daemonToken) {
    try {
      const parsed = new URL(baseUrl);
      const port = parsed.port
        ? Number.parseInt(parsed.port, 10)
        : parsed.protocol === 'https:'
          ? 443
          : 80;
      return {
        mode: 'live',
        connection: {
          port: Number.isFinite(port) ? port : 0,
          daemonToken,
          baseUrl: baseUrl.replace(/\/+$/, '')
        },
        source: 'env'
      };
    } catch {
      return {
        mode: 'demo',
        reason: 'Invalid local engine URL format; switched to local preview mode.'
      };
    }
  }

  return {
    mode: 'demo',
    reason: 'Running in browser preview without desktop IPC; local preview mode enabled.'
  };
}

/**
 * Restarts the managed local Fugue daemon sidecar via Electron preload IPC (or legacy test stub)
 * and returns the refreshed live connection info or an explicit error state.
 */
export async function restartDaemonConnection(
  options: ResolveDaemonConnectionOptions = {}
): Promise<ResolvedDaemonConnection> {
  const bridge = getDesktopBridge(options);
  const ipcInvoker = options.invokeDesktopIpc ?? options.invokeTauri;
  if (!bridge && !ipcInvoker && !hasLegacyTestIpcBridge()) {
    return resolveDaemonConnection(options);
  }

  try {
    const info = bridge
      ? await bridge.restartDaemon()
      : ipcInvoker
        ? await ipcInvoker<DaemonConnectionInfo>('restart_daemon')
        : await invokeLegacyTestIpc<DaemonConnectionInfo>('restart_daemon');
    if (info && info.port > 0 && info.daemonToken && info.baseUrl) {
      return {
        mode: 'live',
        connection: info,
        source: 'desktop-ipc'
      };
    }
    return {
      mode: 'error',
      source: 'desktop-ipc',
      reason: 'Local engine restart returned incomplete connection details.'
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      mode: 'error',
      source: 'desktop-ipc',
      reason: detail || 'Failed to restart local Fugue engine.'
    };
  }
}

/**
 * Opens the native macOS/Windows/Linux folder picker via Electron preload IPC (or legacy test stub).
 * Returns the selected absolute directory path, or `null` if cancelled or running outside desktop shell.
 */
export async function pickWorkspaceDirectory(
  options: PickWorkspaceDirectoryOptions = {}
): Promise<string | null> {
  const bridge = getDesktopBridge(options);
  const ipcInvoker = options.invokeDesktopIpc ?? options.invokeTauri;
  if (!bridge && !ipcInvoker && !hasLegacyTestIpcBridge()) {
    return null;
  }

  try {
    const selected = bridge
      ? await bridge.pickWorkspaceDirectory()
      : ipcInvoker
        ? await ipcInvoker<string | null>('pick_workspace_directory')
        : await invokeLegacyTestIpc<string | null>('pick_workspace_directory');
    if (typeof selected === 'string') {
      const trimmed = selected.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}
