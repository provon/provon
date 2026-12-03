import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

// Only the loopback HTTP-server suite needs Node. All other tests run in workerd,
// including colocated logic tests and tests that use native platform bindings.
const nodeTests = ['src/platform/mcp/connection-pool-http.test.ts'];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          include: nodeTests,
        },
      },
      {
        plugins: [
          cloudflareTest(async () => ({
            wrangler: {
              configPath: './wrangler.test.jsonc',
            },
            miniflare: {
              bindings: {
                TEST_META_MIGRATIONS: await readD1Migrations(
                  decodeURIComponent(
                    new URL('../../packages/meta-store/drizzle', import.meta.url).pathname,
                  ),
                ),
                TEST_METERING_MIGRATIONS: await readD1Migrations(
                  decodeURIComponent(
                    new URL('../../packages/metering-store/drizzle', import.meta.url).pathname,
                  ),
                ),
              },
            },
          })),
        ],
        test: {
          name: 'workers',
          include: ['src/**/*.test.ts'],
          exclude: nodeTests,
          setupFiles: ['workers.setup.ts'],
        },
      },
    ],
  },
});
