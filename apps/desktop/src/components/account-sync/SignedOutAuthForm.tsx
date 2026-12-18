import type { FormEvent } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import type { CloudConnectionStatus } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import { openExternalUrl } from '../../services/desktop-bridge';
import { INPUT_FIELD_CLASS } from '../settings/shared';
import { AdvancedServerOptions } from './AdvancedServerOptions';
import { getVisibleOAuthProviders } from './helpers';
import { renderOAuthIcon } from './icons';
import type { AccountSyncPlatform, OAuthProviderId, PendingOAuthState } from './types';

export interface SignedOutAuthFormProps {
  locale: EffectiveLocale;
  m: Messages;
  platform: AccountSyncPlatform;
  status: CloudConnectionStatus | null;
  hasOAuth: boolean;
  hasEmailCode: boolean;
  hasEmailVerify: boolean;
  email: string;
  onEmailChange: (value: string) => void;
  authMode: 'code' | 'password';
  onAuthModeChange: (mode: 'code' | 'password') => void;
  code: string;
  onCodeChange: (value: string) => void;
  password: string;
  onPasswordChange: (value: string) => void;
  devCodeHint: string | null;
  cooldownSec: number;
  sendingCode: boolean;
  submittingAuth: boolean;
  startingOAuthProvider: OAuthProviderId | null;
  pendingOAuth: PendingOAuthState | null;
  oauthCodeDraft: string;
  onOauthCodeDraftChange: (value: string) => void;
  completingOAuth: boolean;
  customServerUrl: string;
  onCustomServerUrlChange: (value: string) => void;
  advancedServerOpen: boolean;
  onToggleAdvancedServer: () => void;
  onStartOAuth: (provider: OAuthProviderId) => void;
  onCompleteOAuth: (event: FormEvent) => void;
  onCancelPendingOAuth: () => void;
  onRequestEmailCode: () => void;
  onEmailSubmit: (event: FormEvent) => void;
}

export function SignedOutAuthForm({
  locale,
  m,
  platform,
  status,
  hasOAuth,
  hasEmailCode,
  hasEmailVerify,
  email,
  onEmailChange,
  authMode,
  onAuthModeChange,
  code,
  onCodeChange,
  password,
  onPasswordChange,
  devCodeHint,
  cooldownSec,
  sendingCode,
  submittingAuth,
  startingOAuthProvider,
  pendingOAuth,
  oauthCodeDraft,
  onOauthCodeDraftChange,
  completingOAuth,
  customServerUrl,
  onCustomServerUrlChange,
  advancedServerOpen,
  onToggleAdvancedServer,
  onStartOAuth,
  onCompleteOAuth,
  onCancelPendingOAuth,
  onRequestEmailCode,
  onEmailSubmit
}: SignedOutAuthFormProps) {
  const copy = m.accountSync;
  const visibleProviders = getVisibleOAuthProviders(platform, status?.availableOAuthProviders);
  const oauthGridClass =
    visibleProviders.length === 1
      ? 'grid-cols-1'
      : visibleProviders.length === 2
        ? 'grid-cols-2'
        : 'grid-cols-3';

  return (
    <>
      {hasOAuth && visibleProviders.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className={`grid gap-2 ${oauthGridClass}`}>
            {visibleProviders.map(({ id, label }) => {
              const busy = startingOAuthProvider === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-oauth-provider={id}
                  disabled={Boolean(startingOAuthProvider) || completingOAuth}
                  onClick={() => onStartOAuth(id)}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {renderOAuthIcon(id)}
                  <span>{busy ? copy.oauthOpening : label}</span>
                </button>
              );
            })}
          </div>

          {pendingOAuth && (
            <form
              onSubmit={onCompleteOAuth}
              className="flex flex-col gap-2.5 border-t border-[var(--edge-whisper)] pt-3"
            >
              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--ink-secondary)]">
                <span>{copy.oauthPrompt}</span>
                <button
                  type="button"
                  onClick={() => void openExternalUrl(pendingOAuth.authorizeUrl)}
                  className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
                >
                  <span>{copy.oauthReopen}</span>
                  <ArrowSquareOut size={12} weight="regular" aria-hidden="true" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  autoComplete="off"
                  value={oauthCodeDraft}
                  onChange={(e) => onOauthCodeDraftChange(e.target.value)}
                  placeholder={copy.oauthCodePlaceholder}
                  className={`min-w-0 flex-1 px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                />
                <button
                  type="submit"
                  disabled={!oauthCodeDraft.trim() || completingOAuth}
                  className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                >
                  {completingOAuth ? copy.oauthVerifying : copy.oauthComplete}
                </button>
                <button
                  type="button"
                  onClick={onCancelPendingOAuth}
                  className="shrink-0 rounded-lg px-2 py-1.5 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {m.common.cancel}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {hasOAuth && visibleProviders.length > 0 && (
        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-[var(--edge-whisper)]" aria-hidden="true" />
          <span className="text-[11.5px] text-[var(--ink-muted)]">{copy.orEmailDivider}</span>
          <span className="h-px flex-1 bg-[var(--edge-whisper)]" aria-hidden="true" />
        </div>
      )}

      <form onSubmit={onEmailSubmit} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
            {copy.emailLabel}
          </label>
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => onEmailChange(e.target.value)}
            placeholder="you@example.com"
            className={`w-full px-3 py-2 text-[13px] ${INPUT_FIELD_CLASS}`}
          />
        </div>

        {authMode === 'code' ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {copy.emailCodeLabel}
              </label>
              <button
                type="button"
                onClick={() => onAuthModeChange('password')}
                className="text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {copy.usePassword}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => onCodeChange(e.target.value)}
                placeholder="123456"
                className={`min-w-0 flex-1 px-3 py-2 font-mono text-[13px] tracking-[0.12em] ${INPUT_FIELD_CLASS}`}
              />
              <button
                type="button"
                disabled={!email.trim() || !hasEmailCode || sendingCode || cooldownSec > 0}
                onClick={onRequestEmailCode}
                className="h-[38px] shrink-0 rounded-lg bg-[var(--surface-field)] px-3 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                {sendingCode
                  ? copy.sendingCode
                  : cooldownSec > 0
                    ? `${cooldownSec}s`
                    : copy.sendCode}
              </button>
            </div>
            {devCodeHint && (
              <p className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                {copy.devCodeLabel(devCodeHint)}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {copy.passwordLabel}
              </label>
              <button
                type="button"
                onClick={() => onAuthModeChange('code')}
                className="text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {copy.useEmailCode}
              </button>
            </div>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => onPasswordChange(e.target.value)}
              placeholder={copy.passwordPlaceholder}
              className={`w-full px-3 py-2 text-[13px] ${INPUT_FIELD_CLASS}`}
            />
          </div>
        )}

        <button
          type="submit"
          disabled={
            !hasEmailVerify ||
            submittingAuth ||
            !email.trim() ||
            (authMode === 'code' ? !code.trim() : !password)
          }
          className="mt-1 h-9 w-full rounded-lg bg-[var(--accent)] px-4 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          {submittingAuth ? copy.signingIn : copy.signInOrCreate}
        </button>
      </form>

      <AdvancedServerOptions
        locale={locale}
        copy={copy}
        status={status}
        customServerUrl={customServerUrl}
        onCustomServerUrlChange={onCustomServerUrlChange}
        open={advancedServerOpen}
        onToggle={onToggleAdvancedServer}
      />
    </>
  );
}
