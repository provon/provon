import type { Provider } from '@auth/core/providers';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { createCredentialProviders } from './credentials-provider.js';
import { createOAuthProviders } from './oauth-providers.js';
import type { AuthProviderEnvironment } from './types.js';

export type { AuthProviderEnvironment, PublicAuthProvider, PublicSsoProvider } from './types.js';
export { createCredentialProviders } from './credentials-provider.js';
export {
  createOAuthProviders,
  getEnabledOAuthProviders,
  getEnabledSsoProviders,
} from './oauth-providers.js';

export function createAuthProviders(
  db: SqlExecutor,
  env: AuthProviderEnvironment = process.env,
): Provider[] {
  return [...createCredentialProviders(db), ...createOAuthProviders(env)];
}
