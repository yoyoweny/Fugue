import type { StudioPalette } from './tokens';

const SEMANTIC_LIGHT = {
  emerald: '#116B32',
  emeraldSoft: 'rgba(17,107,50,0.10)',
  amber: '#A15207',
  amberSoft: 'rgba(161,82,7,0.11)',
  rose: '#BE123C',
  roseSoft: 'rgba(190,18,60,0.10)'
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
