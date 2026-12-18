import {
  AppleLogo,
  Desktop,
  DeviceMobile,
  GithubLogo,
  Globe,
  GoogleLogo,
  Laptop
} from '@phosphor-icons/react';
import type { CloudDevicePlatform } from '@fugue/protocol';
import type { OAuthProviderId } from './types';

export function renderOAuthIcon(provider: OAuthProviderId) {
  switch (provider) {
    case 'github':
      return <GithubLogo size={15} weight="regular" aria-hidden="true" />;
    case 'google':
      return <GoogleLogo size={15} weight="regular" aria-hidden="true" />;
    case 'apple':
      return <AppleLogo size={15} weight="fill" aria-hidden="true" />;
  }
}

export function renderPlatformIcon(platform: CloudDevicePlatform) {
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
