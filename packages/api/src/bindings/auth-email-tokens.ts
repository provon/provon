import type { AuthEmailOptions } from '@provon/auth/email-tokens/delivery';
import {
  createAuthEmailTokenService,
  type AuthEmailTokenService,
} from '@provon/auth/email-tokens/service';
import type { UserStore } from '@provon/auth/users/user-store';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import { createDrizzleAuthEmailTokenRepository } from '@provon/meta-store/auth/auth-email-token-repository';
import { createDrizzleEmailVerificationCommand } from '@provon/meta-store/auth/email-verification-command';
import { createDrizzlePasswordResetCommand } from '@provon/meta-store/auth/password-reset-command';

/**
 * Binds the auth email-token domain service to its Drizzle adapters.
 *
 * Wiring a domain service to concrete adapters is composition-root work, so it
 * belongs here rather than in `@provon/meta-store`: a persistence package that
 * assembles a domain service both inverts the direction of control and forces
 * every consumer of one adapter to pull in the whole service graph.
 */
export interface AuthEmailTokenServiceOptions {
  metaDb: MetaDb;
  sql: SqlExecutor;
  userStore: UserStore;
  getOptions?: () => AuthEmailOptions;
}

export function createDrizzleBackedAuthEmailTokenService(
  options: AuthEmailTokenServiceOptions,
): AuthEmailTokenService {
  return createAuthEmailTokenService({
    emailTokens: createDrizzleAuthEmailTokenRepository(options.metaDb),
    userStore: options.userStore,
    emailVerificationCommand: createDrizzleEmailVerificationCommand({ db: options.sql }),
    passwordResetCommand: createDrizzlePasswordResetCommand({ db: options.sql }),
    ...(options.getOptions ? { getOptions: options.getOptions } : {}),
  });
}
