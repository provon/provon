import { defineConfig } from 'vitest/config';

// Shared Vitest project for every colocated `scripts/**/*.test.ts` unit test.
// Test files live beside the module they exercise; `pnpm test:scripts` runs
// this config, while package-level worker/API projects keep their own configs.
// A worker cap keeps tree-scanning and schema-batching suites from contending
// on the host; per-test timeouts remain the project defaults and are not
// relaxed here.
export default defineConfig({
  test: {
    include: ['scripts/**/*.test.ts'],
    environment: 'node',
    maxWorkers: 4,
  },
});
