import type {
  CreatedProjectApiKey,
  ProjectApiKey,
  ProjectApiKeysView,
  ApiKeyCapability,
  ApiKeyScope,
} from '@provon/api/workbench/api-types';
import type {
  GatewayUsageMetric,
  GatewayUsageMode,
  GatewayUsagePolicy,
  GatewayUsageWindowPolicy,
} from '@provon/gateway/usage/limits';
import { encodePath, type ApiClient } from './client';

const API_KEYS_BASE = '/api-keys';

export function getProjectApiKeysView(client: ApiClient): Promise<ProjectApiKeysView> {
  return client.get(API_KEYS_BASE);
}

export function createProjectApiKey(
  client: ApiClient,
  input: {
    name?: string | null;
    capabilities?: readonly ApiKeyCapability[];
    scope?: ApiKeyScope;
    projectId?: string | null;
  },
): Promise<CreatedProjectApiKey> {
  return client.post(API_KEYS_BASE, input);
}

export function renameProjectApiKey(
  client: ApiClient,
  keyId: string,
  input: { name?: string | null },
): Promise<ProjectApiKey> {
  return client.patch(`${API_KEYS_BASE}/${encodePath(keyId)}`, input);
}

export function revokeProjectApiKey(client: ApiClient, keyId: string): Promise<unknown> {
  return client.delete(`${API_KEYS_BASE}/${encodePath(keyId)}`);
}

export interface ProjectApiKeyUsagePolicyInput {
  enabled?: boolean;
  model?: string | null;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  limitValue: number;
  windowPolicy: GatewayUsageWindowPolicy;
  customWindowSeconds?: number | null;
}

export type ProjectApiKeyUsagePolicyUpdateInput = Pick<
  ProjectApiKeyUsagePolicyInput,
  'enabled' | 'limitValue' | 'windowPolicy' | 'customWindowSeconds'
>;

export function createProjectApiKeyUsagePolicy(
  client: ApiClient,
  keyId: string,
  input: ProjectApiKeyUsagePolicyInput,
): Promise<GatewayUsagePolicy> {
  return client.post(`${API_KEYS_BASE}/${encodePath(keyId)}/usage-policies`, input);
}

export function updateProjectApiKeyUsagePolicy(
  client: ApiClient,
  keyId: string,
  policyId: string,
  input: Partial<ProjectApiKeyUsagePolicyUpdateInput>,
): Promise<GatewayUsagePolicy> {
  return client.patch(
    `${API_KEYS_BASE}/${encodePath(keyId)}/usage-policies/${encodePath(policyId)}`,
    input,
  );
}

export function deleteProjectApiKeyUsagePolicy(
  client: ApiClient,
  keyId: string,
  policyId: string,
): Promise<unknown> {
  return client.delete(
    `${API_KEYS_BASE}/${encodePath(keyId)}/usage-policies/${encodePath(policyId)}`,
  );
}
