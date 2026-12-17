import type { SandboxedTool } from '@fugue/protocol';
import { createBrowserActTool, createBrowserOpenTool } from './action-tools.js';
import { createBrowserInspectTool, createBrowserScreenshotTool } from './inspect-tools.js';
import type { BrowserBridgeDriver, BrowserToolsOptions } from './types.js';

export { createBrowserActTool, createBrowserOpenTool } from './action-tools.js';
export {
  detectBrowserGateFromSignals,
  detectSensitiveActTarget,
  validateBrowserUrl
} from './guards.js';
export { createBrowserInspectTool, createBrowserScreenshotTool } from './inspect-tools.js';
export {
  DEFAULT_BROWSER_INSPECT_MAX_CHARS,
  MAX_BROWSER_INSPECT_MAX_CHARS,
  MAX_INLINE_SCREENSHOT_BASE64_CHARS,
  type BrowserActAction,
  type BrowserActRequest,
  type BrowserActResult,
  type BrowserBridgeDriver,
  type BrowserConsoleEntry,
  type BrowserGateKind,
  type BrowserGateStatus,
  type BrowserInspectRequest,
  type BrowserInspectResult,
  type BrowserInteractiveElementSummary,
  type BrowserOpenRequest,
  type BrowserOpenResult,
  type BrowserScreenshotRequest,
  type BrowserScreenshotResult,
  type BrowserToolsOptions
} from './types.js';

/**
 * Creates the full visible-browser agent tool set (`browser_open`, `browser_inspect`,
 * `browser_screenshot`, `browser_act`) backed by an injected `BrowserBridgeDriver`.
 */
export function createBrowserTools(
  driver: BrowserBridgeDriver,
  options: BrowserToolsOptions = {}
): SandboxedTool[] {
  return [
    createBrowserOpenTool(driver),
    createBrowserInspectTool(driver),
    createBrowserScreenshotTool(driver, options),
    createBrowserActTool(driver)
  ];
}
