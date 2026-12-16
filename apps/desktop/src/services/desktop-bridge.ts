export interface DesktopDaemonConnectionInfo {
  port: number;
  daemonToken: string;
  baseUrl: string;
}

export type DesktopUpdateChannel = 'stable' | 'beta';

export interface DesktopUpdateInfo {
  version: string;
  currentVersion: string;
  body?: string;
  date?: string;
}

export interface DesktopUpdateProgressPayload {
  downloaded: number;
  total?: number | null;
}

export type DesktopBrowserAction = 'back' | 'forward' | 'reload' | 'devtools';

export interface DesktopBrowserTabOpenParams {
  tabId: string;
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopBrowserTabBoundsParams {
  tabId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface DesktopBrowserTabNavigateParams {
  tabId: string;
  url: string;
}

export interface DesktopBrowserTabActionParams {
  tabId: string;
  action: DesktopBrowserAction;
}

export interface DesktopBrowserUrlChangedEvent {
  tabId: string;
  url: string;
}

export interface DesktopBrowserTitleChangedEvent {
  tabId: string;
  title: string;
}

export interface DesktopBrowserAgentOpenedEvent {
  tabId: string;
  url: string;
  title?: string;
  agentId?: string;
  projectId?: string;
}

export interface DesktopPtySpawnParams {
  sessionId: string;
  cwd: string;
  cols?: number;
  rows?: number;
  forceRestart?: boolean;
}

export interface DesktopPtyAttachResult {
  attached: boolean;
  bufferedOutput: string;
  exitedCode: number | null;
}

export interface DesktopFindInPageOptions {
  forward?: boolean;
  findNext?: boolean;
  matchCase?: boolean;
}

export interface DesktopFoundInPageEvent {
  activeMatchOrdinal: number;
  matches: number;
  finalUpdate: boolean;
}

export interface DesktopPtyOutputEvent {
  sessionId: string;
  data: string;
}

export interface DesktopPtyExitEvent {
  sessionId: string;
  code: number | null;
}

export interface PickedKbFileResult {
  /** Absolute local file path (preferred input to daemon `kb.ingestFile` for large `.pdf`/`.docx`). */
  path: string;
  fileName: string;
  sizeBytes: number;
  /** UTF-8 text content when the picked file is a plain text/Markdown/HTML/JSON/CSV/YAML file. */
  content?: string;
  /** Optional base64 payload when no direct file path is available. */
  contentBase64?: string;
  /** True for binary document formats (`.pdf`, `.docx`, or files containing NUL bytes). */
  isBinary: boolean;
}

export interface PickedChatAttachmentFile {
  path: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'file';
  content?: string;
  contentBase64?: string;
  isBinary: boolean;
}

export interface FugueDesktopApi {
  readonly runtime: 'electron';
  readonly platform: string;

  // Daemon lifecycle
  getDaemonConnection(): Promise<DesktopDaemonConnectionInfo>;
  restartDaemon(): Promise<DesktopDaemonConnectionInfo>;

  // App metadata & OS helpers
  getAppVersion(): Promise<string>;
  getDataDirPath(): Promise<string>;
  revealDataDir(): Promise<void>;
  openExternalUrl(url: string): Promise<void>;

  // Native OS file/folder dialogs
  pickWorkspaceDirectory(): Promise<string | null>;
  pickKbFile(): Promise<PickedKbFileResult | null>;
  pickChatAttachments?(): Promise<PickedChatAttachmentFile[]>;

  // Native window controls (Windows frameless titlebar)
  windowMinimize?(): Promise<void>;
  windowToggleMaximize?(): Promise<boolean>;
  windowClose?(): Promise<void>;
  windowIsMaximized?(): Promise<boolean>;
  onWindowMaximizedChanged?(listener: (maximized: boolean) => void): () => void;

  // Native find-in-page (`Cmd/Ctrl+F`)
  findInPage?(text: string, options?: DesktopFindInPageOptions): Promise<number>;
  stopFindInPage?(action?: 'clearSelection' | 'keepSelection' | 'activateSelection'): Promise<void>;
  onFoundInPage?(listener: (result: DesktopFoundInPageEvent) => void): () => void;

  // Native menu bar
  setMenuLocale(locale: string): Promise<void>;
  onMenuAction(listener: (actionId: string) => void): () => void;

  // Native auto-updater (`electron-updater`)
  checkForUpdate(): Promise<DesktopUpdateInfo | null>;
  downloadUpdate(): Promise<void>;
  installAndRestart(): Promise<void>;
  getUpdateChannel?(): Promise<DesktopUpdateChannel>;
  setUpdateChannel?(channel: DesktopUpdateChannel): Promise<DesktopUpdateChannel>;
  onUpdateProgress(listener: (payload: DesktopUpdateProgressPayload) => void): () => void;

  // Native Chromium `WebContentsView` multi-tab browser
  browserTabOpen(params: DesktopBrowserTabOpenParams): Promise<void>;
  browserTabBounds(params: DesktopBrowserTabBoundsParams): Promise<void>;
  browserTabBoundsFast?(params: DesktopBrowserTabBoundsParams): void;
  browserTabNavigate(params: DesktopBrowserTabNavigateParams): Promise<void>;
  browserTabAction(params: DesktopBrowserTabActionParams): Promise<void>;
  browserTabClose(tabId: string): Promise<void>;
  browserCloseTabs?(tabIds: string[]): Promise<void>;
  browserCapturePreview?(tabId: string): Promise<string | null>;
  browserHideAll(): Promise<void>;
  onBrowserUrlChanged(listener: (event: DesktopBrowserUrlChangedEvent) => void): () => void;
  onBrowserTitleChanged(listener: (event: DesktopBrowserTitleChangedEvent) => void): () => void;
  onBrowserAgentOpened?(listener: (event: DesktopBrowserAgentOpenedEvent) => void): () => void;

  // Native persistent interactive PTY terminal (`@lydell/node-pty`)
  ptySpawn(params: DesktopPtySpawnParams): Promise<DesktopPtyAttachResult | void>;
  ptyWrite(sessionId: string, data: string): Promise<void>;
  ptyResize(sessionId: string, cols: number, rows: number): Promise<void>;
  ptyKill(sessionId: string): Promise<void>;
  ptyKillSessions?(sessionIds: string[]): Promise<void>;
  ptyKillPrefix?(prefix: string): Promise<void>;
  onPtyOutput(listener: (event: DesktopPtyOutputEvent) => void): () => void;
  onPtyExit(listener: (event: DesktopPtyExitEvent) => void): () => void;
}

export interface DesktopBridgeTestOptions {
  /** Optional injectable Electron desktop API bridge for deterministic unit tests. */
  desktopBridge?: Partial<FugueDesktopApi>;
  /** Legacy injectable IPC invoker preserved for backward compatibility with existing tests. */
  invokeTauri?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  /** Legacy injectable IPC event listener preserved for backward compatibility with existing tests. */
  listenTauri?: <T>(
    event: string,
    handler: (event: { payload: T }) => void
  ) => Promise<() => void>;
}

interface LegacyTauriInternals {
  invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    fugueDesktop?: FugueDesktopApi;
    __TAURI_INTERNALS__?: LegacyTauriInternals;
    __TAURI__?: unknown;
  }
}

export function getDesktopBridge(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): FugueDesktopApi | null {
  if (options?.desktopBridge) {
    return options.desktopBridge as FugueDesktopApi;
  }
  if (typeof window !== 'undefined' && typeof window === 'object' && window.fugueDesktop) {
    return window.fugueDesktop;
  }
  return null;
}

export function hasLegacyTestIpcBridge(): boolean {
  if (typeof window === 'undefined' || typeof window !== 'object') {
    return false;
  }
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

export function isElectronShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): boolean {
  return getDesktopBridge(options) !== null;
}

export function isDesktopShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge' | 'invokeTauri'>
): boolean {
  return Boolean(options?.invokeTauri) || isElectronShell(options) || hasLegacyTestIpcBridge();
}

export function isMacDesktopShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): boolean {
  if (!isDesktopShell(options)) {
    return false;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.platform === 'string') {
    return bridge.platform === 'darwin';
  }
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);
}

export function isWindowsDesktopShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): boolean {
  if (!isDesktopShell(options)) {
    return false;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.platform === 'string') {
    return bridge.platform === 'win32';
  }
  return typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent);
}

export async function windowMinimize(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowMinimize === 'function') {
    await bridge.windowMinimize();
  }
}

export async function windowToggleMaximize(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<boolean> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowToggleMaximize === 'function') {
    return Boolean(await bridge.windowToggleMaximize());
  }
  return false;
}

export async function windowClose(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowClose === 'function') {
    await bridge.windowClose();
  }
}

export async function windowIsMaximized(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<boolean> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowIsMaximized === 'function') {
    return Boolean(await bridge.windowIsMaximized());
  }
  return false;
}

export function listenWindowMaximizedChanged(
  listener: (maximized: boolean) => void,
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): () => void {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onWindowMaximizedChanged === 'function') {
    try {
      return bridge.onWindowMaximizedChanged((value) => listener(Boolean(value)));
    } catch {
      return () => {};
    }
  }
  return () => {};
}

export async function openExternalUrl(
  url: string,
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) {
    return;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return;
    }
  } catch {
    return;
  }

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.openExternalUrl === 'function') {
    await bridge.openExternalUrl(trimmed);
    return;
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
  }
}

/**
 * Invokes a legacy `window.__TAURI_INTERNALS__.invoke` test stub without importing `@tauri-apps/api`.
 */
export async function invokeLegacyTestIpc<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (
    typeof window !== 'undefined' &&
    typeof window === 'object' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  ) {
    return window.__TAURI_INTERNALS__.invoke<T>(command, args);
  }
  throw new Error(`Desktop IPC bridge unavailable for command "${command}".`);
}

function normalizePickedKbFile(raw: unknown): PickedKbFileResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const filePath = typeof record.path === 'string' ? record.path.trim() : '';
  const rawName = typeof record.fileName === 'string' ? record.fileName.trim() : '';
  const fileName =
    rawName.length > 0
      ? rawName
      : filePath.split(/[\\/]/).pop() ?? 'document.txt';
  const sizeBytes =
    typeof record.sizeBytes === 'number' && Number.isFinite(record.sizeBytes) && record.sizeBytes >= 0
      ? Math.floor(record.sizeBytes)
      : 0;
  const content = typeof record.content === 'string' ? record.content : undefined;
  const contentBase64 =
    typeof record.contentBase64 === 'string' && record.contentBase64.length > 0
      ? record.contentBase64
      : undefined;
  const isBinary = Boolean(record.isBinary);

  return {
    path: filePath,
    fileName,
    sizeBytes,
    ...(content !== undefined ? { content } : {}),
    ...(contentBase64 !== undefined ? { contentBase64 } : {}),
    isBinary
  };
}

/**
 * Opens the native OS document picker supporting `.md`, `.txt`, `.pdf`, `.docx`, `.html`, `.json`,
 * `.csv`, `.yaml` (up to 20 MiB) via Electron preload (`window.fugueDesktop.pickKbFile`).
 * Returns `null` when running outside the desktop shell or when the user cancels the dialog.
 */
export async function pickKbFile(
  options: DesktopBridgeTestOptions = {}
): Promise<PickedKbFileResult | null> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.pickKbFile === 'function') {
    const raw = await bridge.pickKbFile();
    return normalizePickedKbFile(raw);
  }

  if (options.invokeTauri) {
    const raw = await options.invokeTauri<PickedKbFileResult | null>('pick_and_read_text_file');
    return normalizePickedKbFile(raw);
  }

  if (hasLegacyTestIpcBridge()) {
    const raw = await invokeLegacyTestIpc<PickedKbFileResult | null>('pick_and_read_text_file');
    return normalizePickedKbFile(raw);
  }

  return null;
}

function normalizePickedChatAttachment(raw: unknown): PickedChatAttachmentFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const filePath = typeof rec.path === 'string' ? rec.path.trim() : '';
  const rawName = typeof rec.fileName === 'string' ? rec.fileName.trim() : '';
  const fileName = rawName || filePath.split(/[\\/]/).pop() || 'attachment';
  const mimeType = typeof rec.mimeType === 'string' && rec.mimeType.trim() ? rec.mimeType.trim() : 'text/plain';
  const sizeBytes =
    typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
      ? Math.floor(rec.sizeBytes)
      : 0;
  const kind = rec.kind === 'image' ? 'image' : 'file';
  const content = typeof rec.content === 'string' ? rec.content : undefined;
  const contentBase64 =
    typeof rec.contentBase64 === 'string' && rec.contentBase64.length > 0
      ? rec.contentBase64
      : undefined;
  return {
    path: filePath,
    fileName,
    mimeType,
    sizeBytes,
    kind,
    ...(content !== undefined ? { content } : {}),
    ...(contentBase64 !== undefined ? { contentBase64 } : {}),
    isBinary: Boolean(rec.isBinary)
  };
}

/**
 * Opens the native multi-select chat attachment picker accepting images, code/text files,
 * `.pdf`, and `.docx` (up to 20 MiB per file) inside the trusted Electron main process.
 */
export async function pickChatAttachments(
  options: DesktopBridgeTestOptions = {}
): Promise<PickedChatAttachmentFile[]> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.pickChatAttachments === 'function') {
    const raw = await bridge.pickChatAttachments();
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw
      .map((item) => normalizePickedChatAttachment(item))
      .filter((item): item is PickedChatAttachmentFile => item !== null);
  }
  return [];
}
