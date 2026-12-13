import {
  normalizeGatewayConfig,
  type GatewaySettingsRecord,
} from '@provon/gateway/settings/schema';
import { projectGatewayTraceCapture } from './trace-capture-projection.js';
import type { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type {
  GatewayProjectRuntimeResolver,
  GatewayProjectRuntimeSnapshot,
} from '@provon/gateway/routing/types';
import {
  type GatewayProviderKeyStore,
  type GatewayProviderKeyRuntimeTargetProjection,
  toGatewayProviderKeyRuntimeTargetProjection,
} from '@provon/gateway/providers/keys';
import { GatewayRuntimeUsagePolicyStore, GatewayUsagePolicy } from '@provon/gateway/usage/limits';
import type { MetaDb } from '@provon/meta-store/db/meta-db';
import { createDrizzleGatewayProviderKeyStore } from '@provon/meta-store/gateway/provider-key-store';
import { createDrizzleGatewayUsagePolicyStore } from '@provon/meta-store/gateway/usage-limit-store';
import { getCachedGatewaySettings } from '@provon/meta-store/gateway/settings-store';

const DEFAULT_GATEWAY_RESOLVER_CACHE_TTL_MS = 30_000;

export interface GatewayProjectRuntimeResolverOptions {
  db: MetaDb;
  providerRegistry?: GatewayProviderManifestRegistry;
  keyStore?: GatewayProviderKeyStore;
  usagePolicyStore?: GatewayRuntimeUsagePolicyStore;
  settingsCacheTtlMs?: number;
  now?: () => number;
}

export function createGatewayProjectRuntimeResolver({
  db,
  providerRegistry,
  keyStore = createDrizzleGatewayProviderKeyStore({ db }),
  usagePolicyStore = createDrizzleGatewayUsagePolicyStore({ db }),
  settingsCacheTtlMs = DEFAULT_GATEWAY_RESOLVER_CACHE_TTL_MS,
  now = Date.now,
}: GatewayProjectRuntimeResolverOptions): GatewayProjectRuntimeResolver {
  return async ({ requestContext }) => {
    const projectId = requestContext.projectId;
    const nowMs = now();
    const organizationId = requestContext.organizationId;
    const [settings, targets, usagePolicies] = await Promise.all([
      getCachedGatewaySettings(
        db,
        { projectId },
        {
          nowMs,
          ttlMs: settingsCacheTtlMs,
          providerRegistry,
        },
      ),
      listRuntimeSnapshotTargets({
        keyStore,
        organizationId,
        projectId,
      }),
      listRuntimeSnapshotUsagePolicies({
        usagePolicyStore,
        organizationId,
        projectId,
        nowMs,
      }),
    ]);
    return gatewayRuntimeSnapshotFromSettings({
      organizationId,
      projectId,
      settings,
      providerRegistry,
      targets,
      usagePolicies,
    });
  };
}

function gatewayRuntimeSnapshotFromSettings(input: {
  organizationId: string;
  projectId: string;
  settings: GatewaySettingsRecord | null;
  providerRegistry?: GatewayProviderManifestRegistry;
  targets: readonly GatewayProviderKeyRuntimeTargetProjection[];
  usagePolicies: readonly GatewayUsagePolicy[];
}): GatewayProjectRuntimeSnapshot {
  const config = input.settings?.config ?? normalizeGatewayConfig({}, input.providerRegistry);
  return {
    organizationId: input.organizationId,
    projectId: input.projectId,
    enabled: input.settings?.enabled ?? true,
    config,
    observability: {
      traceCapture: projectGatewayTraceCapture({
        observability: config.observability,
        guardrails: config.guardrails,
      }),
      guardrails: config.guardrails,
    },
    plugins: config.plugins ?? [],
    targets: input.targets,
    usagePolicies: input.usagePolicies,
    updatedAt: input.settings?.updatedAt ?? null,
  };
}

async function listRuntimeSnapshotTargets(input: {
  keyStore: GatewayProviderKeyStore;
  organizationId: string;
  projectId: string;
}): Promise<GatewayProviderKeyRuntimeTargetProjection[]> {
  const targets = await input.keyStore.listEnabled({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  return targets.map(toGatewayProviderKeyRuntimeTargetProjection);
}

async function listRuntimeSnapshotUsagePolicies(input: {
  usagePolicyStore: GatewayRuntimeUsagePolicyStore;
  organizationId: string;
  projectId: string;
  nowMs: number;
}): Promise<GatewayUsagePolicy[]> {
  return input.usagePolicyStore.listRuntimePolicies({
    organizationId: input.organizationId,
    projectId: input.projectId,
    nowMs: input.nowMs,
  });
}
