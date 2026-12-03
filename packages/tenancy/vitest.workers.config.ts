import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

// Re-run the workspace identity minting/derivation golden vectors inside the
// Workers isolated runtime, proving Web Crypto random bytes and the TextEncoder
// digest produce identical output on both Node and Workers.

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
