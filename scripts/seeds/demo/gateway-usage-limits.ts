import type {
  GatewayUsageMetric,
  GatewayUsageMode,
  GatewayUsageWindowPolicy,
} from '@provon/gateway/usage/limits';
import { usdToUsdNanos } from '@provon/model-pricing/usd-nanos';

import { fnv1a64BigInt } from 'fnv1a-64';

/**
 * Deterministic derived ids for demo seeds. Each id is a fixed four-letter
 * business prefix plus a 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing so part
 * boundaries stay unforgeable and the same input always reproduces the id.
 * This stays next to the responsible seed file rather than becoming a shared
 * seed toolkit or a wrapper exposed to production packages.
 */
function seedHashId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}
import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import { HOUR_MS, TEST_API_KEY_ID, type GatewayUsageLimitSeedResult } from './seed-data.js';

interface SeedGatewayUsagePolicy {
  id: string;
  orgId: string;
  projectId: string | null;
  apiKeyId: string | null;
  model: string | null;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  limitValue: number;
  windowPolicy: GatewayUsageWindowPolicy;
  customWindowSeconds: number | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export async function seedGatewayUsageLimits(
  db: MetaDb,
  organizationId: string,
  projectId: string,
  anchorMs: number,
): Promise<GatewayUsageLimitSeedResult> {
  const policyId = (scenario: string) => seedHashId('gwpl', [projectId, scenario]);

  const monthlyCostBudget: SeedGatewayUsagePolicy = {
    id: policyId('api-key-monthly-cost'),
    orgId: organizationId,
    projectId: projectId,
    apiKeyId: TEST_API_KEY_ID,
    model: null,
    metric: 'cost_usd',
    mode: 'budget',
    limitValue: 125,
    windowPolicy: 'month',
    customWindowSeconds: null,
    enabled: true,
    createdAt: anchorMs + 36 * HOUR_MS,
    updatedAt: anchorMs + 40 * HOUR_MS,
  };
  const customCostBudget: SeedGatewayUsagePolicy = {
    id: policyId('api-key-three-day-cost'),
    orgId: organizationId,
    projectId: projectId,
    apiKeyId: TEST_API_KEY_ID,
    model: null,
    metric: 'cost_usd',
    mode: 'budget',
    limitValue: 25,
    windowPolicy: 'custom',
    customWindowSeconds: 3 * 24 * 60 * 60,
    enabled: true,
    createdAt: anchorMs + 37 * HOUR_MS,
    updatedAt: anchorMs + 40 * HOUR_MS,
  };
  const projectRpmLimit: SeedGatewayUsagePolicy = {
    id: policyId('project-rpm'),
    orgId: organizationId,
    projectId: projectId,
    apiKeyId: null,
    model: null,
    metric: 'requests',
    mode: 'rate_limit',
    limitValue: 120,
    windowPolicy: 'minute',
    customWindowSeconds: null,
    enabled: true,
    createdAt: anchorMs + 38 * HOUR_MS,
    updatedAt: anchorMs + 40 * HOUR_MS,
  };
  const modelTpmLimit: SeedGatewayUsagePolicy = {
    id: policyId('project-gpt-6-2-sol-tpm'),
    orgId: organizationId,
    projectId: projectId,
    apiKeyId: null,
    model: 'gpt-6.2-sol',
    metric: 'tokens',
    mode: 'rate_limit',
    limitValue: 60_000,
    windowPolicy: 'minute',
    customWindowSeconds: null,
    enabled: true,
    createdAt: anchorMs + 38 * HOUR_MS,
    updatedAt: anchorMs + 40 * HOUR_MS,
  };
  const policies = [monthlyCostBudget, customCostBudget, projectRpmLimit, modelTpmLimit];

  await db.insert(metaSchema.gatewayUsagePolicies).values(
    policies.map((policy) => {
      const limitColumns = limitColumnsForMetric(policy.metric, policy.limitValue);
      return {
        id: policy.id,
        orgId: policy.orgId,
        projectId: policy.projectId,
        apiKeyId: policy.apiKeyId,
        model: policy.model,
        metric: policy.metric,
        mode: policy.mode,
        limitUnits: limitColumns.limitUnits,
        limitUsdNanos: limitColumns.limitUsdNanos,
        windowPolicy: policy.windowPolicy,
        customWindowSeconds: policy.customWindowSeconds,
        timezone: 'UTC',
        enabled: policy.enabled,
        createdAt: policy.createdAt,
        updatedAt: policy.updatedAt,
        deletedAt: null,
      };
    }),
  );

  return { policies: policies.length };
}

function limitColumnsForMetric(
  metric: GatewayUsageMetric,
  limitValue: number,
): { limitUnits: number | null; limitUsdNanos: number | null } {
  if (metric === 'cost_usd') {
    return { limitUnits: null, limitUsdNanos: usdToUsdNanos(limitValue, 'limitValue') };
  }
  return { limitUnits: Math.round(limitValue), limitUsdNanos: null };
}
