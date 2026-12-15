import { describe, expect, it } from 'vitest';
import { decryptConnectorSecret } from './secrets.js';
import type { ProjectConnectorRecord } from '@provon/connectors/types';
import type {
  ProjectConnectorUpsertInput,
  ProjectConnectorsStore,
} from '@provon/meta-store/connectors/types';
import { ProjectConnectorAuthorizationService } from './authorization-service.js';

const authSecret = 'test-auth-secret';
const projectId = 'project_1';

describe('ProjectConnectorAuthorizationService', () => {
  it('builds provider authorize URLs from configured OAuth apps', () => {
    const { service } = serviceWithFetch(async () => jsonResponse({}));

    expect(
      service.authorizeUrl({
        kind: 'gitlab',
        state: 'state_1',
        redirectUri: 'https://provon.test/gitlab/callback',
      }),
    ).toContain('https://gitlab.com/oauth/authorize?');
    expect(
      service.authorizeUrl({
        kind: 'jira',
        state: 'state_1',
        redirectUri: 'https://provon.test/jira/callback',
      }),
    ).toContain('https://auth.atlassian.com/authorize?');
    expect(
      service.authorizeUrl({
        kind: 'linear',
        state: 'state_1',
        redirectUri: 'https://provon.test/linear/callback',
      }),
    ).toContain('https://linear.app/oauth/authorize?');
  });

  it('exchanges GitLab OAuth and stores an expiring token bundle', async () => {
    const { service, upserts } = serviceWithFetch(async (url) => {
      if (String(url) === 'https://gitlab.com/oauth/token') {
        return jsonResponse({
          access_token: 'gitlab-token',
          refresh_token: 'gitlab-refresh',
          expires_in: 7200,
          token_type: 'Bearer',
        });
      }
      expect(String(url)).toBe('https://gitlab.com/api/v4/user');
      return jsonResponse({ username: 'acme', name: 'Acme Engineering' });
    });

    await service.completeOAuth({
      projectId,
      kind: 'gitlab',
      code: 'code_1',
      redirectUri: 'https://provon.test/gitlab/callback',
    });

    expect(upserts[0]).toMatchObject({
      projectId,
      kind: 'gitlab',
      enabled: true,
      config: {
        instanceUrl: 'https://gitlab.com',
        accountName: 'Acme Engineering',
        defaultNamespace: 'acme',
        defaultProject: '',
      },
    });
    await expect(decryptedSecret(upserts[0]!).then(JSON.parse)).resolves.toMatchObject({
      access_token: 'gitlab-token',
      refresh_token: 'gitlab-refresh',
    });
  });

  it('exchanges Jira OAuth and stores the token bundle with the selected cloud resource', async () => {
    const { service, upserts } = serviceWithFetch(async (url) => {
      if (String(url) === 'https://auth.atlassian.com/oauth/token') {
        return jsonResponse({
          access_token: 'jira-token',
          refresh_token: 'jira-refresh',
          expires_in: 3600,
          scope: 'read:jira-work write:jira-work',
          token_type: 'Bearer',
        });
      }
      expect(String(url)).toBe('https://api.atlassian.com/oauth/token/accessible-resources');
      return jsonResponse([{ id: 'cloud_1', url: 'https://acme.atlassian.net' }]);
    });

    await service.completeOAuth({
      projectId,
      kind: 'jira',
      code: 'code_1',
      redirectUri: 'https://provon.test/jira/callback',
    });

    expect(upserts[0]).toMatchObject({
      projectId,
      kind: 'jira',
      enabled: true,
      config: {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: '',
        defaultIssueType: 'Bug',
      },
    });
    await expect(decryptedSecret(upserts[0]!).then(JSON.parse)).resolves.toMatchObject({
      access_token: 'jira-token',
      refresh_token: 'jira-refresh',
      cloud_id: 'cloud_1',
    });
  });

  it('exchanges Linear OAuth and stores a token bundle with workspace metadata', async () => {
    const { service, upserts } = serviceWithFetch(async (url) => {
      if (String(url) === 'https://api.linear.app/oauth/token') {
        return jsonResponse({
          access_token: 'linear-token',
          token_type: 'Bearer',
          scope: 'read,write',
        });
      }
      expect(String(url)).toBe('https://api.linear.app/graphql');
      return jsonResponse({ data: { organization: { name: 'Acme Linear' } } });
    });

    await service.completeOAuth({
      projectId,
      kind: 'linear',
      code: 'code_1',
      redirectUri: 'https://provon.test/linear/callback',
    });

    expect(upserts[0]).toMatchObject({
      projectId,
      kind: 'linear',
      enabled: true,
      config: {
        workspaceName: 'Acme Linear',
        defaultTeamId: '',
        defaultProjectId: '',
      },
    });
    await expect(decryptedSecret(upserts[0]!).then(JSON.parse)).resolves.toMatchObject({
      access_token: 'linear-token',
      scope: 'read,write',
    });
  });
});

function serviceWithFetch(fetchImpl: typeof fetch): {
  service: ProjectConnectorAuthorizationService;
  upserts: ProjectConnectorUpsertInput[];
} {
  const upserts: ProjectConnectorUpsertInput[] = [];
  const store: ProjectConnectorsStore = {
    list: async () => [],
    upsert: async (input) => {
      upserts.push(input);
      return input as unknown as ProjectConnectorRecord;
    },
    setEnabled: async () => null,
    delete: async () => undefined,
    getCredential: async () => null,
    compareAndSwapSecret: async () => false,
  };
  return {
    upserts,
    service: new ProjectConnectorAuthorizationService({
      projectConnectorsStore: store,
      credentialSecretKey: authSecret,
      env: {
        GITHUB_INTEGRATION_CLIENT_ID: 'github-client',
        GITHUB_INTEGRATION_CLIENT_SECRET: 'github-secret',
        GITLAB_INTEGRATION_CLIENT_ID: 'gitlab-client',
        GITLAB_INTEGRATION_CLIENT_SECRET: 'gitlab-secret',
        JIRA_INTEGRATION_CLIENT_ID: 'jira-client',
        JIRA_INTEGRATION_CLIENT_SECRET: 'jira-secret',
        LINEAR_INTEGRATION_CLIENT_ID: 'linear-client',
        LINEAR_INTEGRATION_CLIENT_SECRET: 'linear-secret',
      },
      fetch: fetchImpl,
    }),
  };
}

async function decryptedSecret(input: ProjectConnectorUpsertInput): Promise<string> {
  if (!input.encryptedSecret) throw new Error('missing encrypted secret');
  return decryptConnectorSecret({
    authSecret,
    projectId: input.projectId,
    kind: input.kind,
    encryptedSecret: input.encryptedSecret,
  });
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
