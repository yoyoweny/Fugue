import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  SYNTAX_TOKEN_CLASS,
  tokenizeCodeLines,
  type SyntaxLanguage
} from './syntax-highlight';

export const LAZY_HIGHLIGHT_LINE_THRESHOLD = 300;
export const LAZY_HIGHLIGHT_CHUNK_SIZE = 120;

export interface LineChunk<T> {
  chunkIndex: number;
  startIndex: number;
  items: T[];
}

export function sliceIntoLineChunks<T>(
  items: readonly T[],
  chunkSize = LAZY_HIGHLIGHT_CHUNK_SIZE
): LineChunk<T>[] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const chunks: LineChunk<T>[] = [];
  for (let start = 0; start < items.length; start += safeSize) {
    chunks.push({
      chunkIndex: chunks.length,
      startIndex: start,
      items: items.slice(start, start + safeSize)
    });
  }
  return chunks;
}

export function shouldUseChunkedHighlighting(lineCount: number): boolean {
  return lineCount > LAZY_HIGHLIGHT_LINE_THRESHOLD;
}

interface LazyCodeChunkProps {
  lines: readonly string[];
  lang: SyntaxLanguage;
  eager: boolean;
  isLastChunk: boolean;
}

const LazyCodeChunk = memo(function LazyCodeChunk({
  lines,
  lang,
  eager,
  isLastChunk
}: LazyCodeChunkProps) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const [activated, setActivated] = useState(eager);

  useEffect(() => {
    if (eager) {
      setActivated(true);
      return;
    }
    if (activated || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const el = hostRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setActivated(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [activated, eager]);

  const rawJoined = useMemo(() => lines.join('\n'), [lines]);
  const tokenized = useMemo(() => {
    if (!activated || lang === 'plain') {
      return null;
    }
    return tokenizeCodeLines(rawJoined, lang);
  }, [activated, lang, rawJoined]);

  return (
    <span
      ref={hostRef}
      data-highlight-chunk-active={activated ? 'true' : 'false'}
      className="block"
    >
      {tokenized
        ? tokenized.map((tokens, lineIdx) => (
            <span key={`ln-${lineIdx}`}>
              {tokens.map((token, tokIdx) =>
                token.type === 'plain' ? (
                  token.text
                ) : (
                  <span key={`t-${tokIdx}`} className={SYNTAX_TOKEN_CLASS[token.type]}>
                    {token.text}
                  </span>
                )
              )}
              {lineIdx < tokenized.length - 1 || !isLastChunk ? '\n' : ''}
            </span>
          ))
        : `${rawJoined}${isLastChunk ? '' : '\n'}`}
    </span>
  );
});

export interface ChunkedCodeLinesProps {
  code: string;
  lang: SyntaxLanguage;
  chunkSize?: number;
}

/**
 * Renders code lines with viewport-based chunked lazy syntax highlighting
 * when a code block exceeds `300` lines (`LAZY_HIGHLIGHT_LINE_THRESHOLD`).
 */
export const ChunkedCodeLines = memo(function ChunkedCodeLines({
  code,
  lang,
  chunkSize = LAZY_HIGHLIGHT_CHUNK_SIZE
}: ChunkedCodeLinesProps) {
  const lines = useMemo(() => code.split('\n'), [code]);
  const chunks = useMemo(() => sliceIntoLineChunks(lines, chunkSize), [lines, chunkSize]);

  if (!shouldUseChunkedHighlighting(lines.length)) {
    const tokenized = lang === 'plain' ? null : tokenizeCodeLines(code, lang);
    if (!tokenized) {
      return <>{code}</>;
    }
    return (
      <>
        {tokenized.map((tokens, lineIdx) => (
          <span key={`ln-${lineIdx}`}>
            {tokens.map((token, tokIdx) =>
              token.type === 'plain' ? (
                token.text
              ) : (
                <span key={`t-${tokIdx}`} className={SYNTAX_TOKEN_CLASS[token.type]}>
                  {token.text}
                </span>
              )
            )}
            {lineIdx < tokenized.length - 1 ? '\n' : ''}
          </span>
        ))}
      </>
    );
  }

  return (
    <>
      {chunks.map((chunk, idx) => (
        <LazyCodeChunk
          key={`chunk-${chunk.chunkIndex}`}
          lines={chunk.items}
          lang={lang}
          eager={idx === 0}
          isLastChunk={idx === chunks.length - 1}
        />
      ))}
    </>
  );
});

/**
 * Hook tracking whether a large diff hunk or file chunk has intersected the viewport
 * so syntax tokenization is deferred until scrolled within `300px`.
 */
export function useLazyHighlightVisible(eager: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(eager);

  useEffect(() => {
    if (eager) {
      setVisible(true);
      return;
    }
    if (visible || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [eager, visible]);

  return { ref, visible };
}
