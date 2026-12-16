import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import { CaretDown, Check } from '@phosphor-icons/react';

export interface SelectMenuOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: ReactNode;
  badge?: string;
  badgeTone?: 'default' | 'muted' | 'amber' | 'emerald';
  /** Optional flat section heading rendered above the first option in each contiguous group. */
  group?: string;
}

export interface SelectMenuFooterAction {
  label: string;
  icon?: ReactNode;
  onClick: () => void;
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
  /** Compact inline sizing for toolbar filters and composer selectors. */
  compact?: boolean;
  /** Optional leading icon rendered inside the trigger button. */
  leadingIcon?: ReactNode;
  /** Visual chrome of the trigger: standard tonal field or borderless ghost pill. */
  variant?: 'field' | 'ghost';
  /** Semantic emphasis tone for high-salience states (e.g. Full Auto autonomy). */
  tone?: 'default' | 'amber';
  /** Optional action row pinned below a quiet top divider inside the popover. */
  footerAction?: SelectMenuFooterAction;
}

interface PortalMenuLayout {
  style: CSSProperties;
}

const VIEWPORT_PADDING = 8;
const TRIGGER_GAP = 6;
const MAX_MENU_HEIGHT = 240;
const MAX_MENU_HEIGHT_GROUPED = 320;
const MAX_MENU_HEIGHT_WITH_FOOTER = 284;
const MAX_MENU_HEIGHT_GROUPED_WITH_FOOTER = 360;

export function SelectMenu<T extends string>({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  placeholder = '',
  surface = 'default',
  compact = false,
  leadingIcon,
  variant = 'field',
  tone = 'default',
  footerAction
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
  const hasGroups = options.some((opt) => Boolean(opt.group));
  const hasFooterAction = Boolean(footerAction);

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

    const desiredWidth = Math.max(rect.width, hasDescriptions ? 256 : hasGroups ? 264 : 180);
    const width = Math.max(120, Math.min(desiredWidth, vw - VIEWPORT_PADDING * 2));

    let left = rect.left;
    if (left + width > vw - VIEWPORT_PADDING) {
      left = Math.max(VIEWPORT_PADDING, Math.min(rect.right - width, vw - width - VIEWPORT_PADDING));
    } else {
      left = Math.max(VIEWPORT_PADDING, left);
    }

    const rowHeight = hasDescriptions ? 54 : 36;
    const footerHeight = hasFooterAction ? 41 : 0;
    const groupHeaderCount = hasGroups
      ? options.reduce((acc, opt, idx) => {
          const prevGroup = idx > 0 ? options[idx - 1]?.group : undefined;
          return opt.group && opt.group !== prevGroup ? acc + 1 : acc;
        }, 0)
      : 0;
    const maxMenuHeight = hasGroups
      ? hasFooterAction
        ? MAX_MENU_HEIGHT_GROUPED_WITH_FOOTER
        : MAX_MENU_HEIGHT_GROUPED
      : hasFooterAction
        ? MAX_MENU_HEIGHT_WITH_FOOTER
        : MAX_MENU_HEIGHT;
    const estimatedHeight = Math.min(
      maxMenuHeight,
      Math.max(44, options.length * rowHeight + groupHeaderCount * 28 + 12 + footerHeight)
    );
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
          maxHeight: Math.max(112, Math.min(maxMenuHeight, spaceAbove)),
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
        maxHeight: Math.max(112, Math.min(maxMenuHeight, spaceBelow)),
        zIndex: 80
      }
    };
  }, [hasDescriptions, hasFooterAction, hasGroups, options]);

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
      } else if (options.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % options.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else if (options.length > 0) {
        setHighlightedIndex((prev) => (prev - 1 + options.length) % options.length);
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
    variant === 'ghost'
      ? tone === 'amber'
        ? `${
            open ? 'bg-[var(--surface-active)]' : 'bg-transparent hover:bg-[var(--surface-hover)]'
          } text-[var(--tone-amber)] font-medium`
        : `${
            open ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]' : 'bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
          }`
      : tone === 'amber'
        ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)] ring-1 ring-inset ring-[var(--tone-amber-ring)]'
        : surface === 'nested'
          ? 'bg-[var(--surface-field-nested)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:ring-[var(--ink-muted)]'
          : 'bg-[var(--surface-field)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] hover:bg-[var(--surface-active)]';

  const portalMenu =
    open && menuLayout && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            data-fg-select-portal="true"
            style={menuLayout.style}
            className="fg-popover-menu pointer-events-auto flex flex-col overflow-hidden p-1"
          >
            <div
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              {options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightedIndex;
                const prevGroup = idx > 0 ? options[idx - 1]?.group : undefined;
                const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
                const showGroupDivider = showGroupHeader && idx > 0;
                const badgeToneClass =
                  opt.badgeTone === 'amber'
                    ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
                    : opt.badgeTone === 'emerald'
                      ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
                      : opt.badgeTone === 'muted'
                        ? 'bg-[var(--surface-field)] text-[var(--ink-muted)]'
                        : 'bg-[var(--accent-soft)] text-[var(--accent-ink)]';
                return (
                  <div key={opt.value} role="presentation">
                    {showGroupDivider && (
                      <div
                        aria-hidden="true"
                        className="my-1 h-px bg-[var(--edge-whisper)]"
                      />
                    )}
                    {showGroupHeader && (
                      <div
                        role="presentation"
                        data-select-group-header={opt.group}
                        className="select-none px-2.5 pt-2 pb-1 text-[10.5px] font-medium text-[var(--ink-muted)]"
                      >
                        {opt.group}
                      </div>
                    )}
                    <button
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
                      <div className="min-w-0 flex-1 flex items-start gap-2">
                        {opt.icon && (
                          <span className="mt-0.5 inline-flex shrink-0 items-center">
                            {opt.icon}
                          </span>
                        )}
                        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`truncate text-[12.5px] leading-snug ${
                                isSelected ? 'font-medium text-[var(--ink-primary)]' : 'font-normal'
                              }`}
                            >
                              {opt.label}
                            </span>
                            {opt.badge && (
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${badgeToneClass}`}
                              >
                                {opt.badge}
                              </span>
                            )}
                          </span>
                          {opt.description && (
                            <span className="text-[11px] leading-snug text-[var(--ink-muted)]">
                              {opt.description}
                            </span>
                          )}
                        </div>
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
                  </div>
                );
              })}
            </div>

            {footerAction && (
              <div className="mt-1 shrink-0 border-t border-[var(--edge-whisper)] pt-1">
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setOpen(false);
                    footerAction.onClick();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {footerAction.icon && (
                    <span className="inline-flex shrink-0 items-center text-[var(--ink-muted)]">
                      {footerAction.icon}
                    </span>
                  )}
                  <span className="min-w-0 truncate">{footerAction.label}</span>
                </button>
              </div>
            )}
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
        className={`flex items-center justify-between rounded-lg text-left transition-all cursor-pointer ${
          compact ? 'min-w-0 gap-1.5 px-2.5 py-1 text-[12px]' : 'w-full gap-2 px-3 py-2 text-[12.5px]'
        } ${triggerSurface}`}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {leadingIcon && (
            <span className="inline-flex shrink-0 items-center">{leadingIcon}</span>
          )}
          <span className="min-w-0 truncate">
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        <CaretDown
          size={12}
          weight="bold"
          aria-hidden="true"
          className={`shrink-0 transition-transform duration-150 ${
            tone === 'amber' ? 'text-[var(--tone-amber)] opacity-80' : 'text-[var(--ink-muted)]'
          } ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {portalMenu}
    </div>
  );
}
