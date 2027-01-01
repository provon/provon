import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { GatewayCircuitBreakerPolicy } from '@provon/gateway/attempt/circuit-breaker';
import type { GatewayFallbackPolicy } from '@provon/gateway/attempt/fallback-policy';
import type { GatewayRetryPolicy } from '@provon/gateway/attempt/retry-policy';
import type {
  GatewayProviderAuthScheme,
  GatewayProviderEndpointConfig,
  GatewayProviderEndpoint,
  GatewayProviderFeature,
  GatewayUpstreamAuthType,
} from '@provon/gateway/providers/types';
import type { GatewayProviderKeyModelBindingSource } from '@provon/gateway/providers/keys';
import type { GatewayProviderKind } from '@provon/gateway/providers/keys';
import { organizations } from './tenancy.js';

export const gatewayProviderKeys = sqliteTable(
  'gateway_provider_keys',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    provider: text('provider').notNull(),
    driverId: text('driver_id').notNull(),
    providerKind: text('provider_kind').$type<GatewayProviderKind>().notNull().default('preset'),
    displayName: text('display_name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    baseUrl: text('base_url'),
    endpointConfigJson: text('endpoint_config_json', {
      mode: 'json',
    }).$type<GatewayProviderEndpointConfig>(),
    authSchemeJson: text('auth_scheme_json', { mode: 'json' }).$type<GatewayProviderAuthScheme>(),
    authType: text('auth_type').$type<GatewayUpstreamAuthType>().notNull().default('byok'),
    priority: integer('priority').notNull().default(0),
    timeoutMs: integer('timeout_ms'),
    fallbackPolicyJson: text('fallback_policy_json', {
      mode: 'json',
    }).$type<GatewayFallbackPolicy>(),
    retryPolicyJson: text('retry_policy_json', { mode: 'json' }).$type<GatewayRetryPolicy>(),
    circuitBreakerPolicyJson: text('circuit_breaker_policy_json', {
      mode: 'json',
    }).$type<GatewayCircuitBreakerPolicy>(),
    headerOverridesJson: text('header_overrides_json', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    orgProviderIdx: index('idx_gateway_provider_keys_org_provider').on(table.orgId, table.provider),
    orgEnabledIdx: index('idx_gateway_provider_keys_org_enabled').on(table.orgId, table.enabled),
    orgKeyUnique: uniqueIndex('idx_gateway_provider_keys_org_key_unique').on(table.orgId, table.id),
    authTypeCheck: check('gateway_provider_keys_auth_type_check', sql`${table.authType} = 'byok'`),
    providerKindCheck: check(
      'gateway_provider_keys_provider_kind_check',
      sql`${table.providerKind} in ('preset', 'custom')`,
    ),
  }),
);

export const gatewayProviderCredentials = sqliteTable(
  'gateway_provider_credentials',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    keyId: text('key_id').notNull(),
    label: text('label'),
    encryptedSecret: text('encrypted_secret').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    priority: integer('priority').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    deletedAt: integer('deleted_at'),
  },
  (table) => ({
    keyIdx: index('idx_gateway_provider_credentials_key').on(table.keyId),
    orgEnabledIdx: index('idx_gateway_provider_credentials_org_enabled').on(
      table.orgId,
      table.enabled,
    ),
    keyOrgFk: foreignKey({
      columns: [table.orgId, table.keyId],
      foreignColumns: [gatewayProviderKeys.orgId, gatewayProviderKeys.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
  }),
);

export const gatewayProviderKeyModelBindings = sqliteTable(
  'gateway_provider_key_model_bindings',
  {
    id: text('id').primaryKey(),
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    keyId: text('key_id').notNull(),
    gatewayModelId: text('gateway_model_id').notNull(),
    normalizedGatewayModelId: text('normalized_gateway_model_id').notNull(),
    upstreamModelId: text('upstream_model_id').notNull(),
    normalizedUpstreamModelId: text('normalized_upstream_model_id').notNull(),
    endpointTypesJson: text('endpoint_types_json', {
      mode: 'json',
    })
      .$type<GatewayProviderEndpoint[]>()
      .notNull()
      .default([]),
    featuresJson: text('features_json', { mode: 'json' })
      .$type<GatewayProviderFeature[]>()
      .notNull()
      .default([]),
    metadataJson: text('metadata_json', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    source: text('source')
      .$type<GatewayProviderKeyModelBindingSource>()
      .notNull()
      .default('manual'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    contextWindow: integer('context_window'),
    maxOutputTokens: integer('max_output_tokens'),
    pricingProfileId: text('pricing_profile_id'),
    lastSyncedAt: integer('last_synced_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    keyIdx: index('idx_gateway_provider_key_model_bindings_key').on(table.keyId),
    orgGatewayModelIdx: index('idx_gateway_provider_key_model_bindings_org_gateway_model').on(
      table.orgId,
      table.normalizedGatewayModelId,
    ),
    orgUpstreamModelIdx: index('idx_gateway_provider_key_model_bindings_org_upstream_model').on(
      table.orgId,
      table.normalizedUpstreamModelId,
    ),
    keyGatewayModelUnique: uniqueIndex('idx_gateway_provider_key_model_bindings_key_gateway').on(
      table.keyId,
      table.normalizedGatewayModelId,
    ),
    keyOrgFk: foreignKey({
      columns: [table.orgId, table.keyId],
      foreignColumns: [gatewayProviderKeys.orgId, gatewayProviderKeys.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    sourceCheck: check(
      'gateway_provider_key_model_bindings_source_check',
      sql`${table.source} in ('manual', 'upstream_sync', 'preset_manifest')`,
    ),
  }),
);
