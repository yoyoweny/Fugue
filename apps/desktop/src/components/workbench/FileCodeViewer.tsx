import { useEffect, useMemo, useRef } from 'react';
import {
  SYNTAX_TOKEN_CLASS,
  detectSyntaxLanguage,
  tokenizeCodeLines,
  type SyntaxLanguage
} from '../../utils/syntax-highlight';

export interface FileCodeViewerProps {
  activeTabId?: string;
  filePath: string;
  content: string;
  softWrap: boolean;
  highlightedLineNumber?: number;
  onSaveScrollLine: (tabId: string, scrollLine: number) => void;
}

export function FileCodeViewer({
  activeTabId,
  filePath,
  content,
  softWrap,
  highlightedLineNumber,
  onSaveScrollLine
}: FileCodeViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const highlightedLineRef = useRef<HTMLDivElement | null>(null);
  const scrollTimerRef = useRef<number | null>(null);
  const restoredScrollKeyRef = useRef<string | null>(null);

  const fileLang = useMemo<SyntaxLanguage>(() => detectSyntaxLanguage(filePath), [filePath]);
  const highlightedLines = useMemo(
    () => tokenizeCodeLines(content, fileLang),
    [content, fileLang]
  );

  useEffect(() => {
    if (!activeTabId || !highlightedLineNumber) return;
    const key = `${activeTabId}::${filePath}::${highlightedLineNumber}`;
    if (restoredScrollKeyRef.current === key) return;
    restoredScrollKeyRef.current = key;
    if (highlightedLineRef.current?.scrollIntoView) {
      highlightedLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (scrollRef.current && highlightedLineNumber > 1) {
      scrollRef.current.scrollTop = Math.max(0, Math.round((highlightedLineNumber - 1) * 20.6));
    }
  }, [activeTabId, filePath, highlightedLineNumber]);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
      }
    };
  }, []);

  return (
    <div
      ref={scrollRef}
      data-testid="file-code-viewer"
      data-highlighted-line={highlightedLineNumber}
      onScroll={(e) => {
        const target = e.currentTarget;
        if (!activeTabId) return;
        if (scrollTimerRef.current !== null) {
          window.clearTimeout(scrollTimerRef.current);
        }
        const approxLine = Math.max(1, Math.floor(target.scrollTop / 20.6) + 1);
        const tabIdForSave = activeTabId;
        scrollTimerRef.current = window.setTimeout(() => {
          scrollTimerRef.current = null;
          onSaveScrollLine(tabIdForSave, approxLine);
        }, 400);
      }}
      className="fg-scroll-contain min-h-0 flex-1 overflow-auto bg-[var(--surface-code)] py-3 font-mono text-[12.5px] leading-[1.65]"
    >
      <div className={softWrap ? 'w-full' : 'min-w-max'}>
        {highlightedLines.map((tokens, idx) => {
          const lineNo = idx + 1;
          const isHighlighted = highlightedLineNumber === lineNo;
          return (
            <div
              key={idx}
              ref={isHighlighted ? highlightedLineRef : undefined}
              data-line-number={lineNo}
              data-line-highlighted={isHighlighted ? 'true' : undefined}
              className={`flex items-start px-3 ${
                isHighlighted
                  ? 'bg-[var(--accent-soft)] shadow-[inset_2px_0_0_var(--accent-ink)]'
                  : ''
              }`}
            >
              <span
                className={`min-w-[40px] shrink-0 select-none pr-4 text-right text-[11.5px] tabular-nums ${
                  isHighlighted
                    ? 'font-semibold text-[var(--accent-ink)]'
                    : 'text-[var(--ink-muted)] opacity-60'
                }`}
              >
                {lineNo}
              </span>
              <span
                className={
                  softWrap ? 'min-w-0 flex-1 whitespace-pre-wrap break-words' : 'whitespace-pre pr-4'
                }
              >
                {tokens.length === 0
                  ? ' '
                  : tokens.map((tok, tIdx) => (
                      <span key={tIdx} className={SYNTAX_TOKEN_CLASS[tok.type]}>
                        {tok.text}
                      </span>
                    ))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
