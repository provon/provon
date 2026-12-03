import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

/**
 * Workers second-pool configuration for the diagnostics domain.
 *
 * Goal: identity construction (generated / derived fixed vectors) must run for
 * real inside a Workers isolate, not only pass on Node. Only the identities
 * fixed-vector and contract tests are included here; the remaining pure
 * projection tests stay in the Node pool to avoid widening the runtime surface
 * for dependencies not yet adapted to isolates.
 */
export default defineConfig({
  test: {
    include: ['src/identities/*.test.ts'],
    pool: cloudflarePool({
      miniflare: {
        compatibilityDate: '2024-10-22',
        compatibilityFlags: ['nodejs_compat'],
      },
    }),
  },
});
