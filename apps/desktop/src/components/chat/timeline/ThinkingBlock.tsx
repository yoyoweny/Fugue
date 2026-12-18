import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretDown, CaretRight } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../../i18n';

export interface ThinkingBlockProps {
  thinking: string;
  hasText: boolean;
  streaming: boolean;
  hasToolSteps?: boolean;
  isActivelyThinking?: boolean;
  defaultExpanded?: boolean;
  durationMs?: number;
  locale?: EffectiveLocale;
  summaryLabel?: string;
}

export function shouldThinkingBlockAutoOpen(params: {
  defaultExpanded?: boolean;
  streaming: boolean;
  hasText: boolean;
  hasToolSteps?: boolean;
  isActivelyThinking?: boolean;
}): boolean {
  if (params.defaultExpanded) {
    return true;
  }
  if (!params.streaming || params.hasText) {
    return false;
  }
  if (params.hasToolSteps) {
    return false;
  }
  return params.isActivelyThinking !== false;
}

function buildLiveThinkingPreview(thinking: string): string {
  const lines = thinking
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return '';
  }
  return lines.slice(0, 2).join('\n');
}

export function ThinkingBlock({
  thinking,
  hasText,
  streaming,
  hasToolSteps = false,
  isActivelyThinking = true,
  defaultExpanded = false,
  durationMs,
  locale = 'zh-CN',
  summaryLabel
}: ThinkingBlockProps) {
  const m = getMessages(locale);
  const autoOpen = shouldThinkingBlockAutoOpen({
    defaultExpanded,
    streaming,
    hasText,
    hasToolSteps,
    isActivelyThinking
  });
  const [open, setOpen] = useState<boolean>(() => autoOpen);
  const [userExpandedFull, setUserExpandedFull] = useState<boolean>(defaultExpanded);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) {
      return;
    }
    setOpen(autoOpen);
  }, [autoOpen]);

  const resolvedSeconds = useMemo(() => {
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
      return Math.max(1, Math.round(durationMs / 1000));
    }
    return Math.max(1, Math.round(thinking.length / 180));
  }, [durationMs, thinking.length]);

  const isLiveStreamingPreview = Boolean(
    open && streaming && isActivelyThinking && !hasText && !hasToolSteps && !userExpandedFull
  );

  const label =
    summaryLabel ??
    (streaming && isActivelyThinking && !hasText && !hasToolSteps
      ? m.chat.statusThinking
      : m.chat.thoughtForSeconds(resolvedSeconds));

  const livePreview = useMemo(
    () => (isLiveStreamingPreview ? buildLiveThinkingPreview(thinking) : ''),
    [isLiveStreamingPreview, thinking]
  );

  return (
    <div
      data-testid="thinking-block"
      data-thinking-collapsed={!open ? 'true' : 'false'}
      className="my-0.5"
    >
      <button
        type="button"
        data-testid="thinking-block-toggle"
        aria-expanded={open}
        onClick={() => {
          userToggledRef.current = true;
          if (isLiveStreamingPreview) {
            setUserExpandedFull(true);
            setOpen(true);
            return;
          }
          setOpen((prev) => {
            const next = !prev;
            setUserExpandedFull(next);
            return next;
          });
        }}
        className="inline-flex cursor-pointer items-center gap-1.5 select-none rounded-md py-0.5 text-[12.5px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] transition-colors"
      >
        {open ? (
          <CaretDown size={11} weight="bold" aria-hidden="true" />
        ) : (
          <CaretRight size={11} weight="bold" aria-hidden="true" />
        )}
        {streaming && isActivelyThinking && !hasText && !hasToolSteps && (
          <span className="fg-dot-pulse" aria-hidden="true" />
        )}
        <span>{label}</span>
      </button>

      {open &&
        (isLiveStreamingPreview ? (
          <div
            data-testid="thinking-live-preview"
            className="mt-1 ml-1.5 border-l-2 border-[var(--edge-subtle)] pl-3 text-[12px] leading-relaxed text-[var(--ink-muted)] line-clamp-2 whitespace-pre-wrap break-words"
          >
            {livePreview || thinking}
          </div>
        ) : (
          <pre
            data-testid="thinking-full-content"
            className="mt-1.5 ml-1.5 max-h-[240px] overflow-y-auto border-l-2 border-[var(--edge-whisper)] pl-3 whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[var(--ink-secondary)]"
          >
            {thinking}
          </pre>
        ))}
    </div>
  );
}
