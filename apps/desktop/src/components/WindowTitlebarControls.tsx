import { useEffect, useState } from 'react';
import { CopySimple, Minus, Square, X } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../i18n';
import {
  isWindowsDesktopShell,
  listenWindowMaximizedChanged,
  windowClose,
  windowIsMaximized,
  windowMinimize,
  windowToggleMaximize
} from '../services/desktop-bridge';

export interface WindowTitlebarControlsProps {
  locale?: EffectiveLocale;
  /** Optional override for deterministic UI testing outside Windows Electron. */
  forceVisible?: boolean;
}

/**
 * Monochrome Studio native frameless titlebar controls rendered strictly on Windows Electron
 * (`titleBarStyle: 'hidden'`). Flush top-right `38x40px` buttons matching dark/light themes
 * with zero clumsy native OS frame chrome.
 */
export function WindowTitlebarControls({
  locale = 'zh-CN',
  forceVisible = false
}: WindowTitlebarControlsProps) {
  const visible = forceVisible || isWindowsDesktopShell();
  const zh = locale === 'zh-CN';
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!visible) {
      return;
    }
    let mounted = true;
    void windowIsMaximized()
      .then((isMax) => {
        if (mounted) {
          setMaximized(isMax);
        }
      })
      .catch(() => undefined);

    const off = listenWindowMaximizedChanged((isMax) => {
      if (mounted) {
        setMaximized(isMax);
      }
    });
    return () => {
      mounted = false;
      off();
    };
  }, [visible]);

  if (!visible) {
    return null;
  }

  return (
    <div
      data-testid="windows-titlebar-controls"
      className="fg-no-drag fixed top-0 right-0 z-[45] flex h-[40px] items-stretch select-none"
    >
      <button
        type="button"
        aria-label={zh ? '最小化' : 'Minimize'}
        title={zh ? '最小化' : 'Minimize'}
        onClick={() => void windowMinimize().catch(() => undefined)}
        className="inline-flex h-[40px] w-[38px] items-center justify-center text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
      >
        <Minus size={14} weight="regular" aria-hidden="true" />
      </button>

      <button
        type="button"
        aria-label={
          maximized
            ? zh
              ? '还原窗口'
              : 'Restore'
            : zh
              ? '最大化'
              : 'Maximize'
        }
        title={
          maximized
            ? zh
              ? '还原窗口'
              : 'Restore'
            : zh
              ? '最大化'
              : 'Maximize'
        }
        onClick={() =>
          void windowToggleMaximize()
            .then((next) => setMaximized(next))
            .catch(() => undefined)
        }
        className="inline-flex h-[40px] w-[38px] items-center justify-center text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
      >
        {maximized ? (
          <CopySimple size={13} weight="regular" aria-hidden="true" />
        ) : (
          <Square size={12.5} weight="regular" aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        aria-label={zh ? '关闭' : 'Close'}
        title={zh ? '关闭' : 'Close'}
        onClick={() => void windowClose().catch(() => undefined)}
        className="inline-flex h-[40px] w-[38px] items-center justify-center text-[var(--ink-secondary)] hover:bg-[#c42b1c] hover:text-white transition-colors cursor-pointer"
      >
        <X size={14} weight="regular" aria-hidden="true" />
      </button>
    </div>
  );
}
