import { type BrowserWindow, WebContentsView } from 'electron';
import { validateExternalHttpUrl } from './paths';

const BROWSER_PARTITION = 'persist:fugue-browser';

export type ElectronBrowserAction = 'back' | 'forward' | 'reload' | 'devtools';

export interface ElectronBrowserOpenParams {
  tabId: string;
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElectronBrowserBoundsParams {
  tabId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

function clampCoord(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.round(value));
}

function clampDim(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(1, Math.round(value));
}

interface ManagedBrowserTab {
  tabId: string;
  view: WebContentsView;
  attached: boolean;
}

/**
 * Real Chromium multi-tab embedded browser powered by Electron 35+ `WebContentsView`.
 * Uses isolated persistent session `persist:fugue-browser` so embedded tabs share cookies/logins
 * cleanly across launches while staying strictly isolated from `fugue://app` IPC and daemon tokens.
 */
export class ElectronBrowserViewManager {
  private readonly tabs = new Map<string, ManagedBrowserTab>();
  private mainWindow: BrowserWindow | null = null;

  attachWindow(win: BrowserWindow | null): void {
    this.mainWindow = win;
  }

  private emitToRenderer(channel: string, payload: unknown): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      return;
    }
    win.webContents.send(channel, payload);
  }

  private ensureAttached(entry: ManagedBrowserTab): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || entry.attached) {
      return;
    }
    win.contentView.addChildView(entry.view);
    entry.attached = true;
  }

  private ensureDetached(entry: ManagedBrowserTab): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || !entry.attached) {
      return;
    }
    try {
      win.contentView.removeChildView(entry.view);
    } catch {
      // Ignore if view was already removed.
    }
    entry.attached = false;
  }

  async openTab(params: ElectronBrowserOpenParams): Promise<void> {
    const tabId = params.tabId.trim();
    if (!tabId) {
      throw new Error('Browser tab ID must not be empty.');
    }
    const safeUrl = validateExternalHttpUrl(params.url);
    const bounds = {
      x: clampCoord(params.x),
      y: clampCoord(params.y),
      width: clampDim(params.width),
      height: clampDim(params.height)
    };

    const existing = this.tabs.get(tabId);
    if (existing && !existing.view.webContents.isDestroyed()) {
      this.ensureAttached(existing);
      existing.view.setBounds(bounds);
      existing.view.setVisible(true);
      await existing.view.webContents.loadURL(safeUrl).catch(() => undefined);
      return;
    }

    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true
      }
    });

    const wc = view.webContents;

    // Enforce strict http/https navigation inside embedded browser tabs
    wc.on('will-navigate', (event, navUrl) => {
      try {
        const parsed = new URL(navUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || navUrl === 'about:blank') {
          return;
        }
      } catch {
        // Block malformed navigation URLs
      }
      event.preventDefault();
    });

    // Keep target="_blank" popups cleanly inside the same embedded tab
    wc.setWindowOpenHandler(({ url }) => {
      try {
        const nextSafeUrl = validateExternalHttpUrl(url);
        void wc.loadURL(nextSafeUrl).catch(() => undefined);
      } catch {
        // Ignore disallowed popup schemes
      }
      return { action: 'deny' };
    });

    wc.on('did-navigate', (_event, navUrl) => {
      if (/^https?:\/\//i.test(navUrl)) {
        this.emitToRenderer('browser:url-changed', { tabId, url: navUrl });
      }
    });

    wc.on('did-navigate-in-page', (_event, navUrl, isMainFrame) => {
      if (isMainFrame && /^https?:\/\//i.test(navUrl)) {
        this.emitToRenderer('browser:url-changed', { tabId, url: navUrl });
      }
    });

    wc.on('page-title-updated', (_event, title) => {
      const cleanTitle = title.trim();
      if (cleanTitle) {
        this.emitToRenderer('browser:title-changed', { tabId, title: cleanTitle });
      }
    });

    const entry: ManagedBrowserTab = { tabId, view, attached: false };
    this.tabs.set(tabId, entry);
    this.ensureAttached(entry);
    view.setBounds(bounds);
    view.setVisible(true);

    await wc.loadURL(safeUrl).catch(() => undefined);
  }

  setBounds(params: ElectronBrowserBoundsParams): void {
    const tabId = params.tabId.trim();
    const entry = this.tabs.get(tabId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }

    if (params.visible && params.width >= 1 && params.height >= 1) {
      this.ensureAttached(entry);
      entry.view.setBounds({
        x: clampCoord(params.x),
        y: clampCoord(params.y),
        width: clampDim(params.width),
        height: clampDim(params.height)
      });
      entry.view.setVisible(true);
    } else {
      entry.view.setVisible(false);
    }
  }

  async navigate(tabId: string, rawUrl: string): Promise<void> {
    const entry = this.tabs.get(tabId.trim());
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    const safeUrl = validateExternalHttpUrl(rawUrl);
    await entry.view.webContents.loadURL(safeUrl).catch(() => undefined);
  }

  action(tabId: string, action: ElectronBrowserAction): void {
    const entry = this.tabs.get(tabId.trim());
    if (!entry || entry.view.webContents.isDestroyed()) {
      return;
    }
    const wc = entry.view.webContents;
    switch (action) {
      case 'back':
        if (wc.navigationHistory.canGoBack()) {
          wc.navigationHistory.goBack();
        }
        break;
      case 'forward':
        if (wc.navigationHistory.canGoForward()) {
          wc.navigationHistory.goForward();
        }
        break;
      case 'reload':
        wc.reload();
        break;
      case 'devtools':
        if (wc.isDevToolsOpened()) {
          wc.closeDevTools();
        } else {
          wc.openDevTools({ mode: 'detach' });
        }
        break;
    }
  }

  closeTab(tabId: string): void {
    const cleanId = tabId.trim();
    const entry = this.tabs.get(cleanId);
    if (!entry) {
      return;
    }
    this.tabs.delete(cleanId);
    entry.view.setVisible(false);
    this.ensureDetached(entry);
    if (!entry.view.webContents.isDestroyed()) {
      if (entry.view.webContents.isDevToolsOpened()) {
        entry.view.webContents.closeDevTools();
      }
      entry.view.webContents.close();
    }
  }

  hideAll(): void {
    for (const entry of this.tabs.values()) {
      if (!entry.view.webContents.isDestroyed()) {
        entry.view.setVisible(false);
      }
    }
  }

  destroyAll(): void {
    for (const tabId of Array.from(this.tabs.keys())) {
      this.closeTab(tabId);
    }
  }
}
