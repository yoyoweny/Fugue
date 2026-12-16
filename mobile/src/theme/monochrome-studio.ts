import { Platform, StyleSheet, useColorScheme } from 'react-native';

export interface StudioPalette {
  isDark: boolean;
  canvas: string;
  rail: string;
  elevated: string;
  field: string;
  userBubble: string;
  codeSurface: string;
  pressed: string;
  hairline: string;
  hairlineStrong: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  ctaBg: string;
  ctaFg: string;
  emerald: string;
  emeraldSoft: string;
  amber: string;
  amberSoft: string;
  rose: string;
  roseSoft: string;
  scrim: string;
}

/**
 * Fugue Monochrome Studio Dark (`#121212 / #171717 / #1e1e1e`)
 * Pure warm matte charcoal — zero blue/slate tint, strict WCAG AA contrast (>= 4.6:1).
 */
export const DARK_STUDIO_PALETTE: StudioPalette = {
  isDark: true,
  canvas: '#121212',
  rail: '#171717',
  elevated: '#1e1e1e',
  field: '#222222',
  userBubble: '#222222',
  codeSurface: '#161616',
  pressed: 'rgba(255, 255, 255, 0.08)',
  hairline: 'rgba(255, 255, 255, 0.08)',
  hairlineStrong: 'rgba(255, 255, 255, 0.14)',
  inkPrimary: '#ededed',
  inkSecondary: '#a3a3a3',
  inkMuted: '#8a8a8a',
  ctaBg: '#f2f2f2',
  ctaFg: '#121212',
  emerald: '#22c55e',
  emeraldSoft: 'rgba(34, 197, 94, 0.14)',
  amber: '#f59e0b',
  amberSoft: 'rgba(245, 158, 11, 0.14)',
  rose: '#f43f5e',
  roseSoft: 'rgba(244, 63, 94, 0.14)',
  scrim: 'rgba(0, 0, 0, 0.52)'
};

/**
 * Fugue Monochrome Studio Light (`#ffffff / #fafafa / #f4f4f5`)
 * Crisp warm studio paper — strict WCAG AA contrast (>= 4.6:1).
 */
export const LIGHT_STUDIO_PALETTE: StudioPalette = {
  isDark: false,
  canvas: '#ffffff',
  rail: '#fafafa',
  elevated: '#f4f4f5',
  field: '#efefed',
  userBubble: '#f0f0ee',
  codeSurface: '#f7f7f7',
  pressed: 'rgba(0, 0, 0, 0.06)',
  hairline: 'rgba(0, 0, 0, 0.08)',
  hairlineStrong: 'rgba(0, 0, 0, 0.14)',
  inkPrimary: '#141414',
  inkSecondary: '#525252',
  inkMuted: '#6b6b6b',
  ctaBg: '#141414',
  ctaFg: '#ffffff',
  emerald: '#15803d',
  emeraldSoft: 'rgba(21, 128, 61, 0.10)',
  amber: '#b45309',
  amberSoft: 'rgba(180, 83, 9, 0.10)',
  rose: '#be123c',
  roseSoft: 'rgba(190, 18, 60, 0.10)',
  scrim: 'rgba(12, 12, 12, 0.34)'
};

export const STUDIO_METRICS = {
  hairlineWidth: StyleSheet.hairlineWidth,
  minTouchTarget: 44,
  radiusSm: 10,
  radiusMd: 14,
  radiusLg: 20,
  radiusPill: 999,
  monoFont: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'monospace'
  })
} as const;

export function resolveStudioPalette(
  preference: 'system' | 'dark' | 'light',
  systemScheme: 'light' | 'dark' | null | undefined
): StudioPalette {
  if (preference === 'dark') {
    return DARK_STUDIO_PALETTE;
  }
  if (preference === 'light') {
    return LIGHT_STUDIO_PALETTE;
  }
  return systemScheme === 'light' ? LIGHT_STUDIO_PALETTE : DARK_STUDIO_PALETTE;
}

export function useStudioTheme(preference: 'system' | 'dark' | 'light'): StudioPalette {
  const systemScheme = useColorScheme();
  return resolveStudioPalette(preference, systemScheme);
}
