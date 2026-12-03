const AUTH_ERROR_MESSAGES: Record<string, string> = {
  OAuthAccountNotLinked:
    'This email already belongs to an existing account. Sign in with your original method, then connect this provider from Account settings.',
  AccessDenied: 'The provider did not authorize sign in.',
  OAuthCallbackError: 'The provider could not complete sign in. Please try again.',
  CallbackRouteError: 'The provider could not complete sign in. Please try again.',
  MissingCSRF: 'Your secure sign-in session expired. Refresh the page and try again.',
  InvalidCheck: 'The sign-in request expired or could not be verified. Please try again.',
  Configuration: 'Sign in is temporarily unavailable.',
  CredentialsSignin: 'Unable to sign in with those credentials.',
};

export function authErrorMessage(error: string): string {
  if (!error) return '';
  return AUTH_ERROR_MESSAGES[error] ?? 'Unable to sign in. Please try again.';
}
