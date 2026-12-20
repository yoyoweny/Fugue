import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@fugue/client-core': path.resolve(__dirname, '../packages/client-core/src/index.ts'),
      '@fugue/protocol': path.resolve(__dirname, '../packages/protocol/src/index.ts'),
      '@fugue/build-overlay': path.resolve(__dirname, 'src/core/noop-overlay.ts')
    }
  },
  test: {
    include: ['src/core/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: false,
    testTimeout: 15_000
  }
});
