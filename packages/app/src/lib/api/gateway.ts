import type { GuardrailPreviewResult, GuardrailPreviewTarget } from '@provon/guardrails/preview';
import type {
  CreateGatewayProviderKeyInput,
  GatewayProviderKeyManagementRecord,
  GatewayProviderKeyModelBindingRecord,
  UpdateGatewayProviderKeyInput,
  UpsertGatewayProviderKeyModelBindingInput,
} from '@provon/gateway/providers/keys';
import type { GatewayCapabilityMatrix } from '@provon/gateway/providers/capabilities';
import type {
  GatewayProviderEndpoint,
  GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import type {
  GatewayModelSelectionManifest,
  GatewayProviderCatalog,
} from '@provon/api/gateway/catalog/types';
import type {
  GuardrailDecision,
  GuardrailCheckRecord,
  GuardrailEndpoint,
} from '@provon/guardrails/types';
import type { GuardrailAction } from '@provon/guardrails/types';
import type { GuardrailProfile } from '@provon/guardrails/profile';
import type {
  GatewayIntegrationConfig,
  GatewaySettingsRecord,
} from '@provon/api/workbench/api-types';
import type { ApiClient } from './client';
import type { GatewaySystemTopology } from '@provon/gateway/settings/system-topology';

export function getGatewaySystemTopology(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<GatewaySystemTopology> {
  return client.get<GatewaySystemTopology>('/gateway/system-topology', undefined, { signal });
}

export function getGatewayCapabilityMatrix(
  client: ApiClient,
  params: { includeDisabled?: boolean } = {},
): Promise<GatewayCapabilityMatrix> {
  return client.get<GatewayCapabilityMatrix>('/gateway/capability-matrix', {
    includeDisabled: params.includeDisabled,
  });
}

export function getGatewayProviderCatalog(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<GatewayProviderCatalog> {
  return client.get<GatewayProviderCatalog>('/gateway/providers', undefined, { signal });
}

export function getGatewayModelSelectionManifest(
  client: ApiClient,
  params: {
    endpoint?: GatewayProviderEndpoint | null;
    features?: readonly GatewayProviderFeature[];
  } = {},
): Promise<GatewayModelSelectionManifest> {
  return client.get<GatewayModelSelectionManifest>('/gateway/model-selection', {
    endpoint: params.endpoint ?? undefined,
    features: params.features && params.features.length > 0 ? params.features.join(',') : undefined,
  });
}

export function listGatewayProviderKeys(
  client: ApiClient,
  params: { provider?: string; includeDisabled?: boolean } = {},
): Promise<{ keys: GatewayProviderKeyManagementRecord[] }> {
  return client.get<{ keys: GatewayProviderKeyManagementRecord[] }>('/gateway/provider-keys', {
    provider: params.provider,
    includeDisabled: params.includeDisabled,
  });
}

export function createGatewayProviderKey(
  client: ApiClient,
  input: Omit<CreateGatewayProviderKeyInput, 'organizationId' | 'projectId'>,
): Promise<{ key: GatewayProviderKeyManagementRecord }> {
  return client.post<{ key: GatewayProviderKeyManagementRecord }>(
    input.providerKind === 'custom' ? '/gateway/providers' : '/gateway/provider-keys',
    input,
  );
}

export function testGatewayProviderConnection(
  client: ApiClient,
  input: Omit<CreateGatewayProviderKeyInput, 'organizationId' | 'projectId'> & { model: string },
): Promise<{
  ok: boolean;
  status: number;
  endpoint: { origin: string; pathname: string } | null;
  durationMs: number;
  error: string | null;
  errorCategory: string | null;
}> {
  return client.post('/gateway/providers/test-connection', input);
}

export interface GatewayDecisionServerHealth {
  status?: string;
  model?: string;
  modalities?: readonly string[];
  maxLen?: number;
  tokenBudget?: number;
  maxBatch?: number;
  batchWaitMs?: number;
  queued?: number;
  serving?: unknown;
}

export interface GatewayProviderHealthResult {
  ok: boolean;
  status: number;
  url: string | null;
  durationMs: number;
  health: GatewayDecisionServerHealth | null;
  error: string | null;
  errorCategory: string | null;
}

export function probeGatewayProviderHealth(
  client: ApiClient,
  input: { provider: string; baseUrl: string },
): Promise<GatewayProviderHealthResult> {
  return client.post<GatewayProviderHealthResult>('/gateway/providers/health', input);
}

export function updateGatewayProviderKey(
  client: ApiClient,
  keyId: string,
  input: Omit<UpdateGatewayProviderKeyInput, 'organizationId' | 'projectId' | 'keyId'>,
): Promise<{ key: GatewayProviderKeyManagementRecord }> {
  return client.patch<{ key: GatewayProviderKeyManagementRecord }>(
    `/gateway/provider-keys/${encodeURIComponent(keyId)}`,
    input,
  );
}

export function deleteGatewayProviderKey(client: ApiClient, keyId: string): Promise<{ ok: true }> {
  return client.delete<{ ok: true }>(`/gateway/provider-keys/${encodeURIComponent(keyId)}`);
}

export interface DiscoveredGatewayModel {
  id: string;
  label?: string;
}

export interface DiscoverGatewayModelsResult {
  ok: boolean;
  status?: number | null;
  models: DiscoveredGatewayModel[];
  error: string | null;
  errorCategory: string | null;
}

export function discoverGatewayProviderModels(
  client: ApiClient,
  keyId: string,
): Promise<DiscoverGatewayModelsResult> {
  return client.post<DiscoverGatewayModelsResult>(
    `/gateway/provider-keys/${encodeURIComponent(keyId)}/discover-models`,
    {},
  );
}

export function enableDiscoveredGatewayModels(
  client: ApiClient,
  keyId: string,
  input: { models: string[]; family?: 'chat' | 'decision' },
): Promise<{ ok: true; enabled: string[]; materialized: boolean }> {
  return client.post(
    `/gateway/provider-keys/${encodeURIComponent(keyId)}/discover-models/enable`,
    input,
  );
}

export function upsertGatewayProviderKeyModelBinding(
  client: ApiClient,
  keyId: string,
  input: Omit<UpsertGatewayProviderKeyModelBindingInput, 'organizationId' | 'projectId' | 'keyId'>,
): Promise<{ binding: GatewayProviderKeyModelBindingRecord }> {
  return client.post<{ binding: GatewayProviderKeyModelBindingRecord }>(
    `/gateway/provider-keys/${encodeURIComponent(keyId)}/capabilities`,
    input,
  );
}

export function deleteGatewayProviderKeyModelBinding(
  client: ApiClient,
  keyId: string,
  bindingId: string,
): Promise<{ ok: true }> {
  return client.delete<{ ok: true }>(
    `/gateway/provider-keys/${encodeURIComponent(keyId)}/capabilities/${encodeURIComponent(bindingId)}`,
  );
}

export function updateGatewayProviderKeyEnabled(
  client: ApiClient,
  keyId: string,
  input: { enabled: boolean },
): Promise<{ key: GatewayProviderKeyManagementRecord }> {
  return client.patch<{ key: GatewayProviderKeyManagementRecord }>(
    `/gateway/provider-keys/${encodeURIComponent(keyId)}/enabled`,
    input,
  );
}

export function reorderGatewayProviderKeys(
  client: ApiClient,
  input: { orderedKeyIds: string[] },
): Promise<{ ok: true }> {
  return client.post<{ ok: true }>('/gateway/provider-keys/reorder', input);
}

export function getGatewaySettings(client: ApiClient): Promise<GatewaySettingsRecord | null> {
  return client.get('/gateway/settings');
}

export function updateGatewaySettings(
  client: ApiClient,
  input: {
    enabled: boolean;
    config: GatewayIntegrationConfig;
    secret?: string | null;
    removeProviders?: string[];
  },
): Promise<GatewaySettingsRecord> {
  return client.put('/gateway/settings', input);
}

export function deleteGatewaySettings(client: ApiClient): Promise<unknown> {
  return client.delete('/gateway/settings');
}

export function updateGatewayModelPolicies(
  client: ApiClient,
  input: { modelPolicies: unknown },
): Promise<GatewaySettingsRecord> {
  return client.post('/gateway/model-policies', input);
}

export function updateGatewayAutoRouter(
  client: ApiClient,
  input: { autoRouter: unknown },
): Promise<GatewaySettingsRecord> {
  return client.post('/gateway/auto-router', input);
}

export function getGatewayGuardrailProfile(client: ApiClient): Promise<GuardrailProfile> {
  return client.get('/gateway/guardrails');
}

export function updateGatewayGuardrails(
  client: ApiClient,
  input: GuardrailProfile,
): Promise<GatewaySettingsRecord> {
  return client.put('/gateway/guardrails', input);
}

export interface GatewayGuardrailDryRunResult {
  checks: GuardrailCheckRecord[];
  policyId?: string;
  pluginId: string;
  priority: number;
  verdict: 'pass' | 'not_evaluated' | GuardrailAction;
  decision: GuardrailDecision | null;
}

export function dryRunGatewayGuardrails(
  client: ApiClient,
  input: {
    direction: 'input' | 'output';
    sample: unknown;
    requestBody?: Record<string, unknown> | null;
    endpoint?: GuardrailEndpoint;
    target?: GuardrailPreviewTarget;
    toolName?: string;
    expected?: 'allow' | 'block';
    guardrails?: { mode: unknown; rules: unknown };
  },
): Promise<{
  direction: 'input' | 'output';
  results: GatewayGuardrailDryRunResult[];
  preview: GuardrailPreviewResult;
}> {
  return client.post('/gateway/guardrails/dry-run', input);
}

export function updateGatewayObservability(
  client: ApiClient,
  input: NonNullable<GatewayIntegrationConfig['observability']>,
): Promise<GatewaySettingsRecord> {
  return client.post('/gateway/observability', input);
}

export function pauseGateway(client: ApiClient): Promise<GatewaySettingsRecord> {
  return client.post('/gateway/pause');
}

export function resumeGateway(client: ApiClient): Promise<GatewaySettingsRecord> {
  return client.post('/gateway/resume');
}
