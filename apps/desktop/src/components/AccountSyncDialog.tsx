import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AppleLogo,
  ArrowClockwise,
  ArrowSquareOut,
  CaretRight,
  CheckCircle,
  Desktop,
  DeviceMobile,
  GithubLogo,
  Globe,
  GoogleLogo,
  Laptop,
  LockSimple,
  LockSimpleOpen,
  SignOut,
  WarningCircle
} from '@phosphor-icons/react';
import type {
  CloudAuthProvider,
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudConnectionStatus,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudLogoutRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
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
import { getMessages, type EffectiveLocale } from '../i18n';
import { openExternalUrl } from '../services/desktop-bridge';
import { INPUT_FIELD_CLASS } from './settings/shared';
import { DialogShell } from './ui/DialogShell';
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
      return <Laptop size={15} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />;
    case 'windows':
    case 'linux':
      return <Desktop size={15} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />;
    case 'ios':
    case 'android':
      return (
        <DeviceMobile size={15} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
      );
    case 'web':
      return <Globe size={15} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />;
  }
}

function formatSyncTime(ts: number | undefined, locale: EffectiveLocale): string | null {
  if (!ts || !Number.isFinite(ts)) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).format(new Date(ts));
  } catch {
    return null;
  }
}

function formatEngineSummary(device: CloudDeviceSummary, zh: boolean): string {
  const ready = device.engines.filter((engine) => engine.available);
  if (ready.length > 0) {
    const names = ready.slice(0, 3).map((engine) => engine.displayName);
    const suffix = ready.length > 3 ? ` +${ready.length - 3}` : '';
    return `${names.join(' · ')}${suffix}`;
  }
  return device.isHostNode
    ? zh
      ? '托管节点'
      : 'Host node'
    : zh
      ? '客户端设备'
      : 'Client device';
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
  onSetHostRelay
}: AccountSyncDialogProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  // Signed-out auth state
  const [email, setEmail] = useState('');
  const [authMode, setAuthMode] = useState<'code' | 'password'>('code');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [serverUrlDraft, setServerUrlDraft] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [pendingOAuth, setPendingOAuth] = useState<PendingOAuthState | null>(null);
  const [oauthCodeDraft, setOauthCodeDraft] = useState('');

  // Signed-in sync & host-node state
  const [passphrase, setPassphrase] = useState('');
  const [deviceNameDraft, setDeviceNameDraft] = useState('');
  const [deviceNameDirty, setDeviceNameDirty] = useState(false);

  // Busy & feedback states
  const [sendingCode, setSendingCode] = useState(false);
  const [submittingAuth, setSubmittingAuth] = useState(false);
  const [startingOAuthProvider, setStartingOAuthProvider] = useState<OAuthProviderId | null>(null);
  const [completingOAuth, setCompletingOAuth] = useState(false);
  const [unlockingSync, setUnlockingSync] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [updatingHostRelay, setUpdatingHostRelay] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setPassphrase('');
    setPendingOAuth(null);
    setOauthCodeDraft('');
    setDevCodeHint(null);
    setServerUrlDraft(status?.serverUrl ?? '');
    setDeviceNameDraft(status?.deviceName ?? '');
    setDeviceNameDirty(false);
  }, [open, status?.loggedIn, status?.serverUrl, status?.deviceName]);

  useEffect(() => {
    if (cooldownSec <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const isSignedIn = Boolean(status?.loggedIn && status.user);
  const effectiveServerUrl = serverUrlDraft.trim() || status?.serverUrl?.trim() || undefined;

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

  const handleRequestEmailCode = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !onRequestEmailCode || sendingCode || cooldownSec > 0) {
      return;
    }
    setErrorMessage(null);
    setStatusNotice(null);
    setSendingCode(true);
    try {
      const result = await onRequestEmailCode({
        email: trimmedEmail,
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {})
      });
      setCooldownSec(Math.min(60, Math.max(15, Math.round(result.expiresInSec / 5) || 60)));
      if (result.devCodeHint) {
        setDevCodeHint(result.devCodeHint);
        setCode(result.devCodeHint);
      } else {
        setDevCodeHint(null);
      }
      setStatusNotice(
        zh
          ? '验证码已发送，请查收邮箱（6 位数字）。'
          : 'Verification code sent. Check your inbox for the 6-digit code.'
      );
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
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {}),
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
      const res = await onStartOAuth({
        provider,
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {})
      });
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
        state: pendingOAuth.state,
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {})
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
      setStatusNotice(
        zh ? '端到端加密已解锁并完成同步。' : 'End-to-end encryption unlocked and synced.'
      );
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
      setStatusNotice(zh ? '已完成加密同步。' : 'Encrypted sync complete.');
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
  const lastSyncedLabel = formatSyncTime(status?.lastSyncedAt, locale);

  return (
    <DialogShell
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={zh ? '多端账号与加密同步' : 'Account & Encrypted Sync'}
      description={
        isSignedIn
          ? undefined
          : zh
            ? '完全可选：登录后在多台电脑与手机间零知识端到端同步配置、记忆与对话，并可远程操控本机智能体。'
            : 'Optional: sign in for zero-knowledge end-to-end sync across devices and remote control of local agents.'
      }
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
                        <span>{busy ? (zh ? '打开中…' : 'Opening…') : label}</span>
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
                      <span>
                        {zh
                          ? '已在浏览器打开授权页，完成后请粘贴授权码：'
                          : 'Browser opened for authorization. Paste the callback code below:'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void openExternalUrl(pendingOAuth.authorizeUrl)}
                        className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
                      >
                        <span>{zh ? '重开' : 'Reopen'}</span>
                        <ArrowSquareOut size={12} weight="regular" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        autoComplete="off"
                        value={oauthCodeDraft}
                        onChange={(e) => setOauthCodeDraft(e.target.value)}
                        placeholder={zh ? '输入或粘贴 OAuth 授权码' : 'Paste OAuth authorization code'}
                        className={`min-w-0 flex-1 px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                      />
                      <button
                        type="submit"
                        disabled={!oauthCodeDraft.trim() || completingOAuth}
                        className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                      >
                        {completingOAuth
                          ? zh
                            ? '验证中…'
                            : 'Verifying…'
                          : zh
                            ? '完成登录'
                            : 'Complete'}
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
              <span className="text-[11.5px] text-[var(--ink-muted)]">
                {zh ? '或使用邮箱登录' : 'Or sign in with email'}
              </span>
              <span className="h-px flex-1 bg-[var(--edge-whisper)]" aria-hidden="true" />
            </div>

            {/* Email Sign-In Form */}
            <form onSubmit={(e) => void handleEmailSubmit(e)} className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                  {zh ? '邮箱地址' : 'Email address'}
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
                      {zh ? '6 位邮箱验证码' : '6-digit verification code'}
                    </label>
                    <button
                      type="button"
                      onClick={() => setAuthMode('password')}
                      className="text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      {zh ? '改用密码登录' : 'Use password'}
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
                      disabled={!email.trim() || !onRequestEmailCode || sendingCode || cooldownSec > 0}
                      onClick={() => void handleRequestEmailCode()}
                      className="h-[38px] shrink-0 rounded-lg bg-[var(--surface-field)] px-3 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      {sendingCode
                        ? zh
                          ? '发送中…'
                          : 'Sending…'
                        : cooldownSec > 0
                          ? `${cooldownSec}s`
                          : zh
                            ? '获取验证码'
                            : 'Send code'}
                    </button>
                  </div>
                  {devCodeHint && (
                    <p className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                      {zh ? `本地测试验证码：${devCodeHint}` : `Local dev code: ${devCodeHint}`}
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                      {zh ? '登录密码' : 'Password'}
                    </label>
                    <button
                      type="button"
                      onClick={() => setAuthMode('code')}
                      className="text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      {zh ? '改用邮箱验证码' : 'Use email code'}
                    </button>
                  </div>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={zh ? '输入账号密码' : 'Enter password'}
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
                {submittingAuth
                  ? zh
                    ? '登录中…'
                    : 'Signing in…'
                  : zh
                    ? '登录 / 注册'
                    : 'Sign in / Create account'}
              </button>
            </form>

            {/* Collapsed-by-default Self-Hosted Server URL */}
            <details className="group border-t border-[var(--edge-whisper)] pt-3">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors select-none">
                <CaretRight
                  size={12}
                  weight="bold"
                  className="transition-transform group-open:rotate-90"
                  aria-hidden="true"
                />
                <span>{zh ? '自托管服务器地址' : 'Self-hosted server URL'}</span>
              </summary>
              <div className="mt-3 flex flex-col gap-1.5">
                <input
                  type="url"
                  autoComplete="off"
                  value={serverUrlDraft}
                  onChange={(e) => setServerUrlDraft(e.target.value)}
                  placeholder="https://cloud.fugue.dev"
                  className={`w-full px-3 py-1.5 font-mono text-[12px] ${INPUT_FIELD_CLASS}`}
                />
                <p className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                  {zh
                    ? '留空将使用默认官方同步服务；也可指向你自行部署的 Fugue Cloud 实例。'
                    : 'Leave default for Fugue Cloud, or point to your own self-hosted Fugue Cloud instance.'}
                </p>
              </div>
            </details>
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
                  <span>{loggingOut ? (zh ? '退出中…' : 'Signing out…') : zh ? '退出登录' : 'Sign out'}</span>
                </button>
              )}
            </section>

            {/* Section 2: E2EE Sync Passphrase */}
            <section className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {zh ? '端到端加密同步' : 'End-to-End Encrypted Sync'}
                </h3>
                {status?.e2eeUnlocked ? (
                  <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--tone-emerald)]">
                    <LockSimple size={13} weight="fill" aria-hidden="true" />
                    <span>{zh ? '已就绪' : 'Ready'}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--tone-amber)]">
                    <LockSimpleOpen size={13} weight="regular" aria-hidden="true" />
                    <span>{zh ? '需解锁同步' : 'Locked'}</span>
                  </span>
                )}
              </div>

              {!status?.e2eeUnlocked ? (
                <form onSubmit={(e) => void handleUnlockSync(e)} className="flex flex-col gap-2.5">
                  <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    {zh
                      ? '设置或输入同步口令以在本地派生 AES-256-GCM 密钥。服务器只保存密文，永不接触你的 API Key 或聊天内容。'
                      : 'Enter your sync passphrase to derive an AES-256-GCM key locally. The server only stores ciphertext and never sees your API keys or chats.'}
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      autoComplete="off"
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder={zh ? '输入端到端同步口令' : 'Enter E2EE sync passphrase'}
                      className={`min-w-0 flex-1 px-3 py-2 text-[12.5px] ${INPUT_FIELD_CLASS}`}
                    />
                    <button
                      type="submit"
                      disabled={!onUnlockSync || !passphrase.trim() || unlockingSync}
                      className="h-[38px] shrink-0 rounded-lg bg-[var(--accent)] px-3.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                    >
                      {unlockingSync
                        ? zh
                          ? '解锁中…'
                          : 'Unlocking…'
                        : zh
                          ? '解锁并同步'
                          : 'Unlock & sync'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex flex-col gap-0.5">
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--ink-primary)]">
                      <span>{zh ? '端到端加密已就绪' : 'End-to-end encryption active'}</span>
                      {status.keyFingerprint && (
                        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                          {status.keyFingerprint.slice(0, 12)}
                        </span>
                      )}
                    </div>
                    {lastSyncedLabel && (
                      <span className="text-[11.5px] text-[var(--ink-muted)] tabular-nums">
                        {zh ? `上次同步 ${lastSyncedLabel}` : `Last synced ${lastSyncedLabel}`}
                      </span>
                    )}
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
                      <span>{syncingNow ? (zh ? '同步中…' : 'Syncing…') : zh ? '立即同步' : 'Sync now'}</span>
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Section 3: Online Devices & Host Node */}
            <section className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {zh ? '在线设备与本机托管节点' : 'Online Devices & Host Node'}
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
                      ? zh
                        ? '中继在线'
                        : 'Relay connected'
                      : status?.hostRelayEnabled
                        ? zh
                          ? '正在连接中继'
                          : 'Connecting relay'
                        : zh
                          ? '仅本地运行'
                          : 'Local only'}
                  </span>
                </span>
              </div>

              {/* Inline Device Name */}
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-[12px] text-[var(--ink-secondary)]">
                  {zh ? '本机名称' : 'Device name'}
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
                    {zh
                      ? '允许其他设备远程调用本机智能体'
                      : 'Allow other devices to invoke local agents'}
                  </div>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                    {zh
                      ? '开启后，手机或其他电脑可通过加密中继直接调度本机工作区与订阅智能体。'
                      : 'Lets your phone or other desktops invoke workspaces and native agents on this machine.'}
                  </p>
                </div>
                <Switch
                  checked={Boolean(status?.hostRelayEnabled)}
                  disabled={!onSetHostRelay || updatingHostRelay}
                  onCheckedChange={(checked) => void handleToggleHostRelay(checked)}
                  ariaLabel={
                    zh
                      ? '允许其他设备远程调用本机智能体'
                      : 'Allow other devices to invoke local agents'
                  }
                />
              </div>

              {/* Connected Devices List */}
              <div className="flex flex-col divide-y divide-[var(--edge-whisper)] border-t border-[var(--edge-whisper)] pt-1">
                {sortedDevices.length === 0 ? (
                  <p className="py-2.5 text-[12px] text-[var(--ink-muted)]">
                    {zh ? '当前仅本机已登录，在另一台设备登录即可实时互联。' : 'Only this device is connected so far. Sign in on another device to link them.'}
                  </p>
                ) : (
                  sortedDevices.map((device) => {
                    const isSelf = device.deviceId === status?.deviceId;
                    return (
                      <div
                        key={device.deviceId}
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
                                  {zh ? '(本机)' : '(This device)'}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[11.5px] text-[var(--ink-muted)]">
                              {formatEngineSummary(device, zh)}
                            </div>
                          </div>
                        </div>

                        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              device.online
                                ? 'bg-[var(--tone-emerald)]'
                                : 'bg-[var(--ink-muted)] opacity-45'
                            }`}
                            aria-hidden="true"
                          />
                          <span>
                            {device.online
                              ? zh
                                ? '在线'
                                : 'Online'
                              : zh
                                ? '离线'
                                : 'Offline'}
                          </span>
                        </span>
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
