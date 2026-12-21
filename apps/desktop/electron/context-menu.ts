import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

export const MAX_CONTEXT_MENU_ITEMS = 32;
const MAX_ITEM_ID_LENGTH = 80;
const MAX_ITEM_LABEL_LENGTH = 120;

export interface NativeContextMenuItemInput {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator';
  enabled?: boolean;
}

export interface NativeContextMenuPopupParams {
  items: readonly NativeContextMenuItemInput[];
  x?: number;
  y?: number;
}

export type SanitizedContextMenuItem =
  | { type: 'separator' }
  | {
      type: 'normal';
      id: string;
      label: string;
      enabled: boolean;
    };

export interface NativeMenuLike {
  popup(options?: {
    window?: BrowserWindow;
    x?: number;
    y?: number;
    callback?: () => void;
  }): void;
}

export interface NativeMenuFactoryLike {
  buildFromTemplate(template: MenuItemConstructorOptions[]): NativeMenuLike;
}

export interface PopupNativeContextMenuDeps {
  menuFactory?: NativeMenuFactoryLike;
  closeSettleDelayMs?: number;
}

function stripControlChars(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

function sanitizeCoord(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return undefined;
  }
  return Math.max(0, Math.round(raw));
}

/**
 * Strictly validates and sanitizes renderer-supplied context menu entries before constructing
 * a native Electron `Menu`. Never forwards arbitrary Electron menu fields (`role`, `submenu`,
 * `accelerator`, or callbacks) from the untrusted renderer process.
 */
export function sanitizeContextMenuItems(rawItems: unknown): SanitizedContextMenuItem[] {
  if (!Array.isArray(rawItems)) {
    return [];
  }

  const normalized: SanitizedContextMenuItem[] = [];
  for (const entry of rawItems) {
    if (normalized.length >= MAX_CONTEXT_MENU_ITEMS) {
      break;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    if (rec.type === 'separator') {
      if (normalized.length > 0 && normalized[normalized.length - 1]?.type !== 'separator') {
        normalized.push({ type: 'separator' });
      }
      continue;
    }
    if (rec.type !== undefined && rec.type !== 'normal') {
      continue;
    }

    const id = typeof rec.id === 'string' ? stripControlChars(rec.id) : '';
    const label = typeof rec.label === 'string' ? stripControlChars(rec.label) : '';
    if (!id || id.length > MAX_ITEM_ID_LENGTH || !label || label.length > MAX_ITEM_LABEL_LENGTH) {
      continue;
    }

    normalized.push({
      type: 'normal',
      id,
      label,
      enabled: rec.enabled !== false
    });
  }

  while (normalized.length > 0 && normalized[normalized.length - 1]?.type === 'separator') {
    normalized.pop();
  }

  return normalized;
}

/**
 * Displays a native OS context menu anchored to `win` (rendered above native `WebContentsView`
 * layers with zero DOM occlusion) and resolves to the clicked item's `id` or `null` when dismissed.
 */
export function popupNativeContextMenu(
  win: BrowserWindow | null,
  rawParams: unknown,
  deps: PopupNativeContextMenuDeps = {}
): Promise<string | null> {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    return Promise.resolve(null);
  }

  const params =
    rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
      ? (rawParams as Record<string, unknown>)
      : null;
  const items = sanitizeContextMenuItems(params?.items);
  if (items.length === 0) {
    return Promise.resolve(null);
  }

  const x = sanitizeCoord(params?.x);
  const y = sanitizeCoord(params?.y);
  const menuFactory = deps.menuFactory ?? Menu;
  const closeSettleDelayMs =
    typeof deps.closeSettleDelayMs === 'number' && deps.closeSettleDelayMs >= 0
      ? deps.closeSettleDelayMs
      : 25;

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let selectedId: string | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (value: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      if (closeTimer !== null) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      resolve(value);
    };

    const template: MenuItemConstructorOptions[] = items.map((item) => {
      if (item.type === 'separator') {
        return { type: 'separator' };
      }
      return {
        label: item.label,
        enabled: item.enabled,
        click: () => {
          selectedId = item.id;
          finish(item.id);
        }
      };
    });

    try {
      const menu = menuFactory.buildFromTemplate(template);
      menu.popup({
        window: win,
        ...(x !== undefined && y !== undefined ? { x, y } : {}),
        callback: () => {
          if (selectedId !== null) {
            finish(selectedId);
            return;
          }
          // Electron may invoke `callback` right before `item.click` on macOS/Windows;
          // defer null settlement briefly so an immediate `click` always wins.
          closeTimer = setTimeout(() => {
            closeTimer = null;
            finish(selectedId);
          }, closeSettleDelayMs);
        }
      });
    } catch {
      finish(null);
    }
  });
}
