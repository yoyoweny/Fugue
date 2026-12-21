import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  protocol,
  session,
  shell
} from 'electron';
import {
  ElectronBrowserViewManager,
  type ElectronBrowserAction,
  type ElectronBrowserBoundsParams,
  type ElectronBrowserOpenParams
} from './browser-views';
import { ElectronDaemonHost } from './daemon-host';
import {
  popupNativeContextMenu,
  type NativeContextMenuPopupParams
} from './context-menu';
import { configureMacMockKeychainIfUnsigned } from './mac-codesign';
import { ElectronAppMenuController } from './menu';
import {
  configureStableAppIdentity,
  FUGUE_APP_HOST,
  FUGUE_APP_ORIGIN,
  FUGUE_APP_SCHEME,
  resolvePersistentDataDir,
  validateExternalHttpUrl
} from './paths';
import { ElectronPtyHost, type ElectronPtySpawnParams } from './pty-host';
import { ElectronUpdaterController } from './updater';
import { loadValidatedWindowState, trackWindowState } from './window-state';

const MAX_KB_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
const MAX_INLINE_TEXT_BYTES = 2 * 1024 * 1024; // 2 MiB inline preview text
const BINARY_DOC_EXTENSIONS = new Set(['.pdf', '.docx']);
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

function guessAttachmentMimeType(ext: string): string {
  if (IMAGE_MIME_BY_EXT[ext]) {
    return IMAGE_MIME_BY_EXT[ext];
  }
  switch (ext) {
    case '.pdf':
      return 'application/pdf';
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case '.json':
      return 'application/json';
    case '.md':
    case '.markdown':
      return 'text/markdown';
    case '.html':
    case '.htm':
      return 'text/html';
    case '.csv':
      return 'text/csv';
    case '.yaml':
    case '.yml':
      return 'text/yaml';
    case '.xml':
      return 'application/xml';
    default:
      return 'text/plain';
  }
}

// Normalize runtime app name to 'Fugue' (preserving legacy userData on upgrades) and disable
// Chromium OSCrypt macOS Keychain prompts on unsigned preview builds before app readiness.
configureStableAppIdentity();
configureMacMockKeychainIfUnsigned();

// Must be called synchronously before `app.whenReady()` so `fugue://app` is a standard secure origin
protocol.registerSchemesAsPrivileged([
  {
    scheme: FUGUE_APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
]);

const daemonHost = new ElectronDaemonHost();
const browserViews = new ElectronBrowserViewManager();
const ptyHost = new ElectronPtyHost();
let mainWindow: BrowserWindow | null = null;
let isShuttingDown = false;
let shutdownCompleted = false;

async function shutdownAllServices(): Promise<void> {
  if (shutdownCompleted) {
    return;
  }
  shutdownCompleted = true;
  browserViews.destroyAll();
  ptyHost.killAll();
  await daemonHost.terminate().catch(() => undefined);
}

const menuController = new ElectronAppMenuController(() => mainWindow);
const updaterController = new ElectronUpdaterController(async () => {
  isShuttingDown = true;
  await shutdownAllServices();
});

function resolveRendererDistDir(): string {
  return path.resolve(__dirname, '../dist');
}

function registerAppProtocol(): void {
  const distDir = resolveRendererDistDir();
  const distPrefix = distDir.endsWith(path.sep) ? distDir : `${distDir}${path.sep}`;

  session.defaultSession.protocol.handle(FUGUE_APP_SCHEME, async (request) => {
    try {
      const parsed = new URL(request.url);
      if (parsed.hostname !== FUGUE_APP_HOST) {
        return new Response('Forbidden host', { status: 403 });
      }
      const rawPath = decodeURIComponent(parsed.pathname || '/');
      const relative = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '');
      const resolved = path.resolve(distDir, relative);
      if (resolved !== distDir && !resolved.startsWith(distPrefix)) {
        return new Response('Forbidden path', { status: 403 });
      }

      const targetFile = existsSync(resolved) ? resolved : path.join(distDir, 'index.html');
      return net.fetch(pathToFileURL(targetFile).toString());
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const savedWindowState = loadValidatedWindowState();
  const win = new BrowserWindow({
    ...(savedWindowState.x !== undefined && savedWindowState.y !== undefined
      ? { x: savedWindowState.x, y: savedWindowState.y }
      : {}),
    width: savedWindowState.width,
    height: savedWindowState.height,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Fugue',
    backgroundColor: '#181818',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 14 }
        }
      : isWin
        ? {
            titleBarStyle: 'hidden' as const,
            autoHideMenuBar: true
          }
        : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  });

  mainWindow = win;
  browserViews.attachWindow(win);
  ptyHost.attachWindow(win);
  updaterController.attachWindow(win);
  const stopTrackingWindowState = trackWindowState(win, savedWindowState);

  win.once('ready-to-show', () => {
    if (savedWindowState.isFullScreen) {
      win.setFullScreen(true);
    } else if (savedWindowState.isMaximized) {
      win.maximize();
    }
    win.show();
  });

  win.webContents.on('found-in-page', (_event, result) => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('window:found-in-page', {
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate
      });
    }
  });

  const emitMaximizedState = () => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('window:maximized-changed', win.isMaximized());
    }
  };
  win.on('maximize', emitMaximizedState);
  win.on('unmaximize', emitMaximizedState);

  // Never allow the main renderer window to navigate away to external sites
  win.webContents.on('will-navigate', (event, navUrl) => {
    const devUrl = process.env.FUGUE_DEV_URL?.trim();
    const allowedPrefix = devUrl ? devUrl.replace(/\/+$/, '') : FUGUE_APP_ORIGIN;
    if (navUrl.startsWith(allowedPrefix)) {
      return;
    }
    event.preventDefault();
    try {
      const safe = validateExternalHttpUrl(navUrl);
      void shell.openExternal(safe);
    } catch {
      // Ignore disallowed schemes.
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const safe = validateExternalHttpUrl(url);
      void shell.openExternal(safe);
    } catch {
      // Ignore disallowed schemes.
    }
    return { action: 'deny' };
  });

  win.on('closed', () => {
    stopTrackingWindowState();
    browserViews.destroyAll();
    if (mainWindow === win) {
      mainWindow = null;
      browserViews.attachWindow(null);
      ptyHost.attachWindow(null);
      updaterController.attachWindow(null);
    }
  });

  const devUrl = process.env.FUGUE_DEV_URL?.trim();
  if (devUrl && !app.isPackaged) {
    void win.loadURL(devUrl);
  } else {
    void win.loadURL(`${FUGUE_APP_ORIGIN}/index.html`);
  }

  return win;
}

function registerIpcHandlers(): void {
  // Daemon lifecycle
  ipcMain.handle('daemon:get-connection', () => daemonHost.getConnection());
  ipcMain.handle('daemon:restart', () => daemonHost.restart());

  // App metadata & OS helpers
  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('app:get-data-dir', () => resolvePersistentDataDir());
  ipcMain.handle('app:reveal-data-dir', async () => {
    const dir = resolvePersistentDataDir();
    const err = await shell.openPath(dir);
    if (err) {
      throw new Error(`Failed to reveal data directory: ${err}`);
    }
  });
  ipcMain.handle('app:open-external-url', async (_event, url: string) => {
    const safeUrl = validateExternalHttpUrl(url);
    await shell.openExternal(safeUrl);
  });

  // Native dialogs
  ipcMain.handle('dialog:pick-workspace-dir', async () => {
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) {
      return null;
    }
    return res.filePaths[0] ?? null;
  });

  ipcMain.handle('dialog:pick-kb-file', async () => {
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [
        {
          name: 'Knowledge Documents',
          extensions: ['md', 'markdown', 'txt', 'pdf', 'docx', 'html', 'htm', 'json', 'csv', 'yaml', 'yml']
        },
        { name: 'All Files', extensions: ['*'] }
      ]
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) {
      return null;
    }
    const filePath = res.filePaths[0];
    if (!filePath) {
      return null;
    }
    const info = await stat(filePath);
    if (!info.isFile()) {
      throw new Error('Selected path is not a regular file.');
    }
    if (info.size > MAX_KB_FILE_BYTES) {
      throw new Error(
        `File exceeds maximum size of 20 MiB (${Math.round(info.size / (1024 * 1024))} MiB).`
      );
    }

    const fileName = path.basename(filePath);
    const ext = path.extname(fileName).toLowerCase();
    const isDeclaredBinary = BINARY_DOC_EXTENSIONS.has(ext);
    const buf = await readFile(filePath);

    let hasNul = isDeclaredBinary;
    if (!hasNul) {
      const sniffLen = Math.min(buf.length, 4096);
      for (let i = 0; i < sniffLen; i += 1) {
        if (buf[i] === 0) {
          hasNul = true;
          break;
        }
      }
    }

    // SEC-03: Always read the user-picked file inside the trusted Electron main process and pass
    // content / contentBase64 to the daemon so kb.ingestFile never needs arbitrary host path access.
    if (hasNul || info.size > MAX_INLINE_TEXT_BYTES) {
      return {
        path: filePath,
        fileName,
        sizeBytes: info.size,
        contentBase64: buf.toString('base64'),
        isBinary: hasNul
      };
    }

    return {
      path: filePath,
      fileName,
      sizeBytes: info.size,
      content: buf.toString('utf8'),
      isBinary: false
    };
  });

  ipcMain.handle('dialog:pick-chat-attachments', async () => {
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Images, Documents & Code',
          extensions: [
            'png', 'jpg', 'jpeg', 'webp', 'gif',
            'pdf', 'docx', 'md', 'markdown', 'txt', 'html', 'htm', 'json', 'csv', 'yaml', 'yml', 'xml', 'log',
            'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'kt', 'swift',
            'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'sh', 'zsh', 'bash', 'css', 'scss', 'sql', 'toml', 'vue', 'svelte'
          ]
        },
        { name: 'All Files', extensions: ['*'] }
      ]
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) {
      return [];
    }

    const picked: Array<{
      path: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      kind: 'image' | 'file';
      content?: string;
      contentBase64?: string;
      isBinary: boolean;
    }> = [];

    for (const filePath of res.filePaths.slice(0, 12)) {
      if (!filePath) continue;
      const info = await stat(filePath);
      if (!info.isFile()) continue;
      if (info.size > MAX_KB_FILE_BYTES) {
        throw new Error(
          `File "${path.basename(filePath)}" exceeds maximum size of 20 MiB (${Math.round(info.size / (1024 * 1024))} MiB).`
        );
      }

      const fileName = path.basename(filePath);
      const ext = path.extname(fileName).toLowerCase();
      const imageMime = IMAGE_MIME_BY_EXT[ext];
      const buf = await readFile(filePath);

      if (imageMime) {
        picked.push({
          path: filePath,
          fileName,
          mimeType: imageMime,
          sizeBytes: info.size,
          kind: 'image',
          contentBase64: buf.toString('base64'),
          isBinary: true
        });
        continue;
      }

      const isDeclaredBinary = BINARY_DOC_EXTENSIONS.has(ext);
      let hasNul = isDeclaredBinary;
      if (!hasNul) {
        const sniffLen = Math.min(buf.length, 4096);
        for (let i = 0; i < sniffLen; i += 1) {
          if (buf[i] === 0) {
            hasNul = true;
            break;
          }
        }
      }

      const mimeType = guessAttachmentMimeType(ext);
      if (hasNul || info.size > MAX_INLINE_TEXT_BYTES) {
        picked.push({
          path: filePath,
          fileName,
          mimeType,
          sizeBytes: info.size,
          kind: 'file',
          contentBase64: buf.toString('base64'),
          isBinary: hasNul
        });
      } else {
        picked.push({
          path: filePath,
          fileName,
          mimeType,
          sizeBytes: info.size,
          kind: 'file',
          content: buf.toString('utf8'),
          isBinary: false
        });
      }
    }

    return picked;
  });

  // Window controls (used by custom frameless Monochrome Studio titlebar on Windows)
  ipcMain.handle('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return false;
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });
  ipcMain.handle('window:is-maximized', () =>
    Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized())
  );

  // Native find-in-page (`Cmd/Ctrl+F`)
  ipcMain.handle(
    'window:find-in-page',
    (
      _event,
      text: string,
      options?: { forward?: boolean; findNext?: boolean; matchCase?: boolean }
    ) => {
      const win = mainWindow;
      const clean = typeof text === 'string' ? text : '';
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
        return 0;
      }
      if (!clean) {
        win.webContents.stopFindInPage('clearSelection');
        return 0;
      }
      return win.webContents.findInPage(clean, {
        forward: options?.forward ?? true,
        findNext: options?.findNext ?? false,
        matchCase: options?.matchCase ?? false
      });
    }
  );
  ipcMain.handle(
    'window:stop-find-in-page',
    (_event, action?: 'clearSelection' | 'keepSelection' | 'activateSelection') => {
      const win = mainWindow;
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
        return;
      }
      win.webContents.stopFindInPage(action ?? 'clearSelection');
    }
  );

  // Native menu bar locale & OS context menus
  ipcMain.handle('menu:set-locale', (_event, locale: string) => {
    if (typeof locale === 'string') {
      menuController.setLocale(locale);
    }
  });
  ipcMain.handle('menu:popupContextMenu', (event, params: NativeContextMenuPopupParams) => {
    const senderWin = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    return popupNativeContextMenu(senderWin, params);
  });

  // Auto-updater
  ipcMain.handle('updater:check', () => updaterController.checkForUpdate());
  ipcMain.handle('updater:download', () => updaterController.downloadUpdate());
  ipcMain.handle('updater:install-and-restart', () => updaterController.installAndRestart());
  ipcMain.handle('updater:get-channel', () => updaterController.getChannel());
  ipcMain.handle('updater:set-channel', (_event, channel: string) =>
    updaterController.setChannel(channel)
  );

  // Native Chromium WebContentsView browser
  ipcMain.handle('browser:open', (_event, params: ElectronBrowserOpenParams) =>
    browserViews.openTab(params)
  );
  ipcMain.handle('browser:bounds', (_event, params: ElectronBrowserBoundsParams) => {
    browserViews.setBounds(params);
  });
  ipcMain.on('browser:bounds-fast', (_event, params: ElectronBrowserBoundsParams) => {
    browserViews.setBounds(params);
  });
  ipcMain.handle('browser:navigate', (_event, params: { tabId: string; url: string }) =>
    browserViews.navigate(params.tabId, params.url)
  );
  ipcMain.handle('browser:action', (_event, params: { tabId: string; action: ElectronBrowserAction }) => {
    browserViews.action(params.tabId, params.action);
  });
  ipcMain.handle('browser:close', (_event, tabId: string) => {
    browserViews.closeTab(tabId);
  });
  ipcMain.handle('browser:close-many', (_event, tabIds: string[]) => {
    if (Array.isArray(tabIds)) {
      browserViews.closeTabs(tabIds);
    }
  });
  ipcMain.handle('browser:capture-preview', (_event, tabId: string) =>
    browserViews.capturePreview(tabId)
  );
  ipcMain.handle('browser:hide-all', () => {
    browserViews.hideAll();
  });

  // Native persistent PTY terminal
  ipcMain.handle('pty:spawn', (_event, params: ElectronPtySpawnParams) =>
    ptyHost.spawnSession(params)
  );
  ipcMain.handle('pty:write', (_event, sessionId: string, data: string) => {
    ptyHost.write(sessionId, data);
  });
  ipcMain.handle('pty:resize', (_event, sessionId: string, cols: number, rows: number) => {
    ptyHost.resize(sessionId, cols, rows);
  });
  ipcMain.handle('pty:kill', (_event, sessionId: string) => {
    ptyHost.killSession(sessionId);
  });
  ipcMain.handle('pty:kill-many', (_event, sessionIds: string[]) => {
    if (Array.isArray(sessionIds)) {
      ptyHost.killSessions(sessionIds);
    }
  });
  ipcMain.handle('pty:kill-prefix', (_event, prefix: string) => {
    if (typeof prefix === 'string') {
      ptyHost.killByPrefix(prefix);
    }
  });
}

// Ensure single desktop instance
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    registerAppProtocol();
    browserViews.configureBrowserSession();
    updaterController.syncPersistedChannel();
    daemonHost.setBrowserRpcHandler((req) => browserViews.handleAgentBrowserRpc(req));
    registerIpcHandlers();
    menuController.install();

    // Warm start local daemon in parallel with window creation
    void daemonHost.ensureStarted().catch(() => {
      // Renderer queries daemon:get-connection and displays actionable diagnostics if startup failed.
    });

    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (shutdownCompleted) {
      return;
    }
    if (!isShuttingDown) {
      isShuttingDown = true;
      event.preventDefault();
      void shutdownAllServices().finally(() => {
        app.quit();
      });
    }
  });
}
