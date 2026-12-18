import type { FormEvent } from 'react';
import {
  ArrowClockwise,
  Check,
  Copy,
  LockSimple,
  LockSimpleOpen,
  SignOut
} from '@phosphor-icons/react';
import type { CloudConnectionStatus, CloudCreatePairTokenRpcResult } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import { INPUT_FIELD_CLASS } from '../settings/shared';
import { QrCodeSvg } from '../ui/QrCodeSvg';
import { formatClockTime, isSafeHttpUrl } from './helpers';

export interface SignedInSyncViewProps {
  locale: EffectiveLocale;
  m: Messages;
  status: CloudConnectionStatus;
  passphrase: string;
  onPassphraseChange: (value: string) => void;
  unlockingSync: boolean;
  syncingNow: boolean;
  loggingOut: boolean;
  hasLogout: boolean;
  hasUnlockSync: boolean;
  hasSyncNow: boolean;
  hasCreatePairToken: boolean;
  pairQr: CloudCreatePairTokenRpcResult | null;
  loadingPairQr: boolean;
  pairQrError: string | null;
  copiedPairLink: boolean;
  onLogout: () => void;
  onUnlockSync: (event: FormEvent) => void;
  onSyncNow: () => void;
  onRefreshPairQr: () => void;
  onCopyPairLink: (value: string) => void;
}

export function SignedInSyncView({
  locale,
  m,
  status,
  passphrase,
  onPassphraseChange,
  unlockingSync,
  syncingNow,
  loggingOut,
  hasLogout,
  hasUnlockSync,
  hasSyncNow,
  hasCreatePairToken,
  pairQr,
  loadingPairQr,
  pairQrError,
  copiedPairLink,
  onLogout,
  onUnlockSync,
  onSyncNow,
  onRefreshPairQr,
  onCopyPairLink
}: SignedInSyncViewProps) {
  const copy = m.accountSync;
  const user = status.user;
  const userInitial = (user?.displayName || user?.email || '?').trim().charAt(0).toUpperCase();
  const lastSyncedLabel = formatClockTime(status.lastSyncedAt, locale);
  const pairExpiresLabel = formatClockTime(pairQr?.expiresAt, locale);
  const pendingOutboxCount = status.pendingOutboxCount ?? 0;

  return (
    <>
      {/* Section 1: Signed-In Identity Row */}
      <section className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {isSafeHttpUrl(user?.avatarUrl) ? (
            <img
              src={user.avatarUrl}
              alt=""
              className="h-8 w-8 shrink-0 rounded-full object-cover bg-[var(--surface-active)]"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface-active)] text-[13px] font-semibold text-[var(--ink-primary)]"
            >
              {userInitial}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
              {user?.displayName || user?.email}
            </div>
            <div className="truncate text-[12px] text-[var(--ink-muted)]">{user?.email}</div>
          </div>
        </div>
        {hasLogout && (
          <button
            type="button"
            disabled={loggingOut}
            onClick={onLogout}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            <SignOut size={14} weight="regular" aria-hidden="true" />
            <span>{loggingOut ? copy.signingOut : copy.signOut}</span>
          </button>
        )}
      </section>

      {/* Section 2: End-to-End Encrypted Sync */}
      <section className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
            {copy.e2eeTitle}
          </h3>
          {status.e2eeUnlocked ? (
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--tone-emerald)]">
              <LockSimple size={13} weight="fill" aria-hidden="true" />
              <span>{copy.e2eeReady}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--tone-amber)]">
              <LockSimpleOpen size={13} weight="regular" aria-hidden="true" />
              <span>{copy.e2eeLocked}</span>
            </span>
          )}
        </div>

        {!status.e2eeUnlocked ? (
          <form onSubmit={onUnlockSync} className="flex flex-col gap-2.5">
            <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {copy.e2eePassphraseHint}
            </p>
            <div className="flex items-center gap-2">
              <input
                type="password"
                autoComplete="off"
                value={passphrase}
                onChange={(e) => onPassphraseChange(e.target.value)}
                placeholder={copy.e2eePassphrasePlaceholder}
                className={`min-w-0 flex-1 px-3 py-2 text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
              <button
                type="submit"
                disabled={!hasUnlockSync || !passphrase.trim() || unlockingSync}
                className="h-[38px] shrink-0 rounded-lg bg-[var(--accent)] px-3.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 transition-colors cursor-pointer"
              >
                {unlockingSync ? copy.unlocking : copy.unlockAndSync}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-[var(--ink-primary)]">
                <span>{copy.e2eeActiveLabel}</span>
                {status.keyFingerprint && (
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    {status.keyFingerprint.slice(0, 12)}
                  </span>
                )}
              </div>

              <div
                data-testid="sync-delta-status"
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--ink-muted)] tabular-nums"
              >
                {status.syncCursorSeq !== undefined && (
                  <span data-testid="sync-delta-cursor">
                    {copy.deltaLiveCursor(status.syncCursorSeq)}
                  </span>
                )}
                {pendingOutboxCount > 0 && (
                  <span
                    data-testid="sync-delta-outbox"
                    className="font-medium text-[var(--tone-amber)]"
                  >
                    {copy.deltaOutboxPending(pendingOutboxCount)}
                  </span>
                )}
                {lastSyncedLabel && <span>{copy.lastSyncedAt(lastSyncedLabel)}</span>}
                {status.clockOffsetMs !== undefined && Math.abs(status.clockOffsetMs) >= 50 && (
                  <span>{copy.clockOffsetLabel(Math.round(status.clockOffsetMs))}</span>
                )}
              </div>
            </div>
            {hasSyncNow && (
              <button
                type="button"
                disabled={syncingNow}
                onClick={onSyncNow}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <ArrowClockwise
                  size={13}
                  weight="regular"
                  className={syncingNow ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
                <span>{syncingNow ? copy.syncing : copy.syncNow}</span>
              </button>
            )}
          </div>
        )}
      </section>

      {/* Section 3: Cloud QR Pairing for Mobile Devices */}
      {hasCreatePairToken && (
        <section
          data-testid="cloud-qr-pairing-section"
          className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
              {copy.cloudQrPairingTitle}
            </h3>
            {pairExpiresLabel && !loadingPairQr && (
              <span className="shrink-0 text-[11px] text-[var(--ink-muted)] tabular-nums">
                {copy.cloudQrPairingExpiresAt(pairExpiresLabel)}
              </span>
            )}
          </div>

          <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
            {copy.cloudQrPairingSubtitle}
          </p>

          {loadingPairQr && !pairQr ? (
            <div className="flex items-center gap-2 py-2 text-[12px] text-[var(--ink-muted)]">
              <ArrowClockwise
                size={14}
                weight="regular"
                className="shrink-0 animate-spin"
                aria-hidden="true"
              />
              <span>{copy.cloudQrPairingLoading}</span>
            </div>
          ) : pairQr ? (
            <div className="flex items-start gap-4">
              <QrCodeSvg
                value={pairQr.qrPayload}
                sizePx={124}
                ariaLabel={copy.cloudQrPairingAlt}
                testId="cloud-pairing-qr-svg"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {user?.displayName || user?.email}
                  </div>
                  <div className="mt-0.5 truncate text-[11.5px] text-[var(--ink-muted)]">
                    {user?.email}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    data-testid="cloud-pair-copy-link-btn"
                    onClick={() => onCopyPairLink(pairQr.qrPayload)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                  >
                    {copiedPairLink ? (
                      <Check
                        size={13}
                        weight="bold"
                        className="shrink-0 text-[var(--tone-emerald)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy size={13} weight="regular" className="shrink-0" aria-hidden="true" />
                    )}
                    <span>
                      {copiedPairLink ? copy.cloudQrPairingCopied : copy.cloudQrPairingCopyLink}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={loadingPairQr}
                    data-testid="cloud-pair-refresh-btn"
                    onClick={onRefreshPairQr}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    <ArrowClockwise
                      size={12}
                      weight="regular"
                      className={loadingPairQr ? 'animate-spin' : ''}
                      aria-hidden="true"
                    />
                    <span>{copy.cloudQrPairingRefresh}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] text-[var(--tone-rose)]">
                {pairQrError ?? copy.cloudQrPairingError}
              </span>
              <button
                type="button"
                disabled={loadingPairQr}
                data-testid="cloud-pair-retry-btn"
                onClick={onRefreshPairQr}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                <span>{copy.cloudQrPairingGenerate}</span>
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
