import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowClockwise,
  ArrowUp,
  Check,
  Code,
  Copy,
  Eye
} from '@phosphor-icons/react';
import type { EffectiveLocale } from '../i18n';
import type { ArtifactPreviewLanguage } from '../state/demo-data';
import {
  SYNTAX_TOKEN_CLASS,
  detectSyntaxLanguage,
  tokenizeCodeLines
} from '../utils/syntax-highlight';

export interface ArtifactPreviewPaneProps {
  locale: EffectiveLocale;
  title: string;
  lang: ArtifactPreviewLanguage;
  code: string;
  onRequestTweak?: (instruction: string) => void;
}

function isDarkThemeActive(): boolean {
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildOfflineMermaidPreviewHtml(mermaidSource: string, dark: boolean): string {
  const bg = dark ? '#141414' : '#ffffff';
  const surface = dark ? '#1f1f1f' : '#f5f5f4';
  const border = dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.14)';
  const ink = dark ? '#ededed' : '#141414';
  const muted = dark ? '#9a9a9a' : '#666666';
  const accent = dark ? '#8ea2ff' : '#3b49c8';
  const sourceJson = JSON.stringify(mermaidSource);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background: ${bg};
    color: ${ink};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
  }
  #stage {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px;
    overflow: auto;
  }
  svg {
    max-width: 100%;
    height: auto;
    display: block;
  }
  pre.fallback {
    margin: 0;
    padding: 16px;
    border-radius: 10px;
    background: ${surface};
    color: ${ink};
    font: 12.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap;
    word-break: break-word;
    max-width: 100%;
  }
</style>
</head>
<body>
<div id="stage"></div>
<script>
(function () {
  const raw = ${sourceJson};
  const stage = document.getElementById('stage');
  const lines = raw.split(/\\r?\\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'));
  const first = (lines[0] || '').toLowerCase();
  const colors = { bg: ${JSON.stringify(bg)}, surface: ${JSON.stringify(surface)}, border: ${JSON.stringify(border)}, ink: ${JSON.stringify(ink)}, muted: ${JSON.stringify(muted)}, accent: ${JSON.stringify(accent)} };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function cleanLabel(token) {
    const t = token.trim();
    const m = t.match(/^([A-Za-z0-9_.-]+)\\s*(?:\\[\\[([\\s\\S]*?)\\]\\]|\\[([\\s\\S]*?)\\]|\\(\\(([\\s\\S]*?)\\)\\)|\\(([\\s\\S]*?)\\)|\\{([\\s\\S]*?)\\})$/);
    if (m) {
      const id = m[1];
      const lbl = (m[2] || m[3] || m[4] || m[5] || m[6] || id).replace(/^["']|["']$/g, '').trim();
      const shape = m[6] ? 'diamond' : (m[4] || m[5]) ? 'round' : 'rect';
      return { id, label: lbl || id, shape };
    }
    return { id: t, label: t, shape: 'rect' };
  }

  function renderFlowchart() {
    const isLR = /\\b(lr|rl)\\b/i.test(first);
    const nodes = new Map();
    const edges = [];
    const ensureNode = (rawTok) => {
      const parsed = cleanLabel(rawTok);
      const prev = nodes.get(parsed.id);
      if (!prev) {
        nodes.set(parsed.id, { id: parsed.id, label: parsed.label, shape: parsed.shape, inDeg: 0 });
      } else if (parsed.label !== parsed.id && prev.label === prev.id) {
        prev.label = parsed.label;
        prev.shape = parsed.shape;
      }
      return parsed.id;
    };

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^(subgraph|end|classDef|class|style|linkStyle|click)\\b/i.test(line)) continue;
      const edgeMatch = line.match(/^(.+?)\\s*(?:-->|==>|-.->|---)\\s*(?:\\|([^|]+)\\|\\s*)?(.+?)$/);
      if (edgeMatch) {
        const fromId = ensureNode(edgeMatch[1]);
        const toId = ensureNode(edgeMatch[3]);
        const label = (edgeMatch[2] || '').trim();
        edges.push({ from: fromId, to: toId, label });
        const targetNode = nodes.get(toId);
        if (targetNode) targetNode.inDeg += 1;
      } else {
        const single = cleanLabel(line);
        if (single.id && single.label !== single.id) {
          ensureNode(line);
        }
      }
    }

    if (nodes.size === 0) return false;

    const adj = new Map();
    for (const id of nodes.keys()) adj.set(id, []);
    for (const e of edges) {
      if (adj.has(e.from)) adj.get(e.from).push(e.to);
    }

    const level = new Map();
    const queue = [];
    for (const [id, n] of nodes.entries()) {
      if (n.inDeg === 0) {
        level.set(id, 0);
        queue.push(id);
      }
    }
    if (queue.length === 0) {
      const firstId = nodes.keys().next().value;
      level.set(firstId, 0);
      queue.push(firstId);
    }
    let guard = 0;
    while (queue.length > 0 && guard < 2000) {
      guard += 1;
      const cur = queue.shift();
      const curLvl = level.get(cur) || 0;
      for (const nxt of adj.get(cur) || []) {
        const nextLvl = curLvl + 1;
        if (!level.has(nxt) || (level.get(nxt) < nextLvl && nextLvl < nodes.size + 2)) {
          level.set(nxt, nextLvl);
          queue.push(nxt);
        }
      }
    }
    for (const id of nodes.keys()) {
      if (!level.has(id)) level.set(id, 0);
    }

    const layers = new Map();
    for (const [id, lvl] of level.entries()) {
      if (!layers.has(lvl)) layers.set(lvl, []);
      layers.get(lvl).push(nodes.get(id));
    }

    const nodeW = 168;
    const nodeH = 44;
    const gapMain = 64;
    const gapCross = 28;
    const pad = 32;
    const sortedLvls = Array.from(layers.keys()).sort((a, b) => a - b);
    const pos = new Map();

    let maxCross = 1;
    for (const lvl of sortedLvls) {
      maxCross = Math.max(maxCross, layers.get(lvl).length);
    }

    sortedLvls.forEach((lvl, li) => {
      const row = layers.get(lvl);
      row.forEach((n, idx) => {
        const crossOffset = ((maxCross - row.length) / 2 + idx);
        if (isLR) {
          const x = pad + li * (nodeW + gapMain);
          const y = pad + crossOffset * (nodeH + gapCross);
          pos.set(n.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
        } else {
          const x = pad + crossOffset * (nodeW + gapCross);
          const y = pad + li * (nodeH + gapMain);
          pos.set(n.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
        }
      });
    });

    const totalW = isLR
      ? pad * 2 + sortedLvls.length * nodeW + Math.max(0, sortedLvls.length - 1) * gapMain
      : pad * 2 + maxCross * nodeW + Math.max(0, maxCross - 1) * gapCross;
    const totalH = isLR
      ? pad * 2 + maxCross * nodeH + Math.max(0, maxCross - 1) * gapCross
      : pad * 2 + sortedLvls.length * nodeH + Math.max(0, sortedLvls.length - 1) * gapMain;

    const svgEdges = edges.map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      const x1 = isLR ? a.x + nodeW : a.cx;
      const y1 = isLR ? a.cy : a.y + nodeH;
      const x2 = isLR ? b.x : b.cx;
      const y2 = isLR ? b.cy : b.y;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const d = isLR
        ? 'M' + x1 + ',' + y1 + ' C' + mx + ',' + y1 + ' ' + mx + ',' + y2 + ' ' + x2 + ',' + y2
        : 'M' + x1 + ',' + y1 + ' C' + x1 + ',' + my + ' ' + x2 + ',' + my + ' ' + x2 + ',' + y2;
      const lbl = e.label
        ? '<rect x="' + (mx - 38) + '" y="' + (my - 10) + '" width="76" height="20" rx="5" fill="' + colors.bg + '" /><text x="' + mx + '" y="' + (my + 4) + '" text-anchor="middle" font-size="11" fill="' + colors.muted + '">' + esc(e.label.slice(0, 18)) + '</text>'
        : '';
      return '<path d="' + d + '" fill="none" stroke="' + colors.muted + '" stroke-width="1.5" marker-end="url(#fg-arrow)" />' + lbl;
    }).join('');

    const svgNodes = Array.from(nodes.values()).map((n) => {
      const p = pos.get(n.id);
      if (!p) return '';
      const rx = n.shape === 'round' ? 22 : 10;
      const text = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
      return '<g><rect x="' + p.x + '" y="' + p.y + '" width="' + nodeW + '" height="' + nodeH + '" rx="' + rx + '" fill="' + colors.surface + '" stroke="' + colors.border + '" stroke-width="1.25" /><text x="' + p.cx + '" y="' + (p.cy + 4) + '" text-anchor="middle" font-size="12.5" font-weight="500" fill="' + colors.ink + '">' + esc(text) + '</text></g>';
    }).join('');

    stage.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' ' + totalH + '" width="' + totalW + '" height="' + totalH + '"><defs><marker id="fg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="' + colors.muted + '" /></marker></defs>' + svgEdges + svgNodes + '</svg>';
    return true;
  }

  function renderSequence() {
    const participants = [];
    const addP = (name) => {
      const clean = name.trim();
      if (clean && !participants.includes(clean)) participants.push(clean);
    };
    const messages = [];
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      const pMatch = line.match(/^(?:participant|actor)\\s+([^\\s]+)(?:\\s+as\\s+(.+))?$/i);
      if (pMatch) {
        addP(pMatch[1]);
        continue;
      }
      const mMatch = line.match(/^([^:-]+?)\\s*(->>|-->>|->|-->)\\s*([^:]+?)\\s*:\\s*(.+)$/);
      if (mMatch) {
        addP(mMatch[1]);
        addP(mMatch[3]);
        messages.push({ from: mMatch[1].trim(), to: mMatch[3].trim(), dashed: mMatch[2].startsWith('--'), text: mMatch[4].trim() });
      }
    }
    if (participants.length === 0) return false;
    const colW = 168;
    const pad = 28;
    const topH = 44;
    const rowH = 44;
    const totalW = pad * 2 + participants.length * colW;
    const totalH = pad * 2 + topH + Math.max(1, messages.length) * rowH + 20;
    const xOf = (name) => pad + participants.indexOf(name) * colW + colW / 2;

    const lifeSvg = participants.map((p) => {
      const x = xOf(p);
      return '<rect x="' + (x - 62) + '" y="' + pad + '" width="124" height="34" rx="8" fill="' + colors.surface + '" stroke="' + colors.border + '" stroke-width="1.2" />' +
        '<text x="' + x + '" y="' + (pad + 21) + '" text-anchor="middle" font-size="12.5" font-weight="600" fill="' + colors.ink + '">' + esc(p.slice(0, 16)) + '</text>' +
        '<line x1="' + x + '" y1="' + (pad + 34) + '" x2="' + x + '" y2="' + (totalH - pad) + '" stroke="' + colors.border + '" stroke-dasharray="4 4" />';
    }).join('');

    const msgSvg = messages.map((m, idx) => {
      const x1 = xOf(m.from);
      const x2 = xOf(m.to);
      const y = pad + topH + 24 + idx * rowH;
      const mx = (x1 + x2) / 2;
      const dash = m.dashed ? ' stroke-dasharray="5 3"' : '';
      return '<line x1="' + x1 + '" y1="' + y + '" x2="' + x2 + '" y2="' + y + '" stroke="' + colors.accent + '" stroke-width="1.5"' + dash + ' marker-end="url(#fg-seq-arrow)" />' +
        '<text x="' + mx + '" y="' + (y - 7) + '" text-anchor="middle" font-size="11.5" fill="' + colors.ink + '">' + esc(m.text.slice(0, 36)) + '</text>';
    }).join('');

    stage.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' ' + totalH + '" width="' + totalW + '" height="' + totalH + '"><defs><marker id="fg-seq-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="' + colors.accent + '" /></marker></defs>' + lifeSvg + msgSvg + '</svg>';
    return true;
  }

  let ok = false;
  if (first.startsWith('sequencediagram')) {
    ok = renderSequence();
  } else if (first.startsWith('graph') || first.startsWith('flowchart') || first.startsWith('statediagram')) {
    ok = renderFlowchart();
  }
  if (!ok) {
    const pre = document.createElement('pre');
    pre.className = 'fallback';
    pre.textContent = raw;
    stage.appendChild(pre);
  }
})();
</script>
</body>
</html>`;
}

function buildArtifactSrcDoc(lang: ArtifactPreviewLanguage, code: string, dark: boolean): string {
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
<body>${trimmed || `<p>${escapeHtml('(Empty HTML artifact)')}</p>`}</body>
</html>`;
}

export function ArtifactPreviewPane({
  locale,
  title,
  lang,
  code,
  onRequestTweak
}: ArtifactPreviewPaneProps) {
  const zh = locale === 'zh-CN';
  const [viewMode, setViewMode] = useState<'preview' | 'code'>('preview');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [tweakDraft, setTweakDraft] = useState('');
  const [darkMode, setDarkMode] = useState(() => isDarkThemeActive());
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const syncTheme = () => setDarkMode(isDarkThemeActive());
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    mq?.addEventListener?.('change', syncTheme);
    return () => {
      observer.disconnect();
      mq?.removeEventListener?.('change', syncTheme);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const srcDoc = useMemo(
    () => buildArtifactSrcDoc(lang, code, darkMode),
    [lang, code, darkMode]
  );

  const highlightedLines = useMemo(() => {
    if (viewMode !== 'code') {
      return [];
    }
    const syntaxLang = detectSyntaxLanguage(lang === 'mermaid' ? 'markdown' : lang);
    return tokenizeCodeLines(code, syntaxLang);
  }, [viewMode, code, lang]);

  const formatBadge = lang === 'html' ? 'HTML' : lang === 'svg' ? 'SVG' : 'Mermaid';

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopied(false);
        }, 1600);
      })
      .catch(() => undefined);
  };

  const handleTweakSubmit = () => {
    const trimmed = tweakDraft.trim();
    if (!trimmed || !onRequestTweak) {
      return;
    }
    onRequestTweak(trimmed);
    setTweakDraft('');
  };

  return (
    <div
      data-testid="artifact-preview-pane"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-workbench)]"
    >
      {/* Flat 34px Hairline Toolbar */}
      <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]" title={title}>
            {title}
          </span>
          <span className="shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--ink-muted)]">
            {formatBadge}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div
            role="radiogroup"
            aria-label={zh ? '视图模式' : 'View mode'}
            className="inline-flex items-center gap-0.5 rounded-md bg-[var(--surface-field)] p-0.5"
          >
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'preview'}
              onClick={() => setViewMode('preview')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                viewMode === 'preview'
                  ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <Eye size={12} weight="regular" aria-hidden="true" />
              <span>{zh ? '预览' : 'Preview'}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'code'}
              onClick={() => setViewMode('code')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                viewMode === 'code'
                  ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <Code size={12} weight="regular" aria-hidden="true" />
              <span>{zh ? '源码' : 'Code'}</span>
            </button>
          </div>

          {viewMode === 'preview' && (
            <button
              type="button"
              aria-label={zh ? '刷新预览' : 'Reload preview'}
              title={zh ? '刷新预览' : 'Reload preview'}
              onClick={() => setReloadNonce((n) => n + 1)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            aria-label={copied ? (zh ? '已复制' : 'Copied') : zh ? '复制源码' : 'Copy source'}
            title={copied ? (zh ? '已复制' : 'Copied') : zh ? '复制源码' : 'Copy source'}
            onClick={handleCopy}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {copied ? (
              <Check size={13} weight="bold" className="text-[var(--tone-emerald)]" aria-hidden="true" />
            ) : (
              <Copy size={13} weight="regular" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Full-Bleed Preview Canvas or Syntax-Highlighted Source */}
      <div className="min-h-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]">
        {viewMode === 'preview' ? (
          <iframe
            key={`${lang}-${reloadNonce}-${darkMode ? 'dark' : 'light'}`}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            title={title}
            className="h-full w-full border-0 bg-[var(--surface-canvas)]"
          />
        ) : (
          <div className="fg-scroll-contain h-full overflow-auto bg-[var(--surface-code)] py-3 font-mono text-[12px] leading-[1.65]">
            <div className="min-w-max px-3">
              {highlightedLines.map((tokens, idx) => (
                <div key={idx} className="flex items-start">
                  <span className="min-w-[36px] shrink-0 select-none pr-3 text-right text-[11px] tabular-nums text-[var(--ink-muted)] opacity-55">
                    {idx + 1}
                  </span>
                  <span className="whitespace-pre pr-4">
                    {tokens.length === 0
                      ? ' '
                      : tokens.map((tok, tIdx) => (
                          <span key={tIdx} className={SYNTAX_TOKEN_CLASS[tok.type]}>
                            {tok.text}
                          </span>
                        ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Flat 1-Line Bottom Tweak Bar */}
      {onRequestTweak && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleTweakSubmit();
          }}
          className="flex shrink-0 items-center gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3 py-2"
        >
          <input
            type="text"
            value={tweakDraft}
            onChange={(e) => setTweakDraft(e.target.value)}
            placeholder={
              zh
                ? '输入微调需求发送给主对话（如“调整为两栏布局”）…'
                : 'Request a revision in main chat (e.g. "Switch to 2 columns")…'
            }
            aria-label={zh ? '画布微调指令' : 'Artifact revision instruction'}
            className="h-7 min-w-0 flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)]"
          />
          <button
            type="submit"
            disabled={!tweakDraft.trim()}
            aria-label={zh ? '发送修改要求' : 'Send revision'}
            title={zh ? '发送修改要求' : 'Send revision'}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <ArrowUp size={13} weight="bold" aria-hidden="true" />
          </button>
        </form>
      )}
    </div>
  );
}
