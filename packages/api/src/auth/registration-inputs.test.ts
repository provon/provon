import { describe, expect, it } from 'vitest';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import { isValidEmail, passwordRegisterInput } from './registration-inputs.js';

describe('isValidEmail', () => {
  it.each([
    'user@example.com',
    'Ada.Lovelace@sub.domain.co.uk',
    'a+b@example.io',
    '  spaced@example.com  ',
  ])('accepts %p', (email) => {
    expect(isValidEmail(email)).toBe(true);
  });

  it.each([
    'not-an-email',
    'missing-at.example.com',
    'user@',
    '@example.com',
    'user@example',
    'user@.com',
    'user@example..com',
    '',
  ])('rejects malformed %p', (email) => {
    expect(isValidEmail(email)).toBe(false);
  });
});

describe('passwordRegisterInput', () => {
  it('parses a valid registration body and trims the email', () => {
    expect(
      passwordRegisterInput({
        email: '  user@example.com  ',
        password: 'password123',
        name: 'Ada',
      }),
    ).toEqual({ email: 'user@example.com', password: 'password123', name: 'Ada' });
  });

  it('omits an absent name', () => {
    expect(passwordRegisterInput({ email: 'user@example.com', password: 'password123' })).toEqual({
      email: 'user@example.com',
      password: 'password123',
    });
  });

  it('rejects a missing email with a validation error', () => {
    expect(() => passwordRegisterInput({ password: 'password123' })).toThrow(
      WorkspaceValidationError,
    );
  });

  it('rejects a malformed email with a validation error', () => {
    expect(() => passwordRegisterInput({ email: 'not-an-email', password: 'password123' })).toThrow(
      WorkspaceValidationError,
    );
  });

  it('passes the password through untouched so the domain policy owns strength', () => {
    expect(passwordRegisterInput({ email: 'user@example.com', password: 'short' }).password).toBe(
      'short',
    );
  });
});
