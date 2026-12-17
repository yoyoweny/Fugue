import React from 'react';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';

export interface IconProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
}

export interface FugueMarkProps {
  size?: number;
  color?: string;
}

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

export function DrawerMenuIcon({ size = 20, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="4" y1="9" x2="20" y2="9" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <Line x1="4" y1="15" x2="14.5" y2="15" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function BoltIcon({ size = 16, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M13 2.5L4.5 13.5H12L11 21.5L19.5 10.5H12L13 2.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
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

export function ChevronDownIcon({ size = 14, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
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

export function ChevronUpIcon({ size = 14, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Polyline
        points="18 15 12 9 6 15"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ChevronRightIcon({ size = 14, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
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

export function ChevronLeftIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Polyline
        points="15 18 9 12 15 6"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function PlusIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="12" y1="5" x2="12" y2="19" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <Line x1="5" y1="12" x2="19" y2="12" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function NewChatIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 5H6.5C5.67 5 5 5.67 5 6.5V17.5C5 18.33 5.67 19 6.5 19H17.5C18.33 19 19 18.33 19 17.5V12"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M17.5 3.5L20.5 6.5L12 15H9V12L17.5 3.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function MicIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="9"
        y="3"
        width="6"
        height="11"
        rx="3"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M5.5 11C5.5 14.59 8.41 17.5 12 17.5C15.59 17.5 18.5 14.59 18.5 11"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="12" y1="17.5" x2="12" y2="21" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function ArrowUpIcon({ size = 18, color = '#111214', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="12" y1="19" x2="12" y2="5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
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

export function ArrowRightIcon({ size = 18, color = '#111214', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="5" y1="12" x2="19" y2="12" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <Polyline
        points="13 6 19 12 13 18"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function StopSquareIcon({ size = 14, color = '#111214', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="5.5"
        y="5.5"
        width="13"
        height="13"
        rx="2.5"
        fill={color}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function CameraIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 8.5C4 7.67 4.67 7 5.5 7H8L9.5 5H14.5L16 7H18.5C19.33 7 20 7.67 20 8.5V17.5C20 18.33 19.33 19 18.5 19H5.5C4.67 19 4 18.33 4 17.5V8.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx="12" cy="13" r="3.2" stroke={color} strokeWidth={strokeWidth} />
    </Svg>
  );
}

export function PhotoIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="4"
        y="4"
        width="16"
        height="16"
        rx="2.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx="9" cy="9" r="1.4" stroke={color} strokeWidth={strokeWidth} />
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

export function FileDocIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6.5 3.5H14L18.5 8V19.5C18.5 20.05 18.05 20.5 17.5 20.5H6.5C5.95 20.5 5.5 20.05 5.5 19.5V4.5C5.5 3.95 5.95 3.5 6.5 3.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="13.5 3.5 13.5 8.5 18.5 8.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ShieldAlertIcon({ size = 18, color = '#F5A524', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3L19 6V11.5C19 16.1 15.95 19.95 12 21C8.05 19.95 5 16.1 5 11.5V6L12 3Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="12" y1="8.5" x2="12" y2="13" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <Circle cx="12" cy="16" r="0.95" fill={color} />
    </Svg>
  );
}

export function SwarmNodesIcon({ size = 16, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="6" r="2.5" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="6.5" cy="17" r="2.5" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="17.5" cy="17" r="2.5" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="10.7" y1="8.2" x2="7.8" y2="14.7" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="13.3" y1="8.2" x2="16.2" y2="14.7" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="9" y1="17" x2="15" y2="17" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function GitDiffIcon({ size = 16, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="7" cy="6" r="2.2" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="7" cy="18" r="2.2" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="17" cy="18" r="2.2" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="7" y1="8.2" x2="7" y2="15.8" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Path
        d="M17 15.8V10C17 7.8 15.2 6 13 6H11"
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

export function UserCircleIcon({ size = 19, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="9" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx="12" cy="9.5" r="2.8" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M6.8 18.5C8 16.3 9.85 15.2 12 15.2C14.15 15.2 16 16.3 17.2 18.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function SlidersIcon({ size = 19, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="4" y1="7" x2="20" y2="7" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx="9" cy="7" r="2.2" fill={color} />
      <Line x1="4" y1="17" x2="20" y2="17" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx="15" cy="17" r="2.2" fill={color} />
    </Svg>
  );
}

export function SettingsGearIcon({ size = 19, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="3.2" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M19.4 15A1.65 1.65 0 0 0 19.73 16.82L19.79 16.88A2 2 0 1 1 16.96 19.71L16.9 19.65A1.65 1.65 0 0 0 15.08 19.32A1.65 1.65 0 0 0 14 20.83V21A2 2 0 1 1 10 21V20.91A1.65 1.65 0 0 0 8.92 19.4A1.65 1.65 0 0 0 7.1 19.73L7.04 19.79A2 2 0 1 1 4.21 16.96L4.27 16.9A1.65 1.65 0 0 0 4.6 15.08A1.65 1.65 0 0 0 3.09 14H3A2 2 0 1 1 3 10H3.09A1.65 1.65 0 0 0 4.6 8.92A1.65 1.65 0 0 0 4.27 7.1L4.21 7.04A2 2 0 1 1 7.04 4.21L7.1 4.27A1.65 1.65 0 0 0 8.92 4.6H9A1.65 1.65 0 0 0 10 3.09V3A2 2 0 1 1 14 3V3.09A1.65 1.65 0 0 0 15.08 4.6A1.65 1.65 0 0 0 16.9 4.27L16.96 4.21A2 2 0 1 1 19.79 7.04L19.73 7.1A1.65 1.65 0 0 0 19.4 8.92V9A1.65 1.65 0 0 0 20.91 10H21A2 2 0 1 1 21 14H20.91A1.65 1.65 0 0 0 19.4 15Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function LockShieldIcon({ size = 17, color = '#3ECF8E', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="5"
        y="11"
        width="14"
        height="9.5"
        rx="2.2"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M8 11V7.5C8 5.29 9.79 3.5 12 3.5C14.21 3.5 16 5.29 16 7.5V11"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function QrCodeIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="4" y="4" width="6.5" height="6.5" rx="1.2" stroke={color} strokeWidth={strokeWidth} />
      <Rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2" stroke={color} strokeWidth={strokeWidth} />
      <Rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M14 14H17V17M17 20H20V14"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function FlashlightIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M7 4H17L15 9.5V19.5C15 20.05 14.55 20.5 14 20.5H10C9.45 20.5 9 20.05 9 19.5V9.5L7 4Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="7.5" y1="7" x2="16.5" y2="7" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="12" y1="12.5" x2="12" y2="14.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function CheckIcon({ size = 16, color = '#3ECF8E', strokeWidth = 1.75 }: IconProps) {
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

export function CloseIcon({ size = 18, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="6" y1="6" x2="18" y2="18" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <Line x1="18" y1="6" x2="6" y2="18" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function CopyIcon({ size = 16, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="9"
        y="9"
        width="11"
        height="11"
        rx="2"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M5 15H4.5C3.67 15 3 14.33 3 13.5V5.5C3 4.67 3.67 4 4.5 4H12.5C13.33 4 14 4.67 14 5.5V6"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ShareIcon({ size = 16, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 13.5V18.5C4 19.33 4.67 20 5.5 20H18.5C19.33 20 20 19.33 20 18.5V13.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="16 8 12 4 8 8"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="12" y1="4" x2="12" y2="15" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function RefreshIcon({ size = 16, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M20 11A8 8 0 0 0 6.34 6.34L4 8.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="4 4.5 4 8.5 8 8.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M4 13A8 8 0 0 0 17.66 17.66L20 15.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="20 19.5 20 15.5 16 15.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function ExpandIcon({ size = 16, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Polyline points="15 4 20 4 20 9" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <Polyline points="9 20 4 20 4 15" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      <Line x1="20" y1="4" x2="14" y2="10" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Line x1="4" y1="20" x2="10" y2="14" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function EyeIcon({ size = 18, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M2.5 12C4.3 7.9 7.8 5.5 12 5.5C16.2 5.5 19.7 7.9 21.5 12C19.7 16.1 16.2 18.5 12 18.5C7.8 18.5 4.3 16.1 2.5 12Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx="12" cy="12" r="2.8" stroke={color} strokeWidth={strokeWidth} />
    </Svg>
  );
}

export function EyeOffIcon({ size = 18, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M17.94 17.94C16.23 19.04 14.2 19.6 12 19.6C7.8 19.6 4.3 17.1 2.5 13C3.38 11 4.74 9.35 6.42 8.22M9.9 5.74C10.58 5.58 11.28 5.5 12 5.5C16.2 5.5 19.7 7.9 21.5 12C20.9 13.38 20.06 14.6 19.04 15.6"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="3.5" y1="3.5" x2="20.5" y2="20.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function SearchIcon({ size = 16, color = '#858A96', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="11" cy="11" r="6.5" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="16" y1="16" x2="20.5" y2="20.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function FolderIcon({ size = 16, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3.5 7C3.5 5.9 4.4 5 5.5 5H9.5L11.5 7.5H18.5C19.6 7.5 20.5 8.4 20.5 9.5V17.5C20.5 18.6 19.6 19.5 18.5 19.5H5.5C4.4 19.5 3.5 18.6 3.5 17.5V7Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function TrashIcon({ size = 17, color = '#F87171', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Line x1="4" y1="6.5" x2="20" y2="6.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Path
        d="M9 6.5V4.8C9 4.08 9.58 3.5 10.3 3.5H13.7C14.42 3.5 15 4.08 15 4.8V6.5M6.5 6.5L7.3 18.7C7.36 19.71 8.2 20.5 9.21 20.5H14.79C15.8 20.5 16.64 19.71 16.7 18.7L17.5 6.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function EditPencilIcon({ size = 16, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M16.5 4.5L19.5 7.5L8.5 18.5H5.5V15.5L16.5 4.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="4.5" y1="20.5" x2="19.5" y2="20.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function WifiLanIcon({ size = 17, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3.5 9.5C8.2 5.5 15.8 5.5 20.5 9.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M6.8 13C9.8 10.4 14.2 10.4 17.2 13"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M10 16.4C11.15 15.45 12.85 15.45 14 16.4"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx="12" cy="19.2" r="1" fill={color} />
    </Svg>
  );
}

export function CloudIcon({ size = 17, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6.5 18.5H17.2C19.58 18.5 21.5 16.58 21.5 14.2C21.5 12.01 19.86 10.2 17.74 9.93C17.07 6.82 14.31 4.5 11 4.5C7.13 4.5 4 7.63 4 11.5C4 11.71 4.01 11.92 4.03 12.13C2.85 12.82 2.05 14.1 2.05 15.58C2.05 17.2 3.35 18.5 4.97 18.5H6.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function TerminalIcon({ size = 17, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="3.5"
        y="4.5"
        width="17"
        height="15"
        rx="2.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="7.5 9.5 10.5 12 7.5 14.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="12.5" y1="14.5" x2="16.5" y2="14.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function ClockIcon({ size = 16, color = '#858A96', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth={strokeWidth} />
      <Polyline
        points="12 7.5 12 12 15.2 14"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function DownloadIcon({ size = 17, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M4 15.5V18.5C4 19.33 4.67 20 5.5 20H18.5C19.33 20 20 19.33 20 18.5V15.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="8 11.5 12 15.5 16 11.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="12" y1="4" x2="12" y2="15.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function ExternalLinkIcon({ size = 16, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M18 13.5V18.5C18 19.33 17.33 20 16.5 20H5.5C4.67 20 4 19.33 4 18.5V7.5C4 6.67 4.67 6 5.5 6H10.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="14.5 4 20 4 20 9.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Line x1="10.5" y1="13.5" x2="20" y2="4" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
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

export function BellIcon({ size = 18, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M18 9.5C18 6.19 15.31 3.5 12 3.5C8.69 3.5 6 6.19 6 9.5C6 15.2 4 16.8 4 16.8H20C20 16.8 18 15.2 18 9.5Z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M10.2 19.8C10.65 20.52 11.29 21 12 21C12.71 21 13.35 20.52 13.8 19.8"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function KeyIcon({ size = 17, color = '#EFEFF1', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="8.5" cy="14.5" r="4.5" stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M12 11L19.5 3.5M16.5 6.5L18.8 8.8M19 4L20.8 5.8"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function InfoCircleIcon({ size = 17, color = '#A0A4AE', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth={strokeWidth} />
      <Line x1="12" y1="11.5" x2="12" y2="16" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx="12" cy="8.2" r="0.95" fill={color} />
    </Svg>
  );
}

export function CheckboxCheckedIcon({ size = 16, color = '#3ECF8E', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="4"
        y="4"
        width="16"
        height="16"
        rx="4"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="8 12.2 10.8 15 16.2 9.5"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function CheckboxUncheckedIcon({ size = 16, color = '#858A96', strokeWidth = 1.75 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect
        x="4"
        y="4"
        width="16"
        height="16"
        rx="4"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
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

/**
 * 7-Platform unified `24×24 / 1.75px` linear device icon (`§2.3`, `§7.3`, `§9.2`):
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
