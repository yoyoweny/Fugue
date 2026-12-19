import * as Dialog from '@radix-ui/react-dialog';
import { X } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

export interface DialogShellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  closeLabel: string;
  size?: 'sm' | 'md' | 'wide';
  /** Visual stacking layer: `'nested'` elevates above base dialogs with its own dimmed scrim and brighter surface. */
  layer?: 'base' | 'nested';
  /** Hide default header when the dialog renders its own integrated two-pane chrome (e.g. Settings). */
  hideHeader?: boolean;
  headerExtra?: ReactNode;
  contentClassName?: string;
  children: ReactNode;
}

const SIZE_CLASSES: Record<NonNullable<DialogShellProps['size']>, string> = {
  sm: 'w-[min(460px,calc(100vw-32px))] max-h-[min(84dvh,640px)]',
  md: 'w-[min(600px,calc(100vw-32px))] max-h-[min(84dvh,720px)]',
  wide: 'w-[min(880px,calc(100vw-32px))] h-[min(82dvh,660px)]'
};

function isInsideSelectPortal(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('[data-fg-select-portal="true"]'));
}

export function DialogShell({
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  size = 'md',
  layer = 'base',
  hideHeader = false,
  headerExtra,
  contentClassName,
  children
}: DialogShellProps) {
  const hasVisibleDescription = Boolean(description && !hideHeader);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fg-radix-overlay" data-layer={layer} />
        <Dialog.Content
          className={`fg-radix-content ${contentClassName ?? SIZE_CLASSES[size]}`}
          data-layer={layer}
          {...(hasVisibleDescription ? {} : { 'aria-describedby': undefined })}
          onPointerDownOutside={(event) => {
            if (
              isInsideSelectPortal(event.target) ||
              isInsideSelectPortal(event.detail.originalEvent.target)
            ) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (
              isInsideSelectPortal(event.target) ||
              isInsideSelectPortal(event.detail.originalEvent.target)
            ) {
              event.preventDefault();
            }
          }}
          onFocusOutside={(event) => {
            if (
              isInsideSelectPortal(event.target) ||
              isInsideSelectPortal(event.detail.originalEvent.target)
            ) {
              event.preventDefault();
            }
          }}
        >
          {hideHeader ? (
            <Dialog.Title className="sr-only">{title}</Dialog.Title>
          ) : (
            <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 shrink-0">
              <div className="min-w-0 flex flex-col gap-1">
                <Dialog.Title className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)] truncate">
                  {title}
                </Dialog.Title>
                {description && (
                  <Dialog.Description className="text-[12.5px] text-[var(--ink-muted)] leading-snug">
                    {description}
                  </Dialog.Description>
                )}
                {headerExtra}
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={closeLabel}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  <X size={15} weight="regular" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
          )}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
