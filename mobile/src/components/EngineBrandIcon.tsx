import React from 'react';
import Svg, { Circle, Line, Path } from 'react-native-svg';

export interface EngineBrandIconProps {
  engineType?: string | null;
  size?: number;
  color?: string;
}

/**
 * Custom 1:1 SVG brand emblems for all supported desktop local engines & direct APIs.
 * Never renders placeholder `>_` terminal boxes.
 */
export function EngineBrandIcon({
  engineType,
  size = 18,
  color = '#F3EDE4'
}: EngineBrandIconProps) {
  const key = (engineType ?? '').trim().toLowerCase();

  // DSH — Double Hexagon + Core Diamond
  if (key === 'acp:dsh' || key === 'dsh') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path
          d="M12 2.5L20.5 7.4V16.6L12 21.5L3.5 16.6V7.4L12 2.5Z"
          stroke={color}
          strokeWidth={1.65}
          strokeLinejoin="round"
        />
        <Path
          d="M12 7.2L16.2 9.6V14.4L12 16.8L7.8 14.4V9.6L12 7.2Z"
          fill={color}
          fillOpacity={0.22}
        />
        <Path d="M12 7.2L16.2 12L12 16.8L7.8 12L12 7.2Z" fill={color} />
      </Svg>
    );
  }

  // Claude Code — 8-ray Warm Starburst + Center Anchor
  if (key === 'acp:claude-code' || key === 'claude-code' || key === 'claude') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Line x1="12" y1="3" x2="12" y2="8.2" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Line x1="12" y1="15.8" x2="12" y2="21" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Line x1="3" y1="12" x2="8.2" y2="12" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Line x1="15.8" y1="12" x2="21" y2="12" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Line x1="5.6" y1="5.6" x2="9.3" y2="9.3" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Line x1="14.7" y1="14.7" x2="18.4" y2="18.4" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Line x1="18.4" y1="5.6" x2="14.7" y2="9.3" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Line x1="9.3" y1="14.7" x2="5.6" y2="18.4" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <Circle cx="12" cy="12" r="2" fill={color} />
      </Svg>
    );
  }

  // Codex — Interlocked Blossom & Hex
  if (key === 'acp:codex' || key === 'bridge:codex' || key === 'codex') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path
          d="M12 3.2C15.2 3.2 17.8 5.2 18.6 8.1C20.4 9.5 21 12.1 19.8 14.3C19.5 17.4 16.9 19.9 13.7 20.1C11.9 21.3 9.3 21.1 7.6 19.5C4.7 18.9 2.9 16.1 3.4 13.1C2.6 10.9 3.6 8.4 5.7 7.3C6.8 4.8 9.3 3.2 12 3.2Z"
          stroke={color}
          strokeWidth={1.55}
          strokeLinejoin="round"
        />
        <Path
          d="M12 7.5L15.9 9.75V14.25L12 16.5L8.1 14.25V9.75L12 7.5Z"
          stroke={color}
          strokeWidth={1.45}
          strokeLinejoin="round"
        />
      </Svg>
    );
  }

  // Gemini — Concave 4-Point Astroid
  if (key === 'acp:gemini' || key === 'gemini') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path
          d="M12 2.5C13.1 8.1 15.9 10.9 21.5 12C15.9 13.1 13.1 15.9 12 21.5C10.9 15.9 8.1 13.1 2.5 12C8.1 10.9 10.9 8.1 12 2.5Z"
          fill={color}
        />
      </Svg>
    );
  }

  // OpenCode — Bracket Chevrons + Nucleus Dot
  if (key === 'acp:opencode' || key === 'bridge:opencode' || key === 'opencode') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path
          d="M8.5 6.5L3.8 12L8.5 17.5"
          stroke={color}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Path
          d="M15.5 6.5L20.2 12L15.5 17.5"
          stroke={color}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Circle cx="12" cy="12" r="2.3" fill={color} />
      </Svg>
    );
  }

  // Direct API / Native / Fallback — Orbital Node Emblem
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="7.5" stroke={color} strokeWidth={1.55} />
      <Path
        d="M8.5 12C8.5 10.1 10.1 8.5 12 8.5C13.9 8.5 15.5 10.1 15.5 12C15.5 13.9 13.9 15.5 12 15.5"
        stroke={color}
        strokeWidth={1.55}
        strokeLinecap="round"
      />
      <Circle cx="12" cy="12" r="1.4" fill={color} />
    </Svg>
  );
}
