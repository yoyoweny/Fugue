import { decodeHtmlEntities, stripInlineTags } from './html-extract.js';
import type { WebSearchResultItem } from './types.js';
import { validateOpenableHttpUrl } from './url-ssrf.js';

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
