import { describe, expect, it } from 'vitest';
import { ApiError } from '$lib/api/errors';
import { isEmailNotVerifiedError } from './credential-error';

describe('isEmailNotVerifiedError', () => {
  it('recognizes the credential verification error code', () => {
    expect(
      isEmailNotVerifiedError(
        new ApiError('Verify your email before signing in', {
          status: 403,
          code: 'EMAIL_NOT_VERIFIED',
        }),
      ),
    ).toBe(true);
  });

  it('does not expose other credential failures as verification state', () => {
    expect(
      isEmailNotVerifiedError(
        new ApiError('Invalid credentials', {
          status: 401,
          code: 'INVALID_CREDENTIALS',
        }),
      ),
    ).toBe(false);
  });
});
