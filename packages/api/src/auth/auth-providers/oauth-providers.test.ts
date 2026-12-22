import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OAuthConfig, OIDCConfig } from '@auth/core/providers/oauth';
import {
  createOAuthProviders,
  getEnabledOAuthProviders,
  getEnabledSsoProviders,
} from './oauth-providers.js';

describe('createOAuthProviders', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requires verified Google identity claims and keeps no provider tokens', async () => {
    const provider = oauthProviderOptions('google', {
      AUTH_GOOGLE_CLIENT_ID: 'google-client',
      AUTH_GOOGLE_CLIENT_SECRET: 'google-secret',
    });

    expect(provider.checks).toEqual(['pkce', 'state', 'nonce']);
    expect(provider.authorization?.params?.prompt).toBe('select_account');
    expect(provider.allowDangerousEmailAccountLinking).toBeUndefined();
    expect(provider.account?.({ access_token: 'access', id_token: 'id-token' })).toEqual({});
    expect(() =>
      provider.profile?.(
        {
          sub: 'google-subject',
          email: 'user@example.com',
          email_verified: false,
        },
        {},
      ),
    ).toThrow(/email is not verified/);

    const user = await provider.profile?.(
      {
        sub: 'google-subject',
        email: 'user@example.com',
        email_verified: true,
        name: 'User',
        picture: 'https://example.com/avatar.png',
      },
      {},
    );
    expect(user).toMatchObject({
      id: 'google-subject',
      email: 'user@example.com',
      name: 'User',
      image: 'https://example.com/avatar.png',
    });
    expect((user as { emailVerified?: unknown }).emailVerified).toBeInstanceOf(Date);
  });

  it('uses a verified GitHub email instead of an unverified primary email', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/user/emails')) {
        return Response.json([
          {
            email: 'primary-unverified@example.com',
            primary: true,
            verified: false,
            visibility: 'private',
          },
          {
            email: 'verified@example.com',
            primary: false,
            verified: true,
            visibility: 'private',
          },
        ]);
      }
      return Response.json({
        id: 123,
        login: 'octocat',
        name: 'Octo Cat',
        email: null,
        avatar_url: 'https://example.com/avatar.png',
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const provider = oauthProviderOptions('github', {
      AUTH_GITHUB_CLIENT_ID: 'github-client',
      AUTH_GITHUB_CLIENT_SECRET: 'github-secret',
    });

    expect(provider.checks).toEqual(['pkce', 'state']);
    expect(provider.allowDangerousEmailAccountLinking).toBeUndefined();
    expect(provider.account?.({ access_token: 'access' })).toEqual({});

    const profile = await requestOAuthProfile(provider, 'access-token');
    const user = await provider.profile?.(profile, {});

    expect(user).toMatchObject({
      id: '123',
      email: 'verified@example.com',
      name: 'Octo Cat',
      image: 'https://example.com/avatar.png',
    });
    expect((user as { emailVerified?: unknown }).emailVerified).toBeInstanceOf(Date);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects GitHub accounts without a verified email', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith('/user/emails')
          ? Response.json([
              {
                email: 'unverified@example.com',
                primary: true,
                verified: false,
                visibility: 'private',
              },
            ])
          : Response.json({
              id: 123,
              login: 'octocat',
              name: null,
              email: null,
              avatar_url: 'https://example.com/avatar.png',
            }),
      ),
    );
    const provider = oauthProviderOptions('github', {
      AUTH_GITHUB_CLIENT_ID: 'github-client',
      AUTH_GITHUB_CLIENT_SECRET: 'github-secret',
    });

    await expect(requestOAuthProfile(provider, 'access-token')).rejects.toThrow(
      /does not have a verified email/,
    );
  });

  it('requires Enterprise OIDC email_verified by default', () => {
    const provider = enterpriseOidcProvider();

    expect(() =>
      provider.profile?.(
        {
          sub: 'oidc-subject',
          email: 'user@example.com',
          name: 'User',
        },
        {},
      ),
    ).toThrow(/email is not verified/);
  });

  it('exposes Enterprise OIDC as SSO only when its required configuration is complete', () => {
    expect(
      getEnabledSsoProviders({
        AUTH_OIDC_CLIENT_ID: 'client-id',
        AUTH_OIDC_CLIENT_SECRET: 'client-secret',
        AUTH_OIDC_ISSUER: 'https://idp.example.com',
        AUTH_OIDC_NAME: 'Company SSO',
      }),
    ).toEqual([
      {
        id: 'enterprise-oidc',
        name: 'Company SSO',
        type: 'oidc',
        canLinkAccount: false,
      },
    ]);
    expect(
      getEnabledSsoProviders({
        AUTH_OIDC_CLIENT_ID: 'client-id',
        AUTH_OIDC_ISSUER: 'https://idp.example.com',
      }),
    ).toEqual([]);
  });

  it('projects which configured social providers support signed-in account linking', () => {
    expect(
      getEnabledOAuthProviders({
        AUTH_APPLE_CLIENT_ID: 'apple-client',
        AUTH_APPLE_CLIENT_SECRET: 'apple-secret',
        AUTH_GITHUB_CLIENT_ID: 'github-client',
        AUTH_GITHUB_CLIENT_SECRET: 'github-secret',
      }),
    ).toEqual([
      { id: 'apple', name: 'Apple', canLinkAccount: false },
      { id: 'github', name: 'GitHub', canLinkAccount: true },
    ]);
  });

  it('returns a provider-verified marker when Enterprise OIDC email_verified is true', async () => {
    const provider = enterpriseOidcProvider();

    const user = (await provider.profile?.(
      {
        sub: 'oidc-subject',
        email: 'user@example.com',
        email_verified: true,
        name: 'User',
      },
      {},
    )) as { id: string; email: string; emailVerified?: unknown };

    expect(user).toMatchObject({
      id: 'oidc-subject',
      email: 'user@example.com',
    });
    expect(user.emailVerified).toBeInstanceOf(Date);
  });

  it('allows explicit trusted Enterprise OIDC providers without email_verified claims', async () => {
    const provider = enterpriseOidcProvider({
      AUTH_OIDC_EMAIL_TRUST_POLICY: 'trusted_provider',
    });

    const user = (await provider.profile?.(
      {
        sub: 'oidc-subject',
        email: 'user@example.com',
      },
      {},
    )) as { emailVerified?: unknown };

    expect(user.emailVerified).toBeInstanceOf(Date);
  });

  it('rejects Enterprise OIDC profiles without a stable subject', () => {
    const provider = enterpriseOidcProvider({
      AUTH_OIDC_EMAIL_TRUST_POLICY: 'trusted_provider',
    });

    expect(() =>
      provider.profile?.(
        {
          email: 'user@example.com',
        },
        {},
      ),
    ).toThrow(/subject claim/);
  });

  it('rejects unsupported Enterprise OIDC email trust policies', () => {
    expect(() =>
      enterpriseOidcProvider({
        AUTH_OIDC_EMAIL_TRUST_POLICY: 'trust_everything',
      }),
    ).toThrow(/AUTH_OIDC_EMAIL_TRUST_POLICY/);
  });
});

function enterpriseOidcProvider(
  overrides: Record<string, string | undefined> = {},
): OIDCConfig<Record<string, unknown>> {
  const provider = createOAuthProviders({
    AUTH_OIDC_CLIENT_ID: 'client-id',
    AUTH_OIDC_CLIENT_SECRET: 'client-secret',
    AUTH_OIDC_ISSUER: 'https://idp.example.com',
    ...overrides,
  }).find((candidate) => typeof candidate !== 'function' && candidate.id === 'enterprise-oidc');

  if (!provider || typeof provider === 'function') {
    throw new Error('Enterprise OIDC provider was not created');
  }

  return provider as OIDCConfig<Record<string, unknown>>;
}

function oauthProviderOptions(
  id: 'google' | 'github',
  env: Record<string, string>,
): OAuthConfig<Record<string, unknown>> {
  const provider = createOAuthProviders(env).find(
    (candidate) => typeof candidate !== 'function' && candidate.id === id,
  );
  if (!provider || typeof provider === 'function') {
    throw new Error(`${id} provider was not created`);
  }

  const options = (provider as typeof provider & { options?: OAuthConfig<Record<string, unknown>> })
    .options;
  if (!options) throw new Error(`${id} provider options were not created`);
  return options;
}

async function requestOAuthProfile(
  provider: OAuthConfig<Record<string, unknown>>,
  accessToken: string,
): Promise<Record<string, unknown>> {
  const userinfo = provider.userinfo;
  if (!userinfo || typeof userinfo === 'string' || !userinfo.request) {
    throw new Error('Provider userinfo request is not configured');
  }
  return (await userinfo.request({
    tokens: { access_token: accessToken },
    provider: {} as never,
  })) as Record<string, unknown>;
}
