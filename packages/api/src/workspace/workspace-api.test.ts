import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import { UserAlreadyExistsError } from '@provon/auth/users/user-store';
import { WeakPasswordError } from '@provon/auth/credentials/password';
import { InvalidOrExpiredTokenError } from '@provon/auth/email-tokens/errors';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { MembershipRole } from '@provon/auth/access/roles';
import { OperationPolicyDeniedError } from '../session/operation-policy.js';
import {
  createWorkspaceRoutes,
  type WorkspaceSessionRouteServices,
} from '../deployments/routes/workspace.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

describe('Workspace protocol routes', () => {
  it('resolves a Bearer token through the session user resolver instead of falling back to a cookie session', async () => {
    const user = {
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    };
    const services = sessionServices(user);
    services.sessionUserResolver.resolve = vi.fn(async (request: Request) => {
      if (request.headers.get('authorization')?.startsWith('Bearer ')) {
        return undefined;
      }
      return user;
    });
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/account', {
      headers: {
        authorization: 'Bearer invalid',
        cookie: 'session=valid',
      },
    });

    expect(response.status).toBe(401);
    expect(services.sessionUserResolver.resolve).toHaveBeenCalledOnce();
  });

  it('revokes all account sessions using a future validity anchor', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    });
    const revokeSessions = vi.fn(async () => undefined);
    services.accountSettings = { revokeSessions } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });
    const before = Date.now();

    const response = await app.request('/v1/account/session-revocations', {
      method: 'POST',
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ revoked: true });
    expect(revokeSessions).toHaveBeenCalledWith('user_1', expect.any(Number));
    expect(revokeSessions.mock.calls[0]![1]).toBeGreaterThanOrEqual(before);
  });

  it('previews initial workspace defaults without provisioning resources', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'ada@example.com',
      name: 'Ada',
      canCreateOrganizations: true,
      organizations: [],
    });
    const getInitialWorkspaceDefaults = vi.fn(() => ({
      organizationName: "Ada's workspace",
      organizationNamePlaceholder: "Ada's workspace",
      projectNamePlaceholder: "Ada's project",
    }));
    services.workspace = {
      getInitialWorkspaceDefaults,
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/workspace-initialization');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      organizationName: "Ada's workspace",
      organizationNamePlaceholder: "Ada's workspace",
      projectNamePlaceholder: "Ada's project",
    });
    expect(getInitialWorkspaceDefaults).toHaveBeenCalledWith({
      userId: 'user_1',
      email: 'ada@example.com',
      name: 'Ada',
    });
  });

  it('provisions the initial workspace with optional onboarding names', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'ada@example.com',
      name: 'Ada',
      canCreateOrganizations: true,
      organizations: [],
    });
    const ensureInitialWorkspace = vi.fn(async () => ({
      organizationId: 'org_1',
      projectId: 'project_1',
    }));
    services.workspace = {
      ensureInitialWorkspace,
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/workspace-initialization', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationName: 'Acme',
        projectName: 'Support agent',
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      organizationId: 'org_1',
      projectId: 'project_1',
    });
    expect(ensureInitialWorkspace).toHaveBeenCalledWith({
      userId: 'user_1',
      email: 'ada@example.com',
      name: 'Ada',
      organizationName: 'Acme',
      projectName: 'Support agent',
    });
  });

  it('provisions a workspace project and applies explicit renames', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'ada@example.com',
      name: 'Ada',
      canCreateOrganizations: true,
      organizations: [
        {
          id: 'org_1',
          name: 'Default workspace',
          slug: 'default-workspace',
          kind: 'standard',
          role: 'OWNER',
        } as never,
      ],
    });
    const ensureInitialWorkspace = vi.fn(async () => ({
      organizationId: 'org_1',
      projectId: 'project_1',
    }));
    const getWorkspaceSummary = vi.fn(async () => ({
      organizations: [
        {
          id: 'org_1',
          name: 'Default workspace',
          slug: 'default-workspace',
          kind: 'standard',
          role: 'OWNER',
        } as never,
      ],
      projects: [
        {
          id: 'project_1',
          organizationId: 'org_1',
          slug: 'default-project',
          name: 'Default project',
          description: 'Initial workspace project',
          activatedAt: null,
          role: 'OWNER',
        } as never,
      ],
    }));
    const updateOrganizationForUser = vi.fn(async () => ({
      id: 'org_1',
      slug: 'acme',
      name: 'Acme',
    }));
    const updateProjectForUser = vi.fn(async () => ({
      id: 'project_1',
      organizationId: 'org_1',
      slug: 'support-agent',
      name: 'Support agent',
      description: 'Initial workspace project',
    }));
    services.workspace = {
      ensureInitialWorkspace,
      getWorkspaceSummary,
    } as never;
    services.organizationManagement = {
      updateOrganizationForUser,
    } as never;
    services.projectSettings = {
      updateProjectForUser,
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/workspace/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationName: 'Acme',
        projectName: 'Support agent',
      }),
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      id: 'project_1',
      organizationId: 'org_1',
      slug: 'support-agent',
      name: 'Support agent',
      description: 'Initial workspace project',
      activatedAt: null,
      role: 'OWNER',
    });
    expect(updateOrganizationForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'org_1',
      { name: 'Acme' },
    );
    expect(updateProjectForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      { name: 'Support agent' },
    );
  });

  it('surfaces the default API key created alongside a brand-new project', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'ada@example.com',
      name: 'Ada',
      canCreateOrganizations: true,
      organizations: [],
    });
    const createdApiKey = {
      id: 'apikey_1',
      organizationId: 'org_1',
      projectId: 'project_1',
      capabilities: [],
      maskedSecretKey: 'sk-***abcd',
      name: 'Default API key',
      createdByUserId: 'user_1',
      createdAt: 0,
      lastUsedAt: null,
      secretKey: 'sk-live-abcd',
    };
    const ensureInitialWorkspace = vi.fn(async () => ({
      organizationId: 'org_1',
      projectId: 'project_1',
      apiKey: createdApiKey,
    }));
    const getWorkspaceSummary = vi.fn(async () => ({
      organizations: [
        {
          id: 'org_1',
          name: "Ada's workspace",
          slug: 'adas-workspace',
          kind: 'standard',
          role: 'OWNER',
        } as never,
      ],
      projects: [
        {
          id: 'project_1',
          organizationId: 'org_1',
          slug: 'adas-project',
          name: "Ada's project",
          description: 'Initial workspace project',
          activatedAt: null,
          role: 'OWNER',
        } as never,
      ],
    }));
    services.workspace = {
      ensureInitialWorkspace,
      getWorkspaceSummary,
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/workspace/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      id: 'project_1',
      organizationId: 'org_1',
      slug: 'adas-project',
      name: "Ada's project",
      description: 'Initial workspace project',
      activatedAt: null,
      role: 'OWNER',
      apiKey: createdApiKey,
    });
  });

  it('allows a session organization owner to create a first organization under the community default policy', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    });
    const createOrganization = vi.fn(async (input: { actorUserId: string; name: string }) => ({
      id: 'org_new',
      name: input.name,
      kind: 'standard',
      role: 'OWNER' as const,
    }));
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: { createOrganization } as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/organizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Acme' }),
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ id: 'org_new', name: 'Acme' });
    expect(createOrganization).toHaveBeenCalledWith({ actorUserId: 'user_1', name: 'Acme' });
  });

  it('rejects a non-admin session member creating an organization (RBAC)', async () => {
    const services = sessionServices(projectOwnerUser('MEMBER'));
    const createOrganization = vi.fn();
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: { createOrganization } as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/organizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Extra' }),
    });

    expect(response.status).toBe(403);
    expect(createOrganization).not.toHaveBeenCalled();
  });

  it('routes a denied injected neutral policy to 403 LIMIT_EXCEEDED without commercial payload fields', async () => {
    const services = sessionServices(projectOwnerUser('OWNER'));
    const createOrganization = vi.fn();
    const createProject = vi.fn();
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: { createOrganization, createProject } as never,
      sessionServices: services,
      operationPolicy: {
        async assertCreateOrganization() {
          throw new OperationPolicyDeniedError('organization policy limit reached', 1);
        },
        async assertCreateProject() {
          throw new OperationPolicyDeniedError('project policy limit reached', 1);
        },
      },
    });

    const orgResponse = await app.request('/v1/organizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Extra' }),
    });

    expect(orgResponse.status).toBe(403);
    await expect(orgResponse.json()).resolves.toMatchObject({
      error: { code: 'LIMIT_EXCEEDED', details: { limit: 1 } },
    });
    expect(createOrganization).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  it('recognizes a policy denial thrown by a different package instance', async () => {
    // A private host may bundle its own copy of the public package; the app must
    // still map the documented denial shape instead of returning a 500.
    class ForeignPolicyDenial extends Error {
      readonly status = 403;
      readonly code = 'LIMIT_EXCEEDED';
      constructor(
        message: string,
        readonly limit?: number,
      ) {
        super(message);
        this.name = 'OperationPolicyDeniedError';
      }
    }
    const services = sessionServices(projectOwnerUser('OWNER'));
    const createOrganization = vi.fn();
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: { createOrganization } as never,
      sessionServices: services,
      operationPolicy: {
        async assertCreateOrganization() {
          throw new ForeignPolicyDenial('organization policy limit reached', 1);
        },
        async assertCreateProject() {},
      },
    });

    const response = await app.request('/v1/organizations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Extra' }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'LIMIT_EXCEEDED', details: { limit: 1 } },
    });
    expect(createOrganization).not.toHaveBeenCalled();
  });

  it('returns a 409 conflict when a password account already exists', async () => {
    const services = sessionServices(undefined);
    services.auth = {
      registerPasswordUser: vi.fn(async () => {
        throw new UserAlreadyExistsError();
      }),
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/auth/registrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'existing@example.com',
        password: 'password123',
      }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'ACCOUNT_ALREADY_EXISTS',
        message: 'An account with this email already exists',
        details: {},
      },
    });
  });

  it('returns 400 for a malformed registration email without invoking the service', async () => {
    const services = sessionServices(undefined);
    const registerPasswordUser = vi.fn(async () => ({ delivery: 'logged' }));
    services.auth = { registerPasswordUser } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/auth/registrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: 'password123' }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_REQUEST' },
    });
    expect(registerPasswordUser).not.toHaveBeenCalled();
  });

  it('returns 400 WEAK_PASSWORD when the password fails the strength policy', async () => {
    const services = sessionServices(undefined);
    services.auth = {
      registerPasswordUser: vi.fn(async () => {
        throw new WeakPasswordError();
      }),
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/auth/registrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com', password: 'short' }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'WEAK_PASSWORD' },
    });
  });

  it('returns 400 INVALID_OR_EXPIRED_TOKEN for an unrecognized verification token', async () => {
    const services = sessionServices(undefined);
    services.auth = {
      verifyEmail: vi.fn(async () => {
        throw new InvalidOrExpiredTokenError();
      }),
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/auth/email-verifications', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'bogus-token' }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_OR_EXPIRED_TOKEN' },
    });
  });

  it('returns 400 for an empty verification token', async () => {
    const services = sessionServices(undefined);
    services.auth = {
      verifyEmail: vi.fn(async () => {
        throw new InvalidOrExpiredTokenError();
      }),
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/auth/email-verifications', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(400);
  });

  it('keeps email verification resend account existence private', async () => {
    const services = sessionServices(undefined);
    const sendEmailVerification = vi.fn(async () => ({ delivery: 'hidden' }));
    services.auth = { sendEmailVerification } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/auth/email-verification-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'missing@example.com' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ delivery: 'hidden' });
    expect(sendEmailVerification).toHaveBeenCalledWith({ email: 'missing@example.com' });
  });

  it('rejects rate-limited public auth mutations before invoking the service', async () => {
    const services = sessionServices(undefined);
    const registerPasswordUser = vi.fn();
    services.auth = { registerPasswordUser } as never;
    services.authRateLimiter = {
      allow: vi.fn(async () => false),
    };
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/auth/registrations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com', password: 'password123' }),
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'RATE_LIMITED' },
    });
    expect(registerPasswordUser).not.toHaveBeenCalled();
  });

  it('mounts API key usage policy mutations on the workspace HTTP API', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    });
    const createUsagePolicyForUser = vi.fn(async () => ({ id: 'policy_1' }));
    const updateUsagePolicyForUser = vi.fn(async () => ({ id: 'policy_1' }));
    const deleteUsagePolicyForUser = vi.fn(async () => ({}));
    services.projectApiKeys = {
      createUsagePolicyForUser,
      updateUsagePolicyForUser,
      deleteUsagePolicyForUser,
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const createResponse = await app.request(
      '/v1/projects/project_1/api-keys/key_1/usage-policies',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          model: '  openai/gpt-4o  ',
          metric: 'requests',
          mode: 'rate_limit',
          limitValue: 100,
          windowPolicy: 'custom',
          customWindowSeconds: 60,
        }),
      },
    );
    const updateResponse = await app.request(
      '/v1/projects/project_1/api-keys/key_1/usage-policies/policy_1',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: false,
          limitValue: 50,
          windowPolicy: 'day',
          customWindowSeconds: -1,
        }),
      },
    );
    const deleteResponse = await app.request(
      '/v1/projects/project_1/api-keys/key_1/usage-policies/policy_1',
      { method: 'DELETE' },
    );

    expect(createResponse.status).toBe(201);
    expect(updateResponse.status).toBe(200);
    expect(deleteResponse.status).toBe(200);
    expect(createUsagePolicyForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      {
        keyId: 'key_1',
        enabled: true,
        model: 'openai/gpt-4o',
        metric: 'requests',
        mode: 'rate_limit',
        limitValue: 100,
        windowPolicy: 'custom',
        customWindowSeconds: 60,
      },
    );
    expect(updateUsagePolicyForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      {
        keyId: 'key_1',
        policyId: 'policy_1',
        enabled: false,
        limitValue: 50,
        windowPolicy: 'day',
        customWindowSeconds: null,
      },
    );
    expect(deleteUsagePolicyForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      { keyId: 'key_1', policyId: 'policy_1' },
    );
  });

  it('preserves API key usage policy validation messages from the Workbench actions', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    });
    const createUsagePolicyForUser = vi.fn();
    services.projectApiKeys = { createUsagePolicyForUser } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });
    const baseInput = {
      enabled: true,
      metric: 'cost_usd',
      mode: 'budget',
      limitValue: 10,
      windowPolicy: 'month',
      customWindowSeconds: null,
    };
    const createPolicy = (input: Record<string, unknown>) =>
      app.request('/v1/projects/project_1/api-keys/key_1/usage-policies', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });

    const invalidLimit = await createPolicy({ ...baseInput, limitValue: 0 });
    const invalidCustomPeriod = await createPolicy({
      ...baseInput,
      windowPolicy: 'custom',
      customWindowSeconds: 1.5,
    });
    const missingModel = await createPolicy({
      ...baseInput,
      model: '   ',
    });

    expect(invalidLimit.status).toBe(400);
    await expect(invalidLimit.json()).resolves.toMatchObject({
      error: { message: 'Limit must be greater than zero' },
    });
    expect(invalidCustomPeriod.status).toBe(400);
    await expect(invalidCustomPeriod.json()).resolves.toMatchObject({
      error: { message: 'Custom period must be a positive number of seconds' },
    });
    expect(missingModel.status).toBe(400);
    await expect(missingModel.json()).resolves.toMatchObject({
      error: { message: 'Model is required for model-specific limits' },
    });
    expect(createUsagePolicyForUser).not.toHaveBeenCalled();
  });

  it('preserves filtered Gateway observability settings from the JSON API', async () => {
    const services = sessionServices(projectOwnerUser());
    const getForUser = vi.fn(async () => ({
      enabled: true,
      config: { providers: [{ provider: 'openai', enabled: false }] },
    }));
    const updateForUser = vi.fn(
      async (_user: unknown, _projectId: string, input: { enabled: boolean; config: unknown }) =>
        input,
    );
    services.gateway = { getForUser, updateForUser } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request('/v1/projects/project_1/gateway/observability', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        traceCapture: {
          mode: 'filtered',
          filters: [{ type: 'failed_response' }, { type: 'duration_ms', op: 'gte', value: 12_000 }],
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(updateForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      {
        enabled: true,
        config: expect.objectContaining({
          providers: [{ provider: 'openai', enabled: false }],
          observability: {
            traceCapture: {
              mode: 'filtered',
              filters: [
                { type: 'failed_response' },
                { type: 'duration_ms', op: 'gte', value: 12_000 },
              ],
              includeModelReviews: true,
            },
          },
        }),
      },
    );
  });

  it('mounts project integrations on the workspace HTTP API', async () => {
    const services = sessionServices({
      id: 'user_1',
      email: 'user@example.com',
      canCreateOrganizations: true,
      organizations: [],
    });
    const listProjectConnectorsForUser = vi.fn(async () => []);
    const updateProjectConnectorForUser = vi.fn(async () => ({ kind: 'github', enabled: true }));
    const deleteProjectConnectorForUser = vi.fn(async () => ({}));
    services.projectConnectors = {
      listProjectConnectorsForUser,
      updateProjectConnectorForUser,
      deleteProjectConnectorForUser,
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const listResponse = await app.request('/v1/projects/project_1/integrations');
    const updateResponse = await app.request('/v1/projects/project_1/integrations/github', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        config: { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      }),
    });
    const jiraUpdateResponse = await app.request('/v1/projects/project_1/integrations/jira', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: false,
        config: {
          siteUrl: 'https://acme.atlassian.net',
          defaultProjectKey: 'ENG',
          defaultIssueType: 'Bug',
        },
        secret: 'jira-token',
      }),
    });
    const deleteResponse = await app.request('/v1/projects/project_1/integrations/github', {
      method: 'DELETE',
    });

    expect(listResponse.status).toBe(200);
    expect(updateResponse.status).toBe(200);
    expect(jiraUpdateResponse.status).toBe(200);
    expect(deleteResponse.status).toBe(200);
    expect(listProjectConnectorsForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
    );
    expect(updateProjectConnectorForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      {
        kind: 'github',
        enabled: true,
        config: { accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' },
      },
    );
    expect(updateProjectConnectorForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      {
        kind: 'jira',
        enabled: false,
        config: {
          siteUrl: 'https://acme.atlassian.net',
          defaultProjectKey: 'ENG',
          defaultIssueType: 'Bug',
        },
        secret: 'jira-token',
      },
    );
    expect(deleteProjectConnectorForUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user_1' }),
      'project_1',
      { kind: 'github' },
    );
  });

  it('redirects GitHub OAuth through the browser and returns to findings', async () => {
    const services = sessionServices(projectOwnerUser());
    let capturedState = '';
    const authorizeUrl = vi.fn((input: { state: string; redirectUri: string }) => {
      capturedState = input.state;
      return `https://github.test/oauth?state=${encodeURIComponent(input.state)}`;
    });
    const completeOAuth = vi.fn(async () => undefined);
    services.connectorAuthorization = {
      supports: vi.fn((kind: string) => kind === 'github'),
      authorizeUrl,
      completeOAuth,
      isConfigured: vi.fn(() => true),
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const authorizeResponse = await app.request(
      'https://provon.test/v1/projects/project_1/integrations/github/authorize',
    );
    const callbackResponse = await app.request(
      `https://provon.test/v1/integrations/github/callback?code=oauth_code&state=${encodeURIComponent(capturedState)}`,
    );

    expect(authorizeResponse.status).toBe(302);
    expect(authorizeResponse.headers.get('location')).toBe(
      `https://github.test/oauth?state=${encodeURIComponent(capturedState)}`,
    );
    expect(authorizeUrl).toHaveBeenCalledWith({
      kind: 'github',
      state: capturedState,
      redirectUri: 'https://provon.test/v1/integrations/github/callback',
    });
    expect(completeOAuth).toHaveBeenCalledWith({
      projectId: 'project_1',
      kind: 'github',
      code: 'oauth_code',
      redirectUri: 'https://provon.test/v1/integrations/github/callback',
    });
    expect(callbackResponse.status).toBe(302);
    expect(callbackResponse.headers.get('location')).toBe(
      '/projects/project_1/findings?tracker=github&auth=connected',
    );
  });

  it('rejects forged connector OAuth state', async () => {
    const services = sessionServices(projectOwnerUser());
    const completeOAuth = vi.fn(async () => undefined);
    services.connectorAuthorization = {
      supports: vi.fn((kind: string) => kind === 'github'),
      authorizeUrl: vi.fn(() => null),
      completeOAuth,
      isConfigured: vi.fn(() => true),
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request(
      'https://provon.test/v1/integrations/github/callback?code=attacker_code&state=nonce.project_1',
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/projects');
    expect(completeOAuth).not.toHaveBeenCalled();
  });

  it('does not infer a project when an OAuth callback loses its state', async () => {
    const services = sessionServices(projectOwnerUser());
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request(
      'https://provon.test/v1/integrations/github/callback?code=oauth_code',
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/projects');
    expect(services.connectorAuthorization.completeOAuth).not.toHaveBeenCalled();
  });

  it('returns unavailable for connectors whose provider flow is not installed yet', async () => {
    const services = sessionServices(projectOwnerUser());
    services.connectorAuthorization = {
      supports: vi.fn((kind: string) => kind === 'github'),
      authorizeUrl: vi.fn(() => null),
      completeOAuth: vi.fn(async () => undefined),
      isConfigured: vi.fn(() => false),
    } as never;
    const app = createWorkspaceRoutes({
      authResolver: new SingleTenantAuthResolver({
        organizationId: TEST_ORGANIZATION_ID,
        projectId: TEST_PROJECT_ID,
      }),
      store: {} as never,
      sessionServices: services,
    });

    const response = await app.request(
      'https://provon.test/v1/projects/project_1/integrations/gitlab/authorize',
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      '/projects/project_1/findings?tracker=gitlab&auth=unavailable',
    );
  });
});

function projectOwnerUser(role: MembershipRole = 'OWNER'): SessionUser {
  return {
    id: 'user_1',
    email: 'user@example.com',
    canCreateOrganizations: true,
    organizations: [
      {
        id: 'org_1',
        slug: 'acme',
        name: 'Acme',
        kind: 'standard',
        role,
        projects: [
          { id: 'project_1', slug: 'project-1', name: 'Project', role: 'OWNER', activatedAt: null },
        ],
      },
    ],
  };
}

function sessionServices(
  user: Awaited<ReturnType<WorkspaceSessionRouteServices['sessionUserResolver']['resolve']>>,
): WorkspaceSessionRouteServices {
  return {
    sessionUserResolver: { resolve: vi.fn(async () => user) },
    workspace: {} as never,
    accountSettings: {} as never,
    organizationManagement: {} as never,
    projectApiKeys: {} as never,
    projectConnectors: {} as never,
    projectSettings: {} as never,
    connectorAuthorization: {
      supports: vi.fn(() => false),
      authorizeUrl: vi.fn(() => null),
      completeOAuth: vi.fn(async () => undefined),
      isConfigured: vi.fn(() => false),
    } as never,
    github: {
      authorizeUrl: vi.fn(() => null),
      completeOAuth: vi.fn(async () => undefined),
      oauthEnv: vi.fn(() => null),
      isConnected: vi.fn(async () => false),
      listRepositories: vi.fn(async () => []),
    } as never,
    auth: {} as never,
    gateway: {} as never,
    connectorStateSecret: 'test-connector-state-secret',
    env: {},
  };
}
