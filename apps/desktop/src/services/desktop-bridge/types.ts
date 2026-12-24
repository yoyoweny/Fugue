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
  manualInstallRequired?: boolean;
  releaseUrl?: string;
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

export type DesktopContextMenuItem =
  | { type: 'separator' }
  | {
      type?: 'normal';
      id: string;
      label: string;
      enabled?: boolean;
    };

export interface DesktopContextMenuPopupParams {
  items: readonly DesktopContextMenuItem[];
  x?: number;
  y?: number;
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

export interface DesktopVaultRecoveryNotice {
  kind: 'legacy_v2_migrated' | 'dpapi_decrypt_failed';
  message: string;
  backupFiles: string[];
  detectedAt: number;
}

export interface FugueDesktopApi {
  readonly runtime: 'electron';
  readonly platform: string;

  // Daemon lifecycle
  getDaemonConnection(): Promise<DesktopDaemonConnectionInfo>;
  restartDaemon(): Promise<DesktopDaemonConnectionInfo>;
  getVaultRecoveryNotice?(): Promise<DesktopVaultRecoveryNotice | null>;
  onVaultRecoveryNotice?(listener: (notice: DesktopVaultRecoveryNotice) => void): () => void;
  onDaemonConnectionChanged?(listener: (info: DesktopDaemonConnectionInfo) => void): () => void;
  onDaemonRecoveryFailed?(listener: (payload: { message: string }) => void): () => void;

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

  // Native menu bar & OS context menus
  setMenuLocale(locale: string): Promise<void>;
  popupContextMenu?(params: DesktopContextMenuPopupParams): Promise<string | null>;
  onMenuAction(listener: (actionId: string) => void): () => void;

  // Native auto-updater (`electron-updater`)
  checkForUpdate(): Promise<DesktopUpdateInfo | null>;
  downloadUpdate(): Promise<void>;
  installAndRestart(): Promise<void>;
  getUpdateChannel?(): Promise<DesktopUpdateChannel>;
  setUpdateChannel?(channel: DesktopUpdateChannel): Promise<DesktopUpdateChannel>;
  onUpdateProgress(listener: (payload: DesktopUpdateProgressPayload) => void): () => void;
  onUpdaterInstallFailed?(listener: (payload: { message: string }) => void): () => void;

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
