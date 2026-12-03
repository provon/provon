import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

// Workers-pool config proves @provon/telemetry-schema boots in a Workers isolate.
// Required by T-04 dual-target CI.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    pool: cloudflarePool({
      miniflare: {
        compatibilityDate: '2024-10-22',
        compatibilityFlags: ['nodejs_compat'],
      },
    }),
  },
});
