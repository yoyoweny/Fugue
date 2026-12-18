import { Fragment, type MouseEvent, type ReactNode } from 'react';
import type { InlineSpan } from '@fugue/client-core';
import { isDesktopShell } from '../../services/desktop-bridge';
import { openExternalUrl } from '../../services/updater-client';
import { parseCitations } from '../../state/inspector-metrics';
import {
  findUnescapedDelimiter,
  isEscapedAt,
  renderKatexHtml
} from './katex-utils';

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function handleExternalLinkClick(event: MouseEvent<HTMLAnchorElement>, url: string): void {
  if (!isDesktopShell()) {
    return;
  }
  event.preventDefault();
  void openExternalUrl(url).catch(() => {
    window.open(url, '_blank', 'noopener,noreferrer');
  });
}

function renderPlainWithLineBreaks(text: string, keyPrefix: string): ReactNode[] {
  if (!text.includes('\n')) {
    return [text];
  }
  const parts = text.split('\n');
  const nodes: ReactNode[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) {
      nodes.push(<br key={`${keyPrefix}-br-${i}`} />);
    }
    const seg = parts[i];
    if (seg) {
      nodes.push(seg);
    }
  }
  return nodes;
}

function renderEnrichedTextSpan(
  text: string,
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void
): ReactNode[] {
  const hasSpecial =
    text.includes('[[cite:') || text.includes('$$') || text.includes('\\[');
  if (!hasSpecial) {
    return renderPlainWithLineBreaks(text, keyPrefix);
  }

  const out: ReactNode[] = [];
  let plainBuffer = '';
  let i = 0;
  let tok = 0;

  const flushPlain = () => {
    if (plainBuffer.length > 0) {
      out.push(...renderPlainWithLineBreaks(plainBuffer, `${keyPrefix}-t-${tok++}`));
      plainBuffer = '';
    }
  };

  while (i < text.length) {
    if (text.startsWith('[[cite:', i)) {
      const endPos = text.indexOf(']]', i + 7);
      if (endPos !== -1) {
        const candidate = text.slice(i, endPos + 2);
        const parsed = parseCitations(candidate);
        if (parsed.length === 1 && parsed[0]?.type === 'citation') {
          const seg = parsed[0];
          flushPlain();
          out.push(
            <button
              key={`${keyPrefix}-cite-${tok++}`}
              type="button"
              className="cite-badge"
              onClick={() => onOpenCitation?.(seg.docId, seg.startLine, seg.endLine)}
              title={seg.label}
              aria-label={seg.label}
            >
              <span aria-hidden="true">§</span>
              <span>{seg.label}</span>
            </button>
          );
          i = endPos + 2;
          continue;
        }
      }
    }

    if (text.startsWith('$$', i) && !isEscapedAt(text, i)) {
      const closePos = findUnescapedDelimiter(text, '$$', i + 2);
      if (closePos > i + 2) {
        const tex = text.slice(i + 2, closePos).trim();
        if (tex.length > 0) {
          flushPlain();
          const html = renderKatexHtml(tex, true);
          out.push(
            html ? (
              <span
                key={`${keyPrefix}-dm-${tok++}`}
                className="fg-math-display fg-no-scrollbar"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <code key={`${keyPrefix}-dm-${tok++}`} className="md-inline-code">
                {tex}
              </code>
            )
          );
          i = closePos + 2;
          continue;
        }
      }
    }

    if (text.startsWith('\\[', i) && !isEscapedAt(text, i)) {
      const closePos = findUnescapedDelimiter(text, '\\]', i + 2);
      if (closePos > i + 2) {
        const tex = text.slice(i + 2, closePos).trim();
        if (tex.length > 0) {
          flushPlain();
          const html = renderKatexHtml(tex, true);
          out.push(
            html ? (
              <span
                key={`${keyPrefix}-bm-${tok++}`}
                className="fg-math-display fg-no-scrollbar"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <code key={`${keyPrefix}-bm-${tok++}`} className="md-inline-code">
                {tex}
              </code>
            )
          );
          i = closePos + 2;
          continue;
        }
      }
    }

    plainBuffer += text[i] ?? '';
    i += 1;
  }

  flushPlain();
  return out;
}

export function renderInlineSpans(
  spans: readonly InlineSpan[],
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void
): ReactNode[] {
  return spans.map((span, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (span.type) {
      case 'code':
        return (
          <code key={key} className="md-inline-code">
            {span.text}
          </code>
        );
      case 'math_inline': {
        const html = renderKatexHtml(span.expression, false);
        return html ? (
          <span
            key={key}
            className="fg-math-inline"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <code key={key} className="md-inline-code">
            {span.expression}
          </code>
        );
      }
      case 'bold':
        return <strong key={key}>{renderInlineSpans(span.children, key, onOpenCitation)}</strong>;
      case 'italic':
        return <em key={key}>{renderInlineSpans(span.children, key, onOpenCitation)}</em>;
      case 'strikethrough':
        return (
          <del key={key} className="md-del">
            {renderInlineSpans(span.children, key, onOpenCitation)}
          </del>
        );
      case 'link': {
        const children = renderInlineSpans(span.children, key, onOpenCitation);
        if (!isSafeHttpUrl(span.url)) {
          return <span key={key}>{children}</span>;
        }
        return (
          <a
            key={key}
            href={span.url}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(event) => handleExternalLinkClick(event, span.url)}
            className="md-link"
          >
            {children}
          </a>
        );
      }
      case 'text':
      default:
        return (
          <Fragment key={key}>{renderEnrichedTextSpan(span.text, key, onOpenCitation)}</Fragment>
        );
    }
  });
}
