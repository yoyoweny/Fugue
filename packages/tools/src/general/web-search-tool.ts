import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import {
  createRequestDeadlineGuard,
  mapGuardAbortError,
  readResponseTextBounded
} from './http-client.js';
import { parseBingRssOrHtml, parseDuckDuckGoHtml } from './search-parsers.js';
import {
  DEFAULT_FALLBACK_SEARCH_ENDPOINT,
  DEFAULT_WEB_REQUEST_TIMEOUT_MS,
  DEFAULT_WEB_SEARCH_ENDPOINT,
  DEFAULT_WEB_SEARCH_MAX_RESULTS,
  DEFAULT_WEB_USER_AGENT,
  MAX_WEB_FETCH_RESPONSE_BYTES,
  MAX_WEB_SEARCH_RESULTS,
  type GeneralToolsFetchFn,
  type GeneralToolsOptions,
  type WebSearchResultItem
} from './types.js';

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
