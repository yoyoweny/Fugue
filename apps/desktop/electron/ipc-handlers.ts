import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import type {
  ElectronBrowserAction,
  ElectronBrowserBoundsParams,
  ElectronBrowserOpenParams,
  ElectronBrowserViewManager
} from './browser-views';
import {
  popupNativeContextMenu,
  type NativeContextMenuPopupParams
} from './context-menu';
import type { ElectronDaemonHost } from './daemon-host';
import type { ElectronAppMenuController } from './menu';
import { resolvePersistentDataDir, validateExternalHttpUrl } from './paths';
import type { ElectronPtyHost, ElectronPtySpawnParams } from './pty-host';
import type { ElectronUpdaterController } from './updater';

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
  if (IMAGE_MIME_BY_EXT[ext]) return IMAGE_MIME_BY_EXT[ext];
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

function sniffBinaryContent(buf: Buffer, ext: string): boolean {
  if (BINARY_DOC_EXTENSIONS.has(ext)) return true;
  const sniffLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sniffLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export interface MainIpcHandlerDeps {
  getMainWindow: () => BrowserWindow | null;
  daemonHost: ElectronDaemonHost;
  browserViews: ElectronBrowserViewManager;
  ptyHost: ElectronPtyHost;
  menuController: ElectronAppMenuController;
  updaterController: ElectronUpdaterController;
}

export function registerIpcHandlers(deps: MainIpcHandlerDeps): void {
  const {
    getMainWindow,
    daemonHost,
    browserViews,
    ptyHost,
    menuController,
    updaterController
  } = deps;

  // Daemon lifecycle
  ipcMain.handle('daemon:get-connection', () => daemonHost.getConnection());
  ipcMain.handle('daemon:restart', () => daemonHost.restart());
  ipcMain.handle('daemon:get-vault-recovery-notice', () => daemonHost.getVaultRecoveryNotice());

  // App metadata & OS helpers
  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('app:get-data-dir', () => resolvePersistentDataDir());
  ipcMain.handle('app:reveal-data-dir', async () => {
    const err = await shell.openPath(resolvePersistentDataDir());
    if (err) throw new Error(`Failed to reveal data directory: ${err}`);
  });
  ipcMain.handle('app:open-external-url', async (_event, url: string) => {
    await shell.openExternal(validateExternalHttpUrl(url));
  });

  // Native dialogs
  ipcMain.handle('dialog:pick-workspace-dir', async () => {
    const win = getMainWindow();
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled || res.filePaths.length === 0 ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle('dialog:pick-kb-file', async () => {
    const win = getMainWindow();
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
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const filePath = !res.canceled ? res.filePaths[0] : undefined;
    if (!filePath) return null;
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('Selected path is not a regular file.');
    if (info.size > MAX_KB_FILE_BYTES) {
      throw new Error(
        `File exceeds maximum size of 20 MiB (${Math.round(info.size / (1024 * 1024))} MiB).`
      );
    }

    const fileName = path.basename(filePath);
    const ext = path.extname(fileName).toLowerCase();
    const buf = await readFile(filePath);
    const hasNul = sniffBinaryContent(buf, ext);

    // SEC-03: Read user-picked files inside trusted main process so kb.ingestFile needs no host path access.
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
    const win = getMainWindow();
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
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return [];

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

      const hasNul = sniffBinaryContent(buf, ext);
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

  // Window controls (custom frameless Monochrome Studio titlebar on Windows)
  ipcMain.handle('window:minimize', () => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.minimize();
  });
  ipcMain.handle('window:toggle-maximize', () => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle('window:close', () => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.handle('window:is-maximized', () => {
    const win = getMainWindow();
    return Boolean(win && !win.isDestroyed() && win.isMaximized());
  });

  // Native find-in-page (`Cmd/Ctrl+F`)
  ipcMain.handle(
    'window:find-in-page',
    (
      _event,
      text: string,
      options?: { forward?: boolean; findNext?: boolean; matchCase?: boolean }
    ) => {
      const win = getMainWindow();
      const clean = typeof text === 'string' ? text : '';
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return 0;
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
      const win = getMainWindow();
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      win.webContents.stopFindInPage(action ?? 'clearSelection');
    }
  );

  // Native menu bar locale & OS context menus
  ipcMain.handle('menu:set-locale', (_event, locale: string) => {
    if (typeof locale === 'string') menuController.setLocale(locale);
  });
  ipcMain.handle('menu:popupContextMenu', (event, params: NativeContextMenuPopupParams) => {
    const senderWin = BrowserWindow.fromWebContents(event.sender) ?? getMainWindow();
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
  ipcMain.handle(
    'browser:action',
    (_event, params: { tabId: string; action: ElectronBrowserAction }) => {
      browserViews.action(params.tabId, params.action);
    }
  );
  ipcMain.handle('browser:close', (_event, tabId: string) => {
    browserViews.closeTab(tabId);
  });
  ipcMain.handle('browser:close-many', (_event, tabIds: string[]) => {
    if (Array.isArray(tabIds)) browserViews.closeTabs(tabIds);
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
    if (Array.isArray(sessionIds)) ptyHost.killSessions(sessionIds);
  });
  ipcMain.handle('pty:kill-prefix', (_event, prefix: string) => {
    if (typeof prefix === 'string') ptyHost.killByPrefix(prefix);
  });
}
