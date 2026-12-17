import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AppleLogo,
  ArrowClockwise,
  ArrowSquareOut,
  Check,
  CheckCircle,
  Copy,
  Desktop,
  DeviceMobile,
  GithubLogo,
  Globe,
  GoogleLogo,
  Laptop,
  LockSimple,
  LockSimpleOpen,
  SignOut,
  Trash,
  WarningCircle
} from '@phosphor-icons/react';
import type {
  CloudAuthProvider,
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudLogoutRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcParams,
  CloudSetHostRelayRpcResult,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcParams,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams,
  CloudVerifyEmailRpcResult
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale, type Messages } from '../i18n';
import { openExternalUrl } from '../services/desktop-bridge';
import { INPUT_FIELD_CLASS } from './settings/shared';
import { DialogShell } from './ui/DialogShell';
import { QrCodeSvg } from './ui/QrCodeSvg';
import { Switch } from './ui/Switch';

type OAuthProviderId = Exclude<CloudAuthProvider, 'email'>;

export interface AccountSyncDialogProps {
  open: boolean;
  onClose: () => void;
  locale: EffectiveLocale;
  status: CloudConnectionStatus | null;
  onRequestEmailCode?: (
    params: CloudRequestEmailCodeRpcParams
  ) => Promise<CloudRequestEmailCodeRpcResult>;
  onVerifyEmail?: (
    params: CloudVerifyEmailRpcParams
  ) => Promise<CloudVerifyEmailRpcResult | CloudConnectionStatus | void>;
  onStartOAuth?: (params: CloudStartOAuthRpcParams) => Promise<CloudStartOAuthRpcResult>;
  onCompleteOAuth?: (
    params: CloudCompleteOAuthRpcParams
  ) => Promise<CloudCompleteOAuthRpcResult | CloudConnectionStatus | void>;
  onLogout?: () => Promise<CloudLogoutRpcResult | CloudConnectionStatus | void>;
  onUnlockSync?: (
    params: CloudUnlockSyncRpcParams
  ) => Promise<CloudUnlockSyncRpcResult | CloudConnectionStatus | void>;
  onSyncNow?: () => Promise<CloudSyncNowRpcResult | CloudConnectionStatus | void>;
  onSetHostRelay?: (
    params: CloudSetHostRelayRpcParams
  ) => Promise<CloudSetHostRelayRpcResult | CloudConnectionStatus | void>;
  onRevokeDevice?: (
    targetDeviceId: string
  ) => Promise<CloudRevokeDeviceRpcResult | CloudConnectionStatus | void>;
  onCreatePairToken?: () => Promise<CloudCreatePairTokenRpcResult>;
}

interface PendingOAuthState {
  provider: OAuthProviderId;
  state: string;
  authorizeUrl: string;
}

const OAUTH_PROVIDERS: readonly { id: OAuthProviderId; label: string }[] = [
  { id: 'github', label: 'GitHub' },
  { id: 'google', label: 'Google' },
  { id: 'apple', label: 'Apple' }
];

function isSafeHttpUrl(url: string | undefined): url is string {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to execCommand below
    }
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
    } catch {
      // Ignore fallback failure
    }
    document.body.removeChild(textarea);
  }
}

function renderOAuthIcon(provider: OAuthProviderId) {
  switch (provider) {
    case 'github':
      return <GithubLogo size={15} weight="regular" aria-hidden="true" />;
    case 'google':
      return <GoogleLogo size={15} weight="regular" aria-hidden="true" />;
    case 'apple':
      return <AppleLogo size={15} weight="fill" aria-hidden="true" />;
  }
}

function renderPlatformIcon(platform: CloudDevicePlatform) {
  switch (platform) {
    case 'macos':
    case 'harmonyos-pc':
      return (
        <Laptop
          size={15}
          weight="regular"
          className="shrink-0 text-[var(--ink-muted)]"
          aria-hidden="true"
        />
      );
    case 'windows':
    case 'linux':
      return (
        <Desktop
          size={15}
          weight="regular"
          className="shrink-0 text-[var(--ink-muted)]"
          aria-hidden="true"
        />
      );
    case 'ios':
    case 'android':
    case 'harmonyos':
      return (
        <DeviceMobile
          size={15}
          weight="regular"
          className="shrink-0 text-[var(--ink-muted)]"
          aria-hidden="true"
        />
      );
    case 'web':
      return (
        <Globe
          size={15}
          weight="regular"
          className="shrink-0 text-[var(--ink-muted)]"
          aria-hidden="true"
        />
      );
  }
}

function formatClockTime(value: number | string | undefined, locale: EffectiveLocale): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const date = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).format(date);
  } catch {
    return null;
  }
}

function formatLastActive(
  ts: number | undefined,
  copy: Messages['accountSync'],
  locale: EffectiveLocale
): string | null {
  if (!ts || !Number.isFinite(ts) || ts <= 0) {
    return null;
  }
  const diffMs = Math.max(0, Date.now() - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) {
    return copy.lastActiveJustNow;
  }
  if (diffMin < 60) {
    return copy.lastActiveMinutesAgo(diffMin);
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return copy.lastActiveHoursAgo(diffHours);
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays <= 30) {
    return copy.lastActiveDaysAgo(diffDays);
  }
  try {
    return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric'
    }).format(new Date(ts));
  } catch {
    return null;
  }
}

function formatEngineSummary(device: CloudDeviceSummary, copy: Messages['accountSync']): string {
  const ready = device.engines.filter((engine) => engine.available);
  if (ready.length > 0) {
    const names = ready.slice(0, 3).map((engine) => engine.displayName);
    const suffix = ready.length > 3 ? ` +${ready.length - 3}` : '';
    return `${names.join(' · ')}${suffix}`;
  }
  return device.isHostNode ? copy.hostNodeFallback : copy.clientDeviceFallback;
}

export function AccountSyncDialog({
  open,
  onClose,
  locale,
  status,
  onRequestEmailCode,
  onVerifyEmail,
  onStartOAuth,
  onCompleteOAuth,
  onLogout,
  onUnlockSync,
  onSyncNow,
  onSetHostRelay,
  onRevokeDevice,
  onCreatePairToken
}: AccountSyncDialogProps) {
  const m = getMessages(locale);
  const copy = m.accountSync;

  // Signed-out auth state
  const [email, setEmail] = useState('');
  const [authMode, setAuthMode] = useState<'code' | 'password'>('code');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [pendingOAuth, setPendingOAuth] = useState<PendingOAuthState | null>(null);
  const [oauthCodeDraft, setOauthCodeDraft] = useState('');

  // Signed-in sync, Cloud QR pairing & host-node state
  const [passphrase, setPassphrase] = useState('');
  const [deviceNameDraft, setDeviceNameDraft] = useState('');
  const [deviceNameDirty, setDeviceNameDirty] = useState(false);
  const [pairQr, setPairQr] = useState<CloudCreatePairTokenRpcResult | null>(null);
  const [loadingPairQr, setLoadingPairQr] = useState(false);
  const [pairQrError, setPairQrError] = useState<string | null>(null);
  const [copiedPairLink, setCopiedPairLink] = useState(false);

  // Busy & feedback states
  const [sendingCode, setSendingCode] = useState(false);
  const [submittingAuth, setSubmittingAuth] = useState(false);
  const [startingOAuthProvider, setStartingOAuthProvider] = useState<OAuthProviderId | null>(null);
  const [completingOAuth, setCompletingOAuth] = useState(false);
  const [unlockingSync, setUnlockingSync] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [updatingHostRelay, setUpdatingHostRelay] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const pairRequestSeqRef = useRef(0);

  const isSignedIn = Boolean(status?.loggedIn && status.user);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setPairQr(null);
      setPairQrError(null);
      setCopiedPairLink(false);
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setPassphrase('');
    setPendingOAuth(null);
    setOauthCodeDraft('');
    setDevCodeHint(null);
    setCopiedPairLink(false);
    setDeviceNameDraft(status?.deviceName ?? '');
    setDeviceNameDirty(false);
  }, [open, status?.loggedIn, status?.deviceName]);

  const fetchCloudPairQr = useCallback(async () => {
    if (!onCreatePairToken) {
      return;
    }
    const reqSeq = ++pairRequestSeqRef.current;
    setLoadingPairQr(true);
    setPairQrError(null);
    try {
      const result = await onCreatePairToken();
      if (pairRequestSeqRef.current === reqSeq) {
        setPairQr(result);
      }
    } catch (err) {
      if (pairRequestSeqRef.current === reqSeq) {
        setPairQrError(err instanceof Error ? err.message : copy.cloudQrPairingError);
      }
    } finally {
      if (pairRequestSeqRef.current === reqSeq) {
        setLoadingPairQr(false);
      }
    }
  }, [onCreatePairToken, copy.cloudQrPairingError]);

  useEffect(() => {
    if (!open || !isSignedIn || !onCreatePairToken) {
      if (!isSignedIn) {
        pairRequestSeqRef.current += 1;
        setPairQr(null);
        setPairQrError(null);
        setLoadingPairQr(false);
      }
      return;
    }
    void fetchCloudPairQr();
    return () => {
      pairRequestSeqRef.current += 1;
    };
  }, [open, isSignedIn, onCreatePairToken, fetchCloudPairQr]);

  useEffect(() => {
    if (cooldownSec <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const sortedDevices = useMemo((): CloudDeviceSummary[] => {
    if (!status) {
      return [];
    }
    const list = [...status.devices];
    list.sort((a, b) => {
      if (a.deviceId === status.deviceId && b.deviceId !== status.deviceId) return -1;
      if (b.deviceId === status.deviceId && a.deviceId !== status.deviceId) return 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return b.lastSeenAt - a.lastSeenAt;
    });
    return list;
  }, [status]);

  const handleCopyPairLink = async (value: string) => {
    await copyTextToClipboard(value);
    setCopiedPairLink(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedPairLink(false);
    }, 2000);
  };

  const handleRequestEmailCode = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !onRequestEmailCode || sendingCode || cooldownSec > 0) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setSendingCode(true);
    try {
      const result = await onRequestEmailCode({ email: trimmedEmail });
      setCooldownSec(Math.min(60, Math.max(15, Math.round(result.expiresInSec / 5) || 60)));
      if (result.devCodeHint) {
        setDevCodeHint(result.devCodeHint);
        setCode(result.devCodeHint);
      } else {
        setDevCodeHint(null);
      }
      setStatusNotice(copy.codeSentNotice);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingCode(false);
    }
  };

  const handleEmailSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !onVerifyEmail || submittingAuth) {
      return;
    }
    if (authMode === 'code' && !code.trim()) {
      return;
    }
    if (authMode === 'password' && !password) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setSubmittingAuth(true);
    try {
      await onVerifyEmail({
        email: trimmedEmail,
        ...(authMode === 'code' ? { code: code.trim() } : { password })
      });
      setCode('');
      setPassword('');
      setDevCodeHint(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleStartOAuth = async (provider: OAuthProviderId) => {
    if (!onStartOAuth || startingOAuthProvider) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setStartingOAuthProvider(provider);
    try {
      const res = await onStartOAuth({ provider });
      setPendingOAuth({
        provider,
        state: res.state,
        authorizeUrl: res.authorizeUrl
      });
      setOauthCodeDraft('');
      await openExternalUrl(res.authorizeUrl);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingOAuthProvider(null);
    }
  };

  const handleCompleteOAuth = async (event: FormEvent) => {
    event.preventDefault();
    if (!pendingOAuth || !onCompleteOAuth || !oauthCodeDraft.trim() || completingOAuth) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setCompletingOAuth(true);
    try {
      await onCompleteOAuth({
        provider: pendingOAuth.provider,
        code: oauthCodeDraft.trim(),
        state: pendingOAuth.state
      });
      setPendingOAuth(null);
      setOauthCodeDraft('');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setCompletingOAuth(false);
    }
  };

  const handleUnlockSync = async (event: FormEvent) => {
    event.preventDefault();
    if (!onUnlockSync || !passphrase.trim() || unlockingSync) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setUnlockingSync(true);
    try {
      await onUnlockSync({ passphrase });
      setPassphrase('');
      setStatusNotice(copy.unlockedNotice);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setUnlockingSync(false);
    }
  };

  const handleSyncNow = async () => {
    if (!onSyncNow || syncingNow) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setSyncingNow(true);
    try {
      await onSyncNow();
      setStatusNotice(copy.syncedNotice);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingNow(false);
    }
  };

  const handleToggleHostRelay = async (nextEnabled: boolean) => {
    if (!onSetHostRelay || updatingHostRelay) {
      return;
    }
    setErrorMessage(null);
    setUpdatingHostRelay(true);
    try {
      const trimmedName = deviceNameDraft.trim();
      await onSetHostRelay({
        enabled: nextEnabled,
        ...(trimmedName ? { deviceName: trimmedName } : {})
      });
      setDeviceNameDirty(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingHostRelay(false);
    }
  };

  const handleSaveDeviceName = async () => {
    const trimmedName = deviceNameDraft.trim();
    if (!onSetHostRelay || !status || !trimmedName || updatingHostRelay) {
      return;
    }
    setErrorMessage(null);
    setUpdatingHostRelay(true);
    try {
      await onSetHostRelay({
        enabled: status.hostRelayEnabled,
        deviceName: trimmedName
      });
      setDeviceNameDirty(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingHostRelay(false);
    }
  };

  const handleRevokeDevice = async (device: CloudDeviceSummary) => {
    if (!onRevokeDevice || revokingDeviceId) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setRevokingDeviceId(device.deviceId);
    try {
      await onRevokeDevice(device.deviceId);
      setStatusNotice(copy.deviceRevokedNotice(device.name));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setRevokingDeviceId(null);
    }
  };

  const handleLogout = async () => {
    if (!onLogout || loggingOut) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setLoggingOut(true);
    try {
      await onLogout();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setLoggingOut(false);
    }
  };

  const user = status?.user;
  const userInitial = (user?.displayName || user?.email || '?').trim().charAt(0).toUpperCase();
  const lastSyncedLabel = formatClockTime(status?.lastSyncedAt, locale);
  const pairExpiresLabel = formatClockTime(pairQr?.expiresAt, locale);
  const pendingOutboxCount = status?.pendingOutboxCount ?? 0;

  return (
    <DialogShell
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={copy.title}
      description={isSignedIn ? undefined : copy.optionalDescription}
      closeLabel={m.common.close}
      size="sm"
    >
      <div
        onKeyDown={(e) => e.stopPropagation()}
        data-testid="account-sync-dialog-body"
        className="fg-scroll-contain flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pb-6"
      >
        {(errorMessage || status?.error) && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--tone-rose)]"
          >
            <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{errorMessage ?? status?.error}</span>
          </div>
        )}

        {statusNotice && !errorMessage && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-lg bg-[var(--tone-emerald-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--tone-emerald)]"
          >
            <CheckCircle size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{statusNotice}</span>
          </div>
        )}

        {!isSignedIn ? (
          <>
            {/* OAuth 3-Column Row */}
            {onStartOAuth && (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-3 gap-2">
                  {OAUTH_PROVIDERS.map(({ id, label }) => {
                    const busy = startingOAuthProvider === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={Boolean(startingOAuthProvider) || completingOAuth}
                        onClick={() => void handleStartOAuth(id)}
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
                    onSubmit={(e) => void handleCompleteOAuth(e)}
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
                        onChange={(e) => setOauthCodeDraft(e.target.value)}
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
                        onClick={() => {
                          setPendingOAuth(null);
                          setOauthCodeDraft('');
                        }}
                        className="shrink-0 rounded-lg px-2 py-1.5 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        {m.common.cancel}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Hairline Divider */}
            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-[var(--edge-whisper)]" aria-hidden="true" />
              <span className="text-[11.5px] text-[var(--ink-muted)]">{copy.orEmailDivider}</span>
              <span className="h-px flex-1 bg-[var(--edge-whisper)]" aria-hidden="true" />
            </div>

            {/* Email Sign-In Form */}
            <form onSubmit={(e) => void handleEmailSubmit(e)} className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                  {copy.emailLabel}
                </label>
                <input
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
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
                      onClick={() => setAuthMode('password')}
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
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="123456"
                      className={`min-w-0 flex-1 px-3 py-2 font-mono text-[13px] tracking-[0.12em] ${INPUT_FIELD_CLASS}`}
                    />
                    <button
                      type="button"
                      disabled={
                        !email.trim() || !onRequestEmailCode || sendingCode || cooldownSec > 0
                      }
                      onClick={() => void handleRequestEmailCode()}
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
                      onClick={() => setAuthMode('code')}
                      className="text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      {copy.useEmailCode}
                    </button>
                  </div>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={copy.passwordPlaceholder}
                    className={`w-full px-3 py-2 text-[13px] ${INPUT_FIELD_CLASS}`}
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={
                  !onVerifyEmail ||
                  submittingAuth ||
                  !email.trim() ||
                  (authMode === 'code' ? !code.trim() : !password)
                }
                className="mt-1 h-9 w-full rounded-lg bg-[var(--accent)] px-4 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {submittingAuth ? copy.signingIn : copy.signInOrCreate}
              </button>
            </form>
          </>
        ) : (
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
                  <div className="truncate text-[12px] text-[var(--ink-muted)]">
                    {user?.email}
                  </div>
                </div>
              </div>
              {onLogout && (
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  <SignOut size={14} weight="regular" aria-hidden="true" />
                  <span>{loggingOut ? copy.signingOut : copy.signOut}</span>
                </button>
              )}
            </section>

            {/* Section 2: E2EE Sync Passphrase & Real-Time Delta Sync Status */}
            <section className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {copy.e2eeTitle}
                </h3>
                {status?.e2eeUnlocked ? (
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

              {!status?.e2eeUnlocked ? (
                <form onSubmit={(e) => void handleUnlockSync(e)} className="flex flex-col gap-2.5">
                  <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    {copy.e2eePassphraseHint}
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      autoComplete="off"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder={copy.e2eePassphrasePlaceholder}
                      className={`min-w-0 flex-1 px-3 py-2 text-[12.5px] ${INPUT_FIELD_CLASS}`}
                    />
                    <button
                      type="submit"
                      disabled={!onUnlockSync || !passphrase.trim() || unlockingSync}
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

                    {/* Subtle Real-Time Delta Sync Status Line */}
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
                      {status.clockOffsetMs !== undefined &&
                        Math.abs(status.clockOffsetMs) >= 50 && (
                          <span>{copy.clockOffsetLabel(Math.round(status.clockOffsetMs))}</span>
                        )}
                    </div>
                  </div>
                  {onSyncNow && (
                    <button
                      type="button"
                      disabled={syncingNow}
                      onClick={() => void handleSyncNow()}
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
            {onCreatePairToken && (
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
                          onClick={() => void handleCopyPairLink(pairQr.qrPayload)}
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
                            <Copy
                              size={13}
                              weight="regular"
                              className="shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            {copiedPairLink ? copy.cloudQrPairingCopied : copy.cloudQrPairingCopyLink}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={loadingPairQr}
                          data-testid="cloud-pair-refresh-btn"
                          onClick={() => void fetchCloudPairQr()}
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
                      onClick={() => void fetchCloudPairQr()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                      <span>{copy.cloudQrPairingGenerate}</span>
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* Section 4: Logged-In Devices & Host Node */}
            <section className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {copy.devicesSectionTitle(sortedDevices.length)}
                </h3>
                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      status?.relayConnected
                        ? 'bg-[var(--tone-emerald)]'
                        : status?.hostRelayEnabled
                          ? 'bg-[var(--tone-amber)]'
                          : 'bg-[var(--ink-muted)] opacity-50'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {status?.relayConnected
                      ? copy.relayConnected
                      : status?.hostRelayEnabled
                        ? copy.relayConnecting
                        : copy.relayLocalOnly}
                  </span>
                </span>
              </div>

              {/* Inline Device Name */}
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-[12px] text-[var(--ink-secondary)]">
                  {copy.deviceNameLabel}
                </label>
                <input
                  type="text"
                  value={deviceNameDraft}
                  onChange={(e) => {
                    setDeviceNameDraft(e.target.value);
                    setDeviceNameDirty(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && deviceNameDirty) {
                      e.preventDefault();
                      void handleSaveDeviceName();
                    }
                  }}
                  className={`min-w-0 flex-1 px-2.5 py-1.5 text-[12.5px] ${INPUT_FIELD_CLASS}`}
                />
                {deviceNameDirty && onSetHostRelay && (
                  <button
                    type="button"
                    disabled={updatingHostRelay || !deviceNameDraft.trim()}
                    onClick={() => void handleSaveDeviceName()}
                    className="shrink-0 rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    {m.common.save}
                  </button>
                )}
              </div>

              {/* Host-Node Toggle */}
              <div className="flex items-start justify-between gap-3 pt-0.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {copy.hostRelayToggleTitle}
                  </div>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                    {copy.hostRelayToggleDesc}
                  </p>
                </div>
                <Switch
                  checked={Boolean(status?.hostRelayEnabled)}
                  disabled={!onSetHostRelay || updatingHostRelay}
                  onCheckedChange={(checked) => void handleToggleHostRelay(checked)}
                  ariaLabel={copy.hostRelayToggleTitle}
                />
              </div>

              {/* Multi-Instance Logged-In Devices List (macOS/Windows/Linux/iOS/Android/HarmonyOS/Web) */}
              <div
                data-testid="logged-in-devices-list"
                className="flex flex-col divide-y divide-[var(--edge-whisper)] border-t border-[var(--edge-whisper)] pt-1"
              >
                {sortedDevices.length === 0 ? (
                  <p className="py-2.5 text-[12px] text-[var(--ink-muted)]">
                    {copy.noOtherDevices}
                  </p>
                ) : (
                  sortedDevices.map((device) => {
                    const isSelf = device.deviceId === status?.deviceId;
                    const platformLabel = copy.platforms[device.platform] ?? device.platform;
                    const lastActiveLabel = !device.online
                      ? formatLastActive(device.lastSeenAt, copy, locale)
                      : null;
                    const revoking = revokingDeviceId === device.deviceId;
                    return (
                      <div
                        key={device.deviceId}
                        data-device-row={device.deviceId}
                        className="flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          {renderPlatformIcon(device.platform)}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                                {device.name}
                              </span>
                              {isSelf && (
                                <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                                  {copy.thisDeviceTag}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[11.5px] text-[var(--ink-muted)]">
                              <span>{platformLabel}</span>
                              <span> · {formatEngineSummary(device, copy)}</span>
                              {lastActiveLabel && <span> · {lastActiveLabel}</span>}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                device.online
                                  ? 'bg-[var(--tone-emerald)]'
                                  : 'bg-[var(--ink-muted)] opacity-45'
                              }`}
                              aria-hidden="true"
                            />
                            <span>{device.online ? copy.online : copy.offline}</span>
                          </span>

                          {!isSelf && onRevokeDevice && (
                            <button
                              type="button"
                              disabled={Boolean(revokingDeviceId)}
                              data-testid={`revoke-device-${device.deviceId}`}
                              onClick={() => void handleRevokeDevice(device)}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
                            >
                              <Trash size={12} weight="regular" aria-hidden="true" />
                              <span>{revoking ? copy.revokingDevice : copy.revokeDevice}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </DialogShell>
  );
}
