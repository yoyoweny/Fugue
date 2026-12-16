import { session, type BrowserWindow, WebContentsView } from 'electron';
import { validateExternalHttpUrl } from './paths';

const BROWSER_PARTITION = 'persist:fugue-browser';
const MAX_CONSOLE_ERRORS = 40;
const AGENT_NAV_TIMEOUT_MS = 6_000;

export type ElectronBrowserAction = 'back' | 'forward' | 'reload' | 'devtools';

export interface AgentBrowserRpcRequest {
  type: 'fugue:browser-rpc:request';
  requestId: string;
  method: 'open' | 'inspect' | 'screenshot' | 'act';
  params: {
    projectId?: string;
    agentId?: string;
    tabId?: string;
    url?: string;
    format?: 'png' | 'jpeg';
    action?: 'click' | 'fill' | 'scroll' | 'back' | 'reload';
    selector?: string;
    value?: string;
    text?: string;
    deltaY?: number;
    x?: number;
    y?: number;
  };
}

export interface AgentBrowserGateDetection {
  blocked: boolean;
  kind?: 'captcha' | 'login' | 'payment';
  reason?: string;
}

export interface AgentBrowserRpcResult {
  tabId: string;
  url: string;
  title?: string;
  domSummary?: string;
  consoleErrors?: string[];
  mimeType?: 'image/png' | 'image/jpeg';
  dataBase64?: string;
  width?: number;
  height?: number;
  executed?: boolean;
  detail?: string;
  gateDetected?: AgentBrowserGateDetection;
}

export interface AgentBrowserRpcResponse {
  type: 'fugue:browser-rpc:response';
  requestId: string;
  ok: boolean;
  result?: AgentBrowserRpcResult;
  error?: string;
}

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
  consoleErrors: string[];
}

function normalizeConsoleMessageArgs(args: unknown[]): { isWarnOrError: boolean; text: string } | null {
  if (args.length === 0) {
    return null;
  }
  const first = args[0];
  // Electron 35+ new signature: single Event object with { level, message, lineNumber, sourceId }
  if (first && typeof first === 'object' && 'message' in first) {
    const rec = first as { level?: unknown; message?: unknown; sourceId?: unknown; lineNumber?: unknown };
    const level = rec.level;
    const isWarnOrError =
      level === 'error' ||
      level === 'warning' ||
      (typeof level === 'number' && level >= 2);
    const msg = typeof rec.message === 'string' ? rec.message.trim() : '';
    if (!msg) return null;
    const source = typeof rec.sourceId === 'string' && rec.sourceId ? ` (${rec.sourceId}:${rec.lineNumber ?? 0})` : '';
    const prefix = level === 'warning' || level === 2 ? '[warn] ' : '[error] ';
    return { isWarnOrError, text: `${prefix}${msg}${source}`.slice(0, 300) };
  }
  // Legacy signature: (_event, level: number, message: string, line: number, sourceId: string)
  const level = args[1];
  const message = args[2];
  const line = args[3];
  const sourceId = args[4];
  const isWarnOrError = typeof level === 'number' && level >= 2;
  const msg = typeof message === 'string' ? message.trim() : '';
  if (!msg) return null;
  const source = typeof sourceId === 'string' && sourceId ? ` (${sourceId}:${line ?? 0})` : '';
  const prefix = level === 2 ? '[warn] ' : '[error] ';
  return { isWarnOrError, text: `${prefix}${msg}${source}`.slice(0, 300) };
}

const INSPECT_DOM_SCRIPT = `(() => {
  const title = (document.title || '').trim();
  const url = location.href || '';
  const lowerUrl = url.toLowerCase();
  const bodyText = (document.body ? (document.body.innerText || '') : '').replace(/\\s+/g, ' ').trim();
  const lowerText = bodyText.toLowerCase().slice(0, 6000);

  const isVisible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };

  // Detect CAPTCHA / anti-bot / login / payment gates (never bypass or automate these).
  let gateDetected = { blocked: false };
  const iframes = Array.from(document.querySelectorAll('iframe'));
  const hasCaptchaFrame = iframes.some((f) => {
    const src = (f.getAttribute('src') || '').toLowerCase();
    return /recaptcha|hcaptcha|challenges\\.cloudflare\\.com|turnstile|altcha|arkoselabs|geetest/.test(src);
  });
  const hasCaptchaEl = Boolean(
    document.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey], altcha-widget')
  );
  const hasCaptchaText =
    /verify you are human|i am not a robot|i'm not a robot|just a moment|attention required!.*cloudflare|complete the security check|人机验证|安全验证|滑块验证/.test(
      lowerText
    );
  if (hasCaptchaFrame || hasCaptchaEl || hasCaptchaText) {
    gateDetected = {
      blocked: true,
      kind: 'captcha',
      reason: 'Page is gated by a CAPTCHA or anti-bot verification challenge. Ask the user to complete it directly in the visible Browser pane.'
    };
  } else {
    const paymentFrame = iframes.some((f) => {
      const src = (f.getAttribute('src') || '').toLowerCase();
      return /js\\.stripe\\.com|checkout\\.stripe\\.com|paypal\\.com\\/checkout|adyen|braintree/.test(src);
    });
    const paymentInput = Array.from(document.querySelectorAll('input')).some((inp) => {
      if (!isVisible(inp)) return false;
      const ac = (inp.getAttribute('autocomplete') || '').toLowerCase();
      const name = ((inp.getAttribute('name') || '') + ' ' + (inp.getAttribute('id') || '')).toLowerCase();
      return /cc-number|cc-csc|cc-exp/.test(ac) || /cardnumber|card_number|cvv|cvc/.test(name);
    });
    if (paymentFrame || paymentInput) {
      gateDetected = {
        blocked: true,
        kind: 'payment',
        reason: 'Page contains a payment or checkout form. Ask the user to review and complete payment directly in the visible Browser pane.'
      };
    } else {
      const visiblePassword = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisible);
      const looksLikeAuthUrl = /\\/(login|signin|sign-in|auth|oauth|sso|authorize)(\\/|$|\\?)/i.test(lowerUrl);
      if (visiblePassword || (looksLikeAuthUrl && document.querySelector('form'))) {
        gateDetected = {
          blocked: true,
          kind: 'login',
          reason: 'Page requires user authentication/login. Ask the user to sign in directly in the visible Browser pane.'
        };
      }
    }
  }

  const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
    .filter(isVisible)
    .slice(0, 14)
    .map((h) => h.tagName.toLowerCase() + ': ' + (h.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120));

  const controls = Array.from(
    document.querySelectorAll('a[href], button, input, textarea, select, [role="button"]')
  )
    .filter(isVisible)
    .slice(0, 32)
    .map((el) => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? '#' + el.id : '';
      const name = el.getAttribute('name') ? '[name="' + el.getAttribute('name') + '"]' : '';
      const type = el.getAttribute('type') ? '(' + el.getAttribute('type') + ')' : '';
      const label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.textContent ||
        ''
      ).replace(/\\s+/g, ' ').trim().slice(0, 64);
      const hint = id || name || tag;
      return tag + type + ' ' + hint + (label ? ' — "' + label + '"' : '');
    });

  const parts = [];
  parts.push('Title: ' + (title || '(untitled)'));
  parts.push('URL: ' + url);
  if (gateDetected.blocked) {
    parts.push('GATE DETECTED (' + gateDetected.kind + '): ' + gateDetected.reason);
  }
  if (headings.length > 0) {
    parts.push('Headings:\\n' + headings.map((h) => '  - ' + h).join('\\n'));
  }
  if (controls.length > 0) {
    parts.push('Interactive Controls (' + controls.length + '):\\n' + controls.map((c) => '  - ' + c).join('\\n'));
  }
  if (bodyText) {
    parts.push('Visible Text Excerpt:\\n' + bodyText.slice(0, 2600));
  }

  return {
    title,
    url,
    domSummary: parts.join('\\n\\n').slice(0, 5000),
    gateDetected
  };
})()`;

/**
 * Real Chromium multi-tab embedded browser powered by Electron `WebContentsView`.
 * Uses isolated persistent session `persist:fugue-browser` with strict permission lockdown
 * (denying camera/mic/geolocation/notifications/midi/hid/serial/clipboard-read, allowing only
 * safe `clipboard-sanitized-write`) while staying completely isolated from `fugue://app` IPC.
 */
export class ElectronBrowserViewManager {
  private readonly tabs = new Map<string, ManagedBrowserTab>();
  private mainWindow: BrowserWindow | null = null;
  private sessionConfigured = false;

  attachWindow(win: BrowserWindow | null): void {
    this.mainWindow = win;
  }

  configureBrowserSession(): void {
    if (this.sessionConfigured) {
      return;
    }
    this.sessionConfigured = true;
    const browserSession = session.fromPartition(BROWSER_PARTITION);
    browserSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === 'clipboard-sanitized-write');
    });
    browserSession.setPermissionCheckHandler((_webContents, permission) => {
      return permission === 'clipboard-sanitized-write';
    });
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
    this.configureBrowserSession();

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

    const entry: ManagedBrowserTab = { tabId, view, attached: false, consoleErrors: [] };

    wc.on('did-start-navigation', (_event, _navUrl, _isInPlace, isMainFrame) => {
      if (isMainFrame) {
        entry.consoleErrors.length = 0;
      }
    });

    (wc as unknown as { on(event: string, listener: (...args: unknown[]) => void): void }).on(
      'console-message',
      (...args: unknown[]) => {
        const parsed = normalizeConsoleMessageArgs(args);
        if (!parsed || !parsed.isWarnOrError) {
          return;
        }
        entry.consoleErrors.push(parsed.text);
        if (entry.consoleErrors.length > MAX_CONSOLE_ERRORS) {
          entry.consoleErrors.splice(0, entry.consoleErrors.length - MAX_CONSOLE_ERRORS);
        }
      }
    );

    this.tabs.set(tabId, entry);
    this.ensureAttached(entry);
    view.setBounds(bounds);
    view.setVisible(true);

    await wc.loadURL(safeUrl).catch(() => undefined);
  }

  private async waitForLoadSettled(wc: Electron.WebContents): Promise<void> {
    if (!wc.isLoadingMainFrame()) {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        wc.removeListener('did-finish-load', done);
        wc.removeListener('did-fail-load', done);
        wc.removeListener('did-stop-loading', done);
        resolve();
      };
      const timer = setTimeout(done, AGENT_NAV_TIMEOUT_MS);
      wc.once('did-finish-load', done);
      wc.once('did-fail-load', done);
      wc.once('did-stop-loading', done);
    });
  }

  private async ensureAgentTab(
    tabId: string,
    url?: string,
    agentId?: string,
    projectId?: string
  ): Promise<ManagedBrowserTab> {
    const cleanTabId = tabId.trim() || `agent-browser-${(agentId || 'main').trim()}`;
    const existing = this.tabs.get(cleanTabId);
    if (existing && !existing.view.webContents.isDestroyed()) {
      if (url) {
        const safeUrl = validateExternalHttpUrl(url);
        await existing.view.webContents.loadURL(safeUrl).catch(() => undefined);
        await this.waitForLoadSettled(existing.view.webContents);
        this.emitToRenderer('browser:agent-opened', {
          tabId: cleanTabId,
          url: existing.view.webContents.getURL() || safeUrl,
          title: existing.view.webContents.getTitle() || undefined,
          ...(agentId ? { agentId } : {}),
          ...(projectId ? { projectId } : {})
        });
      }
      return existing;
    }

    if (!url) {
      throw new Error(`Browser tab "${cleanTabId}" is not open yet. Call browser_open with a URL first.`);
    }

    const safeUrl = validateExternalHttpUrl(url);
    // Open hidden with standard desktop bounds until renderer mounts & syncs the visible pane slot.
    await this.openTab({
      tabId: cleanTabId,
      url: safeUrl,
      x: 0,
      y: 0,
      width: 1024,
      height: 720
    });
    const created = this.tabs.get(cleanTabId);
    if (!created || created.view.webContents.isDestroyed()) {
      throw new Error(`Failed to initialize browser tab "${cleanTabId}".`);
    }
    created.view.setVisible(false);
    await this.waitForLoadSettled(created.view.webContents);
    this.emitToRenderer('browser:agent-opened', {
      tabId: cleanTabId,
      url: created.view.webContents.getURL() || safeUrl,
      title: created.view.webContents.getTitle() || undefined,
      ...(agentId ? { agentId } : {}),
      ...(projectId ? { projectId } : {})
    });
    return created;
  }

  private async runInspectScript(entry: ManagedBrowserTab): Promise<{
    title: string;
    url: string;
    domSummary: string;
    gateDetected: AgentBrowserGateDetection;
  }> {
    const wc = entry.view.webContents;
    try {
      const inspected = (await wc.executeJavaScript(INSPECT_DOM_SCRIPT, true)) as {
        title?: string;
        url?: string;
        domSummary?: string;
        gateDetected?: AgentBrowserGateDetection;
      };
      return {
        title: typeof inspected?.title === 'string' ? inspected.title : wc.getTitle(),
        url: typeof inspected?.url === 'string' ? inspected.url : wc.getURL(),
        domSummary: typeof inspected?.domSummary === 'string' ? inspected.domSummary : '',
        gateDetected: inspected?.gateDetected ?? { blocked: false }
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        title: wc.getTitle(),
        url: wc.getURL(),
        domSummary: `Unable to inspect DOM: ${msg}`,
        gateDetected: { blocked: false }
      };
    }
  }

  /**
   * Handles structured IPC browser tool requests originating from the local Fugue daemon
   * (`browser_open`, `browser_inspect`, `browser_screenshot`, `browser_act`), enforcing
   * strict non-bypass guardrails on CAPTCHA, login, and payment gates.
   */
  async handleAgentBrowserRpc(req: AgentBrowserRpcRequest): Promise<AgentBrowserRpcResponse> {
    const { requestId, method, params } = req;
    const tabId = (params.tabId?.trim() || `agent-browser-${params.agentId?.trim() || 'main'}`);
    try {
      if (method === 'open') {
        if (!params.url?.trim()) {
          throw new Error('browser_open requires a valid http:// or https:// url.');
        }
        const entry = await this.ensureAgentTab(tabId, params.url, params.agentId, params.projectId);
        const inspected = await this.runInspectScript(entry);
        return {
          type: 'fugue:browser-rpc:response',
          requestId,
          ok: true,
          result: {
            tabId: entry.tabId,
            url: inspected.url,
            title: inspected.title,
            consoleErrors: [...entry.consoleErrors],
            gateDetected: inspected.gateDetected,
            detail: `Opened ${inspected.url}`
          }
        };
      }

      const entry = await this.ensureAgentTab(tabId, params.url, params.agentId, params.projectId);
      const wc = entry.view.webContents;

      if (method === 'inspect') {
        const inspected = await this.runInspectScript(entry);
        return {
          type: 'fugue:browser-rpc:response',
          requestId,
          ok: true,
          result: {
            tabId: entry.tabId,
            url: inspected.url,
            title: inspected.title,
            domSummary: inspected.domSummary,
            consoleErrors: [...entry.consoleErrors],
            gateDetected: inspected.gateDetected
          }
        };
      }

      if (method === 'screenshot') {
        const format = params.format === 'jpeg' ? 'jpeg' : 'png';
        const image = await wc.capturePage();
        if (image.isEmpty()) {
          throw new Error('Browser screenshot returned an empty frame (page may still be rendering).');
        }
        const size = image.getSize();
        const buf = format === 'jpeg' ? image.toJPEG(85) : image.toPNG();
        return {
          type: 'fugue:browser-rpc:response',
          requestId,
          ok: true,
          result: {
            tabId: entry.tabId,
            url: wc.getURL(),
            title: wc.getTitle(),
            mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
            dataBase64: buf.toString('base64'),
            width: size.width,
            height: size.height
          }
        };
      }

      if (method === 'act') {
        const action = params.action;
        if (!action) {
          throw new Error('browser_act requires an action (click | fill | scroll | back | reload).');
        }
        if (action === 'back') {
          if (wc.navigationHistory.canGoBack()) {
            wc.navigationHistory.goBack();
            await this.waitForLoadSettled(wc);
          }
          return {
            type: 'fugue:browser-rpc:response',
            requestId,
            ok: true,
            result: { tabId: entry.tabId, url: wc.getURL(), title: wc.getTitle(), executed: true, detail: 'Navigated back.' }
          };
        }
        if (action === 'reload') {
          wc.reload();
          await this.waitForLoadSettled(wc);
          return {
            type: 'fugue:browser-rpc:response',
            requestId,
            ok: true,
            result: { tabId: entry.tabId, url: wc.getURL(), title: wc.getTitle(), executed: true, detail: 'Reloaded page.' }
          };
        }
        if (action === 'scroll') {
          const deltaY = typeof params.deltaY === 'number' && Number.isFinite(params.deltaY) ? params.deltaY : 480;
          await wc.executeJavaScript(`window.scrollBy({ top: ${Math.round(deltaY)}, behavior: 'instant' }); true;`, true);
          return {
            type: 'fugue:browser-rpc:response',
            requestId,
            ok: true,
            result: { tabId: entry.tabId, url: wc.getURL(), title: wc.getTitle(), executed: true, detail: `Scrolled by ${Math.round(deltaY)}px.` }
          };
        }

        // Before click/fill, check for CAPTCHA / login / payment gates and refuse to bypass.
        const inspected = await this.runInspectScript(entry);
        if (inspected.gateDetected.blocked) {
          return {
            type: 'fugue:browser-rpc:response',
            requestId,
            ok: true,
            result: {
              tabId: entry.tabId,
              url: inspected.url,
              title: inspected.title,
              executed: false,
              gateDetected: inspected.gateDetected,
              detail: inspected.gateDetected.reason ?? 'Blocked by protected verification gate.'
            }
          };
        }

        if (action === 'click') {
          const selectorJson = JSON.stringify(params.selector ?? '');
          const textJson = JSON.stringify(params.text ?? '');
          const clickResult = (await wc.executeJavaScript(
            `(() => {
              const sel = ${selectorJson};
              const targetText = (${textJson}).trim().toLowerCase();
              let el = sel ? document.querySelector(sel) : null;
              if (!el && targetText) {
                const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="submit"], label'));
                el = candidates.find((c) => ((c.textContent || c.getAttribute('aria-label') || '').trim().toLowerCase()).includes(targetText)) || null;
              }
              if (!el) return { ok: false, detail: 'Element not found for click.' };
              const tag = (el.tagName || '').toLowerCase();
              const type = (el.getAttribute('type') || '').toLowerCase();
              if (tag === 'input' && type === 'password') {
                return { ok: false, detail: 'Refused to interact with password input.' };
              }
              el.scrollIntoView({ block: 'center', inline: 'center' });
              el.click();
              return { ok: true, detail: 'Clicked ' + tag + (el.id ? '#' + el.id : '') };
            })()`,
            true
          )) as { ok: boolean; detail: string };
          await this.waitForLoadSettled(wc);
          return {
            type: 'fugue:browser-rpc:response',
            requestId,
            ok: true,
            result: {
              tabId: entry.tabId,
              url: wc.getURL(),
              title: wc.getTitle(),
              executed: Boolean(clickResult?.ok),
              detail: clickResult?.detail ?? 'Click completed.'
            }
          };
        }

        if (action === 'fill') {
          const selectorJson = JSON.stringify(params.selector ?? '');
          const valueJson = JSON.stringify(params.value ?? params.text ?? '');
          const fillResult = (await wc.executeJavaScript(
            `(() => {
              const sel = ${selectorJson};
              const val = ${valueJson};
              const el = sel ? document.querySelector(sel) : null;
              if (!el || !('value' in el)) return { ok: false, detail: 'Input element not found for fill.' };
              const type = (el.getAttribute('type') || '').toLowerCase();
              const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
              if (type === 'password' || /cc-number|cc-csc|cc-exp/.test(ac)) {
                return { ok: false, detail: 'Refused to fill sensitive password or payment field.' };
              }
              el.focus();
              el.value = val;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return { ok: true, detail: 'Filled ' + sel };
            })()`,
            true
          )) as { ok: boolean; detail: string };
          return {
            type: 'fugue:browser-rpc:response',
            requestId,
            ok: true,
            result: {
              tabId: entry.tabId,
              url: wc.getURL(),
              title: wc.getTitle(),
              executed: Boolean(fillResult?.ok),
              detail: fillResult?.detail ?? 'Fill completed.'
            }
          };
        }

        throw new Error(`Unsupported browser_act action: ${String(action)}`);
      }

      throw new Error(`Unsupported browser RPC method: ${String(method)}`);
    } catch (err) {
      return {
        type: 'fugue:browser-rpc:response',
        requestId,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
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

  /**
   * Captures a PNG data URL snapshot of a mounted browser tab so overlapping DOM popovers
   * or dialogs can paint smoothly above the frozen page frame with zero black flash.
   */
  async capturePreview(tabId: string): Promise<string | null> {
    const entry = this.tabs.get(tabId.trim());
    if (!entry || !entry.attached || entry.view.webContents.isDestroyed()) {
      return null;
    }
    try {
      const image = await entry.view.webContents.capturePage();
      if (image.isEmpty()) {
        return null;
      }
      return image.toDataURL();
    } catch {
      return null;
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

  closeTabs(tabIds: readonly string[]): void {
    for (const tabId of tabIds) {
      if (typeof tabId === 'string' && tabId.trim()) {
        this.closeTab(tabId);
      }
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
