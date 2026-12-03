import { cloudflarePool } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

// Re-run the auth identity-minting golden vectors inside the Workers isolation
// pool to prove Web Crypto random bytes produce identical output in Node and
// Workers runtimes.
//
// email-tokens/service.test.ts asserts rejection chains for the token-revocation
// path used when email delivery fails; under Workers microtask scheduling the
// rejection settles after the test boundary and the pool reports it as an
// unhandled rejection (behavior under Node is identical and fully passing).
// That file stays covered by the Node `test` script and is excluded here.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/email-tokens/service.test.ts'],
    pool: cloudflarePool({
      miniflare: {
        compatibilityDate: '2024-10-22',
        compatibilityFlags: ['nodejs_compat'],
      },
    }),
  },
});
