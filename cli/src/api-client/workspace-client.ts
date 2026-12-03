import { BaseApiClient } from './base-client.js';

export class WorkspaceApiClient extends BaseApiClient {
  listProjects<T>(): Promise<T> {
    return this.requestJson<T>('GET', '/v1/projects');
  }

  listOrganizations<T>(): Promise<T> {
    return this.requestJson<T>('GET', '/v1/organizations');
  }

  createOrganization<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', '/v1/organizations', { json: body });
  }

  getOrganization<T>(organizationId: string): Promise<T> {
    return this.requestJson<T>('GET', `/v1/organizations/${encodeURIComponent(organizationId)}`);
  }

  updateOrganization<T>(organizationId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PATCH', `/v1/organizations/${encodeURIComponent(organizationId)}`, {
      json: body,
    });
  }

  createOrganizationInvitation<T>(
    organizationId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.requestJson<T>(
      'POST',
      `/v1/organizations/${encodeURIComponent(organizationId)}/invitations`,
      { json: body },
    );
  }

  revokeOrganizationInvitation<T>(organizationId: string, invitationId: string): Promise<T> {
    return this.requestJson<T>(
      'DELETE',
      `/v1/organizations/${encodeURIComponent(organizationId)}/invitations/${encodeURIComponent(invitationId)}`,
    );
  }

  updateOrganizationMemberRole<T>(
    organizationId: string,
    memberId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.requestJson<T>(
      'PATCH',
      `/v1/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(memberId)}`,
      { json: body },
    );
  }

  removeOrganizationMember<T>(organizationId: string, memberId: string): Promise<T> {
    return this.requestJson<T>(
      'DELETE',
      `/v1/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(memberId)}`,
    );
  }

  createProject<T>(body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('POST', '/v1/projects', { json: body });
  }

  getProject<T>(projectId: string): Promise<T> {
    return this.requestJson<T>('GET', `/v1/projects/${encodeURIComponent(projectId)}`);
  }

  updateProject<T>(projectId: string, body: Record<string, unknown>): Promise<T> {
    return this.requestJson<T>('PATCH', `/v1/projects/${encodeURIComponent(projectId)}`, {
      json: body,
    });
  }

  deleteProject<T>(projectId: string): Promise<T> {
    return this.requestJson<T>('DELETE', `/v1/projects/${encodeURIComponent(projectId)}`);
  }

  setProjectMemberRole<T>(
    projectId: string,
    userId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.requestJson<T>(
      'PUT',
      `/v1/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
      { json: body },
    );
  }

  removeProjectMemberRole<T>(projectId: string, userId: string): Promise<T> {
    return this.requestJson<T>(
      'DELETE',
      `/v1/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    );
  }
}
