import type {
  CloudAuthProvider,
  CloudCompleteOAuthRpcParams,
  CloudCompleteOAuthRpcResult,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudDeleteAccountRpcResult,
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
import type { EffectiveLocale } from '../../i18n';

export type OAuthProviderId = Exclude<CloudAuthProvider, 'email'>;

export type AccountSyncPlatform = 'macos' | 'windows' | 'linux' | 'web';

export interface PendingOAuthState {
  provider: OAuthProviderId;
  state: string;
  authorizeUrl: string;
}

export interface AccountSyncDialogProps {
  open: boolean;
  onClose: () => void;
  locale: EffectiveLocale;
  status: CloudConnectionStatus | null;
  /** Optional platform override (auto-detected from desktop bridge / userAgent when omitted). */
  platform?: AccountSyncPlatform;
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
  onDeleteAccount?: () => Promise<CloudDeleteAccountRpcResult | CloudConnectionStatus | void>;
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
