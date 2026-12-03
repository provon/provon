import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

/**
 * Workers acceptance: the usage fact derived-id tests (src/usage/fact-id.test.ts)
 * re-run their golden vectors inside workerd, proving the TextEncoder (UTF-8)
 * length frames and bigint FNV-1a mixing agree byte-for-byte on Node and on the
 * Workers/D1 side. Adapter tests depending on libSQL/Drizzle run only under the
 * default Node config and are excluded here.
 */
export default defineConfig({
  test: {
    include: ['src/usage/fact-id.test.ts'],
    pool: cloudflarePool({
      miniflare: {
        compatibilityDate: '2024-10-22',
        compatibilityFlags: ['nodejs_compat'],
      },
    }),
  },
});
