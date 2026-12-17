import type { LookupAddress } from 'node:dns';
import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import { extractTextFromHtml } from './html-extract.js';
import {
  createRequestDeadlineGuard,
  mapGuardAbortError,
  performPinnedHttpGet,
  readResponseTextBounded
} from './http-client.js';
import {
  DEFAULT_WEB_FETCH_MAX_CHARS,
  DEFAULT_WEB_REQUEST_TIMEOUT_MS,
  DEFAULT_WEB_USER_AGENT,
  MAX_WEB_FETCH_CHARS,
  MAX_WEB_FETCH_REDIRECTS,
  MAX_WEB_FETCH_RESPONSE_BYTES,
  type GeneralToolsOptions
} from './types.js';
import { resolveAndValidatePublicHost, validatePublicHttpUrl } from './url-ssrf.js';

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
