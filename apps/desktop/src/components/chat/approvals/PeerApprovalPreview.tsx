import { useState } from 'react';
import type { EffectiveLocale } from '../../../i18n';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';

export interface PeerApprovalPreviewProps {
  locale: EffectiveLocale;
  sourceProjectName?: string;
  targetProjectName?: string;
  targetAgentName?: string;
  targetEngineType?: string;
  peerMessage?: string;
}

export function PeerApprovalPreview({
  locale,
  sourceProjectName,
  targetProjectName,
  targetAgentName,
  targetEngineType,
  peerMessage
}: PeerApprovalPreviewProps) {
  const zh = locale === 'zh-CN';
  const [expanded, setExpanded] = useState(false);

  return (
    <div data-testid="peer-approval-meta" className="flex flex-col gap-1.5">
      {(sourceProjectName || targetProjectName || targetAgentName) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--ink-secondary)]">
          {(sourceProjectName || targetProjectName) && (
            <span className="inline-flex items-center gap-1 truncate">
              <span>{sourceProjectName ?? (zh ? '当前项目' : 'Current')}</span>
              <span className="text-[var(--ink-muted)]" aria-hidden="true">
                →
              </span>
              <span className="font-medium text-[var(--ink-primary)]">
                {targetProjectName ?? (zh ? '跨项目' : 'Cross-project')}
              </span>
            </span>
          )}
          {targetAgentName && (
            <span className="inline-flex items-center gap-1 truncate text-[var(--ink-primary)]">
              {targetEngineType && (
                <EngineBrandIcon engine={targetEngineType} size={13} className="shrink-0" />
              )}
              <span className="truncate font-medium">{targetAgentName}</span>
            </span>
          )}
        </div>
      )}
      {peerMessage && (
        <div className="border-t border-[var(--edge-whisper)] pt-2">
          <div
            data-testid="peer-approval-message"
            className={`whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--ink-secondary)] ${
              expanded ? '' : 'line-clamp-3'
            }`}
          >
            {peerMessage}
          </div>
          {(peerMessage.length > 160 || peerMessage.includes('\n')) && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="mt-1 text-[11px] text-[var(--accent-ink)] hover:underline cursor-pointer"
            >
              {expanded ? (zh ? '收起' : 'Show less') : zh ? '展开全部' : 'Expand'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
