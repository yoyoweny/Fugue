import type { CloudAuthProvider, CloudDeviceSummary } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import { isMacDesktopShell, isWindowsDesktopShell } from '../../services/desktop-bridge';
import type { AccountSyncPlatform, OAuthProviderId } from './types';

export interface OAuthProviderMeta {
  id: OAuthProviderId;
  label: string;
}

export const ALL_OAUTH_PROVIDERS: readonly OAuthProviderMeta[] = [
  { id: 'github', label: 'GitHub' },
  { id: 'google', label: 'Google' },
  { id: 'apple', label: 'Apple' }
];

export function resolveAccountSyncPlatform(override?: AccountSyncPlatform): AccountSyncPlatform {
  if (override) {
    return override;
  }
  if (isWindowsDesktopShell()) {
    return 'windows';
  }
  if (isMacDesktopShell()) {
    return 'macos';
  }
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent;
    if (/Win/i.test(ua)) {
      return 'windows';
    }
    if (/Mac/i.test(ua)) {
      return 'macos';
    }
    if (/Linux/i.test(ua)) {
      return 'linux';
    }
  }
  return 'web';
}

/**
 * Returns platform-valid OAuth sign-in providers.
 * Native Apple sign-in is hidden on Windows and Linux to keep parity with platform guidelines.
 */
export function getVisibleOAuthProviders(
  platform: AccountSyncPlatform,
  availableProviders?: readonly CloudAuthProvider[]
): readonly OAuthProviderMeta[] {
  const allowSet =
    availableProviders && availableProviders.length > 0 ? new Set(availableProviders) : null;
  return ALL_OAUTH_PROVIDERS.filter(({ id }) => {
    if (id === 'apple' && (platform === 'windows' || platform === 'linux')) {
      return false;
    }
    if (allowSet && !allowSet.has(id)) {
      return false;
    }
    return true;
  });
}

export function isSafeHttpUrl(url: string | undefined): url is string {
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

export async function copyTextToClipboard(text: string): Promise<void> {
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

export function formatClockTime(
  value: number | string | undefined,
  locale: EffectiveLocale
): string | null {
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

export function formatLastActive(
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

export function formatEngineSummary(
  device: CloudDeviceSummary,
  copy: Messages['accountSync']
): string {
  const ready = device.engines.filter((engine) => engine.available);
  if (ready.length > 0) {
    const names = ready.slice(0, 3).map((engine) => engine.displayName);
    const suffix = ready.length > 3 ? ` +${ready.length - 3}` : '';
    return `${names.join(' · ')}${suffix}`;
  }
  return device.isHostNode ? copy.hostNodeFallback : copy.clientDeviceFallback;
}
