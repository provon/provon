import { WORKSPACE_SESSION_PATH } from '@provon/auth/paths';
import type { Session, WorkspaceAuthRedirect } from '@provon/api/auth/types';
import type { AuthProviderSummary } from '@provon/api/workbench/api-types';
import { encodePath, ROOT_SCOPE, type ApiClient } from './client';
import { apiFetch } from './origin';

/**
 * Loads the workspace session through the browser API origin. Shared by route
 * loads so a single navigation performs one session request.
 */
export async function fetchWorkspaceSession(fetchImpl: typeof fetch): Promise<Session | null> {
  try {
    const response = await apiFetch(fetchImpl, WORKSPACE_SESSION_PATH, {
      headers: { accept: 'application/json' },
    });
    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok || !contentType.includes('application/json')) return null;
    return (await response.json()) as Session | null;
  } catch {
    return null;
  }
}

export function listEnabledAuthProviders(
  client: ApiClient,
): Promise<{ providers: AuthProviderSummary[]; ssoProviders: AuthProviderSummary[] }> {
  return client.get('/auth/providers', undefined, ROOT_SCOPE);
}

export function signInWithCredentials(
  client: ApiClient,
  input: { email: string; password: string; callbackUrl: string },
): Promise<WorkspaceAuthRedirect> {
  return client.post('/auth/sessions', input, undefined, ROOT_SCOPE);
}

export function startAuthProvider(
  client: ApiClient,
  providerId: string,
  input: { callbackUrl: string },
): Promise<WorkspaceAuthRedirect> {
  return client.post(
    `/auth/providers/${encodePath(providerId)}/authorizations`,
    input,
    undefined,
    ROOT_SCOPE,
  );
}

export async function signOutWorkspace(
  client: ApiClient,
  input: { callbackUrl: string },
): Promise<WorkspaceAuthRedirect> {
  const response = await client.rawRequest(
    'DELETE',
    '/auth/session',
    {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    ROOT_SCOPE,
  );
  return client.parseResponse<WorkspaceAuthRedirect>(response);
}

export function verifyEmail(
  client: ApiClient,
  token: string,
): Promise<{ userId: string; email: string }> {
  return client.post('/auth/email-verifications', { token }, undefined, ROOT_SCOPE);
}

export function sendEmailVerification(
  client: ApiClient,
  input: { email: string },
): Promise<{ delivery: string }> {
  return client.post('/auth/email-verification-requests', input, undefined, ROOT_SCOPE);
}

export function registerPasswordUser(
  client: ApiClient,
  input: { email: string; name?: string | null; password: unknown },
): Promise<{ delivery: string }> {
  return client.post('/auth/registrations', input, undefined, ROOT_SCOPE);
}

export function resetPassword(
  client: ApiClient,
  input: { token: string; password: unknown; confirmPassword: unknown },
): Promise<unknown> {
  return client.post('/auth/password-resets', input, undefined, ROOT_SCOPE);
}

export function sendPasswordReset(
  client: ApiClient,
  input: { email: string },
): Promise<{ delivery?: string } | null | undefined> {
  return client.post('/auth/password-reset-requests', input, undefined, ROOT_SCOPE);
}
