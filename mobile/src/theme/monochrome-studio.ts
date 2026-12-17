import { Platform, StyleSheet, useColorScheme } from 'react-native';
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
  settingsBg: string;
  settingsCard: string;
  settingsCardBg: string;
  pressed: string;
  hairline: string;
  hairlineStrong: string;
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

const SEMANTIC_LIGHT = {
  emerald: '#116B32',
  emeraldSoft: 'rgba(17,107,50,0.10)',
  amber: '#A15207',
  amberSoft: 'rgba(161,82,7,0.11)',
  rose: '#BE123C',
  roseSoft: 'rgba(190,18,60,0.10)'
} as const;

const SEMANTIC_DARK = {
  emerald: '#3ECF8E',
  emeraldSoft: 'rgba(62,207,142,0.14)',
  amber: '#F5A524',
  amberSoft: 'rgba(245,165,36,0.14)',
  rose: '#F87171',
  roseSoft: 'rgba(248,113,113,0.14)'
} as const;

/**
 * Theme 1: Graphite Studio / 石墨 (Warm Alabaster & Obsidian Default, WCAG AA >= 4.9:1)
 */
export const GRAPHITE_LIGHT_PALETTE: StudioPalette = {
  isDark: false,
  tint: 'graphite',
  canvas: '#FAF9F5',
  rail: '#F3F1EB',
  elevated: '#FFFFFF',
  field: '#ECEAE2',
  userBubble: '#EFECE4',
  codeSurface: '#F4F2EC',
  settingsBg: '#F4F2EC',
  settingsCard: '#FFFFFF',
  settingsCardBg: '#FFFFFF',
  pressed: 'rgba(23,22,20,0.06)',
  hairline: 'rgba(23,22,20,0.11)',
  hairlineStrong: 'rgba(23,22,20,0.18)',
  inkPrimary: '#171614',
  inkSecondary: '#57544D',
  inkMuted: '#6E6A61',
  ctaBg: '#171614',
  ctaFg: '#FAF9F5',
  accentTint: '#C2572C',
  accentSoft: 'rgba(194,87,44,0.11)',
  scrim: 'rgba(18,16,14,0.42)',
  ...SEMANTIC_LIGHT,
  synKeyword: '#7C3AED',
  synString: '#157347',
  synNumber: '#B45309',
  synComment: '#6E6A61',
  synFn: '#1D4ED8',
  synType: '#0E7490',
  synProp: '#1F2126',
  synOp: '#57544D'
};

export const GRAPHITE_DARK_PALETTE: StudioPalette = {
  isDark: true,
  tint: 'graphite',
  canvas: '#121210',
  rail: '#181715',
  elevated: '#21201D',
  field: '#292824',
  userBubble: '#262521',
  codeSurface: '#161513',
  settingsBg: '#121210',
  settingsCard: '#1C1B18',
  settingsCardBg: '#1C1B18',
  pressed: 'rgba(243,241,236,0.09)',
  hairline: 'rgba(243,241,236,0.09)',
  hairlineStrong: 'rgba(243,241,236,0.18)',
  inkPrimary: '#F3F1EC',
  inkSecondary: '#ABA69D',
  inkMuted: '#969188',
  ctaBg: '#F3F1EC',
  ctaFg: '#121210',
  accentTint: '#E07A4F',
  accentSoft: 'rgba(224,122,79,0.16)',
  scrim: 'rgba(0,0,0,0.62)',
  ...SEMANTIC_DARK,
  synKeyword: '#C49BFF',
  synString: '#7EE2A8',
  synNumber: '#F5B971',
  synComment: '#969188',
  synFn: '#7CC4FA',
  synType: '#67E8F9',
  synProp: '#EAE6DF',
  synOp: '#ABA69D'
};

/**
 * Theme 2: Mist / 雾蓝 (Cool Alpine Slate, WCAG AA >= 4.6:1)
 */
export const MIST_LIGHT_PALETTE: StudioPalette = {
  isDark: false,
  tint: 'mist',
  canvas: '#F8FAFC',
  rail: '#EFF3F8',
  elevated: '#EBF0F6',
  field: '#E1E8F0',
  userBubble: '#E5ECF4',
  codeSurface: '#F1F5F9',
  settingsBg: '#EFF3F8',
  settingsCard: '#FFFFFF',
  settingsCardBg: '#FFFFFF',
  pressed: 'rgba(16,24,40,0.06)',
  hairline: 'rgba(16,24,40,0.08)',
  hairlineStrong: 'rgba(16,24,40,0.16)',
  inkPrimary: '#101828',
  inkSecondary: '#475467',
  inkMuted: '#555E70',
  ctaBg: '#162544',
  ctaFg: '#FFFFFF',
  accentTint: '#2E5AAC',
  accentSoft: 'rgba(46,90,172,0.10)',
  scrim: 'rgba(10,16,26,0.36)',
  ...SEMANTIC_LIGHT,
  synKeyword: '#6D28D9',
  synString: '#157347',
  synNumber: '#B45309',
  synComment: '#555E70',
  synFn: '#1D4ED8',
  synType: '#0E7490',
  synProp: '#182230',
  synOp: '#475467'
};

export const MIST_DARK_PALETTE: StudioPalette = {
  isDark: true,
  tint: 'mist',
  canvas: '#0F1318',
  rail: '#151B22',
  elevated: '#1C232D',
  field: '#242D3A',
  userBubble: '#202936',
  codeSurface: '#131820',
  settingsBg: '#0F1318',
  settingsCard: '#1C232D',
  settingsCardBg: '#1C232D',
  pressed: 'rgba(237,242,248,0.08)',
  hairline: 'rgba(237,242,248,0.08)',
  hairlineStrong: 'rgba(237,242,248,0.16)',
  inkPrimary: '#EDF2F8',
  inkSecondary: '#9BA8BA',
  inkMuted: '#91A0B5',
  ctaBg: '#E6EEFA',
  ctaFg: '#0F1318',
  accentTint: '#7AA2F7',
  accentSoft: 'rgba(122,162,247,0.14)',
  scrim: 'rgba(4,7,12,0.60)',
  ...SEMANTIC_DARK,
  synKeyword: '#C49BFF',
  synString: '#7EE2A8',
  synNumber: '#F5B971',
  synComment: '#91A0B5',
  synFn: '#7CC4FA',
  synType: '#67E8F9',
  synProp: '#E2E8F0',
  synOp: '#9BA8BA'
};

/**
 * Theme 3: Paper / 暖纸 (Editorial Warm Paper & Dark Roast Espresso, WCAG AA >= 4.6:1)
 */
export const PAPER_LIGHT_PALETTE: StudioPalette = {
  isDark: false,
  tint: 'paper',
  canvas: '#FAF8F5',
  rail: '#F2EFE9',
  elevated: '#EFECE6',
  field: '#E6E2DA',
  userBubble: '#ECE7DF',
  codeSurface: '#F4F1EB',
  settingsBg: '#F2EFE9',
  settingsCard: '#FCFBF9',
  settingsCardBg: '#FCFBF9',
  pressed: 'rgba(28,25,23,0.06)',
  hairline: 'rgba(28,25,23,0.08)',
  hairlineStrong: 'rgba(28,25,23,0.16)',
  inkPrimary: '#1C1917',
  inkSecondary: '#57534E',
  inkMuted: '#615B55',
  ctaBg: '#1C1917',
  ctaFg: '#FAF8F5',
  accentTint: '#9A5B25',
  accentSoft: 'rgba(154,91,37,0.10)',
  scrim: 'rgba(18,15,13,0.36)',
  ...SEMANTIC_LIGHT,
  synKeyword: '#7E22CE',
  synString: '#157347',
  synNumber: '#9A3412',
  synComment: '#615B55',
  synFn: '#1E40AF',
  synType: '#0F766E',
  synProp: '#292524',
  synOp: '#57534E'
};

export const PAPER_DARK_PALETTE: StudioPalette = {
  isDark: true,
  tint: 'paper',
  canvas: '#151311',
  rail: '#1C1917',
  elevated: '#24201D',
  field: '#2D2824',
  userBubble: '#292420',
  codeSurface: '#191614',
  settingsBg: '#151311',
  settingsCard: '#24201D',
  settingsCardBg: '#24201D',
  pressed: 'rgba(243,239,234,0.08)',
  hairline: 'rgba(243,239,234,0.08)',
  hairlineStrong: 'rgba(243,239,234,0.16)',
  inkPrimary: '#F3EFEA',
  inkSecondary: '#ABA49C',
  inkMuted: '#9E968E',
  ctaBg: '#F3EFEA',
  ctaFg: '#151311',
  accentTint: '#D9A066',
  accentSoft: 'rgba(217,160,102,0.14)',
  scrim: 'rgba(6,5,4,0.60)',
  ...SEMANTIC_DARK,
  synKeyword: '#C49BFF',
  synString: '#86EFAC',
  synNumber: '#F5B971',
  synComment: '#9E968E',
  synFn: '#93C5FD',
  synType: '#5EEAD4',
  synProp: '#EAE4DC',
  synOp: '#ABA49C'
};

/**
 * Theme 4: OLED / 纯黑 (True Zero-Luminance AMOLED Pitch Black, WCAG AA >= 4.6:1)
 */
export const OLED_LIGHT_PALETTE: StudioPalette = {
  isDark: false,
  tint: 'oled',
  canvas: '#FFFFFF',
  rail: '#F4F4F5',
  elevated: '#F2F2F3',
  field: '#E8E8EA',
  userBubble: '#EFEFF1',
  codeSurface: '#F6F6F7',
  settingsBg: '#F4F4F5',
  settingsCard: '#FFFFFF',
  settingsCardBg: '#FFFFFF',
  pressed: 'rgba(9,9,11,0.06)',
  hairline: 'rgba(9,9,11,0.08)',
  hairlineStrong: 'rgba(9,9,11,0.16)',
  inkPrimary: '#09090B',
  inkSecondary: '#52525B',
  inkMuted: '#5D5D66',
  ctaBg: '#09090B',
  ctaFg: '#FFFFFF',
  accentTint: '#3B49C8',
  accentSoft: 'rgba(59,73,200,0.10)',
  scrim: 'rgba(9,9,11,0.36)',
  ...SEMANTIC_LIGHT,
  synKeyword: '#7C3AED',
  synString: '#157347',
  synNumber: '#B45309',
  synComment: '#5D5D66',
  synFn: '#1D4ED8',
  synType: '#0E7490',
  synProp: '#18181B',
  synOp: '#52525B'
};

export const OLED_DARK_PALETTE: StudioPalette = {
  isDark: true,
  tint: 'oled',
  canvas: '#000000',
  rail: '#0C0C0E',
  elevated: '#151518',
  field: '#1F1F24',
  userBubble: '#1C1C20',
  codeSurface: '#0B0B0D',
  settingsBg: '#000000',
  settingsCard: '#151518',
  settingsCardBg: '#151518',
  pressed: 'rgba(255,255,255,0.09)',
  hairline: 'rgba(255,255,255,0.09)',
  hairlineStrong: 'rgba(255,255,255,0.17)',
  inkPrimary: '#F4F4F6',
  inkSecondary: '#A1A1AA',
  inkMuted: '#9696A1',
  ctaBg: '#FFFFFF',
  ctaFg: '#000000',
  accentTint: '#8EA2FF',
  accentSoft: 'rgba(142,162,255,0.14)',
  scrim: 'rgba(0,0,0,0.68)',
  ...SEMANTIC_DARK,
  synKeyword: '#C49BFF',
  synString: '#7EE2A8',
  synNumber: '#F5B971',
  synComment: '#9696A1',
  synFn: '#7CC4FA',
  synType: '#67E8F9',
  synProp: '#E4E4E7',
  synOp: '#A1A1AA'
};

/** Backward-compatible default exports aliased to Graphite */
export const LIGHT_STUDIO_PALETTE: StudioPalette = GRAPHITE_LIGHT_PALETTE;
export const DARK_STUDIO_PALETTE: StudioPalette = GRAPHITE_DARK_PALETTE;

export const STUDIO_PALETTES: Record<
  ThemeTint,
  { readonly light: StudioPalette; readonly dark: StudioPalette }
> = {
  graphite: { light: GRAPHITE_LIGHT_PALETTE, dark: GRAPHITE_DARK_PALETTE },
  mist: { light: MIST_LIGHT_PALETTE, dark: MIST_DARK_PALETTE },
  paper: { light: PAPER_LIGHT_PALETTE, dark: PAPER_DARK_PALETTE },
  oled: { light: OLED_LIGHT_PALETTE, dark: OLED_DARK_PALETTE }
};

export interface ThemeTintSwatchPreview {
  canvas: string;
  rail: string;
  elevated: string;
  ctaBg: string;
  ctaFg: string;
  inkPrimary: string;
  accentTint: string;
}

export interface ThemeTintSwatchMeta {
  id: ThemeTint;
  labelZh: string;
  labelEn: string;
  light: ThemeTintSwatchPreview;
  dark: ThemeTintSwatchPreview;
}

/**
 * 4-card visual theme swatch metadata for `AppearanceSettingsScreen` (§7.3 & §8.1).
 */
export const THEME_TINT_SWATCHES: readonly ThemeTintSwatchMeta[] = [
  {
    id: 'graphite',
    labelZh: '石墨',
    labelEn: 'Graphite',
    light: {
      canvas: GRAPHITE_LIGHT_PALETTE.canvas,
      rail: GRAPHITE_LIGHT_PALETTE.rail,
      elevated: GRAPHITE_LIGHT_PALETTE.elevated,
      ctaBg: GRAPHITE_LIGHT_PALETTE.ctaBg,
      ctaFg: GRAPHITE_LIGHT_PALETTE.ctaFg,
      inkPrimary: GRAPHITE_LIGHT_PALETTE.inkPrimary,
      accentTint: GRAPHITE_LIGHT_PALETTE.accentTint
    },
    dark: {
      canvas: GRAPHITE_DARK_PALETTE.canvas,
      rail: GRAPHITE_DARK_PALETTE.rail,
      elevated: GRAPHITE_DARK_PALETTE.elevated,
      ctaBg: GRAPHITE_DARK_PALETTE.ctaBg,
      ctaFg: GRAPHITE_DARK_PALETTE.ctaFg,
      inkPrimary: GRAPHITE_DARK_PALETTE.inkPrimary,
      accentTint: GRAPHITE_DARK_PALETTE.accentTint
    }
  },
  {
    id: 'mist',
    labelZh: '雾蓝',
    labelEn: 'Mist',
    light: {
      canvas: MIST_LIGHT_PALETTE.canvas,
      rail: MIST_LIGHT_PALETTE.rail,
      elevated: MIST_LIGHT_PALETTE.elevated,
      ctaBg: MIST_LIGHT_PALETTE.ctaBg,
      ctaFg: MIST_LIGHT_PALETTE.ctaFg,
      inkPrimary: MIST_LIGHT_PALETTE.inkPrimary,
      accentTint: MIST_LIGHT_PALETTE.accentTint
    },
    dark: {
      canvas: MIST_DARK_PALETTE.canvas,
      rail: MIST_DARK_PALETTE.rail,
      elevated: MIST_DARK_PALETTE.elevated,
      ctaBg: MIST_DARK_PALETTE.ctaBg,
      ctaFg: MIST_DARK_PALETTE.ctaFg,
      inkPrimary: MIST_DARK_PALETTE.inkPrimary,
      accentTint: MIST_DARK_PALETTE.accentTint
    }
  },
  {
    id: 'paper',
    labelZh: '暖纸',
    labelEn: 'Paper',
    light: {
      canvas: PAPER_LIGHT_PALETTE.canvas,
      rail: PAPER_LIGHT_PALETTE.rail,
      elevated: PAPER_LIGHT_PALETTE.elevated,
      ctaBg: PAPER_LIGHT_PALETTE.ctaBg,
      ctaFg: PAPER_LIGHT_PALETTE.ctaFg,
      inkPrimary: PAPER_LIGHT_PALETTE.inkPrimary,
      accentTint: PAPER_LIGHT_PALETTE.accentTint
    },
    dark: {
      canvas: PAPER_DARK_PALETTE.canvas,
      rail: PAPER_DARK_PALETTE.rail,
      elevated: PAPER_DARK_PALETTE.elevated,
      ctaBg: PAPER_DARK_PALETTE.ctaBg,
      ctaFg: PAPER_DARK_PALETTE.ctaFg,
      inkPrimary: PAPER_DARK_PALETTE.inkPrimary,
      accentTint: PAPER_DARK_PALETTE.accentTint
    }
  },
  {
    id: 'oled',
    labelZh: '纯黑',
    labelEn: 'OLED',
    light: {
      canvas: OLED_LIGHT_PALETTE.canvas,
      rail: OLED_LIGHT_PALETTE.rail,
      elevated: OLED_LIGHT_PALETTE.elevated,
      ctaBg: OLED_LIGHT_PALETTE.ctaBg,
      ctaFg: OLED_LIGHT_PALETTE.ctaFg,
      inkPrimary: OLED_LIGHT_PALETTE.inkPrimary,
      accentTint: OLED_LIGHT_PALETTE.accentTint
    },
    dark: {
      canvas: OLED_DARK_PALETTE.canvas,
      rail: OLED_DARK_PALETTE.rail,
      elevated: OLED_DARK_PALETTE.elevated,
      ctaBg: OLED_DARK_PALETTE.ctaBg,
      ctaFg: OLED_DARK_PALETTE.ctaFg,
      inkPrimary: OLED_DARK_PALETTE.inkPrimary,
      accentTint: OLED_DARK_PALETTE.accentTint
    }
  }
] as const;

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
  splitRailWidth: 284,
  maxReadingWidth: 740,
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
    bodyLineHeight: isLarge ? 27 : 24.5,
    userBodyLineHeight: isLarge ? 24 : 22,
    codeSize: isLarge ? 13.5 : 12.5,
    codeLineHeight: isLarge ? 21 : 19,
    inlineCodeSize: isLarge ? 14.5 : 13.5,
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

export function resolveStudioPalette(
  preference: ThemeModePreference,
  systemScheme: 'light' | 'dark' | null | undefined,
  tint: ThemeTint = 'graphite'
): StudioPalette {
  const family = STUDIO_PALETTES[tint] ?? STUDIO_PALETTES.graphite;
  if (preference === 'dark') {
    return family.dark;
  }
  if (preference === 'light') {
    return family.light;
  }
  return systemScheme === 'light' ? family.light : family.dark;
}

export function useStudioTheme(
  modePreference: ThemeModePreference = 'system',
  tint: ThemeTint = 'graphite'
): StudioPalette {
  const systemScheme = useColorScheme();
  return resolveStudioPalette(modePreference, systemScheme, tint);
}
