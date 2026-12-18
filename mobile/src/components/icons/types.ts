export interface IconProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
}

export interface FugueMarkProps {
  size?: number;
  color?: string;
}

export type SupportedDevicePlatformIconKind =
  | 'macos'
  | 'windows'
  | 'linux'
  | 'ios'
  | 'android'
  | 'harmonyos'
  | 'harmonyos-pc'
  | 'harmonyos_mobile'
  | 'harmonyos_desktop'
  | 'web';

export interface PlatformDeviceIconProps extends IconProps {
  platform: SupportedDevicePlatformIconKind | (string & {});
}
