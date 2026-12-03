import { ApiError } from '$lib/api/errors';

export function isEmailNotVerifiedError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === 'EMAIL_NOT_VERIFIED';
}
