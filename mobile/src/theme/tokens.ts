import { Platform, StyleSheet } from 'react-native';
import type { SyntaxTokenType } from '../utils/syntax-highlight';

export type ThemeTint = 'graphite' | 'mist' | 'paper' | 'oled';
export type ThemeModePreference = 'system' | 'light' | 'dark';
export type FontScalePreset = 'normal' | 'large';

export interface StudioPalette {
  isDark: boolean;
  tint: ThemeTint;
  canvas: string;
  rail: string;
  elevated: string;
  field: string;
  userBubble: string;
  codeSurface: string;
  inlineCodeBg: string;
  inlineCodeInk: string;
  settingsBg: string;
  settingsCard: string;
  settingsCardBg: string;
  pressed: string;
  hairline: string;
  hairlineStrong: string;
  specularTopEdge: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  ctaBg: string;
  ctaFg: string;
  accentTint: string;
  accentSoft: string;
  scrim: string;
  emerald: string;
  emeraldSoft: string;
  amber: string;
  amberSoft: string;
  rose: string;
  roseSoft: string;
  synKeyword: string;
  synString: string;
  synNumber: string;
  synComment: string;
  synFn: string;
  synType: string;
  synProp: string;
  synOp: string;
}

/**
 * Strict 4/8pt spacing rhythm (§8.2 rule 3: `{ 4, 6, 8, 12, 16, 20, 24, 28 }`)
 */
export const STUDIO_SPACING = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  xxl: 20,
  xxxl: 24,
  section: 28
} as const;

export const STUDIO_METRICS = {
  hairlineWidth: StyleSheet.hairlineWidth,
  minTouchTarget: 44,
  androidTouchTarget: 48,
  platformTouchTarget: Platform.OS === 'android' ? 48 : 44,
  topBarHeight: 52,
  composerHeight: 50,
  composerMaxHeight: 136,
  liveStripHeight: 34,
  splitBreakpoint: 768,
  desktopWorkbenchBreakpoint: 1024,
  splitRailWidth: 284,
  maxReadingWidth: 740,
  ipadMaxReadingWidth: 688,
  ipadStageHorizontalPadding: 24,
  maxChromeFontMultiplier: 1.25,
  radiusXs: 6,
  radiusSm: 10,
  radiusMd: 14,
  radiusLg: 20,
  ctaPillRadius: 26,
  sheetRadius: 28,
  radiusPill: 999,
  stepTransitionMs: 220,
  cardShadowLight: {
    shadowColor: '#171614',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 10,
    elevation: 1
  },
  composerShadowLight: {
    shadowColor: '#171614',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 3
  },
  composerShadowDark: {
    shadowColor: '#0A0908',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.34,
    shadowRadius: 20,
    elevation: 5
  },
  serifFont: Platform.select({
    ios: 'Georgia',
    android: 'serif',
    default: 'serif'
  }),
  drawerSpring: {
    damping: 26,
    stiffness: 280,
    mass: 0.9
  },
  pressSpring: {
    damping: 22,
    stiffness: 320,
    mass: 0.8
  },
  monoFont: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'monospace'
  })
} as const;

export interface StudioTypographyScale {
  preset: FontScalePreset;
  compactMode: boolean;
  scaleFactor: number;
  bodySize: number;
  bodyLineHeight: number;
  userBodyLineHeight: number;
  codeSize: number;
  codeLineHeight: number;
  inlineCodeSize: number;
  h1Size: number;
  h1LineHeight: number;
  h2Size: number;
  h2LineHeight: number;
  h3Size: number;
  h3LineHeight: number;
  captionSize: number;
  metaSize: number;
  turnGap: number;
  intraTurnGap: number;
  paragraphGap: number;
  maxChromeFontMultiplier: number;
}

export function resolveTypographyScale(
  fontScalePreset: FontScalePreset = 'normal',
  compactMode = false
): StudioTypographyScale {
  const isLarge = fontScalePreset === 'large';
  const scaleFactor = isLarge ? 1.1 : 1;

  return {
    preset: fontScalePreset,
    compactMode,
    scaleFactor,
    bodySize: isLarge ? 17 : 15.5,
    bodyLineHeight: isLarge ? 27.5 : 25.5,
    userBodyLineHeight: isLarge ? 24.5 : 22.5,
    codeSize: isLarge ? 13.5 : 12.5,
    codeLineHeight: isLarge ? 21 : 19,
    inlineCodeSize: isLarge ? 13.8 : 12.6,
    h1Size: isLarge ? 22 : 20,
    h1LineHeight: isLarge ? 29 : 26,
    h2Size: isLarge ? 19 : 17.5,
    h2LineHeight: isLarge ? 26 : 24,
    h3Size: isLarge ? 17 : 15.5,
    h3LineHeight: isLarge ? 24 : 22,
    captionSize: isLarge ? 14 : 13,
    metaSize: isLarge ? 12.5 : 11.5,
    turnGap: compactMode ? STUDIO_SPACING.xxl : STUDIO_SPACING.section,
    intraTurnGap: compactMode ? STUDIO_SPACING.lg : STUDIO_SPACING.xl,
    paragraphGap: compactMode ? STUDIO_SPACING.md : 10,
    maxChromeFontMultiplier: STUDIO_METRICS.maxChromeFontMultiplier
  };
}

export function resolveSyntaxTokenColor(
  palette: StudioPalette,
  tokenType: SyntaxTokenType
): string {
  switch (tokenType) {
    case 'keyword':
      return palette.synKeyword;
    case 'string':
      return palette.synString;
    case 'number':
      return palette.synNumber;
    case 'comment':
      return palette.synComment;
    case 'fn':
      return palette.synFn;
    case 'type':
      return palette.synType;
    case 'prop':
      return palette.synProp;
    case 'op':
      return palette.synOp;
    case 'plain':
    default:
      return palette.inkPrimary;
  }
}
