import React from 'react';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';
import type { FugueMarkProps, IconProps, PlatformDeviceIconProps } from './types';

/**
 * Fugue brand mark — exact 1:1 port of desktop Swiss curved-shoulder diagonal-cut "F" (H2).
 */
export function FugueMark({ size = 20, color = '#EFEFF1' }: FugueMarkProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 240 240" fill="none">
      <Path
        d="M 60.00 78.00 A 40.00 40.00 0 0 1 100.00 38.00 L 170.00 38.00 A 12.00 12.00 0 0 1 182.00 50.00 L 182.00 68.00 A 12.00 12.00 0 0 1 170.00 80.00 L 114.72 80.00 A 6.72 6.72 0 0 0 108.00 86.72 L 108.00 91.51 A 6.00 6.00 0 0 1 106.24 95.76 L 70.24 131.76 A 6.00 6.00 0 0 1 60.00 127.51 Z"
        fill={color}
      />
      <Path
        d="M 116.24 105.76 A 6.00 6.00 0 0 1 120.49 104.00 L 156.00 104.00 A 12.00 12.00 0 0 1 168.00 116.00 L 168.00 132.00 A 12.00 12.00 0 0 1 156.00 144.00 L 118.00 144.00 A 10.00 10.00 0 0 0 108.00 154.00 L 108.00 190.00 A 12.00 12.00 0 0 1 96.00 202.00 L 72.00 202.00 A 12.00 12.00 0 0 1 60.00 190.00 L 60.00 164.49 A 6.00 6.00 0 0 1 61.76 160.24 Z"
        fill={color}
      />
    </Svg>
  );
}

export function LaptopHostIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="4"
        y="5"
        width="16"
        height="11"
        rx="2"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="2.5" y1="19" x2="21.5" y2="19" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function SparkleEngineIcon({ size = 15, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3.5L14.1 9.9L20.5 12L14.1 14.1L12 20.5L9.9 14.1L3.5 12L9.9 9.9L12 3.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function CanvasSparkleIcon({ size = 16, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3.5L14.1 9.9L20.5 12L14.1 14.1L12 20.5L9.9 14.1L3.5 12L9.9 9.9L12 3.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function AppleLogoIcon({ size = 16, color = '#111214' }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M16.365 12.64c-.02-2.14 1.75-3.17 1.83-3.22-1-1.46-2.55-1.66-3.1-1.68-1.32-.14-2.58.78-3.25.78-.67 0-1.7-.76-2.8-.74-1.44.02-2.77.84-3.51 2.13-1.5 2.6-.38 6.44 1.07 8.55.71 1.03 1.56 2.18 2.67 2.14 1.07-.04 1.48-.69 2.78-.69 1.3 0 1.67.69 2.8.67 1.16-.02 1.89-1.05 2.6-2.08.82-1.2 1.16-2.36 1.18-2.42-.03-.01-2.25-.86-2.27-3.44ZM14.23 6.32c.59-.72.99-1.71.88-2.7-.85.03-1.88.57-2.49 1.28-.54.63-1.02 1.64-.89 2.61.95.07 1.91-.48 2.5-1.19Z" />
    </Svg>
  );
}

export function GoogleLogoIcon({ size = 17 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M21.35 12.21c0-.69-.06-1.36-.18-2.01H12v3.81h5.25c-.23 1.22-.92 2.26-1.95 2.95v2.45h3.15c1.85-1.7 2.9-4.21 2.9-7.2Z"
        fill="#4285F4"
      />
      <Path
        d="M12 21.73c2.63 0 4.84-.87 6.45-2.36l-3.15-2.45c-.87.59-1.99.94-3.3.94-2.54 0-4.69-1.71-5.46-4.02H3.28v2.53A9.73 9.73 0 0 0 12 21.73Z"
        fill="#34A853"
      />
      <Path
        d="M6.54 13.84a5.85 5.85 0 0 1 0-3.68V7.63H3.28a9.73 9.73 0 0 0 0 8.74l3.26-2.53Z"
        fill="#FBBC05"
      />
      <Path
        d="M12 6.14c1.43 0 2.71.49 3.72 1.46l2.79-2.79C16.83 3.24 14.62 2.27 12 2.27a9.73 9.73 0 0 0-8.72 5.36l3.26 2.53c.77-2.31 2.92-4.02 5.46-4.02Z"
        fill="#EA4335"
      />
    </Svg>
  );
}

export function GitHubLogoIcon({ size = 17, color = '#EFEFF1' }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </Svg>
  );
}

export function SmartphoneIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="6.5"
        y="3"
        width="11"
        height="18"
        rx="2.4"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="10.5" y1="18" x2="13.5" y2="18" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

/**
 * 7-Platform unified `24×24 / 1.75px` linear device icon:
 * `macos` | `windows` | `linux` | `ios` | `android` | `harmonyos` | `harmonyos-pc` | `web`
 */
export function PlatformDeviceIcon({
  platform,
  size = 18,
  color = '#EFEFF1',
  strokeWidth = 1.75
}: PlatformDeviceIconProps) {
  const normalized = platform.toLowerCase();

  switch (normalized) {
    case 'macos':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x="4"
            y="5"
            width="16"
            height="11"
            rx="2"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Line x1="10.8" y1="5.2" x2="13.2" y2="5.2" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
          <Line x1="2.5" y1="19" x2="21.5" y2="19" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      );

    case 'windows':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x="3.5"
            y="4.5"
            width="17"
            height="12"
            rx="2"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Line x1="12" y1="6.8" x2="12" y2="14.2" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
          <Line x1="8" y1="10.5" x2="16" y2="10.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
          <Line x1="8.5" y1="19.5" x2="15.5" y2="19.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      );

    case 'linux':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x="3.5"
            y="4.5"
            width="17"
            height="12"
            rx="2"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Polyline
            points="7.5 8.8 10 10.6 7.5 12.4"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Line x1="11.8" y1="12.4" x2="15" y2="12.4" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
          <Line x1="8.5" y1="19.5" x2="15.5" y2="19.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      );

    case 'ios':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x="6.5"
            y="3"
            width="11"
            height="18"
            rx="2.6"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Line x1="10.5" y1="5.6" x2="13.5" y2="5.6" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
          <Line x1="10.3" y1="18.3" x2="13.7" y2="18.3" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      );

    case 'android':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x="6.5"
            y="3"
            width="11"
            height="18"
            rx="2.3"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Circle cx="12" cy="5.6" r="0.85" fill={color} />
          <Line x1="10.5" y1="18.2" x2="13.5" y2="18.2" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      );

    case 'harmonyos':
    case 'harmonyos_mobile':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x="6.5"
            y="3"
            width="11"
            height="18"
            rx="2.5"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Circle cx="12" cy="11.2" r="2.1" stroke={color} strokeWidth={strokeWidth} />
          <Line x1="9.2" y1="14.6" x2="14.8" y2="14.6" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      );

    case 'harmonyos-pc':
    case 'harmonyos_desktop':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect
            x="4"
            y="5"
            width="16"
            height="11"
            rx="2"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Circle cx="12" cy="9.8" r="1.9" stroke={color} strokeWidth={strokeWidth} />
          <Line x1="9.2" y1="13" x2="14.8" y2="13" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
          <Line x1="2.5" y1="19" x2="21.5" y2="19" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      );

    case 'web':
    default:
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth={strokeWidth} />
          <Line x1="3.8" y1="12" x2="20.2" y2="12" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
          <Path
            d="M12 3.5C14.3 5.8 15.5 8.8 15.5 12C15.5 15.2 14.3 18.2 12 20.5C9.7 18.2 8.5 15.2 8.5 12C8.5 8.8 9.7 5.8 12 3.5Z"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );
  }
}
