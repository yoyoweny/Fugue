import { ArrowSquareOut, Trash } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale, type Messages } from '../../i18n';
import { openExternalUrl } from '../../services/desktop-bridge';

export const FUGUE_WEBSITE_URL = 'https://fugue.ravokitor.com';
export const FUGUE_PRIVACY_POLICY_URL = 'https://fugue.ravokitor.com/privacy.html';
export const FUGUE_TERMS_OF_SERVICE_URL = 'https://fugue.ravokitor.com/terms.html';

export interface LegalComplianceLinksProps {
  locale: EffectiveLocale;
  className?: string;
}

/**
 * Calm, unobtrusive Privacy Policy & Terms of Service external links rendered at the bottom
 * of account and general settings views.
 */
export function LegalComplianceLinks({ locale, className = '' }: LegalComplianceLinksProps) {
  const copy = getMessages(locale).accountSync;

  const openLegal = (url: string) => {
    void openExternalUrl(url).catch(() => undefined);
  };

  return (
    <div
      data-testid="legal-compliance-links"
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--ink-muted)] ${className}`.trim()}
    >
      <a
        href={FUGUE_PRIVACY_POLICY_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="legal-privacy-link"
        onClick={(e) => {
          e.preventDefault();
          openLegal(FUGUE_PRIVACY_POLICY_URL);
        }}
        className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)] hover:underline transition-colors cursor-pointer"
      >
        <span>{copy.privacyPolicy}</span>
        <ArrowSquareOut size={11} weight="regular" aria-hidden="true" />
      </a>
      <span aria-hidden="true" className="opacity-45">
        ·
      </span>
      <a
        href={FUGUE_TERMS_OF_SERVICE_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="legal-terms-link"
        onClick={(e) => {
          e.preventDefault();
          openLegal(FUGUE_TERMS_OF_SERVICE_URL);
        }}
        className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)] hover:underline transition-colors cursor-pointer"
      >
        <span>{copy.termsOfService}</span>
        <ArrowSquareOut size={11} weight="regular" aria-hidden="true" />
      </a>
    </div>
  );
}

export interface AccountComplianceFooterProps {
  locale: EffectiveLocale;
  m: Messages;
  isSignedIn: boolean;
  hasDeleteAccount: boolean;
  confirmDeleteOpen: boolean;
  deletingAccount: boolean;
  onRequestDeleteConfirm: () => void;
  onCancelDeleteConfirm: () => void;
  onConfirmDeleteAccount: () => void;
}

/**
 * Flat Warm Atelier footer inside AccountSyncDialog:
 * - Signed-in two-step permanent account deletion (`DELETE /v1/account`)
 * - Soft Privacy Policy & Terms of Service links visible in both signed-in and signed-out states
 */
export function AccountComplianceFooter({
  locale,
  m,
  isSignedIn,
  hasDeleteAccount,
  confirmDeleteOpen,
  deletingAccount,
  onRequestDeleteConfirm,
  onCancelDeleteConfirm,
  onConfirmDeleteAccount
}: AccountComplianceFooterProps) {
  const copy = m.accountSync;

  return (
    <div className="flex flex-col gap-4">
      {isSignedIn && hasDeleteAccount && (
        <section
          data-testid="account-delete-section"
          className="flex flex-col gap-2.5 border-t border-[var(--edge-whisper)] pt-4"
        >
          {!confirmDeleteOpen ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                {copy.deleteAccountHint}
              </p>
              <button
                type="button"
                data-testid="account-delete-trigger-btn"
                disabled={deletingAccount}
                onClick={onRequestDeleteConfirm}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <Trash size={13} weight="regular" aria-hidden="true" />
                <span>{copy.deleteAccount}</span>
              </button>
            </div>
          ) : (
            <div
              data-testid="account-delete-confirm-panel"
              className="flex flex-col gap-2.5 rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-3"
            >
              <div className="text-[12.5px] font-semibold text-[var(--tone-rose)]">
                {copy.deleteAccountConfirmTitle}
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                {copy.deleteAccountConfirmDesc}
              </p>
              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  data-testid="account-delete-cancel-btn"
                  disabled={deletingAccount}
                  onClick={onCancelDeleteConfirm}
                  className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <button
                  type="button"
                  data-testid="account-delete-confirm-btn"
                  disabled={deletingAccount}
                  onClick={onConfirmDeleteAccount}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--tone-rose)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-45 transition-opacity cursor-pointer"
                >
                  <Trash size={13} weight="regular" aria-hidden="true" />
                  <span>{deletingAccount ? copy.deletingAccount : copy.deleteAccountConfirmAction}</span>
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      <div className="border-t border-[var(--edge-whisper)] pt-3">
        <LegalComplianceLinks locale={locale} />
      </div>
    </div>
  );
}
