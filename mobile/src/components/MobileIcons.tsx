import React from 'react';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';

export interface IconProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
}

export function DrawerMenuIcon({ size = 20, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="4" y1="7" x2="20" y2="7" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="4" y1="12" x2="16" y2="12" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="4" y1="17" x2="20" y2="17" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function BoltIcon({ size = 15, color = '#ededed', strokeWidth = 1.85 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M13 2L4.5 13.5H12L11 22L19.5 10.5H12L13 2Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function LaptopHostIcon({ size = 16, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="4" y="5" width="16" height="11" rx="2" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="2" y1="19" x2="22" y2="19" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function ChevronDownIcon({ size = 14, color = '#a3a3a3', strokeWidth = 1.85 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Polyline
        points="6 9 12 15 18 9"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ChevronRightIcon({ size = 14, color = '#a3a3a3', strokeWidth = 1.85 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Polyline
        points="9 6 15 12 9 18"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function PlusIcon({ size = 18, color = '#ededed', strokeWidth = 1.85 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="12" y1="5" x2="12" y2="19" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="5" y1="12" x2="19" y2="12" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function NewChatIcon({ size = 19, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 5H6.5C5.67 5 5 5.67 5 6.5V17.5C5 18.33 5.67 19 6.5 19H17.5C18.33 19 19 18.33 19 17.5V12"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
      <Path
        d="M17.5 3.5L20.5 6.5L12 15H9V12L17.5 3.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function MicIcon({ size = 18, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="9" y="3" width="6" height="11" rx="3" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M5.5 11C5.5 14.59 8.41 17.5 12 17.5C15.59 17.5 18.5 14.59 18.5 11"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
      <Line x1="12" y1="17.5" x2="12" y2="21" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function ArrowUpIcon({ size = 18, color = '#121212', strokeWidth = 2.1 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="12" y1="19" x2="12" y2="5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Polyline
        points="6 11 12 5 18 11"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function StopSquareIcon({ size = 14, color = '#121212' }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="5" y="5" width="14" height="14" rx="2.5" fill={color} />
    </Svg>
  );
}

export function CameraIcon({ size = 16, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 8.5C4 7.67 4.67 7 5.5 7H8L9.5 5H14.5L16 7H18.5C19.33 7 20 7.67 20 8.5V17.5C20 18.33 19.33 19 18.5 19H5.5C4.67 19 4 18.33 4 17.5V8.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      <Circle cx="12" cy="13" r="3.2" stroke={color} strokeWidth={strokeWidth} />
    </Svg>
  );
}

export function PhotoIcon({ size = 16, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="4" y="4" width="16" height="16" rx="2.5" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="9" cy="9" r="1.5" fill={color} />
      <Path
        d="M4.5 17L9.5 12.5L13.5 16L16.5 13.5L19.5 17"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function FileDocIcon({ size = 16, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6 3.5H14L18.5 8V19.5C18.5 20.05 18.05 20.5 17.5 20.5H6.5C5.95 20.5 5.5 20.05 5.5 19.5V4.5C5.5 3.95 5.95 3.5 6.5 3.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      <Polyline points="13.5 3.5 13.5 8.5 18.5 8.5" stroke={color} strokeWidth={strokeWidth} />
    </Svg>
  );
}

export function ShieldAlertIcon({ size = 16, color = '#f59e0b', strokeWidth = 1.85 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3L19 6V11.5C19 16.1 15.95 19.95 12 21C8.05 19.95 5 16.1 5 11.5V6L12 3Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      <Line x1="12" y1="8.5" x2="12" y2="13" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx="12" cy="16" r="1" fill={color} />
    </Svg>
  );
}

export function SwarmNodesIcon({ size = 16, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="6" r="2.5" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="6.5" cy="17" r="2.5" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="17.5" cy="17" r="2.5" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="10.7" y1="8.2" x2="7.8" y2="14.7" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="13.3" y1="8.2" x2="16.2" y2="14.7" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="9" y1="17" x2="15" y2="17" stroke={color} strokeWidth={strokeWidth} />
    </Svg>
  );
}

export function GitDiffIcon({ size = 16, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="7" cy="6" r="2.2" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="7" cy="18" r="2.2" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="17" cy="18" r="2.2" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="7" y1="8.2" x2="7" y2="15.8" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M17 15.8V10C17 7.8 15.2 6 13 6H11"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function CanvasSparkleIcon({ size = 15, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3L14.2 9.8L21 12L14.2 14.2L12 21L9.8 14.2L3 12L9.8 9.8L12 3Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function UserCircleIcon({ size = 19, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="9" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="12" cy="9.5" r="2.8" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M6.8 18.5C8 16.3 9.85 15.2 12 15.2C14.15 15.2 16 16.3 17.2 18.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function SlidersIcon({ size = 19, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="4" y1="7" x2="20" y2="7" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx="9" cy="7" r="2.2" fill={color} />
      <Line x1="4" y1="17" x2="20" y2="17" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx="15" cy="17" r="2.2" fill={color} />
    </Svg>
  );
}

export function LockShieldIcon({ size = 16, color = '#22c55e', strokeWidth = 1.8 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="5" y="11" width="14" height="10" rx="2.2" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M8 11V7.5C8 5.29 9.79 3.5 12 3.5C14.21 3.5 16 5.29 16 7.5V11"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
    </Svg>
  );
}

export function QrCodeIcon({ size = 16, color = '#ededed', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="4" y="4" width="6.5" height="6.5" rx="1" stroke={color} strokeWidth={strokeWidth} />
      <Rect x="13.5" y="4" width="6.5" height="6.5" rx="1" stroke={color} strokeWidth={strokeWidth} />
      <Rect x="4" y="13.5" width="6.5" height="6.5" rx="1" stroke={color} strokeWidth={strokeWidth} />
      <Path d="M14 14H17V17M17 20H20V14" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function CheckIcon({ size = 15, color = '#22c55e', strokeWidth = 2.1 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Polyline
        points="5 12.5 10 17.5 19 7"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function CloseIcon({ size = 18, color = '#a3a3a3', strokeWidth = 1.85 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="6" y1="6" x2="18" y2="18" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="18" y1="6" x2="6" y2="18" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function AppleLogoIcon({ size = 16, color = '#121212' }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M16.365 12.64c-.02-2.14 1.75-3.17 1.83-3.22-1-1.46-2.55-1.66-3.1-1.68-1.32-.14-2.58.78-3.25.78-.67 0-1.7-.76-2.8-.74-1.44.02-2.77.84-3.51 2.13-1.5 2.6-.38 6.44 1.07 8.55.71 1.03 1.56 2.18 2.67 2.14 1.07-.04 1.48-.69 2.78-.69 1.3 0 1.67.69 2.8.67 1.16-.02 1.89-1.05 2.6-2.08.82-1.2 1.16-2.36 1.18-2.42-.03-.01-2.25-.86-2.27-3.44ZM14.23 6.32c.59-.72.99-1.71.88-2.7-.85.03-1.88.57-2.49 1.28-.54.63-1.02 1.64-.89 2.61.95.07 1.91-.48 2.5-1.19Z" />
    </Svg>
  );
}
