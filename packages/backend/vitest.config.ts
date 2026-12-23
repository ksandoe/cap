import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Mock AI for every test; see the file for why.
    setupFiles: ['./src/tests/helpers/setup.ts'],
  },
});
