import { memo, useMemo, type ReactNode } from 'react';
import {
  parseMarkdownAstCached,
  type MarkdownListItem as AstListItem,
  type MarkdownListNode as AstListNode
} from '@fugue/client-core';
import { CodeBlock } from './markdown/CodeBlock';
import { renderInlineSpans } from './markdown/InlineSpans';
import {
  hasRichMarkdownOrMath,
  renderKatexHtml,
  resolvePreviewableArtifactLang,
  type PreviewableArtifactLanguage
} from './markdown/katex-utils';
import {
  parseMarkdownBlocks,
  type MarkdownBlock,
  type MarkdownListBlock,
  type MarkdownListItem,
  type TableAlign
} from './markdown/legacy-block-parser';

export {
  hasRichMarkdownOrMath,
  parseMarkdownBlocks,
  renderKatexHtml,
  resolvePreviewableArtifactLang,
  type MarkdownBlock,
  type MarkdownListBlock,
  type MarkdownListItem,
  type PreviewableArtifactLanguage,
  type TableAlign
};

export interface MarkdownContentProps {
  text: string;
  compact?: boolean;
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void;
  onPreviewArtifact?: (lang: PreviewableArtifactLanguage, code: string) => void;
  previewArtifactLabel?: string;
  copyLabel?: string;
  copiedLabel?: string;
}

function renderAstListItems(
  items: readonly AstListItem[],
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void
): ReactNode {
  return items.map((item, idx) => {
    const itemKey = `${keyPrefix}-li-${idx}`;
    return (
      <li key={itemKey}>
        {item.checked !== undefined && (
          <input
            type="checkbox"
            checked={item.checked}
            readOnly
            tabIndex={-1}
            aria-hidden="true"
            className="mr-1.5 align-middle accent-[var(--accent)]"
          />
        )}
        {renderInlineSpans(item.spans, itemKey, onOpenCitation)}
        {item.items.length > 0 && (
          <ul className="md-list">{renderAstListItems(item.items, `${itemKey}-sub`, onOpenCitation)}</ul>
        )}
      </li>
    );
  });
}

function renderAstListBlock(
  list: AstListNode,
  keyPrefix: string,
  onOpenCitation?: (docId: string, startLine: number, endLine: number) => void
): ReactNode {
  if (list.ordered) {
    return (
      <ol key={keyPrefix} start={list.start !== 1 ? list.start : undefined} className="md-list md-list-ordered">
        {renderAstListItems(list.items, keyPrefix, onOpenCitation)}
      </ol>
    );
  }
  return (
    <ul key={keyPrefix} className="md-list">
      {renderAstListItems(list.items, keyPrefix, onOpenCitation)}
    </ul>
  );
}

export const MarkdownContent = memo(function MarkdownContent({
  text,
  compact = false,
  onOpenCitation,
  onPreviewArtifact,
  previewArtifactLabel,
  copyLabel = 'Copy',
  copiedLabel = 'Copied'
}: MarkdownContentProps) {
  const { blocks, blockKeys } = useMemo(() => parseMarkdownAstCached(text), [text]);

  return (
    <div className={compact ? 'md-prose md-prose-compact' : 'md-prose'}>
      {blocks.map((block, index) => {
        const key = blockKeys[index] ?? `b-${index}`;
        switch (block.type) {
          case 'code_block':
            return (
              <CodeBlock
                key={key}
                lang={block.language}
                code={block.code}
                copyLabel={copyLabel}
                copiedLabel={copiedLabel}
                onPreviewArtifact={onPreviewArtifact}
                previewArtifactLabel={previewArtifactLabel}
              />
            );
          case 'math_block': {
            if (!block.expression) {
              return null;
            }
            const html = renderKatexHtml(block.expression, true);
            if (!html) {
              return (
                <pre key={key} className="md-code-pre font-mono">
                  <code>{block.expression}</code>
                </pre>
              );
            }
            return (
              <div
                key={key}
                className="fg-math-display fg-no-scrollbar"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            );
          }
          case 'heading': {
            if (block.spans.length === 0) {
              return null;
            }
            const content = renderInlineSpans(block.spans, key, onOpenCitation);
            if (block.rawLevel === 1) {
              return <h2 key={key} className="md-h1">{content}</h2>;
            }
            if (block.rawLevel === 2) {
              return <h3 key={key} className="md-h2">{content}</h3>;
            }
            if (block.rawLevel === 3) {
              return <h4 key={key} className="md-h3">{content}</h4>;
            }
            if (block.rawLevel === 4) {
              return <h5 key={key} className="md-h4">{content}</h5>;
            }
            if (block.rawLevel === 5) {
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
                      {block.headers.map((headerSpans, hIdx) => (
                        <th
                          key={`${key}-th-${hIdx}`}
                          style={{ textAlign: block.alignments[hIdx] ?? 'left' }}
                        >
                          {renderInlineSpans(headerSpans, `${key}-th-${hIdx}`, onOpenCitation)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {row.map((cellSpans, cIdx) => (
                          <td
                            key={`${key}-td-${rIdx}-${cIdx}`}
                            style={{ textAlign: block.alignments[cIdx] ?? 'left' }}
                          >
                            {renderInlineSpans(cellSpans, `${key}-td-${rIdx}-${cIdx}`, onOpenCitation)}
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
                {block.lines.map((lineSpans, lIdx) => (
                  <p key={`${key}-q-${lIdx}`}>
                    {renderInlineSpans(lineSpans, `${key}-q-${lIdx}`, onOpenCitation)}
                  </p>
                ))}
              </blockquote>
            );
          case 'list':
            return renderAstListBlock(block, key, onOpenCitation);
          case 'thematic_break':
            return <hr key={key} className="md-hr" />;
          case 'paragraph':
          default:
            return (
              <p key={key} className="md-p">
                {renderInlineSpans(block.spans, key, onOpenCitation)}
              </p>
            );
        }
      })}
    </div>
  );
});
