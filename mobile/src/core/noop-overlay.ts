export interface MobileBuildOverlayContext {
  appVersion: string;
  platform: 'ios' | 'android' | 'harmonyos';
  enabled: boolean;
}

export function initBuildOverlay(_ctx?: MobileBuildOverlayContext): void {
  // Open-source community build: strictly no-op with zero external network dispatch.
}
