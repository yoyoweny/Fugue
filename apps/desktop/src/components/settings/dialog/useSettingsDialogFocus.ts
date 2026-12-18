import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface UseSettingsDialogFocusOptions {
  open: boolean;
  dialogRef: RefObject<HTMLDivElement | null>;
  hasEditingModel: boolean;
  onDismissEditingModel: () => void;
  onClose: () => void;
}

export function useSettingsDialogFocus({
  open,
  dialogRef,
  hasEditingModel,
  onDismissEditingModel,
  onClose
}: UseSettingsDialogFocusOptions) {
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const frameId = window.requestAnimationFrame(() => {
      const container = dialogRef.current;
      if (!container || container.contains(document.activeElement)) {
        return;
      }
      const firstFocusable = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (firstFocusable ?? container).focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) {
        return;
      }
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        if (hasEditingModel) {
          onDismissEditingModel();
        } else {
          onClose();
        }
        return;
      }

      if (event.key === 'Tab') {
        const container = dialogRef.current;
        if (!container) {
          return;
        }
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.closest('[data-fg-select-portal="true"]')) {
          return;
        }
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null && !el.hasAttribute('aria-hidden'));
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!activeEl || !container.contains(activeEl)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        } else if (event.shiftKey && activeEl === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && activeEl === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, dialogRef, hasEditingModel, onDismissEditingModel, onClose]);
}
