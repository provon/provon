// Ambient SvelteKit types.
// See https://kit.svelte.dev/docs/types#app for the full list.

import type { Session } from '@provon/api/auth/types';

declare global {
  const __APP_VERSION__: string;
  const __PROVON_API_ORIGIN__: string;

  namespace App {
    interface Locals {
      auth: () => Promise<Session | null>;
    }

    interface PageData {
      session?: Session | null;
    }
  }
}

export {};
