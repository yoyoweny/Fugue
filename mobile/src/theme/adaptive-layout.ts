export const ADAPTIVE_LAYOUT_CONSTANTS = {
  splitBreakpoint: 768,
  desktopWorkbenchBreakpoint: 1024,
  maxReadingWidth: 740,
  ipadMaxReadingWidth: 688,
  ipadStageHorizontalPadding: 24,
  dialogBorderRadius: 20,
  phoneSheetRadius: 28
} as const;

export type AdaptiveLayoutTier = 'phone' | 'medium_split' | 'wide_workbench';
export type RightWorkbenchMode = 'sheet' | 'overlay' | 'inline';
export type AdaptiveDialogKind =
  | 'engine'
  | 'connect'
  | 'provider'
  | 'plus'
  | 'setup'
  | 'settings'
  | 'command';

export interface AdaptiveLayoutMetrics {
  tier: AdaptiveLayoutTier;
  width: number;
  height: number;
  isSplitView: boolean;
  isWideWorkbench: boolean;
  leftRailWidth: number;
  rightWorkbenchWidth: number;
  centerStageWidth: number;
  rightWorkbenchMode: RightWorkbenchMode;
  readingMaxWidth: number;
  stageHorizontalPadding: number;
  showDesktopShortcutHints: boolean;
}

export interface ResolveAdaptiveLayoutOptions {
  leftSidebarOpen?: boolean;
  rightWorkbenchOpen?: boolean;
}

export interface AdaptiveDialogMetrics {
  isCenteredDialog: boolean;
  maxWidth: number;
  maxHeight: number;
  borderRadius: number;
}

const DIALOG_MAX_CAPS: Readonly<Record<AdaptiveDialogKind, { width: number; height: number }>> = {
  engine: { width: 560, height: 680 },
  connect: { width: 520, height: 640 },
  provider: { width: 480, height: 600 },
  plus: { width: 440, height: 520 },
  setup: { width: 460, height: 560 },
  settings: { width: 720, height: 760 },
  command: { width: 580, height: 480 }
};

function clampWidth(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Pure three-tier responsive viewport resolver for Phone (`<768`), Medium Split (`768-1023`),
 * and Wide 3-Column Workbench (`>=1024`) with narrow `1024-1079pt` center stage protection.
 */
export function resolveAdaptiveLayout(
  width: number,
  height: number,
  options: ResolveAdaptiveLayoutOptions = {}
): AdaptiveLayoutMetrics {
  const safeW = Number.isFinite(width) && width > 0 ? Math.round(width) : 390;
  const safeH = Number.isFinite(height) && height > 0 ? Math.round(height) : 844;
  const leftOpen = options.leftSidebarOpen ?? true;
  const rightOpen = options.rightWorkbenchOpen ?? false;

  if (safeW < ADAPTIVE_LAYOUT_CONSTANTS.splitBreakpoint) {
    return {
      tier: 'phone',
      width: safeW,
      height: safeH,
      isSplitView: false,
      isWideWorkbench: false,
      leftRailWidth: 0,
      rightWorkbenchWidth: 0,
      centerStageWidth: safeW,
      rightWorkbenchMode: 'sheet',
      readingMaxWidth: ADAPTIVE_LAYOUT_CONSTANTS.maxReadingWidth,
      stageHorizontalPadding: 16,
      showDesktopShortcutHints: false
    };
  }

  if (safeW < ADAPTIVE_LAYOUT_CONSTANTS.desktopWorkbenchBreakpoint) {
    const leftRailWidth = 256;
    const rightWorkbenchWidth = clampWidth(Math.round(safeW * 0.52), 340, 420);
    const occupiedLeft = leftOpen ? leftRailWidth : 0;
    return {
      tier: 'medium_split',
      width: safeW,
      height: safeH,
      isSplitView: true,
      isWideWorkbench: false,
      leftRailWidth,
      rightWorkbenchWidth,
      centerStageWidth: Math.max(320, safeW - occupiedLeft),
      rightWorkbenchMode: 'overlay',
      readingMaxWidth: ADAPTIVE_LAYOUT_CONSTANTS.ipadMaxReadingWidth,
      stageHorizontalPadding: ADAPTIVE_LAYOUT_CONSTANTS.ipadStageHorizontalPadding,
      showDesktopShortcutHints: false
    };
  }

  let leftRailWidth = 260;
  let rightWorkbenchWidth = 420;

  if (safeW < 1080) {
    leftRailWidth = leftOpen && rightOpen ? 236 : 244;
    rightWorkbenchWidth = 340;
  } else if (safeW < 1180) {
    leftRailWidth = 244;
    rightWorkbenchWidth = 340;
  } else if (safeW < 1320) {
    leftRailWidth = 260;
    rightWorkbenchWidth = 380;
  }

  const occupiedLeft = leftOpen ? leftRailWidth : 0;
  const occupiedRight = rightOpen ? rightWorkbenchWidth : 0;

  return {
    tier: 'wide_workbench',
    width: safeW,
    height: safeH,
    isSplitView: true,
    isWideWorkbench: true,
    leftRailWidth,
    rightWorkbenchWidth,
    centerStageWidth: Math.max(320, safeW - occupiedLeft - occupiedRight),
    rightWorkbenchMode: 'inline',
    readingMaxWidth: ADAPTIVE_LAYOUT_CONSTANTS.ipadMaxReadingWidth,
    stageHorizontalPadding: ADAPTIVE_LAYOUT_CONSTANTS.ipadStageHorizontalPadding,
    showDesktopShortcutHints: true
  };
}

/**
 * Resolves Phone bottom-sheet vs iPad/Mac centered floating dialog geometry (`>= 768pt`).
 */
export function resolveAdaptiveDialogMetrics(
  width: number,
  height: number,
  kind: AdaptiveDialogKind
): AdaptiveDialogMetrics {
  const safeW = Number.isFinite(width) && width > 0 ? Math.round(width) : 390;
  const safeH = Number.isFinite(height) && height > 0 ? Math.round(height) : 844;
  if (safeW < ADAPTIVE_LAYOUT_CONSTANTS.splitBreakpoint) {
    return {
      isCenteredDialog: false,
      maxWidth: safeW,
      maxHeight: Math.round(safeH * 0.9),
      borderRadius: ADAPTIVE_LAYOUT_CONSTANTS.phoneSheetRadius
    };
  }

  const cap = DIALOG_MAX_CAPS[kind];
  const marginW = kind === 'command' ? 48 : 64;
  const marginH = kind === 'command' ? 96 : 80;
  return {
    isCenteredDialog: true,
    maxWidth: Math.max(320, Math.min(cap.width, safeW - marginW)),
    maxHeight: Math.max(280, Math.min(cap.height, safeH - marginH)),
    borderRadius: ADAPTIVE_LAYOUT_CONSTANTS.dialogBorderRadius
  };
}
