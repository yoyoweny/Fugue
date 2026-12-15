import type { CreateTauriUpdaterClientOptions } from './updater-client';

export const BROWSER_URL_CHANGED_EVENT = 'browser://url-changed';
export const PTY_OUTPUT_EVENT = 'pty://output';
export const PTY_EXIT_EVENT = 'pty://exit';

export type NativeWorkbenchClientOptions = CreateTauriUpdaterClientOptions;

export type NativeBrowserAction = 'back' | 'forward' | 'reload';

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
}

export interface PtyOutputEvent {
  sessionId: string;
  data: string;
}

export interface PtyExitEvent {
  sessionId: string;
  code: number | null;
}

function isRunningInsideTauriWebView(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window === 'object' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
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

async function invokeNative<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  options: NativeWorkbenchClientOptions
): Promise<T> {
  if (options.invokeTauri) {
    return options.invokeTauri<T>(command, args);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

async function listenNative<T>(
  eventName: string,
  handler: (event: { payload: T }) => void,
  options: NativeWorkbenchClientOptions
): Promise<() => void> {
  if (options.listenTauri) {
    return options.listenTauri<T>(eventName, handler);
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<T>(eventName, handler);
}

export function isNativeBrowserSupported(options: NativeWorkbenchClientOptions = {}): boolean {
  return Boolean(options.invokeTauri) || isRunningInsideTauriWebView();
}

export function isNativePtySupported(options: NativeWorkbenchClientOptions = {}): boolean {
  return Boolean(options.invokeTauri) || isRunningInsideTauriWebView();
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
  if (!isNativeBrowserSupported(options)) {
    return;
  }
  await invokeNative<void>(
    'browser_tab_open',
    {
      tabId,
      url,
      x: clampCoordinate(params.x),
      y: clampCoordinate(params.y),
      width: clampDimension(params.width),
      height: clampDimension(params.height)
    },
    options
  );
}

export async function browserTabBounds(
  params: BrowserTabBoundsParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const tabId = params.tabId.trim();
  if (!tabId || !isNativeBrowserSupported(options)) {
    return;
  }
  await invokeNative<void>(
    'browser_tab_bounds',
    {
      tabId,
      x: clampCoordinate(params.x),
      y: clampCoordinate(params.y),
      width: clampDimension(params.width),
      height: clampDimension(params.height),
      visible: Boolean(params.visible)
    },
    options
  );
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
  if (!isNativeBrowserSupported(options)) {
    return;
  }
  await invokeNative<void>('browser_tab_navigate', { tabId, url }, options);
}

export async function browserTabAction(
  params: BrowserTabActionParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const tabId = params.tabId.trim();
  if (!tabId || !isNativeBrowserSupported(options)) {
    return;
  }
  await invokeNative<void>(
    'browser_tab_action',
    { tabId, action: params.action },
    options
  );
}

export async function browserTabClose(
  tabId: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanTabId = tabId.trim();
  if (!cleanTabId || !isNativeBrowserSupported(options)) {
    return;
  }
  await invokeNative<void>('browser_tab_close', { tabId: cleanTabId }, options);
}

export async function browserHideAll(
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  if (!isNativeBrowserSupported(options)) {
    return;
  }
  await invokeNative<void>('browser_hide_all', undefined, options);
}

export async function listenBrowserUrlChanged(
  listener: (event: BrowserUrlChangedEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  if (!options.listenTauri && !isRunningInsideTauriWebView()) {
    return () => {};
  }
  try {
    return await listenNative<BrowserUrlChangedEvent>(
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
      },
      options
    );
  } catch {
    return () => {};
  }
}

export async function ptySpawn(
  params: PtySpawnParams,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const sessionId = params.sessionId.trim();
  const cwd = params.cwd.trim();
  if (!sessionId || !cwd) {
    throw new Error('ptySpawn requires non-empty sessionId and cwd.');
  }
  if (!isNativePtySupported(options)) {
    return;
  }
  await invokeNative<void>(
    'pty_spawn',
    {
      sessionId,
      cwd,
      cols: clampCols(params.cols),
      rows: clampRows(params.rows)
    },
    options
  );
}

export async function ptyWrite(
  sessionId: string,
  data: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId || !isNativePtySupported(options)) {
    return;
  }
  await invokeNative<void>('pty_write', { sessionId: cleanSessionId, data }, options);
}

export async function ptyResize(
  sessionId: string,
  cols: number,
  rows: number,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId || !isNativePtySupported(options)) {
    return;
  }
  await invokeNative<void>(
    'pty_resize',
    {
      sessionId: cleanSessionId,
      cols: clampCols(cols),
      rows: clampRows(rows)
    },
    options
  );
}

export async function ptyKill(
  sessionId: string,
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId || !isNativePtySupported(options)) {
    return;
  }
  await invokeNative<void>('pty_kill', { sessionId: cleanSessionId }, options);
}

export async function listenPtyOutput(
  listener: (event: PtyOutputEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  if (!options.listenTauri && !isRunningInsideTauriWebView()) {
    return () => {};
  }
  try {
    return await listenNative<PtyOutputEvent>(
      PTY_OUTPUT_EVENT,
      (event) => {
        const payload = event?.payload;
        if (
          payload &&
          typeof payload.sessionId === 'string' &&
          typeof payload.data === 'string'
        ) {
          listener({ sessionId: payload.sessionId, data: payload.data });
        }
      },
      options
    );
  } catch {
    return () => {};
  }
}

export async function listenPtyExit(
  listener: (event: PtyExitEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): Promise<() => void> {
  if (!options.listenTauri && !isRunningInsideTauriWebView()) {
    return () => {};
  }
  try {
    return await listenNative<PtyExitEvent>(
      PTY_EXIT_EVENT,
      (event) => {
        const payload = event?.payload;
        if (payload && typeof payload.sessionId === 'string') {
          listener({
            sessionId: payload.sessionId,
            code: typeof payload.code === 'number' ? payload.code : null
          });
        }
      },
      options
    );
  } catch {
    return () => {};
  }
}
