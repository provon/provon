/**
 * Locks the request URL, method, and body for the endpoints that moved out of
 * the former `workspace-api.ts` during the API split, so the domain modules
 * keep hitting the exact same wire contract.
 */
import { describe, expect, it } from 'vitest';
import { GUARDRAIL_PROFILE_SCHEMA } from '@provon/guardrails/profile';
import { ApiClient } from './client';
import { listEnabledAuthProviders, resetPassword, verifyEmail } from './auth';
import {
  getAccount,
  getWorkspaceSummary,
  provisionWorkspace,
  revokeAccountSessions,
  updateAccount,
} from './workspace';
import {
  acceptOrganizationInvitation,
  createOrganizationInvitation,
  getOrganization,
  removeOrganizationMember,
  updateOrganizationMemberRole,
} from './organizations';
import {
  createProject,
  deleteProject,
  getProject,
  getProjectSetupStatus,
  removeProjectMemberRole,
  setProjectMemberRole,
  updateProject,
} from './projects';
import {
  createProjectApiKey,
  deleteProjectApiKeyUsagePolicy,
  getProjectApiKeysView,
  revokeProjectApiKey,
  updateProjectApiKeyUsagePolicy,
} from './project-api-keys';
import { deleteProjectConnector, listProjectConnectors } from './project-connectors';
import {
  getGatewaySettings,
  pauseGateway,
  updateGatewayAutoRouter,
  updateGatewayGuardrails,
} from './gateway';

interface Recorded {
  url: string;
  method: string | undefined;
  body: unknown;
}

function recorder(): { calls: Recorded[]; fetch: typeof fetch } {
  const calls: Recorded[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  return { calls, fetch: fetchImpl };
}

const PROJECT = 'p 1';
const ORG = 'o/1';

describe('workspace endpoint contract', () => {
  it('keeps root-scoped endpoints on the API root', async () => {
    const { calls, fetch: f } = recorder();
    const root = new ApiClient({ fetch: f, scope: 'root' });

    await listEnabledAuthProviders(root);
    await getWorkspaceSummary(root);
    await getAccount(root);
    await revokeAccountSessions(root);
    await getOrganization(root, ORG);

    expect(calls.map((call) => call.url)).toEqual([
      '/v1/auth/providers',
      '/v1/workspace',
      '/v1/account',
      '/v1/account/session-revocations',
      '/v1/organizations/o%2F1',
    ]);
  });

  it('keeps project-scoped endpoints under the project prefix', async () => {
    const { calls, fetch: f } = recorder();
    const project = new ApiClient({ fetch: f }).withProject(PROJECT);

    await getProject(project);
    await getProjectSetupStatus(project);
    await getProjectApiKeysView(project);
    await revokeProjectApiKey(project, 'k/1');
    await deleteProjectApiKeyUsagePolicy(project, 'k/1', 'pol 1');
    await listProjectConnectors(project);
    await deleteProjectConnector(project, 'github');
    await getGatewaySettings(project);
    await pauseGateway(project);
    await removeProjectMemberRole(project, 'u 1');

    expect(calls.map((call) => call.url)).toEqual([
      '/v1/projects/p%201',
      '/v1/projects/p%201/setup-status',
      '/v1/projects/p%201/api-keys',
      '/v1/projects/p%201/api-keys/k%2F1',
      '/v1/projects/p%201/api-keys/k%2F1/usage-policies/pol%201',
      '/v1/projects/p%201/integrations',
      '/v1/projects/p%201/integrations/github',
      '/v1/projects/p%201/gateway/settings',
      '/v1/projects/p%201/gateway/pause',
      '/v1/projects/p%201/members/u%201',
    ]);
  });

  it('preserves the HTTP verb and JSON body of each mutation', async () => {
    const { calls, fetch: f } = recorder();
    const root = new ApiClient({ fetch: f, scope: 'root' });
    const project = new ApiClient({ fetch: f }).withProject(PROJECT);

    await verifyEmail(root, 't1');
    await resetPassword(root, { token: 't1', password: 'p', confirmPassword: 'p' });
    await provisionWorkspace(root, {});
    await updateAccount(root, { name: 'Ada' });
    await createProject(root, { organizationId: ORG, name: 'API' });
    await createOrganizationInvitation(root, ORG, { email: 'a@b.c', role: 'ADMIN' });
    await updateOrganizationMemberRole(root, ORG, 'm 1', { role: 'ADMIN' });
    await removeOrganizationMember(root, ORG, 'm 1');
    await acceptOrganizationInvitation(root, 'tok/1');
    await updateProject(project, { name: 'Renamed' });
    await deleteProject(project);
    await setProjectMemberRole(project, 'u 1', { role: 'ADMIN' });
    await createProjectApiKey(project, { name: 'ci' });
    await updateProjectApiKeyUsagePolicy(project, 'k1', 'pol1', { enabled: false });
    await updateGatewayAutoRouter(project, { autoRouter: { enabled: true } });
    await updateGatewayGuardrails(project, {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: 'enforce',
      rules: [],
    });

    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['POST', '/v1/auth/email-verifications', '{"token":"t1"}'],
      ['POST', '/v1/auth/password-resets', '{"token":"t1","password":"p","confirmPassword":"p"}'],
      ['POST', '/v1/workspace/provision', '{}'],
      ['PATCH', '/v1/account', '{"name":"Ada"}'],
      ['POST', '/v1/projects', '{"organizationId":"o/1","name":"API"}'],
      ['POST', '/v1/organizations/o%2F1/invitations', '{"email":"a@b.c","role":"ADMIN"}'],
      ['PATCH', '/v1/organizations/o%2F1/members/m%201', '{"role":"ADMIN"}'],
      ['DELETE', '/v1/organizations/o%2F1/members/m%201', undefined],
      ['POST', '/v1/organization-invitations/tok%2F1/accept', undefined],
      ['PATCH', '/v1/projects/p%201', '{"name":"Renamed"}'],
      ['DELETE', '/v1/projects/p%201', undefined],
      ['PUT', '/v1/projects/p%201/members/u%201', '{"role":"ADMIN"}'],
      ['POST', '/v1/projects/p%201/api-keys', '{"name":"ci"}'],
      ['PATCH', '/v1/projects/p%201/api-keys/k1/usage-policies/pol1', '{"enabled":false}'],
      ['POST', '/v1/projects/p%201/gateway/auto-router', '{"autoRouter":{"enabled":true}}'],
      [
        'PUT',
        '/v1/projects/p%201/gateway/guardrails',
        '{"schema":"provon.guardrails/v1","mode":"enforce","rules":[]}',
      ],
    ]);
  });

  it('resolves the ambient fetch per request instead of at construction', async () => {
    const client = new ApiClient({ scope: 'root' });
    const first = recorder();
    const second = recorder();

    const original = globalThis.fetch;
    try {
      globalThis.fetch = first.fetch;
      await getWorkspaceSummary(client);
      globalThis.fetch = second.fetch;
      await getWorkspaceSummary(client);
    } finally {
      globalThis.fetch = original;
    }

    expect(first.calls.map((call) => call.url)).toEqual(['/v1/workspace']);
    expect(second.calls.map((call) => call.url)).toEqual(['/v1/workspace']);
  });
});
