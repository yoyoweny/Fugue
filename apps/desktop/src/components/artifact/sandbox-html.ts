import type { ArtifactPreviewLanguage } from '../../state/demo-data';
import { buildOfflineMermaidPreviewHtml } from './mermaid-preview-html';

export function isDarkThemeActive(): boolean {
  if (typeof document === 'undefined') {
    return true;
  }
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'dark') {
    return true;
  }
  if (explicit === 'light') {
    return false;
  }
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

export function escapeArtifactHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildArtifactSrcDoc(
  lang: ArtifactPreviewLanguage,
  code: string,
  dark: boolean
): string {
  const bg = dark ? '#141414' : '#ffffff';
  const ink = dark ? '#ededed' : '#141414';

  if (lang === 'mermaid') {
    return buildOfflineMermaidPreviewHtml(code, dark);
  }

  if (lang === 'svg') {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background: ${bg};
    color: ${ink};
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .wrap {
    padding: 20px;
    max-width: 100%;
    max-height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  svg {
    max-width: 100%;
    max-height: 88vh;
    height: auto;
  }
</style>
</head>
<body><div class="wrap">${code}</div></body>
</html>`;
  }

  // HTML preview: render full documents directly, or wrap clean HTML fragments in a themed shell.
  const trimmed = code.trim();
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return code;
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { color-scheme: ${dark ? 'dark' : 'light'}; }
  body {
    margin: 0;
    padding: 20px;
    background: ${bg};
    color: ${ink};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
    line-height: 1.55;
  }
</style>
</head>
<body>${trimmed || `<p>${escapeArtifactHtml('(Empty HTML artifact)')}</p>`}</body>
</html>`;
}
