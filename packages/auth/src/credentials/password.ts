import { pbkdf2Sha256Base64Url } from './password-kdf.js';
import { randomBase64Url } from '@provon/auth/crypto/material';
import { safeEqualBase64Url } from '@provon/auth/crypto/material';

const PASSWORD_KEY_LENGTH = 64;
export const DEFAULT_PASSWORD_ITERATIONS = 100_000;

export interface PasswordHashRecord {
  passwordHash: string;
  passwordSalt: string;
  passwordIterations: number;
}

export async function hashPassword(
  password: string,
  iterations = DEFAULT_PASSWORD_ITERATIONS,
): Promise<PasswordHashRecord> {
  const salt = randomBase64Url(32);
  const hash = await derivePasswordHash(password, salt, iterations);
  return {
    passwordHash: hash,
    passwordSalt: salt,
    passwordIterations: iterations,
  };
}

export async function verifyPassword(
  password: string,
  record: PasswordHashRecord,
): Promise<boolean> {
  const candidate = await derivePasswordHash(
    password,
    record.passwordSalt,
    record.passwordIterations,
  );
  return safeEqualBase64Url(candidate, record.passwordHash);
}

/**
 * Thrown when a supplied password does not meet the minimum strength policy.
 * Carries a stable type so the HTTP layer can return 400 instead of a generic
 * 500 for what is a client input error.
 */
export class WeakPasswordError extends Error {
  constructor(message = 'Password must be at least 8 characters') {
    super(message);
    this.name = 'WeakPasswordError';
  }
}

export function assertStrongEnoughPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 8) {
    throw new WeakPasswordError();
  }
  return password;
}

function derivePasswordHash(password: string, salt: string, iterations: number): Promise<string> {
  return pbkdf2Sha256Base64Url({
    password,
    salt,
    iterations,
    keyLengthBytes: PASSWORD_KEY_LENGTH,
  });
}
