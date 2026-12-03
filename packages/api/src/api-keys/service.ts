import type { ProjectApiKeyStore } from '@provon/auth/credentials/project-api-key-store';
import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import type { SessionUser } from '@provon/tenancy/session-user';
import type {
  CreateGatewayUsagePolicyInput,
  GatewayUsageLimitStore,
  GatewayUsagePolicy,
  GatewayUsagePolicyUsageSummary,
  UpdateGatewayUsagePolicyInput,
} from '@provon/gateway/usage/limits';
import {
  assertProjectOrganizationId,
  assertProjectPermission,
} from '../auth/session-authorization.js';
import type { ProjectApiKeysView, ProjectApiKeyUsagePolicyView } from '../workbench/api-types.js';

export type CreateProjectApiKeyUsagePolicyInput = Pick<
  CreateGatewayUsagePolicyInput,
  'enabled' | 'model' | 'metric' | 'mode' | 'limitValue' | 'windowPolicy' | 'customWindowSeconds'
> & {
  keyId: string;
};

export type UpdateProjectApiKeyUsagePolicyInput = Pick<
  UpdateGatewayUsagePolicyInput,
  'enabled' | 'limitValue' | 'windowPolicy' | 'customWindowSeconds'
> & {
  keyId: string;
  policyId: string;
};

export interface ProjectApiKeyServiceOptions {
  apiKeyStore: ProjectApiKeyStore;
  usageLimitStore?: GatewayUsageLimitStore;
}

export class ProjectApiKeyService {
  constructor(private readonly options: ProjectApiKeyServiceOptions) {}

  async createForUser(
    user: SessionUser,
    projectId: string,
    input: { name?: string | null; capabilities?: readonly ApiKeyCapability[] },
  ) {
    assertProjectPermission(user, projectId, 'project:apiKeys:write');
    return this.options.apiKeyStore.create({
      projectId,
      createdByUserId: user.id,
      name: input.name,
      capabilities: input.capabilities,
    });
  }

  async renameForUser(
    user: SessionUser,
    projectId: string,
    input: { keyId: string; name?: string | null },
  ) {
    assertProjectPermission(user, projectId, 'project:apiKeys:write');
    return this.options.apiKeyStore.rename({
      projectId,
      keyId: input.keyId,
      name: input.name,
    });
  }

  async revokeForUser(user: SessionUser, projectId: string, keyId: string) {
    assertProjectPermission(user, projectId, 'project:apiKeys:write');
    return this.options.apiKeyStore.revoke({ projectId, keyId });
  }

  async listForUser(user: SessionUser, projectId: string) {
    assertProjectPermission(user, projectId, 'project:read');
    return this.options.apiKeyStore.list({ projectId });
  }

  async getViewForUser(user: SessionUser, projectId: string): Promise<ProjectApiKeysView> {
    assertProjectPermission(user, projectId, 'project:read');
    const usageLimitStore = this.requireUsageLimitStore();
    const organizationId = assertProjectOrganizationId(user, projectId);
    const project = findProject(user, projectId);
    const nowMs = Date.now();
    const [apiKeys, projectPolicies] = await Promise.all([
      this.options.apiKeyStore.list({ projectId }),
      usageLimitStore.listPolicies({ organizationId, projectId }),
    ]);
    const apiKeyIds = new Set(apiKeys.map((apiKey) => apiKey.id));
    const policies = projectPolicies.filter(
      (policy) => policy.apiKeyId !== null && apiKeyIds.has(policy.apiKeyId),
    );
    const usageSummaries =
      policies.length > 0 ? await usageLimitStore.listPolicyUsage({ policies, nowMs }) : [];
    const usageByPolicyId = new Map(usageSummaries.map((usage) => [usage.policyId, usage]));
    const policiesByApiKeyId = groupPoliciesByApiKey(policies, usageByPolicyId, nowMs);

    return {
      project: {
        id: project.id,
        organizationId,
        name: project.name,
        role: project.role,
      },
      apiKeys: apiKeys.map((apiKey) => ({
        ...apiKey,
        usagePolicies: policiesByApiKeyId.get(apiKey.id) ?? [],
      })),
    };
  }

  async createUsagePolicyForUser(
    user: SessionUser,
    projectId: string,
    input: CreateProjectApiKeyUsagePolicyInput,
  ) {
    assertProjectPermission(user, projectId, 'project:apiKeys:write');
    const organizationId = assertProjectOrganizationId(user, projectId);
    return this.requireUsageLimitStore().createPolicy({
      organizationId,
      projectId,
      apiKeyId: input.keyId,
      model: input.model ?? null,
      metric: input.metric,
      mode: input.mode,
      enabled: input.enabled,
      limitValue: input.limitValue,
      windowPolicy: input.windowPolicy,
      customWindowSeconds: input.customWindowSeconds,
    });
  }

  async updateUsagePolicyForUser(
    user: SessionUser,
    projectId: string,
    input: UpdateProjectApiKeyUsagePolicyInput,
  ) {
    assertProjectPermission(user, projectId, 'project:apiKeys:write');
    const organizationId = assertProjectOrganizationId(user, projectId);
    return this.requireUsageLimitStore().updatePolicy({
      organizationId,
      projectId,
      apiKeyId: input.keyId,
      policyId: input.policyId,
      enabled: input.enabled,
      limitValue: input.limitValue,
      windowPolicy: input.windowPolicy,
      customWindowSeconds: input.customWindowSeconds,
    });
  }

  async deleteUsagePolicyForUser(
    user: SessionUser,
    projectId: string,
    input: { keyId: string; policyId: string },
  ) {
    assertProjectPermission(user, projectId, 'project:apiKeys:write');
    const organizationId = assertProjectOrganizationId(user, projectId);
    return this.requireUsageLimitStore().deletePolicy({
      organizationId,
      projectId,
      apiKeyId: input.keyId,
      policyId: input.policyId,
    });
  }

  private requireUsageLimitStore(): GatewayUsageLimitStore {
    const store = this.options.usageLimitStore;
    if (!store) throw new Error('Gateway usage control is not configured for this runtime');
    return store;
  }
}

function findProject(user: SessionUser, projectId: string) {
  for (const organization of user.organizations) {
    const project = organization.projects.find((candidate) => candidate.id === projectId);
    if (project) return project;
  }
  throw new Error('Project not found in workspace session');
}

function groupPoliciesByApiKey(
  policies: readonly GatewayUsagePolicy[],
  usageByPolicyId: ReadonlyMap<string, GatewayUsagePolicyUsageSummary>,
  nowMs: number,
): Map<string, ProjectApiKeyUsagePolicyView[]> {
  const grouped = new Map<string, ProjectApiKeyUsagePolicyView[]>();
  for (const policy of policies) {
    if (!policy.apiKeyId) continue;
    const entries = grouped.get(policy.apiKeyId) ?? [];
    entries.push({
      policy,
      usage: usageByPolicyId.get(policy.id) ?? emptyPolicyUsage(policy, nowMs),
    });
    grouped.set(policy.apiKeyId, entries);
  }
  return grouped;
}

function emptyPolicyUsage(
  policy: GatewayUsagePolicy,
  nowMs: number,
): GatewayUsagePolicyUsageSummary {
  return {
    policyId: policy.id,
    windowStart: 0,
    windowEnd: null,
    usedValue: 0,
    reservedValue: 0,
    requestCount: 0,
    availableValue: policy.limitValue,
    updatedAt: nowMs,
  };
}
