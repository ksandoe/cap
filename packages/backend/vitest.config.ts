import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Mock AI for every test; see the file for why.
    setupFiles: ['./src/tests/helpers/setup.ts'],
    // Only the TypeScript sources. Vitest 4 no longer skips dist/ by default, and `tsc` (the build)
    // writes compiled copies of the tests there.
    include: ['src/**/*.test.ts'],
  },
});
