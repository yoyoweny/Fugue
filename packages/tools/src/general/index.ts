import type { SandboxedTool } from '@fugue/protocol';
import type { GeneralToolsOptions } from './types.js';
import { createAskUserChoiceTool, createOpenUrlTool } from './ui-action-tools.js';
import { createWebFetchTool } from './web-fetch-tool.js';
import { createWebSearchTool } from './web-search-tool.js';

export { decodeHtmlEntities, extractTextFromHtml } from './html-extract.js';
export {
  parseBingRssOrHtml,
  parseDuckDuckGoHtml,
  unwrapDuckDuckGoUrl
} from './search-parsers.js';
export {
  DEFAULT_FALLBACK_SEARCH_ENDPOINT,
  DEFAULT_WEB_FETCH_MAX_CHARS,
  DEFAULT_WEB_REQUEST_TIMEOUT_MS,
  DEFAULT_WEB_SEARCH_ENDPOINT,
  DEFAULT_WEB_SEARCH_MAX_RESULTS,
  DEFAULT_WEB_USER_AGENT,
  MAX_WEB_FETCH_CHARS,
  MAX_WEB_FETCH_REDIRECTS,
  MAX_WEB_FETCH_RESPONSE_BYTES,
  MAX_WEB_SEARCH_RESULTS,
  type DnsLookupFn,
  type GeneralToolsFetchFn,
  type GeneralToolsOptions,
  type ResolvedPublicHostResult,
  type UrlValidationResult,
  type WebSearchResultItem
} from './types.js';
export { createAskUserChoiceTool, createOpenUrlTool } from './ui-action-tools.js';
export {
  isPrivateOrReservedIp,
  resolveAndValidatePublicHost,
  validateOpenableHttpUrl,
  validatePublicHttpUrl
} from './url-ssrf.js';
export { createWebFetchTool } from './web-fetch-tool.js';
export { createWebSearchTool } from './web-search-tool.js';

export function createGeneralPurposeTools(options?: GeneralToolsOptions): SandboxedTool[] {
  return [
    createWebSearchTool(options),
    createWebFetchTool(options),
    createOpenUrlTool(),
    createAskUserChoiceTool()
  ];
}
