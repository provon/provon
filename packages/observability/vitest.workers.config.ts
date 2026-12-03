import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

/**
 * Domain Workers acceptance: the blob fingerprint and every observability
 * identity (dashboard, ingest job/worker, snapshot, omitted attachment) run
 * the same algorithms inside the workerd isolate, verifying that Web Crypto
 * random bytes and TextEncoder(UTF-8) produce identical output on Node and
 * Workers. Only pure algorithm tests without Node runtime APIs are included;
 * the remaining tests run under the default Node environment.
 */
export default defineConfig({
  test: {
    include: [
      'src/blob-fingerprint.test.ts',
      'src/dashboards/identity.test.ts',
      'src/ingest/identity.test.ts',
      'src/conversation/evidence-snapshot-identity.test.ts',
      'src/trace/attachments-identity.test.ts',
    ],
    pool: cloudflarePool({
      miniflare: {
        compatibilityDate: '2024-10-22',
        compatibilityFlags: ['nodejs_compat'],
      },
    }),
  },
});
