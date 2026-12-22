import type { Provider } from '@auth/core/providers';
import type { OIDCConfig } from '@auth/core/providers/oauth';
import type { TokenSet, User } from '@auth/core/types';
import Google, { type GoogleProfile } from '@auth/core/providers/google';
import Apple from '@auth/core/providers/apple';
import GitHub, {
  type GitHubEmail,
  type GitHubProfile as AuthJsGitHubProfile,
} from '@auth/core/providers/github';
import type { AuthProviderEnvironment, PublicAuthProvider, PublicSsoProvider } from './types.js';

type EnterpriseOidcEmailTrustPolicy = 'verified_claim' | 'trusted_provider';

interface EnterpriseOidcProfile extends Record<string, unknown> {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

interface EnterpriseOidcUser extends User {
  emailVerified: Date;
}

interface VerifiedOAuthUser extends User {
  id: string;
  email: string;
  emailVerified: Date;
}

export function getEnabledOAuthProviders(
  env: AuthProviderEnvironment = process.env,
): PublicAuthProvider[] {
  const providers: PublicAuthProvider[] = [];
  if (env.AUTH_GOOGLE_CLIENT_ID && env.AUTH_GOOGLE_CLIENT_SECRET) {
    providers.push({ id: 'google', name: 'Google', canLinkAccount: true });
  }
  if (env.AUTH_APPLE_CLIENT_ID && env.AUTH_APPLE_CLIENT_SECRET) {
    providers.push({
      id: 'apple',
      name: 'Apple',
      canLinkAccount: env.AUTH_APPLE_ALLOW_ACCOUNT_LINKING === 'true',
    });
  }
  if (env.AUTH_GITHUB_CLIENT_ID && env.AUTH_GITHUB_CLIENT_SECRET) {
    providers.push({ id: 'github', name: 'GitHub', canLinkAccount: true });
  }
  return providers;
}

export function getEnabledSsoProviders(
  env: AuthProviderEnvironment = process.env,
): PublicSsoProvider[] {
  if (!hasEnterpriseOidcConfig(env)) return [];
  return [
    {
      id: 'enterprise-oidc',
      name: env.AUTH_OIDC_NAME?.trim() || 'Enterprise SSO',
      type: 'oidc',
      canLinkAccount: env.AUTH_OIDC_ALLOW_ACCOUNT_LINKING === 'true',
    },
  ];
}

export function createOAuthProviders(env: AuthProviderEnvironment): Provider[] {
  const providers: Provider[] = [];

  if (env.AUTH_GOOGLE_CLIENT_ID && env.AUTH_GOOGLE_CLIENT_SECRET) {
    providers.push(
      Google({
        clientId: env.AUTH_GOOGLE_CLIENT_ID,
        clientSecret: env.AUTH_GOOGLE_CLIENT_SECRET,
        authorization: {
          params: {
            prompt: 'select_account',
          },
        },
        checks: ['pkce', 'state', 'nonce'],
        account: identityOnlyAccount,
        profile(profile) {
          return googleUser(profile);
        },
      }),
    );
  }

  if (env.AUTH_APPLE_CLIENT_ID && env.AUTH_APPLE_CLIENT_SECRET) {
    providers.push(
      Apple({
        clientId: env.AUTH_APPLE_CLIENT_ID,
        clientSecret: env.AUTH_APPLE_CLIENT_SECRET,
        allowDangerousEmailAccountLinking: env.AUTH_APPLE_ALLOW_ACCOUNT_LINKING === 'true',
      }),
    );
  }

  if (env.AUTH_GITHUB_CLIENT_ID && env.AUTH_GITHUB_CLIENT_SECRET) {
    providers.push(
      GitHub({
        clientId: env.AUTH_GITHUB_CLIENT_ID,
        clientSecret: env.AUTH_GITHUB_CLIENT_SECRET,
        authorization: {
          params: {
            scope: 'user:email',
          },
        },
        checks: ['pkce', 'state'],
        account: identityOnlyAccount,
        userinfo: {
          url: 'https://api.github.com/user',
          async request({ tokens }: { tokens: TokenSet }) {
            return githubProfile(tokens.access_token);
          },
        },
        profile(profile) {
          return githubUser(profile);
        },
      }),
    );
  }

  const oidcProvider = createEnterpriseOidcProvider(env);
  if (oidcProvider) providers.push(oidcProvider);

  return providers;
}

function createEnterpriseOidcProvider(env: AuthProviderEnvironment): Provider | null {
  if (!hasEnterpriseOidcConfig(env)) return null;

  const emailTrustPolicy = parseEnterpriseOidcEmailTrustPolicy(env.AUTH_OIDC_EMAIL_TRUST_POLICY);

  const provider: OIDCConfig<EnterpriseOidcProfile> = {
    id: 'enterprise-oidc',
    name: env.AUTH_OIDC_NAME?.trim() || 'Enterprise SSO',
    type: 'oidc',
    clientId: env.AUTH_OIDC_CLIENT_ID,
    clientSecret: env.AUTH_OIDC_CLIENT_SECRET,
    issuer: env.AUTH_OIDC_ISSUER,
    wellKnown: env.AUTH_OIDC_WELL_KNOWN,
    authorization: {
      params: {
        scope: env.AUTH_OIDC_SCOPE?.trim() || 'openid email profile',
      },
    },
    checks: ['pkce', 'state', 'nonce'],
    allowDangerousEmailAccountLinking: env.AUTH_OIDC_ALLOW_ACCOUNT_LINKING === 'true',
    profile(profile) {
      const subject = stringClaim(profile.sub);
      if (!subject) throw new Error('Enterprise OIDC profile did not include a subject claim');

      const email = stringClaim(profile.email);
      if (!email) throw new Error('Enterprise OIDC profile did not include an email claim');

      if (!isEnterpriseOidcEmailTrusted(profile, emailTrustPolicy)) {
        throw new Error(
          'Enterprise OIDC email is not verified. Set AUTH_OIDC_EMAIL_TRUST_POLICY=trusted_provider only for IdPs that guarantee email ownership.',
        );
      }

      return {
        id: subject,
        email,
        name: typeof profile.name === 'string' ? profile.name : null,
        image: typeof profile.picture === 'string' ? profile.picture : null,
        emailVerified: new Date(),
      } satisfies EnterpriseOidcUser;
    },
  };

  const tokenEndpointAuthMethod = env.AUTH_OIDC_TOKEN_ENDPOINT_AUTH_METHOD?.trim();
  if (tokenEndpointAuthMethod) {
    provider.client = { token_endpoint_auth_method: tokenEndpointAuthMethod };
  }

  return provider;
}

function hasEnterpriseOidcConfig(env: AuthProviderEnvironment): env is AuthProviderEnvironment & {
  AUTH_OIDC_CLIENT_ID: string;
  AUTH_OIDC_CLIENT_SECRET: string;
} {
  return Boolean(
    env.AUTH_OIDC_CLIENT_ID &&
    env.AUTH_OIDC_CLIENT_SECRET &&
    (env.AUTH_OIDC_ISSUER || env.AUTH_OIDC_WELL_KNOWN),
  );
}

function parseEnterpriseOidcEmailTrustPolicy(
  value: string | undefined,
): EnterpriseOidcEmailTrustPolicy {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return 'verified_claim';
  if (normalized === 'verified_claim' || normalized === 'trusted_provider') return normalized;
  throw new Error(
    `Unsupported AUTH_OIDC_EMAIL_TRUST_POLICY "${value}". Expected "verified_claim" or "trusted_provider".`,
  );
}

function isEnterpriseOidcEmailTrusted(
  profile: EnterpriseOidcProfile,
  policy: EnterpriseOidcEmailTrustPolicy,
): boolean {
  if (policy === 'trusted_provider') return true;
  return profile.email_verified === true;
}

function stringClaim(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function identityOnlyAccount(): Record<string, never> {
  return {};
}

function googleUser(profile: GoogleProfile): VerifiedOAuthUser {
  const subject = stringClaim(profile.sub);
  if (!subject) throw new Error('Google profile did not include a subject claim');

  const email = stringClaim(profile.email);
  if (!email) throw new Error('Google profile did not include an email claim');
  if (profile.email_verified !== true) {
    throw new Error('Google profile email is not verified');
  }

  return {
    id: subject,
    email,
    name: stringClaim(profile.name),
    image: stringClaim(profile.picture),
    emailVerified: new Date(),
  };
}

async function githubProfile(
  accessToken: unknown,
): Promise<AuthJsGitHubProfile & { email_verified: true }> {
  const token = stringClaim(accessToken);
  if (!token) throw new Error('GitHub did not return an access token');

  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'user-agent': 'provon',
    'x-github-api-version': '2022-11-28',
  };
  const [profile, emails] = await Promise.all([
    fetchGithubJson<AuthJsGitHubProfile>('https://api.github.com/user', headers),
    fetchGithubJson<GitHubEmail[]>('https://api.github.com/user/emails', headers),
  ]);
  const verifiedEmail =
    emails.find((email) => email.primary && email.verified) ??
    emails.find((email) => email.verified);
  if (!verifiedEmail) throw new Error('GitHub account does not have a verified email address');

  return {
    ...profile,
    email: verifiedEmail.email,
    email_verified: true,
  };
}

async function fetchGithubJson<T>(url: string, headers: Record<string, string>): Promise<T> {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub identity request failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

function githubUser(
  profile: AuthJsGitHubProfile & { email_verified?: unknown },
): VerifiedOAuthUser {
  if (!Number.isSafeInteger(profile.id) || profile.id <= 0) {
    throw new Error('GitHub profile did not include a stable user id');
  }

  const email = stringClaim(profile.email);
  if (!email || profile.email_verified !== true) {
    throw new Error('GitHub profile email is not verified');
  }

  return {
    id: String(profile.id),
    email,
    name: stringClaim(profile.name) ?? stringClaim(profile.login),
    image: stringClaim(profile.avatar_url),
    emailVerified: new Date(),
  };
}
