/**
 * Pure URL normalization, tab title extraction, and annotation filename helpers
 * for the embedded multi-tab browser pane.
 */

export function normalizeBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let candidate = trimmed;
  if (/^\d{2,5}(\/.*)?$/.test(candidate)) {
    candidate = `http://localhost:${candidate}`;
  } else if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/.*)?$/i.test(candidate)) {
    candidate = `http://${candidate}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractBrowserTabTitle(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '');
    return parsed.port ? `${host}:${parsed.port}` : host || url;
  } catch {
    return url;
  }
}

export function buildAnnotationFileName(url: string): string {
  let hostSlug = 'page';
  try {
    const parsed = new URL(url);
    const rawHost = parsed.hostname.replace(/^www\./i, '');
    const withPort = parsed.port ? `${rawHost}-${parsed.port}` : rawHost;
    const cleaned = withPort
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (cleaned) {
      hostSlug = cleaned.slice(0, 48);
    }
  } catch {
    // Keep default slug for non-URL strings.
  }
  return `browser-annotation-${hostSlug}.png`;
}
