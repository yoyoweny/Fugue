import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import { parseCitations } from '../state/inspector-metrics';

export interface MarkdownContentProps {
  text: string;
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void;
  copyLabel?: string;
  copiedLabel?: string;
}

export type TableAlign = 'left' | 'center' | 'right';

export interface MarkdownListItem {
  text: string;
  children?: MarkdownListBlock;
}

export interface MarkdownListBlock {
  type: 'list';
  ordered: boolean;
  items: MarkdownListItem[];
}

export type MarkdownBlock =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'blockquote'; lines: string[] }
  | MarkdownListBlock
  | { type: 'table'; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | { type: 'hr' }
  | { type: 'paragraph'; lines: string[] };

const HR_RE = /^(?:---+|\*\*\*+|___+)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const BLOCKQUOTE_RE = /^>\s?/;
const LIST_ITEM_RE = /^([ \t]*)(?:([-*+])|(\d+)\.)\s+(.*)$/;
const TABLE_DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function matchOpeningFence(line: string): { markerChar: '`' | '~'; markerLen: number; lang: string } | null {
  const backtickMatch = line.match(/^\s*(`{3,})([^`]*)$/);
  if (backtickMatch && backtickMatch[1]) {
    const info = (backtickMatch[2] ?? '').trim();
    const lang = info.split(/\s+/)[0] ?? '';
    return {
      markerChar: '`',
      markerLen: backtickMatch[1].length,
      lang
    };
  }
  const tildeMatch = line.match(/^\s*(~{3,})(.*)$/);
  if (tildeMatch && tildeMatch[1]) {
    const info = (tildeMatch[2] ?? '').trim();
    const lang = info.split(/\s+/)[0] ?? '';
    return {
      markerChar: '~',
      markerLen: tildeMatch[1].length,
      lang
    };
  }
  return null;
}

function isClosingFence(line: string, markerChar: '`' | '~', markerLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < markerLen) {
    return false;
  }
  for (let idx = 0; idx < trimmed.length; idx += 1) {
    if (trimmed[idx] !== markerChar) {
      return false;
    }
  }
  return true;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inCode = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? '';
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(delimiterLine: string): TableAlign[] {
  return splitTableRow(delimiterLine).map((raw) => {
    const cell = raw.trim();
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) {
      return 'center';
    }
    if (right) {
      return 'right';
    }
    return 'left';
  });
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const headerLine = lines[index];
  const delimLine = lines[index + 1];
  if (!headerLine || !delimLine) {
    return false;
  }
  if (!headerLine.includes('|')) {
    return false;
  }
  if (!TABLE_DELIM_RE.test(delimLine)) {
    return false;
  }
  if (!delimLine.includes('|') && !headerLine.trim().startsWith('|')) {
    return false;
  }
  const headerCells = splitTableRow(headerLine);
  const delimCells = splitTableRow(delimLine);
  return headerCells.length > 0 && headerCells.length === delimCells.length;
}

function isNonTableBlockStart(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === '') {
    return true;
  }
  return (
    matchOpeningFence(line) !== null ||
    HR_RE.test(trimmed) ||
    HEADING_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    LIST_ITEM_RE.test(line)
  );
}

interface RawListEntry {
  indent: number;
  ordered: boolean;
  text: string;
}

function measureIndent(rawWhitespace: string): number {
  let width = 0;
  for (let i = 0; i < rawWhitespace.length; i += 1) {
    width += rawWhitespace[i] === '\t' ? 2 : 1;
  }
  return width;
}

function buildNestedList(entries: readonly RawListEntry[]): MarkdownListBlock {
  const first = entries[0]!;
  const root: MarkdownListBlock = {
    type: 'list',
    ordered: first.ordered,
    items: []
  };

  interface StackFrame {
    indent: number;
    list: MarkdownListBlock;
  }
  const stack: StackFrame[] = [{ indent: first.indent, list: root }];

  for (const entry of entries) {
    while (stack.length > 1 && entry.indent < stack[stack.length - 1]!.indent) {
      stack.pop();
    }

    const top = stack[stack.length - 1]!;
    if (entry.indent > top.indent && top.list.items.length > 0) {
      const parentItem = top.list.items[top.list.items.length - 1]!;
      if (!parentItem.children) {
        parentItem.children = {
          type: 'list',
          ordered: entry.ordered,
          items: []
        };
      }
      stack.push({ indent: entry.indent, list: parentItem.children });
      parentItem.children.items.push({ text: entry.text });
    } else {
      top.list.items.push({ text: entry.text });
    }
  }

  return root;
}

/**
 * Streaming-safe block Markdown parser supporting code fences (any info string),
 * H1-H6 headings, GFM tables, blockquotes, nested ul/ol lists, horizontal rules,
 * and paragraphs. Guarantees strictly monotonic line consumption (zero infinite loops).
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed === '') {
      i += 1;
      continue;
    }

    // Fenced code block (tolerates unclosed fence during streaming and arbitrary info strings)
    const fence = matchOpeningFence(line);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i] ?? '';
        if (isClosingFence(nextLine, fence.markerChar, fence.markerLen)) {
          i += 1;
          break;
        }
        codeLines.push(nextLine);
        i += 1;
      }
      blocks.push({ type: 'code', lang: fence.lang, code: codeLines.join('\n') });
      continue;
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch && headingMatch[1]) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const headingText = (headingMatch[2] ?? '').trim();
      if (headingText.length > 0) {
        blocks.push({ type: 'heading', level, text: headingText });
      }
      i += 1;
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i] ?? '');
      const alignments = parseTableAlignments(lines[i + 1] ?? '');
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i] ?? '';
        if (
          rowLine.trim() === '' ||
          !rowLine.includes('|') ||
          isNonTableBlockStart(rowLine)
        ) {
          break;
        }
        const cells = splitTableRow(rowLine);
        while (cells.length < headers.length) {
          cells.push('');
        }
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      blocks.push({ type: 'table', headers, alignments, rows });
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(BLOCKQUOTE_RE, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    const firstListMatch = line.match(LIST_ITEM_RE);
    if (firstListMatch) {
      const entries: RawListEntry[] = [];
      while (i < lines.length) {
        const itemLine = lines[i] ?? '';
        const itemMatch = itemLine.match(LIST_ITEM_RE);
        if (!itemMatch) {
          break;
        }
        const indent = measureIndent(itemMatch[1] ?? '');
        const ordered = Boolean(itemMatch[3]);
        const itemText = itemMatch[4] ?? '';
        // Split top-level ul vs ol into separate list blocks cleanly.
        if (
          entries.length > 0 &&
          indent <= entries[0]!.indent &&
          ordered !== entries[0]!.ordered
        ) {
          break;
        }
        entries.push({ indent, ordered, text: itemText });
        i += 1;
      }
      blocks.push(buildNestedList(entries));
      continue;
    }

    // Paragraph: always consume at least one line (paraLines.length > 0 guard guarantees termination).
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      if (paraLines.length > 0 && (isNonTableBlockStart(cur) || isTableStart(lines, i))) {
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

function isRunningInTauri(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

function handleExternalLinkClick(event: MouseEvent<HTMLAnchorElement>, url: string): void {
  if (!isRunningInTauri()) {
    return;
  }
  event.preventDefault();
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('open_external_url', { url }))
    .catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
}

function findMatchingBracket(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function findMatchingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      return -1;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

const MAX_INLINE_DEPTH = 4;

function renderInlineNodes(
  text: string,
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void,
  depth = 0
): ReactNode[] {
  const out: ReactNode[] = [];
  let plainBuffer = '';
  let i = 0;
  let tokenIdx = 0;

  const flushPlain = () => {
    if (plainBuffer.length > 0) {
      out.push(plainBuffer);
      plainBuffer = '';
    }
  };

  while (i < text.length) {
    // 1. Inline code span (`...` or ``...``) — literal, never recurse inside.
    if (text[i] === '`') {
      let ticks = 0;
      while (text[i + ticks] === '`') {
        ticks += 1;
      }
      const delimiter = '`'.repeat(ticks);
      const closePos = text.indexOf(delimiter, i + ticks);
      if (closePos !== -1) {
        const inner = text.slice(i + ticks, closePos);
        if (!inner.includes('\n')) {
          flushPlain();
          out.push(
            <code key={`${keyPrefix}-c-${tokenIdx++}`} className="md-inline-code">
              {ticks > 1 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0
                ? inner.slice(1, -1)
                : inner}
            </code>
          );
          i = closePos + ticks;
          continue;
        }
      }
    }

    // 2. Inline knowledge citation badge (`[[cite:docId#Lstart-Lend]]`)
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
              key={`${keyPrefix}-cite-${tokenIdx++}`}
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

    if (depth < MAX_INLINE_DEPTH) {
      // 3. Markdown link `[label](url)` with nested inline formatting in label
      if (text[i] === '[') {
        const closeBracket = findMatchingBracket(text, i);
        if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
          const closeParen = findMatchingParen(text, closeBracket + 1);
          if (closeParen > closeBracket + 2) {
            const labelText = text.slice(i + 1, closeBracket);
            const url = text.slice(closeBracket + 2, closeParen);
            if (isSafeHttpUrl(url)) {
              flushPlain();
              const linkKey = `${keyPrefix}-a-${tokenIdx++}`;
              out.push(
                <a
                  key={linkKey}
                  href={url}
                  target="_blank"
                  rel="noreferrer noopener"
                  onClick={(event) => handleExternalLinkClick(event, url)}
                  className="md-link"
                >
                  {renderInlineNodes(labelText, linkKey, onOpenCitation, depth + 1)}
                </a>
              );
              i = closeParen + 1;
              continue;
            }
          }
        }
      }

      // 4. Bold + italic (`***...***`)
      if (text.startsWith('***', i) && text[i + 3] && !/\s/.test(text[i + 3]!)) {
        const closePos = text.indexOf('***', i + 3);
        if (closePos > i + 3 && !/\s/.test(text[closePos - 1]!)) {
          flushPlain();
          const biKey = `${keyPrefix}-bi-${tokenIdx++}`;
          out.push(
            <strong key={biKey}>
              <em>
                {renderInlineNodes(text.slice(i + 3, closePos), biKey, onOpenCitation, depth + 1)}
              </em>
            </strong>
          );
          i = closePos + 3;
          continue;
        }
      }

      // 5. Bold (`**...**`)
      if (text.startsWith('**', i) && !text.startsWith('***', i) && text[i + 2] && !/\s/.test(text[i + 2]!)) {
        let closePos = text.indexOf('**', i + 2);
        if (closePos > i + 2 && text[closePos + 2] === '*') {
          closePos += 1;
        }
        if (closePos > i + 2 && !/\s/.test(text[closePos - 1]!)) {
          flushPlain();
          const bKey = `${keyPrefix}-b-${tokenIdx++}`;
          out.push(
            <strong key={bKey}>
              {renderInlineNodes(text.slice(i + 2, closePos), bKey, onOpenCitation, depth + 1)}
            </strong>
          );
          i = closePos + 2;
          continue;
        }
      }

      // 6. Strikethrough (`~~...~~`)
      if (text.startsWith('~~', i) && text[i + 2] && !/\s/.test(text[i + 2]!)) {
        const closePos = text.indexOf('~~', i + 2);
        if (closePos > i + 2 && !/\s/.test(text[closePos - 1]!)) {
          flushPlain();
          const delKey = `${keyPrefix}-del-${tokenIdx++}`;
          out.push(
            <del key={delKey} className="md-del">
              {renderInlineNodes(text.slice(i + 2, closePos), delKey, onOpenCitation, depth + 1)}
            </del>
          );
          i = closePos + 2;
          continue;
        }
      }

      // 7. Italic (`*...*`)
      if (
        text[i] === '*' &&
        text[i + 1] !== '*' &&
        text[i + 1] &&
        !/\s/.test(text[i + 1]!)
      ) {
        let searchFrom = i + 1;
        let closePos = -1;
        while (searchFrom < text.length) {
          const candidate = text.indexOf('*', searchFrom);
          if (candidate === -1) {
            break;
          }
          if (text[candidate + 1] === '*') {
            searchFrom = candidate + 2;
            continue;
          }
          if (candidate > i + 1 && !/\s/.test(text[candidate - 1]!)) {
            closePos = candidate;
            break;
          }
          searchFrom = candidate + 1;
        }
        if (closePos > i + 1) {
          flushPlain();
          const iKey = `${keyPrefix}-i-${tokenIdx++}`;
          out.push(
            <em key={iKey}>
              {renderInlineNodes(text.slice(i + 1, closePos), iKey, onOpenCitation, depth + 1)}
            </em>
          );
          i = closePos + 1;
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

function renderListBlock(
  list: MarkdownListBlock,
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void
): ReactNode {
  const Tag = list.ordered ? 'ol' : 'ul';
  const className = list.ordered ? 'md-list md-list-ordered' : 'md-list';
  return (
    <Tag key={keyPrefix} className={className}>
      {list.items.map((item, idx) => {
        const itemKey = `${keyPrefix}-li-${idx}`;
        return (
          <li key={itemKey}>
            {renderInlineNodes(item.text, itemKey, onOpenCitation)}
            {item.children && renderListBlock(item.children, `${itemKey}-sub`, onOpenCitation)}
          </li>
        );
      })}
    </Tag>
  );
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
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        if (resetTimerRef.current !== null) {
          clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = setTimeout(() => {
          resetTimerRef.current = null;
          setCopied(false);
        }, 1600);
      })
      .catch(() => {
        // Ignore clipboard denial in restricted WebViews.
      });
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang font-mono">{lang || 'text'}</span>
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
      <pre className="md-code-pre font-mono">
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
  const blocks = parseMarkdownBlocks(text);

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
            const content = renderInlineNodes(block.text, key, onOpenCitation);
            if (block.level === 1) {
              return <h2 key={key} className="md-h1">{content}</h2>;
            }
            if (block.level === 2) {
              return <h3 key={key} className="md-h2">{content}</h3>;
            }
            if (block.level === 3) {
              return <h4 key={key} className="md-h3">{content}</h4>;
            }
            if (block.level === 4) {
              return <h5 key={key} className="md-h4">{content}</h5>;
            }
            if (block.level === 5) {
              return <h6 key={key} className="md-h5">{content}</h6>;
            }
            return <h6 key={key} className="md-h6">{content}</h6>;
          }
          case 'table':
            return (
              <div key={key} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {block.headers.map((header, hIdx) => (
                        <th
                          key={`${key}-th-${hIdx}`}
                          style={{ textAlign: block.alignments[hIdx] ?? 'left' }}
                        >
                          {renderInlineNodes(header, `${key}-th-${hIdx}`, onOpenCitation)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {row.map((cell, cIdx) => (
                          <td
                            key={`${key}-td-${rIdx}-${cIdx}`}
                            style={{ textAlign: block.alignments[cIdx] ?? 'left' }}
                          >
                            {renderInlineNodes(cell, `${key}-td-${rIdx}-${cIdx}`, onOpenCitation)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote key={key} className="md-blockquote">
                {block.lines.map((line, lIdx) => (
                  <p key={`${key}-q-${lIdx}`}>
                    {renderInlineNodes(line, `${key}-q-${lIdx}`, onOpenCitation)}
                  </p>
                ))}
              </blockquote>
            );
          case 'list':
            return renderListBlock(block, key, onOpenCitation);
          case 'hr':
            return <hr key={key} className="md-hr" />;
          case 'paragraph':
          default:
            return (
              <p key={key} className="md-p">
                {block.lines.map((line, lIdx) => (
                  <span key={`${key}-l-${lIdx}`}>
                    {lIdx > 0 && <br />}
                    {renderInlineNodes(line, `${key}-l-${lIdx}`, onOpenCitation)}
                  </span>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
