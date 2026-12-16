import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/core/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: false,
    testTimeout: 15_000
  }
});
