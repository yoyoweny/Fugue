import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
      'services/*/src/**/*.test.ts',
      'mobile/src/core/**/*.test.ts'
    ],
    environment: 'node',
    passWithNoTests: false,
    testTimeout: 15_000
  }
});
