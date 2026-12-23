import { useCallback, useEffect, useState, type RefObject } from 'react';
import { GitFork, Quotes } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../../i18n';

export const MIN_SELECTION_NON_WHITESPACE_CHARS = 8;

export interface SelectionBubbleState {
  text: string;
  messageId: string;
  lastMessageId?: string;
  runId?: string;
  top: number;
  left: number;
}

export interface SelectionMicroBubbleProps {
  locale: EffectiveLocale;
  containerRef: RefObject<HTMLDivElement | null>;
  canFork: boolean;
  onQuoteSelection: (text: string, messageId: string) => void;
  onForkFromMessage: (
    messageId: string,
    meta?: { lastMessageId?: string; runId?: string }
  ) => void;
}

function findAssistantContainer(node: Node | null): HTMLElement | null {
  let current: Node | null = node;
  while (current) {
    if (current instanceof HTMLElement && current.hasAttribute('data-assistant-selectable-body')) {
      return current;
    }
    current = current.parentNode;
  }
  return null;
}

export function SelectionMicroBubble({
  locale,
  containerRef,
  canFork,
  onQuoteSelection,
  onForkFromMessage
}: SelectionMicroBubbleProps) {
  const zh = locale === 'zh-CN';
  const [bubble, setBubble] = useState<SelectionBubbleState | null>(null);

  const evaluateSelection = useCallback(() => {
    if (typeof window === 'undefined') return;
    const container = containerRef.current;
    const selection = window.getSelection();
    if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) {
      setBubble(null);
      return;
    }

    const rawText = selection.toString().trim();
    if (rawText.replace(/\s+/g, '').length < MIN_SELECTION_NON_WHITESPACE_CHARS) {
      setBubble(null);
      return;
    }

    const range = selection.getRangeAt(0);
    const startHost = findAssistantContainer(range.startContainer);
    const endHost = findAssistantContainer(range.endContainer);
    if (!startHost || !endHost || startHost !== endHost || !container.contains(startHost)) {
      setBubble(null);
      return;
    }

    const messageId = startHost.getAttribute('data-assistant-msg-id');
    if (!messageId) {
      setBubble(null);
      return;
    }
    const lastMessageId = startHost.getAttribute('data-assistant-last-msg-id') || undefined;
    const runId = startHost.getAttribute('data-assistant-run-id') || undefined;

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setBubble(null);
      return;
    }

    const pillHeight = 32;
    const pillHalfWidth = canFork ? 104 : 58;
    const clampedLeft = Math.max(
      pillHalfWidth + 12,
      Math.min(window.innerWidth - pillHalfWidth - 12, rect.left + rect.width / 2)
    );
    const preferredTop = rect.top - pillHeight - 8;
    const top = preferredTop >= 12 ? preferredTop : Math.min(window.innerHeight - pillHeight - 12, rect.bottom + 8);

    setBubble({
      text: rawText,
      messageId,
      ...(lastMessageId ? { lastMessageId } : {}),
      ...(runId ? { runId } : {}),
      top,
      left: clampedLeft
    });
  }, [canFork, containerRef]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onMouseUp = () => {
      window.requestAnimationFrame(evaluateSelection);
    };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setBubble(null);
      }
    };
    const onScroll = () => setBubble(null);
    const container = containerRef.current;

    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keyup', onMouseUp);
    document.addEventListener('selectionchange', onSelectionChange);
    container?.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keyup', onMouseUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      container?.removeEventListener('scroll', onScroll);
    };
  }, [containerRef, evaluateSelection]);

  if (!bubble) {
    return null;
  }

  const clearSelectionAndClose = () => {
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection clear errors in headless environments.
    }
    setBubble(null);
  };

  return (
    <div
      role="toolbar"
      aria-label={zh ? '选中文本快捷操作' : 'Selection actions'}
      data-testid="selection-micro-bubble"
      style={{
        position: 'fixed',
        top: `${Math.round(bubble.top)}px`,
        left: `${Math.round(bubble.left)}px`,
        transform: 'translateX(-50%)'
      }}
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      className="fg-quiet-enter z-40 inline-flex h-[32px] items-center gap-0.5 rounded-full border-t border-t-[var(--specular-top)] bg-[var(--surface-elevated)] px-1.5 ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-popover)]"
    >
      <button
        type="button"
        data-testid="selection-quote-btn"
        onClick={() => {
          onQuoteSelection(bubble.text, bubble.messageId);
          clearSelectionAndClose();
        }}
        className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
      >
        <Quotes size={12.5} weight="fill" className="text-[var(--accent-ink)]" aria-hidden="true" />
        <span>{zh ? '引用追问' : 'Quote'}</span>
      </button>

      {canFork && (
        <>
          <span aria-hidden="true" className="h-3.5 w-px bg-[var(--edge-whisper)]" />
          <button
            type="button"
            data-testid="selection-fork-btn"
            onClick={() => {
              onForkFromMessage(bubble.lastMessageId ?? bubble.messageId, {
                lastMessageId: bubble.lastMessageId,
                runId: bubble.runId
              });
              clearSelectionAndClose();
            }}
            className="inline-flex h-[24px] items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
          >
            <GitFork size={12.5} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
            <span>{zh ? '从此轮分叉' : 'Fork here'}</span>
          </button>
        </>
      )}
    </div>
  );
}
