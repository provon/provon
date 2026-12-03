import {
  CHECK_EMAIL_UI_PATH,
  FORGOT_PASSWORD_UI_PATH,
  SIGN_IN_UI_PATH,
  SIGN_UP_UI_PATH,
  normalizeInternalAuthCallbackPath,
} from '@provon/auth/paths';

export type AuthPageMode = 'sign-in' | 'sign-up' | 'forgot-password' | 'check-email';

const AUTH_PAGE_MODE_PATHS: Readonly<Record<AuthPageMode, string>> = {
  'sign-in': SIGN_IN_UI_PATH,
  'sign-up': SIGN_UP_UI_PATH,
  'forgot-password': FORGOT_PASSWORD_UI_PATH,
  'check-email': CHECK_EMAIL_UI_PATH,
};

export interface AuthPageHrefInput {
  mode?: AuthPageMode;
  email?: string | null;
  callbackUrl?: string | null;
  includeCallbackUrl?: boolean;
}

export function shouldExposeCallbackUrl(value: string | null | undefined): boolean {
  const callbackUrl = normalizeInternalAuthCallbackPath(value);
  return Boolean(callbackUrl && callbackUrl !== '/');
}

export function authPageHref(input: AuthPageHrefInput = {}): string {
  const params = new URLSearchParams();

  const email = input.email?.trim();
  if (email) params.set('email', email);

  const callbackUrl = normalizeInternalAuthCallbackPath(input.callbackUrl);
  if (input.includeCallbackUrl && callbackUrl && callbackUrl !== '/') {
    params.set('callbackUrl', callbackUrl);
  }

  const query = params.toString();
  const pathname = AUTH_PAGE_MODE_PATHS[input.mode ?? 'sign-in'];
  return query ? `${pathname}?${query}` : pathname;
}
