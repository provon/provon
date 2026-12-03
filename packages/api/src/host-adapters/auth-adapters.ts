import type { AuthResolver } from '@provon/auth/resolver';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import type { MetaDatabase } from './meta-database.js';

export interface AuthResolverFactoryInput {
  metaDb: MetaDatabase;
  metaSql: SqlExecutor;
}

export interface AuthAssemblyAdapters {
  createAuthResolver?(input: AuthResolverFactoryInput): AuthResolver | undefined;
}
