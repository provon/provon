import { describe, expect, it } from 'vitest';
import { authPageHref, shouldExposeCallbackUrl } from './auth-page-url';

describe('auth page URL helpers', () => {
  it('keeps the default callback URL internal', () => {
    expect(shouldExposeCallbackUrl('/')).toBe(false);
    expect(authPageHref({ callbackUrl: '/', includeCallbackUrl: true })).toBe('/login');
    expect(
      authPageHref({
        mode: 'sign-up',
        callbackUrl: '/',
        includeCallbackUrl: true,
      }),
    ).toBe('/signup');
  });

  it('preserves explicit non-default callback URLs', () => {
    expect(shouldExposeCallbackUrl('/projects/proj_123/dashboard')).toBe(true);
    expect(
      authPageHref({
        mode: 'forgot-password',
        email: 'test@provon.dev',
        callbackUrl: '/projects/proj_123/dashboard',
        includeCallbackUrl: true,
      }),
    ).toBe(
      '/forgot-password?email=test%40provon.dev&callbackUrl=%2Fprojects%2Fproj_123%2Fdashboard',
    );
    expect(
      authPageHref({
        mode: 'check-email',
        email: 'test@provon.dev',
        callbackUrl: '/projects/proj_123/dashboard',
        includeCallbackUrl: true,
      }),
    ).toBe('/check-email?email=test%40provon.dev&callbackUrl=%2Fprojects%2Fproj_123%2Fdashboard');
  });

  it('rejects external callback URLs', () => {
    expect(shouldExposeCallbackUrl('https://example.com')).toBe(false);
    expect(
      authPageHref({
        callbackUrl: 'https://example.com',
        includeCallbackUrl: true,
      }),
    ).toBe('/login');
  });
});
