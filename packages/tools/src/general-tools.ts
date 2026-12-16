import { promises as dns } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupAddress } from 'node:dns';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult,
  UiOpenUrlAction,
  UserChoiceOption
} from '@fugue/protocol';

export type GeneralToolsFetchFn = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export type DnsLookupFn = (hostname: string) => Promise<LookupAddress[]>;

export interface GeneralToolsOptions {
  /** Injectable fetch implementation for deterministic unit tests. */
  fetchImpl?: GeneralToolsFetchFn;
  /** Injectable DNS resolver for deterministic SSRF/rebinding unit tests (defaults to `dns.promises.lookup(host, { all: true })`). */
  dnsLookupImpl?: DnsLookupFn;
  /** Override DuckDuckGo HTML search endpoint. */
  searchEndpoint?: string;
  /** Override Bing RSS/HTML fallback search endpoint. */
  fallbackSearchEndpoint?: string;
  /** Per-request timeout in ms (defaults to 15_000). */
  timeoutMs?: number;
  /** Custom User-Agent header sent with web_search and web_fetch requests. */
  userAgent?: string;
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export type UrlValidationResult =
  | { ok: true; url: URL }
  | { ok: false; reason: string };

export const DEFAULT_WEB_SEARCH_ENDPOINT = 'https://html.duckduckgo.com/html/';
export const DEFAULT_FALLBACK_SEARCH_ENDPOINT = 'https://www.bing.com/search?format=rss';
export const DEFAULT_WEB_SEARCH_MAX_RESULTS = 5;
export const MAX_WEB_SEARCH_RESULTS = 10;
export const DEFAULT_WEB_FETCH_MAX_CHARS = 12_000;
export const MAX_WEB_FETCH_CHARS = 30_000;
export const DEFAULT_WEB_REQUEST_TIMEOUT_MS = 15_000;
export const MAX_WEB_FETCH_REDIRECTS = 5;
export const MAX_WEB_FETCH_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_WEB_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·'
};

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) {
    return input;
  }
  return input.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (full, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) {
      const codePoint = Number.parseInt(lower.slice(2), 16);
      if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      }
      return full;
    }
    if (lower.startsWith('#')) {
      const codePoint = Number.parseInt(lower.slice(1), 10);
      if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      }
      return full;
    }
    return NAMED_HTML_ENTITIES[lower] ?? full;
  });
}

function stripInlineTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractTextFromHtml(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? stripInlineTags(titleMatch[1]) : undefined;

  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Preserve readable paragraph / heading / list / table boundaries before stripping tags.
  cleaned = cleaned
    .replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(
      /<\/(?:p|div|section|article|main|header|footer|aside|nav|h[1-6]|li|tr|blockquote|pre|dt|dd|figcaption)>/gi,
      '\n'
    )
    .replace(/<\/(?:td|th)>/gi, '\t')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(cleaned).replace(/\r\n?/g, '\n');
  const lines = decoded
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim());

  const collapsed: string[] = [];
  let blankStreak = 0;
  for (const line of lines) {
    if (line.length === 0) {
      blankStreak += 1;
      if (blankStreak <= 1 && collapsed.length > 0) {
        collapsed.push('');
      }
    } else {
      blankStreak = 0;
      collapsed.push(line);
    }
  }

  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === '') {
    collapsed.pop();
  }

  return {
    ...(title && title.length > 0 ? { title } : {}),
    text: collapsed.join('\n')
  };
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isBlockedIpv4(octets: readonly [number, number, number, number]): string | null {
  const [a, b] = octets;
  if (a === 0) {
    return 'IPv4 0.0.0.0/8 (unspecified/local network)';
  }
  if (a === 127) {
    return 'IPv4 loopback (127.0.0.0/8)';
  }
  if (a === 10) {
    return 'IPv4 private network (10.0.0.0/8)';
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return 'IPv4 private network (172.16.0.0/12)';
  }
  if (a === 192 && b === 168) {
    return 'IPv4 private network (RFC1918 class C /16)';
  }
  if (a === 169 && b === 254) {
    return 'IPv4 link-local / metadata range (169.254.0.0/16)';
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return 'IPv4 carrier-grade NAT range (100.64.0.0/10)';
  }
  return null;
}

function parseIpv6Hextets(rawHost: string): number[] | null {
  const zoneIdx = rawHost.indexOf('%');
  const addr = (zoneIdx === -1 ? rawHost : rawHost.slice(0, zoneIdx)).toLowerCase();
  if (!addr.includes(':')) {
    return null;
  }

  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegment = (segment: string): number[] | null => {
    if (segment.length === 0) {
      return [];
    }
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        if (i !== tokens.length - 1) {
          return null;
        }
        const ipv4 = parseIpv4Octets(token);
        if (!ipv4) {
          return null;
        }
        out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) {
          return null;
        }
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  const left = parseSegment(doubleColonParts[0] ?? '');
  if (!left) {
    return null;
  }

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSegment(doubleColonParts[1] ?? '');
  if (!right) {
    return null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(hextets: readonly number[]): string | null {
  if (hextets.length !== 8) {
    return 'Invalid IPv6 address';
  }
  const h0 = hextets[0]!;
  const h1 = hextets[1]!;
  const h2 = hextets[2]!;
  const h3 = hextets[3]!;
  const h4 = hextets[4]!;
  const h5 = hextets[5]!;
  const h6 = hextets[6]!;
  const h7 = hextets[7]!;

  // :: (unspecified) and ::1 (loopback)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0) {
    if (h7 === 0) {
      return 'IPv6 unspecified address (::)';
    }
    if (h7 === 1) {
      return 'IPv6 loopback address (::1)';
    }
  }

  // fc00::/7 (Unique Local Addresses: fc00:: - fdff::)
  if ((h0 & 0xfe00) === 0xfc00) {
    return 'IPv6 unique local private range (fc00::/7)';
  }

  // fe80::/10 (Link-local)
  if ((h0 & 0xffc0) === 0xfe80) {
    return 'IPv6 link-local range (fe80::/10)';
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    const mapped: [number, number, number, number] = [
      (h6 >> 8) & 0xff,
      h6 & 0xff,
      (h7 >> 8) & 0xff,
      h7 & 0xff
    ];
    const v4Blocked = isBlockedIpv4(mapped);
    if (v4Blocked) {
      return `IPv4-mapped IPv6 (${v4Blocked})`;
    }
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    const mapped: [number, number, number, number] = [
      (h6 >> 8) & 0xff,
      h6 & 0xff,
      (h7 >> 8) & 0xff,
      h7 & 0xff
    ];
    const v4Blocked = isBlockedIpv4(mapped);
    if (v4Blocked) {
      return `NAT64 IPv6 (${v4Blocked})`;
    }
  }

  return null;
}

/**
 * Checks whether an IPv4 or IPv6 literal belongs to any private, loopback, link-local,
 * carrier-grade NAT, unspecified, or metadata-service address block (`SEC-02`).
 * Returns a human-readable block reason, or `null` if the IP is publicly routable.
 */
export function isPrivateOrReservedIp(rawIp: string): string | null {
  const unwrapped =
    rawIp.startsWith('[') && rawIp.endsWith(']') ? rawIp.slice(1, -1) : rawIp;
  const trimmed = unwrapped.trim();
  if (!trimmed) {
    return 'Empty IP address';
  }
  if (trimmed.includes(':')) {
    const hextets = parseIpv6Hextets(trimmed);
    if (!hextets) {
      return `Unparseable IPv6 address "${trimmed}"`;
    }
    return isBlockedIpv6(hextets);
  }
  const ipv4 = parseIpv4Octets(trimmed);
  if (!ipv4) {
    return `Unparseable IP address "${trimmed}"`;
  }
  return isBlockedIpv4(ipv4);
}

export type ResolvedPublicHostResult =
  | { ok: true; addresses: LookupAddress[] }
  | { ok: false; reason: string };

/**
 * Resolves a public URL's hostname via DNS (`all: true`) and enforces that EVERY
 * returned IPv4/IPv6 record passes `!isPrivateOrReservedIp(ip)` to block DNS Rebinding
 * (`127.0.0.1.nip.io`, split-horizon internal A/AAAA records, IPv4-mapped IPv6, etc.).
 */
export async function resolveAndValidatePublicHost(
  url: URL,
  dnsLookupImpl?: DnsLookupFn
): Promise<ResolvedPublicHostResult> {
  const rawHost = url.hostname.toLowerCase();
  const unwrapped =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = unwrapped.replace(/\.+$/, '');

  if (!normalizedHost) {
    return { ok: false, reason: 'URL is missing a valid hostname.' };
  }

  // Literal IPv6 or IPv4: validate directly without DNS lookup
  if (normalizedHost.includes(':')) {
    const v6Reason = isPrivateOrReservedIp(normalizedHost);
    if (v6Reason) {
      return { ok: false, reason: `Blocked ${v6Reason}.` };
    }
    return { ok: true, addresses: [{ address: normalizedHost, family: 6 }] };
  }
  const literalV4 = parseIpv4Octets(normalizedHost);
  if (literalV4) {
    const v4Reason = isBlockedIpv4(literalV4);
    if (v4Reason) {
      return { ok: false, reason: `Blocked ${v4Reason}.` };
    }
    return { ok: true, addresses: [{ address: normalizedHost, family: 4 }] };
  }

  const lookupFn: DnsLookupFn =
    dnsLookupImpl ?? ((host) => dns.lookup(host, { all: true }));

  let addresses: LookupAddress[];
  try {
    addresses = await lookupFn(normalizedHost);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `DNS resolution failed for "${normalizedHost}": ${detail}` };
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, reason: `DNS lookup returned no addresses for "${normalizedHost}".` };
  }

  for (const entry of addresses) {
    const blockedReason = isPrivateOrReservedIp(entry.address);
    if (blockedReason) {
      return {
        ok: false,
        reason: `DNS resolved "${normalizedHost}" to blocked address ${entry.address} (${blockedReason}).`
      };
    }
  }

  return { ok: true, addresses };
}

/**
 * Validates that a URL is a well-formed `http:` or `https:` URL with a non-empty host.
 * Allows `localhost` for user-facing UI actions such as `open_url` into the Preview panel.
 */
export function validateOpenableHttpUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: 'URL must not be empty.' };
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, reason: 'URL contains whitespace or control characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: `Malformed URL: "${trimmed}".` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: `Unsupported URL scheme "${parsed.protocol}" — only http:// and https:// are permitted.`
    };
  }

  if (!parsed.hostname) {
    return { ok: false, reason: 'URL is missing a hostname.' };
  }

  return { ok: true, url: parsed };
}

/**
 * Strict SSRF guard for `web_fetch`: allows ONLY public `http://` and `https://` targets and
 * rejects localhost, loopback, RFC1918 private networks, link-local / cloud metadata ranges,
 * unspecified addresses, and private IPv6 / IPv4-mapped IPv6 targets.
 */
export function validatePublicHttpUrl(rawUrl: string): UrlValidationResult {
  const base = validateOpenableHttpUrl(rawUrl);
  if (!base.ok) {
    return base;
  }

  const parsed = base.url;
  const rawHost = parsed.hostname.toLowerCase();
  const unwrapped =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = unwrapped.replace(/\.+$/, '');

  if (!normalizedHost) {
    return { ok: false, reason: 'URL is missing a valid hostname.' };
  }

  if (normalizedHost === 'localhost' || normalizedHost.endsWith('.localhost')) {
    return { ok: false, reason: `Blocked local hostname "${normalizedHost}".` };
  }

  if (normalizedHost.includes(':')) {
    const hextets = parseIpv6Hextets(normalizedHost);
    if (!hextets) {
      return { ok: false, reason: `Blocked unparseable IPv6 host "${normalizedHost}".` };
    }
    const v6Reason = isBlockedIpv6(hextets);
    if (v6Reason) {
      return { ok: false, reason: `Blocked ${v6Reason}.` };
    }
    return { ok: true, url: parsed };
  }

  const ipv4 = parseIpv4Octets(normalizedHost);
  if (ipv4) {
    const v4Reason = isBlockedIpv4(ipv4);
    if (v4Reason) {
      return { ok: false, reason: `Blocked ${v4Reason}.` };
    }
  }

  return { ok: true, url: parsed };
}

/**
 * Unwraps DuckDuckGo redirect URLs (e.g. `//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com`)
 * into clean `http(s)://` target URLs, returning `undefined` for non-HTTP or ad URLs.
 */
export function unwrapDuckDuckGoUrl(rawHref: string): string | undefined {
  const decodedHref = decodeHtmlEntities(rawHref).trim();
  if (!decodedHref) {
    return undefined;
  }

  const candidate = decodedHref.startsWith('//') ? `https:${decodedHref}` : decodedHref;
  let parsed: URL;
  try {
    parsed = new URL(candidate, 'https://html.duckduckgo.com');
  } catch {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    (host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) &&
    parsed.pathname.startsWith('/y.js')
  ) {
    return undefined;
  }

  if (
    (host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) &&
    (parsed.pathname.startsWith('/l/') || parsed.searchParams.has('uddg'))
  ) {
    const uddg = parsed.searchParams.get('uddg')?.trim();
    if (!uddg) {
      return undefined;
    }
    const validated = validateOpenableHttpUrl(uddg);
    return validated.ok ? validated.url.toString() : undefined;
  }

  const validated = validateOpenableHttpUrl(parsed.toString());
  return validated.ok ? validated.url.toString() : undefined;
}

export function parseDuckDuckGoHtml(html: string, maxResults: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const seenUrls = new Set<string>();
  const anchorRegex = /<a\b([^>]*\bclass=["'][^"']*\bresult__a\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;

  const matches: Array<{ attrs: string; innerHtml: string; start: number; end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    matches.push({
      attrs: match[1] ?? '',
      innerHtml: match[2] ?? '',
      start: match.index,
      end: match.index + match[0].length
    });
  }

  for (let i = 0; i < matches.length && results.length < maxResults; i += 1) {
    const current = matches[i]!;
    const nextStart = matches[i + 1]?.start ?? html.length;

    const hrefMatch = current.attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawHref = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '';
    const unwrappedUrl = unwrapDuckDuckGoUrl(rawHref);
    if (!unwrappedUrl || seenUrls.has(unwrappedUrl)) {
      continue;
    }

    const title = stripInlineTags(current.innerHtml);
    if (!title) {
      continue;
    }

    const blockSlice = html.slice(current.end, Math.min(nextStart, current.end + 4_000));
    const snippetMatch = blockSlice.match(
      /<(?:a|div|span|td)\b[^>]*\bclass=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span|td)>/i
    );
    const snippet = snippetMatch?.[1] ? stripInlineTags(snippetMatch[1]) : '';

    seenUrls.add(unwrappedUrl);
    results.push({ title, url: unwrappedUrl, snippet });
  }

  return results;
}

function unwrapXmlText(raw: string): string {
  const withoutCdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return stripInlineTags(withoutCdata);
}

export function parseBingRssOrHtml(body: string, maxResults: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const seenUrls = new Set<string>();

  // 1. Bing RSS (<item><title>...</title><link>...</link><description>...</description></item>)
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let itemMatch: RegExpExecArray | null;
  while ((itemMatch = itemRegex.exec(body)) !== null && results.length < maxResults) {
    const block = itemMatch[1] ?? '';
    const titleRaw = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const linkRaw = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] ?? '';
    const descRaw = block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1] ?? '';

    const title = unwrapXmlText(titleRaw);
    const linkCandidate = unwrapXmlText(linkRaw);
    const validated = validateOpenableHttpUrl(linkCandidate);
    if (!title || !validated.ok) {
      continue;
    }
    const url = validated.url.toString();
    if (seenUrls.has(url)) {
      continue;
    }
    seenUrls.add(url);
    results.push({
      title,
      url,
      snippet: unwrapXmlText(descRaw)
    });
  }

  if (results.length > 0) {
    return results;
  }

  // 2. Bing HTML fallback (<li class="b_algo"> ... <h2><a href="...">Title</a></h2> ... <p>Snippet</p>)
  const algoRegex = /<li\b[^>]*\bclass=["'][^"']*\bb_algo\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let algoMatch: RegExpExecArray | null;
  while ((algoMatch = algoRegex.exec(body)) !== null && results.length < maxResults) {
    const block = algoMatch[1] ?? '';
    const headingMatch = block.match(
      /<h2\b[^>]*>[\s\S]*?<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/i
    );
    if (!headingMatch) {
      continue;
    }
    const rawHref = decodeHtmlEntities(headingMatch[1] ?? headingMatch[2] ?? '').trim();
    const validated = validateOpenableHttpUrl(rawHref);
    const title = stripInlineTags(headingMatch[3] ?? '');
    if (!title || !validated.ok) {
      continue;
    }
    const url = validated.url.toString();
    if (seenUrls.has(url)) {
      continue;
    }
    const snippetMatch = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snippetMatch?.[1] ? stripInlineTags(snippetMatch[1]) : '';
    seenUrls.add(url);
    results.push({ title, url, snippet });
  }

  return results;
}

interface RequestDeadlineGuard {
  readonly signal: AbortSignal;
  readonly didTimeout: () => boolean;
  readonly timeoutMs: number;
  dispose: () => void;
}

function createRequestDeadlineGuard(
  timeoutMs: number,
  parentSignal?: AbortSignal
): RequestDeadlineGuard {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = (): void => {
    controller.abort();
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  (timer as { unref?: () => void }).unref?.();

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    timeoutMs,
    dispose: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    }
  };
}

function mapGuardAbortError(guard: RequestDeadlineGuard, fallbackErr?: unknown): Error {
  if (guard.didTimeout()) {
    return new Error(`Request timed out after ${guard.timeoutMs}ms.`);
  }
  if (guard.signal.aborted) {
    return new Error('Request aborted.');
  }
  return fallbackErr instanceof Error ? fallbackErr : new Error(String(fallbackErr));
}

/**
 * Performs an HTTP/HTTPS GET pinned directly to a pre-validated DNS IP address (`SEC-02`)
 * via Node `http.request` / `https.request` custom `lookup` callback, preserving the real
 * `Host` header and TLS SNI (`servername`) while completely eliminating DNS Rebinding TOCTOU.
 */
function performPinnedHttpGet(
  url: URL,
  pinnedAddress: LookupAddress,
  headers: Record<string, string>,
  guard: RequestDeadlineGuard
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (guard.signal.aborted) {
      reject(mapGuardAbortError(guard));
      return;
    }

    const isHttps = url.protocol === 'https:';
    const rawHost = url.hostname.replace(/^\[|\]$/g, '');
    const customLookup = (
      _hostname: string,
      options: unknown,
      callback: (...args: unknown[]) => void
    ): void => {
      const wantAll =
        typeof options === 'object' &&
        options !== null &&
        'all' in options &&
        Boolean((options as { all?: unknown }).all);
      if (wantAll) {
        callback(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
      } else {
        callback(null, pinnedAddress.address, pinnedAddress.family);
      }
    };

    const reqOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: rawHost,
      port: url.port ? Number.parseInt(url.port, 10) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers,
      lookup: customLookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps ? { servername: rawHost } : {})
    };

    let settled = false;
    const req = (isHttps ? https : http).request(reqOptions, (res) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;

      const webHeaders = new Headers();
      for (const [key, val] of Object.entries(res.headers)) {
        if (val === undefined) {
          continue;
        }
        if (Array.isArray(val)) {
          for (const item of val) {
            webHeaders.append(key, item);
          }
        } else {
          webHeaders.set(key, val);
        }
      }

      const status = res.statusCode ?? 200;
      const bodyStream =
        status === 204 || status === 304
          ? null
          : new ReadableStream<Uint8Array>({
              start(controller) {
                const onStreamAbort = (): void => {
                  const err = mapGuardAbortError(guard);
                  res.destroy(err);
                  try {
                    controller.error(err);
                  } catch {
                    // Stream may already be closed or errored.
                  }
                };
                if (guard.signal.aborted) {
                  onStreamAbort();
                  return;
                }
                guard.signal.addEventListener('abort', onStreamAbort, { once: true });

                res.on('data', (chunk: Buffer | string) => {
                  const bytes =
                    typeof chunk === 'string'
                      ? Buffer.from(chunk, 'utf8')
                      : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
                  try {
                    controller.enqueue(bytes);
                  } catch {
                    res.destroy();
                  }
                });
                res.on('end', () => {
                  guard.signal.removeEventListener('abort', onStreamAbort);
                  try {
                    controller.close();
                  } catch {
                    // Ignore double close.
                  }
                });
                res.on('error', (err) => {
                  guard.signal.removeEventListener('abort', onStreamAbort);
                  try {
                    controller.error(err);
                  } catch {
                    // Ignore already-errored stream.
                  }
                });
              },
              cancel() {
                res.destroy();
                req.destroy();
              }
            });

      resolve(
        new Response(bodyStream, {
          status,
          statusText: res.statusMessage ?? '',
          headers: webHeaders
        })
      );
    });

    const onRequestAbort = (): void => {
      const err = mapGuardAbortError(guard);
      req.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
    guard.signal.addEventListener('abort', onRequestAbort, { once: true });

    req.on('error', (err) => {
      guard.signal.removeEventListener('abort', onRequestAbort);
      if (!settled) {
        settled = true;
        reject(mapGuardAbortError(guard, err));
      }
    });

    req.end();
  });
}

async function readChunkGuarded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  guard: RequestDeadlineGuard
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>> {
  if (guard.signal.aborted) {
    await reader.cancel().catch(() => undefined);
    throw mapGuardAbortError(guard);
  }

  const readPromise = reader.read();
  return new Promise((resolve, reject) => {
    let settled = false;

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      void readPromise.catch(() => undefined);
      void reader.cancel().catch(() => undefined);
      reject(mapGuardAbortError(guard));
    };

    guard.signal.addEventListener('abort', onAbort, { once: true });

    readPromise.then(
      (result) => {
        if (settled) {
          return;
        }
        settled = true;
        guard.signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        guard.signal.removeEventListener('abort', onAbort);
        reject(mapGuardAbortError(guard, err));
      }
    );
  });
}

async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
  guard?: RequestDeadlineGuard
): Promise<{ text: string; bytesTruncated: boolean }> {
  const body = response.body;
  if (!body) {
    if (guard?.signal.aborted) {
      throw mapGuardAbortError(guard);
    }
    const raw = await response.text();
    const byteLen = Buffer.byteLength(raw, 'utf8');
    if (byteLen <= maxBytes) {
      return { text: raw, bytesTruncated: false };
    }
    return {
      text: Buffer.from(raw, 'utf8').subarray(0, maxBytes).toString('utf8'),
      bytesTruncated: true
    };
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let bytesTruncated = false;

  try {
    while (true) {
      const { value, done } = guard
        ? await readChunkGuarded(reader, guard)
        : await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (totalBytes + value.byteLength > maxBytes) {
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        bytesTruncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: new TextDecoder('utf-8', { fatal: false }).decode(combined),
    bytesTruncated
  };
}

function buildSearchRequestUrl(endpoint: string, query: string): string {
  const parsed = new URL(endpoint);
  parsed.searchParams.set('q', query);
  return parsed.toString();
}

export function createWebSearchTool(options?: GeneralToolsOptions): SandboxedTool {
  const fetchImpl: GeneralToolsFetchFn = options?.fetchImpl ?? globalThis.fetch;
  const searchEndpoint = options?.searchEndpoint ?? DEFAULT_WEB_SEARCH_ENDPOINT;
  const fallbackEndpoint = options?.fallbackSearchEndpoint ?? DEFAULT_FALLBACK_SEARCH_ENDPOINT;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WEB_REQUEST_TIMEOUT_MS;
  const userAgent = options?.userAgent ?? DEFAULT_WEB_USER_AGENT;

  return {
    definition: {
      name: 'web_search',
      description:
        'Search the public web for up-to-date information and return structured result titles, URLs, and snippets.',
      readOnly: true,
      defaultPermission: 'auto_allow',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search query keywords.'
          },
          maxResults: {
            type: 'integer',
            description: `Maximum number of results to return (1-${MAX_WEB_SEARCH_RESULTS}, default ${DEFAULT_WEB_SEARCH_MAX_RESULTS}).`
          }
        },
        required: ['query'],
        additionalProperties: false
      }
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawQuery = typeof args['query'] === 'string' ? args['query'].trim() : '';
      if (!rawQuery) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: "query" must be a non-empty string.'
        };
      }

      const requestedMax =
        typeof args['maxResults'] === 'number' && Number.isFinite(args['maxResults'])
          ? Math.floor(args['maxResults'])
          : DEFAULT_WEB_SEARCH_MAX_RESULTS;
      const maxResults = Math.min(MAX_WEB_SEARCH_RESULTS, Math.max(1, requestedMax));

      let primaryError: string | undefined;
      let results: WebSearchResultItem[] = [];
      let source: 'duckduckgo' | 'bing_fallback' = 'duckduckgo';

      try {
        const ddgUrl = buildSearchRequestUrl(searchEndpoint, rawQuery);
        const primaryGuard = createRequestDeadlineGuard(timeoutMs, ctx.signal);
        try {
          const res = await fetchImpl(ddgUrl, {
            method: 'GET',
            headers: {
              'User-Agent': userAgent,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9'
            },
            signal: primaryGuard.signal
          });
          if (res.ok) {
            const { text } = await readResponseTextBounded(
              res,
              MAX_WEB_FETCH_RESPONSE_BYTES,
              primaryGuard
            );
            results = parseDuckDuckGoHtml(text, maxResults);
          } else {
            primaryError = `DuckDuckGo HTTP ${res.status}`;
          }
        } catch (err) {
          throw mapGuardAbortError(primaryGuard, err);
        } finally {
          primaryGuard.dispose();
        }
      } catch (err) {
        primaryError = err instanceof Error ? err.message : String(err);
      }

      if (results.length === 0) {
        try {
          const bingUrl = buildSearchRequestUrl(fallbackEndpoint, rawQuery);
          const fallbackGuard = createRequestDeadlineGuard(timeoutMs, ctx.signal);
          try {
            const fallbackRes = await fetchImpl(bingUrl, {
              method: 'GET',
              headers: {
                'User-Agent': userAgent,
                Accept: 'application/rss+xml,application/xml,text/xml,text/html;q=0.8,*/*;q=0.5',
                'Accept-Language': 'en-US,en;q=0.9'
              },
              signal: fallbackGuard.signal
            });
            if (fallbackRes.ok) {
              const { text } = await readResponseTextBounded(
                fallbackRes,
                MAX_WEB_FETCH_RESPONSE_BYTES,
                fallbackGuard
              );
              const fallbackResults = parseBingRssOrHtml(text, maxResults);
              if (fallbackResults.length > 0) {
                results = fallbackResults;
                source = 'bing_fallback';
              }
            } else if (primaryError) {
              return {
                ok: false,
                output: `WEB_SEARCH_FAILED: Primary search failed (${primaryError}) and fallback returned HTTP ${fallbackRes.status}.`
              };
            }
          } catch (err) {
            throw mapGuardAbortError(fallbackGuard, err);
          } finally {
            fallbackGuard.dispose();
          }
        } catch (err) {
          if (primaryError) {
            const fallbackDetail = err instanceof Error ? err.message : String(err);
            return {
              ok: false,
              output: `WEB_SEARCH_FAILED: Primary search failed (${primaryError}); fallback failed (${fallbackDetail}).`
            };
          }
        }
      }

      return {
        ok: true,
        output: JSON.stringify(
          {
            query: rawQuery,
            source,
            results
          },
          null,
          2
        )
      };
    }
  };
}

export function createWebFetchTool(options?: GeneralToolsOptions): SandboxedTool {
  const customFetchImpl = options?.fetchImpl;
  const dnsLookupImpl = options?.dnsLookupImpl;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_WEB_REQUEST_TIMEOUT_MS;
  const userAgent = options?.userAgent ?? DEFAULT_WEB_USER_AGENT;

  return {
    definition: {
      name: 'web_fetch',
      description:
        'Fetch a public HTTP/HTTPS web page or text document, strip scripts/styles/HTML markup, and return clean readable text.',
      readOnly: true,
      defaultPermission: 'auto_allow',
      inputSchema: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'Public http:// or https:// URL to fetch.'
          },
          maxChars: {
            type: 'integer',
            description: `Maximum characters of extracted text to return (default ${DEFAULT_WEB_FETCH_MAX_CHARS}, max ${MAX_WEB_FETCH_CHARS}).`
          }
        },
        required: ['url'],
        additionalProperties: false
      }
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawUrl = typeof args['url'] === 'string' ? args['url'].trim() : '';
      if (!rawUrl) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: "url" must be a non-empty string.'
        };
      }

      const initialValidation = validatePublicHttpUrl(rawUrl);
      if (!initialValidation.ok) {
        return {
          ok: false,
          output: `SSRF_BLOCKED: ${initialValidation.reason}`
        };
      }

      const requestedMaxChars =
        typeof args['maxChars'] === 'number' && Number.isFinite(args['maxChars'])
          ? Math.floor(args['maxChars'])
          : DEFAULT_WEB_FETCH_MAX_CHARS;
      const maxChars = Math.min(MAX_WEB_FETCH_CHARS, Math.max(200, requestedMaxChars));

      let currentUrl = initialValidation.url;
      let response: Response | undefined;
      const headers: Record<string, string> = {
        'User-Agent': userAgent,
        Accept:
          'text/html,application/xhtml+xml,text/markdown,text/plain,application/json;q=0.9,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9'
      };

      // Single total deadline guard stays active across DNS, redirects, headers, AND body streaming (`P1-15`).
      const guard = createRequestDeadlineGuard(timeoutMs, ctx.signal);
      let rawBody = '';
      let bytesTruncated = false;
      let contentType = '';

      try {
        for (let hop = 0; hop <= MAX_WEB_FETCH_REDIRECTS; hop += 1) {
          let pinnedAddress: LookupAddress | undefined;
          // Always run DNS + private-IP check in production mode (no custom fetchImpl) OR whenever dnsLookupImpl is provided (`SEC-02`).
          if (!customFetchImpl || dnsLookupImpl !== undefined) {
            const resolved = await resolveAndValidatePublicHost(currentUrl, dnsLookupImpl);
            if (!resolved.ok) {
              return {
                ok: false,
                output: `SSRF_BLOCKED: ${resolved.reason}`
              };
            }
            pinnedAddress = resolved.addresses[0];
          }

          let res: Response;
          try {
            if (customFetchImpl) {
              res = await customFetchImpl(currentUrl.toString(), {
                method: 'GET',
                redirect: 'manual',
                headers,
                signal: guard.signal
              });
            } else if (pinnedAddress) {
              res = await performPinnedHttpGet(currentUrl, pinnedAddress, headers, guard);
            } else {
              return {
                ok: false,
                output: 'SSRF_BLOCKED: Unable to resolve a validated public IP address.'
              };
            }
          } catch (err) {
            throw mapGuardAbortError(guard, err);
          }

          if (res.status >= 300 && res.status < 400) {
            const location = res.headers.get('location')?.trim();
            if (!location) {
              response = res;
              break;
            }
            // Drain/cancel redirect body so underlying sockets are released cleanly.
            await res.body?.cancel().catch(() => undefined);
            if (hop === MAX_WEB_FETCH_REDIRECTS) {
              return {
                ok: false,
                output: `WEB_FETCH_FAILED: Exceeded maximum redirect hops (${MAX_WEB_FETCH_REDIRECTS}).`
              };
            }
            let nextUrlStr: string;
            try {
              nextUrlStr = new URL(location, currentUrl).toString();
            } catch {
              return {
                ok: false,
                output: `WEB_FETCH_FAILED: Invalid redirect location "${location}".`
              };
            }
            const redirectValidation = validatePublicHttpUrl(nextUrlStr);
            if (!redirectValidation.ok) {
              return {
                ok: false,
                output: `SSRF_BLOCKED: Redirect target rejected — ${redirectValidation.reason}`
              };
            }
            currentUrl = redirectValidation.url;
            continue;
          }

          response = res;
          break;
        }

        if (!response) {
          return {
            ok: false,
            output: 'WEB_FETCH_FAILED: No HTTP response received.'
          };
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return {
            ok: false,
            output: `WEB_FETCH_HTTP_ERROR: HTTP ${response.status} ${response.statusText || ''} fetching ${currentUrl.toString()}`.trim()
          };
        }

        contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        if (
          contentType.startsWith('image/') ||
          contentType.startsWith('video/') ||
          contentType.startsWith('audio/') ||
          contentType.includes('application/pdf') ||
          contentType.includes('application/octet-stream') ||
          contentType.includes('application/zip')
        ) {
          await response.body?.cancel().catch(() => undefined);
          return {
            ok: false,
            output: `UNSUPPORTED_CONTENT_TYPE: Cannot extract text from binary content-type "${contentType}".`
          };
        }

        const readResult = await readResponseTextBounded(
          response,
          MAX_WEB_FETCH_RESPONSE_BYTES,
          guard
        );
        rawBody = readResult.text;
        bytesTruncated = readResult.bytesTruncated;
      } catch (err) {
        const mapped = mapGuardAbortError(guard, err);
        return {
          ok: false,
          output: `WEB_FETCH_FAILED: ${mapped.message}`
        };
      } finally {
        guard.dispose();
      }

      const looksLikeHtml =
        contentType.includes('text/html') ||
        contentType.includes('application/xhtml+xml') ||
        /^\s*(?:<!doctype\s+html|<html\b)/i.test(rawBody);

      let title: string | undefined;
      let extractedText: string;

      if (looksLikeHtml) {
        const extracted = extractTextFromHtml(rawBody);
        title = extracted.title;
        extractedText = extracted.text;
      } else {
        extractedText = rawBody.replace(/\r\n?/g, '\n').trim();
      }

      const originalLength = extractedText.length;
      const truncated = originalLength > maxChars || bytesTruncated;
      const bodyText =
        originalLength > maxChars
          ? `${extractedText.slice(0, maxChars).trimEnd()}\n\n[Truncated at ${maxChars} chars of ${originalLength} total chars]`
          : bytesTruncated
            ? `${extractedText}\n\n[Response truncated at ${MAX_WEB_FETCH_RESPONSE_BYTES} byte cap]`
            : extractedText;

      const headerLines = [`URL: ${currentUrl.toString()}`];
      if (title) {
        headerLines.push(`Title: ${title}`);
      }
      if (truncated) {
        headerLines.push('Truncated: true');
      }

      return {
        ok: true,
        output: `${headerLines.join('\n')}\n\n${bodyText}`
      };
    }
  };
}

export function createOpenUrlTool(): SandboxedTool {
  return {
    definition: {
      name: 'open_url',
      description:
        'Open a validated http:// or https:// URL in the user’s external browser or in-app Preview panel.',
      readOnly: false,
      defaultPermission: 'auto_allow',
      inputSchema: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'Target http:// or https:// URL to open.'
          },
          target: {
            type: 'string',
            enum: ['external_browser', 'preview_panel'],
            description:
              'Where to open the URL: "external_browser" (default) opens the OS default browser; "preview_panel" opens the in-app Preview tab.'
          },
          title: {
            type: 'string',
            description: 'Optional human-readable label for the destination.'
          }
        },
        required: ['url'],
        additionalProperties: false
      }
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawUrl = typeof args['url'] === 'string' ? args['url'].trim() : '';
      const validated = validateOpenableHttpUrl(rawUrl);
      if (!validated.ok) {
        return {
          ok: false,
          output: `INVALID_URL: ${validated.reason}`
        };
      }

      const rawTarget = args['target'];
      let target: UiOpenUrlAction['target'] = 'external_browser';
      if (rawTarget !== undefined) {
        if (rawTarget === 'external_browser' || rawTarget === 'preview_panel') {
          target = rawTarget;
        } else {
          return {
            ok: false,
            output:
              'INVALID_ARGUMENT: "target" must be either "external_browser" or "preview_panel".'
          };
        }
      }

      const cleanTitle =
        typeof args['title'] === 'string' && args['title'].trim().length > 0
          ? args['title'].trim()
          : undefined;

      const action: UiOpenUrlAction = {
        url: validated.url.toString(),
        target,
        ...(cleanTitle !== undefined ? { title: cleanTitle } : {})
      };

      try {
        await ctx.emitUiAction?.(action);
      } catch (err) {
        return {
          ok: false,
          output: `OPEN_URL_FAILED: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      const destination =
        target === 'preview_panel' ? 'in-app Preview panel' : 'external browser';
      return {
        ok: true,
        output: `Opened ${action.url}${cleanTitle ? ` ("${cleanTitle}")` : ''} in ${destination}.`
      };
    }
  };
}

export function createAskUserChoiceTool(): SandboxedTool {
  return {
    definition: {
      name: 'ask_user_choice',
      description:
        'Ask the user an interactive single-select or multi-select clarification question with clickable options and optional custom text input.',
      readOnly: true,
      defaultPermission: 'auto_allow',
      inputSchema: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: 'Clear, concise question presented to the user.'
          },
          options: {
            type: 'array',
            description: 'Ordered list of selectable choices (at least 1).',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Stable option identifier.' },
                label: { type: 'string', description: 'Short clickable label.' },
                description: {
                  type: 'string',
                  description: 'Optional one-line explanation for this option.'
                }
              },
              required: ['id', 'label'],
              additionalProperties: false
            }
          },
          allowMultiple: {
            type: 'boolean',
            description: 'When true, allows selecting multiple options (default false).'
          },
          allowCustomInput: {
            type: 'boolean',
            description: 'When true, allows the user to enter custom free-form text (default true).'
          }
        },
        required: ['question', 'options'],
        additionalProperties: false
      }
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const question = typeof args['question'] === 'string' ? args['question'].trim() : '';
      if (!question) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: "question" must be a non-empty string.'
        };
      }

      if (!Array.isArray(args['options']) || args['options'].length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: "options" must be a non-empty array of { id, label } objects.'
        };
      }

      const normalizedOptions: UserChoiceOption[] = [];
      const seenOptionIds = new Set<string>();
      for (const rawItem of args['options']) {
        if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
          return {
            ok: false,
            output: 'INVALID_ARGUMENT: Each option must be an object with non-empty "id" and "label".'
          };
        }
        const record = rawItem as Record<string, unknown>;
        const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
        const label = typeof record['label'] === 'string' ? record['label'].trim() : '';
        const description =
          typeof record['description'] === 'string' && record['description'].trim().length > 0
            ? record['description'].trim()
            : undefined;
        if (!id || !label) {
          return {
            ok: false,
            output: 'INVALID_ARGUMENT: Each option must provide non-empty "id" and "label".'
          };
        }
        if (seenOptionIds.has(id)) {
          continue;
        }
        seenOptionIds.add(id);
        normalizedOptions.push({
          id,
          label,
          ...(description !== undefined ? { description } : {})
        });
      }

      if (normalizedOptions.length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: At least one valid option is required.'
        };
      }

      if (!ctx.askUserChoice) {
        return {
          ok: false,
          output:
            'INTERACTIVE_CHOICE_UNAVAILABLE: Interactive user choices are not supported in this execution context.'
        };
      }

      const allowMultiple = args['allowMultiple'] === true;
      const allowCustomInput = args['allowCustomInput'] !== false;

      try {
        const answer = await ctx.askUserChoice({
          question,
          options: normalizedOptions,
          allowMultiple,
          allowCustomInput
        });

        const labelById = new Map(normalizedOptions.map((opt) => [opt.id, opt.label]));
        const selectedOptionIds = Array.isArray(answer.selectedOptionIds)
          ? answer.selectedOptionIds.filter((id): id is string => typeof id === 'string')
          : [];
        const selectedLabels = selectedOptionIds.map((id) => labelById.get(id) ?? id);
        const customText =
          typeof answer.customText === 'string' && answer.customText.trim().length > 0
            ? answer.customText.trim()
            : undefined;
        const cancelled = Boolean(answer.cancelled);

        return {
          ok: true,
          output: JSON.stringify({
            selectedOptionIds,
            selectedLabels,
            ...(customText !== undefined ? { customText } : {}),
            cancelled
          })
        };
      } catch (err) {
        return {
          ok: false,
          output: `ASK_USER_CHOICE_FAILED: ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  };
}

export function createGeneralPurposeTools(options?: GeneralToolsOptions): SandboxedTool[] {
  return [
    createWebSearchTool(options),
    createWebFetchTool(options),
    createOpenUrlTool(),
    createAskUserChoiceTool()
  ];
}
