import { randomUUID } from 'node:crypto';
import type {
  BrowserActRequest,
  BrowserActResult,
  BrowserBridgeDriver,
  BrowserConsoleEntry,
  BrowserGateStatus,
  BrowserInspectRequest,
  BrowserInspectResult,
  BrowserOpenRequest,
  BrowserOpenResult,
  BrowserScreenshotRequest,
  BrowserScreenshotResult
} from '@fugue/tools';

const DEFAULT_BROWSER_IPC_TIMEOUT_MS = 25_000;

interface DaemonBrowserIpcResponsePayload {
  tabId?: string;
  url?: string;
  title?: string;
  domSummary?: string;
  textSummary?: string;
  consoleErrors?: Array<string | BrowserConsoleEntry>;
  mimeType?: 'image/png' | 'image/jpeg';
  dataBase64?: string;
  width?: number;
  height?: number;
  executed?: boolean;
  ok?: boolean;
  detail?: string;
  gate?: BrowserGateStatus;
  gateDetected?: BrowserGateStatus;
}

interface DaemonBrowserIpcResponse {
  type: 'fugue:browser-rpc:response';
  requestId: string;
  ok: boolean;
  result?: DaemonBrowserIpcResponsePayload;
  error?: string;
}

/**
 * Creates a `BrowserBridgeDriver` communicating over Node parent IPC (`process.send` /
 * `process.on('message')`) with the Electron main process `ElectronBrowserViewManager`.
 */
export function createNodeIpcBrowserBridgeDriver(options?: {
  send?: (msg: unknown) => void;
  subscribe?: (listener: (msg: unknown) => void) => () => void;
  timeoutMs?: number;
}): { driver: BrowserBridgeDriver; dispose: () => void } | undefined {
  const sendFn =
    options?.send ??
    (typeof process.send === 'function'
      ? (msg: unknown) => {
          process.send!(msg);
        }
      : undefined);
  if (!sendFn) {
    return undefined;
  }

  const timeoutMs = Math.max(1_000, options?.timeoutMs ?? DEFAULT_BROWSER_IPC_TIMEOUT_MS);
  const pending = new Map<
    string,
    {
      resolve: (payload: DaemonBrowserIpcResponsePayload) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const onMessage = (raw: unknown): void => {
    if (
      !raw ||
      typeof raw !== 'object' ||
      (raw as { type?: unknown }).type !== 'fugue:browser-rpc:response'
    ) {
      return;
    }
    const res = raw as DaemonBrowserIpcResponse;
    const entry = pending.get(res.requestId);
    if (!entry) {
      return;
    }
    pending.delete(res.requestId);
    clearTimeout(entry.timer);
    if (!res.ok) {
      entry.reject(new Error(res.error || 'Browser IPC request failed.'));
      return;
    }
    entry.resolve(res.result ?? {});
  };

  const unsubscribe = options?.subscribe
    ? options.subscribe(onMessage)
    : (() => {
        process.on('message', onMessage);
        return () => {
          process.off('message', onMessage);
        };
      })();

  const callIpc = (
    method: 'open' | 'inspect' | 'screenshot' | 'act',
    params: Record<string, unknown>
  ): Promise<DaemonBrowserIpcResponsePayload> =>
    new Promise<DaemonBrowserIpcResponsePayload>((resolve, reject) => {
      const requestId = `br_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timed out waiting for Electron browser IPC "${method}" response.`));
      }, timeoutMs);
      timer.unref?.();
      pending.set(requestId, { resolve, reject, timer });
      try {
        sendFn({
          type: 'fugue:browser-rpc:request',
          requestId,
          method,
          params
        });
      } catch (err) {
        pending.delete(requestId);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

  const normalizeConsoleErrors = (
    raw?: Array<string | BrowserConsoleEntry>
  ): BrowserConsoleEntry[] => {
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((item) =>
      typeof item === 'string' ? { level: 'error', message: item } : item
    );
  };

  const driver: BrowserBridgeDriver = {
    async open(req: BrowserOpenRequest): Promise<BrowserOpenResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const res = await callIpc('open', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        url: req.url
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        tabId: res.tabId || defaultTabId,
        url: res.url || req.url,
        ...(res.title !== undefined ? { title: res.title } : {}),
        ...(gate !== undefined ? { gate } : {})
      };
    },
    async inspect(req: BrowserInspectRequest): Promise<BrowserInspectResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const res = await callIpc('inspect', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        ...(req.selector !== undefined ? { selector: req.selector } : {})
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        tabId: res.tabId || defaultTabId,
        url: res.url || '',
        title: res.title || '',
        textSummary: res.textSummary ?? res.domSummary ?? '',
        consoleErrors: normalizeConsoleErrors(res.consoleErrors),
        ...(gate !== undefined ? { gate } : {})
      };
    },
    async screenshot(req: BrowserScreenshotRequest): Promise<BrowserScreenshotResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const format = req.format === 'jpeg' ? 'jpeg' : 'png';
      const res = await callIpc('screenshot', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        format
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        tabId: res.tabId || defaultTabId,
        url: res.url || '',
        mimeType: res.mimeType ?? (format === 'jpeg' ? 'image/jpeg' : 'image/png'),
        dataBase64: res.dataBase64 ?? '',
        ...(res.width !== undefined ? { width: res.width } : {}),
        ...(res.height !== undefined ? { height: res.height } : {}),
        ...(gate !== undefined ? { gate } : {})
      };
    },
    async act(req: BrowserActRequest): Promise<BrowserActResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const res = await callIpc('act', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        action: req.action,
        ...(req.selector !== undefined ? { selector: req.selector } : {}),
        ...(req.text !== undefined ? { value: req.text, text: req.text } : {}),
        ...(req.deltaY !== undefined ? { deltaY: req.deltaY } : {})
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        ok: res.ok ?? res.executed !== false,
        tabId: res.tabId || defaultTabId,
        url: res.url || '',
        ...(res.title !== undefined ? { title: res.title } : {}),
        ...(res.detail !== undefined ? { detail: res.detail } : {}),
        ...(gate !== undefined ? { gate } : {})
      };
    }
  };

  const dispose = (): void => {
    unsubscribe();
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Local engine shutting down.'));
    }
    pending.clear();
  };

  return { driver, dispose };
}
