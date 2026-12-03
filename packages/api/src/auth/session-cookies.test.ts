import { describe, expect, it } from 'vitest';
import { authSessionCookieName } from './session-cookies.js';

describe('authSessionCookieName', () => {
  it.each([
    undefined,
    {},
    { PROVON_AUTH_SESSION_COOKIE_NAME: '' },
    { PROVON_AUTH_SESSION_COOKIE_NAME: ' \t ' },
  ])('does not invent an override when unconfigured: %j', (env) => {
    expect(authSessionCookieName(env)).toBeUndefined();
  });

  it.each([
    '__Secure-authjs.session-token',
    '__Secure-instance.session-token',
    '__Secure-instance_2-token',
  ])('validates and trims a configured secure name: %s', (name) => {
    expect(authSessionCookieName({ PROVON_AUTH_SESSION_COOKIE_NAME: `  ${name}  ` })).toBe(name);
  });

  it.each([
    'authjs.session-token',
    '__secure-instance.session-token',
    '__Host-instance.session-token',
    '__Secure-',
    '__Secure-instance token',
    '__Secure-instance;token',
    '__Secure-instance=token',
    '__Secure-instance/token',
    '__Secure-instance\r\ntoken',
  ])('rejects an invalid configured name instead of using a default: %j', (name) => {
    expect(() => authSessionCookieName({ PROVON_AUTH_SESSION_COOKIE_NAME: name })).toThrow(
      /Invalid PROVON_AUTH_SESSION_COOKIE_NAME/,
    );
  });
});
