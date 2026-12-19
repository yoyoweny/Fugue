/**
 * Public open-source no-op build overlay stub for the local daemon runtime.
 * Official private builds may alias `@fugue/build-overlay` via `FUGUE_BUILD_OVERLAY_DIR`
 * at bundle time; open-source builds always keep this zero-side-effect stub.
 */
export interface DaemonBuildOverlayContext {
  appVersion: string;
  dataDir: string;
  enabled: boolean;
}

export function initBuildOverlay(_ctx?: DaemonBuildOverlayContext): void {
  // Open-source default: intentionally no-op (zero network calls).
}
