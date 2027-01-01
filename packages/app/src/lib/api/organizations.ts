import type { TaskRunnerCheck, TaskRunnerView } from '@provon/tasks/tasks';
import type {
  CreatedOrganizationInvitation,
  ConnectedAgentDevice,
  MembershipRole,
  OrganizationSettings,
  UpdatedOrganization,
  WorkspaceOrganization,
} from '@provon/api/workbench/api-types';
import { encodePath, ROOT_SCOPE, type ApiClient } from './client';

export function createOrganization(
  client: ApiClient,
  input: { name: string },
): Promise<WorkspaceOrganization> {
  return client.post('/organizations', input, undefined, ROOT_SCOPE);
}

export function getOrganization(
  client: ApiClient,
  organizationId: string,
): Promise<OrganizationSettings | null> {
  return client.get(`/organizations/${encodePath(organizationId)}`, undefined, ROOT_SCOPE);
}

export function listOrganizationAgentDevices(
  client: ApiClient,
  organizationId: string,
  signal: AbortSignal,
): Promise<{ devices: ConnectedAgentDevice[] }> {
  return client.get(`/organizations/${encodePath(organizationId)}/agent-devices`, undefined, {
    ...ROOT_SCOPE,
    signal,
  });
}

export function revokeOrganizationAgentDevice(
  client: ApiClient,
  organizationId: string,
  deviceId: string,
): Promise<void> {
  return client.delete(
    `/organizations/${encodePath(organizationId)}/agent-devices/${encodePath(deviceId)}`,
    ROOT_SCOPE,
  );
}

export interface OrganizationAgentProviders {
  disabledProviders: string[];
  runners: TaskRunnerView[];
}

export function listOrganizationAgentProviders(
  client: ApiClient,
  organizationId: string,
  signal: AbortSignal,
): Promise<OrganizationAgentProviders> {
  return client.get(`/organizations/${encodePath(organizationId)}/agent-providers`, undefined, {
    ...ROOT_SCOPE,
    signal,
  });
}

export function setOrganizationAgentProviderEnabled(
  client: ApiClient,
  organizationId: string,
  agent: string,
  enabled: boolean,
): Promise<void> {
  return client.patch(
    `/organizations/${encodePath(organizationId)}/agent-providers/${encodePath(agent)}`,
    { enabled },
    ROOT_SCOPE,
  );
}

export function setOrganizationTaskRunnerAccepting(
  client: ApiClient,
  organizationId: string,
  runnerId: string,
  acceptingTasks: boolean,
): Promise<void> {
  return client.patch(
    `/organizations/${encodePath(organizationId)}/runners/${encodePath(runnerId)}`,
    { accepting_tasks: acceptingTasks },
    ROOT_SCOPE,
  );
}

export function updateOrganizationTaskRunnerLaunchProfile(
  client: ApiClient,
  organizationId: string,
  runnerId: string,
  input: { command: string | null; arguments_text: string },
): Promise<void> {
  return client.put(
    `/organizations/${encodePath(organizationId)}/runners/${encodePath(runnerId)}/launch-profile`,
    input,
    ROOT_SCOPE,
  );
}

export function createOrganizationTaskRunnerCheck(
  client: ApiClient,
  organizationId: string,
  runnerId: string,
): Promise<{ check: TaskRunnerCheck }> {
  return client.post(
    `/organizations/${encodePath(organizationId)}/runners/${encodePath(runnerId)}/checks`,
    undefined,
    undefined,
    ROOT_SCOPE,
  );
}

export function updateOrganization(
  client: ApiClient,
  organizationId: string,
  input: { slug?: string | null; name?: string | null },
): Promise<UpdatedOrganization> {
  return client.patch(`/organizations/${encodePath(organizationId)}`, input, ROOT_SCOPE);
}

export function createOrganizationInvitation(
  client: ApiClient,
  organizationId: string,
  input: { email: string; role: MembershipRole },
): Promise<CreatedOrganizationInvitation> {
  return client.post(
    `/organizations/${encodePath(organizationId)}/invitations`,
    input,
    undefined,
    ROOT_SCOPE,
  );
}

export function updateOrganizationMemberRole(
  client: ApiClient,
  organizationId: string,
  memberId: string,
  input: { role: MembershipRole },
): Promise<unknown> {
  return client.patch(
    `/organizations/${encodePath(organizationId)}/members/${encodePath(memberId)}`,
    input,
    ROOT_SCOPE,
  );
}

export function removeOrganizationMember(
  client: ApiClient,
  organizationId: string,
  memberId: string,
): Promise<unknown> {
  return client.delete(
    `/organizations/${encodePath(organizationId)}/members/${encodePath(memberId)}`,
    ROOT_SCOPE,
  );
}

export function revokeOrganizationInvitation(
  client: ApiClient,
  organizationId: string,
  invitationId: string,
): Promise<unknown> {
  return client.delete(
    `/organizations/${encodePath(organizationId)}/invitations/${encodePath(invitationId)}`,
    ROOT_SCOPE,
  );
}

export function acceptOrganizationInvitation(
  client: ApiClient,
  token: string,
): Promise<{ organizationId: string; role: MembershipRole }> {
  return client.post(
    `/organization-invitations/${encodePath(token)}/accept`,
    undefined,
    undefined,
    ROOT_SCOPE,
  );
}
