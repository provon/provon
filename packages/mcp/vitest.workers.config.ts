import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

/**
 * Workers acceptance: the MCP identity UUIDv7 tests (src/identity/mcp-uuidv7.test.ts)
 * re-run inside the workerd runtime with fixed time and fixed random bytes, proving
 * Web Crypto random bytes produce identical output on Node and Workers. Tests that
 * depend on Node APIs, yaml parsing or business predicates run under the default
 * Node config and are excluded here.
 */
export default defineConfig({
  test: {
    include: ['src/identity/mcp-uuidv7.test.ts'],
    pool: cloudflarePool({
      miniflare: {
        compatibilityDate: '2024-10-22',
        compatibilityFlags: ['nodejs_compat'],
      },
    }),
  },
});
