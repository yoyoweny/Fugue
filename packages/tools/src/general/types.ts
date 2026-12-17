import type { LookupAddress } from 'node:dns';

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

export type ResolvedPublicHostResult =
  | { ok: true; addresses: LookupAddress[] }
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
