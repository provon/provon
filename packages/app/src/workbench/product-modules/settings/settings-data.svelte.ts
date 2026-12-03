import type { AuthProviderSummary } from '@provon/api/auth/types';
import type {
  AccountSettings,
  OrganizationSettings,
  ProjectSettings,
  WorkspaceOrganization,
  WorkspaceProject,
  WorkspaceSummary,
} from '@provon/api/workbench/api-types';
import { apiClient } from '$lib/api/browser-client';
import { listEnabledAuthProviders } from '$lib/api/auth';
import { getOrganization } from '$lib/api/organizations';
import { getProject } from '$lib/api/projects';
import { getAccount } from '$lib/api/workspace';

export type AccountSettingsData = {
  scope: 'account';
  account: AccountSettings;
  providers: AuthProviderSummary[];
};

export type OrganizationSettingsData = {
  scope: 'organization';
  organization: OrganizationSettings;
};

export type ProjectSettingsData = {
  scope: 'project';
  project: ProjectSettings;
};

export type SettingsData = AccountSettingsData | OrganizationSettingsData | ProjectSettingsData;

export async function loadAccountSettingsData(): Promise<AccountSettingsData> {
  const [account, authProviders] = await Promise.all([
    getAccount(apiClient),
    listEnabledAuthProviders(apiClient),
  ]);
  if (!account) throw new Error('Account settings are unavailable.');
  const providers: AuthProviderSummary[] = [
    ...authProviders.providers,
    ...authProviders.ssoProviders,
  ];
  for (const providerId of account.linkedProviders) {
    if (providers.some((provider) => provider.id === providerId)) continue;
    providers.push({
      id: providerId,
      name: providerName(providerId),
      canLinkAccount: false,
    });
  }
  return { scope: 'account', account, providers };
}

export async function loadOrganizationSettingsData(
  organizationId: string,
): Promise<OrganizationSettingsData> {
  const organization = await getOrganization(apiClient, organizationId);
  if (!organization) throw new Error('Organization settings are unavailable.');
  return { scope: 'organization', organization };
}

export async function loadProjectSettingsData(projectId: string): Promise<ProjectSettingsData> {
  const project = await getProject(apiClient.withProject(projectId));
  if (!project) throw new Error('Project settings are unavailable.');
  return { scope: 'project', project };
}

export function findWorkspaceOrganization(
  workspace: WorkspaceSummary | null,
  organizationId: string,
): WorkspaceOrganization | null {
  return (
    workspace?.organizations.find(
      (organization) => organization.id === organizationId || organization.slug === organizationId,
    ) ?? null
  );
}

export function findWorkspaceProject(
  workspace: WorkspaceSummary | null,
  projectId: string,
): WorkspaceProject | null {
  return (
    workspace?.projects.find((project) => project.id === projectId || project.slug === projectId) ??
    null
  );
}

function providerName(providerId: string): string {
  const names: Record<string, string> = {
    apple: 'Apple',
    github: 'GitHub',
    google: 'Google',
    'enterprise-oidc': 'Enterprise SSO',
  };
  return names[providerId] ?? providerId;
}
