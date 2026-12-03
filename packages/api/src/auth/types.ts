import type { Session as AuthSession } from '@auth/core/types';
import type { CookieWriter } from '../http/cookies.js';
import type { SessionUser } from '@provon/tenancy/session-user';

/**
 * A sign-in provider as presented to the Workbench.
 *
 * Credential/OAuth providers and SSO providers are described identically; the
 * two lists are kept separate in the API response, not in the type.
 */
export interface AuthProviderSummary {
  id: string;
  name: string;
  type?: string;
  canLinkAccount: boolean;
}

export interface WorkspaceAuthRedirect {
  redirectTo: string;
}

export interface AuthEvent {
  request: Request;
  url: URL;
  cookies: CookieWriter;
  locals: {
    auth?: () => Promise<Session | null>;
    getSession?: () => Promise<Session | null>;
  };
}

export interface AuthHandleInput {
  event: AuthEvent;
  resolve(event: AuthEvent): Response | Promise<Response>;
}

export type AuthHandle = (input: AuthHandleInput) => Response | Promise<Response>;

export type Session = AuthSession & {
  user?: SessionUser;
};
