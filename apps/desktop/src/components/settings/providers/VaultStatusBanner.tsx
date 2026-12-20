import { LockKey, WarningCircle } from '@phosphor-icons/react';
import type { ProviderVaultState } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';

export interface VaultStatusBannerProps {
  locale: EffectiveLocale;
  vaultState: ProviderVaultState;
  vaultError?: string | null;
  restartingDaemon: boolean;
  onRestartDaemon?: () => Promise<void> | void;
}

export function VaultStatusBanner({
  locale,
  vaultState,
  vaultError,
  restartingDaemon,
  onRestartDaemon
}: VaultStatusBannerProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  if (vaultState !== 'locked' && vaultState !== 'corrupt') {
    return null;
  }

  const isCorrupt = vaultState === 'corrupt';
  const safeVaultDetail = vaultError
    ? vaultError
        .trim()
        .replace(/\bVAULT_(?:LOCKED|CORRUPT)\s*:\s*/gi, '')
        .replace(/\bdaemon\b/gi, 'local engine')
        .replace(/守护进程/g, '本地引擎')
        .trim() || undefined
    : undefined;

  return (
    <div
      role="alert"
      data-testid="vault-state-banner"
      data-vault-state={vaultState}
      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl px-4 py-3 text-[12.5px] ${
        isCorrupt
          ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
          : 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {isCorrupt ? (
          <WarningCircle size={16} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
        ) : (
          <LockKey size={16} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
        )}
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">
            {isCorrupt ? m.settings.vaultCorruptTitle : m.settings.vaultLockedTitle}
          </span>
          <span className="leading-relaxed opacity-95" title={safeVaultDetail}>
            {isCorrupt ? m.settings.vaultCorruptDesc : m.settings.vaultLockedDesc}
            {!zh &&
              vaultError &&
              !/^VAULT_(?:LOCKED|CORRUPT):/i.test(vaultError.trim()) &&
              safeVaultDetail &&
              ` (${safeVaultDetail})`}
          </span>
        </div>
      </div>
      {onRestartDaemon && (
        <button
          type="button"
          disabled={restartingDaemon}
          onClick={() => void onRestartDaemon()}
          className="shrink-0 rounded-lg bg-[var(--surface-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
        >
          {m.settings.vaultRestartDaemon}
        </button>
      )}
    </div>
  );
}
