import { ArrowLeft, ArrowUUpLeft, Check, Copy, FileText } from '@phosphor-icons/react';
import type { EffectiveLocale, Messages } from '../../i18n';
import type { ChatTurnMessage } from '../../state/workbench-types';
import { formatEngineShortLabel } from '../chat/composer/composer-chips-types';
import { MarkdownContent, hasRichMarkdownOrMath } from '../MarkdownContent';
import { EngineBrandIcon } from '../ui/EngineBrandIcon';

export interface UserMessageRowProps {
  msg: ChatTurnMessage;
  locale?: EffectiveLocale;
  m: Messages;
  userTurnIndex?: number;
  settledClass: string;
  timeLabel: string;
  copied: boolean;
  canRewind: boolean;
  isActionBusy: boolean;
  onCopy: () => void;
  onJumpToPeerAgent?: (peerAgentId: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onOpenLightbox?: (src: string, alt: string) => void;
  onRewindToMessage: (messageId: string, hasCheckpoint?: boolean) => void;
}

export function UserMessageRow({
  msg,
  locale = 'en',
  m,
  userTurnIndex,
  settledClass,
  timeLabel,
  copied,
  canRewind,
  isActionBusy,
  onCopy,
  onJumpToPeerAgent,
  onOpenCitation,
  onOpenLightbox,
  onRewindToMessage
}: UserMessageRowProps) {
  const zh = locale === 'zh-CN';
  const richUserContent = hasRichMarkdownOrMath(msg.text);
  const hasAttachments = Boolean(msg.attachments && msg.attachments.length > 0);
  const hasFileAttachments = Boolean(msg.fileAttachments && msg.fileAttachments.length > 0);
  const copyLabel = copied ? m.chat.copiedMessage : m.chat.copyMessage;

  if (msg.peerOrigin) {
    const senderEngineLabel = formatEngineShortLabel(msg.peerOrigin.senderEngineType);
    const originText = zh
      ? `来自 ${msg.peerOrigin.senderDisplayName} (${senderEngineLabel})`
      : `From ${msg.peerOrigin.senderDisplayName} (${senderEngineLabel})`;
    return (
      <div
        data-turn-msg-id={msg.id}
        data-turn-index={userTurnIndex}
        data-testid="peer-origin-message"
        className={`group/msg scroll-mt-5 flex flex-col items-start ${settledClass}`}
      >
        <div className="w-full max-w-[92%] rounded-r-[14px] rounded-l-[4px] border-l-2 border-[var(--accent-ink)] bg-[var(--surface-rail)] px-4 py-3">
          <div className="mb-1.5 flex items-center gap-2 text-[12px]">
            <button
              type="button"
              data-testid={`peer-origin-jump-${msg.peerOrigin.senderAgentId}`}
              onClick={() => onJumpToPeerAgent?.(msg.peerOrigin!.senderAgentId)}
              className="inline-flex items-center gap-1.5 font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
            >
              <ArrowLeft size={12} weight="bold" aria-hidden="true" />
              <EngineBrandIcon
                engine={msg.peerOrigin.senderEngineType}
                size={13}
                className="shrink-0"
              />
              <span>{originText}</span>
            </button>
            {timeLabel && (
              <span className="ml-auto text-[11px] tabular-nums text-[var(--ink-muted)]">
                {timeLabel}
              </span>
            )}
          </div>
          {richUserContent ? (
            <MarkdownContent
              compact
              text={msg.text}
              onOpenCitation={onOpenCitation}
              copyLabel={m.common.copy}
              copiedLabel={m.common.copied}
            />
          ) : (
            <div className="whitespace-pre-wrap break-words text-[14px] leading-[1.68] text-[var(--ink-primary)]">
              {msg.text}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-turn-msg-id={msg.id}
      data-turn-index={userTurnIndex}
      className={`group/msg scroll-mt-5 flex flex-col items-end ${settledClass}`}
    >
      {(hasAttachments || hasFileAttachments) && (
        <div
          data-testid="user-msg-attachments"
          className="mb-1.5 flex max-w-[85%] flex-wrap justify-end gap-1.5"
        >
          {hasAttachments &&
            msg.attachments?.map((att, idx) => {
              const src = `data:${att.mimeType};base64,${att.dataBase64}`;
              const alt = att.fileName ?? `Attachment ${idx + 1}`;
              return (
                <button
                  key={att.id ?? `${msg.id}-att-${idx}`}
                  type="button"
                  onClick={() => onOpenLightbox?.(src, alt)}
                  className="overflow-hidden rounded-xl bg-[var(--surface-field)] cursor-zoom-in focus-visible:outline-none"
                >
                  <img
                    src={src}
                    alt={alt}
                    className="max-h-[140px] max-w-[180px] object-cover"
                  />
                </button>
              );
            })}
          {hasFileAttachments &&
            msg.fileAttachments?.map((fileAtt) => (
              <span
                key={fileAtt.id}
                data-testid="user-msg-file-attachments"
                title={fileAtt.fileName}
                className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg bg-[var(--surface-rail)] px-2.5 py-1 text-[12px] text-[var(--ink-primary)]"
              >
                <FileText size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                <span className="truncate font-medium">{fileAtt.fileName}</span>
                <span className="shrink-0 font-mono text-[10px] uppercase text-[var(--ink-muted)]">
                  {fileAtt.format}
                </span>
              </span>
            ))}
        </div>
      )}

      {msg.text.length > 0 && (
        <article
          data-testid="user-message-bubble"
          className={`${
            richUserContent ? 'max-w-[85%]' : 'max-w-[80%]'
          } rounded-[22px] rounded-br-[6px] border-0 bg-[var(--surface-user)] px-[18px] py-3 text-[15px] text-[var(--ink-primary)]`}
        >
          {richUserContent ? (
            <MarkdownContent
              compact
              text={msg.text}
              onOpenCitation={onOpenCitation}
              copyLabel={m.common.copy}
              copiedLabel={m.common.copied}
            />
          ) : (
            <div className="whitespace-pre-wrap break-words leading-[1.72]">{msg.text}</div>
          )}
        </article>
      )}

      <div
        data-testid="user-msg-actions"
        className="mt-1 flex h-6 items-center justify-end gap-1 pr-0.5 opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 transition-opacity duration-150"
      >
        <span className="mr-0.5 text-[11.5px] tabular-nums text-[var(--ink-muted)]">
          {timeLabel}
        </span>
        {msg.text.length > 0 && (
          <button
            type="button"
            aria-label={copyLabel}
            title={copyLabel}
            onClick={onCopy}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {copied ? (
              <Check size={13.5} weight="bold" className="text-[var(--tone-emerald)]" aria-hidden="true" />
            ) : (
              <Copy size={13.5} weight="regular" aria-hidden="true" />
            )}
          </button>
        )}
        {canRewind && (
          <button
            type="button"
            disabled={isActionBusy}
            aria-label={m.chat.undoToHere}
            title={m.chat.undoToHere}
            onClick={() => onRewindToMessage(msg.id, Boolean(msg.hasCheckpoint))}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <ArrowUUpLeft size={13.5} weight="regular" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
