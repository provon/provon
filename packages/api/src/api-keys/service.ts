import type {
  DeviceAgentConnections,
  ProjectApiKeyStore,
} from '@provon/auth/credentials/project-api-key-store';
import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import type { ApiKeyScope } from '@provon/auth/credentials/api-key';
import { ForbiddenError } from '@provon/auth/resolver';
import type { SessionUser } from '@provon/tenancy/session-user';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import type {
  CreateGatewayUsagePolicyInput,
  GatewayUsageLimitStore,
  GatewayUsagePolicy,
  GatewayUsagePolicyUsageSummary,
  UpdateGatewayUsagePolicyInput,
} from '@provon/gateway/usage/limits';
import {
  assertOrganizationPermission,
  assertProjectOrganizationId,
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

export interface CreateApiKeyForUserInput {
  name?: string | null;
  capabilities?: readonly ApiKeyCapability[];
  /** Defaults to `org`: the key acts on every project in the organization. */
  scope?: ApiKeyScope;
  /** Required when `scope` is `project`; must belong to the organization. */
  projectId?: string | null;
}

/**
 * API key management. Keys belong to the organization: `org` keys (the
 * default) reach every project in it, `project` keys are restricted to one
 * project for tighter security scope.
 */
export class ProjectApiKeyService {
  constructor(private readonly options: ProjectApiKeyServiceOptions) {}

  async createForUser(user: SessionUser, organizationId: string, input: CreateApiKeyForUserInput) {
    const organization = assertOrganizationPermission(user, organizationId, 'organization:update');
    const scope: ApiKeyScope = input.scope ?? 'org';
    let projectId: string | null = null;
    if (scope === 'project') {
      if (!input.projectId)
        throw new WorkspaceValidationError('Project-scoped API keys require a projectId');
      if (!organization.projects.some((project) => project.id === input.projectId)) {
        throw new ForbiddenError('Forbidden');
      }
      projectId = input.projectId;
    } else if (input.projectId) {
      throw new WorkspaceValidationError(
        'Organization-scoped API keys cannot be restricted to a project',
      );
    }
    return this.options.apiKeyStore.create({
      organizationId,
      scope,
      projectId,
      createdByUserId: user.id,
      name: input.name,
      capabilities: input.capabilities,
    });
  }

  /**
   * Issues the default organization key for a project that was just created in
   * this request. The organization gets one organization-scoped default key;
   * when an active one already exists no new key is minted (its secret cannot
   * be shown again). Authorization is the project-creation check that already
   * admitted the caller.
   */
  async createDefaultKeyForNewOrganization(input: {
    organizationId: string;
    createdByUserId: string;
  }) {
    const existing = await this.options.apiKeyStore.list({
      organizationId: input.organizationId,
    });
    if (existing.some((key) => key.scope === 'org')) return undefined;
    return this.options.apiKeyStore.create({
      organizationId: input.organizationId,
      scope: 'org',
      projectId: null,
      createdByUserId: input.createdByUserId,
      name: 'Default API key',
    });
  }

  async renameForUser(
    user: SessionUser,
    organizationId: string,
    input: { keyId: string; name?: string | null },
  ) {
    assertOrganizationPermission(user, organizationId, 'organization:update');
    return this.options.apiKeyStore.rename({
      organizationId,
      keyId: input.keyId,
      name: input.name,
    });
  }

  async revokeForUser(user: SessionUser, organizationId: string, keyId: string) {
    assertOrganizationPermission(user, organizationId, 'organization:update');
    return this.options.apiKeyStore.revoke({ organizationId, keyId });
  }

  async listForUser(user: SessionUser, organizationId: string) {
    assertOrganizationPermission(user, organizationId, 'organization:read');
    return this.options.apiKeyStore.list({ organizationId });
  }

  listDeviceAgentConnectionsForUser(user: SessionUser, organizationId: string) {
    assertOrganizationPermission(user, organizationId, 'organization:read');
    return this.options.apiKeyStore.listDeviceAgentConnections(organizationId);
  }

  revokeAgentDevice(
    organizationId: string,
    deviceId: string,
    runnerCredentialKeyIds: readonly string[],
  ) {
    return this.options.apiKeyStore.revokeAgentDevice({
      organizationId,
      deviceId,
      runnerCredentialKeyIds,
    });
  }

  replaceDeviceAgentConnections(
    organizationId: string,
    keyId: string,
    connections: DeviceAgentConnections,
  ) {
    return this.options.apiKeyStore.replaceDeviceAgentConnections(
      { organizationId, keyId },
      connections.agents.length > 0 ? connections : null,
    );
  }

  /** Project-qualified convenience: keys of the organization owning the project. */
  listForProjectUser(user: SessionUser, projectId: string) {
    const organizationId = assertProjectOrganizationId(user, projectId);
    return this.listForUser(user, organizationId);
  }

  async getViewForUser(user: SessionUser, organizationId: string): Promise<ProjectApiKeysView> {
    const organization = assertOrganizationPermission(user, organizationId, 'organization:read');
    const usageLimitStore = this.requireUsageLimitStore();
    const nowMs = Date.now();
    const [apiKeys, organizationPolicies] = await Promise.all([
      this.options.apiKeyStore.list({ organizationId }),
      usageLimitStore.listPolicies({ organizationId }),
    ]);
    const apiKeyIds = new Set(apiKeys.map((apiKey) => apiKey.id));
    const policies = organizationPolicies.filter(
      (policy) => policy.apiKeyId !== null && apiKeyIds.has(policy.apiKeyId),
    );
    const usageSummaries =
      policies.length > 0 ? await usageLimitStore.listPolicyUsage({ policies, nowMs }) : [];
    const usageByPolicyId = new Map(usageSummaries.map((usage) => [usage.policyId, usage]));
    const policiesByApiKeyId = groupPoliciesByApiKey(policies, usageByPolicyId, nowMs);

    return {
      organization: {
        id: organization.id,
        name: organization.name,
        role: organization.role,
      },
      apiKeys: apiKeys.map((apiKey) => ({
        ...apiKey,
        usagePolicies: policiesByApiKeyId.get(apiKey.id) ?? [],
      })),
    };
  }

  async createUsagePolicyForUser(
    user: SessionUser,
    organizationId: string,
    input: CreateProjectApiKeyUsagePolicyInput,
  ) {
    assertOrganizationPermission(user, organizationId, 'organization:update');
    return this.requireUsageLimitStore().createPolicy({
      organizationId,
      projectId: null,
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
    organizationId: string,
    input: UpdateProjectApiKeyUsagePolicyInput,
  ) {
    assertOrganizationPermission(user, organizationId, 'organization:update');
    return this.requireUsageLimitStore().updatePolicy({
      organizationId,
      projectId: null,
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
    organizationId: string,
    input: { keyId: string; policyId: string },
  ) {
    assertOrganizationPermission(user, organizationId, 'organization:update');
    return this.requireUsageLimitStore().deletePolicy({
      organizationId,
      projectId: null,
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
