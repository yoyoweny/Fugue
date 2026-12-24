import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

function subscribeChannel<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: T) => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const fugueDesktop = {
  runtime: 'electron' as const,
  platform: process.platform,

  // Daemon lifecycle
  getDaemonConnection: () => ipcRenderer.invoke('daemon:get-connection'),
  restartDaemon: () => ipcRenderer.invoke('daemon:restart'),
  getVaultRecoveryNotice: () => ipcRenderer.invoke('daemon:get-vault-recovery-notice'),
  onVaultRecoveryNotice: (
    listener: (notice: {
      kind: 'legacy_v2_migrated' | 'dpapi_decrypt_failed';
      message: string;
      backupFiles: string[];
      detectedAt: number;
    }) => void
  ) =>
    subscribeChannel<{
      kind: 'legacy_v2_migrated' | 'dpapi_decrypt_failed';
      message: string;
      backupFiles: string[];
      detectedAt: number;
    }>('daemon:vault-recovery-notice', listener),
  onDaemonConnectionChanged: (
    listener: (info: { port: number; daemonToken: string; baseUrl: string }) => void
  ) =>
    subscribeChannel<{ port: number; daemonToken: string; baseUrl: string }>(
      'daemon:connection-changed',
      listener
    ),
  onDaemonRecoveryFailed: (listener: (payload: { message: string }) => void) =>
    subscribeChannel<{ message: string }>('daemon:recovery-failed', listener),

  // App metadata & OS helpers
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  getDataDirPath: () => ipcRenderer.invoke('app:get-data-dir'),
  revealDataDir: () => ipcRenderer.invoke('app:reveal-data-dir'),
  openExternalUrl: (url: string) => ipcRenderer.invoke('app:open-external-url', url),

  // Native dialogs
  pickWorkspaceDirectory: () => ipcRenderer.invoke('dialog:pick-workspace-dir'),
  pickKbFile: () => ipcRenderer.invoke('dialog:pick-kb-file'),
  pickChatAttachments: () => ipcRenderer.invoke('dialog:pick-chat-attachments'),

  // Native window controls (Windows frameless titlebar)
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onWindowMaximizedChanged: (listener: (maximized: boolean) => void) =>
    subscribeChannel<boolean>('window:maximized-changed', listener),

  // Native find-in-page (`Cmd/Ctrl+F`)
  findInPage: (
    text: string,
    options?: { forward?: boolean; findNext?: boolean; matchCase?: boolean }
  ) => ipcRenderer.invoke('window:find-in-page', text, options),
  stopFindInPage: (action?: 'clearSelection' | 'keepSelection' | 'activateSelection') =>
    ipcRenderer.invoke('window:stop-find-in-page', action),
  onFoundInPage: (
    listener: (result: { activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => void
  ) =>
    subscribeChannel<{ activeMatchOrdinal: number; matches: number; finalUpdate: boolean }>(
      'window:found-in-page',
      listener
    ),

  // Native menu bar & OS context menus
  setMenuLocale: (locale: string) => ipcRenderer.invoke('menu:set-locale', locale),
  popupContextMenu: (params: {
    items: Array<{
      id?: string;
      label?: string;
      type?: 'normal' | 'separator';
      enabled?: boolean;
    }>;
    x?: number;
    y?: number;
  }) => ipcRenderer.invoke('menu:popupContextMenu', params),
  onMenuAction: (listener: (actionId: string) => void) =>
    subscribeChannel<string>('menu:action', listener),

  // Native auto-updater (`electron-updater`)
  checkForUpdate: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installAndRestart: () => ipcRenderer.invoke('updater:install-and-restart'),
  getUpdateChannel: () => ipcRenderer.invoke('updater:get-channel'),
  setUpdateChannel: (channel: 'stable' | 'beta') =>
    ipcRenderer.invoke('updater:set-channel', channel),
  onUpdateProgress: (listener: (payload: { downloaded: number; total?: number | null }) => void) =>
    subscribeChannel<{ downloaded: number; total?: number | null }>('updater:progress', listener),
  onUpdaterInstallFailed: (listener: (payload: { message: string }) => void) =>
    subscribeChannel<{ message: string }>('updater:install-failed', listener),

  // Native Chromium `WebContentsView` multi-tab browser
  browserTabOpen: (params: {
    tabId: string;
    url: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }) => ipcRenderer.invoke('browser:open', params),
  browserTabBounds: (params: {
    tabId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }) => ipcRenderer.invoke('browser:bounds', params),
  browserTabBoundsFast: (params: {
    tabId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }) => ipcRenderer.send('browser:bounds-fast', params),
  browserTabNavigate: (params: { tabId: string; url: string }) =>
    ipcRenderer.invoke('browser:navigate', params),
  browserTabAction: (params: {
    tabId: string;
    action: 'back' | 'forward' | 'reload' | 'devtools';
  }) => ipcRenderer.invoke('browser:action', params),
  browserTabClose: (tabId: string) => ipcRenderer.invoke('browser:close', tabId),
  browserCloseTabs: (tabIds: string[]) => ipcRenderer.invoke('browser:close-many', tabIds),
  browserCapturePreview: (tabId: string) => ipcRenderer.invoke('browser:capture-preview', tabId),
  browserHideAll: () => ipcRenderer.invoke('browser:hide-all'),
  onBrowserUrlChanged: (listener: (event: { tabId: string; url: string }) => void) =>
    subscribeChannel<{ tabId: string; url: string }>('browser:url-changed', listener),
  onBrowserTitleChanged: (listener: (event: { tabId: string; title: string }) => void) =>
    subscribeChannel<{ tabId: string; title: string }>('browser:title-changed', listener),
  onBrowserAgentOpened: (
    listener: (event: {
      tabId: string;
      url: string;
      title?: string;
      agentId?: string;
      projectId?: string;
    }) => void
  ) =>
    subscribeChannel<{
      tabId: string;
      url: string;
      title?: string;
      agentId?: string;
      projectId?: string;
    }>('browser:agent-opened', listener),

  // Native persistent interactive PTY terminal (`@lydell/node-pty`)
  ptySpawn: (params: {
    sessionId: string;
    cwd: string;
    cols?: number;
    rows?: number;
    forceRestart?: boolean;
  }) => ipcRenderer.invoke('pty:spawn', params),
  ptyWrite: (sessionId: string, data: string) => ipcRenderer.invoke('pty:write', sessionId, data),
  ptyResize: (sessionId: string, cols: number, rows: number) =>
    ipcRenderer.invoke('pty:resize', sessionId, cols, rows),
  ptyKill: (sessionId: string) => ipcRenderer.invoke('pty:kill', sessionId),
  ptyKillSessions: (sessionIds: string[]) => ipcRenderer.invoke('pty:kill-many', sessionIds),
  ptyKillPrefix: (prefix: string) => ipcRenderer.invoke('pty:kill-prefix', prefix),
  onPtyOutput: (listener: (event: { sessionId: string; data: string }) => void) =>
    subscribeChannel<{ sessionId: string; data: string }>('pty:output', listener),
  onPtyExit: (listener: (event: { sessionId: string; code: number | null }) => void) =>
    subscribeChannel<{ sessionId: string; code: number | null }>('pty:exit', listener)
};

contextBridge.exposeInMainWorld('fugueDesktop', fugueDesktop);
