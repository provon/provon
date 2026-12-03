import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Real-server boot suites and SQLite lock-claim integration tests share the
    // host with concurrent builds/typechecks. The default 5s budget can trip on
    // scheduler stalls; generous budgets absorb load while assertion/listening
    // failures still fail loudly instead of being retried away.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    teardownTimeout: 15_000,
  },
});
