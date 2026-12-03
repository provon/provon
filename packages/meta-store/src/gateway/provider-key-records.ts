import type {
  GatewayProviderCredentialManagementRecord,
  GatewayProviderCredentialRecord,
  GatewayProviderKeyManagementRecord,
  GatewayProviderKeyModelBindingRecord,
  GatewayProviderKeyRecord,
  GatewayProviderKeyWithCredentials,
} from '@provon/gateway/providers/keys';
import {
  gatewayProviderCredentials,
  gatewayProviderKeys,
  gatewayProviderKeyModelBindings,
} from '../schema/gateway-provider-keys.js';

export function mapKey(row: typeof gatewayProviderKeys.$inferSelect): GatewayProviderKeyRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    provider: row.provider,
    driverId: row.driverId,
    providerKind: row.providerKind,
    displayName: row.displayName,
    enabled: row.enabled,
    baseUrl: row.baseUrl,
    endpointConfig: row.endpointConfigJson ?? null,
    authScheme: row.authSchemeJson ?? null,
    authType: row.authType,
    priority: row.priority,
    timeoutMs: row.timeoutMs,
    fallbackPolicy: row.fallbackPolicyJson ?? null,
    retryPolicy: row.retryPolicyJson ?? null,
    circuitBreakerPolicy: row.circuitBreakerPolicyJson ?? null,
    headerOverrides: recordOfString(row.headerOverridesJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapCredential(
  row: typeof gatewayProviderCredentials.$inferSelect,
): GatewayProviderCredentialRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    keyId: row.keyId,
    label: row.label,
    encryptedSecret: row.encryptedSecret,
    enabled: row.enabled,
    priority: row.priority,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapModelBinding(
  row: typeof gatewayProviderKeyModelBindings.$inferSelect,
): GatewayProviderKeyModelBindingRecord {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    keyId: row.keyId,
    gatewayModelId: row.gatewayModelId,
    normalizedGatewayModelId: row.normalizedGatewayModelId,
    upstreamModelId: row.upstreamModelId,
    normalizedUpstreamModelId: row.normalizedUpstreamModelId,
    endpointTypes: arrayOf(row.endpointTypesJson),
    features: arrayOf(row.featuresJson),
    metadata: recordOfUnknown(row.metadataJson),
    source: row.source,
    enabled: row.enabled,
    contextWindow: row.contextWindow,
    maxOutputTokens: row.maxOutputTokens,
    pricingProfileId: row.pricingProfileId,
    lastSyncedAt: row.lastSyncedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toManagementKey(
  key: GatewayProviderKeyWithCredentials,
  maskedSecretByCredentialId: ReadonlyMap<string, string | null>,
): GatewayProviderKeyManagementRecord {
  return {
    ...key,
    credentials: key.credentials.map((credential) =>
      toManagementCredential(credential, maskedSecretByCredentialId.get(credential.id) ?? null),
    ),
  };
}

export function toManagementCredential(
  credential: GatewayProviderCredentialRecord,
  maskedSecret: string | null,
): GatewayProviderCredentialManagementRecord {
  const { encryptedSecret, ...rest } = credential;
  return {
    ...rest,
    hasSecret: encryptedSecret.trim().length > 0,
    maskedSecret,
  };
}

function arrayOf<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function recordOfUnknown(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function recordOfString(value: unknown): Record<string, string> {
  const record = recordOfUnknown(value);
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}
