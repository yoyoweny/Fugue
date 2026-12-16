import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';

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

const VALID_BROWSER_ACT_ACTIONS: ReadonlySet<BrowserActAction> = new Set([
  'click',
  'fill',
  'scroll',
  'back',
  'reload'
]);

const CAPTCHA_GATE_PATTERNS: readonly RegExp[] = [
  /\b(?:re)?captcha\b/i,
  /\bhcaptcha\b/i,
  /\bturnstile\b/i,
  /\bcf[-_]?challenge\b/i,
  /\barkose\b/i,
  /\baltcha\b/i,
  /verify\s+you\s+are\s+human/i,
  /i['’]?m\s+not\s+a\s+robot/i,
  /checking\s+your\s+browser/i,
  /just\s+a\s+moment\.\.\./i,
  /人机验证|安全验证|滑块验证|点选验证/
];

const LOGIN_GATE_PATTERNS: readonly RegExp[] = [
  /\b(?:sign[-_\s]?in|log[-_\s]?in|auth(?:enticate|orize)?|oauth|sso|2fa|mfa|totp|one[-_\s]?time[-_\s]?(?:code|passcode)|otp)\b/i,
  /\b(?:password|passwd|passcode|passkey)\b/i,
  /input\[type=['"]?password['"]?\]/i,
  /登录账号|输入密码|短信验证码|双重验证/
];

const PAYMENT_GATE_PATTERNS: readonly RegExp[] = [
  /\b(?:card[-_\s]?number|cardnumber|cc[-_\s]?(?:num|number|csc|cvv|cvc)|cvv|cvc|security[-_\s]?code)\b/i,
  /\b(?:credit[-_\s]?card|debit[-_\s]?card|billing[-_\s]?address)\b/i,
  /\b(?:pay[-_\s]?now|place[-_\s]?order|complete[-_\s]?(?:purchase|payment|order)|submit[-_\s]?payment|confirm[-_\s]?payment|checkout[-_\s]?submit)\b/i,
  /立即支付|确认付款|提交订单|银行卡号|安全码/
];

const URL_LOGIN_PATH_PATTERN =
  /\/(?:login|signin|sign-in|log-in|auth|oauth|sso|2fa|mfa|verify|challenge)(?:[/?#]|$)/i;
const URL_PAYMENT_PATH_PATTERN = /\/(?:checkout|pay|payment|billing\/pay|purchase)(?:[/?#]|$)/i;

/**
 * Validates that a browser navigation target uses `http:` or `https:` (permitting localhost
 * dev servers for in-app preview while blocking dangerous schemes such as `javascript:` or `file:`).
 */
export function validateBrowserUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: 'URL must be a non-empty string.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: `Invalid URL "${trimmed}". Provide a full http:// or https:// URL.` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: `Unsupported URL protocol "${parsed.protocol}". Only http:// and https:// URLs are allowed.`
    };
  }
  return { ok: true, url: parsed.toString() };
}

const PAGE_LOGIN_TITLE_PATTERN =
  /\b(?:sign\s*in|log\s*in|login|single\s+sign[- ]on|two[- ]factor|2fa|mfa|verify\s+your\s+identity)\b|登录|双重验证/i;
const PAGE_LOGIN_TEXT_PATTERN =
  /\b(?:enter\s+your\s+password|two[- ]factor\s+authentication|one[- ]time\s+(?:code|passcode)|verification\s+code|sign\s+in\s+to\s+continue|log\s+in\s+to\s+continue)\b|输入密码|短信验证码|双重验证|请登录后继续/i;
const PAGE_PAYMENT_TEXT_PATTERN =
  /\b(?:card\s+number|credit\s+card|debit\s+card|security\s+code|cvv|cvc|place\s+your\s+order|complete\s+(?:payment|purchase)|confirm\s+payment|billing\s+address)\b|立即支付|确认付款|银行卡号|安全码/i;

/**
 * Detects CAPTCHA / anti-bot challenges, login/2FA walls, or payment/checkout gates from
 * page URL, title, and visible DOM text when the driver did not already return a blocked gate.
 */
export function detectBrowserGateFromSignals(signals: {
  url?: string;
  title?: string;
  textSummary?: string;
}): BrowserGateStatus {
  const title = signals.title ?? '';
  const textSummary = signals.textSummary ?? '';
  const combined = `${title}\n${textSummary}`;

  if (CAPTCHA_GATE_PATTERNS.some((pattern) => pattern.test(combined))) {
    return {
      blocked: true,
      kind: 'captcha',
      reason: 'Detected CAPTCHA or anti-bot verification challenge on the active page.'
    };
  }

  const url = signals.url ?? '';
  if (URL_PAYMENT_PATH_PATTERN.test(url) || PAGE_PAYMENT_TEXT_PATTERN.test(combined)) {
    return {
      blocked: true,
      kind: 'payment',
      reason: 'Detected payment or checkout gate on the active page.'
    };
  }

  if (
    URL_LOGIN_PATH_PATTERN.test(url) ||
    PAGE_LOGIN_TITLE_PATTERN.test(title) ||
    PAGE_LOGIN_TEXT_PATTERN.test(textSummary)
  ) {
    return {
      blocked: true,
      kind: 'login',
      reason: 'Detected authentication, password, or 2FA login gate on the active page.'
    };
  }

  return { blocked: false };
}

/**
 * Static pre-flight guardrail refusing automated `click` or `fill` calls targeting CAPTCHA,
 * authentication/password/2FA, or payment/checkout controls.
 */
export function detectSensitiveActTarget(
  action: BrowserActAction,
  selector: string | undefined,
  text: string | undefined
): BrowserGateStatus {
  if (action !== 'click' && action !== 'fill') {
    return { blocked: false };
  }

  const targetText = `${selector ?? ''} ${action === 'click' ? (text ?? '') : ''}`;

  if (CAPTCHA_GATE_PATTERNS.some((pattern) => pattern.test(targetText))) {
    return {
      blocked: true,
      kind: 'captcha',
      reason: `Target selector "${selector ?? ''}" matches a CAPTCHA or anti-bot control.`
    };
  }

  if (PAYMENT_GATE_PATTERNS.some((pattern) => pattern.test(targetText))) {
    return {
      blocked: true,
      kind: 'payment',
      reason: `Target selector "${selector ?? ''}" matches a payment or checkout control.`
    };
  }

  if (LOGIN_GATE_PATTERNS.some((pattern) => pattern.test(targetText))) {
    return {
      blocked: true,
      kind: 'login',
      reason: `Target selector "${selector ?? ''}" matches a login, password, or 2FA control.`
    };
  }

  return { blocked: false };
}

function formatGateRefusalMessage(gate: BrowserGateStatus): string {
  const kind = gate.kind ?? 'captcha';
  const reason = gate.reason ?? `Active page requires manual ${kind} completion.`;
  return (
    `BROWSER_GATE_REFUSED (${kind}): ${reason} ` +
    'Automated bypass of CAPTCHA, login/2FA, or payment/checkout gates is strictly prohibited. ' +
    'Stop automated interaction and ask the user to complete this step directly in the visible Fugue browser pane.'
  );
}

function formatGateAdvisory(gate: BrowserGateStatus | undefined): string | undefined {
  if (!gate?.blocked) {
    return undefined;
  }
  const kind = gate.kind ?? 'captcha';
  const reason = gate.reason ?? `Page is gated by ${kind}.`;
  return (
    `HUMAN_ACTION_REQUIRED (${kind}): ${reason} ` +
    'Do NOT attempt to solve, click through, or bypass this gate. Ask the user to complete it directly in the visible Fugue browser pane.'
  );
}

function clampInspectChars(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_BROWSER_INSPECT_MAX_CHARS;
  }
  return Math.max(500, Math.min(MAX_BROWSER_INSPECT_MAX_CHARS, Math.floor(raw)));
}

export function createBrowserOpenTool(driver: BrowserBridgeDriver): SandboxedTool {
  return {
    definition: {
      name: 'browser_open',
      description:
        'Open or navigate the integrated visible Fugue browser preview tab to an http:// or https:// URL (including localhost dev servers).',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: {
            type: 'string',
            description: 'Target http:// or https:// URL to open in the visible browser pane.'
          },
          tabId: {
            type: 'string',
            description: 'Optional existing browser tab ID to reuse.'
          },
          title: {
            type: 'string',
            description: 'Optional human-readable label for the browser tab.'
          }
        },
        required: ['url']
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawUrl = typeof args['url'] === 'string' ? args['url'] : '';
      const validated = validateBrowserUrl(rawUrl);
      if (!validated.ok) {
        return {
          ok: false,
          output: `BROWSER_INVALID_URL: ${validated.reason}`
        };
      }

      const tabId = typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
        ? args['tabId'].trim()
        : undefined;
      const title = typeof args['title'] === 'string' && args['title'].trim().length > 0
        ? args['title'].trim()
        : undefined;

      try {
        const res = await driver.open({
          url: validated.url,
          ...(tabId !== undefined ? { tabId } : {}),
          ...(title !== undefined ? { title } : {}),
          projectId: ctx.projectId,
          agentId: ctx.agentId
        });

        const effectiveGate = res.gate?.blocked
          ? res.gate
          : detectBrowserGateFromSignals({ url: res.url, title: res.title });
        const advisory = formatGateAdvisory(effectiveGate);

        const lines = [
          `Opened browser tab "${res.tabId}": ${res.url}`,
          ...(res.title ? [`Title: ${res.title}`] : []),
          ...(advisory ? [`\n${advisory}`] : [])
        ];
        return {
          ok: true,
          output: lines.join('\n')
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `BROWSER_OPEN_FAILED: ${message}`
        };
      }
    }
  };
}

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
      const tabId = typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
        ? args['tabId'].trim()
        : undefined;
      const selector = typeof args['selector'] === 'string' && args['selector'].trim().length > 0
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
      const tabId = typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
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

export function createBrowserActTool(driver: BrowserBridgeDriver): SandboxedTool {
  return {
    definition: {
      name: 'browser_act',
      description:
        'Perform an interaction (click, fill, scroll, back, reload) in the visible Fugue browser tab. ' +
        'Strictly refuses CAPTCHA, anti-bot, authentication/password/2FA, and payment/checkout interactions — ask the user to act directly in the browser pane for those.',
      defaultPermission: 'auto_allow',
      readOnly: false,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tabId: {
            type: 'string',
            description: 'Optional browser tab ID (defaults to active browser tab).'
          },
          action: {
            type: 'string',
            enum: ['click', 'fill', 'scroll', 'back', 'reload'],
            description: 'Browser interaction to perform.'
          },
          selector: {
            type: 'string',
            description: 'CSS selector required for "click" and "fill" actions.'
          },
          text: {
            type: 'string',
            description: 'Input text required for "fill" action.'
          },
          deltaY: {
            type: 'number',
            description: 'Vertical scroll delta in pixels for "scroll" (positive = down, negative = up).'
          },
          deltaX: {
            type: 'number',
            description: 'Horizontal scroll delta in pixels for "scroll".'
          }
        },
        required: ['action']
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawAction = args['action'];
      if (
        typeof rawAction !== 'string' ||
        !VALID_BROWSER_ACT_ACTIONS.has(rawAction as BrowserActAction)
      ) {
        return {
          ok: false,
          output:
            'BROWSER_INVALID_ARGS: "action" must be one of click, fill, scroll, back, reload.'
        };
      }
      const action = rawAction as BrowserActAction;

      const tabId = typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
        ? args['tabId'].trim()
        : undefined;
      const selector = typeof args['selector'] === 'string' ? args['selector'].trim() : undefined;
      const text = typeof args['text'] === 'string' ? args['text'] : undefined;
      const deltaY =
        typeof args['deltaY'] === 'number' && Number.isFinite(args['deltaY'])
          ? args['deltaY']
          : undefined;
      const deltaX =
        typeof args['deltaX'] === 'number' && Number.isFinite(args['deltaX'])
          ? args['deltaX']
          : undefined;

      if ((action === 'click' || action === 'fill') && (!selector || selector.length === 0)) {
        return {
          ok: false,
          output: `BROWSER_INVALID_ARGS: action "${action}" requires a non-empty CSS "selector".`
        };
      }
      if (action === 'fill' && text === undefined) {
        return {
          ok: false,
          output: 'BROWSER_INVALID_ARGS: action "fill" requires a string "text" value.'
        };
      }

      // Layer-1 static pre-flight gate guardrail: never touch CAPTCHA, login/2FA, or payment controls.
      const staticGate = detectSensitiveActTarget(action, selector, text);
      if (staticGate.blocked) {
        return {
          ok: false,
          output: formatGateRefusalMessage(staticGate)
        };
      }

      try {
        const res = await driver.act({
          ...(tabId !== undefined ? { tabId } : {}),
          action,
          ...(selector !== undefined && selector.length > 0 ? { selector } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(deltaY !== undefined ? { deltaY } : {}),
          ...(deltaX !== undefined ? { deltaX } : {}),
          projectId: ctx.projectId,
          agentId: ctx.agentId
        });

        // Layer-2 live DOM gate refusal reported by the Electron WebContentsView driver.
        if (res.gate?.blocked) {
          return {
            ok: false,
            output: formatGateRefusalMessage(res.gate)
          };
        }

        if (!res.ok) {
          return {
            ok: false,
            output: `BROWSER_ACT_FAILED: ${res.detail ?? `Action "${action}" failed on tab "${res.tabId}".`}`
          };
        }

        const detailNote = res.detail ? ` — ${res.detail}` : '';
        return {
          ok: true,
          output: `Performed browser "${action}" on tab "${res.tabId}" (${res.url})${detailNote}.`
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `BROWSER_ACT_FAILED: ${message}`
        };
      }
    }
  };
}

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
