import {
  DEFAULT_BROWSER_INSPECT_MAX_CHARS,
  MAX_BROWSER_INSPECT_MAX_CHARS,
  type BrowserActAction,
  type BrowserGateStatus
} from './types.js';

export const VALID_BROWSER_ACT_ACTIONS: ReadonlySet<BrowserActAction> = new Set([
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

const PAGE_LOGIN_TITLE_PATTERN =
  /\b(?:sign\s*in|log\s*in|login|single\s+sign[- ]on|two[- ]factor|2fa|mfa|verify\s+your\s+identity)\b|登录|双重验证/i;
const PAGE_LOGIN_TEXT_PATTERN =
  /\b(?:enter\s+your\s+password|two[- ]factor\s+authentication|one[- ]time\s+(?:code|passcode)|verification\s+code|sign\s+in\s+to\s+continue|log\s+in\s+to\s+continue)\b|输入密码|短信验证码|双重验证|请登录后继续/i;
const PAGE_PAYMENT_TEXT_PATTERN =
  /\b(?:card\s+number|credit\s+card|debit\s+card|security\s+code|cvv|cvc|place\s+your\s+order|complete\s+(?:payment|purchase)|confirm\s+payment|billing\s+address)\b|立即支付|确认付款|银行卡号|安全码/i;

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

export function formatGateRefusalMessage(gate: BrowserGateStatus): string {
  const kind = gate.kind ?? 'captcha';
  const reason = gate.reason ?? `Active page requires manual ${kind} completion.`;
  return (
    `BROWSER_GATE_REFUSED (${kind}): ${reason} ` +
    'Automated bypass of CAPTCHA, login/2FA, or payment/checkout gates is strictly prohibited. ' +
    'Stop automated interaction and ask the user to complete this step directly in the visible Fugue browser pane.'
  );
}

export function formatGateAdvisory(gate: BrowserGateStatus | undefined): string | undefined {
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

export function clampInspectChars(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_BROWSER_INSPECT_MAX_CHARS;
  }
  return Math.max(500, Math.min(MAX_BROWSER_INSPECT_MAX_CHARS, Math.floor(raw)));
}
