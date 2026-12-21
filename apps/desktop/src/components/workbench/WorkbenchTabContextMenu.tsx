import { useEffect, useRef, type RefObject } from 'react';
import type { DesktopContextMenuItem } from '../../services/desktop-bridge';
import type { FallbackTabContextMenuState } from './workbench-tab-menu';

export interface WorkbenchTabContextMenuProps {
  menu: FallbackTabContextMenuState;
  onSelect: (actionId: string) => void;
  onClose: () => void;
}

export interface WorkbenchTabContextMenuSurfaceProps {
  menu: FallbackTabContextMenuState;
  menuRef?: RefObject<HTMLDivElement | null>;
  onSelect: (actionId: string) => void;
}

const MENU_ESTIMATED_WIDTH = 188;
const MENU_ESTIMATED_ITEM_HEIGHT = 30;
const MENU_VIEWPORT_PADDING = 8;

function clampMenuPosition(
  x: number,
  y: number,
  items: readonly DesktopContextMenuItem[]
): { left: number; top: number } {
  const estimatedHeight = items.reduce(
    (sum, item) => sum + (item.type === 'separator' ? 9 : MENU_ESTIMATED_ITEM_HEIGHT),
    10
  );
  if (typeof window === 'undefined') {
    return { left: Math.max(MENU_VIEWPORT_PADDING, x), top: Math.max(MENU_VIEWPORT_PADDING, y) };
  }
  const maxLeft = Math.max(MENU_VIEWPORT_PADDING, window.innerWidth - MENU_ESTIMATED_WIDTH - MENU_VIEWPORT_PADDING);
  const maxTop = Math.max(MENU_VIEWPORT_PADDING, window.innerHeight - estimatedHeight - MENU_VIEWPORT_PADDING);
  return {
    left: Math.min(Math.max(MENU_VIEWPORT_PADDING, Math.round(x)), maxLeft),
    top: Math.min(Math.max(MENU_VIEWPORT_PADDING, Math.round(y)), maxTop)
  };
}

export function WorkbenchTabContextMenuSurface({
  menu,
  menuRef,
  onSelect
}: WorkbenchTabContextMenuSurfaceProps) {
  const pos = clampMenuPosition(menu.x, menu.y, menu.items);

  return (
    <div
      ref={menuRef}
      role="menu"
      data-testid="workbench-tab-context-menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 min-w-[180px] rounded-xl border border-[var(--edge-subtle)] bg-[var(--surface-overlay,var(--surface-card))] py-1 shadow-[0_12px_32px_rgba(0,0,0,0.22)]"
    >
      {menu.items.map((item, idx) => {
        if (item.type === 'separator') {
          return (
            <div
              key={`sep-${idx}`}
              role="separator"
              className="my-1 h-[1px] bg-[var(--edge-whisper)]"
            />
          );
        }
        const disabled = item.enabled === false;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            data-menu-action={item.id}
            disabled={disabled}
            onClick={() => {
              if (disabled) {
                return;
              }
              onSelect(item.id);
            }}
            className={`flex w-full items-center px-3 py-1.5 text-left text-[12.5px] transition-colors ${
              disabled
                ? 'cursor-not-allowed text-[var(--ink-muted)] opacity-45'
                : 'cursor-pointer text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Lightweight Warm Atelier floating fallback context menu used outside Electron
 * (browser preview / unit tests). Inside Electron desktop builds, `menu:popupContextMenu`
 * renders a native OS menu directly above `WebContentsView` instead.
 */
export function WorkbenchTabContextMenu({
  menu,
  onSelect,
  onClose
}: WorkbenchTabContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent | MouseEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    const handleDismiss = () => onClose();

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleDismiss);
    window.addEventListener('resize', handleDismiss);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleDismiss);
      window.removeEventListener('resize', handleDismiss);
    };
  }, [onClose]);

  return <WorkbenchTabContextMenuSurface menu={menu} menuRef={menuRef} onSelect={onSelect} />;
}
