import { useState, type ReactNode } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import { parseCitations } from '../state/inspector-metrics';

export interface MarkdownContentProps {
  text: string;
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void;
  copyLabel?: string;
  copiedLabel?: string;
}

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'hr' }
  | { type: 'paragraph'; lines: string[] };

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed === '') {
      i += 1;
      continue;
    }

    // Fenced code block (tolerates unclosed fence during streaming)
    const fenceMatch = line.match(/^\s*```([A-Za-z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i] ?? '';
        if (/^\s*```\s*$/.test(nextLine)) {
          i += 1;
          break;
        }
        codeLines.push(nextLine);
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: headingMatch[2] });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*[-*]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      const curTrimmed = cur.trim();
      if (
        curTrimmed === '' ||
        /^\s*```/.test(cur) ||
        /^(#{1,3})\s+/.test(cur) ||
        /^>\s?/.test(cur) ||
        /^\s*[-*]\s+/.test(cur) ||
        /^\s*\d+\.\s+/.test(cur) ||
        /^---+$/.test(curTrimmed)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\))/g;

function renderInlineFormatting(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let cursor = 0;
  let idx = 0;
  INLINE_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > cursor) {
      out.push(text.slice(cursor, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      out.push(
        <code key={`${keyPrefix}-c-${idx}`} className="md-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      out.push(<strong key={`${keyPrefix}-b-${idx}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out.push(<em key={`${keyPrefix}-i-${idx}`}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch && linkMatch[1] && linkMatch[2] && isSafeHttpUrl(linkMatch[2])) {
        out.push(
          <a
            key={`${keyPrefix}-a-${idx}`}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer noopener"
            className="md-link"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        out.push(token);
      }
    }
    cursor = match.index + token.length;
    idx += 1;
  }

  if (cursor < text.length) {
    out.push(text.slice(cursor));
  }
  return out;
}

function renderInlineWithCitations(
  text: string,
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void
): ReactNode[] {
  const segments = parseCitations(text);
  const nodes: ReactNode[] = [];
  segments.forEach((seg, segIdx) => {
    if (seg.type === 'text') {
      nodes.push(...renderInlineFormatting(seg.text, `${keyPrefix}-t${segIdx}`));
    } else {
      nodes.push(
        <button
          key={`${keyPrefix}-cite-${segIdx}`}
          type="button"
          className="cite-badge"
          onClick={() => onOpenCitation?.(seg.docId, seg.startLine, seg.endLine)}
          title={seg.label}
          aria-label={`Inspect source ${seg.label}`}
        >
          <span aria-hidden="true">§</span>
          <span>{seg.label}</span>
        </button>
      );
    }
  });
  return nodes;
}

function CodeBlock({
  lang,
  code,
  copyLabel,
  copiedLabel
}: {
  lang: string;
  code: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang mono">{lang || 'text'}</span>
        <button
          type="button"
          className="md-copy-btn inline-flex items-center gap-1"
          onClick={handleCopy}
        >
          {copied ? (
            <Check size={12} weight="bold" aria-hidden="true" />
          ) : (
            <Copy size={12} weight="regular" aria-hidden="true" />
          )}
          <span>{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
      <pre className="md-code-pre mono">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownContent({
  text,
  onOpenCitation,
  copyLabel = 'Copy',
  copiedLabel = 'Copied'
}: MarkdownContentProps) {
  const blocks = parseBlocks(text);

  return (
    <div className="md-prose">
      {blocks.map((block, index) => {
        const key = `b-${index}`;
        switch (block.type) {
          case 'code':
            return (
              <CodeBlock
                key={key}
                lang={block.lang}
                code={block.code}
                copyLabel={copyLabel}
                copiedLabel={copiedLabel}
              />
            );
          case 'heading': {
            if (block.level === 1) {
              return (
                <h2 key={key} className="md-h1">
                  {renderInlineWithCitations(block.text, key, onOpenCitation)}
                </h2>
              );
            }
            if (block.level === 2) {
              return (
                <h3 key={key} className="md-h2">
                  {renderInlineWithCitations(block.text, key, onOpenCitation)}
                </h3>
              );
            }
            return (
              <h4 key={key} className="md-h3">
                {renderInlineWithCitations(block.text, key, onOpenCitation)}
              </h4>
            );
          }
          case 'blockquote':
            return (
              <blockquote key={key} className="md-blockquote">
                {block.lines.map((line, lIdx) => (
                  <p key={`${key}-q-${lIdx}`}>
                    {renderInlineWithCitations(line, `${key}-q-${lIdx}`, onOpenCitation)}
                  </p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={key} className="md-list">
                {block.items.map((item, iIdx) => (
                  <li key={`${key}-ul-${iIdx}`}>
                    {renderInlineWithCitations(item, `${key}-ul-${iIdx}`, onOpenCitation)}
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={key} className="md-list md-list-ordered">
                {block.items.map((item, iIdx) => (
                  <li key={`${key}-ol-${iIdx}`}>
                    {renderInlineWithCitations(item, `${key}-ol-${iIdx}`, onOpenCitation)}
                  </li>
                ))}
              </ol>
            );
          case 'hr':
            return <hr key={key} className="md-hr" />;
          case 'paragraph':
          default:
            return (
              <p key={key} className="md-p">
                {block.lines.map((line, lIdx) => (
                  <span key={`${key}-l-${lIdx}`}>
                    {lIdx > 0 && <br />}
                    {renderInlineWithCitations(line, `${key}-l-${lIdx}`, onOpenCitation)}
                  </span>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
