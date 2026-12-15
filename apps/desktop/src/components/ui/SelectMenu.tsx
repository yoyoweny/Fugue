import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CaretDown, Check } from '@phosphor-icons/react';

export interface SelectMenuOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

export interface SelectMenuProps<T extends string> {
  id?: string;
  ariaLabel: string;
  value: T;
  options: readonly SelectMenuOption<T>[];
  onChange: (nextValue: T) => void;
  placeholder?: string;
  /** Use recessed nested-modal field styling when rendered inside a nested dialog. */
  surface?: 'default' | 'nested';
  /** Compact inline sizing for toolbar filters. */
  compact?: boolean;
}

export function SelectMenu<T extends string>({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  placeholder = '',
  surface = 'default',
  compact = false
}: SelectMenuProps<T>) {
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  const openMenu = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const estimatedHeight = Math.min(248, options.length * 52 + 12);
      // Respect the tightest clipping boundary (either viewport or an enclosing scroll container).
      let bottomBound = window.innerHeight;
      let topBound = 0;
      let node: HTMLElement | null = triggerRef.current.parentElement;
      while (node) {
        const style = window.getComputedStyle(node);
        if (/(auto|scroll|hidden)/.test(style.overflowY)) {
          const parentRect = node.getBoundingClientRect();
          bottomBound = Math.min(bottomBound, parentRect.bottom);
          topBound = Math.max(topBound, parentRect.top);
        }
        node = node.parentElement;
      }
      const spaceBelow = bottomBound - rect.bottom;
      const spaceAbove = rect.top - topBound;
      setOpenUpward(spaceBelow < estimatedHeight && spaceAbove > spaceBelow);
    }
    setHighlightedIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };

  const handleToggle = () => {
    if (open) {
      setOpen(false);
    } else {
      openMenu();
    }
  };

  const commitOption = (nextValue: T) => {
    onChange(nextValue);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        setHighlightedIndex((prev) => (prev + 1) % Math.max(1, options.length));
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        setHighlightedIndex((prev) => (prev - 1 + options.length) % Math.max(1, options.length));
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (open && options[highlightedIndex]) {
        event.preventDefault();
        commitOption(options[highlightedIndex].value);
      }
    }
  };

  const triggerSurface =
    surface === 'nested'
      ? 'bg-[var(--surface-field-nested)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:ring-[var(--ink-muted)]'
      : 'bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-whisper)] hover:bg-[var(--surface-active)]';

  return (
    <div ref={rootRef} className={`relative ${compact ? 'inline-block' : 'w-full'}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
        className={`flex items-center justify-between gap-2 rounded-lg text-left text-[12.5px] text-[var(--ink-primary)] transition-all cursor-pointer ${
          compact ? 'px-3 py-1.5 min-w-[120px]' : 'w-full px-3 py-2'
        } ${triggerSurface}`}
      >
        <span className="min-w-0 truncate">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <CaretDown
          size={12}
          weight="bold"
          aria-hidden="true"
          className={`shrink-0 text-[var(--ink-muted)] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`fg-popover-menu absolute left-0 right-0 z-[75] max-h-[240px] overflow-y-auto p-1 ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } ${compact ? 'min-w-[168px]' : ''}`}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isHighlighted = idx === highlightedIndex;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setHighlightedIndex(idx)}
                onClick={() => commitOption(opt.value)}
                className={`flex w-full items-start justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                  isHighlighted
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                  <span
                    className={`truncate text-[12.5px] leading-snug ${
                      isSelected ? 'font-medium text-[var(--ink-primary)]' : 'font-normal'
                    }`}
                  >
                    {opt.label}
                  </span>
                  {opt.description && (
                    <span className="text-[11px] leading-snug text-[var(--ink-muted)]">
                      {opt.description}
                    </span>
                  )}
                </div>
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                  {isSelected && (
                    <Check
                      size={13}
                      weight="bold"
                      aria-hidden="true"
                      className="text-[var(--accent)]"
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
