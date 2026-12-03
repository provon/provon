import type { WorkerRuntimeTestEnv } from './runtime-test-env.js';
import type { D1Migration } from 'cloudflare:test';

declare global {
  // `Cloudflare.Env` is the ambient global namespace exported by
  // @cloudflare/workers-types; module augmentation must use the same
  // namespace declaration so binding types merge into `env` from
  // `cloudflare:workers`. This cannot be expressed as an ES-module export.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Cloudflare {
    interface Env extends WorkerRuntimeTestEnv {
      TEST_META_MIGRATIONS: D1Migration[];
      TEST_METERING_MIGRATIONS: D1Migration[];
    }
  }
}
