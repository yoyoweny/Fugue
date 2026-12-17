export const DEFAULT_BROWSER_INSPECT_MAX_CHARS = 8_000;
export const MAX_BROWSER_INSPECT_MAX_CHARS = 24_000;
export const MAX_INLINE_SCREENSHOT_BASE64_CHARS = 24_000;

export type BrowserGateKind = 'captcha' | 'login' | 'payment';

export interface BrowserGateStatus {
  blocked: boolean;
  kind?: BrowserGateKind;
  reason?: string;
}

export interface BrowserConsoleEntry {
  level: 'log' | 'info' | 'warn' | 'error';
  message: string;
  source?: string;
  line?: number;
  timestamp?: number;
}

export interface BrowserOpenRequest {
  url: string;
  tabId?: string;
  title?: string;
  projectId: string;
  agentId: string;
}

export interface BrowserOpenResult {
  tabId: string;
  url: string;
  title?: string;
  gate?: BrowserGateStatus;
}

export interface BrowserInteractiveElementSummary {
  selector: string;
  tag: string;
  role?: string;
  text?: string;
  ariaLabel?: string;
  placeholder?: string;
  inputType?: string;
  href?: string;
  disabled?: boolean;
}

export interface BrowserInspectRequest {
  tabId?: string;
  selector?: string;
  maxTextChars?: number;
  projectId: string;
  agentId: string;
}

export interface BrowserInspectResult {
  tabId: string;
  url: string;
  title: string;
  textSummary: string;
  interactiveElements?: BrowserInteractiveElementSummary[];
  consoleErrors: BrowserConsoleEntry[];
  gate?: BrowserGateStatus;
}

export interface BrowserScreenshotRequest {
  tabId?: string;
  format?: 'png' | 'jpeg';
  quality?: number;
  fullPage?: boolean;
  projectId: string;
  agentId: string;
}

export interface BrowserScreenshotResult {
  tabId: string;
  url: string;
  mimeType: 'image/png' | 'image/jpeg';
  dataBase64: string;
  width?: number;
  height?: number;
  gate?: BrowserGateStatus;
}

export type BrowserActAction = 'click' | 'fill' | 'scroll' | 'back' | 'reload';

export interface BrowserActRequest {
  tabId?: string;
  action: BrowserActAction;
  selector?: string;
  text?: string;
  deltaY?: number;
  deltaX?: number;
  projectId: string;
  agentId: string;
}

export interface BrowserActResult {
  ok: boolean;
  tabId: string;
  url: string;
  title?: string;
  detail?: string;
  gate?: BrowserGateStatus;
}

export interface BrowserBridgeDriver {
  open(req: BrowserOpenRequest): Promise<BrowserOpenResult>;
  inspect(req: BrowserInspectRequest): Promise<BrowserInspectResult>;
  screenshot(req: BrowserScreenshotRequest): Promise<BrowserScreenshotResult>;
  act(req: BrowserActRequest): Promise<BrowserActResult>;
}

export interface BrowserToolsOptions {
  /** Override maximum base64 chars returned inline before spilling screenshot bytes to artifactDir. */
  maxInlineScreenshotBase64Chars?: number;
}
