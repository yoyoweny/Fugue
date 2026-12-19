/**
 * Public open-source no-op build overlay stub for the Desktop renderer & Electron shell.
 * Official private builds may alias `@fugue/build-overlay` via `FUGUE_BUILD_OVERLAY_DIR`
 * at bundle time; open-source builds always resolve to this zero-side-effect stub.
 */
export interface DesktopBuildOverlayContext {
  appVersion: string;
  enabled: boolean;
}

export function initBuildOverlay(_ctx?: DesktopBuildOverlayContext): void {
  // Open-source default: intentionally no-op (zero network calls).
}
