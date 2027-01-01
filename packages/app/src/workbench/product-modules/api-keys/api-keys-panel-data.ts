import type { ApiClient } from '$lib/api/client';
import { getProjectApiKeysView } from '$lib/api/project-api-keys';
import type { MembershipRole, ProjectApiKeyView } from '@provon/api/workbench/api-types';

export interface ApiKeyProjectOption {
  id: string;
  name: string;
}

export interface ApiKeysPanelData {
  organizationId: string;
  organizationName: string;
  role: MembershipRole;
  apiKeys: ProjectApiKeyView[];
  /** Projects available to restrict a project-scoped key to. */
  projects: ApiKeyProjectOption[];
}

export async function loadApiKeysPanelData(
  client: ApiClient,
  organization: { id: string; name: string },
): Promise<ApiKeysPanelData> {
  const [view, projects] = await Promise.all([
    getProjectApiKeysView(client),
    client
      .get<
        { id: string; name: string }[]
      >('/projects', { organizationId: organization.id }, { scope: 'root' })
      .catch(() => []),
  ]);
  return {
    organizationId: organization.id,
    organizationName: view.organization.name || organization.name,
    role: view.organization.role,
    apiKeys: view.apiKeys,
    projects: projects.map((project) => ({ id: project.id, name: project.name })),
  };
}
