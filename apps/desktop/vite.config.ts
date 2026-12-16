import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [tailwindcss(), react()],
  clearScreen: false,
  envPrefix: ['VITE_'],
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true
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
