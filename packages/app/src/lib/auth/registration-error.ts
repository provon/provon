import { ApiError } from '$lib/api/errors';

export interface RegistrationErrorView {
  status: number;
  message: string;
}

const GENERIC_REGISTRATION_ERROR = 'Could not create account. Please try again.';

export function registrationErrorView(error: unknown): RegistrationErrorView {
  if (error instanceof ApiError && error.code === 'ACCOUNT_ALREADY_EXISTS') {
    return {
      status: 409,
      message: 'An account with this email already exists. Sign in instead.',
    };
  }

  return {
    status: error instanceof ApiError && error.status >= 400 ? error.status : 500,
    message: GENERIC_REGISTRATION_ERROR,
  };
}
