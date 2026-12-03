import { describe, expect, it } from 'vitest';
import { authPublicOrigins, createAuthConfig } from './config.js';
import { DEFAULT_SECURE_SESSION_COOKIE_NAME } from './session-cookies.js';

describe('createAuthConfig', () => {
  it('scopes the session cookie across trusted Provon subdomains', () => {
    const { config } = createAuthConfig({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      env: {
        PROVON_AUTH_COOKIE_DOMAIN: '.example.test',
        PROVON_WORKBENCH_ORIGINS: 'https://app.example.test',
      },
    });

    expect(config.cookies?.sessionToken).toEqual({
      name: DEFAULT_SECURE_SESSION_COOKIE_NAME,
      options: {
        domain: '.example.test',
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: true,
      },
    });
    expect(config.pages).toEqual({
      signIn: '/login',
      error: '/login',
    });
  });

  it('uses a configured session cookie name with the configured domain', () => {
    const { config } = createAuthConfig({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      env: {
        PROVON_AUTH_COOKIE_DOMAIN: '.instance.example.test',
        PROVON_AUTH_SESSION_COOKIE_NAME: '__Secure-instance.session-token',
        PROVON_WORKBENCH_ORIGINS: 'https://instance.example.test',
      },
    });

    expect(config.cookies?.sessionToken).toEqual({
      name: '__Secure-instance.session-token',
      options: {
        domain: '.instance.example.test',
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: true,
      },
    });
  });

  it.each([
    {},
    { PROVON_AUTH_SESSION_COOKIE_NAME: '' },
    { PROVON_AUTH_SESSION_COOKIE_NAME: '   ' },
  ])('leaves unconfigured session cookies to AuthJS: %j', (env) => {
    const { config } = createAuthConfig({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      env,
    });

    expect(config.cookies).toBeUndefined();
  });

  it.each(['__Secure-instance.session-token', DEFAULT_SECURE_SESSION_COOKIE_NAME])(
    'uses an explicit cookie name without introducing a shared domain: %s',
    (name) => {
      const { config } = createAuthConfig({
        metaDatabase: { drizzle: {}, client: {} as never },
        secret: 'test-secret',
        env: { PROVON_AUTH_SESSION_COOKIE_NAME: `  ${name}  ` },
      });

      expect(config.cookies?.sessionToken).toEqual({
        name,
        options: { httpOnly: true, sameSite: 'lax', path: '/', secure: true },
      });
    },
  );

  it('uses the secure default for a shared domain when the name override is blank', () => {
    const { config } = createAuthConfig({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      env: {
        PROVON_AUTH_COOKIE_DOMAIN: 'example.test',
        PROVON_AUTH_SESSION_COOKIE_NAME: '   ',
      },
    });

    expect(config.cookies?.sessionToken?.name).toBe(DEFAULT_SECURE_SESSION_COOKIE_NAME);
    expect(config.cookies?.sessionToken?.options.domain).toBe('.example.test');
  });

  it('rejects an invalid session cookie name instead of falling back to a legacy name', () => {
    expect(() =>
      createAuthConfig({
        metaDatabase: { drizzle: {}, client: {} as never },
        secret: 'test-secret',
        env: { PROVON_AUTH_SESSION_COOKIE_NAME: 'not-a-secure-prefix' },
      }),
    ).toThrow(/Invalid PROVON_AUTH_SESSION_COOKIE_NAME/);
  });

  it('uses an explicit auth origin instead of browser origins for forwarded auth requests', () => {
    expect(
      authPublicOrigins({
        PROVON_AUTH_ORIGIN: 'https://api.example.test',
        PROVON_WORKBENCH_ORIGINS: 'https://app.example.test',
      }),
    ).toEqual(['https://api.example.test']);
    expect(
      authPublicOrigins({
        PROVON_WORKBENCH_ORIGINS: 'https://example.test',
      }),
    ).toEqual(['https://example.test']);
  });

  it('redirects only to the API or trusted Workbench origins', async () => {
    const { config } = createAuthConfig({
      metaDatabase: { drizzle: {}, client: {} as never },
      secret: 'test-secret',
      env: {
        PROVON_WORKBENCH_ORIGINS: 'https://app.example.test',
      },
    });
    const redirect = config.callbacks?.redirect as (input: {
      url: string;
      baseUrl: string;
    }) => Promise<string>;

    await expect(
      redirect({
        url: 'https://app.example.test/projects/project_1/home',
        baseUrl: 'https://api.example.test',
      }),
    ).resolves.toBe('https://app.example.test/projects/project_1/home');
    await expect(
      redirect({
        url: 'https://attacker.example/callback',
        baseUrl: 'https://api.example.test',
      }),
    ).resolves.toBe('https://app.example.test');
  });
});
