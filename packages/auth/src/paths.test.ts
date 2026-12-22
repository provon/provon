import { describe, expect, it } from 'vitest';
import {
  AUTH_BACKEND_BASE_PATH,
  CHECK_EMAIL_UI_PATH,
  FORGOT_PASSWORD_UI_PATH,
  INVITATION_UI_PATH,
  RESET_PASSWORD_UI_PATH,
  SIGN_IN_UI_PATH,
  SIGN_UP_UI_PATH,
  USER_AUTHORIZATION_PATH,
  USER_AUTHORIZATION_RETURN_PATH,
  USER_AUTHORIZATION_SWITCH_ACCOUNT_PATH,
  USER_AUTHORIZATION_UI_PATH,
  USER_ACCESS_TOKEN_PATH,
  USER_ACCESS_REVOCATION_PATH,
  VERIFY_EMAIL_UI_PATH,
  WORKSPACE_SESSION_PATH,
  authBackendPath,
  isAuthBackendRoute,
  isAuthUiRoute,
  normalizeInternalAuthCallbackPath,
  organizationInvitationPath,
  resetPasswordPath,
  resolveAuthUiPathname,
  verifyEmailPath,
} from './paths.js';

describe('auth routes', () => {
  it('exposes top-level authentication UI routes without a /login prefix', () => {
    expect(SIGN_IN_UI_PATH).toBe('/login');
    expect(SIGN_UP_UI_PATH).toBe('/signup');
    expect(CHECK_EMAIL_UI_PATH).toBe('/check-email');
    expect(FORGOT_PASSWORD_UI_PATH).toBe('/forgot-password');
    expect(RESET_PASSWORD_UI_PATH).toBe('/reset-password');
    expect(VERIFY_EMAIL_UI_PATH).toBe('/verify-email');
    expect(INVITATION_UI_PATH).toBe('/invite');
    expect(USER_AUTHORIZATION_UI_PATH).toBe('/authorize');
    expect(AUTH_BACKEND_BASE_PATH).toBe('/auth');
    expect(WORKSPACE_SESSION_PATH).toBe('/_workspace/session');
    expect(USER_AUTHORIZATION_PATH).toBe('/v1/auth/user-access/authorize');
    expect(USER_AUTHORIZATION_SWITCH_ACCOUNT_PATH).toBe('/v1/auth/user-access/switch-account');
    expect(USER_ACCESS_TOKEN_PATH).toBe('/v1/auth/user-access/token');
    expect(USER_ACCESS_REVOCATION_PATH).toBe('/v1/auth/user-access/revoke');
    expect(USER_AUTHORIZATION_RETURN_PATH).toBe('/authorize');
    expect(authBackendPath('/callback/credentials')).toBe('/auth/callback/credentials');
    expect(verifyEmailPath('token value')).toBe('/verify-email/token%20value');
    expect(resetPasswordPath('secret-token')).toBe('/reset-password/secret-token');
    expect(organizationInvitationPath('invite-token')).toBe('/invite/invite-token');
  });

  it('uses a backend subtree convention instead of action allowlists', () => {
    expect(isAuthBackendRoute('/auth/callback/credentials')).toBe(true);
    expect(isAuthBackendRoute('/auth/session')).toBe(true);
    expect(isAuthBackendRoute('/auth/signin/enterprise-oidc')).toBe(true);
    expect(isAuthBackendRoute('/auth/future-auth-action')).toBe(true);

    expect(isAuthBackendRoute('/login')).toBe(false);
    expect(isAuthBackendRoute('/signup')).toBe(false);
    expect(isAuthBackendRoute('/reset-password/token')).toBe(false);
    expect(isAuthBackendRoute('/v1/workspace')).toBe(false);
  });

  it('recognizes top-level authentication UI routes', () => {
    expect(isAuthUiRoute('/login')).toBe(true);
    expect(isAuthUiRoute('/signup')).toBe(true);
    expect(isAuthUiRoute('/forgot-password')).toBe(true);
    expect(isAuthUiRoute('/check-email')).toBe(true);
    expect(isAuthUiRoute('/authorize')).toBe(true);
    expect(isAuthUiRoute('/reset-password/secret-token')).toBe(true);
    expect(isAuthUiRoute('/verify-email/secret-token')).toBe(true);
    expect(isAuthUiRoute('/invite/invite-token')).toBe(true);

    expect(isAuthUiRoute('/projects/proj/home')).toBe(false);
    expect(isAuthUiRoute('/auth/sign-in')).toBe(false);
    expect(isAuthUiRoute('/login-help')).toBe(false);
  });

  it('projects backend AuthJS pages onto their top-level UI routes', () => {
    expect(resolveAuthUiPathname('/auth/sign-in')).toBe('/login');
    expect(resolveAuthUiPathname('/auth/sign-up')).toBe('/signup');
    expect(resolveAuthUiPathname('/auth/check-email')).toBe('/check-email');
    expect(resolveAuthUiPathname('/auth/forgot-password')).toBe('/forgot-password');
    expect(resolveAuthUiPathname('/auth/user-authorization')).toBe('/authorize');
    // Auth failures render on the sign-in page via the error query string.
    expect(resolveAuthUiPathname('/auth/error')).toBe('/login');
    // Token remainders are preserved.
    expect(resolveAuthUiPathname('/auth/reset-password/secret-token')).toBe(
      '/reset-password/secret-token',
    );
    expect(resolveAuthUiPathname('/auth/verify-email/secret-token')).toBe(
      '/verify-email/secret-token',
    );
    expect(resolveAuthUiPathname('/auth/invite/invite-token')).toBe('/invite/invite-token');
  });

  it('leaves already top-level UI page pathnames untouched', () => {
    expect(resolveAuthUiPathname('/login')).toBe('/login');
    expect(resolveAuthUiPathname('/signup')).toBe('/signup');
    expect(resolveAuthUiPathname('/reset-password/secret-token')).toBe(
      '/reset-password/secret-token',
    );
  });

  it('does not project non-page backend actions or unrelated paths', () => {
    expect(resolveAuthUiPathname('/auth/callback/credentials')).toBeNull();
    expect(resolveAuthUiPathname('/auth/signin/github')).toBeNull();
    expect(resolveAuthUiPathname('/auth/csrf')).toBeNull();
    expect(resolveAuthUiPathname('/projects/proj/home')).toBeNull();
    expect(resolveAuthUiPathname('/v1/auth/sessions')).toBeNull();
  });

  it('normalizes only absolute internal callback paths', () => {
    expect(normalizeInternalAuthCallbackPath('/projects/local/home?tab=traces#latest')).toBe(
      '/projects/local/home?tab=traces#latest',
    );
    expect(normalizeInternalAuthCallbackPath('/login')).toBe('/login');

    expect(normalizeInternalAuthCallbackPath('projects/local/home')).toBeNull();
    expect(normalizeInternalAuthCallbackPath('https://attacker.example')).toBeNull();
    expect(normalizeInternalAuthCallbackPath('//attacker.example/login')).toBeNull();
    expect(normalizeInternalAuthCallbackPath('/\\attacker.example/login')).toBeNull();
  });
});
