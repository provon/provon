export interface AuthProviderEnvironment {
  PROVON_AUTH_COOKIE_DOMAIN?: string;
  PROVON_AUTH_SESSION_COOKIE_NAME?: string;
  PROVON_AUTH_ORIGIN?: string;
  PROVON_WORKBENCH_ORIGINS?: string;
  AUTH_URL?: string;
  AUTH_GOOGLE_CLIENT_ID?: string;
  AUTH_GOOGLE_CLIENT_SECRET?: string;
  AUTH_APPLE_CLIENT_ID?: string;
  AUTH_APPLE_CLIENT_SECRET?: string;
  AUTH_APPLE_ALLOW_ACCOUNT_LINKING?: string;
  AUTH_GITHUB_CLIENT_ID?: string;
  AUTH_GITHUB_CLIENT_SECRET?: string;
  AUTH_OIDC_CLIENT_ID?: string;
  AUTH_OIDC_CLIENT_SECRET?: string;
  AUTH_OIDC_ISSUER?: string;
  AUTH_OIDC_WELL_KNOWN?: string;
  AUTH_OIDC_NAME?: string;
  AUTH_OIDC_SCOPE?: string;
  AUTH_OIDC_TOKEN_ENDPOINT_AUTH_METHOD?: string;
  AUTH_OIDC_EMAIL_TRUST_POLICY?: string;
  AUTH_OIDC_ALLOW_ACCOUNT_LINKING?: string;
}

export interface PublicAuthProvider {
  id: 'google' | 'apple' | 'github';
  name: string;
  canLinkAccount: boolean;
}

export interface PublicSsoProvider {
  id: 'enterprise-oidc';
  name: string;
  type: 'oidc';
  canLinkAccount: boolean;
}
