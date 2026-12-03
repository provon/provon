import { clearBrowserCookie, readBrowserCookie } from './browser-cookies';

const EMAIL_COOKIE = 'provon.verification-email';
const CALLBACK_COOKIE = 'provon.verification-callback';
const MAX_AGE_SECONDS = 24 * 60 * 60;

export function rememberVerificationIntentInBrowser(input: {
  email: string;
  callbackUrl: string;
}): void {
  if (typeof document === 'undefined') return;
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  const value = `${input.email}`;
  const callback = input.callbackUrl;
  const cookie = `Path=/auth; Max-Age=${MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
  document.cookie = `${EMAIL_COOKIE}=${encodeURIComponent(value)}; ${cookie}`;
  document.cookie = `${CALLBACK_COOKIE}=${encodeURIComponent(callback)}; ${cookie}`;
}

export function consumeVerificationIntentInBrowser(): {
  email: string | undefined;
  callbackUrl: string | undefined;
} {
  const email = readBrowserCookie(EMAIL_COOKIE) ?? undefined;
  const callbackUrl = readBrowserCookie(CALLBACK_COOKIE) ?? undefined;
  clearBrowserCookie(EMAIL_COOKIE, '/auth');
  clearBrowserCookie(CALLBACK_COOKIE, '/auth');
  return { email, callbackUrl };
}
