import type {
  CreatedOrganizationInvitation,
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
