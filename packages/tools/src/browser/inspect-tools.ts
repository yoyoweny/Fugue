import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import {
  clampInspectChars,
  detectBrowserGateFromSignals,
  formatGateAdvisory
} from './guards.js';
import {
  DEFAULT_BROWSER_INSPECT_MAX_CHARS,
  MAX_BROWSER_INSPECT_MAX_CHARS,
  MAX_INLINE_SCREENSHOT_BASE64_CHARS,
  type BrowserBridgeDriver,
  type BrowserToolsOptions
} from './types.js';

export function createBrowserInspectTool(driver: BrowserBridgeDriver): SandboxedTool {
  return {
    definition: {
      name: 'browser_inspect',
      description:
        'Inspect the active Fugue browser tab, returning a concise DOM text summary, interactive elements, captured console errors, and whether a CAPTCHA/login/payment gate is present.',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tabId: {
            type: 'string',
            description: 'Optional browser tab ID (defaults to the active browser tab).'
          },
          selector: {
            type: 'string',
            description: 'Optional CSS selector to scope DOM inspection.'
          },
          maxTextChars: {
            type: 'number',
            description: `Maximum characters of page text summary to return (default ${DEFAULT_BROWSER_INSPECT_MAX_CHARS}, max ${MAX_BROWSER_INSPECT_MAX_CHARS}).`
          }
        }
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const tabId =
        typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
          ? args['tabId'].trim()
          : undefined;
      const selector =
        typeof args['selector'] === 'string' && args['selector'].trim().length > 0
          ? args['selector'].trim()
          : undefined;
      const maxTextChars = clampInspectChars(args['maxTextChars']);

      try {
        const res = await driver.inspect({
          ...(tabId !== undefined ? { tabId } : {}),
          ...(selector !== undefined ? { selector } : {}),
          maxTextChars,
          projectId: ctx.projectId,
          agentId: ctx.agentId
        });

        const effectiveGate = res.gate?.blocked
          ? res.gate
          : detectBrowserGateFromSignals({
              url: res.url,
              title: res.title,
              textSummary: res.textSummary
            });

        const summary =
          res.textSummary.length > maxTextChars
            ? `${res.textSummary.slice(0, maxTextChars)}\n... [truncated]`
            : res.textSummary;
        const advisory = formatGateAdvisory(effectiveGate);

        const sections: string[] = [
          `Tab: ${res.tabId}`,
          `URL: ${res.url}`,
          `Title: ${res.title}`,
          `Gate: ${effectiveGate.blocked ? `BLOCKED (${effectiveGate.kind ?? 'captcha'})` : 'none'}`
        ];
        if (advisory) {
          sections.push(advisory);
        }
        if (res.consoleErrors.length > 0) {
          const errorLines = res.consoleErrors.slice(0, 20).map((entry) => {
            const loc = entry.source
              ? ` (${entry.source}${entry.line !== undefined ? `:${entry.line}` : ''})`
              : '';
            return `- [${entry.level}] ${entry.message}${loc}`;
          });
          sections.push(`Console Errors (${res.consoleErrors.length}):\n${errorLines.join('\n')}`);
        } else {
          sections.push('Console Errors: none');
        }
        if (res.interactiveElements && res.interactiveElements.length > 0) {
          const elemLines = res.interactiveElements.slice(0, 40).map((el) => {
            const label = el.text || el.ariaLabel || el.placeholder || '';
            const roleNote = el.role ? ` role=${el.role}` : '';
            const typeNote = el.inputType ? ` type=${el.inputType}` : '';
            const disabledNote = el.disabled ? ' [disabled]' : '';
            return `- <${el.tag}${roleNote}${typeNote}> ${el.selector}${label ? ` — "${label}"` : ''}${disabledNote}`;
          });
          sections.push(`Interactive Elements:\n${elemLines.join('\n')}`);
        }
        sections.push(`DOM Summary:\n${summary}`);

        return {
          ok: true,
          output: sections.join('\n\n')
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `BROWSER_INSPECT_FAILED: ${message}`
        };
      }
    }
  };
}

export function createBrowserScreenshotTool(
  driver: BrowserBridgeDriver,
  options: BrowserToolsOptions = {}
): SandboxedTool {
  const maxInlineChars =
    options.maxInlineScreenshotBase64Chars ?? MAX_INLINE_SCREENSHOT_BASE64_CHARS;

  return {
    definition: {
      name: 'browser_screenshot',
      description:
        'Capture a PNG or JPEG screenshot of the active Fugue browser tab for visual verification.',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tabId: {
            type: 'string',
            description: 'Optional browser tab ID (defaults to active browser tab).'
          },
          format: {
            type: 'string',
            enum: ['png', 'jpeg'],
            description: 'Image format ("png" by default or "jpeg").'
          },
          quality: {
            type: 'number',
            description: 'Optional JPEG quality 1–100.'
          },
          fullPage: {
            type: 'boolean',
            description: 'Optional full-page capture hint when supported.'
          }
        }
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const tabId =
        typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
          ? args['tabId'].trim()
          : undefined;
      const rawFormat = args['format'];
      if (rawFormat !== undefined && rawFormat !== 'png' && rawFormat !== 'jpeg') {
        return {
          ok: false,
          output: 'BROWSER_INVALID_ARGS: "format" must be "png" or "jpeg".'
        };
      }
      const format: 'png' | 'jpeg' = rawFormat ?? 'png';

      const rawQuality = args['quality'];
      const quality =
        typeof rawQuality === 'number' && Number.isFinite(rawQuality)
          ? Math.max(1, Math.min(100, Math.round(rawQuality)))
          : undefined;
      const fullPage = typeof args['fullPage'] === 'boolean' ? args['fullPage'] : undefined;

      try {
        const res = await driver.screenshot({
          ...(tabId !== undefined ? { tabId } : {}),
          format,
          ...(quality !== undefined ? { quality } : {}),
          ...(fullPage !== undefined ? { fullPage } : {}),
          projectId: ctx.projectId,
          agentId: ctx.agentId
        });

        const advisory = formatGateAdvisory(res.gate);
        const ext = res.mimeType === 'image/jpeg' ? 'jpg' : 'png';
        const decodedBytes = Buffer.from(res.dataBase64, 'base64');

        if (res.dataBase64.length <= maxInlineChars) {
          return {
            ok: true,
            output: JSON.stringify({
              tabId: res.tabId,
              url: res.url,
              mimeType: res.mimeType,
              byteLength: decodedBytes.byteLength,
              ...(res.width !== undefined ? { width: res.width } : {}),
              ...(res.height !== undefined ? { height: res.height } : {}),
              ...(advisory ? { gateWarning: advisory } : {}),
              dataBase64: res.dataBase64
            })
          };
        }

        let artifactPath: string | undefined;
        try {
          await fs.mkdir(ctx.artifactDir, { recursive: true });
          const safeTab = res.tabId.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32) || 'tab';
          const candidate = path.join(
            ctx.artifactDir,
            `browser-screenshot-${safeTab}-${Date.now()}.${ext}`
          );
          await fs.writeFile(candidate, decodedBytes);
          artifactPath = candidate;
        } catch {
          artifactPath = undefined;
        }

        return {
          ok: true,
          ...(artifactPath !== undefined ? { archivedArtifactPath: artifactPath } : {}),
          output: JSON.stringify({
            tabId: res.tabId,
            url: res.url,
            mimeType: res.mimeType,
            byteLength: decodedBytes.byteLength,
            ...(res.width !== undefined ? { width: res.width } : {}),
            ...(res.height !== undefined ? { height: res.height } : {}),
            ...(artifactPath !== undefined ? { artifactPath } : {}),
            ...(advisory ? { gateWarning: advisory } : {}),
            dataBase64Preview: res.dataBase64.slice(0, 256),
            truncated: true
          })
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `BROWSER_SCREENSHOT_FAILED: ${message}`
        };
      }
    }
  };
}
