import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    globalSetup: ['test/global-setup.ts'],
    // Tests that start git or the CLI several times pass 5 s on a busy Windows runner.
    testTimeout: 30_000,
  },
});
