import { useColorScheme } from 'react-native';
import type { StudioPalette, ThemeModePreference, ThemeTint } from './tokens';
import { GRAPHITE_DARK_PALETTE, MIST_DARK_PALETTE, PAPER_DARK_PALETTE, OLED_DARK_PALETTE } from './palettes-dark';
import { GRAPHITE_LIGHT_PALETTE, MIST_LIGHT_PALETTE, PAPER_LIGHT_PALETTE, OLED_LIGHT_PALETTE } from './palettes-light';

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
