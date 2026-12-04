import type { AuthResolver } from '@provon/auth/resolver';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { MetaDatabase } from './meta-database.js';

export interface AuthResolverFactoryInput {
  metaDb: MetaDatabase;
  metaSql: SqlExecutor;
}

/**
 * Resolves a user-access bearer token into the same workspace identity a cookie
 * session carries. Only user-access tokens are eligible; API-key bearers return
 * undefined so they keep the capability-checked project routes.
 */
export interface UserAccessSessionResolver {
  resolveUser(request: Request): Promise<SessionUser | undefined>;
}

export interface AuthAssemblyAdapters {
  createAuthResolver?(input: AuthResolverFactoryInput): AuthResolver | undefined;
  createUserAccessSessionResolver?(
    input: AuthResolverFactoryInput,
  ): UserAccessSessionResolver | undefined;
}
