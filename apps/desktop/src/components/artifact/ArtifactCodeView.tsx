import { useMemo } from 'react';
import type { ArtifactPreviewLanguage } from '../../state/demo-data';
import {
  SYNTAX_TOKEN_CLASS,
  detectSyntaxLanguage,
  tokenizeCodeLines
} from '../../utils/syntax-highlight';

export interface ArtifactCodeViewProps {
  lang: ArtifactPreviewLanguage;
  code: string;
}

export function ArtifactCodeView({ lang, code }: ArtifactCodeViewProps) {
  const highlightedLines = useMemo(() => {
    const syntaxLang = detectSyntaxLanguage(lang === 'mermaid' ? 'markdown' : lang);
    return tokenizeCodeLines(code, syntaxLang);
  }, [code, lang]);

  return (
    <div
      data-testid="artifact-code-view"
      className="fg-scroll-contain h-full overflow-auto bg-[var(--surface-code)] py-3 font-mono text-[12px] leading-[1.65]"
    >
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
  );
}
