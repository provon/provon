import { type GatewaySettingsRecord } from '@provon/gateway/settings/schema';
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
import { DrizzleRuleStore } from '@provon/meta-store/rules/rule-store';
import {
  getCachedGatewaySettings,
  type RawGatewaySettingsConfig,
} from '@provon/meta-store/gateway/settings-store';
import type { RuleStore } from '@provon/rules';
import {
  normalizeGatewaySettingsDocument,
  type ComposedGatewayObservabilitySettings,
  type ComposedGatewaySettingsDocument,
} from '../settings/document.js';
import { loadEnforceSettings, type EnforceSettings } from '../../rules/enforce-settings.js';

const DEFAULT_GATEWAY_RESOLVER_CACHE_TTL_MS = 30_000;

export interface GatewayProjectRuntimeResolverOptions {
  db: MetaDb;
  providerRegistry?: GatewayProviderManifestRegistry;
  keyStore?: GatewayProviderKeyStore;
  usagePolicyStore?: GatewayRuntimeUsagePolicyStore;
  /** Unified rule storage for on-path guardrail rules. Defaults to Drizzle over db. */
  ruleStore?: RuleStore;
  settingsCacheTtlMs?: number;
  now?: () => number;
}

export function createGatewayProjectRuntimeResolver({
  db,
  providerRegistry,
  keyStore = createDrizzleGatewayProviderKeyStore({ db }),
  usagePolicyStore = createDrizzleGatewayUsagePolicyStore({ db }),
  ruleStore = new DrizzleRuleStore(db),
  settingsCacheTtlMs = DEFAULT_GATEWAY_RESOLVER_CACHE_TTL_MS,
  now = Date.now,
}: GatewayProjectRuntimeResolverOptions): GatewayProjectRuntimeResolver {
  return async ({ requestContext }) => {
    const nowMs = now();
    const organizationId = requestContext.organizationId;
    // Gateway configuration (settings, providers, models, rules) belongs to
    // the organization; usage policies may still be restricted to a project.
    const [settings, targets, usagePolicies, guardrails] = await Promise.all([
      getCachedGatewaySettings(
        db,
        { organizationId },
        {
          nowMs,
          ttlMs: settingsCacheTtlMs,
        },
      ),
      listRuntimeSnapshotTargets({ keyStore, organizationId }),
      listRuntimeSnapshotUsagePolicies({
        usagePolicyStore,
        organizationId,
        ...(requestContext.projectId ? { projectId: requestContext.projectId } : {}),
        nowMs,
      }),
      loadEnforceSettings(ruleStore, organizationId),
    ]);
    return gatewayRuntimeSnapshotFromSettings({
      organizationId,
      settings,
      providerRegistry,
      targets,
      usagePolicies,
      guardrails,
    });
  };
}

function gatewayRuntimeSnapshotFromSettings(input: {
  organizationId: string;
  settings: GatewaySettingsRecord<RawGatewaySettingsConfig> | null;
  providerRegistry?: GatewayProviderManifestRegistry;
  targets: readonly GatewayProviderKeyRuntimeTargetProjection[];
  usagePolicies: readonly GatewayUsagePolicy[];
  guardrails: EnforceSettings;
}): GatewayProjectRuntimeSnapshot {
  // The persistence row is raw JSON; normalize the gateway slice at this
  // assembly boundary so the runtime sees materialized defaults. The
  // guardrails config/rules themselves come from the unified rule store and
  // are composed onto the runtime view only (never written back to config).
  const gatewaySlice = normalizeGatewaySettingsDocument(
    input.settings?.config,
    input.providerRegistry,
  );
  const config: ComposedGatewaySettingsDocument = {
    ...gatewaySlice,
    guardrails: input.guardrails.config,
  };
  const observability: ComposedGatewayObservabilitySettings = {
    traceCapture: projectGatewayTraceCapture({
      observability: config.observability,
      guardrails: config.guardrails,
      rules: input.guardrails.plugins,
    }),
    guardrails: config.guardrails,
  };
  return {
    organizationId: input.organizationId,
    enabled: input.settings?.enabled ?? true,
    config,
    // The gateway-owned snapshot type only declares traceCapture; the API
    // composition carries the guardrail slice for the guardrail plugins.
    observability: observability as GatewayProjectRuntimeSnapshot['observability'],
    plugins: input.guardrails.plugins,
    targets: input.targets,
    usagePolicies: input.usagePolicies,
    updatedAt: input.settings?.updatedAt ?? null,
  };
}

async function listRuntimeSnapshotTargets(input: {
  keyStore: GatewayProviderKeyStore;
  organizationId: string;
}): Promise<GatewayProviderKeyRuntimeTargetProjection[]> {
  const targets = await input.keyStore.listEnabled({ organizationId: input.organizationId });
  return targets.map(toGatewayProviderKeyRuntimeTargetProjection);
}

async function listRuntimeSnapshotUsagePolicies(input: {
  usagePolicyStore: GatewayRuntimeUsagePolicyStore;
  organizationId: string;
  projectId?: string;
  nowMs: number;
}): Promise<GatewayUsagePolicy[]> {
  return input.usagePolicyStore.listRuntimePolicies({
    organizationId: input.organizationId,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    nowMs: input.nowMs,
  });
}
