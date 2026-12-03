import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consumeVerificationIntentInBrowser,
  rememberVerificationIntentInBrowser,
} from './verification-intent';

function stubCookieDocument(initial: Record<string, string> = {}): Map<string, string> {
  const values = new Map(Object.entries(initial));
  vi.stubGlobal(
    'document',
    Object.create(null, {
      cookie: {
        get: () =>
          Array.from(values.entries())
            .map(([name, value]) => `${name}=${value}`)
            .join('; '),
        set: (raw: string) => {
          const [pair, ...attributes] = raw.split(';').map((part) => part.trim());
          const [name, cookieValue] = pair.split('=');
          if (attributes.some((attribute) => attribute.toLowerCase() === 'max-age=0')) {
            values.delete(name);
          } else {
            values.set(name, cookieValue);
          }
        },
        configurable: true,
      },
    }),
  );
  vi.stubGlobal('location', { protocol: 'https:' });
  return values;
}

describe('verification intent browser cookie', () => {
  beforeEach(() => {
    stubCookieDocument();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes non-httpOnly verification intent cookies from the browser', () => {
    const setSpy = vi.spyOn(document, 'cookie', 'set');

    rememberVerificationIntentInBrowser({
      email: 'user@example.com',
      callbackUrl: '/projects/example/dashboard',
    });

    const cookie = document.cookie;
    expect(cookie).toContain('provon.verification-email=user%40example.com');
    expect(cookie).toContain('provon.verification-callback=%2Fprojects%2Fexample%2Fdashboard');

    const setValues = setSpy.mock.calls.map(([value]) => String(value));
    expect(setValues.some((value) => value.includes('Path=/auth'))).toBe(true);
    expect(setValues.some((value) => value.includes('SameSite=Lax'))).toBe(true);
    expect(setValues.some((value) => value.includes('Secure'))).toBe(true);
  });

  it('consumes and clears verification intent cookies', () => {
    stubCookieDocument({
      'provon.verification-email': 'user%40example.com',
      'provon.verification-callback': '%2Fprojects%2Fexample%2Fdashboard',
    });

    expect(consumeVerificationIntentInBrowser()).toEqual({
      email: 'user@example.com',
      callbackUrl: '/projects/example/dashboard',
    });
    expect(document.cookie).toBe('');
  });
});
