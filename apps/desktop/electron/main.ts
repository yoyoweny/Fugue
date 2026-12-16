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
import { ElectronAppMenuController } from './menu';
import {
  FUGUE_APP_HOST,
  FUGUE_APP_ORIGIN,
  FUGUE_APP_SCHEME,
  resolvePersistentDataDir,
  validateExternalHttpUrl
} from './paths';
import { ElectronPtyHost, type ElectronPtySpawnParams } from './pty-host';
import { ElectronUpdaterController } from './updater';

const MAX_KB_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
const MAX_INLINE_TEXT_BYTES = 2 * 1024 * 1024; // 2 MiB inline preview text
const BINARY_DOC_EXTENSIONS = new Set(['.pdf', '.docx']);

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
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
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

  win.once('ready-to-show', () => {
    win.show();
  });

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

    if (isDeclaredBinary) {
      return {
        path: filePath,
        fileName,
        sizeBytes: info.size,
        isBinary: true
      };
    }

    if (info.size <= MAX_INLINE_TEXT_BYTES) {
      const buf = await readFile(filePath);
      const sniffLen = Math.min(buf.length, 4096);
      let hasNul = false;
      for (let i = 0; i < sniffLen; i += 1) {
        if (buf[i] === 0) {
          hasNul = true;
          break;
        }
      }
      if (hasNul) {
        return {
          path: filePath,
          fileName,
          sizeBytes: info.size,
          isBinary: true
        };
      }
      return {
        path: filePath,
        fileName,
        sizeBytes: info.size,
        content: buf.toString('utf8'),
        isBinary: false
      };
    }

    return {
      path: filePath,
      fileName,
      sizeBytes: info.size,
      isBinary: false
    };
  });

  // Native menu bar locale
  ipcMain.handle('menu:set-locale', (_event, locale: string) => {
    if (typeof locale === 'string') {
      menuController.setLocale(locale);
    }
  });

  // Auto-updater
  ipcMain.handle('updater:check', () => updaterController.checkForUpdate());
  ipcMain.handle('updater:download', () => updaterController.downloadUpdate());
  ipcMain.handle('updater:install-and-restart', () => updaterController.installAndRestart());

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
  ipcMain.handle('browser:hide-all', () => {
    browserViews.hideAll();
  });

  // Native PTY terminal
  ipcMain.handle('pty:spawn', (_event, params: ElectronPtySpawnParams) => {
    ptyHost.spawnSession(params);
  });
  ipcMain.handle('pty:write', (_event, sessionId: string, data: string) => {
    ptyHost.write(sessionId, data);
  });
  ipcMain.handle('pty:resize', (_event, sessionId: string, cols: number, rows: number) => {
    ptyHost.resize(sessionId, cols, rows);
  });
  ipcMain.handle('pty:kill', (_event, sessionId: string) => {
    ptyHost.killSession(sessionId);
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
