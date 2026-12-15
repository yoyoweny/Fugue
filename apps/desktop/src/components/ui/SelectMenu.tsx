import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent
} from 'react';
import { createPortal } from 'react-dom';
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

interface PortalMenuLayout {
  style: CSSProperties;
}

const VIEWPORT_PADDING = 8;
const TRIGGER_GAP = 6;
const MAX_MENU_HEIGHT = 240;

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
  const [menuLayout, setMenuLayout] = useState<PortalMenuLayout | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const hasDescriptions = options.some((opt) => Boolean(opt.description));

  const computePortalLayout = useCallback((): PortalMenuLayout | null => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') {
      return null;
    }
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Close if trigger scrolled completely out of the viewport.
    if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
      return null;
    }

    const desiredWidth = compact ? Math.max(rect.width, 168) : rect.width;
    const width = Math.max(120, Math.min(desiredWidth, vw - VIEWPORT_PADDING * 2));

    let left = rect.left;
    if (left + width > vw - VIEWPORT_PADDING) {
      left = Math.max(VIEWPORT_PADDING, Math.min(rect.right - width, vw - width - VIEWPORT_PADDING));
    } else {
      left = Math.max(VIEWPORT_PADDING, left);
    }

    const rowHeight = hasDescriptions ? 52 : 36;
    const estimatedHeight = Math.min(MAX_MENU_HEIGHT, Math.max(44, options.length * rowHeight + 12));
    const spaceBelow = vh - rect.bottom - VIEWPORT_PADDING - TRIGGER_GAP;
    const spaceAbove = rect.top - VIEWPORT_PADDING - TRIGGER_GAP;
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

    if (openUpward) {
      return {
        style: {
          position: 'fixed',
          left,
          width,
          bottom: Math.max(VIEWPORT_PADDING, vh - rect.top + TRIGGER_GAP),
          maxHeight: Math.max(100, Math.min(MAX_MENU_HEIGHT, spaceAbove)),
          zIndex: 80
        }
      };
    }

    return {
      style: {
        position: 'fixed',
        left,
        width,
        top: Math.max(VIEWPORT_PADDING, rect.bottom + TRIGGER_GAP),
        maxHeight: Math.max(100, Math.min(MAX_MENU_HEIGHT, spaceBelow)),
        zIndex: 80
      }
    };
  }, [compact, hasDescriptions, options.length]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuLayout(null);
      return;
    }
    const layout = computePortalLayout();
    if (!layout) {
      setOpen(false);
      return;
    }
    setMenuLayout(layout);
  }, [open, computePortalLayout]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (rootRef.current?.contains(target) || menuRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleReposition = (event: Event) => {
      // Ignore scrolling inside the dropdown menu itself.
      if (event.type === 'scroll' && event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return;
      }
      const nextLayout = computePortalLayout();
      if (!nextLayout) {
        setOpen(false);
      } else {
        setMenuLayout(nextLayout);
      }
    };

    document.addEventListener('mousedown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', handleReposition, true);
    window.addEventListener('resize', handleReposition);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', handleReposition, true);
      window.removeEventListener('resize', handleReposition);
    };
  }, [open, computePortalLayout]);

  const openMenu = () => {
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
      const highlighted = options[highlightedIndex];
      if (open && highlighted) {
        event.preventDefault();
        commitOption(highlighted.value);
      }
    }
  };

  const triggerSurface =
    surface === 'nested'
      ? 'bg-[var(--surface-field-nested)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:ring-[var(--ink-muted)]'
      : 'bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-whisper)] hover:bg-[var(--surface-active)]';

  const portalMenu =
    open && menuLayout && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            data-fg-select-portal="true"
            style={menuLayout.style}
            className="fg-popover-menu pointer-events-auto overflow-y-auto p-1"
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
                  onMouseDown={(event) => event.preventDefault()}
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
                        className="text-[var(--accent-ink)]"
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body
        )
      : null;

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

      {portalMenu}
    </div>
  );
}
