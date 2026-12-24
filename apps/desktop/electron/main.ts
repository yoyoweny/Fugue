import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, net, protocol, session, shell } from 'electron';
import { ElectronBrowserViewManager } from './browser-views';
import { ElectronDaemonHost } from './daemon-host';
import { registerIpcHandlers } from './ipc-handlers';
import { configureMacMockKeychainIfUnsigned } from './mac-codesign';
import { ElectronAppMenuController } from './menu';
import {
  configureStableAppIdentity,
  FUGUE_APP_HOST,
  FUGUE_APP_ORIGIN,
  FUGUE_APP_SCHEME,
  isAllowedAppNavigation,
  validateExternalHttpUrl
} from './paths';
import { ElectronPtyHost } from './pty-host';
import { ElectronUpdaterController } from './updater';
import { loadValidatedWindowState, trackWindowState } from './window-state';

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
let shutdownPromise: Promise<void> | null = null;

async function shutdownAllServices(): Promise<void> {
  if (shutdownCompleted) return;
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    browserViews.destroyAll();
    ptyHost.killAll();
    await daemonHost.terminate().catch(() => undefined);
    shutdownCompleted = true;
  })();
  return shutdownPromise;
}

async function shutdownForUpdateInstall(): Promise<void> {
  isShuttingDown = true;
  browserViews.destroyAll();
  ptyHost.killAll();
  await daemonHost.stopForUpdate();
  shutdownCompleted = true;
}

function emitToMainWindow(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function broadcastToAllWindows(channel: string, payload: unknown): void {
  const seen = new Set<BrowserWindow>();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      seen.add(win);
      win.webContents.send(channel, payload);
    }
  }
  if (mainWindow && !seen.has(mainWindow)) {
    emitToMainWindow(channel, payload);
  }
}

const menuController = new ElectronAppMenuController(() => mainWindow);
const updaterController = new ElectronUpdaterController(
  () => shutdownForUpdateInstall(),
  {
    onInstallFailedRecovery: async () => {
      isShuttingDown = false;
      shutdownCompleted = false;
      shutdownPromise = null;
      try {
        const nextConnection = await daemonHost.resumeAfterAbortedShutdown();
        broadcastToAllWindows('daemon:connection-changed', nextConnection);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        broadcastToAllWindows('daemon:recovery-failed', { message });
        throw err;
      }
    },
    onAsyncInstallError: (message) => {
      broadcastToAllWindows('updater:install-failed', { message });
    }
  }
);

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
    if (savedWindowState.isFullScreen) win.setFullScreen(true);
    else if (savedWindowState.isMaximized) win.maximize();
    win.show();
  });

  win.webContents.on('found-in-page', (_event, result) => {
    emitToMainWindow('window:found-in-page', {
      activeMatchOrdinal: result.activeMatchOrdinal,
      matches: result.matches,
      finalUpdate: result.finalUpdate
    });
  });

  const emitMaximizedState = () => {
    emitToMainWindow('window:maximized-changed', win.isMaximized());
  };
  win.on('maximize', emitMaximizedState);
  win.on('unmaximize', emitMaximizedState);

  win.webContents.on('will-navigate', (event, navUrl) => {
    const devUrl = !app.isPackaged ? process.env.FUGUE_DEV_URL?.trim() : undefined;
    if (isAllowedAppNavigation(navUrl, { isPackaged: app.isPackaged, devUrl })) return;
    event.preventDefault();
    try {
      void shell.openExternal(validateExternalHttpUrl(navUrl));
    } catch {
      // Ignore disallowed schemes.
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      void shell.openExternal(validateExternalHttpUrl(url));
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

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    registerAppProtocol();
    browserViews.configureBrowserSession();
    updaterController.syncPersistedChannel();
    daemonHost.setBrowserRpcHandler((req) => browserViews.handleAgentBrowserRpc(req));
    daemonHost.setVaultRecoveryNoticeListener((notice) => {
      emitToMainWindow('daemon:vault-recovery-notice', notice);
    });
    registerIpcHandlers({
      getMainWindow: () => mainWindow,
      daemonHost,
      browserViews,
      ptyHost,
      menuController,
      updaterController
    });
    menuController.install();

    // Warm start local daemon in parallel with window creation
    void daemonHost.ensureStarted().catch(() => {
      // Renderer queries daemon:get-connection and displays actionable diagnostics if startup failed.
    });

    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
      else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', (event) => {
    if (shutdownCompleted) return;
    event.preventDefault();
    if (!isShuttingDown) {
      isShuttingDown = true;
      void shutdownAllServices().finally(() => {
        app.quit();
      });
    }
  });
}
