import { useMemo } from 'react';
import { CheckCircle, WarningCircle } from '@phosphor-icons/react';
import { getMessages } from '../i18n';
import { AccountComplianceFooter } from './account-sync/AccountComplianceFooter';
import { DevicesSection } from './account-sync/DevicesSection';
import { getVisibleOAuthProviders, resolveAccountSyncPlatform } from './account-sync/helpers';
import { SignedInSyncView } from './account-sync/SignedInSyncView';
import { SignedOutAuthForm } from './account-sync/SignedOutAuthForm';
import type { AccountSyncDialogProps, AccountSyncPlatform } from './account-sync/types';
import { useAccountSyncController } from './account-sync/useAccountSyncController';
import { DialogShell } from './ui/DialogShell';

export {
  getVisibleOAuthProviders,
  resolveAccountSyncPlatform,
  type AccountSyncDialogProps,
  type AccountSyncPlatform
};

export function AccountSyncDialog(props: AccountSyncDialogProps) {
  const { open, onClose, locale, status, platform } = props;
  const m = getMessages(locale);
  const copy = m.accountSync;
  const resolvedPlatform = useMemo(() => resolveAccountSyncPlatform(platform), [platform]);
  const ctrl = useAccountSyncController(props, copy);

  const body = (
    <div
      onKeyDown={(e) => e.stopPropagation()}
      data-testid="account-sync-dialog-body"
      data-platform={resolvedPlatform}
      className="fg-scroll-contain flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pb-6"
    >
      {(ctrl.errorMessage || status?.error) && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--tone-rose)]"
        >
          <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{ctrl.errorMessage ?? status?.error}</span>
        </div>
      )}

      {ctrl.statusNotice && !ctrl.errorMessage && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg bg-[var(--tone-emerald-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--tone-emerald)]"
        >
          <CheckCircle size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{ctrl.statusNotice}</span>
        </div>
      )}

      {!ctrl.isSignedIn || !status ? (
        <SignedOutAuthForm
          locale={locale}
          m={m}
          platform={resolvedPlatform}
          status={status}
          hasOAuth={Boolean(props.onStartOAuth)}
          hasEmailCode={Boolean(props.onRequestEmailCode)}
          hasEmailVerify={Boolean(props.onVerifyEmail)}
          email={ctrl.email}
          onEmailChange={ctrl.setEmail}
          authMode={ctrl.authMode}
          onAuthModeChange={ctrl.setAuthMode}
          code={ctrl.code}
          onCodeChange={ctrl.setCode}
          password={ctrl.password}
          onPasswordChange={ctrl.setPassword}
          devCodeHint={ctrl.devCodeHint}
          cooldownSec={ctrl.cooldownSec}
          sendingCode={ctrl.sendingCode}
          submittingAuth={ctrl.submittingAuth}
          startingOAuthProvider={ctrl.startingOAuthProvider}
          pendingOAuth={ctrl.pendingOAuth}
          oauthCodeDraft={ctrl.oauthCodeDraft}
          onOauthCodeDraftChange={ctrl.setOauthCodeDraft}
          completingOAuth={ctrl.completingOAuth}
          customServerUrl={ctrl.customServerUrl}
          onCustomServerUrlChange={ctrl.setCustomServerUrl}
          advancedServerOpen={ctrl.advancedServerOpen}
          onToggleAdvancedServer={() => ctrl.setAdvancedServerOpen((prev) => !prev)}
          onStartOAuth={(provider) => void ctrl.handleStartOAuth(provider)}
          onCompleteOAuth={(e) => void ctrl.handleCompleteOAuth(e)}
          onCancelPendingOAuth={() => {
            ctrl.setPendingOAuth(null);
            ctrl.setOauthCodeDraft('');
          }}
          onRequestEmailCode={() => void ctrl.handleRequestEmailCode()}
          onEmailSubmit={(e) => void ctrl.handleEmailSubmit(e)}
        />
      ) : (
        <>
          <SignedInSyncView
            locale={locale}
            m={m}
            status={status}
            passphrase={ctrl.passphrase}
            onPassphraseChange={ctrl.setPassphrase}
            unlockingSync={ctrl.unlockingSync}
            syncingNow={ctrl.syncingNow}
            loggingOut={ctrl.loggingOut}
            hasLogout={Boolean(props.onLogout)}
            hasUnlockSync={Boolean(props.onUnlockSync)}
            hasSyncNow={Boolean(props.onSyncNow)}
            hasCreatePairToken={Boolean(props.onCreatePairToken)}
            pairQr={ctrl.pairQr}
            loadingPairQr={ctrl.loadingPairQr}
            pairQrError={ctrl.pairQrError}
            copiedPairLink={ctrl.copiedPairLink}
            onLogout={() => void ctrl.handleLogout()}
            onUnlockSync={(e) => void ctrl.handleUnlockSync(e)}
            onSyncNow={() => void ctrl.handleSyncNow()}
            onRefreshPairQr={() => void ctrl.fetchCloudPairQr()}
            onCopyPairLink={(value) => void ctrl.handleCopyPairLink(value)}
          />
          <DevicesSection
            locale={locale}
            m={m}
            status={status}
            sortedDevices={ctrl.sortedDevices}
            deviceNameDraft={ctrl.deviceNameDraft}
            deviceNameDirty={ctrl.deviceNameDirty}
            updatingHostRelay={ctrl.updatingHostRelay}
            revokingDeviceId={ctrl.revokingDeviceId}
            hasSetHostRelay={Boolean(props.onSetHostRelay)}
            hasRevokeDevice={Boolean(props.onRevokeDevice)}
            onDeviceNameChange={(value) => {
              ctrl.setDeviceNameDraft(value);
              ctrl.setDeviceNameDirty(true);
            }}
            onSaveDeviceName={() =>
              void ctrl.handleSetHostRelay(status.hostRelayEnabled, ctrl.deviceNameDraft)
            }
            onToggleHostRelay={(checked) =>
              void ctrl.handleSetHostRelay(checked, ctrl.deviceNameDraft)
            }
            onRevokeDevice={(device) => void ctrl.handleRevokeDevice(device)}
          />
        </>
      )}

      <AccountComplianceFooter
        locale={locale}
        m={m}
        isSignedIn={ctrl.isSignedIn}
        hasDeleteAccount={Boolean(props.onDeleteAccount)}
        confirmDeleteOpen={ctrl.confirmDeleteAccount}
        deletingAccount={ctrl.deletingAccount}
        onRequestDeleteConfirm={() => ctrl.setConfirmDeleteAccount(true)}
        onCancelDeleteConfirm={() => ctrl.setConfirmDeleteAccount(false)}
        onConfirmDeleteAccount={() => void ctrl.handleDeleteAccount()}
      />
    </div>
  );

  // SSR fallback so renderToStaticMarkup tests inspect exact dialog content when document is absent.
  if (typeof document === 'undefined') {
    if (!open) {
      return null;
    }
    return (
      <div role="dialog" aria-modal="true" aria-label={copy.title} data-testid="account-sync-dialog">
        <h2>{copy.title}</h2>
        {!ctrl.isSignedIn && <p>{copy.optionalDescription}</p>}
        {body}
      </div>
    );
  }

  return (
    <DialogShell
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={copy.title}
      description={ctrl.isSignedIn ? undefined : copy.optionalDescription}
      closeLabel={m.common.close}
      size="sm"
    >
      {body}
    </DialogShell>
  );
}
