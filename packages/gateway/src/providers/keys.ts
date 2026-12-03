import type { GatewayCircuitBreakerPolicy } from '../attempt/circuit-breaker.js';
import type { GatewayFallbackPolicy } from '../attempt/fallback-policy.js';
import type { GatewayRetryPolicy } from '../attempt/retry-policy.js';
import type {
  GatewayProviderAuthScheme,
  GatewayProviderEndpointConfig,
  GatewayProvider,
  GatewayProviderEndpoint,
  GatewayProviderFeature,
  GatewayUpstreamAuthType,
} from './types.js';

export type GatewayProviderKeyModelBindingSource = 'manual' | 'upstream_sync' | 'preset_manifest';
export type GatewayProviderKind = 'preset' | 'custom';

export interface GatewayProviderKeyRecord {
  id: string;
  organizationId: string;
  projectId: string;
  /** Project-scoped routing namespace used in `<provider>/<model>`. */
  provider: GatewayProvider | string;
  /** Static protocol driver. Custom providers never supply executable adapters. */
  driverId: GatewayProvider | string;
  providerKind: GatewayProviderKind;
  displayName: string;
  enabled: boolean;
  endpointConfig: GatewayProviderEndpointConfig | null;
  authScheme: GatewayProviderAuthScheme | null;
  /** @deprecated Use endpointConfig. */
  baseUrl: string | null;
  authType: GatewayUpstreamAuthType;
  priority: number;
  timeoutMs: number | null;
  fallbackPolicy: GatewayFallbackPolicy | null;
  retryPolicy: GatewayRetryPolicy | null;
  circuitBreakerPolicy: GatewayCircuitBreakerPolicy | null;
  headerOverrides: Record<string, string>;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface GatewayProviderCredentialRecord {
  id: string;
  organizationId: string;
  projectId: string;
  keyId: string;
  label: string | null;
  encryptedSecret: string;
  enabled: boolean;
  priority: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface GatewayProviderKeyModelBindingRecord {
  id: string;
  organizationId: string;
  projectId: string;
  keyId: string;
  gatewayModelId: string;
  normalizedGatewayModelId: string;
  upstreamModelId: string;
  normalizedUpstreamModelId: string;
  endpointTypes: GatewayProviderEndpoint[];
  features: GatewayProviderFeature[];
  metadata: Record<string, unknown>;
  source: GatewayProviderKeyModelBindingSource;
  enabled: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  pricingProfileId: string | null;
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface GatewayProviderKeyWithCredentials extends GatewayProviderKeyRecord {
  credentials: GatewayProviderCredentialRecord[];
  modelBindings: GatewayProviderKeyModelBindingRecord[];
}

export interface GatewayProviderCredentialManagementRecord extends Omit<
  GatewayProviderCredentialRecord,
  'encryptedSecret'
> {
  hasSecret: boolean;
  /** Display-safe form of the stored secret; null when no secret is stored or it cannot be read. */
  maskedSecret: string | null;
}

export interface GatewayProviderKeyManagementRecord extends GatewayProviderKeyRecord {
  credentials: GatewayProviderCredentialManagementRecord[];
  modelBindings: GatewayProviderKeyModelBindingRecord[];
}

export interface GatewayProviderKeySnapshot {
  id: string;
  displayName: string;
  provider: string;
  enabled: boolean;
  priority: number;
  updatedAt: number;
}

export interface GatewayProviderCredentialSnapshot {
  id: string;
  fingerprint: string;
  enabled: boolean;
  priority: number;
  updatedAt: number;
}

export interface GatewayProviderCredentialRuntimeProjection {
  id: string;
  /** Opaque secret input interpreted by the composition root's credential resolver. */
  secret: string;
  enabled: boolean;
  priority: number;
  updatedAt: number;
}

export interface GatewayProviderKeyModelBindingRuntimeProjection {
  id: string;
  gatewayModelId: string;
  normalizedGatewayModelId: string;
  upstreamModelId: string;
  normalizedUpstreamModelId: string;
  endpointTypes: GatewayProviderEndpoint[];
  features: GatewayProviderFeature[];
  enabled: boolean;
  source: GatewayProviderKeyModelBindingSource;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
}

export interface GatewayProviderKeyRuntimeTargetProjection {
  id: string;
  provider: string;
  driverId: string;
  providerKind: GatewayProviderKind;
  displayName: string;
  enabled: boolean;
  authType: GatewayUpstreamAuthType;
  baseUrl: string | null;
  endpointConfig: GatewayProviderEndpointConfig | null;
  authScheme: GatewayProviderAuthScheme | null;
  priority: number;
  timeoutMs: number | null;
  fallbackPolicy: GatewayFallbackPolicy | null;
  retryPolicy: GatewayRetryPolicy | null;
  circuitBreakerPolicy: GatewayCircuitBreakerPolicy | null;
  headerOverrides: Record<string, string>;
  updatedAt: number;
  credentials: GatewayProviderCredentialRuntimeProjection[];
  modelBindings: GatewayProviderKeyModelBindingRuntimeProjection[];
}

export function toGatewayProviderKeyRuntimeTargetProjection(
  target: GatewayProviderKeyWithCredentials,
): GatewayProviderKeyRuntimeTargetProjection {
  return {
    id: target.id,
    provider: target.provider,
    driverId: target.driverId,
    providerKind: target.providerKind,
    displayName: target.displayName,
    enabled: target.enabled,
    authType: target.authType,
    baseUrl: target.baseUrl,
    endpointConfig: target.endpointConfig,
    authScheme: target.authScheme,
    priority: target.priority,
    timeoutMs: target.timeoutMs,
    fallbackPolicy: target.fallbackPolicy,
    retryPolicy: target.retryPolicy,
    circuitBreakerPolicy: target.circuitBreakerPolicy,
    headerOverrides: target.headerOverrides,
    updatedAt: target.updatedAt,
    credentials: target.credentials.map((credential) => ({
      id: credential.id,
      secret: credential.encryptedSecret,
      enabled: credential.enabled,
      priority: credential.priority,
      updatedAt: credential.updatedAt,
    })),
    modelBindings: target.modelBindings.map((binding) => ({
      id: binding.id,
      gatewayModelId: binding.gatewayModelId,
      normalizedGatewayModelId: binding.normalizedGatewayModelId,
      upstreamModelId: binding.upstreamModelId,
      normalizedUpstreamModelId: binding.normalizedUpstreamModelId,
      endpointTypes: binding.endpointTypes,
      features: binding.features,
      enabled: binding.enabled,
      source: binding.source,
      contextWindow: binding.contextWindow,
      maxOutputTokens: binding.maxOutputTokens,
    })),
  };
}

export interface ListGatewayProviderKeysInput {
  organizationId: string;
  projectId: string;
  provider?: string;
  authType?: GatewayUpstreamAuthType;
  includeDisabled?: boolean;
  nowMs?: number;
}

export interface GatewayProviderKeyStore {
  listEnabled(input: ListGatewayProviderKeysInput): Promise<GatewayProviderKeyWithCredentials[]>;
}

export interface GatewayProviderKeyListStore extends GatewayProviderKeyStore {
  list(input: ListGatewayProviderKeysInput): Promise<GatewayProviderKeyWithCredentials[]>;
}

export interface GatewayProviderKeyManagementListInput {
  organizationId: string;
  projectId: string;
  provider?: string;
  includeDisabled?: boolean;
}

export interface CreateGatewayProviderKeyInput {
  organizationId: string;
  projectId: string;
  provider: GatewayProvider | string;
  driverId?: GatewayProvider | string;
  providerKind?: GatewayProviderKind;
  displayName: string;
  enabled?: boolean;
  baseUrl?: string | null;
  endpointConfig?: GatewayProviderEndpointConfig | null;
  authScheme?: GatewayProviderAuthScheme | null;
  authType?: GatewayUpstreamAuthType;
  priority?: number;
  timeoutMs?: number | null;
  fallbackPolicy?: GatewayFallbackPolicy | null;
  retryPolicy?: GatewayRetryPolicy | null;
  circuitBreakerPolicy?: GatewayCircuitBreakerPolicy | null;
  headerOverrides?: Record<string, string>;
  /**
   * Initial API key for this provider key. Self-hosted keys can omit it.
   */
  apiKey?: string;
}

export interface UpdateGatewayProviderKeyInput extends Partial<
  Pick<
    CreateGatewayProviderKeyInput,
    | 'displayName'
    | 'enabled'
    | 'baseUrl'
    | 'endpointConfig'
    | 'authScheme'
    | 'authType'
    | 'priority'
    | 'timeoutMs'
    | 'fallbackPolicy'
    | 'retryPolicy'
    | 'circuitBreakerPolicy'
    | 'headerOverrides'
  >
> {
  organizationId: string;
  projectId: string;
  keyId: string;
  /**
   * Rotates the primary secret for this provider key when provided.
   */
  apiKey?: string;
}

export interface CreateGatewayProviderCredentialInput {
  organizationId: string;
  projectId: string;
  keyId: string;
  label?: string | null;
  apiKey: string;
  enabled?: boolean;
  priority?: number;
}

export interface UpdateGatewayProviderCredentialInput {
  organizationId: string;
  projectId: string;
  keyId: string;
  credentialId: string;
  label?: string | null;
  apiKey?: string;
  enabled?: boolean;
  priority?: number;
}

export interface GatewayProviderModelBindingSnapshot {
  id: string;
  gatewayModelId: string;
  upstreamModelId: string;
  enabled: boolean;
  source: GatewayProviderKeyModelBindingSource;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
}

export interface UpsertGatewayProviderKeyModelBindingInput {
  organizationId: string;
  projectId: string;
  keyId: string;
  bindingId?: string;
  gatewayModelId: string;
  upstreamModelId?: string;
  endpointTypes?: GatewayProviderEndpoint[];
  features?: GatewayProviderFeature[];
  metadata?: Record<string, unknown>;
  source?: GatewayProviderKeyModelBindingSource;
  enabled?: boolean;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  pricingProfileId?: string | null;
  lastSyncedAt?: number | null;
}

export interface DeleteGatewayProviderKeyModelBindingInput {
  organizationId: string;
  projectId: string;
  keyId: string;
  bindingId: string;
}

export interface GatewayProviderKeyManagementStore {
  list(input: GatewayProviderKeyManagementListInput): Promise<GatewayProviderKeyManagementRecord[]>;
  createKey(input: CreateGatewayProviderKeyInput): Promise<GatewayProviderKeyManagementRecord>;
  updateKey(input: UpdateGatewayProviderKeyInput): Promise<GatewayProviderKeyManagementRecord>;
  deleteKey(input: { organizationId: string; projectId: string; keyId: string }): Promise<void>;
  createCredential(
    input: CreateGatewayProviderCredentialInput,
  ): Promise<GatewayProviderCredentialManagementRecord>;
  updateCredential(
    input: UpdateGatewayProviderCredentialInput,
  ): Promise<GatewayProviderCredentialManagementRecord>;
  upsertModelBinding(
    input: UpsertGatewayProviderKeyModelBindingInput,
  ): Promise<GatewayProviderKeyModelBindingRecord>;
  deleteModelBinding(input: DeleteGatewayProviderKeyModelBindingInput): Promise<void>;
}
