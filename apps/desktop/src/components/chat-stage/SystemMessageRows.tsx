import { ArrowClockwise, Key, WarningCircle } from '@phosphor-icons/react';
import { formatEngineLabel, type EffectiveLocale, type Messages } from '../../i18n';
import type { ChatTurnMessage } from '../../state/workbench-types';

export function formatMessageClockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  if (typeof document === 'undefined') {
    return false;
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export interface SystemMessageRowProps {
  msg: ChatTurnMessage;
  locale: EffectiveLocale;
  m: Messages;
  settledClass: string;
  canRetryError: boolean;
  retryPrompt?: string;
  onOpenSettings: () => void;
  onRetryError: (errorMsgId: string, prompt: string) => void;
}

export function SystemMessageRow({
  msg,
  locale,
  m,
  settledClass,
  canRetryError,
  retryPrompt,
  onOpenSettings,
  onRetryError
}: SystemMessageRowProps) {
  if (msg.kind === 'error') {
    const errorHeading =
      msg.errorCode === 'missing_key'
        ? m.chat.missingKeyErrorTitle
        : msg.errorCode === 'auth_rejected'
          ? m.chat.authRejectedErrorTitle
          : msg.isCredentialError
            ? m.chat.credentialErrorTitle
            : m.chat.errorTitle;
    const showSettingsAction = Boolean(
      msg.isCredentialError ||
        msg.errorCode === 'missing_key' ||
        msg.errorCode === 'auth_rejected'
    );

    return (
      <div
        role="alert"
        className={`flex flex-col gap-2.5 rounded-xl bg-[var(--tone-rose-soft)] px-4 py-3 text-[13px] ${settledClass}`}
      >
        <div className="flex items-start gap-2.5">
          <WarningCircle
            size={16}
            weight="fill"
            className="mt-0.5 shrink-0 text-[var(--tone-rose)]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1 flex flex-col gap-1">
            <span className="font-medium text-[var(--tone-rose)]">{errorHeading}</span>
            <p className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[var(--ink-primary)] opacity-90">
              {msg.errorDetail ?? msg.text}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pl-6">
          {showSettingsAction && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
            >
              <Key size={13} weight="regular" aria-hidden="true" />
              <span>{m.chat.openProviderSettings}</span>
            </button>
          )}
          {canRetryError && retryPrompt && (
            <button
              type="button"
              onClick={() => onRetryError(msg.id, retryPrompt)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-elevated)] px-3 py-1 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
              <span>{m.chat.retryPrompt}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (msg.kind === 'aborted') {
    return (
      <div role="status" className={`text-[12px] text-[var(--ink-muted)] select-none ${settledClass}`}>
        {m.chat.abortedNotice}
      </div>
    );
  }

  const notice = msg.fallbackNotice;
  return (
    <div
      role="status"
      className={`flex items-center gap-2.5 rounded-lg bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--tone-amber)] ${settledClass}`}
    >
      <WarningCircle size={15} weight="fill" className="shrink-0" aria-hidden="true" />
      <span>
        {notice
          ? m.chat.fallbackBanner(
              formatEngineLabel(notice.fromEngine, locale),
              notice.toModelId,
              notice.detail
            )
          : msg.text}
      </span>
    </div>
  );
}
