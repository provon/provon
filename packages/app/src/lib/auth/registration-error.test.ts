import { describe, expect, it } from 'vitest';
import { ApiError } from '$lib/api/errors';
import { registrationErrorView } from './registration-error';

describe('registrationErrorView', () => {
  it('maps an existing account to a sign-in action', () => {
    expect(
      registrationErrorView(
        new ApiError('An account with this email already exists', {
          status: 409,
          code: 'ACCOUNT_ALREADY_EXISTS',
        }),
      ),
    ).toEqual({
      status: 409,
      message: 'An account with this email already exists. Sign in instead.',
    });
  });

  it('does not expose workspace or infrastructure errors', () => {
    expect(
      registrationErrorView(
        new ApiError('Project limit of 1 reached for this organization.', {
          status: 403,
          code: 'LIMIT_EXCEEDED',
        }),
      ),
    ).toEqual({
      status: 403,
      message: 'Could not create account. Please try again.',
    });
  });
});
