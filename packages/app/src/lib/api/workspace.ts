import type {
  AccountSettings,
  InitialWorkspaceDefaults,
  InitialWorkspaceResult,
  InitialWorkspaceSetupInput,
  ProvisionedWorkspaceProject,
  WorkspaceSummary,
} from '@provon/api/workbench/api-types';
import { ROOT_SCOPE, type ApiClient } from './client';

export function getWorkspaceSummary(client: ApiClient): Promise<WorkspaceSummary> {
  return client.get('/workspace', undefined, ROOT_SCOPE);
}

export function getInitialWorkspaceDefaults(client: ApiClient): Promise<InitialWorkspaceDefaults> {
  return client.get('/workspace-initialization', undefined, ROOT_SCOPE);
}

export function ensureInitialWorkspace(
  client: ApiClient,
  input: InitialWorkspaceSetupInput = {},
): Promise<InitialWorkspaceResult> {
  return client.put('/workspace-initialization', input, ROOT_SCOPE);
}

export function provisionWorkspace(
  client: ApiClient,
  input: InitialWorkspaceSetupInput = {},
): Promise<ProvisionedWorkspaceProject> {
  return client.post('/workspace/provision', input, undefined, ROOT_SCOPE);
}

export function getAccount(client: ApiClient): Promise<AccountSettings | null> {
  return client.get('/account', undefined, ROOT_SCOPE);
}

export function updateAccount(
  client: ApiClient,
  input: { name?: string | null; image?: string | null },
): Promise<AccountSettings> {
  return client.patch('/account', input, ROOT_SCOPE);
}

export function revokeAccountSessions(client: ApiClient): Promise<{ revoked: true }> {
  return client.post('/account/session-revocations', undefined, undefined, ROOT_SCOPE);
}
