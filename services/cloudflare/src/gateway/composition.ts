import type { GatewayModelUsageHook } from '@provon/gateway/usage/types';
import type { ModelCreditReservationPricing } from '@provon/api/gateway/plugins/model-credit-reservation';
import type { ManagedProviderProject } from '@provon/gateway/routing/managed-project';
import { createGatewayDeployment, type GatewayDeployment } from '@provon/api/deployments/gateway';
import {
  createMetaStoreGatewayDeploymentAdapters,
  type CreateMetaStoreGatewayDeploymentAdaptersOptions,
} from '@provon/api/deployments/gateway-adapters';
import { loadManagedProvider } from '@provon/api/gateway/runtime/managed-provider';
import { createDeploymentProviderRegistry } from '@provon/gateway/providers/registry';
import { createWorkerMetaDb } from '../platform/d1/meta-db.js';
import type { GatewayEnv } from '../env.js';
import { backendStringEnv, resolveAuthSecret } from '../platform/auth/auth-secret.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import { createCloudflareGatewayUsageRuntimeStateStore } from './state/usage-state.js';
import { createCloudflareGatewayTargetStateStore } from './state/target-state.js';
import { createWorkerGatewayTelemetryQueueSink } from './telemetry-sink.js';
import { createCloudflareGatewayRuntimeCache } from '../platform/kv-cache.js';
import { resolveR2BlobStore } from '../platform/r2/blob-store.js';

const gatewayRuntimes = new WeakMap<GatewayEnv, Promise<GatewayDeployment>>();

export interface GatewayRuntimeOptions {
  usageHook?: GatewayModelUsageHook;
  pricing?: ModelCreditReservationPricing;
  /**
   * Neutral injection seam for the managed provider project. When omitted the
   * deployment keeps its existing env-JSON snapshot behavior; an explicit value
   * (including `null`) replaces that snapshot so a downstream composition root
   * can make the catalog/routing source authoritative elsewhere without forking
   * this assembly. Vendor credentials remain deployment secrets and are never
   * part of the catalog model set.
   */
  managedProvider?: ManagedProviderProject | null;
  /**
   * Public managed model ids projected into the deployment registry manifest.
   * When omitted the env snapshot model ids are used; an explicit empty array
   * hides the managed provider manifest entirely (fail-closed catalog).
   */
  managedCatalogModels?: readonly string[];
}

export function getGatewayRuntime(env: GatewayEnv): Promise<GatewayDeployment> {
  const cached = gatewayRuntimes.get(env);
  if (cached) return cached;

  const runtime = createGatewayRuntime(env);
  gatewayRuntimes.set(env, runtime);
  void runtime.catch(() => {
    if (gatewayRuntimes.get(env) === runtime) gatewayRuntimes.delete(env);
  });
  return runtime;
}

export async function createGatewayRuntime(
  env: GatewayEnv,
  options: GatewayRuntimeOptions = {},
): Promise<GatewayDeployment> {
  const config = loadWorkerConfigFromBindings(env, { telemetryBackendRequired: false });
  if (!env.PROVON_GATEWAY_TELEMETRY_QUEUE) {
    throw new Error(
      'Provon gateway worker configuration is invalid: Missing PROVON_GATEWAY_TELEMETRY_QUEUE binding',
    );
  }
  if (!env.PROVON_GATEWAY_CACHE) {
    throw new Error(
      'Provon gateway worker configuration is invalid: Missing PROVON_GATEWAY_CACHE binding',
    );
  }
  const blobStore = resolveR2BlobStore(env);
  if (!blobStore) {
    throw new Error(
      'Provon gateway worker configuration is invalid: Missing PROVON_BLOB_BUCKET binding',
    );
  }
  const managedProviderSettings = loadManagedProvider(env);
  // Explicit injection wins; otherwise the standalone OSS deployment falls back
  // to its validated env snapshot. `undefined` preserves the historical default;
  // `null`/an empty catalog means the caller disabled the managed provider.
  const managedProvider =
    options.managedProvider !== undefined
      ? options.managedProvider
      : (managedProviderSettings?.project ?? null);
  const managedCatalogModels =
    options.managedCatalogModels !== undefined
      ? options.managedCatalogModels
      : managedProviderSettings?.modelIds;

  const metaDb = createWorkerMetaDb(env);
  const gatewayRuntimeCache = createCloudflareGatewayRuntimeCache(env.PROVON_GATEWAY_CACHE);
  // `satisfies` keeps the option names honest: a misspelled key used to be
  // silently dropped, which left the Durable Object ledger unused.
  const adapterOptions: CreateMetaStoreGatewayDeploymentAdaptersOptions = {
    credentialSecretKey: resolveAuthSecret(backendStringEnv(env)),
    gatewayUsageRuntimeState: env.PROVON_GATEWAY_USAGE_STATE
      ? createCloudflareGatewayUsageRuntimeStateStore(env.PROVON_GATEWAY_USAGE_STATE)
      : undefined,
    gatewayTargetStateStore: env.PROVON_GATEWAY_TARGET_STATE
      ? createCloudflareGatewayTargetStateStore(env.PROVON_GATEWAY_TARGET_STATE)
      : undefined,
    managedProvider: managedProvider ?? undefined,
    gatewayRuntimeCache,
  };
  const baseAdapters = createMetaStoreGatewayDeploymentAdapters(adapterOptions);
  const runtime = createGatewayDeployment({
    deploymentTarget: 'worker',
    ...(managedProvider ? { managedProvider } : {}),
    gatewayProviderRegistry: createDeploymentProviderRegistry(
      managedCatalogModels?.length ? { managedModels: [...managedCatalogModels] } : {},
    ),
    config,
    metaDb,
    adapters: {
      ...baseAdapters,
      ...(options.usageHook ? { createGatewayModelUsageHook: () => options.usageHook } : {}),
    },
    ...(options.pricing ? { modelCreditReservationPricing: options.pricing } : {}),
    gatewayTelemetrySink: createWorkerGatewayTelemetryQueueSink(
      env.PROVON_GATEWAY_TELEMETRY_QUEUE,
      blobStore,
    ),
  });
  return runtime;
}
