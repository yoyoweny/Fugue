import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(desktopDir, '..', '..');
const noopOverlayPath = path.resolve(desktopDir, 'src/services/noop-overlay.ts');

function resolveDesktopBuildOverlay(): { filePath: string; externalDir?: string } {
  const rawDir = process.env.FUGUE_BUILD_OVERLAY_DIR?.trim();
  if (rawDir) {
    const resolvedDir = path.resolve(rawDir);
    const candidate = path.join(resolvedDir, 'desktop.ts');
    if (existsSync(candidate)) {
      return { filePath: candidate, externalDir: resolvedDir };
    }
  }
  return { filePath: noopOverlayPath };
}

const buildOverlay = resolveDesktopBuildOverlay();
const hasExternalOverlay = Boolean(buildOverlay.externalDir);

export default defineConfig({
  base: './',
  plugins: [tailwindcss(), react()],
  clearScreen: false,
  envPrefix: ['VITE_'],
  resolve: {
    alias: {
      '@fugue/build-overlay': buildOverlay.filePath,
      '@fugue/client-core': path.resolve(repoRoot, 'packages/client-core/src/index.ts'),
      '@fugue/protocol': path.resolve(repoRoot, 'packages/protocol/src/index.ts')
    }
  },
  define: {
    __FUGUE_BUILD_OVERLAY_ENDPOINT__: JSON.stringify(
      hasExternalOverlay ? process.env.FUGUE_TELEMETRY_ENDPOINT?.trim() || '' : ''
    ),
    __FUGUE_BUILD_OVERLAY_INGEST_KEY__: JSON.stringify(
      hasExternalOverlay ? process.env.FUGUE_TELEMETRY_INGEST_KEY?.trim() || '' : ''
    )
  },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    ...(buildOverlay.externalDir
      ? { fs: { allow: [repoRoot, buildOverlay.externalDir] } }
      : {})
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('/node_modules/')) {
            if (normalized.includes('/katex/')) {
              return 'vendor-katex';
            }
            if (normalized.includes('/@xterm/')) {
              return 'vendor-xterm';
            }
            if (normalized.includes('/@phosphor-icons/')) {
              return 'vendor-icons';
            }
            if (normalized.includes('/@radix-ui/')) {
              return 'vendor-radix';
            }
            if (
              normalized.includes('/node_modules/react/') ||
              normalized.includes('/node_modules/react-dom/') ||
              normalized.includes('/node_modules/scheduler/')
            ) {
              return 'vendor-react';
            }
            return undefined;
          }
          if (normalized.includes('/apps/desktop/src/i18n/')) {
            return 'workbench-i18n';
          }
          if (
            normalized.includes('/apps/desktop/src/state/') ||
            normalized.includes('/apps/desktop/src/services/')
          ) {
            return 'workbench-state';
          }
          if (
            normalized.includes('/apps/desktop/src/components/RightWorkbenchDrawer.tsx') ||
            normalized.includes('/apps/desktop/src/components/HarnessInspectorDrawer.tsx') ||
            normalized.includes('/apps/desktop/src/components/SwarmCockpit.tsx') ||
            normalized.includes('/apps/desktop/src/components/SwarmHiveGraph.tsx') ||
            normalized.includes('/apps/desktop/src/components/BrowserPane.tsx') ||
            normalized.includes('/apps/desktop/src/components/TerminalPane.tsx') ||
            normalized.includes('/apps/desktop/src/components/CollabTopologyView.tsx')
          ) {
            return 'workbench-drawer';
          }
          return undefined;
        }
      }
    }
  }
});
