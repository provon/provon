import { describe, expect, it } from 'vitest';
import { authErrorMessage } from './auth-error';

describe('authErrorMessage', () => {
  it('explains how to recover from an unlinked OAuth account', () => {
    expect(authErrorMessage('OAuthAccountNotLinked')).toContain(
      'connect this provider from Account settings',
    );
  });

  it('distinguishes expired auth state from credential failures', () => {
    expect(authErrorMessage('MissingCSRF')).toContain('secure sign-in session expired');
    expect(authErrorMessage('CredentialsSignin')).toBe('Unable to sign in with those credentials.');
  });

  it('uses a provider-neutral fallback for unknown errors', () => {
    expect(authErrorMessage('FutureAuthError')).toBe('Unable to sign in. Please try again.');
    expect(authErrorMessage('')).toBe('');
  });
});
