import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

/**
 * Workers dual-pool config for the model-pricing domain.
 *
 * Goal: identity-factory fixed vectors (injected timestamp / random bytes) must
 * really run inside a Workers isolate, proving Web Crypto random bytes and the
 * UUIDv7 layout produce identical output on Node and Workers. The remaining
 * catalog-matching and cost-calculation tests stay in the Node pool to avoid
 * widening the isolate adaptation surface.
 */
export default defineConfig({
  test: {
    include: ['src/model-price-ids.test.ts'],
    pool: cloudflarePool({
      miniflare: {
        compatibilityDate: '2024-10-22',
        compatibilityFlags: ['nodejs_compat'],
      },
    }),
  },
});
