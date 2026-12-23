import { ArrowBendUpRight, PencilSimple } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../../i18n';
import type { QueuedFollowupItem } from '../../state/workbench-types';

export const MAX_VISIBLE_QUEUED_PILLS = 2;

export interface MidRunQueueBarProps {
  locale: EffectiveLocale;
  items: readonly QueuedFollowupItem[];
  isWorking?: boolean;
  onSteerNow: (itemId: string) => void;
  onEditQueued: (itemId: string) => void;
}

/**
 * Compact mid-run queued follow-up strip (`quiet-power-interactions.md` §7):
 * - Maximum 2 single-line pills + `+N queued` overflow badge
 * - Strictly 2 micro-actions per pill: `Steer now` and `Edit`
 */
export function MidRunQueueBar({
  locale,
  items,
  isWorking = true,
  onSteerNow,
  onEditQueued
}: MidRunQueueBarProps) {
  if (items.length === 0) {
    return null;
  }
  const zh = locale === 'zh-CN';
  const visible = items.slice(0, MAX_VISIBLE_QUEUED_PILLS);
  const overflowCount = Math.max(0, items.length - MAX_VISIBLE_QUEUED_PILLS);

  return (
    <div
      data-testid="mid-run-queue-bar"
      className="flex flex-col gap-1.5"
    >
      {visible.map((item) => {
        const preview =
          item.text.replace(/\s+/g, ' ').trim() ||
          (zh ? '[附件消息]' : '[Attachment]');
        return (
          <div
            key={item.id}
            data-testid={`queued-followup-pill-${item.id}`}
            className="fg-quiet-enter flex items-center gap-2 rounded-[12px] bg-[var(--surface-field)] px-3 py-1.5 text-[12px] ring-1 ring-inset ring-[var(--edge-whisper)]"
          >
            <span className="shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
              {isWorking
                ? zh
                  ? '排队中 · 下一轮发送'
                  : 'Queued · Sends next'
                : zh
                  ? '已暂停排队 · 待发送'
                  : 'Paused · Ready to send'}
            </span>
            <span className="min-w-0 flex-1 truncate text-[var(--ink-primary)]">
              {preview}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid={`queued-steer-btn-${item.id}`}
                onClick={() => onSteerNow(item.id)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
              >
                <ArrowBendUpRight size={11.5} weight="bold" aria-hidden="true" />
                <span>
                  {isWorking
                    ? zh
                      ? '立即插话'
                      : 'Steer now'
                    : zh
                      ? '立即发送'
                      : 'Send now'}
                </span>
              </button>
              <button
                type="button"
                data-testid={`queued-edit-btn-${item.id}`}
                onClick={() => onEditQueued(item.id)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <PencilSimple size={11.5} aria-hidden="true" />
                <span>{zh ? '编辑' : 'Edit'}</span>
              </button>
            </div>
          </div>
        );
      })}

      {overflowCount > 0 && (
        <div
          data-testid="queued-followup-overflow"
          className="self-start rounded-full bg-[var(--surface-field)] px-2.5 py-0.5 text-[11px] text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-whisper)]"
        >
          {zh ? `+${overflowCount} 条排队` : `+${overflowCount} queued`}
        </div>
      )}
    </div>
  );
}
