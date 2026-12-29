import type { ApiClient } from '$lib/api/client';
import { getProjectApiKeysView } from '$lib/api/project-api-keys';
import type { MembershipRole, ProjectApiKeyView } from '@provon/api/workbench/api-types';

export interface ApiKeysPanelData {
  projectId: string;
  projectName: string;
  role: MembershipRole;
  apiKeys: ProjectApiKeyView[];
}

export async function loadApiKeysPanelData(
  client: ApiClient,
  project: { id: string; name: string },
): Promise<ApiKeysPanelData> {
  const view = await getProjectApiKeysView(client);
  return {
    projectId: project.id,
    projectName: view.project.name || project.name,
    role: view.project.role,
    apiKeys: view.apiKeys,
  };
}
