import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { getMessages, type EffectiveLocale } from '../i18n';

export interface TurnMinimapEntry {
  msgId: string;
  index: number;
  text: string;
  createdAt: number;
}

export interface TurnMinimapProps {
  locale: EffectiveLocale;
  title: string;
  turns: readonly TurnMinimapEntry[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  stageWrapperRef: RefObject<HTMLDivElement | null>;
}

const MAX_VISIBLE_DOTS = 28;
const POPOVER_CLOSE_DELAY_MS = 160;

function formatShortTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

function summarizePromptLine(raw: string, fallback: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length > 0 ? collapsed : fallback;
}

export const TurnMinimap = memo(function TurnMinimap({
  locale,
  title,
  turns,
  scrollContainerRef,
  stageWrapperRef
}: TurnMinimapProps) {
  const m = getMessages(locale);
  const [stageWidth, setStageWidth] = useState<number>(960);
  const [activeIndex, setActiveIndex] = useState<number>(() => Math.max(0, turns.length - 1));
  const [popoverOpen, setPopoverOpen] = useState(false);

  const closeTimerRef = useRef<number | null>(null);
  const activeRowRef = useRef<HTMLButtonElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const turnsLenRef = useRef(turns.length);
  turnsLenRef.current = turns.length;

  // Keep active index clamped when switching conversations or appending turns
  useEffect(() => {
    setActiveIndex((prev) => {
      if (turns.length === 0) {
        return 0;
      }
      if (prev >= turns.length) {
        return turns.length - 1;
      }
      return prev;
    });
  }, [turns.length]);

  // Lightweight ResizeObserver on stage wrapper (fires only on resize, never on scroll)
  useEffect(() => {
    const el = stageWrapperRef.current;
    if (!el) {
      return;
    }
    const updateWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) {
        setStageWidth(next);
      }
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stageWrapperRef]);

  // Zero-jank IntersectionObserver tracking active turn without scroll-event setState
  const turnsSignature = useMemo(
    () => turns.map((t) => t.msgId).join('|'),
    [turns]
  );

  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root || turns.length < 2 || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const targets = Array.from(root.querySelectorAll<HTMLElement>('[data-turn-msg-id]'));
    if (targets.length === 0) {
      return;
    }

    const bottomSentinel = root.querySelector<HTMLElement>('[data-chat-scroll-end="true"]');
    let bottomVisible = false;

    const syncActiveIndex = (observerAnchorBottom?: number) => {
      const lastTurnIdx = turnsLenRef.current - 1;
      if (lastTurnIdx <= 0) {
        setActiveIndex(0);
        return;
      }

      const maxScrollTop = root.scrollHeight - root.clientHeight;
      if (maxScrollTop <= 4) {
        setActiveIndex(lastTurnIdx);
        return;
      }

      const distToBottom = maxScrollTop - root.scrollTop;
      if (distToBottom <= 4) {
        setActiveIndex(lastTurnIdx);
        return;
      }

      if (root.scrollTop <= 4) {
        setActiveIndex(0);
        return;
      }

      if (bottomVisible || (!bottomSentinel && distToBottom <= 24)) {
        setActiveIndex(lastTurnIdx);
        return;
      }

      const rootRect = root.getBoundingClientRect();
      if (rootRect.height <= 0) {
        return;
      }

      const anchorY =
        typeof observerAnchorBottom === 'number' && Number.isFinite(observerAnchorBottom)
          ? observerAnchorBottom
          : rootRect.top + rootRect.height * 0.12;

      let nextActive = 0;
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i]!;
        const rect = target.getBoundingClientRect();
        if (rect.top < anchorY) {
          const idxAttr = target.dataset.turnIndex;
          const parsed = idxAttr !== undefined ? Number.parseInt(idxAttr, 10) : i;
          nextActive = Number.isFinite(parsed) ? parsed : i;
        } else {
          break;
        }
      }

      setActiveIndex(nextActive);
    };

    // Observes the top 12% reading band (no top dead zone: scroll-mt-5 lands at +20px inside the band)
    const anchorObserver = new IntersectionObserver(
      (entries) => {
        const anchorBottom = entries[0]?.rootBounds?.bottom;
        syncActiveIndex(anchorBottom);
      },
      {
        root,
        rootMargin: '0px 0px -88% 0px',
        threshold: [0, 1]
      }
    );

    for (const target of targets) {
      anchorObserver.observe(target);
    }

    // Observes the bottom sentinel so reaching/leaving the end of the thread always updates activeIndex
    let bottomObserver: IntersectionObserver | null = null;
    if (bottomSentinel) {
      bottomObserver = new IntersectionObserver(
        (entries) => {
          const latest = entries[entries.length - 1];
          if (latest) {
            bottomVisible = latest.isIntersecting;
          }
          syncActiveIndex();
        },
        {
          root,
          rootMargin: '0px',
          threshold: 0
        }
      );
      bottomObserver.observe(bottomSentinel);
    }

    return () => {
      anchorObserver.disconnect();
      bottomObserver?.disconnect();
    };
  }, [scrollContainerRef, turns.length, turnsSignature]);

  // Clear grace timer on unmount
  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  // Scroll active row into view whenever popover opens
  useEffect(() => {
    if (!popoverOpen) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      activeRowRef.current?.scrollIntoView?.({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [popoverOpen]);

  // Close popover on Escape
  useEffect(() => {
    if (!popoverOpen) {
      return;
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPopoverOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [popoverOpen]);

  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelScheduledClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setPopoverOpen(false);
    }, POPOVER_CLOSE_DELAY_MS);
  }, [cancelScheduledClose]);

  const jumpToTurn = useCallback(
    (entry: TurnMinimapEntry) => {
      const container = scrollContainerRef.current;
      if (!container) {
        return;
      }
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(entry.msgId)
          : entry.msgId.replace(/["\\]/g, '\\$&');
      const target = container.querySelector<HTMLElement>(
        `[data-turn-msg-id="${escapedId}"]`
      );
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setActiveIndex(entry.index);
      setPopoverOpen(false);
    },
    [scrollContainerRef]
  );

  // Window dot rail to <= 28 dots centered on active turn for ultra-long chats
  const visibleDots = useMemo(() => {
    if (turns.length <= MAX_VISIBLE_DOTS) {
      return turns;
    }
    const half = Math.floor(MAX_VISIBLE_DOTS / 2);
    const maxStart = Math.max(0, turns.length - MAX_VISIBLE_DOTS);
    const start = Math.max(0, Math.min(maxStart, activeIndex - half));
    return turns.slice(start, start + MAX_VISIBLE_DOTS);
  }, [turns, activeIndex]);

  if (turns.length < 2 || stageWidth < 560) {
    return null;
  }

  const isDense = turns.length > 16;
  const isCompactGutter = stageWidth < 820;
  const firstTurn = turns[0]!;
  const lastTurn = turns[turns.length - 1]!;
  const firstTime = formatShortTime(firstTurn.createdAt);
  const lastTime = formatShortTime(lastTurn.createdAt);
  const timeRange = firstTime === lastTime ? firstTime : `${firstTime} – ${lastTime}`;

  return (
    <div
      ref={rootRef}
      data-turn-minimap="true"
      onMouseEnter={() => {
        cancelScheduledClose();
        setPopoverOpen(true);
      }}
      onMouseLeave={scheduleClose}
      onFocus={() => {
        cancelScheduledClose();
        setPopoverOpen(true);
      }}
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null)) {
          scheduleClose();
        }
      }}
      className={`group/minimap absolute top-1/2 z-20 -translate-y-1/2 flex items-center select-none ${
        isCompactGutter ? 'left-1.5' : 'left-3'
      }`}
    >
      {/* Bare Vertical Dot Rail (Zero Box Chrome at Rest) */}
      <nav
        aria-label={m.chat.turnMinimapLabel}
        className={`flex flex-col items-center py-2.5 ${
          isCompactGutter ? 'w-4 px-1' : 'w-6 px-2'
        } ${isDense ? 'gap-[4px]' : 'gap-[7px]'}`}
      >
        {visibleDots.map((turn) => {
          const isActive = turn.index === activeIndex;
          return (
            <button
              key={turn.msgId}
              type="button"
              aria-label={m.chat.jumpToTurn(turn.index + 1)}
              aria-current={isActive ? 'location' : undefined}
              onClick={() => jumpToTurn(turn)}
              className="flex items-center justify-center p-0.5 focus-visible:outline-none cursor-pointer"
            >
              <span
                className={`block rounded-full transition-all duration-150 ${
                  isActive
                    ? 'h-[10px] w-[4px] bg-[var(--ink-primary)] opacity-100'
                    : isDense
                      ? 'h-[3.5px] w-[3.5px] bg-[var(--ink-muted)] opacity-40 group-hover/minimap:opacity-70'
                      : 'h-[4px] w-[4px] bg-[var(--ink-muted)] opacity-40 group-hover/minimap:opacity-70'
                }`}
              />
            </button>
          );
        })}
      </nav>

      {/* Hover Quick-Jump Popover (Bridged with pl-2 so diagonal pointer motion never flickers) */}
      {popoverOpen && (
        <div
          className="pl-2"
          onMouseEnter={cancelScheduledClose}
          onMouseLeave={scheduleClose}
        >
          <div
            role="region"
            aria-label={m.chat.turnMinimapLabel}
            className="fg-popover-menu flex w-[280px] max-h-[min(360px,calc(100vh-180px))] flex-col overflow-hidden ring-1 ring-inset ring-[var(--edge-subtle)]"
          >
            {/* Header */}
            <div className="shrink-0 border-b border-[var(--edge-whisper)] px-3.5 pt-3 pb-2.5">
              <div className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                {title}
              </div>
              <div className="mt-0.5 text-[11px] tabular-nums text-[var(--ink-muted)]">
                {timeRange} · {m.chat.turnCount(turns.length)}
              </div>
            </div>

            {/* Flat Clickable Turn Jump List (Zero Nested Boxes) */}
            <div className="fg-no-scrollbar fg-scroll-contain min-h-0 flex-1 overflow-y-auto p-1.5 flex flex-col gap-0.5">
              {turns.map((turn) => {
                const isActive = turn.index === activeIndex;
                return (
                  <button
                    key={turn.msgId}
                    ref={isActive ? activeRowRef : undefined}
                    type="button"
                    aria-current={isActive ? 'location' : undefined}
                    onClick={() => jumpToTurn(turn)}
                    className={`flex w-full items-baseline gap-2.5 rounded-[7px] px-2 py-1.5 text-left transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span
                      className={`w-[34px] shrink-0 font-mono text-[11px] tabular-nums ${
                        isActive ? 'text-[var(--ink-secondary)]' : 'text-[var(--ink-muted)]'
                      }`}
                    >
                      {formatShortTime(turn.createdAt)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12.5px] leading-[1.35]">
                      {summarizePromptLine(turn.text, m.chat.emptyPromptFallback)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
