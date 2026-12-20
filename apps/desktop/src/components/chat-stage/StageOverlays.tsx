import { useEffect } from 'react';
import { X } from '@phosphor-icons/react';
import type { EffectiveLocale, Messages } from '../../i18n';

export interface StageOverlaysProps {
  locale: EffectiveLocale;
  m: Messages;
  rewindConfirmMsgId: string | null;
  onCancelRewind: () => void;
  onConfirmRewind: (messageId: string, restoreFiles: boolean) => void;
  lightboxImage: { src: string; alt: string } | null;
  onCloseLightbox: () => void;
}

export function StageOverlays({
  locale,
  m,
  rewindConfirmMsgId,
  onCancelRewind,
  onConfirmRewind,
  lightboxImage,
  onCloseLightbox
}: StageOverlaysProps) {
  useEffect(() => {
    if (!lightboxImage && !rewindConfirmMsgId) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (lightboxImage) {
          onCloseLightbox();
        } else if (rewindConfirmMsgId) {
          onCancelRewind();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage, onCancelRewind, onCloseLightbox, rewindConfirmMsgId]);

  return (
    <>
      {rewindConfirmMsgId && (
        <>
          <div
            aria-hidden="true"
            onClick={onCancelRewind}
            className="fixed inset-0 z-50 bg-[var(--scrim-base)] backdrop-blur-[2px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            data-testid="checkpoint-rewind-dialog"
            aria-label={locale === 'zh-CN' ? '撤回确认' : 'Rewind Confirmation'}
            className="fg-radix-content fixed top-1/2 left-1/2 z-[51] w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-[var(--surface-modal-nested)] p-5 ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-dialog-nested)]"
          >
            <h3 className="text-[15px] font-semibold text-[var(--ink-primary)]">
              {locale === 'zh-CN' ? '撤回到此消息' : 'Rewind to this message'}
            </h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
              {locale === 'zh-CN'
                ? '此轮对话前已保存工作区代码快照。你可以仅撤回对话记录，或同时将代码文件还原到该时刻。'
                : 'A workspace file checkpoint was captured before this turn. Choose whether to rewind only the conversation or also restore code files.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={onCancelRewind}
                className="rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {m.common.cancel}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="rewind-chat-only-btn"
                  onClick={() => onConfirmRewind(rewindConfirmMsgId, false)}
                  className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                >
                  {locale === 'zh-CN' ? '仅撤回对话' : 'Chat only'}
                </button>
                <button
                  type="button"
                  data-testid="rewind-restore-files-btn"
                  onClick={() => onConfirmRewind(rewindConfirmMsgId, true)}
                  className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                >
                  {locale === 'zh-CN' ? '撤回对话并还原代码文件' : 'Rewind & restore files'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="image-lightbox-dialog"
          aria-label={lightboxImage.alt}
          onClick={onCloseLightbox}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--scrim-nested)] p-6 backdrop-blur-sm"
        >
          <button
            type="button"
            aria-label={m.common.close}
            onClick={onCloseLightbox}
            className="fixed top-4 right-4 inline-flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-[var(--shadow-popover)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            <X size={16} weight="bold" aria-hidden="true" />
          </button>
          <img
            src={lightboxImage.src}
            alt={lightboxImage.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88vh] max-w-[90vw] rounded-2xl object-contain shadow-[var(--shadow-dialog)]"
          />
        </div>
      )}
    </>
  );
}
