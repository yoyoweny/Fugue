import { FileText, X } from '@phosphor-icons/react';
import type { ChatFileAttachment, ChatImageAttachment } from '@fugue/protocol';
import type { Messages } from '../../../i18n';
import { formatAttachmentBytes } from './constants';

export interface AttachmentStripProps {
  m: Messages;
  attachments: readonly ChatImageAttachment[];
  fileAttachments: readonly ChatFileAttachment[];
  showVisionWarning: boolean;
  onRemoveImage: (index: number) => void;
  onRemoveFile?: (index: number) => void;
}

export function AttachmentStrip({
  m,
  attachments,
  fileAttachments,
  showVisionWarning,
  onRemoveImage,
  onRemoveFile
}: AttachmentStripProps) {
  const hasAny = attachments.length > 0 || fileAttachments.length > 0;
  if (!hasAny) {
    return null;
  }

  return (
    <>
      <div
        data-testid="composer-image-strip"
        className="flex flex-wrap gap-2 px-3.5 pt-3 pb-1"
      >
        {attachments.map((att, index) => {
          const key = att.id ?? `${att.fileName ?? 'img'}-${index}`;
          const dataUrl = `data:${att.mimeType};base64,${att.dataBase64}`;
          return (
            <div
              key={key}
              className="group relative h-12 w-12 overflow-hidden rounded-lg bg-[var(--surface-field)]"
            >
              <img
                src={dataUrl}
                alt={att.fileName ?? `Image ${index + 1}`}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                aria-label={m.composer.removeAttachment}
                title={m.composer.removeAttachment}
                onClick={() => onRemoveImage(index)}
                className="absolute top-0.5 right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[var(--surface-canvas)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
              >
                <X size={10} weight="bold" aria-hidden="true" />
              </button>
            </div>
          );
        })}

        {fileAttachments.map((fileAtt, index) => (
          <div
            key={fileAtt.id}
            data-testid="composer-file-chip"
            title={fileAtt.fileName}
            className="group relative flex h-12 max-w-[200px] items-center gap-2 rounded-lg bg-[var(--surface-field)] px-2.5 pr-6"
          >
            <FileText
              size={15}
              weight="regular"
              className="shrink-0 text-[var(--ink-secondary)]"
              aria-hidden="true"
            />
            <div className="min-w-0 flex flex-col">
              <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                {fileAtt.fileName}
              </span>
              <span className="truncate font-mono text-[10.5px] uppercase text-[var(--ink-muted)]">
                {fileAtt.format}
                {fileAtt.sizeBytes ? ` · ${formatAttachmentBytes(fileAtt.sizeBytes)}` : ''}
              </span>
            </div>
            {onRemoveFile && (
              <button
                type="button"
                aria-label={m.composer.removeAttachment}
                title={m.composer.removeAttachment}
                onClick={() => onRemoveFile(index)}
                className="absolute top-1 right-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[var(--surface-canvas)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
              >
                <X size={10} weight="bold" aria-hidden="true" />
              </button>
            )}
          </div>
        ))}
      </div>

      {showVisionWarning && (
        <p role="status" className="px-3.5 pb-1 text-[11.5px] text-[var(--tone-amber)]">
          {m.composer.visionUnsupportedHint}
        </p>
      )}
    </>
  );
}
