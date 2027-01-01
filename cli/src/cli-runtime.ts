import type { AuthStore } from './auth-store.js';
import type { CliIo } from './output.js';

/**
 * Runtime context injected into every CLI command. Keeps only capabilities
 * that are broadly useful: IO, environment, fetch, auth store, and a few OS helpers.
 */
export interface CliRuntime extends CliIo {
  fetchImpl: typeof fetch;
  env: Record<string, string | undefined>;
  authStore: AuthStore;
  openUrl: (url: string) => Promise<void>;
  readStdin: () => Promise<Uint8Array>;
}

export interface GlobalOptions {
  apiKey?: string;
  project?: string;
  org?: string;
  profile?: string;
}
