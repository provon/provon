import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll } from 'vitest';

/**
 * Workers-pool global setup, declared by the workers project in `vitest.config.ts`
 * (`setupFiles`). It applies the packaged D1 migrations to the miniflare test
 * databases before the project's tests run. It lives outside
 * `src/` as configuration infrastructure: no test file imports it, it is not a
 * fixture, and it is excluded from the production tsconfig program.
 */
beforeAll(async () => {
  await applyD1Migrations(env.PROVON_META_DB, env.TEST_META_MIGRATIONS);
  await applyD1Migrations(env.PROVON_METERING_DB, env.TEST_METERING_MIGRATIONS);
});
