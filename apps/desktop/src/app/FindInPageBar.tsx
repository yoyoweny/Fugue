import type { RefObject } from 'react';
import { CaretDown, CaretUp, X } from '@phosphor-icons/react';
import type { Messages } from '../i18n';

export interface FindInPageBarProps {
  open: boolean;
  query: string;
  matches: { active: number; total: number };
  inputRef: RefObject<HTMLInputElement | null>;
  m: Messages;
  onQueryChange: (next: string) => void;
  onStepMatch: (forward: boolean) => void;
  onClose: () => void;
}

/**
 * Floating 284px top-right in-conversation Find bar (Cmd/Ctrl+F, §6).
 * Never compresses or reflows conversation layout.
 */
export function FindInPageBar({
  open,
  query,
  matches,
  inputRef,
  m,
  onQueryChange,
  onStepMatch,
  onClose
}: FindInPageBarProps) {
  if (!open) {
    return null;
  }

  return (
    <div
      data-find-bar="true"
      role="search"
      aria-label={m.chat.findInChatPlaceholder}
      className="fg-popover-menu absolute top-[46px] right-4 z-30 flex w-[284px] items-center gap-1.5 px-2.5 py-1.5 ring-1 ring-inset ring-[var(--edge-subtle)]"
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        placeholder={m.chat.findInChatPlaceholder}
        aria-label={m.chat.findInChatPlaceholder}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            onStepMatch(!e.shiftKey);
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
      />
      {query.trim().length > 0 && (
        <span
          data-testid="find-match-counter"
          className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]"
        >
          {matches.total > 0 ? `${matches.active}/${matches.total}` : '0/0'}
        </span>
      )}
      <button
        type="button"
        disabled={!query.trim()}
        aria-label={m.chat.findPrevious}
        title={m.chat.findPrevious}
        onClick={() => onStepMatch(false)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
      >
        <CaretUp size={13} weight="bold" aria-hidden="true" />
      </button>
      <button
        type="button"
        disabled={!query.trim()}
        aria-label={m.chat.findNext}
        title={m.chat.findNext}
        onClick={() => onStepMatch(true)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
      >
        <CaretDown size={13} weight="bold" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={m.common.close}
        title={m.common.close}
        onClick={onClose}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
      >
        <X size={13} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}
