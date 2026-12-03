import type { Version7Options } from 'uuid';
import { createPrefixedAuthId } from '../identity/uuid-v7.js';

export interface UserRecord {
  id: string;
  email: string;
  name: string | null;
  emailVerified: number | null;
}

/** Account user id prefix shared by password registration and federated sign-in. */
export const AUTH_USER_ID_PREFIX = 'auus';

/**
 * Mint an account user id: `auus` prefix + UUIDv7 body.
 *
 * The id is issued by the auth domain before the persistence port is called;
 * persistence implementations only write the supplied id and never assemble one.
 */
export function createAuthUserId(options?: Version7Options): string {
  return createPrefixedAuthId(AUTH_USER_ID_PREFIX, options);
}

export interface CreatePasswordUserInput {
  /** Account id pre-issued by the caller through {@link createAuthUserId}. */
  id: string;
  email: string;
  name?: string | null;
  passwordHash: string;
  passwordSalt: string;
  passwordIterations: number;
}

export interface UserStore {
  findByEmail(email: string): Promise<UserRecord | null>;
  createPasswordUser(input: CreatePasswordUserInput): Promise<UserRecord>;
}

export class UserAlreadyExistsError extends Error {
  constructor(message = 'An account with this email already exists') {
    super(message);
    this.name = 'UserAlreadyExistsError';
  }
}
