import type {
  DesktopBridgeTestOptions,
  DesktopBrowserAction,
  DesktopBrowserAgentOpenedEvent,
  DesktopBrowserTitleChangedEvent,
  DesktopFindInPageOptions,
  DesktopFoundInPageEvent,
  DesktopPtyAttachResult
} from '../desktop-bridge';

export const BROWSER_URL_CHANGED_EVENT = 'browser://url-changed';
export const BROWSER_TITLE_CHANGED_EVENT = 'browser://title-changed';
export const BROWSER_AGENT_OPENED_EVENT = 'browser://agent-opened';
export const PTY_OUTPUT_EVENT = 'pty://output';
export const PTY_EXIT_EVENT = 'pty://exit';

export type NativeWorkbenchClientOptions = DesktopBridgeTestOptions;
export type NativeBrowserAction = DesktopBrowserAction;
export type BrowserTitleChangedEvent = DesktopBrowserTitleChangedEvent;
export type BrowserAgentOpenedEvent = DesktopBrowserAgentOpenedEvent;

export interface BrowserTabOpenParams {
  tabId: string;
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserTabBoundsParams {
  tabId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface BrowserTabNavigateParams {
  tabId: string;
  url: string;
}

export interface BrowserTabActionParams {
  tabId: string;
  action: NativeBrowserAction;
}

export interface BrowserUrlChangedEvent {
  tabId: string;
  url: string;
}

export interface PtySpawnParams {
  sessionId: string;
  cwd: string;
  cols?: number;
  rows?: number;
  forceRestart?: boolean;
}

export type PtyAttachResult = DesktopPtyAttachResult;
export type FindInPageOptions = DesktopFindInPageOptions;
export type FoundInPageEvent = DesktopFoundInPageEvent;

export interface PtyOutputEvent {
  sessionId: string;
  data: string;
}

export interface PtyExitEvent {
  sessionId: string;
  code: number | null;
}
