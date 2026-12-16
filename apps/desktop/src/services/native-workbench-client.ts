import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc,
  type DesktopBridgeTestOptions,
  type DesktopBrowserAction,
  type DesktopBrowserAgentOpenedEvent,
  type DesktopBrowserTitleChangedEvent,
  type DesktopFindInPageOptions,
  type DesktopFoundInPageEvent,
  type DesktopPtyAttachResult
} from './desktop-bridge';

export const BROWSER_URL_CHANGED_EVENT = 'browser://url-changed';
export const BROWSER_TITLE_CHANGED_EVENT = 'browser://title-changed';
export const BROWSER_AGENT_OPENED_EVENT = 'browser://agent-opened';
export const PTY_OUTPUT_EVENT = 'pty://output';
export const PTY_EXIT_EVENT = 'pty://exit';

export type NativeWorkbenchClientOptions = DesktopBridgeTestOptions;
export type NativeBrowserAction = DesktopBrowserAction;
export type BrowserTitleChangedEvent = DesktopBrowserTitleChangedEvent;
export type BrowserAgentOpenedEvent = DesktopBrowserAgentOpenedEvent;

export interface BrowserTabOpenParams {
  tabId: string;
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserTabBoundsParams {
  tabId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface BrowserTabNavigateParams {
  tabId: string;
  url: string;
}

export interface BrowserTabActionParams {
  tabId: string;
  action: NativeBrowserAction;
}

export interface BrowserUrlChangedEvent {
  tabId: string;
  url: string;
}

export interface PtySpawnParams {
  sessionId: string;
  cwd: string;
  cols?: number;
  rows?: number;
  forceRestart?: boolean;
}

export type PtyAttachResult = DesktopPtyAttachResult;
export type FindInPageOptions = DesktopFindInPageOptions;
export type FoundInPageEvent = DesktopFoundInPageEvent;

export interface PtyOutputEvent {
  sessionId: string;
  data: string;
}

export interface PtyExitEvent {
  sessionId: string;
  code: number | null;
}

function normalizeHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new Error('Blocked browser URL: must not be empty or contain control/whitespace characters.');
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
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.round(value));
}

function clampDimension(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(1, Math.round(value));
}

function clampCols(cols?: number): number {
  if (typeof cols !== 'number' || !Number.isFinite(cols)) {
    return 80;
  }
  return Math.min(500, Math.max(20, Math.round(cols)));
}

function clampRows(rows?: number): number {
  if (typeof rows !== 'number' || !Number.isFinite(rows)) {
    return 24;
  }
  return Math.min(200, Math.max(5, Math.round(rows)));
}

export function isNativeBrowserSupported(options: NativeWorkbenchClientOptions = {}): boolean {
  const bridge = getDesktopBridge(options);
  return (
    Boolean(bridge && typeof bridge.browserTabOpen === 'function') ||
    Boolean(options.invokeTauri) ||
    hasLegacyTestIpcBridge()
  );
}

export function isNativePtySupported(options: NativeWorkbenchClientOptions = {}): boolean {
  const bridge = getDesktopBridge(options);
  return (
    Boolean(bridge && typeof bridge.ptySpawn === 'function') ||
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
  const url = normalizeHttpUrl(params.url);
  const payload = {
    tabId,
    url,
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
  if (options.invokeTauri) {
    await options.invokeTauri<void>('browser_tab_open', payload);
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('browser_tab_open', payload);
  }
}

export async function browserTabBounds(
  params: BrowserTabBoundsParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const tabId = params.tabId.trim();
  if (!tabId) {
    return;
  }
  const payload = {
    tabId,
    x: clampCoordinate(params.x),
    y: clampCoordinate(params.y),
    width: clampDimension(params.width),
    height: clampDimension(params.height),
    visible: Boolean(params.visible)
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabBounds === 'function') {
    await bridge.browserTabBounds(payload);
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('browser_tab_bounds', payload);
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('browser_tab_bounds', payload);
  }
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
  const payload = {
    tabId,
    x: clampCoordinate(params.x),
    y: clampCoordinate(params.y),
    width: clampDimension(params.width),
    height: clampDimension(params.height),
    visible: Boolean(params.visible)
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.browserTabBoundsFast === 'function') {
    bridge.browserTabBoundsFast(payload);
    return;
  }
  if (bridge && typeof bridge.browserTabBounds === 'function') {
    void bridge.browserTabBounds(payload).catch(() => undefined);
    return;
  }
  if (options.invokeTauri) {
    void options.invokeTauri<void>('browser_tab_bounds', payload).catch(() => undefined);
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    void invokeLegacyTestIpc<void>('browser_tab_bounds', payload).catch(() => undefined);
  }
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
  if (options.invokeTauri) {
    await options.invokeTauri<void>('browser_tab_navigate', { tabId, url });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('browser_tab_navigate', { tabId, url });
  }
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
  if (options.invokeTauri) {
    await options.invokeTauri<void>('browser_tab_action', { tabId, action: params.action });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('browser_tab_action', { tabId, action: params.action });
  }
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
  if (options.invokeTauri) {
    await options.invokeTauri<void>('browser_tab_close', { tabId: cleanTabId });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('browser_tab_close', { tabId: cleanTabId });
  }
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
  if (options.invokeTauri) {
    await options.invokeTauri<void>('browser_hide_all', undefined);
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('browser_hide_all', undefined);
  }
}

export async function listenBrowserUrlChanged(
  listener: (event: BrowserUrlChangedEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onBrowserUrlChanged === 'function') {
    try {
      return bridge.onBrowserUrlChanged((payload) => {
        if (
          payload &&
          typeof payload.tabId === 'string' &&
          typeof payload.url === 'string' &&
          payload.tabId.trim().length > 0 &&
          payload.url.trim().length > 0
        ) {
          listener({ tabId: payload.tabId, url: payload.url });
        }
      });
    } catch {
      return () => {};
    }
  }

  if (options.listenTauri) {
    try {
      return await options.listenTauri<BrowserUrlChangedEvent>(
        BROWSER_URL_CHANGED_EVENT,
        (event) => {
          const payload = event?.payload;
          if (
            payload &&
            typeof payload.tabId === 'string' &&
            typeof payload.url === 'string' &&
            payload.tabId.trim().length > 0 &&
            payload.url.trim().length > 0
          ) {
            listener({ tabId: payload.tabId, url: payload.url });
          }
        }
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
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onBrowserTitleChanged === 'function') {
    try {
      return bridge.onBrowserTitleChanged((payload) => {
        if (
          payload &&
          typeof payload.tabId === 'string' &&
          typeof payload.title === 'string' &&
          payload.tabId.trim().length > 0 &&
          payload.title.trim().length > 0
        ) {
          listener({ tabId: payload.tabId, title: payload.title.trim() });
        }
      });
    } catch {
      return () => {};
    }
  }

  if (options.listenTauri) {
    try {
      return await options.listenTauri<BrowserTitleChangedEvent>(
        BROWSER_TITLE_CHANGED_EVENT,
        (event) => {
          const payload = event?.payload;
          if (
            payload &&
            typeof payload.tabId === 'string' &&
            typeof payload.title === 'string' &&
            payload.tabId.trim().length > 0 &&
            payload.title.trim().length > 0
          ) {
            listener({ tabId: payload.tabId, title: payload.title.trim() });
          }
        }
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

export async function ptySpawn(
  params: PtySpawnParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<PtyAttachResult> {
  const sessionId = params.sessionId.trim();
  const cwd = params.cwd.trim();
  if (!sessionId || !cwd) {
    throw new Error('ptySpawn requires non-empty sessionId and cwd.');
  }
  const payload = {
    sessionId,
    cwd,
    cols: clampCols(params.cols),
    rows: clampRows(params.rows),
    ...(params.forceRestart ? { forceRestart: true } : {})
  };

  const normalizeResult = (raw: unknown): PtyAttachResult => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>;
      return {
        attached: Boolean(rec.attached),
        bufferedOutput: typeof rec.bufferedOutput === 'string' ? rec.bufferedOutput : '',
        exitedCode: typeof rec.exitedCode === 'number' ? rec.exitedCode : null
      };
    }
    return { attached: false, bufferedOutput: '', exitedCode: null };
  };

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptySpawn === 'function') {
    const res = await bridge.ptySpawn(payload);
    return normalizeResult(res);
  }
  if (options.invokeTauri) {
    const res = await options.invokeTauri<PtyAttachResult | void>('pty_spawn', payload);
    return normalizeResult(res);
  }
  if (hasLegacyTestIpcBridge()) {
    const res = await invokeLegacyTestIpc<PtyAttachResult | void>('pty_spawn', payload);
    return normalizeResult(res);
  }
  return { attached: false, bufferedOutput: '', exitedCode: null };
}

export const ptyAttachOrSpawn = ptySpawn;

export async function ptyWrite(
  sessionId: string,
  data: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyWrite === 'function') {
    await bridge.ptyWrite(cleanSessionId, data);
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('pty_write', { sessionId: cleanSessionId, data });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('pty_write', { sessionId: cleanSessionId, data });
  }
}

export async function ptyResize(
  sessionId: string,
  cols: number,
  rows: number,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    return;
  }
  const safeCols = clampCols(cols);
  const safeRows = clampRows(rows);
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyResize === 'function') {
    await bridge.ptyResize(cleanSessionId, safeCols, safeRows);
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('pty_resize', {
      sessionId: cleanSessionId,
      cols: safeCols,
      rows: safeRows
    });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('pty_resize', {
      sessionId: cleanSessionId,
      cols: safeCols,
      rows: safeRows
    });
  }
}

export async function ptyKill(
  sessionId: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyKill === 'function') {
    await bridge.ptyKill(cleanSessionId);
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('pty_kill', { sessionId: cleanSessionId });
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('pty_kill', { sessionId: cleanSessionId });
  }
}

export async function ptyKillSessions(
  sessionIds: readonly string[],
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanIds = sessionIds.map((id) => id.trim()).filter((id) => id.length > 0);
  if (cleanIds.length === 0) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyKillSessions === 'function') {
    await bridge.ptyKillSessions(cleanIds);
    return;
  }
  await Promise.all(cleanIds.map((id) => ptyKill(id, options).catch(() => undefined)));
}

export async function ptyKillPrefix(
  prefix: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanPrefix = prefix.trim();
  if (!cleanPrefix) {
    return;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.ptyKillPrefix === 'function') {
    await bridge.ptyKillPrefix(cleanPrefix);
  }
}

export function isNativeFindInPageSupported(options: NativeWorkbenchClientOptions = {}): boolean {
  const bridge = getDesktopBridge(options);
  return Boolean(bridge && typeof bridge.findInPage === 'function');
}

export async function findInPage(
  text: string,
  findOptions?: FindInPageOptions,
  options: NativeWorkbenchClientOptions = {}
): Promise<number> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.findInPage === 'function') {
    return bridge.findInPage(text, findOptions);
  }
  return 0;
}

export async function stopFindInPage(
  action: 'clearSelection' | 'keepSelection' | 'activateSelection' = 'clearSelection',
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.stopFindInPage === 'function') {
    await bridge.stopFindInPage(action);
  }
}

export function listenFoundInPage(
  listener: (event: FoundInPageEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): () => void {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onFoundInPage === 'function') {
    try {
      return bridge.onFoundInPage((payload) => {
        if (payload && typeof payload === 'object') {
          listener({
            activeMatchOrdinal:
              typeof payload.activeMatchOrdinal === 'number' ? payload.activeMatchOrdinal : 0,
            matches: typeof payload.matches === 'number' ? payload.matches : 0,
            finalUpdate: Boolean(payload.finalUpdate)
          });
        }
      });
    } catch {
      return () => {};
    }
  }
  return () => {};
}

export async function listenPtyOutput(
  listener: (event: PtyOutputEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onPtyOutput === 'function') {
    try {
      return bridge.onPtyOutput((payload) => {
        if (
          payload &&
          typeof payload.sessionId === 'string' &&
          typeof payload.data === 'string'
        ) {
          listener({ sessionId: payload.sessionId, data: payload.data });
        }
      });
    } catch {
      return () => {};
    }
  }

  if (options.listenTauri) {
    try {
      return await options.listenTauri<PtyOutputEvent>(PTY_OUTPUT_EVENT, (event) => {
        const payload = event?.payload;
        if (
          payload &&
          typeof payload.sessionId === 'string' &&
          typeof payload.data === 'string'
        ) {
          listener({ sessionId: payload.sessionId, data: payload.data });
        }
      });
    } catch {
      return () => {};
    }
  }

  return () => {};
}

export async function listenPtyExit(
  listener: (event: PtyExitEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onPtyExit === 'function') {
    try {
      return bridge.onPtyExit((payload) => {
        if (payload && typeof payload.sessionId === 'string') {
          listener({
            sessionId: payload.sessionId,
            code: typeof payload.code === 'number' ? payload.code : null
          });
        }
      });
    } catch {
      return () => {};
    }
  }

  if (options.listenTauri) {
    try {
      return await options.listenTauri<PtyExitEvent>(PTY_EXIT_EVENT, (event) => {
        const payload = event?.payload;
        if (payload && typeof payload.sessionId === 'string') {
          listener({
            sessionId: payload.sessionId,
            code: typeof payload.code === 'number' ? payload.code : null
          });
        }
      });
    } catch {
      return () => {};
    }
  }

  return () => {};
}
