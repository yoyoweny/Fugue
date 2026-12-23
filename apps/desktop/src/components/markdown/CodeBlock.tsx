import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import { detectSyntaxLanguage } from '../../utils/syntax-highlight';
import { ChunkedCodeLines } from '../../utils/chunked-highlight';
import {
  resolvePreviewableArtifactLang,
  type PreviewableArtifactLanguage
} from './katex-utils';

export interface CodeBlockProps {
  lang: string;
  code: string;
  copyLabel: string;
  copiedLabel: string;
  onPreviewArtifact?: (lang: PreviewableArtifactLanguage, code: string) => void;
  previewArtifactLabel?: string;
}

export const CodeBlock = memo(function CodeBlock({
  lang,
  code,
  copyLabel,
  copiedLabel,
  onPreviewArtifact,
  previewArtifactLabel
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const previewLang = useMemo(() => resolvePreviewableArtifactLang(lang), [lang]);
  const syntaxLang = useMemo(() => detectSyntaxLanguage(lang), [lang]);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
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
        <div className="flex items-center gap-1.5">
          {previewLang && onPreviewArtifact && (
            <button
              type="button"
              data-testid="artifact-preview-btn"
              onClick={() => onPreviewArtifact(previewLang, code)}
              className="inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
            >
              <span>{previewArtifactLabel ?? 'Preview in Canvas ↗'}</span>
            </button>
          )}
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
      </div>
      <pre className="md-code-pre font-mono" data-syntax-lang={syntaxLang}>
        <code>
          <ChunkedCodeLines code={code} lang={syntaxLang} />
        </code>
      </pre>
    </div>
  );
});
