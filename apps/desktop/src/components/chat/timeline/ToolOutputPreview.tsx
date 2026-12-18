import { useMemo, useState } from 'react';
import type { EffectiveLocale } from '../../../i18n';
import {
  MAX_COLLAPSED_TOOL_OUTPUT_LINES,
  renderUnifiedDiff,
  truncateToolOutput
} from './formatters';

export interface ToolOutputPreviewProps {
  locale: EffectiveLocale;
  diffPreview?: string;
  outputPreview?: string;
  noOutputLabel: string;
}

export function ToolOutputPreview({
  locale,
  diffPreview,
  outputPreview,
  noOutputLabel
}: ToolOutputPreviewProps) {
  const [expandedAll, setExpandedAll] = useState(false);

  const truncated = useMemo(
    () =>
      outputPreview
        ? truncateToolOutput(outputPreview, MAX_COLLAPSED_TOOL_OUTPUT_LINES)
        : null,
    [outputPreview]
  );

  if (diffPreview) {
    return (
      <div
        data-testid="tool-output-preview"
        className="mb-1 ml-5 mt-1 max-h-[220px] overflow-auto rounded-lg bg-[var(--surface-code)] p-2.5 font-mono text-[11.5px] leading-relaxed"
      >
        <pre>{renderUnifiedDiff(diffPreview)}</pre>
      </div>
    );
  }

  const displayOutput =
    truncated && !expandedAll ? truncated.text : outputPreview || noOutputLabel;

  return (
    <div
      data-testid="tool-output-preview"
      data-output-truncated={truncated?.truncated && !expandedAll ? 'true' : 'false'}
      className="mb-1 ml-5 mt-1 rounded-lg bg-[var(--surface-code)] p-2.5 font-mono text-[11.5px] leading-relaxed"
    >
      <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap break-words text-[var(--ink-secondary)]">
        {displayOutput}
      </pre>
      {truncated?.truncated && (
        <button
          type="button"
          data-testid="tool-output-expand-btn"
          onClick={() => setExpandedAll((prev) => !prev)}
          className="mt-1.5 inline-flex items-center rounded-md px-2 py-0.5 font-sans text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
        >
          {expandedAll
            ? locale === 'zh-CN'
              ? '收起多余输出'
              : 'Collapse output'
            : locale === 'zh-CN'
              ? `展开其余 ${truncated.hiddenLines} 行（共 ${truncated.totalLines} 行）`
              : `Show ${truncated.hiddenLines} more lines (${truncated.totalLines} total)`}
        </button>
      )}
    </div>
  );
}
