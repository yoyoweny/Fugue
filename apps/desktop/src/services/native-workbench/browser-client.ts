import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc
} from '../desktop-bridge';
import {
  BROWSER_TITLE_CHANGED_EVENT,
  BROWSER_URL_CHANGED_EVENT,
  type BrowserAgentOpenedEvent,
  type BrowserTabActionParams,
  type BrowserTabBoundsParams,
  type BrowserTabNavigateParams,
  type BrowserTabOpenParams,
  type BrowserTitleChangedEvent,
  type BrowserUrlChangedEvent,
  type NativeWorkbenchClientOptions
} from './types';

function normalizeHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new Error(
      'Blocked browser URL: must not be empty or contain control/whitespace characters.'
    );
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Blocked malformed browser URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Blocked browser URL scheme "${parsed.protocol}": only http:// and https:// are permitted.`
    );
  }
  if (!parsed.hostname) {
    throw new Error('Blocked browser URL: missing hostname.');
  }
  return parsed.toString();
}

function clampCoordinate(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

function clampDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.round(value)) : 1;
}

function buildBoundsPayload(tabId: string, params: BrowserTabBoundsParams): BrowserTabBoundsParams {
  return {
    tabId,
    x: clampCoordinate(params.x),
    y: clampCoordinate(params.y),
    width: clampDimension(params.width),
    height: clampDimension(params.height),
    visible: Boolean(params.visible)
  };
}

async function dispatchLegacyBrowserIpc(
  command: string,
  payload: Record<string, unknown> | undefined,
  options: NativeWorkbenchClientOptions
): Promise<void> {
  if (options.invokeTauri) {
    await options.invokeTauri<void>(command, payload);
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>(command, payload);
  }
}

export function isNativeBrowserSupported(options: NativeWorkbenchClientOptions = {}): boolean {
  const bridge = getDesktopBridge(options);
  return (
    Boolean(bridge && typeof bridge.browserTabOpen === 'function') ||
    Boolean(options.invokeTauri) ||
    hasLegacyTestIpcBridge()
  );
}

export async function browserTabOpen(
  params: BrowserTabOpenParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const tabId = params.tabId.trim();
  if (!tabId) {
    throw new Error('browserTabOpen requires a non-empty tabId.');
  }
  const payload = {
    tabId,
    url: normalizeHttpUrl(params.url),
    x: clampCoordinate(params.x),
    y: clampCoordinate(params.y),
    width: clampDimension(params.width),
    height: clampDimension(params.height)
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabOpen === 'function') {
    await bridge.browserTabOpen(payload);
    return;
  }
  await dispatchLegacyBrowserIpc('browser_tab_open', payload, options);
}

export async function browserTabBounds(
  params: BrowserTabBoundsParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const tabId = params.tabId.trim();
  if (!tabId) {
    return;
  }
  const payload = buildBoundsPayload(tabId, params);

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabBounds === 'function') {
    await bridge.browserTabBounds(payload);
    return;
  }
  await dispatchLegacyBrowserIpc(
    'browser_tab_bounds',
    payload as unknown as Record<string, unknown>,
    options
  );
}

/**
 * Fire-and-forget synchronous bounds update (`ipcRenderer.send('browser:bounds-fast')`)
 * for zero-latency 120 FPS live splitter resizing with zero Promise round-trip overhead.
 */
export function browserTabBoundsFast(
  params: BrowserTabBoundsParams,
  options: NativeWorkbenchClientOptions = {}
): void {
  const tabId = params.tabId.trim();
  if (!tabId) {
    return;
  }
  const payload = buildBoundsPayload(tabId, params);

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabBoundsFast === 'function') {
    bridge.browserTabBoundsFast(payload);
    return;
  }
  if (bridge && typeof bridge.browserTabBounds === 'function') {
    void bridge.browserTabBounds(payload).catch(() => undefined);
    return;
  }
  void dispatchLegacyBrowserIpc(
    'browser_tab_bounds',
    payload as unknown as Record<string, unknown>,
    options
  ).catch(() => undefined);
}

export async function browserTabNavigate(
  params: BrowserTabNavigateParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const tabId = params.tabId.trim();
  if (!tabId) {
    throw new Error('browserTabNavigate requires a non-empty tabId.');
  }
  const url = normalizeHttpUrl(params.url);

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabNavigate === 'function') {
    await bridge.browserTabNavigate({ tabId, url });
    return;
  }
  await dispatchLegacyBrowserIpc('browser_tab_navigate', { tabId, url }, options);
}

export async function browserTabAction(
  params: BrowserTabActionParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const tabId = params.tabId.trim();
  if (!tabId) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabAction === 'function') {
    await bridge.browserTabAction({ tabId, action: params.action });
    return;
  }
  await dispatchLegacyBrowserIpc('browser_tab_action', { tabId, action: params.action }, options);
}

export async function browserTabClose(
  tabId: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanTabId = tabId.trim();
  if (!cleanTabId) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabClose === 'function') {
    await bridge.browserTabClose(cleanTabId);
    return;
  }
  await dispatchLegacyBrowserIpc('browser_tab_close', { tabId: cleanTabId }, options);
}

export async function browserCloseTabs(
  tabIds: readonly string[],
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanIds = tabIds.map((id) => id.trim()).filter((id) => id.length > 0);
  if (cleanIds.length === 0) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserCloseTabs === 'function') {
    await bridge.browserCloseTabs(cleanIds);
    return;
  }
  await Promise.all(cleanIds.map((id) => browserTabClose(id, options).catch(() => undefined)));
}

export async function browserCapturePreview(
  tabId: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<string | null> {
  const cleanTabId = tabId.trim();
  if (!cleanTabId) {
    return null;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserCapturePreview === 'function') {
    try {
      const dataUrl = await bridge.browserCapturePreview(cleanTabId);
      return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function browserHideAll(
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserHideAll === 'function') {
    await bridge.browserHideAll();
    return;
  }
  await dispatchLegacyBrowserIpc('browser_hide_all', undefined, options);
}

export async function listenBrowserUrlChanged(
  listener: (event: BrowserUrlChangedEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  const emit = (payload: BrowserUrlChangedEvent | undefined): void => {
    if (
      payload &&
      typeof payload.tabId === 'string' &&
      typeof payload.url === 'string' &&
      payload.tabId.trim().length > 0 &&
      payload.url.trim().length > 0
    ) {
      listener({ tabId: payload.tabId, url: payload.url });
    }
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onBrowserUrlChanged === 'function') {
    try {
      return bridge.onBrowserUrlChanged((payload) => emit(payload));
    } catch {
      return () => {};
    }
  }
  if (options.listenTauri) {
    try {
      return await options.listenTauri<BrowserUrlChangedEvent>(BROWSER_URL_CHANGED_EVENT, (event) =>
        emit(event?.payload)
      );
    } catch {
      return () => {};
    }
  }
  return () => {};
}

export async function listenBrowserTitleChanged(
  listener: (event: BrowserTitleChangedEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  const emit = (payload: BrowserTitleChangedEvent | undefined): void => {
    if (
      payload &&
      typeof payload.tabId === 'string' &&
      typeof payload.title === 'string' &&
      payload.tabId.trim().length > 0 &&
      payload.title.trim().length > 0
    ) {
      listener({ tabId: payload.tabId, title: payload.title.trim() });
    }
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onBrowserTitleChanged === 'function') {
    try {
      return bridge.onBrowserTitleChanged((payload) => emit(payload));
    } catch {
      return () => {};
    }
  }
  if (options.listenTauri) {
    try {
      return await options.listenTauri<BrowserTitleChangedEvent>(
        BROWSER_TITLE_CHANGED_EVENT,
        (event) => emit(event?.payload)
      );
    } catch {
      return () => {};
    }
  }
  return () => {};
}

export function listenBrowserAgentOpened(
  listener: (event: BrowserAgentOpenedEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): () => void {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onBrowserAgentOpened === 'function') {
    try {
      return bridge.onBrowserAgentOpened((payload) => {
        if (
          payload &&
          typeof payload.tabId === 'string' &&
          typeof payload.url === 'string' &&
          payload.tabId.trim().length > 0 &&
          payload.url.trim().length > 0
        ) {
          listener({
            tabId: payload.tabId.trim(),
            url: payload.url.trim(),
            ...(typeof payload.title === 'string' && payload.title.trim()
              ? { title: payload.title.trim() }
              : {}),
            ...(typeof payload.agentId === 'string' && payload.agentId.trim()
              ? { agentId: payload.agentId.trim() }
              : {}),
            ...(typeof payload.projectId === 'string' && payload.projectId.trim()
              ? { projectId: payload.projectId.trim() }
              : {})
          });
        }
      });
    } catch {
      return () => {};
    }
  }
  return () => {};
}
