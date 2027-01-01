import type {
  CreatedWorkspaceProject,
  MembershipRole,
  ProjectSettings,
  ProjectSetupStatus,
  UpdatedProject,
} from '@provon/api/workbench/api-types';
import { encodePath, ROOT_SCOPE, type ApiClient } from './client';

/**
 * Project creation is root-scoped: the project does not exist yet, so the
 * client cannot be bound to it. Every other endpoint here is project-scoped
 * and expects a client already bound via `client.withProject(projectId)`.
 */
export function createProject(
  client: ApiClient,
  input: {
    organizationId: string;
    name: string;
    description?: string;
    createDefaultApiKey?: boolean;
  },
): Promise<CreatedWorkspaceProject> {
  return client.post('/projects', input, undefined, ROOT_SCOPE);
}

export function getProject(client: ApiClient): Promise<ProjectSettings | null> {
  return client.get('');
}

export function getProjectSetupStatus(client: ApiClient): Promise<ProjectSetupStatus> {
  return client.get('/setup-status');
}

export function updateProject(
  client: ApiClient,
  input: { slug?: string | null; name?: string | null; description?: string | null },
): Promise<UpdatedProject> {
  return client.patch('', input);
}

export function deleteProject(client: ApiClient): Promise<unknown> {
  return client.delete('');
}

export function setProjectMemberRole(
  client: ApiClient,
  userId: string,
  input: { role: MembershipRole },
): Promise<unknown> {
  return client.put(`/members/${encodePath(userId)}`, input);
}

export function removeProjectMemberRole(client: ApiClient, userId: string): Promise<unknown> {
  return client.delete(`/members/${encodePath(userId)}`);
}
