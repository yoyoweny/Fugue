import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CloudCreatePairTokenRpcResult, CloudDeviceSummary } from '@fugue/protocol';
import type { Messages } from '../../i18n';
import { openExternalUrl } from '../../services/desktop-bridge';
import { copyTextToClipboard } from './helpers';
import type { AccountSyncDialogProps, OAuthProviderId, PendingOAuthState } from './types';

export function useAccountSyncController(
  props: AccountSyncDialogProps,
  copy: Messages['accountSync']
) {
  const {
    open,
    status,
    onRequestEmailCode,
    onVerifyEmail,
    onStartOAuth,
    onCompleteOAuth,
    onLogout,
    onDeleteAccount,
    onUnlockSync,
    onSyncNow,
    onSetHostRelay,
    onRevokeDevice,
    onCreatePairToken
  } = props;

  const [email, setEmail] = useState('');
  const [authMode, setAuthMode] = useState<'code' | 'password'>('code');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [pendingOAuth, setPendingOAuth] = useState<PendingOAuthState | null>(null);
  const [oauthCodeDraft, setOauthCodeDraft] = useState('');
  const [customServerUrl, setCustomServerUrl] = useState('');
  const [advancedServerOpen, setAdvancedServerOpen] = useState(false);

  const [passphrase, setPassphrase] = useState('');
  const [deviceNameDraft, setDeviceNameDraft] = useState('');
  const [deviceNameDirty, setDeviceNameDirty] = useState(false);
  const [pairQr, setPairQr] = useState<CloudCreatePairTokenRpcResult | null>(null);
  const [loadingPairQr, setLoadingPairQr] = useState(false);
  const [pairQrError, setPairQrError] = useState<string | null>(null);
  const [copiedPairLink, setCopiedPairLink] = useState(false);

  const [sendingCode, setSendingCode] = useState(false);
  const [submittingAuth, setSubmittingAuth] = useState(false);
  const [startingOAuthProvider, setStartingOAuthProvider] = useState<OAuthProviderId | null>(null);
  const [completingOAuth, setCompletingOAuth] = useState(false);
  const [unlockingSync, setUnlockingSync] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [updatingHostRelay, setUpdatingHostRelay] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const pairRequestSeqRef = useRef(0);
  const deletedNoticePendingRef = useRef(false);
  const isSignedIn = Boolean(status?.loggedIn && status.user);
  const effectiveServerUrl = customServerUrl.trim() || undefined;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      deletedNoticePendingRef.current = false;
      setPairQr(null);
      setPairQrError(null);
      setCopiedPairLink(false);
      setConfirmDeleteAccount(false);
      return;
    }
    setErrorMessage(null);
    if (deletedNoticePendingRef.current && !status?.loggedIn) {
      deletedNoticePendingRef.current = false;
      setStatusNotice(copy.accountDeletedNotice);
    } else {
      setStatusNotice(null);
    }
    setPassphrase('');
    setPendingOAuth(null);
    setOauthCodeDraft('');
    setDevCodeHint(null);
    setCopiedPairLink(false);
    setAdvancedServerOpen(false);
    setConfirmDeleteAccount(false);
    setDeviceNameDraft(status?.deviceName ?? '');
    setDeviceNameDirty(false);
  }, [open, status?.loggedIn, status?.deviceName, copy.accountDeletedNotice]);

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
    return [...status.devices].sort((a, b) => {
      if (a.deviceId === status.deviceId && b.deviceId !== status.deviceId) return -1;
      if (b.deviceId === status.deviceId && a.deviceId !== status.deviceId) return 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return b.lastSeenAt - a.lastSeenAt;
    });
  }, [status]);

  const runAction = async (
    setBusy: (busy: boolean) => void,
    task: () => Promise<void>
  ) => {
    setErrorMessage(null);
    setStatusNotice(null);
    setBusy(true);
    try {
      await task();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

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
    if (!trimmedEmail || !onRequestEmailCode || sendingCode || cooldownSec > 0) return;
    await runAction(setSendingCode, async () => {
      const result = await onRequestEmailCode({
        email: trimmedEmail,
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {})
      });
      setCooldownSec(Math.min(60, Math.max(15, Math.round(result.expiresInSec / 5) || 60)));
      setDevCodeHint(result.devCodeHint ?? null);
      if (result.devCodeHint) setCode(result.devCodeHint);
      setStatusNotice(copy.codeSentNotice);
    });
  };

  const handleEmailSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !onVerifyEmail || submittingAuth) return;
    if ((authMode === 'code' && !code.trim()) || (authMode === 'password' && !password)) return;
    await runAction(setSubmittingAuth, async () => {
      await onVerifyEmail({
        email: trimmedEmail,
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {}),
        ...(authMode === 'code' ? { code: code.trim() } : { password })
      });
      setCode('');
      setPassword('');
      setDevCodeHint(null);
    });
  };

  const handleStartOAuth = async (provider: OAuthProviderId) => {
    if (!onStartOAuth || startingOAuthProvider) return;
    setErrorMessage(null);
    setStatusNotice(null);
    setStartingOAuthProvider(provider);
    try {
      const res = await onStartOAuth({
        provider,
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {})
      });
      setPendingOAuth({ provider, state: res.state, authorizeUrl: res.authorizeUrl });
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
    if (!pendingOAuth || !onCompleteOAuth || !oauthCodeDraft.trim() || completingOAuth) return;
    await runAction(setCompletingOAuth, async () => {
      await onCompleteOAuth({
        provider: pendingOAuth.provider,
        code: oauthCodeDraft.trim(),
        state: pendingOAuth.state,
        ...(effectiveServerUrl ? { serverUrl: effectiveServerUrl } : {})
      });
      setPendingOAuth(null);
      setOauthCodeDraft('');
    });
  };

  const handleUnlockSync = async (event: FormEvent) => {
    event.preventDefault();
    if (!onUnlockSync || !passphrase.trim() || unlockingSync) return;
    await runAction(setUnlockingSync, async () => {
      await onUnlockSync({ passphrase });
      setPassphrase('');
      setStatusNotice(copy.unlockedNotice);
    });
  };

  const handleSyncNow = async () => {
    if (!onSyncNow || syncingNow) return;
    await runAction(setSyncingNow, async () => {
      await onSyncNow();
      setStatusNotice(copy.syncedNotice);
    });
  };

  const handleSetHostRelay = async (enabled: boolean, deviceName?: string) => {
    if (!onSetHostRelay || updatingHostRelay) return;
    await runAction(setUpdatingHostRelay, async () => {
      const trimmed = deviceName?.trim();
      await onSetHostRelay({ enabled, ...(trimmed ? { deviceName: trimmed } : {}) });
      setDeviceNameDirty(false);
    });
  };

  const handleRevokeDevice = async (device: CloudDeviceSummary) => {
    if (!onRevokeDevice || revokingDeviceId) return;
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
    if (!onLogout || loggingOut) return;
    setConfirmDeleteAccount(false);
    await runAction(setLoggingOut, async () => {
      await onLogout();
    });
  };

  const handleDeleteAccount = async () => {
    if (!onDeleteAccount || deletingAccount) return;
    deletedNoticePendingRef.current = true;
    await runAction(setDeletingAccount, async () => {
      try {
        await onDeleteAccount();
        setConfirmDeleteAccount(false);
        setStatusNotice(copy.accountDeletedNotice);
      } catch (err) {
        deletedNoticePendingRef.current = false;
        throw err;
      }
    });
  };

  return {
    isSignedIn,
    sortedDevices,
    email, setEmail,
    authMode, setAuthMode,
    code, setCode,
    password, setPassword,
    devCodeHint,
    cooldownSec,
    pendingOAuth, setPendingOAuth,
    oauthCodeDraft, setOauthCodeDraft,
    customServerUrl, setCustomServerUrl,
    advancedServerOpen, setAdvancedServerOpen,
    passphrase, setPassphrase,
    deviceNameDraft, setDeviceNameDraft,
    deviceNameDirty, setDeviceNameDirty,
    pairQr,
    loadingPairQr,
    pairQrError,
    copiedPairLink,
    sendingCode,
    submittingAuth,
    startingOAuthProvider,
    completingOAuth,
    unlockingSync,
    syncingNow,
    updatingHostRelay,
    revokingDeviceId,
    loggingOut,
    confirmDeleteAccount,
    setConfirmDeleteAccount,
    deletingAccount,
    errorMessage,
    statusNotice,
    fetchCloudPairQr,
    handleCopyPairLink,
    handleRequestEmailCode,
    handleEmailSubmit,
    handleStartOAuth,
    handleCompleteOAuth,
    handleUnlockSync,
    handleSyncNow,
    handleSetHostRelay,
    handleRevokeDevice,
    handleLogout,
    handleDeleteAccount
  };
}
