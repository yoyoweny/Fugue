export type ResolvedMobileLocale = 'zh-CN' | 'en';

export type MobileErrorCodeKey =
  | 'ERR_MISSING_API_KEY'
  | 'ERR_HOST_OFFLINE'
  | 'ERR_AUTH_FAILED'
  | 'ERR_RATE_LIMIT'
  | 'ERR_NETWORK'
  | 'ERR_E2EE_PASSPHRASE'
  | 'ERR_LAN_UNREACHABLE'
  | 'ERR_RPC_FAILED';

export interface LocalizedUiErrorCopy {
  title: string;
  detail: string;
  primaryAction: string;
  secondaryAction?: string;
}

import type { MobileChatStrings } from './chat';
import type { MobileCommonStrings } from './common';
import type { MobileSettingsStrings } from './settings';
import type { MobileSyncStrings } from './sync';

export type { MobileChatStrings, MobileCommonStrings, MobileSettingsStrings, MobileSyncStrings };

export interface MobileStrings
  extends MobileCommonStrings,
    MobileChatStrings,
    MobileSettingsStrings,
    MobileSyncStrings {}
